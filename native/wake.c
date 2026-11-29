// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The waker: one thread that tells scriptc's event loop when SDL has something
// to deliver, so the main thread can sleep inside scriptc's loop (where timers,
// sockets and child processes are serviced) instead of inside SDL_WaitEvent.
//
// It watches two fds: an eventfd that mu_wake() writes (native workers, and
// every event Mullion pushes itself) and the display connection's fd. Each
// wait is armed by the main thread before it sleeps and fires at most one
// callback, so data the main thread has not consumed yet cannot make the
// thread spin.
//
// On Wayland a raw poll of the socket is not enough. Any read of the
// connection (a vsync present waiting for its frame callback, or another
// thread dispatching its own queue) also moves input into the default queue
// without dispatching it, and then the socket is no longer readable while that
// input waits. Measured on Hyprland: a key read that way while the main
// thread slept waited for the next event or the 250 ms floor. So the waker
// joins libwayland's reader protocol: wl_display_prepare_read fails when the
// default queue already holds events (fire at once), and while it is prepared
// no other thread's read can complete without it, so after poll it either
// reads (events go to their queues; the main thread's pump dispatches them)
// or cancels. It never dispatches.

#include <SDL3/SDL.h>
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <sys/eventfd.h>
#include <unistd.h>

typedef void (*mu_wake_cb)(void *ctx);

static mu_wake_cb g_cb;
static void *g_ctx;
static _Atomic int g_efd = -1;
static int g_disp = -1;
static int g_mode;
static bool g_running;
static pthread_t g_thread;
static pthread_mutex_t g_m = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t g_cv = PTHREAD_COND_INITIALIZER;
static bool g_armed;
static _Atomic bool g_stopping;

// libwayland's reader protocol, when the display is Wayland.
static void *g_wl;
static int (*p_prepare_read)(void *);
static int (*p_read_events)(void *);
static void (*p_cancel_read)(void *);

void mu_wake(void) {
  int fd = atomic_load(&g_efd);
  if (fd >= 0) {
    uint64_t one = 1;
    (void)!write(fd, &one, sizeof one);
  }
}

bool mu_push_event(SDL_Event *e) {
  bool ok = SDL_PushEvent(e);
  mu_wake();
  return ok;
}

static void *waker_main(void *arg) {
  (void)arg;
  int efd = atomic_load(&g_efd);
  for (;;) {
    pthread_mutex_lock(&g_m);
    while (!g_armed && !atomic_load(&g_stopping)) pthread_cond_wait(&g_cv, &g_m);
    g_armed = false;
    pthread_mutex_unlock(&g_m);
    if (atomic_load(&g_stopping)) break;

    // Events another thread already read into the default queue: report now.
    bool prepared = false;
    if (g_wl) {
      if (p_prepare_read(g_wl) != 0) {
        if (atomic_load(&g_stopping)) break;
        g_cb(g_ctx);
        continue;
      }
      prepared = true;
    }
    struct pollfd p[2] = {{efd, POLLIN, 0}, {g_disp, POLLIN, 0}};
    int n;
    do n = poll(p, g_disp >= 0 ? 2 : 1, -1);
    while (n < 0 && errno == EINTR);
    if (prepared) {
      if (n > 0 && (p[1].revents & POLLIN)) (void)p_read_events(g_wl);
      else p_cancel_read(g_wl);
    }
    if (n > 0 && (p[0].revents & POLLIN)) {
      uint64_t v;
      (void)!read(efd, &v, sizeof v);
    }
    if (atomic_load(&g_stopping)) break;
    g_cb(g_ctx);
  }
  return NULL;
}

// The display connection's fd, looked up through whichever client library SDL
// already loaded (RTLD_NOLOAD), so Mullion takes no link dependency on either.
static int display_fd(void) {
  int fd = -1;
  g_wl = NULL;
  int count = 0;
  SDL_Window **ws = SDL_GetWindows(&count);
  if (ws && count > 0) {
    SDL_PropertiesID props = SDL_GetWindowProperties(ws[0]);
    void *wl = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER, NULL);
    void *x11 = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_X11_DISPLAY_POINTER, NULL);
    if (wl) {
      void *lib = dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_NOLOAD);
      int (*get_fd)(void *) = lib ? (int (*)(void *))dlsym(lib, "wl_display_get_fd") : NULL;
      if (lib) {
        p_prepare_read = (int (*)(void *))dlsym(lib, "wl_display_prepare_read");
        p_read_events = (int (*)(void *))dlsym(lib, "wl_display_read_events");
        p_cancel_read = (void (*)(void *))dlsym(lib, "wl_display_cancel_read");
      }
      if (get_fd) fd = get_fd(wl);
      if (fd >= 0 && p_prepare_read && p_read_events && p_cancel_read) g_wl = wl;
      // SDL keeps the library loaded, so the pointers outlive this handle.
      if (lib) dlclose(lib);
    } else if (x11) {
      void *lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_NOLOAD);
      int (*conn)(void *) = lib ? (int (*)(void *))dlsym(lib, "XConnectionNumber") : NULL;
      if (conn) fd = conn(x11);
      if (lib) dlclose(lib);
    }
  }
  SDL_free(ws);
  return fd;
}

// 1 watching a display fd, 0 with only the eventfd (offscreen driver or no
// window yet), <0 on failure. A second call while running returns the mode.
int mu_waker_start(mu_wake_cb cb, void *ctx) {
  if (g_running) return g_mode;
  // The eventfd lives as long as the process and is reused by a later start.
  // Closing it would race mu_wake on another thread: having loaded the fd, it
  // could write into whatever file reused that number.
  int efd = atomic_load(&g_efd);
  if (efd < 0) {
    efd = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    if (efd < 0) return -1;
    atomic_store(&g_efd, efd);
  } else {
    // Drop what the last stop and any wake since then wrote, so the new
    // thread does not fire at once.
    uint64_t v;
    (void)!read(efd, &v, sizeof v);
  }
  g_cb = cb;
  g_ctx = ctx;
  g_disp = display_fd();
  g_armed = false;
  atomic_store(&g_stopping, false);
  if (pthread_create(&g_thread, NULL, waker_main, NULL) != 0) return -2;
  g_running = true;
  g_mode = g_disp >= 0 ? 1 : 0;
  return g_mode;
}

// The native half of the paired release. The registration itself belongs to
// scriptc; by now mu_waker_stop has joined the only thread that called cb.
void mu_waker_release(mu_wake_cb cb, void *ctx) {
  (void)cb;
  (void)ctx;
}

void mu_waker_arm(void) {
  pthread_mutex_lock(&g_m);
  g_armed = true;
  pthread_cond_signal(&g_cv);
  pthread_mutex_unlock(&g_m);
}

int mu_waker_stop(void) {
  if (!g_running) return 0;
  pthread_mutex_lock(&g_m);
  atomic_store(&g_stopping, true);
  pthread_cond_signal(&g_cv);
  pthread_mutex_unlock(&g_m);
  mu_wake();
  pthread_join(g_thread, NULL);
  // The eventfd stays open; see mu_waker_start. The display is about to go
  // (mu_quit stops the waker before SDL_Quit), so forget it.
  g_disp = -1;
  g_wl = NULL;
  g_running = false;
  return 0;
}
