// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// mullion — flat C shim over SDL3, the only native surface the TS runtime sees.
//
// The shape of this file is dictated by scriptc's FFI ABI, not by taste:
//   * returns are scalar only        -> every object lives in a handle table
//   * string params are (ptr, len)   -> borrowed for the call, never retained
//   * callbacks are call-scoped      -> events are pulled by the loop, never pushed
//   * no struct passing              -> wide values are split across params
//
// Handles are generation-tagged so a stale handle from a freed slot is rejected
// rather than silently aliasing whatever now occupies that index.

#include <SDL3/SDL.h>
// Pushes an event and wakes the main thread's sleep (native/wake.c).
bool mu_push_event(SDL_Event *e);
// Wakes the main thread's sleep without an event (native/wake.c).
void mu_wake(void);
#include <SDL3/SDL_opengl.h>
#include <SDL3_ttf/SDL_ttf.h>
#include <locale.h>
#include <malloc.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <dbus/dbus.h>
#include <webp/decode.h>
#include <mpv/client.h>
#include <mpv/render.h>
#include <mpv/render_gl.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/samplefmt.h>
#include <libswscale/swscale.h>
#include <webp/demux.h>
#include <fcntl.h>
#include <unistd.h>

// Only the formats a desktop UI actually ships: PNG, JPEG and GIF here, WebP
// through libwebp. Excluding the rest keeps those decoders out of the binary
// rather than merely unreferenced.
#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_PNG
#define STBI_ONLY_JPEG
#define STBI_ONLY_GIF
#define STBI_NO_STDIO
#define STBI_NO_LINEAR
#define STBI_NO_HDR
#define STBI_ASSERT(x) ((void)0)
#include "vendor/stb_image.h"

#define MU_MAX_WIN    8
#define MU_MAX_FONT   32
#define MU_MAX_IMAGE  256
#define MU_MAX_DIALOG 8
#define MU_MAX_MEDIA  16
#define MU_MAX_RECORD 4
#define MU_MAX_TEST_NOTIFICATION 16
#define MU_MAX_TRAY   4
#define MU_MAX_TRAY_ENTRY 64
// Decoded RGBA is w*h*4 bytes on the heap and again on the GPU, and the header
// is trusted for the size before a byte is decoded. A side beyond what a
// texture can hold, or a sheet past 32 megapixels (128 MiB of RGBA), is refused
// from the header alone; a damaged file cannot make the app allocate first.
#define MU_IMAGE_MAX_SIDE   16384
#define MU_IMAGE_MAX_PIXELS (32u << 20)
#define MU_MAX_FILTER 16
#define MU_TEXT_CACHE 512
// A slot count alone does not bound the cache: an entry holds a texture sized
// to its text run, so the same 512 slots hold far more memory in a wide window
// than a narrow one. Dragging a resize walks hundreds of wrap widths, each
// producing fresh runs, and the cache would settle at whatever the widest
// layout cost and never give it back. Bound the bytes too.
#define MU_TEXT_BUDGET (4u << 20)
#define MU_IDX_BITS   12
#define MU_IDX_MASK   ((1 << MU_IDX_BITS) - 1)

// Error codes. Every fallible call returns one of these or a non-negative value.
enum {
  MU_OK           =  0,
  MU_ERR_INIT     = -1,
  MU_ERR_HANDLE   = -2,
  MU_ERR_FULL     = -3,
  MU_ERR_PLATFORM = -4,
  MU_ERR_ARG      = -5,
  MU_ERR_IO       = -6,   // the file could not be read
  MU_ERR_DECODE   = -7,   // not an image this build decodes, or a damaged one
  MU_ERR_LIMIT    = -8,   // an image larger than the decoder will allocate for
  MU_ERR_SIZE     = -9    // a bounded stream/file reached its public size cap
};

enum {
  EV_NONE = 0, EV_QUIT = 1, EV_MOUSE_DOWN = 2, EV_MOUSE_UP = 3, EV_MOUSE_MOVE = 4,
  EV_WHEEL = 5, EV_KEY_DOWN = 6, EV_KEY_UP = 7, EV_TEXT = 8, EV_RESIZE = 9,
  EV_WINDOW_CLOSE = 10, EV_FOCUS_IN = 11, EV_FOCUS_OUT = 12, EV_MOUSE_LEAVE = 13,
  // A drop is a begin, one EV_DROP_FILE per path in the order dropped, and a
  // complete. A chooser request answers with one EV_PICK_FILE per chosen path
  // and then EV_PICK_DONE, whose count is zero when the user cancelled.
  EV_DROP_BEGIN = 14, EV_DROP_FILE = 15, EV_DROP_COMPLETE = 16,
  EV_PICK_FILE = 17, EV_PICK_DONE = 18, EV_TRAY = 19
};

typedef struct {
  SDL_Window   *w;
  SDL_Renderer *r;
  Uint32        id;      // SDL window id, for routing events
  int           gen;
  int           used;
  Uint64        anim_at; // when an animation drawn since the last ask shows its next frame; 0 none
  // With SDL's OpenGL renderer, video frames are drawn by mpv on the GPU in a
  // context of their own that shares textures with the renderer's (see the
  // media section). `sdl_gl` is the renderer's context, taken when it is made.
  SDL_GLContext sdl_gl;
  SDL_GLContext media_gl;
  int           media_gl_tried;
} MuWin;

// Trays and their entries have native ownership but the same stale-handle
// protection as every other Mullion object. The fixed tables are intentional:
// a desktop app has a handful of persistent menu entries, not an unbounded
// stream, and the runtime must remain predictable even when an app misbehaves.
typedef struct {
  SDL_Tray     *tray;
  SDL_TrayMenu *menu;
  int           gen;
  int           used;
  int           next_order;
} MuTray;

#define MU_TRAY_LABEL_MAX 255
typedef struct {
  SDL_TrayEntry *entry;
  int            tray;
  int            gen;
  int            used;
  int            kind;       // 0 button, 1 checkbox, 2 separator
  int            enabled;
  int            checked;
  int            order;
  char           label[MU_TRAY_LABEL_MAX + 1];
} MuTrayEntry;

// Fallback faces are owned by their primary font after they are attached. They
// remain live for SDL_ttf's fallback chain, but no longer consume app-visible
// handle slots of their own.
//
// A face that is not scalable -- a colour-emoji font, which carries fixed
// bitmap strikes -- is kept out of SDL_ttf's chain: SDL_ttf would draw it at
// the strike size no matter what was asked for. Those faces are marked
// `bitmap` and the text path below scales their runs by hand.
typedef struct MuFallback {
  TTF_Font          *f;
  struct MuFallback *next;
  int                bitmap;
} MuFallback;

typedef struct {
  TTF_Font   *f;
  MuFallback *fallbacks;
  int         gen;
  int         used;
  int         line_height;
  int         size;        // pixel size the face was opened at
  int         bitmaps;     // how many fallbacks need the scaled path
} MuFont;

// One rasterised run of text, keyed by (font, colour, string). Runs are re-drawn
// every frame by an immediate-mode painter, so without this cache we would
// re-shape and re-upload identical glyphs 60 times a second.
typedef struct {
  SDL_Texture *tex;
  Uint64       hash;
  int          win;
  int          font;
  Uint32       colour;
  int          w, h;
  size_t       bytes;       // texture footprint, for the cache budget
  Uint32       last_used;   // frame counter, for LRU eviction
  int          used;
} MuText;

static MuWin   g_win[MU_MAX_WIN];
static MuFont  g_font[MU_MAX_FONT];
// A decoded image, uploaded once and owned by the window it was uploaded to.
// Textures are per-renderer in SDL, so an image handle is bound to one window.
typedef struct {
  SDL_Texture *tex;
  int          win;
  int          gen;
  int          w, h;          // the texture's pixels
  int          src_w, src_h;  // the picture's own, before any shrinking
  size_t       bytes;
  int          used;
  struct MuAnim *anim;        // every frame of an animated picture; NULL for a still one
} MuImage;

static MuImage g_image[MU_MAX_IMAGE];
static MuText  g_text[MU_TEXT_CACHE];
static int     g_ready;
static Uint32  g_frame;
static int     g_cache_hits, g_cache_misses, g_cache_evictions;
static size_t  g_text_bytes;
static int     g_record_test;
static int     g_notification_test;
static int     g_tray_test;
static MuTray  g_tray[MU_MAX_TRAY];
static MuTrayEntry g_tray_entry[MU_MAX_TRAY_ENTRY];

static void text_cache_release(MuText *e);
static Uint32 g_dialog_event;
static Uint32 g_media_event;    // an mpv thread wants the main thread's attention
static Uint32 g_tray_event;
static int    g_dialog_test;
static void image_drop_win(int win);

// ---------------------------------------------------------------- handles

static int mu_pack(int idx, int gen)  { return ((gen & 0x7ffff) << MU_IDX_BITS) | ((idx + 1) & MU_IDX_MASK); }
static int mu_index(int h)            { return (h & MU_IDX_MASK) - 1; }
static int mu_gen(int h)              { return (h >> MU_IDX_BITS) & 0x7ffff; }

static MuWin *win_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_WIN) return NULL;
  MuWin *s = &g_win[i];
  if (!s->used || s->gen != mu_gen(h)) return NULL;
  return s;
}

static MuFont *font_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_FONT) return NULL;
  MuFont *s = &g_font[i];
  if (!s->used || s->gen != mu_gen(h)) return NULL;
  return s;
}

// ---------------------------------------------------------------- lifecycle

int mu_init(void) {
  if (g_ready) return MU_OK;
  // glibc raises its mmap threshold each time a large block is freed, up to
  // 32 MB, so after the first video player closes, every later decoder frame
  // (8 MB at 1080p) and readback buffer comes from the heap and the per-thread
  // arenas instead, and stays there once freed: a chat with a dozen videos
  // held 270 MB of anonymous memory, 140 MB of it freed but never returned.
  // Fixing the threshold at its 128 KB default keeps large blocks in their
  // own mappings, which go back to the system on free. FFmpeg pools frame
  // buffers while a clip plays, so playback costs no measurable CPU for it.
  // Set before SDL, the GL driver or a decoder starts a thread.
  mallopt(M_MMAP_THRESHOLD, 128 * 1024);
  if (!SDL_Init(SDL_INIT_VIDEO)) return MU_ERR_PLATFORM;
  if (!TTF_Init()) { SDL_Quit(); return MU_ERR_PLATFORM; }
  g_ready = 1;
  g_dialog_event = SDL_RegisterEvents(1);
  g_media_event  = SDL_RegisterEvents(1);
  g_tray_event   = SDL_RegisterEvents(1);
  // The portal is spoken to from worker threads, one private connection each.
  dbus_threads_init_default();
  g_dialog_test  = getenv("MULLION_DIALOG_TEST") != NULL;
  g_record_test  = getenv("MULLION_RECORD_TEST") != NULL;
  g_notification_test = getenv("MULLION_NOTIFICATION_TEST") != NULL;
  g_tray_test = getenv("MULLION_TRAY_TEST") != NULL;
  return MU_OK;
}

// The name the desktop knows the app by: the Wayland app_id and the X11
// WM_CLASS, which a .desktop file's StartupWMClass matches. SDL reads the
// hint when the video subsystem starts, so this must come before mu_init. A
// SDL_APP_ID set in the environment still wins over it: SDL then refuses the
// hint, which is not an error, so a launch script that exports it keeps
// working.
int mu_set_app_id(const uint8_t *id, size_t len) {
  if (g_ready) return MU_ERR_INIT;
  char buf[256];
  size_t n = len < sizeof(buf) - 1 ? len : sizeof(buf) - 1;
  if (id && n) memcpy(buf, id, n);
  buf[n] = '\0';
  SDL_SetHint(SDL_HINT_APP_ID, buf);
  return MU_OK;
}

// The app id SDL holds, a byte at a time; -1 past its end.
int mu_app_id_byte(int i) {
  const char *id = SDL_GetHint(SDL_HINT_APP_ID);
  if (!id || i < 0 || (size_t)i >= SDL_strlen(id)) return -1;
  return (unsigned char)id[i];
}

static void text_cache_drop_win(int win);

int mu_window_create(int w, int h, const uint8_t *title, size_t title_len, int resizable, int transparent) {
  if (!g_ready) return MU_ERR_INIT;
  if (w <= 0 || h <= 0) return MU_ERR_ARG;
  char buf[256];
  size_t n = title_len < sizeof(buf) - 1 ? title_len : sizeof(buf) - 1;
  if (title && n) memcpy(buf, title, n);
  buf[n] = '\0';

  for (int i = 0; i < MU_MAX_WIN; i++) {
    MuWin *s = &g_win[i];
    if (s->used) continue;
    SDL_WindowFlags flags = SDL_WINDOW_HIGH_PIXEL_DENSITY;
    if (resizable) flags |= SDL_WINDOW_RESIZABLE;
    // A see-through window keeps the alpha it is drawn with, so the desktop
    // (and the compositor's blur) shows wherever the app's paint is translucent.
    if (transparent) flags |= SDL_WINDOW_TRANSPARENT;
    if (!SDL_CreateWindowAndRenderer(buf, w, h, flags, &s->w, &s->r)) return MU_ERR_PLATFORM;
    // vsync is the frame clock; the TS loop never sleeps by hand.
    SDL_SetRenderVSync(s->r, 1);
    // The OpenGL renderer leaves its context current when it is made.
    // MULLION_VIDEO_SW keeps video on the CPU path, for comparison.
    s->media_gl = NULL; s->media_gl_tried = 0; s->sdl_gl = NULL;
    const char *rname = SDL_GetRendererName(s->r);
    const char *video_sw = getenv("MULLION_VIDEO_SW");
    if (rname && SDL_strcmp(rname, "opengl") == 0 && !(video_sw && *video_sw))
      s->sdl_gl = SDL_GL_GetCurrentContext();
    s->id   = SDL_GetWindowID(s->w);
    s->anim_at = 0;
    s->used = 1;
    s->gen++;
    return mu_pack(i, s->gen);
  }
  return MU_ERR_FULL;
}

static void media_drop_win(int win);

int mu_window_destroy(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  text_cache_drop_win(win);
  image_drop_win(win);
  media_drop_win(win);
  SDL_DestroyRenderer(s->r);
  SDL_DestroyWindow(s->w);
  s->used = 0; s->w = NULL; s->r = NULL; s->sdl_gl = NULL; s->media_gl = NULL; s->media_gl_tried = 0;
  return MU_OK;
}

int mu_window_width(int win)  { MuWin *s = win_of(win); if (!s) return MU_ERR_HANDLE; int w = 0, h = 0; SDL_GetWindowSize(s->w, &w, &h); return w; }
int mu_window_height(int win) { MuWin *s = win_of(win); if (!s) return MU_ERR_HANDLE; int w = 0, h = 0; SDL_GetWindowSize(s->w, &w, &h); return h; }

// The smallest the user may make the window, in logical pixels; 0 by 0 for
// no limit.
int mu_window_set_min_size(int win, int w, int h) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w < 0 || h < 0) return MU_ERR_ARG;
  return SDL_SetWindowMinimumSize(s->w, w, h) ? MU_OK : MU_ERR_PLATFORM;
}
int mu_window_min_width(int win)  { MuWin *s = win_of(win); if (!s) return MU_ERR_HANDLE; int w = 0, h = 0; SDL_GetWindowMinimumSize(s->w, &w, &h); return w; }
int mu_window_min_height(int win) { MuWin *s = win_of(win); if (!s) return MU_ERR_HANDLE; int w = 0, h = 0; SDL_GetWindowMinimumSize(s->w, &w, &h); return h; }

// Ask for a new window size, as a compositor's resize would, and wait for it
// to land: SDL holds it within the window's minimum, and the resize event it
// queues is what the app sees. For scripted tests.
int mu_window_set_size(int win, int w, int h) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w <= 0 || h <= 0) return MU_ERR_ARG;
  if (!SDL_SetWindowSize(s->w, w, h)) return MU_ERR_PLATFORM;
  SDL_SyncWindow(s->w);
  return MU_OK;
}

// Logical-to-physical scale as a fixed-point x1000 integer, because the ABI
// carries no floats we would trust to round-trip identically.
int mu_window_scale_x1000(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  float sc = SDL_GetWindowDisplayScale(s->w);
  if (sc <= 0.0f) sc = 1.0f;
  return (int)(sc * 1000.0f + 0.5f);
}

int mu_window_set_title(int win, const uint8_t *title, size_t len) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  char buf[256];
  size_t n = len < sizeof(buf) - 1 ? len : sizeof(buf) - 1;
  if (title && n) memcpy(buf, title, n);
  buf[n] = '\0';
  return SDL_SetWindowTitle(s->w, buf) ? MU_OK : MU_ERR_PLATFORM;
}

// Best-effort by desktop policy: the compositor may refuse focus stealing,
// but an activation caused by a notification click is a user gesture and is
// normally allowed. SDL emits the ordinary focus event when it succeeds.
int mu_window_raise(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  return SDL_RaiseWindow(s->w) ? MU_OK : MU_ERR_PLATFORM;
}

int mu_window_hide(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  return SDL_HideWindow(s->w) ? MU_OK : MU_ERR_PLATFORM;
}

int mu_window_show(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  return SDL_ShowWindow(s->w) ? MU_OK : MU_ERR_PLATFORM;
}

int mu_window_visible(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  return (SDL_GetWindowFlags(s->w) & SDL_WINDOW_HIDDEN) ? 0 : 1;
}

// ---------------------------------------------------------------- fonts

// Searched in order when the app asks for a family by name rather than a path.
// Deliberately a fixed list: pulling in fontconfig would drag a large dependency
// into a binary whose whole selling point is that it is small.
static const char *FONT_DIRS[] = {
  "/usr/share/fonts/liberation", "/usr/share/fonts/TTF", "/usr/share/fonts/truetype",
  "/usr/share/fonts/noto", "/usr/share/fonts/dejavu", "/usr/local/share/fonts", NULL
};

static int find_font_file(const char *name, char *out, size_t outsz) {
  for (int i = 0; FONT_DIRS[i]; i++) {
    int n = SDL_snprintf(out, outsz, "%s/%s", FONT_DIRS[i], name);
    if (n > 0 && (size_t)n < outsz) {
      SDL_IOStream *io = SDL_IOFromFile(out, "rb");
      if (io) { SDL_CloseIO(io); return 1; }
    }
  }
  return 0;
}

static int font_path(const uint8_t *name, size_t len, char *path, size_t path_cap) {
  char req[256];
  size_t n = len < sizeof(req) - 1 ? len : sizeof(req) - 1;
  if (name && n) memcpy(req, name, n);
  req[n] = '\0';

  if (req[0] == '/') {
    SDL_strlcpy(path, req, path_cap);
  } else if (!find_font_file(req, path, path_cap)) {
    return MU_ERR_ARG;
  }
  return MU_OK;
}

int mu_font_open(const uint8_t *name, size_t len, int size_pt) {
  if (!g_ready) return MU_ERR_INIT;
  if (size_pt <= 0 || size_pt > 512) return MU_ERR_ARG;

  char path[512];
  int resolved = font_path(name, len, path, sizeof(path));
  if (resolved != MU_OK) return resolved;

  for (int i = 0; i < MU_MAX_FONT; i++) {
    MuFont *s = &g_font[i];
    if (s->used) continue;
    s->f = TTF_OpenFont(path, (float)size_pt);
    if (!s->f) return MU_ERR_PLATFORM;
    // Normal hinting snaps every glyph's advance to a whole pixel, so at body
    // sizes the gaps between letters and words come out uneven ("ia pica in").
    // Light hinting keeps the vertical fitting that makes text crisp and
    // places glyphs at fractions of a pixel along the line.
    TTF_SetFontHinting(s->f, TTF_HINTING_LIGHT_SUBPIXEL);
    s->fallbacks = NULL;
    s->line_height = TTF_GetFontHeight(s->f);
    s->size = size_pt;
    s->bitmaps = 0;
    s->used = 1;
    s->gen++;
    return mu_pack(i, s->gen);
  }
  return MU_ERR_FULL;
}

// Chain a second face behind `font` so glyphs it lacks (CJK, emoji, symbols)
// still render instead of coming out as tofu. On success ownership transfers
// to the primary chain and the fallback's public handle becomes stale. This is
// what lets 16 size/weight pairs with three fallbacks use 16 slots, not 64.
static int font_adopt_fallback(MuFont *primary, TTF_Font *fallback) {
  MuFallback *owned = (MuFallback *)SDL_malloc(sizeof(*owned));
  if (!owned) return MU_ERR_PLATFORM;
  int bitmap = !TTF_FontIsScalable(fallback);
  if (!bitmap && !TTF_AddFallbackFont(primary->f, fallback)) {
    SDL_free(owned);
    return MU_ERR_PLATFORM;
  }
  owned->f = fallback;
  owned->bitmap = bitmap;
  owned->next = primary->fallbacks;
  primary->fallbacks = owned;
  if (bitmap) primary->bitmaps++;
  return MU_OK;
}

int mu_font_add_fallback(int font, int fallback) {
  MuFont *a = font_of(font), *b = font_of(fallback);
  if (!a || !b) return MU_ERR_HANDLE;
  if (a == b || b->fallbacks) return MU_ERR_ARG;

  int adopted = font_adopt_fallback(a, b->f);
  if (adopted != MU_OK) return adopted;

  // A caller could have measured or drawn with the face before attaching it.
  // Its handle is about to become invalid, so no cache entry may retain it.
  for (int i = 0; i < MU_TEXT_CACHE; i++)
    if (g_text[i].used && g_text[i].font == fallback) text_cache_release(&g_text[i]);

  b->used = 0;
  b->f = NULL;
  b->line_height = 0;
  return MU_OK;
}

// The registry uses this path: open directly into the primary's owned chain,
// never spending even a transient public slot. Thus all 32 public handles can
// be primary size/weight pairs and every one may still carry fallbacks.
int mu_font_add_fallback_path(int font, const uint8_t *name, size_t len, int size_pt) {
  MuFont *primary = font_of(font);
  if (!primary) return MU_ERR_HANDLE;
  if (size_pt <= 0 || size_pt > 512) return MU_ERR_ARG;

  char path[512];
  int resolved = font_path(name, len, path, sizeof(path));
  if (resolved != MU_OK) return resolved;
  TTF_Font *fallback = TTF_OpenFont(path, (float)size_pt);
  if (!fallback) return MU_ERR_PLATFORM;
  // Spaced like the primary it stands in for (see mu_font_open).
  TTF_SetFontHinting(fallback, TTF_HINTING_LIGHT_SUBPIXEL);
  int adopted = font_adopt_fallback(primary, fallback);
  if (adopted != MU_OK) TTF_CloseFont(fallback);
  return adopted;
}

int mu_font_line_height(int font) { MuFont *s = font_of(font); return s ? s->line_height : MU_ERR_HANDLE; }
int mu_font_ascent(int font)      { MuFont *s = font_of(font); return s ? TTF_GetFontAscent(s->f) : MU_ERR_HANDLE; }

static void font_release(MuFont *s, int font) {
  for (int i = 0; i < MU_TEXT_CACHE; i++)
    if (g_text[i].used && g_text[i].font == font) { text_cache_release(&g_text[i]); }

  // SDL_ttf borrows fallbacks rather than owning them. Break the links before
  // closing each face, then dispose the ownership nodes themselves.
  TTF_ClearFallbackFonts(s->f);
  MuFallback *next = s->fallbacks;
  while (next) {
    MuFallback *owned = next;
    next = owned->next;
    TTF_CloseFont(owned->f);
    SDL_free(owned);
  }
  TTF_CloseFont(s->f);
  s->fallbacks = NULL;
  s->bitmaps = 0;
  s->used = 0;
  s->f = NULL;
  s->line_height = 0;
}

int mu_font_close(int font) {
  MuFont *s = font_of(font);
  if (!s) return MU_ERR_HANDLE;
  font_release(s, font);
  return MU_OK;
}

// ------------------------------------------------------------ text slices

// Bytes of the code point at `i`, decoded into `*cp`. Malformed input decodes
// byte by byte rather than failing: a run is measured and drawn as a whole,
// so the slicer only needs to agree with itself on where slices begin.
static size_t utf8_next(const uint8_t *t, size_t len, size_t i, Uint32 *cp) {
  uint8_t c = t[i];
  if (c < 0x80) { *cp = c; return 1; }
  size_t n = (c >= 0xF0) ? 4 : (c >= 0xE0) ? 3 : (c >= 0xC0) ? 2 : 1;
  if (i + n > len) n = len - i;
  Uint32 v = (n == 4) ? (c & 7u) : (n == 3) ? (c & 15u) : (n == 2) ? (c & 31u) : c;
  for (size_t k = 1; k < n; k++) v = (v << 6) | (t[i + k] & 0x3Fu);
  *cp = v;
  return n;
}

// Code points that modify what came before them and must stay on the same
// face as it: zero-width joiner, variation selectors, skin tones, the keycap
// enclosure, flag tag letters and combining marks.
static int cp_attaches(Uint32 cp) {
  return cp == 0x200D || cp == 0xFE0E || cp == 0xFE0F || cp == 0x20E3 ||
         (cp >= 0x1F3FB && cp <= 0x1F3FF) || (cp >= 0xE0020 && cp <= 0xE007F) ||
         (cp >= 0x0300 && cp <= 0x036F);
}

// The bitmap face that draws `cp`, or NULL when the primary chain has it.
// SDL_ttf answers for the primary and every scalable fallback at once, so a
// scalable face always wins over a bitmap one for the same code point.
static TTF_Font *bitmap_face_for(MuFont *s, Uint32 cp) {
  if (TTF_FontHasGlyph(s->f, cp)) return NULL;
  for (MuFallback *fb = s->fallbacks; fb; fb = fb->next)
    if (fb->bitmap && TTF_FontHasGlyph(fb->f, cp)) return fb->f;
  return NULL;
}

// A slice of a run and the face that draws it.
typedef struct {
  size_t    start, len;
  TTF_Font *face;
  int       bitmap;
} MuSeg;

// Cut a run wherever the face changes. Returns the slice count, or 0 when the
// whole run belongs to the primary chain -- the common case, which then takes
// the same single-call SDL_ttf path it always has. Pure ASCII skips the walk.
static int split_run(MuFont *s, const uint8_t *t, size_t len, MuSeg **out) {
  if (!s->bitmaps) return 0;
  int ascii = 1;
  for (size_t i = 0; i < len; i++) if (t[i] >= 0x80) { ascii = 0; break; }
  if (ascii) return 0;

  int cap = 8, n = 0;
  MuSeg *segs = (MuSeg *)SDL_malloc(sizeof(MuSeg) * (size_t)cap);
  if (!segs) return 0;
  TTF_Font *cur = NULL;
  for (size_t i = 0; i < len;) {
    Uint32 cp;
    size_t nb = utf8_next(t, len, i, &cp);
    TTF_Font *face = (n && cp_attaches(cp)) ? cur : bitmap_face_for(s, cp);
    if (!n || face != cur) {
      if (n == cap) {
        MuSeg *more = (MuSeg *)SDL_realloc(segs, sizeof(MuSeg) * (size_t)cap * 2);
        if (!more) { SDL_free(segs); return 0; }
        segs = more; cap *= 2;
      }
      segs[n].start = i; segs[n].len = 0;
      segs[n].face = face ? face : s->f;
      segs[n].bitmap = face != NULL;
      n++;
      cur = face;
    }
    segs[n - 1].len += nb;
    i += nb;
  }
  if (n == 1 && !segs[0].bitmap) { SDL_free(segs); return 0; }
  *out = segs;
  return n;
}

// A bitmap strike is drawn at its own pixel size, which for a colour-emoji
// font is 128 or so. Scaling by the ratio of the requested size to the
// strike's height maps the fallback's em onto the primary's, so an emoji is
// as tall as the text around it, not as tall as the file.
static float bitmap_scale(const MuFont *s, TTF_Font *face) {
  int h = TTF_GetFontHeight(face);
  if (h <= 0) return 1.0f;
  float k = (float)s->size / (float)h;
  float cap = (float)s->line_height / (float)h;   // never taller than the line box
  return k < cap ? k : cap;
}

// The advance of the first `len` bytes of a slice, in the primary's pixels.
// Measure and paint both come here, so a scaled emoji is exactly as wide on
// screen as layout was told it would be.
static int seg_width(const MuFont *s, const MuSeg *g, const uint8_t *t, size_t len) {
  if (!len) return 0;
  int w = 0, h = 0;
  if (!TTF_GetStringSize(g->face, (const char *)(t + g->start), len, &w, &h)) return 0;
  if (g->bitmap) w = (int)SDL_lroundf((float)w * bitmap_scale(s, g->face));
  return w;
}

// Measure without rasterising. Layout runs every frame and must not pay for
// texture uploads just to learn how wide a label is.
int mu_text_width(int font, const uint8_t *text, size_t len) {
  MuFont *s = font_of(font);
  if (!s) return MU_ERR_HANDLE;
  if (!text || !len) return 0;
  MuSeg *segs = NULL;
  int n = split_run(s, text, len, &segs);
  if (n) {
    int total = 0;
    for (int i = 0; i < n; i++) total += seg_width(s, &segs[i], text, segs[i].len);
    SDL_free(segs);
    return total;
  }
  int w = 0, h = 0;
  if (!TTF_GetStringSize(s->f, (const char *)text, len, &w, &h)) return MU_ERR_PLATFORM;
  return w;
}

// How many bytes of `text` fit within `max_w` pixels -- the primitive the layout
// engine needs for wrapping and ellipsis, done natively so TS never walks UTF-8.
int mu_text_fit(int font, const uint8_t *text, size_t len, int max_w) {
  MuFont *s = font_of(font);
  if (!s) return MU_ERR_HANDLE;
  if (!text || !len) return 0;
  MuSeg *segs = NULL;
  int n = split_run(s, text, len, &segs);
  if (!n) {
    int w = 0;
    size_t fit = 0;
    if (!TTF_MeasureString(s->f, (const char *)text, len, max_w, &w, &fit)) return MU_ERR_PLATFORM;
    return (int)fit;
  }
  size_t fit = 0;
  int left = max_w;
  for (int i = 0; i < n; i++) {
    const MuSeg *g = &segs[i];
    int w = seg_width(s, g, text, g->len);
    if (w <= left) { fit = g->start + g->len; left -= w; continue; }
    if (left <= 0) break;          // SDL_ttf reads a zero limit as "no limit"
    if (!g->bitmap) {
      int mw = 0;
      size_t part = 0;
      if (TTF_MeasureString(g->face, (const char *)(text + g->start), g->len, left, &mw, &part))
        fit = g->start + part;
      break;
    }
    // A scaled slice is cut between clusters: a modifier never starts a line.
    size_t j = 0;
    while (j < g->len) {
      Uint32 cp;
      size_t nb = utf8_next(text, g->start + g->len, g->start + j, &cp);
      size_t k = j + nb;
      while (k < g->len) {
        size_t nk = utf8_next(text, g->start + g->len, g->start + k, &cp);
        if (!cp_attaches(cp)) break;
        k += nk;
      }
      if (seg_width(s, g, text, k) > left) break;
      fit = g->start + k;
      j = k;
    }
    break;
  }
  SDL_free(segs);
  return (int)fit;
}

// ---------------------------------------------------------------- text cache

static Uint64 hash_run(const uint8_t *t, size_t len, int font, Uint32 colour) {
  Uint64 h = 1469598103934665603ULL;            // FNV-1a
  for (size_t i = 0; i < len; i++) { h ^= t[i]; h *= 1099511628211ULL; }
  h ^= (Uint64)font;  h *= 1099511628211ULL;
  h ^= (Uint64)colour; h *= 1099511628211ULL;
  return h;
}

static void anim_free(struct MuAnim *a);

static void image_drop_win(int win) {
  for (int i = 0; i < MU_MAX_IMAGE; i++)
    if (g_image[i].used && g_image[i].win == win) {
      SDL_DestroyTexture(g_image[i].tex);
      anim_free(g_image[i].anim);
      g_image[i].used = 0; g_image[i].tex = NULL; g_image[i].anim = NULL;
    }
}

static void text_cache_drop_win(int win) {
  for (int i = 0; i < MU_TEXT_CACHE; i++)
    if (g_text[i].used && g_text[i].win == win) { text_cache_release(&g_text[i]); }
}

static void text_cache_release(MuText *e) {
  if (!e->used) return;
  SDL_DestroyTexture(e->tex);
  g_text_bytes -= e->bytes;
  e->used = 0;
  e->bytes = 0;
}

static MuText *text_cache_lru(void) {
  MuText *lru = NULL;
  for (int i = 0; i < MU_TEXT_CACHE; i++)
    if (g_text[i].used && (!lru || g_text[i].last_used < lru->last_used)) lru = &g_text[i];
  return lru;
}

// Frees slots and bytes until `need` fits under both caps, then returns the
// slot to use. An entry from the frame being drawn is never evicted to make
// room for a later one in the same frame: that would thrash without bound.
static MuText *text_cache_slot(size_t need) {
  while (g_text_bytes + need > MU_TEXT_BUDGET) {
    MuText *lru = text_cache_lru();
    if (!lru || lru->last_used == g_frame) break;
    text_cache_release(lru);
    g_cache_evictions++;
  }
  for (int i = 0; i < MU_TEXT_CACHE; i++)
    if (!g_text[i].used) return &g_text[i];
  MuText *lru = text_cache_lru();
  if (!lru) return NULL;
  text_cache_release(lru);
  g_cache_evictions++;
  return lru;
}

// Straight alpha back out of premultiplied pixels, for a surface the renderer
// will blend the ordinary way.
static void unpremultiply(SDL_Surface *s) {
  for (int y = 0; y < s->h; y++) {
    Uint32 *p = (Uint32 *)((Uint8 *)s->pixels + (size_t)y * (size_t)s->pitch);
    for (int x = 0; x < s->w; x++) {
      Uint32 v = p[x], a = v >> 24;
      if (a == 0 || a == 255) continue;
      Uint32 r = ((v >> 16) & 255u) * 255u / a, g = ((v >> 8) & 255u) * 255u / a, b = (v & 255u) * 255u / a;
      if (r > 255) r = 255;
      if (g > 255) g = 255;
      if (b > 255) b = 255;
      p[x] = (a << 24) | (r << 16) | (g << 8) | b;
    }
  }
}

// Shrink a rendered strike to `w` x `h`. Halving with a linear filter averages
// exact 2x2 blocks, so stepping down by halves until within a factor of two
// and then resampling once is a box filter in all but name -- a straight
// 128-to-16 bilinear pass would keep one pixel in sixty-four and sparkle.
// Colour is premultiplied first so transparent pixels never bleed their
// (meaningless) colour into the edges. Takes ownership of `src`.
static SDL_Surface *shrink_strike(SDL_Surface *src, int w, int h) {
  SDL_PremultiplySurfaceAlpha(src, false);
  SDL_Surface *cur = src;
  while (cur->w >= 2 * w && cur->h >= 2 * h) {
    SDL_Surface *half = SDL_ScaleSurface(cur, cur->w / 2, cur->h / 2, SDL_SCALEMODE_LINEAR);
    if (!half) break;
    SDL_DestroySurface(cur);
    cur = half;
  }
  SDL_Surface *out = SDL_ScaleSurface(cur, w, h, SDL_SCALEMODE_LINEAR);
  SDL_DestroySurface(cur);
  if (out) unpremultiply(out);
  return out;
}

// Rasterise one run. A run the primary chain covers is one SDL_ttf call, as
// before. A run with bitmap slices is composed by hand: each slice is drawn
// by its own face, bitmap slices are shrunk to the primary's size and set
// with their baseline on the primary's, and all of them land in one surface
// the height of the line box, at the advances layout measured.
static SDL_Surface *render_run(MuFont *fs, const uint8_t *text, size_t len, SDL_Color fg) {
  MuSeg *segs = NULL;
  int n = split_run(fs, text, len, &segs);
  if (!n) return TTF_RenderText_Blended(fs->f, (const char *)text, len, fg);

  int H = fs->line_height > 0 ? fs->line_height : 1, W = 0;
  int *adv = (int *)SDL_malloc(sizeof(int) * (size_t)n);
  if (!adv) { SDL_free(segs); return NULL; }
  for (int i = 0; i < n; i++) { adv[i] = seg_width(fs, &segs[i], text, segs[i].len); W += adv[i]; }

  SDL_Surface *out = SDL_CreateSurface(W > 0 ? W : 1, H, SDL_PIXELFORMAT_ARGB8888);
  if (!out) { SDL_free(adv); SDL_free(segs); return NULL; }
  SDL_FillSurfaceRect(out, NULL, 0);

  int x = 0;
  for (int i = 0; i < n; i++) {
    const MuSeg *g = &segs[i];
    if (adv[i] <= 0) continue;
    SDL_Surface *part = TTF_RenderText_Blended(g->face, (const char *)(text + g->start), g->len, fg);
    if (!part) { x += adv[i]; continue; }
    int y = 0;
    if (g->bitmap) {
      float k = bitmap_scale(fs, g->face);
      int sh = (int)SDL_lroundf((float)part->h * k);
      if (sh > H) sh = H;
      if (sh < 1) sh = 1;
      part = shrink_strike(part, adv[i], sh);
      if (!part) { x += adv[i]; continue; }
      y = TTF_GetFontAscent(fs->f) - (int)SDL_lroundf((float)TTF_GetFontAscent(g->face) * k);
      if (y + sh > H) y = H - sh;
      if (y < 0) y = 0;
    }
    SDL_SetSurfaceBlendMode(part, SDL_BLENDMODE_NONE);   // copy alpha, do not blend it
    SDL_Rect dst = { x, y, part->w, part->h };
    SDL_BlitSurface(part, NULL, out, &dst);
    SDL_DestroySurface(part);
    x += adv[i];
  }
  SDL_free(adv);
  SDL_free(segs);
  return out;
}

static MuText *text_cache_get(MuWin *ws, int win, int font, MuFont *fs,
                              const uint8_t *text, size_t len, Uint32 colour) {
  Uint64 h = hash_run(text, len, font, colour);
  for (int i = 0; i < MU_TEXT_CACHE; i++) {
    MuText *e = &g_text[i];
    if (e->used && e->hash == h && e->win == win && e->font == font && e->colour == colour) {
      e->last_used = g_frame;
      g_cache_hits++;
      return e;
    }
  }
  g_cache_misses++;

  SDL_Color fg = { (Uint8)(colour >> 16), (Uint8)(colour >> 8), (Uint8)colour, (Uint8)(colour >> 24) };
  SDL_Surface *surf = render_run(fs, text, len, fg);
  if (!surf) return NULL;
  SDL_Texture *tex = SDL_CreateTextureFromSurface(ws->r, surf);
  int tw = surf->w, th = surf->h;
  SDL_DestroySurface(surf);
  if (!tex) return NULL;

  size_t bytes = (size_t)tw * (size_t)th * 4u;
  MuText *e = text_cache_slot(bytes);
  if (!e) { SDL_DestroyTexture(tex); return NULL; }
  e->tex = tex; e->hash = h; e->win = win; e->font = font; e->colour = colour;
  e->w = tw; e->h = th; e->bytes = bytes; e->last_used = g_frame; e->used = 1;
  g_text_bytes += bytes;
  return e;
}

// ------------------------------------------------------------------ images

static MuImage *image_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_IMAGE) return NULL;
  MuImage *s = &g_image[i];
  if (!s->used || s->gen != mu_gen(h)) return NULL;
  return s;
}

static SDL_Surface *shrink_strike(SDL_Surface *src, int w, int h);

// Upload decoded pixels. With a box to cover (cover_w, cover_h above 0), a
// picture larger than it in both directions is first shrunk to the smallest
// size that still covers the box at its own shape: a phone photo shown as a
// 72 px tile keeps a tile's pixels, not twelve million. The handle remembers
// the size the picture had, for an app that lays out by it.
static int image_adopt_within(MuWin *ws, int win, unsigned char *px, int w, int h,
                              int cover_w, int cover_h) {
  SDL_Surface *surf = SDL_CreateSurfaceFrom(w, h, SDL_PIXELFORMAT_RGBA32, px, w * 4);
  if (!surf) { stbi_image_free(px); return MU_ERR_PLATFORM; }
  int tw = w, th = h;
  if (cover_w > 0 && cover_h > 0 && w > cover_w && h > cover_h) {
    double fx = (double)cover_w / (double)w, fy = (double)cover_h / (double)h;
    double f = fx > fy ? fx : fy;
    tw = (int)SDL_ceil((double)w * f);
    th = (int)SDL_ceil((double)h * f);
    if (tw < 1) tw = 1;
    if (th < 1) th = 1;
    if (tw > w) tw = w;
    if (th > h) th = h;
    // shrink_strike takes the surface; the pixels under it stay ours.
    SDL_Surface *small = shrink_strike(surf, tw, th);
    if (!small) { stbi_image_free(px); return MU_ERR_PLATFORM; }
    surf = small;
  }
  SDL_Texture *tex = SDL_CreateTextureFromSurface(ws->r, surf);
  SDL_DestroySurface(surf);
  stbi_image_free(px);                     // the texture owns the pixels now
  if (!tex) return MU_ERR_PLATFORM;
  SDL_SetTextureBlendMode(tex, SDL_BLENDMODE_BLEND);
  for (int i = 0; i < MU_MAX_IMAGE; i++) {
    if (g_image[i].used) continue;
    g_image[i].tex = tex; g_image[i].win = win;
    g_image[i].w = tw; g_image[i].h = th;
    g_image[i].src_w = w; g_image[i].src_h = h;
    g_image[i].bytes = (size_t)tw * (size_t)th * 4u;
    g_image[i].anim = NULL;
    g_image[i].gen = (g_image[i].gen + 1) & 0x7ffff;
    g_image[i].used = 1;
    return mu_pack(i, g_image[i].gen);
  }
  SDL_DestroyTexture(tex);
  return MU_ERR_FULL;
}

static int image_adopt(MuWin *ws, int win, unsigned char *px, int w, int h) {
  return image_adopt_within(ws, win, px, w, h, 0, 0);
}

static int image_fits(int w, int h) {
  return w > 0 && h > 0 && w <= MU_IMAGE_MAX_SIDE && h <= MU_IMAGE_MAX_SIDE &&
         (size_t)w * (size_t)h <= (size_t)MU_IMAGE_MAX_PIXELS;
}

// The size a PNG, GIF or JPEG header claims, read without a decoder. stb_image
// has its own ceiling and reports crossing it as a corrupt file; reading the
// header here is what lets "too large" be told apart from "damaged" and lets
// the bound apply before any decoder state exists.
static int header_size(const uint8_t *b, size_t len, int *w, int *h) {
  if (len >= 24 && memcmp(b, "\x89PNG\r\n\x1a\n", 8) == 0 && memcmp(b + 12, "IHDR", 4) == 0) {
    *w = (int)(((uint32_t)b[16] << 24) | ((uint32_t)b[17] << 16) | ((uint32_t)b[18] << 8) | b[19]);
    *h = (int)(((uint32_t)b[20] << 24) | ((uint32_t)b[21] << 16) | ((uint32_t)b[22] << 8) | b[23]);
    return 1;
  }
  if (len >= 10 && (memcmp(b, "GIF87a", 6) == 0 || memcmp(b, "GIF89a", 6) == 0)) {
    *w = b[6] | (b[7] << 8);
    *h = b[8] | (b[9] << 8);
    return 1;
  }
  if (len >= 4 && b[0] == 0xFF && b[1] == 0xD8) {
    // Walk the segments to the first start-of-frame; its payload carries the
    // height then the width.
    size_t i = 2;
    while (i + 4 <= len && b[i] == 0xFF) {
      uint8_t m = b[i + 1];
      if (m == 0xFF) { i++; continue; }
      if (m == 0xD8 || (m >= 0xD0 && m <= 0xD7) || m == 0x01) { i += 2; continue; }
      size_t seg = ((size_t)b[i + 2] << 8) | b[i + 3];
      if (m >= 0xC0 && m <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC) {
        if (i + 9 > len) return 0;
        *h = (b[i + 5] << 8) | b[i + 6];
        *w = (b[i + 7] << 8) | b[i + 8];
        return 1;
      }
      if (m == 0xD9 || m == 0xDA) return 0;
      i += 2 + seg;
    }
  }
  return 0;
}

// One decoder front door for every format. WebP is recognised by its RIFF
// header and goes to libwebp -- an animation yields its first frame on the
// full canvas -- everything else goes to stb_image, which reads PNG, JPEG and
// the first frame of a GIF. Content decides, not the extension: a PNG named
// .gif decodes as a PNG. Pixels come back RGBA in a buffer for free(3).
static int image_decode(const uint8_t *bytes, size_t len, unsigned char **out, int *w, int *h) {
  if (len > 0x7fffffff) return MU_ERR_LIMIT;
  if (len >= 12 && memcmp(bytes, "RIFF", 4) == 0 && memcmp(bytes + 8, "WEBP", 4) == 0) {
    WebPBitstreamFeatures f;
    if (WebPGetFeatures(bytes, len, &f) != VP8_STATUS_OK) return MU_ERR_DECODE;
    if (!image_fits(f.width, f.height)) return MU_ERR_LIMIT;
    if (!f.has_animation) {
      size_t size = (size_t)f.width * (size_t)f.height * 4u;
      unsigned char *px = malloc(size);
      if (!px) return MU_ERR_PLATFORM;
      if (!WebPDecodeRGBAInto(bytes, len, px, size, f.width * 4)) { free(px); return MU_ERR_DECODE; }
      *out = px; *w = f.width; *h = f.height;
      return MU_OK;
    }
    WebPAnimDecoderOptions o;
    WebPAnimDecoderOptionsInit(&o);
    o.color_mode = MODE_RGBA;
    WebPData d = { bytes, len };
    WebPAnimDecoder *dec = WebPAnimDecoderNew(&d, &o);
    if (!dec) return MU_ERR_DECODE;
    WebPAnimInfo info;
    uint8_t *frame = NULL;
    int ts = 0;
    if (!WebPAnimDecoderGetInfo(dec, &info) || !image_fits((int)info.canvas_width, (int)info.canvas_height)) {
      WebPAnimDecoderDelete(dec);
      return MU_ERR_LIMIT;
    }
    if (!WebPAnimDecoderGetNext(dec, &frame, &ts) || !frame) { WebPAnimDecoderDelete(dec); return MU_ERR_DECODE; }
    size_t size = (size_t)info.canvas_width * (size_t)info.canvas_height * 4u;
    unsigned char *px = malloc(size);
    if (!px) { WebPAnimDecoderDelete(dec); return MU_ERR_PLATFORM; }
    memcpy(px, frame, size);
    WebPAnimDecoderDelete(dec);
    *out = px; *w = (int)info.canvas_width; *h = (int)info.canvas_height;
    return MU_OK;
  }
  int cw = 0, ch = 0, comp = 0;
  if (header_size(bytes, len, &cw, &ch) && !image_fits(cw, ch)) return MU_ERR_LIMIT;
  if (!stbi_info_from_memory((const stbi_uc *)bytes, (int)len, &cw, &ch, &comp)) return MU_ERR_DECODE;
  if (!image_fits(cw, ch)) return MU_ERR_LIMIT;
  unsigned char *px = stbi_load_from_memory((const stbi_uc *)bytes, (int)len, w, h, &comp, 4);
  if (!px) return MU_ERR_DECODE;
  *out = px;
  return MU_OK;
}


// ------------------------------------------------------------ animations
// An animated picture -- a GIF, an APNG, an animated WebP -- keeps every frame
// in memory, decoded once at the size it is shown, and its texture is
// rewritten with the frame the clock is on each time the picture is drawn.
// Drawing one also notes when its next frame is due, so the loop can wake for
// it; a picture nobody draws costs no wakes and no uploads.
//
// Frames are no larger than MU_ANIM_MAX_SIDE on their longer side (a sticker
// or a GIF in a chat is shown far smaller) nor than the box they cover, and
// one animation holds at most MU_ANIM_BUDGET bytes of them: frames past it
// are left out and the animation loops over the ones that fit.
#define MU_ANIM_MAX_SIDE   512
#define MU_ANIM_BUDGET     (48u << 20)
#define MU_ANIM_MAX_FRAMES 2000

typedef struct MuAnim {
  unsigned char *px;      // `frames` frames of w*h*4 bytes, one after another
  int           *end_ms;  // when each frame gives way, counted from the start of a loop
  int            frames;
  int            total_ms;
  int            shown;   // the frame the texture holds
  Uint64         t0;      // when the first loop started; 0 until first drawn
} MuAnim;

static void anim_free(MuAnim *a) {
  if (!a) return;
  free(a->px);
  free(a->end_ms);
  free(a);
}

static uint32_t be32(const uint8_t *b) {
  return ((uint32_t)b[0] << 24) | ((uint32_t)b[1] << 16) | ((uint32_t)b[2] << 8) | b[3];
}

// An APNG says so in an acTL chunk ahead of its first IDAT; a PNG without one,
// or with a single frame, is a still picture.
static int png_animated(const uint8_t *b, size_t len) {
  if (len < 8 || memcmp(b, "\x89PNG\r\n\x1a\n", 8) != 0) return 0;
  size_t at = 8;
  while (at + 12 <= len) {
    uint32_t n = be32(b + at);
    const uint8_t *type = b + at + 4;
    if (memcmp(type, "IDAT", 4) == 0) return 0;
    if (memcmp(type, "acTL", 4) == 0) return n >= 8 && at + 16 <= len && be32(b + at + 8) > 1;
    if (n > len - at - 12) return 0;
    at += 12 + (size_t)n;
  }
  return 0;
}

// A GIF is animated when it holds a second image. Walked block by block,
// skipping colour tables and data sub-blocks, without decoding anything.
static int gif_animated(const uint8_t *b, size_t len) {
  if (len < 13 || (memcmp(b, "GIF87a", 6) != 0 && memcmp(b, "GIF89a", 6) != 0)) return 0;
  size_t at = 13;
  if (b[10] & 0x80) at += 3u * (1u << ((b[10] & 7) + 1));
  int images = 0;
  while (at < len) {
    uint8_t c = b[at++];
    if (c == 0x21) {                 // extension: a label, then sub-blocks
      at++;
    } else if (c == 0x2C) {          // image: descriptor, colour table, code size, sub-blocks
      if (++images > 1) return 1;
      if (at + 9 > len) return 0;
      uint8_t flags = b[at + 8];
      at += 9;
      if (flags & 0x80) at += 3u * (1u << ((flags & 7) + 1));
      at++;
    } else {
      return 0;                      // the trailer, or something that is not GIF
    }
    while (at < len) {
      uint8_t n = b[at++];
      if (n == 0) break;
      at += n;
    }
  }
  return 0;
}

static int webp_animated(const uint8_t *b, size_t len) {
  if (len < 12 || memcmp(b, "RIFF", 4) != 0 || memcmp(b + 8, "WEBP", 4) != 0) return 0;
  WebPBitstreamFeatures f;
  return WebPGetFeatures(b, len, &f) == VP8_STATUS_OK && f.has_animation;
}

// Which animation a file is, by its own header: 0 none, or one of these.
// The decoder is then held to that format, so a file cannot pass as a
// picture here and be read by some other demuxer FFmpeg would probe for.
enum { MU_ANIM_NONE = 0, MU_ANIM_PNG = 1, MU_ANIM_GIF = 2, MU_ANIM_WEBP = 3 };
static int image_animated(const uint8_t *b, size_t len) {
  if (png_animated(b, len)) return MU_ANIM_PNG;
  if (gif_animated(b, len)) return MU_ANIM_GIF;
  if (webp_animated(b, len)) return MU_ANIM_WEBP;
  return MU_ANIM_NONE;
}

// Pictures come from other people, so what decoding one may cost is bounded,
// not only what is kept: the canvas, the source pixels decoded across all
// frames, and the wall time. Past the first two the picture shows still
// (its first frame, decoded the ordinary way); past the time, it moves
// through the frames decoded so far.
#define MU_ANIM_MAX_SOURCE   2048
#define MU_ANIM_WORK_PIXELS  (256u << 20)
#define MU_ANIM_DEADLINE_MS  1500

// Every frame of an animated picture, through FFmpeg, which puts each one
// together the way browsers do (GIF disposal, APNG blending, the WebP
// canvas). The file is local and only ever opened as itself. Frames come out
// RGBA with their alpha, scaled once to the size kept.
static int anim_decode(const char *path, int kind, int cover_w, int cover_h, MuAnim **out,
                       int *ow, int *oh, int *sw, int *sh) {
  AVFormatContext *format = NULL;
  AVCodecContext *decoder = NULL;
  AVPacket *packet = NULL;
  AVFrame *frame = NULL;
  struct SwsContext *scale = NULL;
  MuAnim *a = NULL;
  int rc = MU_ERR_DECODE;
  int cap = 0, room = 0, tw = 0, th = 0, stream = -1;
  size_t frame_bytes = 0;
  AVStream *st = NULL;
  AVDictionary *opts = NULL;
  const char *demuxer = kind == MU_ANIM_PNG ? "apng" : kind == MU_ANIM_GIF ? "gif" : "webp_anim";
  enum AVCodecID want = kind == MU_ANIM_PNG ? AV_CODEC_ID_APNG :
                        kind == MU_ANIM_GIF ? AV_CODEC_ID_GIF : AV_CODEC_ID_WEBP_ANIM;
  const AVInputFormat *input = av_find_input_format(demuxer);
  if (!input) return MU_ERR_DECODE;
  Uint64 started = SDL_GetTicks();
  size_t work = 0;
  av_dict_set(&opts, "protocol_whitelist", "file", 0);
  av_dict_set(&opts, "format_whitelist", demuxer, 0);
  int err = avformat_open_input(&format, path, input, &opts);
  av_dict_free(&opts);
  if (err < 0) return MU_ERR_DECODE;
  if (avformat_find_stream_info(format, NULL) < 0) goto done;
  stream = av_find_best_stream(format, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
  if (stream < 0) goto done;
  st = format->streams[stream];
  if (st->codecpar->codec_id != want) goto done;
  const AVCodec *codec = avcodec_find_decoder(want);
  if (!codec) goto done;
  int w = st->codecpar->width, h = st->codecpar->height;
  if (!image_fits(w, h)) { rc = MU_ERR_LIMIT; goto done; }
  if (w > MU_ANIM_MAX_SOURCE || h > MU_ANIM_MAX_SOURCE) { rc = MU_ERR_LIMIT; goto done; }
  double f = 1.0;
  if (cover_w > 0 && cover_h > 0 && w > cover_w && h > cover_h) {
    double fx = (double)cover_w / (double)w, fy = (double)cover_h / (double)h;
    f = fx > fy ? fx : fy;
  }
  int longest = w > h ? w : h;
  if ((double)longest * f > MU_ANIM_MAX_SIDE) f = (double)MU_ANIM_MAX_SIDE / (double)longest;
  tw = (int)SDL_ceil((double)w * f);
  th = (int)SDL_ceil((double)h * f);
  if (tw < 1) tw = 1;
  if (th < 1) th = 1;
  if (tw > w) tw = w;
  if (th > h) th = h;
  frame_bytes = (size_t)tw * (size_t)th * 4u;
  cap = (int)(MU_ANIM_BUDGET / frame_bytes);
  if (cap < 1) cap = 1;
  if (cap > MU_ANIM_MAX_FRAMES) cap = MU_ANIM_MAX_FRAMES;

  decoder = avcodec_alloc_context3(codec);
  if (!decoder || avcodec_parameters_to_context(decoder, st->codecpar) < 0) goto done;
  decoder->thread_count = 1;
  if (avcodec_open2(decoder, codec, NULL) < 0) goto done;
  packet = av_packet_alloc();
  frame = av_frame_alloc();
  a = (MuAnim *)calloc(1, sizeof(MuAnim));
  if (!packet || !frame || !a) { rc = MU_ERR_PLATFORM; goto done; }

  // A frame's own duration, else the stream's rate, else a tenth of a
  // second. Browsers stretch delays of 10 ms or less to 100 ms, because so
  // many GIFs say 0 and mean "the default"; this does the same.
  double fps = av_q2d(st->avg_frame_rate);
  int fallback_ms = fps > 0.5 ? (int)(1000.0 / fps + 0.5) : 100;
  int draining = 0;
  while (a->frames < cap) {
    // Out of time: keep what was decoded so far, if anything.
    if (SDL_GetTicks() - started > MU_ANIM_DEADLINE_MS) break;
    int got = avcodec_receive_frame(decoder, frame);
    if (got == AVERROR(EAGAIN)) {
      if (draining) break;
      int read = av_read_frame(format, packet);
      if (read < 0) { avcodec_send_packet(decoder, NULL); draining = 1; continue; }
      if (packet->stream_index == stream) avcodec_send_packet(decoder, packet);
      av_packet_unref(packet);
      continue;
    }
    if (got < 0) break;                      // the end, or a frame past repair
    // Every frame is the canvas the header gave; one that is not is a file
    // that lies, and decoding stops there.
    if (frame->width != w || frame->height != h) { av_frame_unref(frame); break; }
    work += (size_t)w * (size_t)h;
    if (work > MU_ANIM_WORK_PIXELS) { av_frame_unref(frame); break; }
    if (a->frames == room) {
      int grow = room == 0 ? 16 : room * 2;
      if (grow > cap) grow = cap;
      unsigned char *px = (unsigned char *)realloc(a->px, frame_bytes * (size_t)grow);
      if (!px) { av_frame_unref(frame); break; }
      a->px = px;
      int *ends = (int *)realloc(a->end_ms, sizeof(int) * (size_t)grow);
      if (!ends) { av_frame_unref(frame); break; }
      a->end_ms = ends;
      room = grow;
    }
    scale = sws_getCachedContext(scale, frame->width, frame->height, (enum AVPixelFormat)frame->format,
                                 tw, th, AV_PIX_FMT_RGBA, SWS_AREA, NULL, NULL, NULL);
    if (!scale) { av_frame_unref(frame); break; }
    uint8_t *dst[4] = { a->px + frame_bytes * (size_t)a->frames, NULL, NULL, NULL };
    int dst_line[4] = { tw * 4, 0, 0, 0 };
    sws_scale(scale, (const uint8_t * const *)frame->data, frame->linesize, 0, frame->height, dst, dst_line);
    int ms = frame->duration > 0
      ? (int)av_rescale_q(frame->duration, st->time_base, (AVRational){ 1, 1000 }) : fallback_ms;
    if (ms <= 10) ms = 100;
    a->total_ms += ms;
    a->end_ms[a->frames] = a->total_ms;
    a->frames++;
    av_frame_unref(frame);
  }
  if (a->frames == 0) goto done;
  *out = a; a = NULL;
  *ow = tw; *oh = th; *sw = w; *sh = h;
  rc = MU_OK;
done:
  if (a) anim_free(a);
  if (scale) sws_freeContext(scale);
  if (frame) av_frame_free(&frame);
  if (packet) av_packet_free(&packet);
  if (decoder) avcodec_free_context(&decoder);
  if (format) avformat_close_input(&format);
  return rc;
}

// The texture starts on the first frame; anim_step moves it on.
static int anim_adopt(MuWin *ws, int win, MuAnim *a, int w, int h, int src_w, int src_h) {
  SDL_Texture *tex = SDL_CreateTexture(ws->r, SDL_PIXELFORMAT_RGBA32, SDL_TEXTUREACCESS_STREAMING, w, h);
  if (!tex) { anim_free(a); return MU_ERR_PLATFORM; }
  SDL_SetTextureBlendMode(tex, SDL_BLENDMODE_BLEND);
  SDL_UpdateTexture(tex, NULL, a->px, w * 4);
  for (int i = 0; i < MU_MAX_IMAGE; i++) {
    if (g_image[i].used) continue;
    g_image[i].tex = tex; g_image[i].win = win;
    g_image[i].w = w; g_image[i].h = h;
    g_image[i].src_w = src_w; g_image[i].src_h = src_h;
    g_image[i].bytes = (size_t)w * (size_t)h * 4u * (size_t)(a->frames + 1);
    g_image[i].anim = a;
    g_image[i].gen = (g_image[i].gen + 1) & 0x7ffff;
    g_image[i].used = 1;
    return mu_pack(i, g_image[i].gen);
  }
  SDL_DestroyTexture(tex);
  anim_free(a);
  return MU_ERR_FULL;
}

// Put the frame the clock is on into the texture, and note when the next one
// is due. Every picture starts its first loop when it is first drawn.
static void anim_step(MuWin *ws, MuImage *s) {
  MuAnim *a = s->anim;
  if (!a || a->frames < 2 || a->total_ms <= 0) return;
  Uint64 now = SDL_GetTicks();
  if (a->t0 == 0) a->t0 = now;
  int t = (int)((now - a->t0) % (Uint64)a->total_ms);
  int f = 0;
  while (f < a->frames - 1 && t >= a->end_ms[f]) f++;
  if (f != a->shown) {
    SDL_UpdateTexture(s->tex, NULL, a->px + (size_t)f * (size_t)s->w * (size_t)s->h * 4u, s->w * 4);
    a->shown = f;
  }
  Uint64 due = now + (Uint64)(a->end_ms[f] - t);
  if (ws->anim_at == 0 || due < ws->anim_at) ws->anim_at = due;
}

// How many milliseconds until an animation drawn into `win` since the last
// ask shows its next frame: 0 when it is already due, -1 when none was drawn.
// Asking forgets: the next frame's drawing notes the next due time.
int mu_image_anim_due(int win) {
  MuWin *ws = win_of(win);
  if (!ws) return MU_ERR_HANDLE;
  if (ws->anim_at == 0) return -1;
  Uint64 at = ws->anim_at, now = SDL_GetTicks();
  ws->anim_at = 0;
  return at <= now ? 0 : (int)(at - now);
}

// Frames an image holds: 1 for a still picture.
int mu_image_frames(int img) {
  MuImage *s = image_of(img);
  if (!s) return MU_ERR_HANDLE;
  return s->anim ? s->anim->frames : 1;
}

// mu_image_load for a picture shown in a box of cover_w x cover_h pixels: one
// larger than that in both directions is kept only as large as it takes to
// cover the box. 0 for either side keeps every pixel.
int mu_image_load_within(int win, const uint8_t *path, size_t len, int cover_w, int cover_h) {
  MuWin *ws = win_of(win);
  if (!ws) return MU_ERR_HANDLE;
  if (cover_w < 0 || cover_h < 0) return MU_ERR_ARG;
  char buf[1024];
  if (len >= sizeof(buf)) return MU_ERR_ARG;
  SDL_memcpy(buf, path, len); buf[len] = '\0';

  size_t size = 0;
  void *data = SDL_LoadFile(buf, &size);
  if (!data) return MU_ERR_IO;
  // An animation keeps all its frames; one FFmpeg cannot read is shown still,
  // its first frame, as before.
  int kind = image_animated((const uint8_t *)data, size);
  if (kind != MU_ANIM_NONE) {
    MuAnim *a = NULL;
    int aw = 0, ah = 0, sw = 0, sh = 0;
    // An animation that cannot be decoded within bounds shows still, from the
    // ordinary decoder, which has its own limits.
    int arc = anim_decode(buf, kind, cover_w, cover_h, &a, &aw, &ah, &sw, &sh);
    if (arc == MU_OK) { SDL_free(data); return anim_adopt(ws, win, a, aw, ah, sw, sh); }
  }
  int w = 0, h = 0;
  unsigned char *px = NULL;
  int rc = image_decode(data, size, &px, &w, &h);
  SDL_free(data);
  if (rc != MU_OK) return rc;
  return image_adopt_within(ws, win, px, w, h, cover_w, cover_h);
}

// Decoded on the script thread and uploaded immediately: an image handle is
// only ever used for drawing, so there is nothing to gain from keeping the
// pixels around after the upload.
int mu_image_load(int win, const uint8_t *path, size_t len) {
  return mu_image_load_within(win, path, len, 0, 0);
}

// The same decoder over bytes already in hand -- an avatar off a socket, an
// icon out of an archive -- so callers never need a temporary file.
int mu_image_decode(int win, const uint8_t *bytes, size_t len) {
  MuWin *ws = win_of(win);
  if (!ws) return MU_ERR_HANDLE;
  int w = 0, h = 0;
  unsigned char *px = NULL;
  int rc = image_decode(bytes, len, &px, &w, &h);
  if (rc != MU_OK) return rc;
  return image_adopt(ws, win, px, w, h);
}

int mu_image_width(int img)  { MuImage *s = image_of(img); return s ? s->w : MU_ERR_HANDLE; }
int mu_image_height(int img) { MuImage *s = image_of(img); return s ? s->h : MU_ERR_HANDLE; }
// The picture's own size, which a shrunk image no longer has.
int mu_image_source_width(int img)  { MuImage *s = image_of(img); return s ? s->src_w : MU_ERR_HANDLE; }
int mu_image_source_height(int img) { MuImage *s = image_of(img); return s ? s->src_h : MU_ERR_HANDLE; }
// Bytes of texture an image holds.
int mu_image_bytes(int img) { MuImage *s = image_of(img); return s ? (int)s->bytes : MU_ERR_HANDLE; }

// Source rect (sx,sy,sw,sh) lets one decoded sheet back many drawn regions;
// pass sw <= 0 to mean "the whole image".
// A texture drawn into a rounded rectangle: a fan of textured triangles
// filling the shape to half a pixel inside its edge, and a one-pixel strip
// around it whose outer side is transparent, so the rim is smooth like
// mu_fill_round_rect's. `src` is the part of the texture to show (NULL for
// all of it); the radius is clamped to half the shorter side.
#define MU_ROUND_SEGMENTS 16
static int draw_texture_round(SDL_Renderer *r, SDL_Texture *tex, const SDL_FRect *src,
                              const SDL_FRect *dst, int radius, uint8_t alpha) {
  float tw = 0, th = 0;
  if (!SDL_GetTextureSize(tex, &tw, &th) || tw <= 0 || th <= 0) return MU_ERR_PLATFORM;
  SDL_FRect part = src ? *src : (SDL_FRect){ 0, 0, tw, th };
  float maxr = (dst->w < dst->h ? dst->w : dst->h) / 2.0f;
  float rad = (float)radius > maxr ? maxr : (float)radius;
  int seg = (int)(rad / 2.0f);
  if (seg < 3) seg = 3;
  if (seg > MU_ROUND_SEGMENTS) seg = MU_ROUND_SEGMENTS;
  enum { MAXP = 4 * (MU_ROUND_SEGMENTS + 1) };
  float px[MAXP], py[MAXP], nx[MAXP], ny[MAXP];
  int n = 0;
  // Corners clockwise from the top left; each arc runs a quarter turn.
  const float cx[4] = { dst->x + rad, dst->x + dst->w - rad, dst->x + dst->w - rad, dst->x + rad };
  const float cy[4] = { dst->y + rad, dst->y + rad, dst->y + dst->h - rad, dst->y + dst->h - rad };
  const float start[4] = { SDL_PI_F, 1.5f * SDL_PI_F, 0.0f, 0.5f * SDL_PI_F };
  for (int c = 0; c < 4; c++) {
    for (int i = 0; i <= seg; i++) {
      float a = start[c] + 0.5f * SDL_PI_F * (float)i / (float)seg;
      nx[n] = SDL_cosf(a); ny[n] = SDL_sinf(a);
      px[n] = cx[c] + rad * nx[n]; py[n] = cy[c] + rad * ny[n];
      n++;
    }
  }
  SDL_Vertex v[1 + 2 * MAXP];
  int idx[9 * MAXP];
  SDL_FColor solid = { 1, 1, 1, (float)alpha / 255.0f };
  SDL_FColor clear = { 1, 1, 1, 0 };
  float mx = dst->x + dst->w / 2, my = dst->y + dst->h / 2;
#define MU_UV(X, Y) (SDL_FPoint){ (part.x + ((X) - dst->x) / dst->w * part.w) / tw, \
                                  (part.y + ((Y) - dst->y) / dst->h * part.h) / th }
  v[0] = (SDL_Vertex){ { mx, my }, solid, MU_UV(mx, my) };
  for (int i = 0; i < n; i++) {
    float ix = px[i] - 0.5f * nx[i], iy = py[i] - 0.5f * ny[i];
    float ox = px[i] + 0.5f * nx[i], oy = py[i] + 0.5f * ny[i];
    v[1 + 2 * i] = (SDL_Vertex){ { ix, iy }, solid, MU_UV(ix, iy) };
    v[2 + 2 * i] = (SDL_Vertex){ { ox, oy }, clear, MU_UV(ox, oy) };
  }
#undef MU_UV
  int k = 0;
  for (int i = 0; i < n; i++) {
    int j = (i + 1) % n;
    int in_i = 1 + 2 * i, out_i = 2 + 2 * i, in_j = 1 + 2 * j, out_j = 2 + 2 * j;
    idx[k++] = 0; idx[k++] = in_i; idx[k++] = in_j;
    idx[k++] = in_i; idx[k++] = out_i; idx[k++] = out_j;
    idx[k++] = in_i; idx[k++] = out_j; idx[k++] = in_j;
  }
  SDL_BlendMode was = SDL_BLENDMODE_NONE;
  SDL_GetTextureBlendMode(tex, &was);
  SDL_SetTextureBlendMode(tex, SDL_BLENDMODE_BLEND);
  SDL_SetTextureAlphaMod(tex, 255);
  bool ok = SDL_RenderGeometry(r, tex, v, 1 + 2 * n, idx, k);
  SDL_SetTextureBlendMode(tex, was);
  return ok ? MU_OK : MU_ERR_PLATFORM;
}

int mu_image_draw(int win, int img, int x, int y, int w, int h,
                  int sx, int sy, int sw, int sh, uint8_t alpha) {
  MuWin *ws = win_of(win);
  MuImage *is = image_of(img);
  if (!ws || !is) return MU_ERR_HANDLE;
  if (is->win != win) return MU_ERR_ARG;      // textures do not cross renderers
  anim_step(ws, is);
  SDL_FRect dst = { (float)x, (float)y, (float)w, (float)h };
  SDL_SetTextureAlphaMod(is->tex, alpha);
  if (sw > 0 && sh > 0) {
    SDL_FRect src = { (float)sx, (float)sy, (float)sw, (float)sh };
    return SDL_RenderTexture(ws->r, is->tex, &src, &dst) ? MU_OK : MU_ERR_PLATFORM;
  }
  return SDL_RenderTexture(ws->r, is->tex, NULL, &dst) ? MU_OK : MU_ERR_PLATFORM;
}

// mu_image_draw with the corners rounded to `radius`.
int mu_image_draw_round(int win, int img, int x, int y, int w, int h,
                        int sx, int sy, int sw, int sh, int radius, uint8_t alpha) {
  if (radius <= 0) return mu_image_draw(win, img, x, y, w, h, sx, sy, sw, sh, alpha);
  MuWin *ws = win_of(win);
  MuImage *is = image_of(img);
  if (!ws || !is) return MU_ERR_HANDLE;
  if (is->win != win) return MU_ERR_ARG;
  if (w <= 0 || h <= 0) return MU_OK;
  anim_step(ws, is);
  SDL_FRect dst = { (float)x, (float)y, (float)w, (float)h };
  SDL_FRect src = { (float)sx, (float)sy, (float)sw, (float)sh };
  return draw_texture_round(ws->r, is->tex, sw > 0 && sh > 0 ? &src : NULL, &dst, radius, alpha);
}

int mu_image_close(int img) {
  MuImage *s = image_of(img);
  if (!s) return MU_ERR_HANDLE;
  SDL_DestroyTexture(s->tex);
  anim_free(s->anim);
  s->used = 0; s->tex = NULL; s->bytes = 0; s->anim = NULL;
  return MU_OK;
}

int mu_image_count(void) {
  int n = 0;
  for (int i = 0; i < MU_MAX_IMAGE; i++) if (g_image[i].used) n++;
  return n;
}

// --------------------------------------------------------------------- tray

static MuTray *tray_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_TRAY) return NULL;
  MuTray *t = &g_tray[i];
  if (!t->used || t->gen != mu_gen(h)) return NULL;
  return t;
}

static MuTrayEntry *tray_entry_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_TRAY_ENTRY) return NULL;
  MuTrayEntry *e = &g_tray_entry[i];
  if (!e->used || e->gen != mu_gen(h)) return NULL;
  return e;
}

static int tray_copy(char *dst, size_t cap, const uint8_t *src, size_t len) {
  if (len >= cap || (len && !src)) return 0;
  if (len) memcpy(dst, src, len);
  dst[len] = '\0';
  return 1;
}

static void tray_post(int entry) {
  SDL_Event event;
  SDL_zero(event);
  event.type = g_tray_event;
  event.user.code = entry;
  mu_push_event(&event);
}

static void SDLCALL tray_callback(void *userdata, SDL_TrayEntry *native_entry) {
  int h = (int)(intptr_t)userdata;
  MuTrayEntry *e = tray_entry_of(h);
  if (!e || e->entry != native_entry || !e->enabled || e->kind == 2) return;
  if (e->kind == 1) e->checked = SDL_GetTrayEntryChecked(native_entry) ? 1 : 0;
  tray_post(h);
}

// Takes ownership of no caller memory. SDL copies the surface synchronously;
// the decoded pixels and temporary surface are gone before this call returns.
int mu_tray_create(const uint8_t *icon_path, size_t icon_len,
                   const uint8_t *tooltip, size_t tooltip_len) {
  if (!g_ready) return MU_ERR_INIT;
  char tip[256];
  if (!tray_copy(tip, sizeof(tip), tooltip, tooltip_len)) return MU_ERR_ARG;

  int slot = -1;
  for (int i = 0; i < MU_MAX_TRAY; i++) if (!g_tray[i].used) { slot = i; break; }
  if (slot < 0) return MU_ERR_FULL;

  SDL_Tray *native_tray = NULL;
  SDL_TrayMenu *native_menu = NULL;
  if (!g_tray_test) {
    SDL_Surface *icon = NULL;
    unsigned char *pixels = NULL;
    if (icon_len) {
      char path[1024];
      if (!tray_copy(path, sizeof(path), icon_path, icon_len)) return MU_ERR_ARG;
      size_t size = 0;
      void *data = SDL_LoadFile(path, &size);
      if (!data) return MU_ERR_IO;
      int w = 0, h = 0;
      int decoded = image_decode(data, size, &pixels, &w, &h);
      SDL_free(data);
      if (decoded != MU_OK) return decoded;
      icon = SDL_CreateSurfaceFrom(w, h, SDL_PIXELFORMAT_RGBA32, pixels, w * 4);
      if (!icon) { stbi_image_free(pixels); return MU_ERR_PLATFORM; }
    }
    native_tray = SDL_CreateTray(icon, tip[0] ? tip : NULL);
    if (icon) SDL_DestroySurface(icon);
    if (pixels) stbi_image_free(pixels);
    if (!native_tray) return MU_ERR_PLATFORM;
    native_menu = SDL_CreateTrayMenu(native_tray);
    if (!native_menu) { SDL_DestroyTray(native_tray); return MU_ERR_PLATFORM; }
  }

  MuTray *t = &g_tray[slot];
  t->tray = native_tray;
  t->menu = native_menu;
  t->used = 1;
  t->next_order = 0;
  t->gen = (t->gen + 1) & 0x7ffff;
  return mu_pack(slot, t->gen);
}

static void tray_release(int tray, MuTray *t) {
  for (int i = 0; i < MU_MAX_TRAY_ENTRY; i++) {
    MuTrayEntry *e = &g_tray_entry[i];
    if (e->used && e->tray == tray) {
      e->used = 0;
      e->entry = NULL;
      e->label[0] = '\0';
    }
  }
  if (t->tray) SDL_DestroyTray(t->tray);
  t->tray = NULL;
  t->menu = NULL;
  t->used = 0;
  t->next_order = 0;
}

int mu_tray_destroy(int tray) {
  MuTray *t = tray_of(tray);
  if (!t) return MU_ERR_HANDLE;
  tray_release(tray, t);
  return MU_OK;
}

int mu_tray_entry_add(int tray, int kind, const uint8_t *label, size_t label_len,
                      int enabled, int checked) {
  MuTray *t = tray_of(tray);
  if (!t) return MU_ERR_HANDLE;
  if (kind < 0 || kind > 2 || (kind != 2 && !label_len) || (kind == 2 && label_len)) return MU_ERR_ARG;

  int slot = -1;
  for (int i = 0; i < MU_MAX_TRAY_ENTRY; i++) if (!g_tray_entry[i].used) { slot = i; break; }
  if (slot < 0) return MU_ERR_FULL;
  char text[MU_TRAY_LABEL_MAX + 1];
  if (!tray_copy(text, sizeof(text), label, label_len)) return MU_ERR_ARG;

  SDL_TrayEntry *native_entry = NULL;
  SDL_TrayEntryFlags flags = kind == 1 ? SDL_TRAYENTRY_CHECKBOX : SDL_TRAYENTRY_BUTTON;
  if (!enabled) flags |= SDL_TRAYENTRY_DISABLED;
  if (kind == 1 && checked) flags |= SDL_TRAYENTRY_CHECKED;
  if (!g_tray_test) {
    native_entry = SDL_InsertTrayEntryAt(t->menu, -1, kind == 2 ? NULL : text, flags);
    if (!native_entry) return MU_ERR_PLATFORM;
  }

  MuTrayEntry *e = &g_tray_entry[slot];
  e->entry = native_entry;
  e->tray = tray;
  e->kind = kind;
  e->enabled = enabled ? 1 : 0;
  e->checked = kind == 1 && checked ? 1 : 0;
  e->order = t->next_order++;
  SDL_strlcpy(e->label, text, sizeof(e->label));
  e->used = 1;
  e->gen = (e->gen + 1) & 0x7ffff;
  int handle = mu_pack(slot, e->gen);
  if (native_entry && kind != 2)
    SDL_SetTrayEntryCallback(native_entry, tray_callback, (void *)(intptr_t)handle);
  return handle;
}

int mu_tray_entry_remove(int entry) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e) return MU_ERR_HANDLE;
  if (e->entry) SDL_RemoveTrayEntry(e->entry);
  e->entry = NULL;
  e->used = 0;
  e->label[0] = '\0';
  return MU_OK;
}

int mu_tray_entry_set_label(int entry, const uint8_t *label, size_t len) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e) return MU_ERR_HANDLE;
  if (e->kind == 2 || !len || !tray_copy(e->label, sizeof(e->label), label, len)) return MU_ERR_ARG;
  if (e->entry) SDL_SetTrayEntryLabel(e->entry, e->label);
  return MU_OK;
}

int mu_tray_entry_set_enabled(int entry, int enabled) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e) return MU_ERR_HANDLE;
  if (e->kind == 2) return MU_ERR_ARG;
  e->enabled = enabled ? 1 : 0;
  if (e->entry) SDL_SetTrayEntryEnabled(e->entry, e->enabled != 0);
  return MU_OK;
}

int mu_tray_entry_set_checked(int entry, int checked) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e) return MU_ERR_HANDLE;
  if (e->kind != 1) return MU_ERR_ARG;
  e->checked = checked ? 1 : 0;
  if (e->entry) SDL_SetTrayEntryChecked(e->entry, e->checked != 0);
  return MU_OK;
}

int mu_tray_entry_enabled(int entry) {
  MuTrayEntry *e = tray_entry_of(entry);
  return e ? e->enabled : MU_ERR_HANDLE;
}

int mu_tray_entry_checked(int entry) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e) return MU_ERR_HANDLE;
  return e->kind == 1 ? e->checked : MU_ERR_ARG;
}

int mu_tray_entry_kind(int entry) {
  MuTrayEntry *e = tray_entry_of(entry);
  return e ? e->kind : MU_ERR_HANDLE;
}

int mu_tray_entry_byte(int entry, int pos) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e || pos < 0) return MU_ERR_HANDLE;
  size_t len = strlen(e->label);
  return (size_t)pos < len ? (unsigned char)e->label[pos] : -1;
}

int mu_tray_count(void) {
  if (!g_ready) return MU_ERR_INIT;
  int count = 0;
  for (int i = 0; i < MU_MAX_TRAY; i++) if (g_tray[i].used) count++;
  return count;
}

int mu_tray_entry_count(int tray) {
  if (!tray_of(tray)) return MU_ERR_HANDLE;
  int count = 0;
  for (int i = 0; i < MU_MAX_TRAY_ENTRY; i++)
    if (g_tray_entry[i].used && g_tray_entry[i].tray == tray) count++;
  return count;
}

int mu_tray_entry_nth(int tray, int nth) {
  if (!tray_of(tray)) return MU_ERR_HANDLE;
  if (nth < 0) return MU_ERR_ARG;
  int after = -1;
  while (nth-- >= 0) {
    int best = -1;
    for (int i = 0; i < MU_MAX_TRAY_ENTRY; i++) {
      MuTrayEntry *e = &g_tray_entry[i];
      if (!e->used || e->tray != tray || e->order <= after) continue;
      if (best < 0 || e->order < g_tray_entry[best].order) best = i;
    }
    if (best < 0) return MU_ERR_ARG;
    after = g_tray_entry[best].order;
    if (nth < 0) return mu_pack(best, g_tray_entry[best].gen);
  }
  return MU_ERR_ARG;
}

// Deterministic test hook. The event is queued, rather than invoking script
// directly, so callback order and the loop's wake-up path are both exercised.
int mu_tray_entry_click(int entry) {
  MuTrayEntry *e = tray_entry_of(entry);
  if (!e) return MU_ERR_HANDLE;
  if (!g_tray_test) return MU_ERR_ARG;
  if (!e->enabled || e->kind == 2) return MU_OK;
  if (e->kind == 1) e->checked = e->checked ? 0 : 1;
  tray_post(entry);
  return MU_OK;
}

// ------------------------------------------------------------------- media

// Playback lives in libmpv: demuxing, decoding, the clock and audio output are
// its, and the platform's audio stack sits behind its `ao`.
//
// Video takes one of two roads. Where SDL renders with OpenGL, mpv draws each
// frame on the GPU, decoded there too, straight into the texture the app
// draws: in a GL context of the window's own that shares textures with the
// renderer's, so mpv never disturbs the renderer's GL state, through a
// framebuffer on that texture, with a fence the renderer waits on before it
// samples the frame. Nothing crosses to the CPU. Anywhere else (another
// renderer, or any step of that set-up failing) mpv's software render API
// converts each frame to RGB on the CPU and this side uploads it to a
// streaming texture, which costs a core's worth at 4K.
//
// MULLION_MEDIA_TEST routes audio to mpv's null output: the clock still runs
// in real time, nothing reaches a device, and a test needs no sound card.
#define MU_WAVE_MAX_BINS 256
typedef struct {
  mpv_handle         *h;
  mpv_render_context *rc;
  SDL_Texture        *tex;
  unsigned char      *buf;
  size_t              stride;
  int                 win, gen, used;
  int                 w, h_px;           // display size of the frame; 0 for audio-only
  int                 loaded;            // the file's streams are known
  int                 failed;            // loading or playback broke; `err` says how
  int                 ended;
  int                 seeking;           // a seek was issued and mpv has not restarted from it
  int                 frames;            // frames uploaded so far
  int                 gl;                // drawn by mpv on the GPU into `tex` through `fbo`
  GLuint              fbo;
  // mpv's properties as it last reported them. Reading one from mpv waits for
  // its core, which is busy for 100-200 ms while a file opens, a decoder
  // starts or a clip loops, so they are observed and kept here instead.
  int64_t             p_w, p_h, p_dw, p_dh;
  int                 p_pause, p_eof;
  double              p_speed, p_dur, p_pos;
  double              seek_to;           // where the clock reads after a seek
  int                 pos_fresh;         // mpv has reported the clock since it took the seek
  int                 pause_writes;      // pause/speed changes mpv has not
  int                 speed_writes;      // answered yet; its reports wait
  int                 seek_writes;       // seeks mpv has not answered yet
  int                 load_reads;        // sizes and length asked for on load
  // After a seek lands, the end is asked for a few times: paused, nothing makes
  // mpv report it, and a seek past the end reaches it just after landing.
  int                 eof_tag, eof_reading;
  Uint64              eof_last, eof_until;
  Uint64              restart_at;        // mpv restarted from a seek; its frame is due
  char                err[160];
  char                path[1024];
  SDL_Thread         *wave_thread;
  SDL_AtomicInt       wave_state;         // 0 absent, 1 working, 2 ready, -1 failed
  SDL_AtomicInt       wave_cancel;
  int                 wave_bins;
  int                 wave_count;
  int                 wave_peak[MU_WAVE_MAX_BINS];
  char                wave_err[160];
  SDL_AtomicInt       woke;
} MuMedia;

static MuMedia g_media[MU_MAX_MEDIA];

static MuMedia *media_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_MEDIA) return NULL;
  MuMedia *m = &g_media[i];
  if (!m->used || m->gen != mu_gen(h)) return NULL;
  return m;
}

// Runs on mpv's threads, for client events and for "a new frame is ready"
// alike. It may not touch mpv and must be quick, so it does one thing: wake
// the main loop, which polls. One wake is enough until it has been served.
static void media_wake(void *ctx) {
  MuMedia *m = (MuMedia *)ctx;
  if (!SDL_CompareAndSwapAtomicInt(&m->woke, 0, 1)) return;
  SDL_Event e;
  SDL_zero(e);
  e.type = g_media_event;
  mu_push_event(&e);
}

// Waveform analysis is deliberately separate from playback's clock. It runs
// once, lazily, on a worker and retains peaks rather than PCM: 4,096 ten-ms
// source buckets compact pairwise as a file grows, then reduce into the
// caller's at-most-256 bins. Long recordings therefore cost fixed memory.
#define MU_WAVE_SOURCE_BINS 4096
typedef struct {
  int peak[MU_WAVE_SOURCE_BINS];
  int count;
  int group;
  int pending_count;
  int pending_peak;
  int window_samples;
  int window_count;
  int window_peak;
} MuWaveSource;

static void wave_compact(MuWaveSource *s) {
  int out = 0;
  for (int i = 0; i < s->count; i += 2) {
    int peak = s->peak[i];
    if (i + 1 < s->count && s->peak[i + 1] > peak) peak = s->peak[i + 1];
    s->peak[out++] = peak;
  }
  s->count = out;
  if (s->group <= 0x3fffffff) s->group *= 2;
}

static void wave_append(MuWaveSource *s, int peak) {
  if (s->count >= MU_WAVE_SOURCE_BINS) wave_compact(s);
  s->peak[s->count++] = peak;
}

static void wave_push_window(MuWaveSource *s, int peak) {
  if (peak > s->pending_peak) s->pending_peak = peak;
  s->pending_count++;
  if (s->pending_count >= s->group) {
    wave_append(s, s->pending_peak);
    s->pending_count = 0;
    s->pending_peak = 0;
  }
}

static void wave_flush_window(MuWaveSource *s) {
  if (s->window_count > 0) wave_push_window(s, s->window_peak);
  s->window_count = 0;
  s->window_peak = 0;
}

static int wave_sample_x1000(const uint8_t *p, enum AVSampleFormat fmt) {
  double value = 0.0;
  if (fmt == AV_SAMPLE_FMT_U8) {
    value = ((double)*p - 128.0) / 128.0;
  } else if (fmt == AV_SAMPLE_FMT_S16) {
    int16_t sample; SDL_memcpy(&sample, p, sizeof(sample));
    value = (double)sample / 32768.0;
  } else if (fmt == AV_SAMPLE_FMT_S32) {
    int32_t sample; SDL_memcpy(&sample, p, sizeof(sample));
    value = (double)sample / 2147483648.0;
  } else if (fmt == AV_SAMPLE_FMT_S64) {
    int64_t sample; SDL_memcpy(&sample, p, sizeof(sample));
    value = (double)sample / 9223372036854775808.0;
  } else if (fmt == AV_SAMPLE_FMT_FLT) {
    float sample; SDL_memcpy(&sample, p, sizeof(sample)); value = sample;
  } else if (fmt == AV_SAMPLE_FMT_DBL) {
    double sample; SDL_memcpy(&sample, p, sizeof(sample)); value = sample;
  }
  if (value < 0.0) value = -value;
  if (value >= 1.0) return 1000;
  return (int)(value * 1000.0 + 0.5);
}

static int wave_frame(MuWaveSource *s, const AVFrame *frame) {
  enum AVSampleFormat fmt = (enum AVSampleFormat)frame->format;
  enum AVSampleFormat packed = av_get_packed_sample_fmt(fmt);
  int bytes = av_get_bytes_per_sample(packed);
  int channels = frame->ch_layout.nb_channels;
  int rate = frame->sample_rate;
  if (bytes <= 0 || channels <= 0 || rate <= 0 || !frame->extended_data) return -1;
  int window = rate / 100;
  if (window < 1) window = 1;
  if (s->window_samples != 0 && s->window_samples != window) wave_flush_window(s);
  s->window_samples = window;
  int planar = av_sample_fmt_is_planar(fmt);
  for (int i = 0; i < frame->nb_samples; i++) {
    int peak = 0;
    for (int channel = 0; channel < channels; channel++) {
      const uint8_t *p = planar
        ? frame->extended_data[channel] + (size_t)i * (size_t)bytes
        : frame->extended_data[0] + ((size_t)i * (size_t)channels + (size_t)channel) * (size_t)bytes;
      int sample = wave_sample_x1000(p, packed);
      if (sample > peak) peak = sample;
    }
    if (peak > s->window_peak) s->window_peak = peak;
    if (++s->window_count >= s->window_samples) wave_flush_window(s);
  }
  return 0;
}

static void wave_error(MuMedia *m, const char *action, int code) {
  char detail[96];
  if (code < 0 && av_strerror(code, detail, sizeof(detail)) == 0)
    SDL_snprintf(m->wave_err, sizeof(m->wave_err), "%s: %s", action, detail);
  else
    SDL_snprintf(m->wave_err, sizeof(m->wave_err), "%s", action);
  SDL_SetAtomicInt(&m->wave_state, -1);
  media_wake(m);
}

static int media_wave_thread(void *data) {
  MuMedia *m = (MuMedia *)data;
  AVFormatContext *format = NULL;
  AVCodecContext *decoder = NULL;
  AVPacket *packet = NULL;
  AVFrame *frame = NULL;
  MuWaveSource source;
  SDL_zero(source); source.group = 1;
  const char *failed = NULL;
  int failure_code = 0;
  int cancelled = 0;

  // Like the player: this file and nothing it may point to elsewhere.
  AVDictionary *open_opts = NULL;
  av_dict_set(&open_opts, "protocol_whitelist", "file", 0);
  int rc = avformat_open_input(&format, m->path, NULL, &open_opts);
  av_dict_free(&open_opts);
  if (rc < 0) { failed = "waveform open"; failure_code = rc; goto done; }
  rc = avformat_find_stream_info(format, NULL);
  if (rc < 0) { failed = "waveform stream info"; failure_code = rc; goto done; }
  int stream = av_find_best_stream(format, AVMEDIA_TYPE_AUDIO, -1, -1, NULL, 0);
  if (stream < 0) { failed = "media has no audio stream"; failure_code = stream; goto done; }
  const AVCodec *codec = avcodec_find_decoder(format->streams[stream]->codecpar->codec_id);
  if (!codec) { failed = "waveform decoder is unavailable"; goto done; }
  decoder = avcodec_alloc_context3(codec);
  if (!decoder) { failed = "waveform decoder allocation failed"; goto done; }
  rc = avcodec_parameters_to_context(decoder, format->streams[stream]->codecpar);
  if (rc < 0) { failed = "waveform decoder setup"; failure_code = rc; goto done; }
  rc = avcodec_open2(decoder, codec, NULL);
  if (rc < 0) { failed = "waveform decoder open"; failure_code = rc; goto done; }
  packet = av_packet_alloc(); frame = av_frame_alloc();
  if (!packet || !frame) { failed = "waveform frame allocation failed"; goto done; }

  while ((rc = av_read_frame(format, packet)) >= 0) {
    if (SDL_GetAtomicInt(&m->wave_cancel)) { cancelled = 1; break; }
    if (packet->stream_index == stream) {
      rc = avcodec_send_packet(decoder, packet);
      if (rc < 0 && rc != AVERROR(EAGAIN)) {
        failed = "waveform decode input"; failure_code = rc;
        av_packet_unref(packet); goto done;
      }
      for (;;) {
        rc = avcodec_receive_frame(decoder, frame);
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) break;
        if (rc < 0) { failed = "waveform decode"; failure_code = rc; av_packet_unref(packet); goto done; }
        if (wave_frame(&source, frame) < 0) {
          failed = "waveform sample format is unsupported";
          av_frame_unref(frame); av_packet_unref(packet); goto done;
        }
        av_frame_unref(frame);
        if (SDL_GetAtomicInt(&m->wave_cancel)) { cancelled = 1; break; }
      }
    }
    av_packet_unref(packet);
    if (cancelled) break;
  }
  if (!cancelled && rc != AVERROR_EOF) {
    failed = "waveform read"; failure_code = rc; goto done;
  }
  if (!cancelled) {
    rc = avcodec_send_packet(decoder, NULL);
    if (rc < 0 && rc != AVERROR_EOF) { failed = "waveform decoder flush"; failure_code = rc; goto done; }
    for (;;) {
      rc = avcodec_receive_frame(decoder, frame);
      if (rc == AVERROR_EOF || rc == AVERROR(EAGAIN)) break;
      if (rc < 0) { failed = "waveform decode flush"; failure_code = rc; goto done; }
      if (wave_frame(&source, frame) < 0) {
        failed = "waveform sample format is unsupported"; av_frame_unref(frame); goto done;
      }
      av_frame_unref(frame);
    }
    wave_flush_window(&source);
    if (source.pending_count > 0) wave_append(&source, source.pending_peak);
    if (source.count == 0) { failed = "audio stream contains no samples"; goto done; }

    int count = source.count < m->wave_bins ? source.count : m->wave_bins;
    SDL_memset(m->wave_peak, 0, sizeof(m->wave_peak));
    for (int i = 0; i < source.count; i++) {
      int bin = (int)((int64_t)i * count / source.count);
      if (bin >= count) bin = count - 1;
      if (source.peak[i] > m->wave_peak[bin]) m->wave_peak[bin] = source.peak[i];
    }
    m->wave_count = count;
    SDL_SetAtomicInt(&m->wave_state, 2);
    media_wake(m);
  }

done:
  if (frame) av_frame_free(&frame);
  if (packet) av_packet_free(&packet);
  if (decoder) avcodec_free_context(&decoder);
  if (format) avformat_close_input(&format);
  if (!cancelled && failed) wave_error(m, failed, failure_code);
  return 0;
}

// The few GL entry points the GPU road needs, looked up once.
typedef void   (APIENTRY *mu_gl_gen_fb_t)(GLsizei, GLuint *);
typedef void   (APIENTRY *mu_gl_del_fb_t)(GLsizei, const GLuint *);
typedef void   (APIENTRY *mu_gl_bind_fb_t)(GLenum, GLuint);
typedef void   (APIENTRY *mu_gl_fb_tex_t)(GLenum, GLenum, GLenum, GLuint, GLint);
typedef GLenum (APIENTRY *mu_gl_fb_status_t)(GLenum);
typedef GLsync (APIENTRY *mu_gl_fence_t)(GLenum, GLbitfield);
typedef void   (APIENTRY *mu_gl_wait_sync_t)(GLsync, GLbitfield, GLuint64);
typedef void   (APIENTRY *mu_gl_del_sync_t)(GLsync);
typedef void   (APIENTRY *mu_gl_flush_t)(void);
typedef void   (APIENTRY *mu_gl_read_t)(GLint, GLint, GLsizei, GLsizei, GLenum, GLenum, void *);
typedef void   (APIENTRY *mu_gl_store_t)(GLenum, GLint);
static struct {
  int loaded;   // 0 not tried, 1 ready, -1 missing
  mu_gl_gen_fb_t gen_fb; mu_gl_del_fb_t del_fb; mu_gl_bind_fb_t bind_fb; mu_gl_fb_tex_t fb_tex;
  mu_gl_fb_status_t fb_status; mu_gl_fence_t fence; mu_gl_wait_sync_t wait_sync;
  mu_gl_del_sync_t del_sync; mu_gl_flush_t flush; mu_gl_read_t read; mu_gl_store_t store;
} g_gl;

static int gl_load(void) {
  if (g_gl.loaded) return g_gl.loaded > 0;
  g_gl.gen_fb    = (mu_gl_gen_fb_t)SDL_GL_GetProcAddress("glGenFramebuffers");
  g_gl.del_fb    = (mu_gl_del_fb_t)SDL_GL_GetProcAddress("glDeleteFramebuffers");
  g_gl.bind_fb   = (mu_gl_bind_fb_t)SDL_GL_GetProcAddress("glBindFramebuffer");
  g_gl.fb_tex    = (mu_gl_fb_tex_t)SDL_GL_GetProcAddress("glFramebufferTexture2D");
  g_gl.fb_status = (mu_gl_fb_status_t)SDL_GL_GetProcAddress("glCheckFramebufferStatus");
  g_gl.fence     = (mu_gl_fence_t)SDL_GL_GetProcAddress("glFenceSync");
  g_gl.wait_sync = (mu_gl_wait_sync_t)SDL_GL_GetProcAddress("glWaitSync");
  g_gl.del_sync  = (mu_gl_del_sync_t)SDL_GL_GetProcAddress("glDeleteSync");
  g_gl.flush     = (mu_gl_flush_t)SDL_GL_GetProcAddress("glFlush");
  g_gl.read      = (mu_gl_read_t)SDL_GL_GetProcAddress("glReadPixels");
  g_gl.store     = (mu_gl_store_t)SDL_GL_GetProcAddress("glPixelStorei");
  int ok = g_gl.gen_fb && g_gl.del_fb && g_gl.bind_fb && g_gl.fb_tex && g_gl.fb_status && g_gl.fence &&
           g_gl.wait_sync && g_gl.del_sync && g_gl.flush && g_gl.read && g_gl.store;
  g_gl.loaded = ok ? 1 : -1;
  return ok;
}

static void *gl_proc(void *ctx, const char *name) {
  (void)ctx;
  return (void *)SDL_GL_GetProcAddress(name);
}

// The window's video context: made the first time a player in this window
// asks, shared with the renderer's so mpv's frames land in its textures.
static SDL_GLContext media_gl_for(MuWin *ws) {
  if (!ws->sdl_gl) return NULL;
  if (ws->media_gl || ws->media_gl_tried) return ws->media_gl;
  ws->media_gl_tried = 1;
  SDL_FlushRenderer(ws->r);
  if (!SDL_GL_MakeCurrent(ws->w, ws->sdl_gl)) return NULL;
  SDL_GL_SetAttribute(SDL_GL_SHARE_WITH_CURRENT_CONTEXT, 1);
  SDL_GLContext c = SDL_GL_CreateContext(ws->w);
  SDL_GL_SetAttribute(SDL_GL_SHARE_WITH_CURRENT_CONTEXT, 0);
  if (c && !gl_load()) { SDL_GL_DestroyContext(c); c = NULL; }
  SDL_GL_MakeCurrent(ws->w, ws->sdl_gl);
  ws->media_gl = c;
  return c;
}

// Run GL work in the window's video context, and hand the renderer's back.
static int media_gl_enter(MuWin *ws) {
  if (!ws || !ws->media_gl) return 0;
  SDL_FlushRenderer(ws->r);
  return SDL_GL_MakeCurrent(ws->w, ws->media_gl) ? 1 : 0;
}
static void media_gl_leave(MuWin *ws) { SDL_GL_MakeCurrent(ws->w, ws->sdl_gl); }

// Let go of what the GPU road holds for a player: mpv's GL render context and
// the framebuffer. Both belong to the video context, which must be current.
static void media_gl_free(MuMedia *m, MuWin *ws) {
  if (!m->gl) return;
  if (media_gl_enter(ws)) {
    if (m->rc) mpv_render_context_free(m->rc);
    if (m->fbo) g_gl.del_fb(1, &m->fbo);
    media_gl_leave(ws);
  }
  m->rc = NULL; m->fbo = 0; m->gl = 0;
}

// A window going away takes its video context with it, so its players' GPU
// parts go first. They keep their mpv core; they just have nowhere to draw.
static void media_drop_win(int win) {
  MuWin *ws = win_of(win);
  if (!ws) return;
  for (int i = 0; i < MU_MAX_MEDIA; i++) {
    MuMedia *m = &g_media[i];
    if (!m->used || m->win != win || !m->gl) continue;
    media_gl_free(m, ws);
    m->tex = NULL;   // the renderer destroys its textures with it
  }
  if (ws->media_gl) {
    SDL_GL_DestroyContext(ws->media_gl);
    ws->media_gl = NULL;
    if (ws->sdl_gl) SDL_GL_MakeCurrent(ws->w, ws->sdl_gl);
  }
}

// The GPU road's surface: a texture the renderer draws, and a framebuffer on
// it in the video context for mpv to draw into.
static void media_surface_gl(MuMedia *m, MuWin *ws, int w, int h) {
  SDL_Texture *tex = SDL_CreateTexture(ws->r, SDL_PIXELFORMAT_ABGR8888, SDL_TEXTUREACCESS_STATIC, w, h);
  if (!tex) return;
  SDL_SetTextureBlendMode(tex, SDL_BLENDMODE_NONE);
  SDL_PropertiesID props = SDL_GetTextureProperties(tex);
  GLuint id = (GLuint)SDL_GetNumberProperty(props, SDL_PROP_TEXTURE_OPENGL_TEXTURE_NUMBER, 0);
  GLenum target = (GLenum)SDL_GetNumberProperty(props, SDL_PROP_TEXTURE_OPENGL_TEXTURE_TARGET_NUMBER, GL_TEXTURE_2D);
  // The texture was made in the renderer's context: flush it there so the
  // video context sees it.
  SDL_FlushRenderer(ws->r);
  SDL_GL_MakeCurrent(ws->w, ws->sdl_gl);
  g_gl.flush();
  GLuint fbo = 0;
  int complete = 0;
  if (id && media_gl_enter(ws)) {
    if (m->fbo) { g_gl.del_fb(1, &m->fbo); m->fbo = 0; }
    g_gl.gen_fb(1, &fbo);
    g_gl.bind_fb(GL_FRAMEBUFFER, fbo);
    g_gl.fb_tex(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, target, id, 0);
    complete = g_gl.fb_status(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    g_gl.bind_fb(GL_FRAMEBUFFER, 0);
    if (!complete) { g_gl.del_fb(1, &fbo); fbo = 0; }
    media_gl_leave(ws);
  }
  if (!complete) {
    SDL_DestroyTexture(tex);
    m->failed = 1;
    SDL_snprintf(m->err, sizeof(m->err), "%s", "the video surface could not be made");
    return;
  }
  if (m->tex) SDL_DestroyTexture(m->tex);
  m->tex = tex; m->fbo = fbo;
  m->w = w; m->h_px = h;
}

// Give the player a frame surface of `w` by `h`, replacing any it has. An
// audio-only file never gets one and draws nothing.
static void media_surface(MuMedia *m, int64_t w, int64_t h) {
  if (w <= 0 || h <= 0 || w > MU_IMAGE_MAX_SIDE || h > MU_IMAGE_MAX_SIDE) return;
  if (m->tex && m->w == (int)w && m->h_px == (int)h) return;
  MuWin *ws = win_of(m->win);
  if (!ws) return;
  if (m->gl) { media_surface_gl(m, ws, (int)w, (int)h); return; }
  size_t stride = ((size_t)w * 4u + 63u) & ~(size_t)63u;
  unsigned char *buf = (unsigned char *)SDL_aligned_alloc(64, stride * (size_t)h);
  if (!buf) return;
  SDL_Texture *tex = SDL_CreateTexture(ws->r, SDL_PIXELFORMAT_RGBX32, SDL_TEXTUREACCESS_STREAMING, (int)w, (int)h);
  if (!tex) { SDL_aligned_free(buf); return; }
  SDL_SetTextureBlendMode(tex, SDL_BLENDMODE_NONE);
  SDL_memset(buf, 0, stride * (size_t)h);
  if (m->tex) SDL_DestroyTexture(m->tex);
  if (m->buf) SDL_aligned_free(m->buf);
  m->buf = buf; m->stride = stride; m->tex = tex;
  m->w = (int)w; m->h_px = (int)h;
}

// The streams are known: a video track's coded size is, so the surface can
// exist before the first frame. The display size -- the one that honours a
// non-square pixel aspect -- only arrives when the video output configures
// itself, and media_poll swaps the surface for one that size then.
static void media_resize(MuMedia *m) {
  if (!m->loaded) return;
  if (m->p_dw > 0 && m->p_dh > 0) media_surface(m, m->p_dw, m->p_dh);
  else media_surface(m, m->p_w, m->p_h);
}

// The properties a player reads, by the id mpv reports them under.
enum { P_WIDTH = 1, P_HEIGHT, P_DWIDTH, P_DHEIGHT, P_PAUSE, P_EOF, P_SPEED, P_DURATION, P_TIME };
enum { R_PAUSE = 100, R_SPEED, R_SEEK };
// Asked for once the file is loaded: mpv reports a property some time after
// the change, so a report may come after FILE_LOADED, and an app told the
// player is ready reads its length and size straight away.
static const struct { uint64_t id; const char *name; mpv_format format; } media_load_reads[] = {
  { P_WIDTH, "width", MPV_FORMAT_INT64 }, { P_HEIGHT, "height", MPV_FORMAT_INT64 },
  { P_DURATION, "duration", MPV_FORMAT_DOUBLE },
};
#define MEDIA_LOAD_READ 200
#define MEDIA_EOF_READ  1000            // + the tag of the landing it is for
#define MEDIA_EOF_TAGS  1000

static void media_read_eof(MuMedia *m) {
  if (mpv_get_property_async(m->h, MEDIA_EOF_READ + (uint64_t)m->eof_tag, "eof-reached", MPV_FORMAT_FLAG) < 0) return;
  m->eof_reading = m->eof_tag;
  m->eof_last = SDL_GetTicks();
}

// A seek has landed, or will not: ask where playback is, now and for a moment.
static void media_landed(MuMedia *m) {
  m->seeking = 0;
  m->restart_at = 0;
  m->eof_tag = (m->eof_tag + 1) % MEDIA_EOF_TAGS;
  m->eof_until = SDL_GetTicks() + 1500;
  media_read_eof(m);
}

static void media_observe(mpv_handle *h) {
  mpv_observe_property(h, P_WIDTH,    "width",       MPV_FORMAT_INT64);
  mpv_observe_property(h, P_HEIGHT,   "height",      MPV_FORMAT_INT64);
  mpv_observe_property(h, P_DWIDTH,   "dwidth",      MPV_FORMAT_INT64);
  mpv_observe_property(h, P_DHEIGHT,  "dheight",     MPV_FORMAT_INT64);
  mpv_observe_property(h, P_PAUSE,    "pause",       MPV_FORMAT_FLAG);
  mpv_observe_property(h, P_EOF,      "eof-reached", MPV_FORMAT_FLAG);
  mpv_observe_property(h, P_SPEED,    "speed",       MPV_FORMAT_DOUBLE);
  mpv_observe_property(h, P_DURATION, "duration",    MPV_FORMAT_DOUBLE);
  mpv_observe_property(h, P_TIME,     "time-pos",    MPV_FORMAT_DOUBLE);
}

// The end, as the app sees it, follows mpv's report of it, except while a
// seek is in flight: a report from then may describe where playback was. mpv
// only reports a value that differs from the last one it sent, so once the
// seek has landed the value is asked for (media_read_eof), not waited for.
static int media_apply_eof(MuMedia *m) {
  if (m->seeking || !m->loaded || m->failed || m->p_eof == m->ended) return 0;
  m->ended = m->p_eof;
  return 1;
}

// Take one property report. Returns whether anything an app could see changed.
static int media_property(MuMedia *m, uint64_t id, mpv_event *e) {
  mpv_event_property *p = (mpv_event_property *)e->data;
  int have = p->format != MPV_FORMAT_NONE && p->data;
  int64_t n = have && p->format == MPV_FORMAT_INT64 ? *(int64_t *)p->data : 0;
  int flag = have && p->format == MPV_FORMAT_FLAG ? *(int *)p->data : 0;
  double d = have && p->format == MPV_FORMAT_DOUBLE ? *(double *)p->data : 0;
  switch (id) {
    case P_WIDTH:   m->p_w = n;  media_resize(m); return 1;
    case P_HEIGHT:  m->p_h = n;  media_resize(m); return 1;
    case P_DWIDTH:  m->p_dw = n; media_resize(m); return 1;
    case P_DHEIGHT: m->p_dh = n; media_resize(m); return 1;
    case P_PAUSE:
      if (!have || m->pause_writes > 0 || flag == m->p_pause) return 0;
      m->p_pause = flag;
      return 1;
    case P_EOF:
      m->p_eof = flag;
      return media_apply_eof(m);
    case P_SPEED:
      if (have && m->speed_writes == 0) m->p_speed = d;
      return 0;
    case P_DURATION: m->p_dur = d; return 1;
    case P_TIME:
      m->p_pos = d;
      if (m->seek_writes == 0) m->pos_fresh = 1;
      return 0;
  }
  return 0;
}

// mpv draws the frame into the texture's framebuffer in the video context;
// the renderer's context waits on a fence for it before it next samples it.
// Unflipped, mpv writes the top row first, as the renderer reads a texture
// (flipping is for a window's own framebuffer, whose origin is the bottom).
static void media_render_gl(MuMedia *m) {
  MuWin *ws = win_of(m->win);
  if (!ws || !m->fbo || !media_gl_enter(ws)) return;
  mpv_opengl_fbo fbo = { (int)m->fbo, m->w, m->h_px, 0 };
  int flip = 0;
  mpv_render_param params[] = {
    { MPV_RENDER_PARAM_OPENGL_FBO, &fbo },
    { MPV_RENDER_PARAM_FLIP_Y,     &flip },
    { 0, NULL }
  };
  int ok = mpv_render_context_render(m->rc, params) >= 0;
  GLsync done = ok ? g_gl.fence(GL_SYNC_GPU_COMMANDS_COMPLETE, 0) : NULL;
  g_gl.flush();
  media_gl_leave(ws);
  if (done) {
    g_gl.wait_sync(done, 0, GL_TIMEOUT_IGNORED);
    g_gl.del_sync(done);
  }
  if (ok) m->frames++;
}

static void media_render(MuMedia *m) {
  if (m->gl) { media_render_gl(m); return; }
  int size[2] = { m->w, m->h_px };
  char fmt[] = "rgb0";
  mpv_render_param params[] = {
    { MPV_RENDER_PARAM_SW_SIZE,    size },
    { MPV_RENDER_PARAM_SW_FORMAT,  fmt },
    { MPV_RENDER_PARAM_SW_STRIDE,  &m->stride },
    { MPV_RENDER_PARAM_SW_POINTER, m->buf },
    { 0, NULL }
  };
  if (mpv_render_context_render(m->rc, params) < 0) return;
  SDL_UpdateTexture(m->tex, NULL, m->buf, (int)m->stride);
  m->frames++;
}

// Serve whatever mpv has queued: stream info, a failure, a frame, the end.
// Returns whether anything an app could see changed.
static int media_poll(MuMedia *m) {
  int changed = 0;
  SDL_SetAtomicInt(&m->woke, 0);
  for (;;) {
    mpv_event *e = mpv_wait_event(m->h, 0);
    if (e->event_id == MPV_EVENT_NONE) break;
    if (e->event_id == MPV_EVENT_PROPERTY_CHANGE) { if (media_property(m, e->reply_userdata, e)) changed = 1; }
    else if (e->event_id == MPV_EVENT_FILE_LOADED) {
      m->load_reads = 0;
      for (size_t i = 0; i < SDL_arraysize(media_load_reads); i++)
        if (mpv_get_property_async(m->h, MEDIA_LOAD_READ + i, media_load_reads[i].name, media_load_reads[i].format) >= 0)
          m->load_reads++;
      if (m->load_reads == 0) { m->loaded = 1; media_resize(m); changed = 1; }
    }
    else if (e->event_id == MPV_EVENT_GET_PROPERTY_REPLY) {
      uint64_t i = e->reply_userdata - MEDIA_LOAD_READ;
      if (e->reply_userdata >= MEDIA_EOF_READ) {
        // An answer for an earlier landing may describe a later seek's start.
        if (e->reply_userdata - MEDIA_EOF_READ == (uint64_t)m->eof_tag) {
          m->eof_reading = -1;
          if (media_property(m, P_EOF, e)) changed = 1;
          if (m->p_eof) m->eof_until = 0;
        }
      } else if (e->reply_userdata >= MEDIA_LOAD_READ && i < SDL_arraysize(media_load_reads) && m->load_reads > 0) {
        media_property(m, media_load_reads[i].id, e);
        if (--m->load_reads == 0) { m->loaded = 1; media_resize(m); media_apply_eof(m); changed = 1; }
      }
    }
    else if (e->event_id == MPV_EVENT_VIDEO_RECONFIG) { media_resize(m); changed = 1; }
    else if (e->event_id == MPV_EVENT_SET_PROPERTY_REPLY) {
      if (e->reply_userdata == R_PAUSE && m->pause_writes > 0) m->pause_writes--;
      if (e->reply_userdata == R_SPEED && m->speed_writes > 0) m->speed_writes--;
    }
    // A seek mpv refused never restarts playback; the clock goes back to mpv's.
    else if (e->event_id == MPV_EVENT_COMMAND_REPLY) {
      if (e->reply_userdata == R_SEEK && m->seek_writes > 0) {
        m->seek_writes--;
        if (e->error < 0) media_landed(m);
        changed = 1;
      }
    }
    // Emitted once mpv restarts from a seek, which can be just before the
    // frame it landed on reaches the render context. A seek with a picture
    // has landed once that frame is drawn below; one without, here. A frame
    // queued before the seek may be drawn in the meantime; that is why the
    // clock alone does not say the seek has landed. Restarts mpv makes on its
    // own (playback starting, a loop starting over) are not landings, nor is
    // one queued before mpv took the seek: it answers a seek before it
    // restarts from it.
    else if (e->event_id == MPV_EVENT_PLAYBACK_RESTART) {
      if (m->seeking && m->seek_writes == 0) {
        if (m->tex && !m->failed) m->restart_at = SDL_GetTicks();
        else media_landed(m);
      }
      changed = 1;
    }
    else if (e->event_id == MPV_EVENT_END_FILE) {
      mpv_event_end_file *ef = (mpv_event_end_file *)e->data;
      if (ef->reason == MPV_END_FILE_REASON_ERROR) {
        m->failed = 1;
        SDL_snprintf(m->err, sizeof(m->err), "%s", mpv_error_string(ef->error));
        changed = 1;
      } else if (ef->reason == MPV_END_FILE_REASON_EOF) {
        m->ended = 1;
        changed = 1;
      }
    }
  }
  if (m->tex && (mpv_render_context_update(m->rc) & MPV_RENDER_UPDATE_FRAME)) {
    media_render(m);
    if (m->restart_at) media_landed(m);
    changed = 1;
  }
  // A frame that never comes (nowhere to draw it) does not hold a seek open.
  if (m->restart_at && SDL_GetTicks() - m->restart_at > 500) { media_landed(m); changed = 1; }
  if (m->eof_until && m->eof_reading < 0 && !m->seeking) {
    Uint64 now = SDL_GetTicks();
    if (now >= m->eof_until) m->eof_until = 0;
    else if (now - m->eof_last >= 50) media_read_eof(m);
  }
  return changed;
}

static void media_release(MuMedia *m) {
  // Order matters: the render context must go before the core, and the core
  // must be fully torn down before the slot can be reused -- its threads may
  // still call media_wake until then.
  if (m->wave_thread) {
    SDL_SetAtomicInt(&m->wave_cancel, 1);
    SDL_WaitThread(m->wave_thread, NULL);
    m->wave_thread = NULL;
  }
  if (m->gl) media_gl_free(m, win_of(m->win));
  else if (m->rc) mpv_render_context_free(m->rc);
  if (m->h) mpv_terminate_destroy(m->h);
  if (m->tex) SDL_DestroyTexture(m->tex);
  if (m->buf) SDL_aligned_free(m->buf);
  m->rc = NULL; m->h = NULL; m->tex = NULL; m->buf = NULL; m->gl = 0; m->fbo = 0;
  m->used = 0; m->loaded = 0; m->failed = 0; m->ended = 0; m->seeking = 0;
  m->w = 0; m->h_px = 0; m->frames = 0; m->err[0] = '\0';
  m->p_w = m->p_h = m->p_dw = m->p_dh = 0; m->p_pause = 1; m->p_eof = 0;
  m->p_speed = 1.0; m->p_dur = 0; m->p_pos = 0; m->seek_to = 0;
  m->pause_writes = 0; m->speed_writes = 0; m->seek_writes = 0; m->load_reads = 0;
  m->eof_reading = -1; m->eof_last = 0; m->eof_until = 0; m->restart_at = 0;
  m->pos_fresh = 1;
  m->path[0] = '\0'; m->wave_bins = 0; m->wave_count = 0; m->wave_err[0] = '\0';
  SDL_memset(m->wave_peak, 0, sizeof(m->wave_peak));
  SDL_SetAtomicInt(&m->wave_state, 0);
  SDL_SetAtomicInt(&m->wave_cancel, 0);
}

// Open a local file for playback into `win`. The player starts paused;
// `mu_media_play` begins, and a play requested before the streams are known
// starts as soon as they are. The demuxer's read-ahead is capped so a long
// file never grows the process with it.
// `quiet`: 0 a player; 1 measured only, no sound device and no picture; 2 no
// sound device but a picture, for taking a still; 3 a picture only, playing
// from the start and over again, as a GIF does; 4 the sound only, a video
// heard without its picture.
static int media_open_with(int win, const uint8_t *path, size_t len, int quiet) {
  MuWin *ws = win_of(win);
  if (!ws) return MU_ERR_HANDLE;
  if (!g_media_event) return MU_ERR_INIT;
  char buf[1024];
  if (len >= sizeof(buf)) return MU_ERR_ARG;
  SDL_memcpy(buf, path, len); buf[len] = '\0';

  int slot = -1;
  for (int i = 0; i < MU_MAX_MEDIA; i++) if (!g_media[i].used) { slot = i; break; }
  if (slot < 0) return MU_ERR_FULL;
  MuMedia *m = &g_media[slot];

  // libmpv refuses to start unless numbers are formatted the C way, and a
  // desktop library loaded earlier (the tray's toolkit, a file chooser) may
  // have switched the process to the user's locale. Nothing here formats
  // numbers for people through the C library, so the C form is safe to keep.
  setlocale(LC_NUMERIC, "C");
  mpv_handle *h = mpv_create();
  if (!h) return MU_ERR_PLATFORM;
  mpv_set_option_string(h, "vo", "libmpv");
  // On the GPU road the frame is decoded there too, when the GPU can; the
  // CPU road decodes on the CPU, since a GPU decode copied back costs as much.
  SDL_GLContext video_gl = media_gl_for(ws);
  mpv_set_option_string(h, "hwdec", video_gl ? "auto-safe" : "no");
  mpv_set_option_string(h, "keep-open", "yes");          // stay on the last frame at the end
  mpv_set_option_string(h, "pause", "yes");
  mpv_set_option_string(h, "idle", "yes");
  mpv_set_option_string(h, "terminal", "no");
  mpv_set_option_string(h, "audio-display", "no");       // cover art is not a video track
  // The file may have come from someone else, and it is only ever one local
  // media file. So: FFmpeg's demuxers only (no playlists or edit lists that
  // name other things to open), nothing but local files underneath them, no
  // references followed out of the file, no network helpers, and no
  // neighbouring files picked up by name.
  mpv_set_option_string(h, "demuxer", "lavf");
  mpv_set_option_string(h, "demuxer-lavf-o", "protocol_whitelist=[file]");
  mpv_set_option_string(h, "access-references", "no");
  mpv_set_option_string(h, "load-unsafe-playlists", "no");
  mpv_set_option_string(h, "ytdl", "no");
  mpv_set_option_string(h, "sub-auto", "no");
  mpv_set_option_string(h, "audio-file-auto", "no");
  mpv_set_option_string(h, "cover-art-auto", "no");
  // A player is a picture and a clock inside an app, not mpv's own window:
  // none of its scripts (on-screen controller, stats, console, menus) and no
  // key bindings. Each is a Lua state and a thread a chat would otherwise
  // carry for every clip it has open.
  mpv_set_option_string(h, "load-scripts", "no");
  mpv_set_option_string(h, "osc", "no");
  mpv_set_option_string(h, "load-stats-overlay", "no");
  mpv_set_option_string(h, "load-console", "no");
  mpv_set_option_string(h, "load-select", "no");
  mpv_set_option_string(h, "load-positioning", "no");
  mpv_set_option_string(h, "load-commands", "no");
  mpv_set_option_string(h, "load-context-menu", "no");
  mpv_set_option_string(h, "load-auto-profiles", "no");
  mpv_set_option_string(h, "input-default-bindings", "no");
  // Decoding defaults to a thread per core, up to 16, each holding frames of
  // its own. Four keep up with a phone's video in software and hold a quarter
  // of the frames.
  mpv_set_option_string(h, "vd-lavc-threads", "4");
  // The file is local, so reading ahead buys nothing a disk read would not:
  // a few seconds of a phone clip ahead, one behind for a short seek back.
  mpv_set_option_string(h, "demuxer-max-bytes", "8388608");
  mpv_set_option_string(h, "demuxer-max-back-bytes", "1048576");
  // mpv hands a frame over early and then makes mpv_render_context_render
  // sleep until the frame is due: up to a whole frame, 33 ms at 30 fps, on the
  // app's only thread, for every frame of every clip on screen. With no head
  // start mpv's own thread does that waiting, so a render returns at once and
  // input is not held up while a GIF plays. A/V sync is unchanged.
  mpv_set_option_string(h, "video-timing-offset", "0");
  if ((quiet && quiet != 4) || getenv("MULLION_MEDIA_TEST")) mpv_set_option_string(h, "ao", "null");
  if (quiet == 1 || quiet == 4) mpv_set_option_string(h, "vid", "no");
  if (quiet == 2 || quiet == 3) mpv_set_option_string(h, "aid", "no");
  if (quiet == 3) {
    // A clip that loops is a few seconds shown small, so it gets one decoding
    // thread and starts playing as soon as it is open.
    mpv_set_option_string(h, "loop-file", "inf");
    mpv_set_option_string(h, "vd-lavc-threads", "1");
    mpv_set_option_string(h, "pause", "no");
  }
  mpv_request_log_messages(h, "no");
  if (mpv_initialize(h) < 0) { mpv_terminate_destroy(h); return MU_ERR_PLATFORM; }

  mpv_render_context *rc = NULL;
  int gl = 0;
  if (video_gl && media_gl_enter(ws)) {
    mpv_opengl_init_params init = { gl_proc, NULL };
    mpv_render_param glp[] = {
      { MPV_RENDER_PARAM_API_TYPE,           (void *)MPV_RENDER_API_TYPE_OPENGL },
      { MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &init },
      { 0, NULL }
    };
    gl = mpv_render_context_create(&rc, h, glp) >= 0;
    media_gl_leave(ws);
    if (!gl) { rc = NULL; mpv_set_property_string(h, "hwdec", "no"); }
  }
  if (!gl) {
    mpv_render_param params[] = {
      { MPV_RENDER_PARAM_API_TYPE, (void *)MPV_RENDER_API_TYPE_SW },
      { 0, NULL }
    };
    if (mpv_render_context_create(&rc, h, params) < 0) { mpv_terminate_destroy(h); return MU_ERR_PLATFORM; }
  }

  m->h = h; m->rc = rc; m->win = win; m->gl = gl; m->fbo = 0;
  m->p_w = m->p_h = m->p_dw = m->p_dh = 0; m->p_eof = 0;
  m->p_pause = quiet == 3 ? 0 : 1;
  m->p_speed = 1.0; m->p_dur = 0; m->p_pos = 0; m->seek_to = 0;
  m->pause_writes = 0; m->speed_writes = 0; m->seek_writes = 0; m->load_reads = 0;
  m->eof_reading = -1; m->eof_last = 0; m->eof_until = 0; m->restart_at = 0;
  m->pos_fresh = 1;
  SDL_strlcpy(m->path, buf, sizeof(m->path));
  m->gen = (m->gen + 1) & 0x7ffff;
  m->used = 1;
  m->wave_thread = NULL; m->wave_bins = 0; m->wave_count = 0; m->wave_err[0] = '\0';
  SDL_SetAtomicInt(&m->wave_state, 0);
  SDL_SetAtomicInt(&m->wave_cancel, 0);
  SDL_SetAtomicInt(&m->woke, 0);
  mpv_set_wakeup_callback(h, media_wake, m);
  mpv_render_context_set_update_callback(rc, media_wake, m);
  media_observe(h);

  // Asynchronous, like every request below: mpv answers once its core gets to
  // it, and a file it cannot open is reported as the end of it, with an error.
  const char *cmd[] = { "loadfile", buf, NULL };
  if (mpv_command_async(h, 0, cmd) < 0) { media_release(m); return MU_ERR_PLATFORM; }
  return mu_pack(slot, m->gen);
}

int mu_media_open(int win, const uint8_t *path, size_t len) {
  return media_open_with(win, path, len, 0);
}

// Open a file only to learn about it: its length and, on request, its
// waveform. Nothing reaches the sound device and no picture is decoded, so a
// list of recordings can be measured without a stream appearing in the
// desktop's mixer for each one. Everything else is a player's.
int mu_media_probe(int win, const uint8_t *path, size_t len) {
  return media_open_with(win, path, len, 1);
}

// Open a file only to look at it: the picture is decoded and the opening
// frame shown, paused, but no sound is decoded and nothing reaches the sound
// device. For taking a still with mu_media_still.
int mu_media_preview(int win, const uint8_t *path, size_t len) {
  return media_open_with(win, path, len, 2);
}

// Open a clip to show the way a GIF is shown: playing at once, silent, and
// starting over at its end for as long as it is open.
int mu_media_loop(int win, const uint8_t *path, size_t len) {
  return media_open_with(win, path, len, 3);
}

// Open a file to hear it: its sound plays as a player's does, but no picture is
// decoded, so a video can be listened to where nothing would draw it.
int mu_media_listen(int win, const uint8_t *path, size_t len) {
  return media_open_with(win, path, len, 4);
}

// The frame the player is showing, as a new image no larger than `max_side`
// on its longer side. The image is the caller's: it outlives the player and
// is closed like any other. Larger frames are averaged down, so a still of a
// phone video costs a thumbnail's memory, not a frame's.
int mu_media_still(int media, int max_side) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  MuWin *ws = win_of(m->win);
  if (!ws) return MU_ERR_HANDLE;
  if (max_side < 16 || max_side > MU_IMAGE_MAX_SIDE) return MU_ERR_ARG;
  if ((!m->buf && !m->gl) || m->frames == 0 || m->w <= 0 || m->h_px <= 0) return MU_ERR_ARG;
  int sw = m->w, sh = m->h_px;
  const unsigned char *src = m->buf;
  size_t sstride = m->stride;
  unsigned char *back = NULL;
  if (m->gl) {
    // The frame lives on the GPU: read it back from its framebuffer, top row
    // first as mpv drew it.
    sstride = (size_t)sw * 4u;
    back = (unsigned char *)malloc(sstride * (size_t)sh);
    if (!back) return MU_ERR_PLATFORM;
    if (!m->fbo || !media_gl_enter(ws)) { free(back); return MU_ERR_PLATFORM; }
    g_gl.bind_fb(GL_FRAMEBUFFER, m->fbo);
    g_gl.store(GL_PACK_ALIGNMENT, 4);
    g_gl.read(0, 0, sw, sh, GL_RGBA, GL_UNSIGNED_BYTE, back);
    g_gl.bind_fb(GL_FRAMEBUFFER, 0);
    media_gl_leave(ws);
    src = back;
  }
  int w = sw, h = sh;
  if (w >= h && w > max_side) { h = (int)((int64_t)h * max_side / w); w = max_side; }
  else if (h > w && h > max_side) { w = (int)((int64_t)w * max_side / h); h = max_side; }
  if (w < 1) w = 1;
  if (h < 1) h = 1;
  unsigned char *px = (unsigned char *)malloc((size_t)w * (size_t)h * 4u);
  if (!px) return MU_ERR_PLATFORM;
  for (int y = 0; y < h; y++) {
    int y0 = (int)((int64_t)y * sh / h), y1 = (int)((int64_t)(y + 1) * sh / h);
    if (y1 <= y0) y1 = y0 + 1;
    for (int x = 0; x < w; x++) {
      int x0 = (int)((int64_t)x * sw / w), x1 = (int)((int64_t)(x + 1) * sw / w);
      if (x1 <= x0) x1 = x0 + 1;
      uint32_t r = 0, g = 0, b = 0, n = 0;
      for (int yy = y0; yy < y1; yy++) {
        const unsigned char *row = src + (size_t)yy * sstride + (size_t)x0 * 4u;
        for (int xx = x0; xx < x1; xx++, row += 4) { r += row[0]; g += row[1]; b += row[2]; n++; }
      }
      unsigned char *out = px + ((size_t)y * (size_t)w + (size_t)x) * 4u;
      out[0] = (unsigned char)(r / n); out[1] = (unsigned char)(g / n);
      out[2] = (unsigned char)(b / n); out[3] = 255;
    }
  }
  free(back);
  return image_adopt(ws, m->win, px, w, h);   // frees px either way
}

int mu_media_poll(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  return media_poll(m);
}

// 0 loading, 1 paused, 2 playing, 3 ended, -1 failed. Ended is sticky until a
// play or seek moves away from the end.
int mu_media_state(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (m->failed) return -1;
  if (!m->loaded) return 0;
  if (m->ended) return 3;
  return m->p_pause ? 1 : 2;
}

// Pause or resume. The reply is awaited by nobody: the state reads the new
// value at once, and mpv's reports of the old one are not taken until it has
// answered.
static int media_set_pause(MuMedia *m, int pause) {
  int flag = pause;
  if (mpv_set_property_async(m->h, R_PAUSE, "pause", MPV_FORMAT_FLAG, &flag) < 0) return MU_ERR_PLATFORM;
  m->pause_writes++;
  m->p_pause = pause;
  return MU_OK;
}

static int media_seek_to(MuMedia *m, double at) {
  char spec[32];
  SDL_snprintf(spec, sizeof(spec), "%.3f", at);
  const char *cmd[] = { "seek", spec, "absolute+exact", NULL };
  if (mpv_command_async(m->h, R_SEEK, cmd) < 0) return MU_ERR_PLATFORM;
  m->seeking = 1;
  m->restart_at = 0;
  m->seek_writes++;
  m->seek_to = at;
  m->pos_fresh = 0;
  m->ended = 0;
  return MU_OK;
}

int mu_media_play(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (m->failed) return MU_ERR_ARG;
  if (m->ended && media_seek_to(m, 0) != MU_OK) m->ended = 0;
  return media_set_pause(m, 0);
}

int mu_media_pause(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (m->failed) return MU_ERR_ARG;
  return media_set_pause(m, 1);
}

// Playback speed, as a fixed-point scalar for the integer-only FFI. Keep the
// public range useful for speech and media controls without exposing libmpv's
// pathological extremes.
int mu_media_rate_x1000(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  return (int)(m->p_speed * 1000.0 + 0.5);
}

int mu_media_set_rate(int media, int rate_x1000) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (m->failed || rate_x1000 < 250 || rate_x1000 > 4000) return MU_ERR_ARG;
  double rate = (double)rate_x1000 / 1000.0;
  if (mpv_set_property_async(m->h, R_SPEED, "speed", MPV_FORMAT_DOUBLE, &rate) < 0) return MU_ERR_PLATFORM;
  m->speed_writes++;
  m->p_speed = rate;
  return MU_OK;
}

// Absolute, frame-exact. Refused until the streams are known, because mpv
// has nothing to seek in yet and would refuse it too.
int mu_media_seek(int media, int ms) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (m->failed || !m->loaded) return MU_ERR_ARG;
  if (ms < 0) ms = 0;
  return media_seek_to(m, ms / 1000.0);
}

// Whether a seek is still in flight: the clock may already read the target
// while the picture still shows where playback was.
int mu_media_seeking(int media) { MuMedia *m = media_of(media); return m ? (m->seeking != 0) : MU_ERR_HANDLE; }

static int media_ms(double v) {
  if (v < 0) return 0;
  if (v > 2147483.0) return 2147483647;
  return (int)(v * 1000.0 + 0.5);
}

int mu_media_duration_ms(int media) { MuMedia *m = media_of(media); return m ? media_ms(m->p_dur) : MU_ERR_HANDLE; }
// After a seek the clock reads its target, as mpv's own does, until mpv
// reports where playback is: a report queued before mpv took the seek says
// where it was.
int mu_media_time_ms(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  return media_ms(m->seeking || !m->pos_fresh ? m->seek_to : m->p_pos);
}
int mu_media_width(int media)       { MuMedia *m = media_of(media); return m ? m->w : MU_ERR_HANDLE; }
int mu_media_height(int media)      { MuMedia *m = media_of(media); return m ? m->h_px : MU_ERR_HANDLE; }
int mu_media_frames(int media)      { MuMedia *m = media_of(media); return m ? m->frames : MU_ERR_HANDLE; }

// The failure text, a byte at a time through the scalar ABI; -1 past the end.
int mu_media_error_byte(int media, int i) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (i < 0 || (size_t)i >= SDL_strlen(m->err)) return -1;
  return (unsigned char)m->err[i];
}

// Start one lazy analysis. Repeating the same request is idempotent; changing
// its shape would race readers and is refused. The worker owns no playback
// state, and closing the player cancels and joins it before the slot is reused.
int mu_media_waveform_start(int media, int bins) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (bins < 8 || bins > MU_WAVE_MAX_BINS) return MU_ERR_ARG;
  int state = SDL_GetAtomicInt(&m->wave_state);
  if (state != 0) return bins == m->wave_bins ? MU_OK : MU_ERR_ARG;
  m->wave_bins = bins; m->wave_count = 0; m->wave_err[0] = '\0';
  SDL_SetAtomicInt(&m->wave_cancel, 0);
  SDL_SetAtomicInt(&m->wave_state, 1);
  m->wave_thread = SDL_CreateThread(media_wave_thread, "mullion-waveform", m);
  if (!m->wave_thread) {
    SDL_snprintf(m->wave_err, sizeof(m->wave_err), "could not start waveform worker");
    SDL_SetAtomicInt(&m->wave_state, -1);
    return MU_ERR_PLATFORM;
  }
  return MU_OK;
}

int mu_media_waveform_state(int media) {
  MuMedia *m = media_of(media);
  return m ? SDL_GetAtomicInt(&m->wave_state) : MU_ERR_HANDLE;
}

int mu_media_waveform_count(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  return SDL_GetAtomicInt(&m->wave_state) == 2 ? m->wave_count : 0;
}

int mu_media_waveform_peak_x1000(int media, int bin) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (SDL_GetAtomicInt(&m->wave_state) != 2 || bin < 0 || bin >= m->wave_count)
    return MU_ERR_ARG;
  return m->wave_peak[bin];
}

int mu_media_waveform_error_byte(int media, int i) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  if (i < 0 || (size_t)i >= SDL_strlen(m->wave_err)) return -1;
  return (unsigned char)m->wave_err[i];
}

// mu_media_draw with the corners rounded to `radius`.
int mu_media_draw_round(int win, int media, int x, int y, int w, int h,
                        int sx, int sy, int sw, int sh, int radius, uint8_t alpha);

// Same contract as mu_image_draw. Before the first frame, and for audio,
// there is nothing to draw and nothing is.
int mu_media_draw(int win, int media, int x, int y, int w, int h,
                  int sx, int sy, int sw, int sh, uint8_t alpha) {
  MuWin *ws = win_of(win);
  MuMedia *m = media_of(media);
  if (!ws || !m) return MU_ERR_HANDLE;
  if (m->win != win) return MU_ERR_ARG;
  if (!m->tex || m->frames == 0) return MU_OK;
  SDL_FRect dst = { (float)x, (float)y, (float)w, (float)h };
  SDL_SetTextureAlphaMod(m->tex, alpha);
  if (sw > 0 && sh > 0) {
    SDL_FRect src = { (float)sx, (float)sy, (float)sw, (float)sh };
    return SDL_RenderTexture(ws->r, m->tex, &src, &dst) ? MU_OK : MU_ERR_PLATFORM;
  }
  return SDL_RenderTexture(ws->r, m->tex, NULL, &dst) ? MU_OK : MU_ERR_PLATFORM;
}

int mu_media_draw_round(int win, int media, int x, int y, int w, int h,
                        int sx, int sy, int sw, int sh, int radius, uint8_t alpha) {
  if (radius <= 0) return mu_media_draw(win, media, x, y, w, h, sx, sy, sw, sh, alpha);
  MuWin *ws = win_of(win);
  MuMedia *m = media_of(media);
  if (!ws || !m) return MU_ERR_HANDLE;
  if (m->win != win) return MU_ERR_ARG;
  if (!m->tex || m->frames == 0 || w <= 0 || h <= 0) return MU_OK;
  SDL_FRect dst = { (float)x, (float)y, (float)w, (float)h };
  SDL_FRect src = { (float)sx, (float)sy, (float)sw, (float)sh };
  return draw_texture_round(ws->r, m->tex, sw > 0 && sh > 0 ? &src : NULL, &dst, radius, alpha);
}

int mu_media_close(int media) {
  MuMedia *m = media_of(media);
  if (!m) return MU_ERR_HANDLE;
  media_release(m);
  return MU_OK;
}

int mu_media_count(void) {
  int n = 0;
  for (int i = 0; i < MU_MAX_MEDIA; i++) if (g_media[i].used) n++;
  return n;
}

// ------------------------------------------------------------- recording

// Microphone capture is converted by SDL to one predictable, interoperable
// stream: signed 16-bit little-endian PCM, mono, 48 kHz. The app owns the WAV
// path, which must not exist; this boundary never follows or overwrites one.
// Four simultaneous recorders are enough to make ownership explicit without
// allowing a forgotten handle to open devices and files without bound.
#define MU_RECORD_RATE 48000
#define MU_RECORD_MAX_BYTES (64u << 20)

typedef struct {
  SDL_AudioStream *stream;
  FILE            *file;
  int              gen, used, finalized;
  int              level;
  uint64_t         bytes;
  uint64_t         test_frames;
  Uint64           test_started;
  SDL_AtomicInt    woke_at;      // SDL_GetTicks() of the last wake, audio thread only
  SDL_TimerID      test_timer;
  char             path[1024];
} MuRecord;

// The loop drains a recorder when it wakes, and it wakes when the audio thread
// has put captured data in the stream: at most once per MU_RECORD_WAKE_MS, the
// cadence level reports run at, so a 10 ms device period does not turn into
// 100 turns a second. The stream buffers what arrives in between.
#define MU_RECORD_WAKE_MS 50

static void SDLCALL record_put(void *userdata, SDL_AudioStream *stream,
                               int additional, int total) {
  (void)stream; (void)additional; (void)total;
  MuRecord *r = (MuRecord *)userdata;
  // Unsigned, so the 32-bit difference stays right when the ticks wrap.
  Uint32 now = (Uint32)SDL_GetTicks();
  if (now - (Uint32)SDL_GetAtomicInt(&r->woke_at) >= MU_RECORD_WAKE_MS) {
    SDL_SetAtomicInt(&r->woke_at, (int)now);
    mu_wake();
  }
}

// The test microphone has no audio thread: its samples are made from the clock
// when the recorder is polled. A timer stands in for the device's deliveries.
static Uint32 SDLCALL record_test_tick(void *userdata, SDL_TimerID id, Uint32 interval) {
  (void)userdata; (void)id;
  mu_wake();
  return interval;
}

// Stop waking the loop for this recorder: its device is paused or gone.
static void record_quiet(MuRecord *r) {
  if (r->test_timer) { SDL_RemoveTimer(r->test_timer); r->test_timer = 0; }
}

static MuRecord g_record[MU_MAX_RECORD];
static SDL_AudioDeviceID *g_record_devices;
static int g_record_device_count;

static MuRecord *record_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_RECORD) return NULL;
  MuRecord *r = &g_record[i];
  if (!r->used || r->gen != mu_gen(h)) return NULL;
  return r;
}

static int record_refresh_devices(void) {
  if (g_record_devices) SDL_free(g_record_devices);
  g_record_devices = NULL;
  g_record_device_count = 0;
  if (g_record_test) return 1;
  if (!SDL_InitSubSystem(SDL_INIT_AUDIO)) return MU_ERR_PLATFORM;
  g_record_devices = SDL_GetAudioRecordingDevices(&g_record_device_count);
  if (!g_record_devices && g_record_device_count != 0) return MU_ERR_PLATFORM;
  return g_record_device_count;
}

int mu_record_device_count(void) {
  return g_ready ? record_refresh_devices() : MU_ERR_INIT;
}

int mu_record_device_name_byte(int device, int pos) {
  if (!g_ready) return MU_ERR_INIT;
  if (device < 0 || pos < 0) return MU_ERR_ARG;
  const char *name = NULL;
  if (g_record_test) {
    if (device != 0) return MU_ERR_ARG;
    name = "Mullion test microphone";
  } else {
    if (!g_record_devices && record_refresh_devices() < 0) return MU_ERR_PLATFORM;
    if (device >= g_record_device_count) return MU_ERR_ARG;
    name = SDL_GetAudioDeviceName(g_record_devices[device]);
    if (!name) return MU_ERR_PLATFORM;
  }
  size_t len = SDL_strlen(name);
  return (size_t)pos < len ? (unsigned char)name[pos] : -1;
}

static void wav_u16(unsigned char *p, uint16_t v) {
  p[0] = (unsigned char)(v & 0xff); p[1] = (unsigned char)(v >> 8);
}

static void wav_u32(unsigned char *p, uint32_t v) {
  p[0] = (unsigned char)(v & 0xff); p[1] = (unsigned char)((v >> 8) & 0xff);
  p[2] = (unsigned char)((v >> 16) & 0xff); p[3] = (unsigned char)(v >> 24);
}

static int record_header(FILE *f, uint32_t bytes) {
  unsigned char h[44];
  SDL_memset(h, 0, sizeof(h));
  SDL_memcpy(h, "RIFF", 4); wav_u32(h + 4, 36u + bytes);
  SDL_memcpy(h + 8, "WAVEfmt ", 8); wav_u32(h + 16, 16);
  wav_u16(h + 20, 1); wav_u16(h + 22, 1);
  wav_u32(h + 24, MU_RECORD_RATE); wav_u32(h + 28, MU_RECORD_RATE * 2);
  wav_u16(h + 32, 2); wav_u16(h + 34, 16);
  SDL_memcpy(h + 36, "data", 4); wav_u32(h + 40, bytes);
  if (fseek(f, 0, SEEK_SET) != 0) return MU_ERR_IO;
  if (fwrite(h, 1, sizeof(h), f) != sizeof(h)) return MU_ERR_IO;
  return MU_OK;
}

static int record_write(MuRecord *r, const unsigned char *data, size_t len) {
  if (len == 0) return MU_OK;
  if (r->bytes + len > MU_RECORD_MAX_BYTES) return MU_ERR_SIZE;
  if (fwrite(data, 1, len, r->file) != len) return MU_ERR_IO;
  int peak = 0;
  for (size_t i = 0; i + 1 < len; i += 2) {
    int sample = (int16_t)((uint16_t)data[i] | ((uint16_t)data[i + 1] << 8));
    int magnitude = sample < 0 ? -sample : sample;
    if (magnitude > peak) peak = magnitude;
  }
  r->level = peak >= 32767 ? 1000 : peak * 1000 / 32767;
  r->bytes += len;
  return MU_OK;
}

static int record_test_poll(MuRecord *r) {
  uint64_t elapsed = SDL_GetTicksNS() - r->test_started;
  uint64_t target = elapsed * MU_RECORD_RATE / 1000000000u;
  unsigned char buf[4096];
  while (r->test_frames < target) {
    size_t frames = (size_t)(target - r->test_frames);
    if (frames > sizeof(buf) / 2) frames = sizeof(buf) / 2;
    for (size_t i = 0; i < frames; i++) {
      // A deterministic square wave with quiet and loud quarter-seconds gives
      // tests a level transition without needing a microphone or libm.
      uint64_t at = r->test_frames + i;
      int16_t amplitude = ((at / 12000u) & 1u) ? 12000 : 2000;
      int16_t sample = ((at / 55u) & 1u) ? amplitude : (int16_t)-amplitude;
      buf[i * 2] = (unsigned char)((uint16_t)sample & 0xff);
      buf[i * 2 + 1] = (unsigned char)((uint16_t)sample >> 8);
    }
    int rc = record_write(r, buf, frames * 2);
    if (rc < 0) return rc;
    r->test_frames += frames;
  }
  return MU_OK;
}

int mu_record_open(const uint8_t *path, size_t len, int device) {
  if (!g_ready) return MU_ERR_INIT;
  if (!path || len == 0 || len >= sizeof(g_record[0].path) || device < -1)
    return MU_ERR_ARG;
  int slot = -1;
  for (int i = 0; i < MU_MAX_RECORD; i++) if (!g_record[i].used) { slot = i; break; }
  if (slot < 0) return MU_ERR_FULL;

  SDL_AudioStream *stream = NULL;
  if (g_record_test) {
    if (device > 0) return MU_ERR_ARG;
  } else {
    if (!SDL_InitSubSystem(SDL_INIT_AUDIO)) return MU_ERR_PLATFORM;
    SDL_AudioDeviceID id = SDL_AUDIO_DEVICE_DEFAULT_RECORDING;
    if (device >= 0) {
      if (!g_record_devices && record_refresh_devices() < 0) return MU_ERR_PLATFORM;
      if (device >= g_record_device_count) return MU_ERR_ARG;
      id = g_record_devices[device];
    }
    SDL_AudioSpec spec = { SDL_AUDIO_S16LE, 1, MU_RECORD_RATE };
    stream = SDL_OpenAudioDeviceStream(id, &spec, NULL, NULL);
    if (!stream) return MU_ERR_PLATFORM;
  }

  char out[1024];
  SDL_memcpy(out, path, len); out[len] = '\0';
  int fd = open(out, O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0) { if (stream) SDL_DestroyAudioStream(stream); return MU_ERR_IO; }
  FILE *file = fdopen(fd, "w+b");
  if (!file) { close(fd); unlink(out); if (stream) SDL_DestroyAudioStream(stream); return MU_ERR_IO; }
  if (record_header(file, 0) < 0) {
    fclose(file); unlink(out); if (stream) SDL_DestroyAudioStream(stream); return MU_ERR_IO;
  }

  MuRecord *r = &g_record[slot];
  r->stream = stream; r->file = file; r->bytes = 0; r->level = 0; r->finalized = 0;
  r->test_frames = 0; r->test_started = SDL_GetTicksNS();
  SDL_strlcpy(r->path, out, sizeof(r->path));
  r->gen = (r->gen + 1) & 0x7ffff; r->used = 1;
  SDL_SetAtomicInt(&r->woke_at, 0);
  if (stream) SDL_SetAudioStreamPutCallback(stream, record_put, r);
  if (stream && !SDL_ResumeAudioStreamDevice(stream)) {
    SDL_DestroyAudioStream(stream); fclose(file); unlink(out); r->used = 0;
    return MU_ERR_PLATFORM;
  }
  if (!stream) r->test_timer = SDL_AddTimer(MU_RECORD_WAKE_MS, record_test_tick, NULL);
  return mu_pack(slot, r->gen);
}

int mu_record_poll(int record) {
  MuRecord *r = record_of(record);
  if (!r) return MU_ERR_HANDLE;
  if (r->finalized) return MU_ERR_ARG;
  if (g_record_test) return record_test_poll(r);
  unsigned char buf[8192];
  int available = SDL_GetAudioStreamAvailable(r->stream);
  if (available < 0) return MU_ERR_PLATFORM;
  while (available > 0) {
    int wanted = available < (int)sizeof(buf) ? available : (int)sizeof(buf);
    int got = SDL_GetAudioStreamData(r->stream, buf, wanted);
    if (got < 0) return MU_ERR_PLATFORM;
    if (got == 0) break;
    int rc = record_write(r, buf, (size_t)got);
    if (rc < 0) return rc;
    available -= got;
  }
  return MU_OK;
}

int mu_record_duration_ms(int record) {
  MuRecord *r = record_of(record);
  if (!r) return MU_ERR_HANDLE;
  return (int)(r->bytes * 1000u / (MU_RECORD_RATE * 2u));
}

int mu_record_level_x1000(int record) {
  MuRecord *r = record_of(record);
  return r ? r->level : MU_ERR_HANDLE;
}

static void record_clear(MuRecord *r) {
  record_quiet(r);
  r->stream = NULL; r->file = NULL; r->used = 0; r->finalized = 0;
  r->bytes = 0; r->level = 0; r->test_frames = 0; r->test_started = 0;
  r->path[0] = '\0';
}

static int record_release(MuRecord *r, int keep) {
  int rc = MU_OK;
  if (r->stream) {
    SDL_PauseAudioStreamDevice(r->stream);
    SDL_DestroyAudioStream(r->stream);
  }
  if (r->file) {
    if (keep && record_header(r->file, (uint32_t)r->bytes) < 0) rc = MU_ERR_IO;
    if (fflush(r->file) != 0) rc = MU_ERR_IO;
    if (keep && fsync(fileno(r->file)) != 0) rc = MU_ERR_IO;
    if (fclose(r->file) != 0) rc = MU_ERR_IO;
  }
  if (!keep || rc < 0) unlink(r->path);
  record_clear(r);
  return rc;
}

int mu_record_stop(int record) {
  MuRecord *r = record_of(record);
  if (!r) return MU_ERR_HANDLE;
  if (r->finalized) return MU_ERR_ARG;
  if (r->stream) SDL_PauseAudioStreamDevice(r->stream);
  record_quiet(r);
  int rc = mu_record_poll(record);
  if (rc < 0) { record_release(r, 0); return rc; }
  if (r->stream) SDL_DestroyAudioStream(r->stream);
  r->stream = NULL;
  int finalized = MU_OK;
  if (record_header(r->file, (uint32_t)r->bytes) < 0) finalized = MU_ERR_IO;
  if (fflush(r->file) != 0) finalized = MU_ERR_IO;
  if (fsync(fileno(r->file)) != 0) finalized = MU_ERR_IO;
  if (fclose(r->file) != 0) finalized = MU_ERR_IO;
  if (finalized < 0) {
    r->file = NULL; unlink(r->path); record_clear(r); return MU_ERR_IO;
  }
  r->file = NULL;
  r->finalized = 1;
  return MU_OK;
}

int mu_record_cancel(int record) {
  MuRecord *r = record_of(record);
  return r ? record_release(r, 0) : MU_ERR_HANDLE;
}

// Transfer a finalized file to the application. Until this call, the recorder
// still owns the path and process exit will remove it.
int mu_record_keep(int record) {
  MuRecord *r = record_of(record);
  if (!r) return MU_ERR_HANDLE;
  if (!r->finalized) return MU_ERR_ARG;
  record_clear(r);
  return MU_OK;
}

int mu_record_count(void) {
  int n = 0;
  for (int i = 0; i < MU_MAX_RECORD; i++) if (g_record[i].used) n++;
  return n;
}

// --------------------------------------------------------------- clipboard

int mu_clipboard_set(const uint8_t *text, size_t len) {
  if (!g_ready) return MU_ERR_INIT;
  char *buf = (char *)SDL_malloc(len + 1);
  if (!buf) return MU_ERR_FULL;
  SDL_memcpy(buf, text, len); buf[len] = '\0';
  bool ok = SDL_SetClipboardText(buf);
  SDL_free(buf);
  return ok ? MU_OK : MU_ERR_PLATFORM;
}

// Scalar returns only, so the text comes back through a caller-owned buffer in
// two steps: ask for the length, then copy. `mu_clipboard_read` returns the
// number of bytes written, which is what the TS wrapper needs to size a string.
static char  *g_clip;
static size_t g_clip_len;

int mu_clipboard_poll(void) {
  if (!g_ready) return MU_ERR_INIT;
  if (g_clip) { SDL_free(g_clip); g_clip = NULL; g_clip_len = 0; }
  if (!SDL_HasClipboardText()) return 0;
  g_clip = SDL_GetClipboardText();
  if (!g_clip) return 0;
  g_clip_len = SDL_strlen(g_clip);
  return (int)g_clip_len;
}

int mu_clipboard_byte(int i) {
  if (!g_clip || i < 0 || (size_t)i >= g_clip_len) return MU_ERR_ARG;
  return (unsigned char)g_clip[i];
}

// What the clipboard holds besides text: a picture (a screenshot, an image
// copied in a browser) or files copied in a file manager. The data is staged
// here; a picture is written whole by `mu_clipboard_media_save`, so megabytes
// never cross the FFI a byte at a time, and a file list is read back like text.
static const char *const MU_MEDIA_MIMES[] = {
  "image/png", "image/jpeg", "image/webp", "image/gif", "text/uri-list",
};
static void  *g_pasted;
static size_t g_pasted_len;

// Stages the first kind on offer, pictures first: 1 png, 2 jpeg, 3 webp,
// 4 gif, 5 a list of copied files; 0 when there is none of them.
int mu_clipboard_media_poll(void) {
  if (!g_ready) return MU_ERR_INIT;
  if (g_pasted) { SDL_free(g_pasted); g_pasted = NULL; g_pasted_len = 0; }
  for (int k = 0; k < (int)SDL_arraysize(MU_MEDIA_MIMES); k++) {
    if (!SDL_HasClipboardData(MU_MEDIA_MIMES[k])) continue;
    size_t len = 0;
    void *data = SDL_GetClipboardData(MU_MEDIA_MIMES[k], &len);
    if (!data || len == 0) { SDL_free(data); continue; }
    g_pasted = data;
    g_pasted_len = len;
    return k + 1;
  }
  return 0;
}

int mu_clipboard_media_length(void) { return g_pasted ? (int)g_pasted_len : 0; }

int mu_clipboard_media_byte(int i) {
  if (!g_pasted || i < 0 || (size_t)i >= g_pasted_len) return MU_ERR_ARG;
  return ((const unsigned char *)g_pasted)[i];
}

// A file's bytes offered on the clipboard as `mime` (a picture to copy, or a
// test's stand-in for one). The bytes are kept here until the next offer,
// since the compositor asks for them whenever another app pastes.
static void  *g_offer;
static size_t g_offer_len;
static char   g_offer_mime[128];

static const void *mu_offer_data(void *userdata, const char *mime, size_t *size) {
  (void)userdata;
  if (g_offer && mime && SDL_strcmp(mime, g_offer_mime) == 0) { *size = g_offer_len; return g_offer; }
  *size = 0;
  return NULL;
}

int mu_clipboard_set_file(const uint8_t *mime, size_t mime_len, const uint8_t *path, size_t path_len) {
  if (!g_ready) return MU_ERR_INIT;
  char p[4096];
  if (mime_len == 0 || mime_len >= sizeof g_offer_mime || path_len == 0 || path_len >= sizeof p) return MU_ERR_ARG;
  SDL_memcpy(p, path, path_len); p[path_len] = '\0';
  size_t len = 0;
  void *data = SDL_LoadFile(p, &len);
  if (!data) return MU_ERR_PLATFORM;
  if (g_offer) SDL_free(g_offer);
  g_offer = data;
  g_offer_len = len;
  SDL_memcpy(g_offer_mime, mime, mime_len); g_offer_mime[mime_len] = '\0';
  const char *mimes[1] = { g_offer_mime };
  return SDL_SetClipboardData(mu_offer_data, NULL, NULL, mimes, 1) ? MU_OK : MU_ERR_PLATFORM;
}

// Writes the staged data to `path`, which must not exist yet.
int mu_clipboard_media_save(const uint8_t *path, size_t len) {
  if (!g_pasted) return MU_ERR_ARG;
  char p[4096];
  if (len == 0 || len >= sizeof p) return MU_ERR_ARG;
  SDL_memcpy(p, path, len); p[len] = '\0';
  if (SDL_GetPathInfo(p, NULL)) return MU_ERR_ARG;
  SDL_IOStream *io = SDL_IOFromFile(p, "wb");
  if (!io) return MU_ERR_PLATFORM;
  size_t written = SDL_WriteIO(io, g_pasted, g_pasted_len);
  bool closed = SDL_CloseIO(io);
  if (written != g_pasted_len || !closed) { SDL_RemovePath(p); return MU_ERR_PLATFORM; }
  return MU_OK;
}

// ------------------------------------------------------------------ timing

// Milliseconds since init, as a double so long-running windows do not wrap and
// animation clocks stay monotonic past the 24 days an int32 of ms would give.
double mu_now_ms(void) { return (double)SDL_GetTicksNS() / 1.0e6; }

int mu_cache_stats(int which) {
  switch (which) {
    case 0: return g_cache_hits;
    case 1: return g_cache_misses;
    case 2: return g_cache_evictions;
    case 3: return (int)(g_text_bytes / 1024);
    case 4: { int n = 0; for (int i = 0; i < MU_TEXT_CACHE; i++) if (g_text[i].used) n++; return n; }
    default: return MU_ERR_ARG;
  }
}

// ---------------------------------------------------------------- painting

static Uint32 pack_rgba(uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  return ((Uint32)a << 24) | ((Uint32)r << 16) | ((Uint32)g << 8) | (Uint32)b;
}

// The compositor reads a window's pixels as premultiplied by their alpha, so a
// translucent background is cleared premultiplied. Everything drawn over it
// with ordinary blending (straight-alpha source over a premultiplied target)
// stays premultiplied: colour = src*a + dst*(1-a), alpha = a + dst_a*(1-a).
int mu_clear(int win, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  SDL_SetRenderClipRect(s->r, NULL);
  if (a < 255) {
    r = (uint8_t)(((unsigned)r * a + 127u) / 255u);
    g = (uint8_t)(((unsigned)g * a + 127u) / 255u);
    b = (uint8_t)(((unsigned)b * a + 127u) / 255u);
  }
  SDL_SetRenderDrawColor(s->r, r, g, b, a);
  SDL_RenderClear(s->r);
  return MU_OK;
}

int mu_fill_rect(int win, int x, int y, int w, int h,
                 uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w <= 0 || h <= 0) return MU_OK;
  SDL_FRect rect = { (float)x, (float)y, (float)w, (float)h };
  SDL_SetRenderDrawBlendMode(s->r, SDL_BLENDMODE_BLEND);
  SDL_SetRenderDrawColor(s->r, r, g, b, a);
  SDL_RenderFillRect(s->r, &rect);
  return MU_OK;
}

// Filled rounded rectangle, built from horizontal spans so it needs no geometry
// buffer and no per-corner texture. Radius is clamped to half the shorter side.
// A corner row is one opaque span plus the few pixels the arc covers only in
// part, each drawn at its coverage, so a circle has a smooth rim, not steps.
int mu_fill_round_rect(int win, int x, int y, int w, int h, int radius,
                       uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w <= 0 || h <= 0) return MU_OK;
  int max_r = (w < h ? w : h) / 2;
  if (radius > max_r) radius = max_r;
  if (radius <= 0) return mu_fill_rect(win, x, y, w, h, r, g, b, a);

  SDL_SetRenderDrawBlendMode(s->r, SDL_BLENDMODE_BLEND);
  SDL_SetRenderDrawColor(s->r, r, g, b, a);

  SDL_FRect mid = { (float)x, (float)(y + radius), (float)w, (float)(h - 2 * radius) };
  SDL_RenderFillRect(s->r, &mid);

  float rf = (float)radius;
  for (int dy = 0; dy < radius; dy++) {
    // Pixel centres of this row sit `fy` above the corner circle's centre.
    float fy = rf - ((float)dy + 0.5f);
    // Columns in from the side edge to the first pixel that is wholly inside.
    int inset = radius;
    for (int dx = 0; dx < radius; dx++) {
      float fx = rf - ((float)dx + 0.5f);
      // How much of the pixel the circle covers, from its centre's distance
      // to the rim. It only grows along the row towards the middle.
      float cover = rf + 0.5f - SDL_sqrtf(fx * fx + fy * fy);
      if (cover >= 1.0f) { inset = dx; break; }
      if (cover <= 0.0f) continue;
      float lx = (float)(x + dx), rx = (float)(x + w - 1 - dx);
      float ty = (float)(y + dy), by = (float)(y + h - 1 - dy);
      SDL_FRect rim[4] = { { lx, ty, 1.0f, 1.0f }, { rx, ty, 1.0f, 1.0f },
                           { lx, by, 1.0f, 1.0f }, { rx, by, 1.0f, 1.0f } };
      SDL_SetRenderDrawColor(s->r, r, g, b, (Uint8)((float)a * cover + 0.5f));
      SDL_RenderFillRects(s->r, rim, 4);
    }
    if (w - 2 * inset <= 0) continue;
    SDL_FRect rows[2] = { { (float)(x + inset), (float)(y + dy), (float)(w - 2 * inset), 1.0f },
                          { (float)(x + inset), (float)(y + h - dy - 1), (float)(w - 2 * inset), 1.0f } };
    SDL_SetRenderDrawColor(s->r, r, g, b, a);
    SDL_RenderFillRects(s->r, rows, 2);
  }
  return MU_OK;
}

int mu_stroke_rect(int win, int x, int y, int w, int h, int thickness,
                   uint8_t r, uint8_t g, uint8_t b, uint8_t a);

// How much of the pixel whose centre sits (fx, fy) from a rounded corner's
// circle centre lies inside a rounded rectangle whose corner circle has radius
// `rad` and whose straight sides lie `rad` from that centre. A radius of zero
// or less is a square corner `-rad` beyond the centre.
static float corner_cover(float fx, float fy, float rad) {
  if (rad <= 0.0f) {
    float edge = -rad;
    float cx = edge + 0.5f - fx, cy = edge + 0.5f - fy;
    cx = cx < 0.0f ? 0.0f : (cx > 1.0f ? 1.0f : cx);
    cy = cy < 0.0f ? 0.0f : (cy > 1.0f ? 1.0f : cy);
    return cx * cy;
  }
  float c = rad + 0.5f - SDL_sqrtf(fx * fx + fy * fy);
  return c < 0.0f ? 0.0f : (c > 1.0f ? 1.0f : c);
}

// A border of `thickness` that follows a rounded rectangle's corners, the
// stroke that goes with mu_fill_round_rect: a translucent box keeps its rim on
// its own curve instead of a square frame around it.
int mu_stroke_round_rect(int win, int x, int y, int w, int h, int radius, int thickness,
                         uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w <= 0 || h <= 0 || thickness <= 0) return MU_OK;
  int max_r = (w < h ? w : h) / 2;
  if (radius > max_r) radius = max_r;
  if (radius <= 0) return mu_stroke_rect(win, x, y, w, h, thickness, r, g, b, a);
  if (thickness * 2 > w) thickness = w / 2;
  if (thickness * 2 > h) thickness = h / 2;

  SDL_SetRenderDrawBlendMode(s->r, SDL_BLENDMODE_BLEND);
  SDL_SetRenderDrawColor(s->r, r, g, b, a);
  // The straight runs between the corners.
  SDL_FRect sides[4] = {
    { (float)(x + radius), (float)y, (float)(w - 2 * radius), (float)thickness },
    { (float)(x + radius), (float)(y + h - thickness), (float)(w - 2 * radius), (float)thickness },
    { (float)x, (float)(y + radius), (float)thickness, (float)(h - 2 * radius) },
    { (float)(x + w - thickness), (float)(y + radius), (float)thickness, (float)(h - 2 * radius) },
  };
  SDL_RenderFillRects(s->r, sides, 4);

  // The corners: each pixel takes what the outer shape covers less what the
  // inner one does. Whole pixels go out in batches; partial ones one by one.
  float rf = (float)radius, ri = (float)(radius - thickness);
  SDL_FRect full[64];
  int nfull = 0;
  for (int dy = 0; dy < radius; dy++) {
    float fy = rf - ((float)dy + 0.5f);
    for (int dx = 0; dx < radius; dx++) {
      float fx = rf - ((float)dx + 0.5f);
      float cover = corner_cover(fx, fy, rf) - corner_cover(fx, fy, ri);
      if (cover <= 0.004f) continue;
      float lx = (float)(x + dx), rx = (float)(x + w - 1 - dx);
      float ty = (float)(y + dy), by = (float)(y + h - 1 - dy);
      SDL_FRect px[4] = { { lx, ty, 1.0f, 1.0f }, { rx, ty, 1.0f, 1.0f },
                          { lx, by, 1.0f, 1.0f }, { rx, by, 1.0f, 1.0f } };
      if (cover >= 0.996f) {
        for (int k = 0; k < 4; k++) full[nfull++] = px[k];
        if (nfull == 64) {
          SDL_SetRenderDrawColor(s->r, r, g, b, a);
          SDL_RenderFillRects(s->r, full, nfull);
          nfull = 0;
        }
      } else {
        SDL_SetRenderDrawColor(s->r, r, g, b, (Uint8)((float)a * cover + 0.5f));
        SDL_RenderFillRects(s->r, px, 4);
      }
    }
  }
  if (nfull > 0) {
    SDL_SetRenderDrawColor(s->r, r, g, b, a);
    SDL_RenderFillRects(s->r, full, nfull);
  }
  return MU_OK;
}

int mu_stroke_rect(int win, int x, int y, int w, int h, int thickness,
                   uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w <= 0 || h <= 0 || thickness <= 0) return MU_OK;
  if (thickness * 2 > w) thickness = w / 2;
  if (thickness * 2 > h) thickness = h / 2;
  mu_fill_rect(win, x, y, w, thickness, r, g, b, a);
  mu_fill_rect(win, x, y + h - thickness, w, thickness, r, g, b, a);
  mu_fill_rect(win, x, y + thickness, thickness, h - 2 * thickness, r, g, b, a);
  mu_fill_rect(win, x + w - thickness, y + thickness, thickness, h - 2 * thickness, r, g, b, a);
  return MU_OK;
}

// Triangles from a canvas, in one colour. `data` is packed little-endian
// float32 triples (x, y, coverage) in window logical pixels, three vertices
// per triangle; a trailing partial triangle is ignored. Each vertex takes the
// colour at `a * coverage`, so a fringe whose outer side has coverage 0 fades
// the shape out over it, the way mu_image_draw_round smooths its rim. Drawn
// under the window's current clip and scale. The vertex buffer is kept and
// only grows, so a canvas redrawn every frame allocates nothing.
static SDL_Vertex *g_tri_verts;
static size_t      g_tri_cap;

int mu_draw_triangles(int win, const uint8_t *data, size_t len,
                      uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  size_t n = len / 12;
  n -= n % 3;
  if (n == 0 || a == 0 || !data) return MU_OK;
  if (n > (size_t)0x7fffffff) return MU_ERR_ARG;
  if (n > g_tri_cap) {
    size_t want = g_tri_cap ? g_tri_cap : 768;
    while (want < n) want *= 2;
    SDL_Vertex *grown = realloc(g_tri_verts, want * sizeof(SDL_Vertex));
    if (!grown) return MU_ERR_LIMIT;
    g_tri_verts = grown;
    g_tri_cap = want;
  }
  const float fr = (float)r / 255.0f, fg = (float)g / 255.0f, fb = (float)b / 255.0f;
  const float fa = (float)a / 255.0f;
  for (size_t i = 0; i < n; i++) {
    float xyc[3];
    memcpy(xyc, data + i * 12, sizeof(xyc));
    float cover = xyc[2] < 0.0f ? 0.0f : (xyc[2] > 1.0f ? 1.0f : xyc[2]);
    g_tri_verts[i] = (SDL_Vertex){ { xyc[0], xyc[1] }, { fr, fg, fb, fa * cover }, { 0.0f, 0.0f } };
  }
  SDL_SetRenderDrawBlendMode(s->r, SDL_BLENDMODE_BLEND);
  return SDL_RenderGeometry(s->r, NULL, g_tri_verts, (int)n, NULL, 0) ? MU_OK : MU_ERR_PLATFORM;
}

// Clipping is what makes scroll containers and overflow:hidden possible.
// Passing w or h <= 0 clears the clip instead of setting an empty one.
int mu_clip_set(int win, int x, int y, int w, int h) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (w <= 0 || h <= 0) { SDL_SetRenderClipRect(s->r, NULL); return MU_OK; }
  SDL_Rect c = { x, y, w, h };
  SDL_SetRenderClipRect(s->r, &c);
  return MU_OK;
}

int mu_clip_clear(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  SDL_SetRenderClipRect(s->r, NULL);
  return MU_OK;
}

// Returns the drawn width so callers can advance a caret without a second
// measure pass; negative values are error codes.
int mu_draw_text(int win, int font, int x, int y, const uint8_t *text, size_t len,
                 uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  MuWin  *ws = win_of(win);
  MuFont *fs = font_of(font);
  if (!ws || !fs) return MU_ERR_HANDLE;
  if (!text || !len) return 0;

  MuText *e = text_cache_get(ws, win, font, fs, text, len, pack_rgba(r, g, b, a));
  if (!e) return MU_ERR_PLATFORM;

  SDL_FRect dst = { (float)x, (float)y, (float)e->w, (float)e->h };
  SDL_RenderTexture(ws->r, e->tex, NULL, &dst);
  return e->w;
}

int mu_present(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  SDL_RenderPresent(s->r);
  g_frame++;
  return MU_OK;
}

// ---------------------------------------------------------------- events

// Event payloads are flattened into five ints plus an optional UTF-8 string,
// because the ABI cannot pass a struct. The string points at a stack buffer that
// is only valid for the duration of the callback, which is exactly the lifetime
// scriptc guarantees for a call-scoped callback parameter.
typedef void (*mu_event_cb)(int type, int a, int b, int c, int d,
                            const char *text, void *ctx);

// ---------------------------------------------------------------- files

// A chooser request. SDL keeps the filter pointer until the callback runs —
// under the portal that is whenever the user is done — so the strings live
// here, in the request, rather than on the caller's stack.
typedef struct {
  int                  used;
  int                  gen;
  int                  win;
  int                  nfilters;
  SDL_DialogFileFilter filters[MU_MAX_FILTER];
  char                *text;    // backing store for filter names and patterns
  char                *folder;  // start location; the path, for open/reveal
  int                  fd;      // the file handed to the portal, for open/reveal
  int                  reveal;
  int                  uri;     // open a web link (text) rather than a file
} MuDialog;

static MuDialog   g_dialog[MU_MAX_DIALOG];
static const char g_test_source[] = "mullion-test";

// A chooser answers on whatever thread the platform likes. The result crosses
// back as SDL events, which is the one queue the loop already drains, so no
// second wakeup mechanism is needed. kind 0 carries one path (n is its index),
// 1 says the request is done (n is the count), 2 says it failed (text is why).
typedef struct { int kind; int n; char text[]; } MuDialogMsg;

static void dialog_post(int req, int kind, int n, const char *text) {
  size_t len = text ? strlen(text) : 0;
  MuDialogMsg *m = SDL_malloc(sizeof(MuDialogMsg) + len + 1);
  if (!m) return;
  m->kind = kind;
  m->n = n;
  if (len) memcpy(m->text, text, len);
  m->text[len] = '\0';
  SDL_Event e;
  SDL_zero(e);
  e.type = g_dialog_event;
  e.user.code = req;
  e.user.data1 = m;
  mu_push_event(&e);
}

static void SDLCALL dialog_cb(void *ud, const char * const *filelist, int filter) {
  (void)filter;
  int req = (int)(intptr_t)ud;
  // NULL is the platform's "could not ask": no portal and no zenity, or a
  // D-Bus failure. An empty list is a user who changed their mind.
  if (!filelist) { dialog_post(req, 2, 0, SDL_GetError()); return; }
  int n = 0;
  for (; filelist[n]; n++) dialog_post(req, 0, n, filelist[n]);
  dialog_post(req, 1, n, "");
}

static MuDialog *dialog_of(int h) {
  int i = mu_index(h);
  if (i < 0 || i >= MU_MAX_DIALOG) return NULL;
  MuDialog *d = &g_dialog[i];
  if (!d->used || d->gen != mu_gen(h)) return NULL;
  return d;
}

static void dialog_free(MuDialog *d) {
  SDL_free(d->text);
  SDL_free(d->folder);
  d->text = NULL;
  d->folder = NULL;
  d->nfilters = 0;
  d->uri = 0;
  d->used = 0;
}

// Ask the desktop for a path. mode 0 opens existing files, 1 asks where to
// save one, 2 picks folders. Returns a request handle; the answer arrives as
// events. `filters` is "Images:png;jpg|Everything:*" — a name, a colon and an
// SDL pattern per entry, bar-separated; folder choosers ignore it. `location`
// is where the chooser opens: a folder, or for a save a "folder/name" whose
// name is suggested to the user. Empty leaves it to the desktop. Under
// MULLION_DIALOG_TEST nothing is shown and the request waits for
// mu_dialog_resolve.
int mu_dialog_open(int win, int mode, int allow_many, const uint8_t *filters, size_t flen,
                   const uint8_t *folder, size_t dlen) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (!g_dialog_event) return MU_ERR_INIT;
  if (mode < 0 || mode > 2) return MU_ERR_ARG;
  for (int i = 0; i < MU_MAX_DIALOG; i++) {
    MuDialog *d = &g_dialog[i];
    if (d->used) continue;
    d->text = SDL_malloc(flen + 1);
    if (!d->text) return MU_ERR_PLATFORM;
    if (flen) memcpy(d->text, filters, flen);
    d->text[flen] = '\0';
    d->nfilters = 0;
    char *p = d->text;
    while (*p && d->nfilters < MU_MAX_FILTER) {
      char *bar = strchr(p, '|');
      if (bar) *bar = '\0';
      char *colon = strchr(p, ':');
      SDL_DialogFileFilter *f = &d->filters[d->nfilters++];
      if (colon) { *colon = '\0'; f->name = p; f->pattern = colon + 1; }
      else { f->name = p; f->pattern = p; }
      if (!bar) break;
      p = bar + 1;
    }
    d->folder = NULL;
    if (dlen) {
      d->folder = SDL_malloc(dlen + 1);
      if (!d->folder) { dialog_free(d); return MU_ERR_PLATFORM; }
      memcpy(d->folder, folder, dlen);
      d->folder[dlen] = '\0';
    }
    d->win = win;
    d->used = 1;
    d->gen++;
    int h = mu_pack(i, d->gen);
    if (g_dialog_test) return h;
    const SDL_DialogFileFilter *f = d->nfilters ? d->filters : NULL;
    void *ud = (void *)(intptr_t)h;
    if (mode == 0)      SDL_ShowOpenFileDialog(dialog_cb, ud, s->w, f, d->nfilters, d->folder, allow_many != 0);
    else if (mode == 1) SDL_ShowSaveFileDialog(dialog_cb, ud, s->w, f, d->nfilters, d->folder);
    else                SDL_ShowOpenFolderDialog(dialog_cb, ud, s->w, d->folder, allow_many != 0);
    return h;
  }
  return MU_ERR_FULL;
}

// ---------------------------------------------------------------- open, reveal

// Opening a file with its default application, or showing it in the file
// manager, goes through the portal's OpenURI interface. The file crosses as a
// descriptor rather than a path, which is what lets a sandboxed desktop grant
// exactly that file and nothing else. The call may take as long as the user
// takes over an app chooser, so it runs on its own thread with a private bus
// connection and reports back through the request events.
static const char *PORTAL_NAME = "org.freedesktop.portal.Desktop";
static const char *PORTAL_PATH = "/org/freedesktop/portal/desktop";

static void add_dict_string(DBusMessageIter *dict, const char *key, const char *value) {
  DBusMessageIter entry, var;
  dbus_message_iter_open_container(dict, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
  dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
  dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "s", &var);
  dbus_message_iter_append_basic(&var, DBUS_TYPE_STRING, &value);
  dbus_message_iter_close_container(&entry, &var);
  dbus_message_iter_close_container(dict, &entry);
}

// Values in a{sv} already live in one variant. A property whose documented
// type is itself `v` therefore needs a second, inner variant.
static void add_dict_variant_string(DBusMessageIter *dict, const char *key, const char *value) {
  DBusMessageIter entry, outer, inner;
  dbus_message_iter_open_container(dict, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
  dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
  dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "v", &outer);
  dbus_message_iter_open_container(&outer, DBUS_TYPE_VARIANT, "s", &inner);
  dbus_message_iter_append_basic(&inner, DBUS_TYPE_STRING, &value);
  dbus_message_iter_close_container(&outer, &inner);
  dbus_message_iter_close_container(&entry, &outer);
  dbus_message_iter_close_container(dict, &entry);
}

static void add_dict_bool(DBusMessageIter *dict, const char *key, int value) {
  DBusMessageIter entry, var;
  dbus_bool_t b = value ? TRUE : FALSE;
  dbus_message_iter_open_container(dict, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
  dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
  dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "b", &var);
  dbus_message_iter_append_basic(&var, DBUS_TYPE_BOOLEAN, &b);
  dbus_message_iter_close_container(&entry, &var);
  dbus_message_iter_close_container(dict, &entry);
}

// The portal answers with a Response signal on a request object whose path is
// derived from our unique name and a token we choose. Subscribing before the
// call is what makes a fast answer impossible to miss.
static int open_thread(void *arg) {
  MuDialog *d = arg;
  int req = mu_pack((int)(d - g_dialog), d->gen);
  DBusError err;
  dbus_error_init(&err);
  DBusConnection *c = dbus_bus_get_private(DBUS_BUS_SESSION, &err);
  if (!c) {
    if (!d->reveal && SDL_OpenURL(d->text)) { dialog_post(req, 1, 1, ""); }
    else dialog_post(req, 2, 0, err.message ? err.message : "no session bus");
    dbus_error_free(&err);
    if (d->fd >= 0) close(d->fd);
    return 0;
  }
  dbus_connection_set_exit_on_disconnect(c, FALSE);

  char sender[128];
  const char *unique = dbus_bus_get_unique_name(c);
  size_t n = 0;
  for (const char *p = unique && *unique == ':' ? unique + 1 : ""; *p && n < sizeof(sender) - 1; p++)
    sender[n++] = *p == '.' ? '_' : *p;
  sender[n] = '\0';
  char token[32];
  snprintf(token, sizeof(token), "mullion%d", req & 0x7fffffff);
  char reqpath[256];
  snprintf(reqpath, sizeof(reqpath), "/org/freedesktop/portal/desktop/request/%s/%s", sender, token);
  char match[400];
  snprintf(match, sizeof(match),
           "type='signal',interface='org.freedesktop.portal.Request',member='Response',path='%s'", reqpath);
  dbus_bus_add_match(c, match, NULL);
  dbus_connection_flush(c);

  DBusMessage *m = dbus_message_new_method_call(PORTAL_NAME, PORTAL_PATH, "org.freedesktop.portal.OpenURI",
                                                d->uri ? "OpenURI" : d->reveal ? "OpenDirectory" : "OpenFile");
  DBusMessageIter it, dict;
  const char *parent = "";
  dbus_message_iter_init_append(m, &it);
  dbus_message_iter_append_basic(&it, DBUS_TYPE_STRING, &parent);
  if (d->uri) {
    const char *uri = d->text;
    dbus_message_iter_append_basic(&it, DBUS_TYPE_STRING, &uri);
  } else {
    dbus_message_iter_append_basic(&it, DBUS_TYPE_UNIX_FD, &d->fd);
  }
  dbus_message_iter_open_container(&it, DBUS_TYPE_ARRAY, "{sv}", &dict);
  add_dict_string(&dict, "handle_token", token);
  if (d->uri) add_dict_bool(&dict, "ask", 0);
  else if (!d->reveal) { add_dict_bool(&dict, "ask", 0); add_dict_bool(&dict, "writable", 0); }
  dbus_message_iter_close_container(&it, &dict);

  DBusMessage *reply = dbus_connection_send_with_reply_and_block(c, m, 10000, &err);
  dbus_message_unref(m);
  int result = -1;
  char why[256] = "";
  if (!reply) {
    // No portal on this desktop. Opening still has the desktop's own handler
    // to fall back on; revealing has nothing that is not a shell.
    if (!d->reveal && SDL_OpenURL(d->text)) result = 0;
    else snprintf(why, sizeof(why), "%s", err.message ? err.message : "the portal did not answer");
    dbus_error_free(&err);
  } else {
    const char *got = NULL;
    if (dbus_message_get_args(reply, NULL, DBUS_TYPE_OBJECT_PATH, &got, DBUS_TYPE_INVALID) &&
        got && strcmp(got, reqpath) != 0) {
      // An older portal names the request itself; listen there too.
      snprintf(reqpath, sizeof(reqpath), "%s", got);
      snprintf(match, sizeof(match),
               "type='signal',interface='org.freedesktop.portal.Request',member='Response',path='%s'", reqpath);
      dbus_bus_add_match(c, match, NULL);
      dbus_connection_flush(c);
    }
    dbus_message_unref(reply);
    Uint64 deadline = SDL_GetTicks() + 120000;
    while (result < 0 && SDL_GetTicks() < deadline) {
      if (!dbus_connection_read_write(c, 250)) { snprintf(why, sizeof(why), "lost the session bus"); break; }
      DBusMessage *sig;
      while ((sig = dbus_connection_pop_message(c))) {
        if (dbus_message_is_signal(sig, "org.freedesktop.portal.Request", "Response") &&
            dbus_message_has_path(sig, reqpath)) {
          DBusMessageIter ri;
          dbus_uint32_t code = 2;
          if (dbus_message_iter_init(sig, &ri) && dbus_message_iter_get_arg_type(&ri) == DBUS_TYPE_UINT32)
            dbus_message_iter_get_basic(&ri, &code);
          result = (int)code;
        }
        dbus_message_unref(sig);
      }
    }
    if (result < 0 && !why[0]) snprintf(why, sizeof(why), "no answer from the portal");
  }
  dbus_connection_close(c);
  dbus_connection_unref(c);
  if (d->fd >= 0) close(d->fd);
  // Portal codes: 0 done, 1 the user cancelled, 2 it could not be done.
  if (result == 0)      dialog_post(req, 1, 1, "");
  else if (result == 1) dialog_post(req, 1, 0, "");
  else                  dialog_post(req, 2, 0, why[0] ? why : "the desktop could not open it");
  return 0;
}

// Open `path` with its default application (reveal 0) or show it in the file
// manager (reveal 1). Local files only: the path must open, which is also
// what rejects URLs. Answers like a chooser: done with count 1 on success,
// 0 when the user backed out of an app chooser, failed with a reason.
int mu_open_path(int win, int reveal, const uint8_t *path, size_t len) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (!g_dialog_event) return MU_ERR_INIT;
  if (!len || path[0] != '/') return MU_ERR_ARG;
  for (int i = 0; i < MU_MAX_DIALOG; i++) {
    MuDialog *d = &g_dialog[i];
    if (d->used) continue;
    d->text = SDL_malloc(len + 8);
    if (!d->text) return MU_ERR_PLATFORM;
    memcpy(d->text, "file://", 7);
    memcpy(d->text + 7, path, len);
    d->text[len + 7] = '\0';
    d->fd = open(d->text + 7, O_RDONLY | O_CLOEXEC);
    if (d->fd < 0) { SDL_free(d->text); d->text = NULL; return MU_ERR_ARG; }
    d->folder = NULL;
    d->nfilters = 0;
    d->reveal = reveal != 0;
    d->uri = 0;
    d->win = win;
    d->used = 1;
    d->gen++;
    int h = mu_pack(i, d->gen);
    if (g_dialog_test) { close(d->fd); d->fd = -1; return h; }
    SDL_Thread *t = SDL_CreateThread(open_thread, "mullion-open", d);
    if (!t) { close(d->fd); dialog_free(d); return MU_ERR_PLATFORM; }
    SDL_DetachThread(t);
    return h;
  }
  return MU_ERR_FULL;
}

// Open a web link in the desktop's browser, through the portal's OpenURI
// (the desktop's own handler when there is no portal). Only an http or https
// link of printable ASCII, no spaces, is passed on: anything else (a file:,
// a scheme that runs something, a link carrying control characters) is
// refused here. Answers like mu_open_path.
int mu_open_url(int win, const uint8_t *url, size_t len) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (!g_dialog_event) return MU_ERR_INIT;
  if (len < 10 || len > 4096) return MU_ERR_ARG;
  size_t scheme = 0;
  if (len > 8 && SDL_strncasecmp((const char *)url, "https://", 8) == 0) scheme = 8;
  else if (SDL_strncasecmp((const char *)url, "http://", 7) == 0) scheme = 7;
  if (!scheme || url[scheme] == '/' || url[scheme] == '\0') return MU_ERR_ARG;
  for (size_t i = 0; i < len; i++)
    if (url[i] <= 0x20 || url[i] >= 0x7f) return MU_ERR_ARG;
  for (int i = 0; i < MU_MAX_DIALOG; i++) {
    MuDialog *d = &g_dialog[i];
    if (d->used) continue;
    d->text = SDL_malloc(len + 1);
    if (!d->text) return MU_ERR_PLATFORM;
    memcpy(d->text, url, len);
    d->text[len] = '\0';
    d->fd = -1;
    d->folder = NULL;
    d->nfilters = 0;
    d->reveal = 0;
    d->uri = 1;
    d->win = win;
    d->used = 1;
    d->gen++;
    int h = mu_pack(i, d->gen);
    if (g_dialog_test) return h;
    SDL_Thread *t = SDL_CreateThread(open_thread, "mullion-open", d);
    if (!t) { dialog_free(d); return MU_ERR_PLATFORM; }
    SDL_DetachThread(t);
    return h;
  }
  return MU_ERR_FULL;
}

// Test hook: answer a request the way the platform would, through the same
// callback and the same queue. `list` is newline-separated paths (empty for a
// cancel); a non-zero status reports `list` as the failure reason instead.
int mu_dialog_resolve(int req, const uint8_t *list, size_t len, int status) {
  MuDialog *d = dialog_of(req);
  if (!d) return MU_ERR_HANDLE;
  char *buf = SDL_malloc(len + 1);
  if (!buf) return MU_ERR_PLATFORM;
  if (len) memcpy(buf, list, len);
  buf[len] = '\0';
  if (status) {
    SDL_SetError("%s", buf);
    dialog_cb((void *)(intptr_t)req, NULL, -1);
    SDL_free(buf);
    return MU_OK;
  }
  int n = 0;
  if (len) { n = 1; for (size_t i = 0; i < len; i++) if (buf[i] == '\n') n++; }
  const char **arr = SDL_malloc(sizeof(char *) * (size_t)(n + 1));
  if (!arr) { SDL_free(buf); return MU_ERR_PLATFORM; }
  int k = 0;
  if (len) {
    arr[k++] = buf;
    for (char *q = buf; *q; q++) if (*q == '\n') { *q = '\0'; arr[k++] = q + 1; }
  }
  arr[k] = NULL;
  dialog_cb((void *)(intptr_t)req, arr, -1);
  SDL_free(arr);
  SDL_free(buf);
  return MU_OK;
}

// Test hook: queue a drop the way the compositor would, so the same dispatch
// path is under test. kind 0 begins a drop, 1 carries one path, 2 ends it.
int mu_drop_push(int win, int kind, const uint8_t *path, size_t len) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  if (kind < 0 || kind > 2) return MU_ERR_ARG;
  SDL_Event e;
  SDL_zero(e);
  e.type = kind == 0 ? SDL_EVENT_DROP_BEGIN
         : kind == 1 ? SDL_EVENT_DROP_FILE : SDL_EVENT_DROP_COMPLETE;
  e.drop.windowID = s->id;
  // Marks the data as ours to free: SDL only reclaims strings it created.
  e.drop.source = g_test_source;
  if (kind == 1) {
    char *p = SDL_malloc(len + 1);
    if (!p) return MU_ERR_PLATFORM;
    if (len) memcpy(p, path, len);
    p[len] = '\0';
    e.drop.data = p;
  }
  return mu_push_event(&e) ? MU_OK : MU_ERR_PLATFORM;
}

// Query the compositor's current keyboard-focus flag once when a runtime
// window is created. Subsequent state is maintained from focus events so the
// same behavior is deterministic under the headless driver.
int mu_window_focused(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  return (SDL_GetWindowFlags(s->w) & SDL_WINDOW_INPUT_FOCUS) ? 1 : 0;
}

// Test hook: enqueue the native focus event that the compositor would send.
int mu_focus_push(int win, int gained) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  SDL_Event e;
  SDL_zero(e);
  e.type = gained ? SDL_EVENT_WINDOW_FOCUS_GAINED : SDL_EVENT_WINDOW_FOCUS_LOST;
  e.window.windowID = s->id;
  return mu_push_event(&e) ? MU_OK : MU_ERR_PLATFORM;
}

// Test hook: enqueue the same close request a window manager sends. This is
// deliberately a request, not a forced destroy; the runtime's close handler
// still decides whether the window closes or merely hides.
int mu_window_close_push(int win) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  SDL_Event e;
  SDL_zero(e);
  e.type = SDL_EVENT_WINDOW_CLOSE_REQUESTED;
  e.window.windowID = s->id;
  return mu_push_event(&e) ? MU_OK : MU_ERR_PLATFORM;
}

// --------------------------------------------------------- notifications

// The portal owns displayed notifications. Mullion keeps only one private bus
// connection for action signals and, in deterministic test mode, a fixed set
// of projected notifications. Production memory therefore does not grow with
// the number of IDs an application posts.
#define MU_NOTIFICATION_ID_MAX     128
#define MU_NOTIFICATION_TITLE_MAX  256
#define MU_NOTIFICATION_BODY_MAX  4096
#define MU_NOTIFICATION_TARGET_MAX 512
#define MU_NOTIFICATION_ACTION_MAX  64
#define MU_NOTIFICATION_TOKEN_MAX  512
#define MU_NOTIFICATION_ICON_PATH_MAX 1024
// A picture for the notification travels in the message itself; a contact's
// photo or an app icon is a few dozen KiB, so anything far larger is dropped
// rather than pushed through the session bus.
#define MU_NOTIFICATION_ICON_BYTES (2 * 1024 * 1024)

typedef struct {
  int  used;
  char id[MU_NOTIFICATION_ID_MAX + 1];
  char title[MU_NOTIFICATION_TITLE_MAX + 1];
  char body[MU_NOTIFICATION_BODY_MAX + 1];
  char target[MU_NOTIFICATION_TARGET_MAX + 1];
  char icon[MU_NOTIFICATION_ICON_PATH_MAX + 1];
  int  priority;
} MuTestNotification;

static DBusConnection *g_notification_bus;
static MuTestNotification g_test_notification[MU_MAX_TEST_NOTIFICATION];
static char g_notification_action_id[MU_NOTIFICATION_ID_MAX + 1];
static char g_notification_action_name[MU_NOTIFICATION_ACTION_MAX + 1];
static char g_notification_action_target[MU_NOTIFICATION_TARGET_MAX + 1];
static char g_notification_activation_token[MU_NOTIFICATION_TOKEN_MAX + 1];
static int  g_notification_action_ready;

static int notification_copy(char *dst, size_t cap, const uint8_t *src, size_t len) {
  if ((len && !src) || len >= cap || (len && memchr(src, '\0', len))) return 0;
  if (len) memcpy(dst, src, len);
  dst[len] = '\0';
  return dbus_validate_utf8(dst, NULL) != FALSE;
}

static void notification_bus_close(void) {
  if (!g_notification_bus) return;
  dbus_connection_close(g_notification_bus);
  dbus_connection_unref(g_notification_bus);
  g_notification_bus = NULL;
}

static int notification_bus_open(void) {
  if (g_notification_test) return MU_OK;
  if (g_notification_bus && dbus_connection_get_is_connected(g_notification_bus)) return MU_OK;
  notification_bus_close();
  DBusError err;
  dbus_error_init(&err);
  DBusConnection *c = dbus_bus_get_private(DBUS_BUS_SESSION, &err);
  if (!c) { dbus_error_free(&err); return MU_ERR_PLATFORM; }
  dbus_connection_set_exit_on_disconnect(c, FALSE);
  dbus_bus_add_match(c,
    "type='signal',path='/org/freedesktop/portal/desktop',"
    "interface='org.freedesktop.portal.Notification',member='ActionInvoked'", &err);
  if (dbus_error_is_set(&err)) {
    dbus_error_free(&err);
    dbus_connection_close(c);
    dbus_connection_unref(c);
    return MU_ERR_PLATFORM;
  }
  dbus_connection_flush(c);
  g_notification_bus = c;
  return MU_OK;
}

static MuTestNotification *test_notification_slot(const char *id, int create) {
  MuTestNotification *free_slot = NULL;
  for (int i = 0; i < MU_MAX_TEST_NOTIFICATION; i++) {
    MuTestNotification *n = &g_test_notification[i];
    if (n->used && strcmp(n->id, id) == 0) return n;
    if (!n->used && !free_slot) free_slot = n;
  }
  return create ? free_slot : NULL;
}

// The picture file's bytes, or NULL when there is none, it cannot be read, or
// it is too large to send. A notification without its picture is still worth
// posting, so none of these is an error.
static void *notification_icon_bytes(const char *path, size_t *size) {
  *size = 0;
  if (!path[0]) return NULL;
  size_t n = 0;
  void *data = SDL_LoadFile(path, &n);
  if (!data) return NULL;
  if (n == 0 || n > MU_NOTIFICATION_ICON_BYTES) { SDL_free(data); return NULL; }
  *size = n;
  return data;
}

// "icon": a serialized GIcon, ('bytes', <ay>), the form the portal accepts
// from an application that is not sandboxed. It hands the picture to the
// notification daemon as image data.
static void add_dict_icon_bytes(DBusMessageIter *dict, const void *data, size_t size) {
  DBusMessageIter entry, variant, strct, inner, array;
  const char *key = "icon", *kind = "bytes";
  const unsigned char *bytes = (const unsigned char *)data;
  int count = (int)size;
  dbus_message_iter_open_container(dict, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
  dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
  dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "(sv)", &variant);
  dbus_message_iter_open_container(&variant, DBUS_TYPE_STRUCT, NULL, &strct);
  dbus_message_iter_append_basic(&strct, DBUS_TYPE_STRING, &kind);
  dbus_message_iter_open_container(&strct, DBUS_TYPE_VARIANT, "ay", &inner);
  dbus_message_iter_open_container(&inner, DBUS_TYPE_ARRAY, "y", &array);
  dbus_message_iter_append_fixed_array(&array, DBUS_TYPE_BYTE, &bytes, count);
  dbus_message_iter_close_container(&inner, &array);
  dbus_message_iter_close_container(&strct, &inner);
  dbus_message_iter_close_container(&variant, &strct);
  dbus_message_iter_close_container(&entry, &variant);
  dbus_message_iter_close_container(dict, &entry);
}

int mu_notification_post_icon(const uint8_t *id, size_t id_len,
                              const uint8_t *title, size_t title_len,
                              const uint8_t *body, size_t body_len,
                              const uint8_t *target, size_t target_len,
                              int priority,
                              const uint8_t *icon, size_t icon_len);

// Post or replace by ID. Success means the request was accepted by the local
// session-bus transport; the portal API deliberately cannot promise that the
// desktop actually presented it.
int mu_notification_post(const uint8_t *id, size_t id_len,
                         const uint8_t *title, size_t title_len,
                         const uint8_t *body, size_t body_len,
                         const uint8_t *target, size_t target_len,
                         int priority) {
  return mu_notification_post_icon(id, id_len, title, title_len, body, body_len,
                                   target, target_len, priority, NULL, 0);
}

// As mu_notification_post, with a picture shown beside the text: a PNG or
// JPEG file, such as the sender's photo or the app's icon.
int mu_notification_post_icon(const uint8_t *id, size_t id_len,
                              const uint8_t *title, size_t title_len,
                              const uint8_t *body, size_t body_len,
                              const uint8_t *target, size_t target_len,
                              int priority,
                              const uint8_t *icon, size_t icon_len) {
  if (!g_ready) return MU_ERR_INIT;
  if (!id_len || !title_len || priority < 0 || priority > 3) return MU_ERR_ARG;
  char id_buf[MU_NOTIFICATION_ID_MAX + 1], title_buf[MU_NOTIFICATION_TITLE_MAX + 1];
  char body_buf[MU_NOTIFICATION_BODY_MAX + 1], target_buf[MU_NOTIFICATION_TARGET_MAX + 1];
  char icon_buf[MU_NOTIFICATION_ICON_PATH_MAX + 1];
  if (!notification_copy(id_buf, sizeof(id_buf), id, id_len) ||
      !notification_copy(title_buf, sizeof(title_buf), title, title_len) ||
      !notification_copy(body_buf, sizeof(body_buf), body, body_len) ||
      !notification_copy(target_buf, sizeof(target_buf), target, target_len) ||
      !notification_copy(icon_buf, sizeof(icon_buf), icon, icon_len)) return MU_ERR_ARG;
  size_t icon_size = 0;
  void *icon_data = notification_icon_bytes(icon_buf, &icon_size);

  if (g_notification_test) {
    MuTestNotification *n = test_notification_slot(id_buf, 1);
    if (!n) return MU_ERR_FULL;
    n->used = 1;
    SDL_strlcpy(n->id, id_buf, sizeof(n->id));
    SDL_strlcpy(n->title, title_buf, sizeof(n->title));
    SDL_strlcpy(n->body, body_buf, sizeof(n->body));
    SDL_strlcpy(n->target, target_buf, sizeof(n->target));
    // The path, only when its picture would have been sent.
    SDL_strlcpy(n->icon, icon_data ? icon_buf : "", sizeof(n->icon));
    n->priority = priority;
    SDL_free(icon_data);
    return MU_OK;
  }

  if (notification_bus_open() != MU_OK) { SDL_free(icon_data); return MU_ERR_PLATFORM; }
  DBusMessage *m = dbus_message_new_method_call(PORTAL_NAME, PORTAL_PATH,
    "org.freedesktop.portal.Notification", "AddNotification");
  if (!m) { SDL_free(icon_data); return MU_ERR_PLATFORM; }
  DBusMessageIter it, dict;
  const char *id_arg = id_buf;
  dbus_message_iter_init_append(m, &it);
  dbus_message_iter_append_basic(&it, DBUS_TYPE_STRING, &id_arg);
  dbus_message_iter_open_container(&it, DBUS_TYPE_ARRAY, "{sv}", &dict);
  add_dict_string(&dict, "title", title_buf);
  if (body_buf[0]) add_dict_string(&dict, "body", body_buf);
  static const char *priorities[] = { "low", "normal", "high", "urgent" };
  add_dict_string(&dict, "priority", priorities[priority]);
  if (target_buf[0]) {
    add_dict_string(&dict, "default-action", "default");
    add_dict_variant_string(&dict, "default-action-target", target_buf);
  }
  if (icon_data) add_dict_icon_bytes(&dict, icon_data, icon_size);
  SDL_free(icon_data);
  dbus_message_iter_close_container(&it, &dict);
  dbus_message_set_no_reply(m, TRUE);
  dbus_bool_t sent = dbus_connection_send(g_notification_bus, m, NULL);
  dbus_message_unref(m);
  if (!sent) return MU_ERR_PLATFORM;
  dbus_connection_flush(g_notification_bus);
  return dbus_connection_get_is_connected(g_notification_bus) ? MU_OK : MU_ERR_PLATFORM;
}

int mu_notification_remove(const uint8_t *id, size_t id_len) {
  if (!g_ready) return MU_ERR_INIT;
  char id_buf[MU_NOTIFICATION_ID_MAX + 1];
  if (!id_len || !notification_copy(id_buf, sizeof(id_buf), id, id_len)) return MU_ERR_ARG;
  if (g_notification_test) {
    MuTestNotification *n = test_notification_slot(id_buf, 0);
    if (n) memset(n, 0, sizeof(*n));
    return MU_OK;
  }
  if (notification_bus_open() != MU_OK) return MU_ERR_PLATFORM;
  DBusMessage *m = dbus_message_new_method_call(PORTAL_NAME, PORTAL_PATH,
    "org.freedesktop.portal.Notification", "RemoveNotification");
  if (!m) return MU_ERR_PLATFORM;
  const char *id_arg = id_buf;
  dbus_message_append_args(m, DBUS_TYPE_STRING, &id_arg, DBUS_TYPE_INVALID);
  dbus_message_set_no_reply(m, TRUE);
  dbus_bool_t sent = dbus_connection_send(g_notification_bus, m, NULL);
  dbus_message_unref(m);
  if (!sent) return MU_ERR_PLATFORM;
  dbus_connection_flush(g_notification_bus);
  return dbus_connection_get_is_connected(g_notification_bus) ? MU_OK : MU_ERR_PLATFORM;
}

static void notification_unwrap(DBusMessageIter *value) {
  while (dbus_message_iter_get_arg_type(value) == DBUS_TYPE_VARIANT) {
    DBusMessageIter nested;
    dbus_message_iter_recurse(value, &nested);
    *value = nested;
  }
}

static void notification_read_platform(DBusMessageIter *value) {
  notification_unwrap(value);
  if (dbus_message_iter_get_arg_type(value) != DBUS_TYPE_ARRAY) return;
  DBusMessageIter entries;
  dbus_message_iter_recurse(value, &entries);
  while (dbus_message_iter_get_arg_type(&entries) == DBUS_TYPE_DICT_ENTRY) {
    DBusMessageIter entry;
    dbus_message_iter_recurse(&entries, &entry);
    const char *key = NULL;
    if (dbus_message_iter_get_arg_type(&entry) == DBUS_TYPE_STRING)
      dbus_message_iter_get_basic(&entry, &key);
    if (dbus_message_iter_next(&entry) &&
        dbus_message_iter_get_arg_type(&entry) == DBUS_TYPE_VARIANT) {
      DBusMessageIter variant;
      dbus_message_iter_recurse(&entry, &variant);
      if (key && strcmp(key, "activation-token") == 0 &&
          dbus_message_iter_get_arg_type(&variant) == DBUS_TYPE_STRING) {
        const char *token = NULL;
        dbus_message_iter_get_basic(&variant, &token);
        SDL_strlcpy(g_notification_activation_token, token ? token : "",
                    sizeof(g_notification_activation_token));
      }
    }
    dbus_message_iter_next(&entries);
  }
}

static int notification_read_action(DBusMessage *m) {
  DBusMessageIter it;
  if (!dbus_message_iter_init(m, &it) || dbus_message_iter_get_arg_type(&it) != DBUS_TYPE_STRING)
    return 0;
  const char *id = NULL, *action = NULL;
  dbus_message_iter_get_basic(&it, &id);
  if (!dbus_message_iter_next(&it) || dbus_message_iter_get_arg_type(&it) != DBUS_TYPE_STRING) return 0;
  dbus_message_iter_get_basic(&it, &action);
  if (!dbus_message_iter_next(&it) || dbus_message_iter_get_arg_type(&it) != DBUS_TYPE_ARRAY) return 0;
  SDL_strlcpy(g_notification_action_id, id ? id : "", sizeof(g_notification_action_id));
  SDL_strlcpy(g_notification_action_name, action ? action : "", sizeof(g_notification_action_name));
  g_notification_action_target[0] = '\0';
  g_notification_activation_token[0] = '\0';
  DBusMessageIter values;
  dbus_message_iter_recurse(&it, &values);
  while (dbus_message_iter_get_arg_type(&values) == DBUS_TYPE_VARIANT) {
    DBusMessageIter value;
    dbus_message_iter_recurse(&values, &value);
    notification_unwrap(&value);
    if (!g_notification_action_target[0] && dbus_message_iter_get_arg_type(&value) == DBUS_TYPE_STRING) {
      const char *target = NULL;
      dbus_message_iter_get_basic(&value, &target);
      SDL_strlcpy(g_notification_action_target, target ? target : "", sizeof(g_notification_action_target));
    } else {
      notification_read_platform(&value);
    }
    dbus_message_iter_next(&values);
  }
  g_notification_action_ready = 1;
  return 1;
}

// Pull one activation without blocking. The TS loop drains repeatedly and
// invokes application listeners on its render thread.
int mu_notification_poll(void) {
  if (!g_ready) return MU_ERR_INIT;
  if (g_notification_action_ready) return 1;
  if (g_notification_test || !g_notification_bus) return 0;
  if (!dbus_connection_read_write(g_notification_bus, 0)) {
    notification_bus_close();
    return MU_ERR_PLATFORM;
  }
  DBusMessage *m;
  while ((m = dbus_connection_pop_message(g_notification_bus))) {
    int action = dbus_message_is_signal(m, "org.freedesktop.portal.Notification", "ActionInvoked")
      ? notification_read_action(m) : 0;
    dbus_message_unref(m);
    if (action) return 1;
  }
  return 0;
}

int mu_notification_action_byte(int which, int pos) {
  if (!g_notification_action_ready || pos < 0) return MU_ERR_ARG;
  const char *value = which == 0 ? g_notification_action_id
                    : which == 1 ? g_notification_action_name
                    : which == 2 ? g_notification_action_target
                    : which == 3 ? g_notification_activation_token : NULL;
  if (!value) return MU_ERR_ARG;
  size_t len = strlen(value);
  if ((size_t)pos >= len) return -1;
  return (unsigned char)value[pos];
}

int mu_notification_action_take(void) {
  if (!g_notification_action_ready) return MU_ERR_ARG;
  g_notification_action_ready = 0;
  return MU_OK;
}

int mu_notification_test_count(void) {
  if (!g_ready) return MU_ERR_INIT;
  if (!g_notification_test) return MU_ERR_ARG;
  int count = 0;
  for (int i = 0; i < MU_MAX_TEST_NOTIFICATION; i++) if (g_test_notification[i].used) count++;
  return count;
}

static MuTestNotification *test_notification_nth(int index) {
  for (int i = 0; i < MU_MAX_TEST_NOTIFICATION; i++) {
    if (!g_test_notification[i].used) continue;
    if (index-- == 0) return &g_test_notification[i];
  }
  return NULL;
}

int mu_notification_test_byte(int index, int which, int pos) {
  if (!g_ready) return MU_ERR_INIT;
  if (!g_notification_test || pos < 0) return MU_ERR_ARG;
  MuTestNotification *n = test_notification_nth(index);
  if (!n) return MU_ERR_ARG;
  const char *value = which == 0 ? n->id : which == 1 ? n->title
                    : which == 2 ? n->body : which == 3 ? n->target
                    : which == 5 ? n->icon : NULL;
  if (which == 4) return pos == 0 ? n->priority : -1;
  if (!value) return MU_ERR_ARG;
  size_t len = strlen(value);
  return (size_t)pos < len ? (unsigned char)value[pos] : -1;
}

int mu_notification_test_invoke(const uint8_t *id, size_t id_len,
                                const uint8_t *action, size_t action_len,
                                const uint8_t *target, size_t target_len) {
  if (!g_ready) return MU_ERR_INIT;
  if (!g_notification_test) return MU_ERR_ARG;
  if (g_notification_action_ready) return MU_ERR_FULL;
  if (!id_len || !action_len) return MU_ERR_ARG;
  if (!notification_copy(g_notification_action_id, sizeof(g_notification_action_id), id, id_len) ||
      !notification_copy(g_notification_action_name, sizeof(g_notification_action_name), action, action_len) ||
      !notification_copy(g_notification_action_target, sizeof(g_notification_action_target), target, target_len))
    return MU_ERR_ARG;
  g_notification_activation_token[0] = '\0';
  g_notification_action_ready = 1;
  return MU_OK;
}

static int win_handle_from_id(Uint32 id) {
  for (int i = 0; i < MU_MAX_WIN; i++)
    if (g_win[i].used && g_win[i].id == id) return mu_pack(i, g_win[i].gen);
  return 0;
}

static int dispatch_dialog(SDL_Event *e, mu_event_cb cb, void *ctx) {
  MuDialogMsg *m = e->user.data1;
  int req = e->user.code;
  if (!m) return 0;
  if (m->kind == 0) {
    cb(EV_PICK_FILE, req, m->n, 0, 0, m->text, ctx);
  } else {
    // The request is over either way. Hand focus back to the window that asked
    // before the app hears the answer, so a handler that starts typing or opens
    // another window does so from a focused app.
    MuDialog *d = dialog_of(req);
    if (d) {
      MuWin *w = win_of(d->win);
      if (w) SDL_RaiseWindow(w->w);
      dialog_free(d);
    }
    cb(EV_PICK_DONE, req, m->kind == 1 ? m->n : 0, m->kind == 2 ? -1 : 0, 0, m->text, ctx);
  }
  SDL_free(m);
  return 1;
}

static int dispatch(SDL_Event *e, mu_event_cb cb, void *ctx) {
  switch (e->type) {
    case SDL_EVENT_QUIT:
      cb(EV_QUIT, 0, 0, 0, 0, "", ctx); return 1;
    case SDL_EVENT_WINDOW_CLOSE_REQUESTED:
      cb(EV_WINDOW_CLOSE, win_handle_from_id(e->window.windowID), 0, 0, 0, "", ctx); return 1;
    case SDL_EVENT_WINDOW_RESIZED:
      cb(EV_RESIZE, win_handle_from_id(e->window.windowID), e->window.data1, e->window.data2, 0, "", ctx); return 1;
    case SDL_EVENT_WINDOW_FOCUS_GAINED:
      cb(EV_FOCUS_IN, win_handle_from_id(e->window.windowID), 0, 0, 0, "", ctx); return 1;
    case SDL_EVENT_WINDOW_FOCUS_LOST:
      cb(EV_FOCUS_OUT, win_handle_from_id(e->window.windowID), 0, 0, 0, "", ctx); return 1;
    case SDL_EVENT_WINDOW_MOUSE_LEAVE:
      cb(EV_MOUSE_LEAVE, win_handle_from_id(e->window.windowID), 0, 0, 0, "", ctx); return 1;
    case SDL_EVENT_MOUSE_BUTTON_DOWN:
      cb(EV_MOUSE_DOWN, win_handle_from_id(e->button.windowID),
         (int)e->button.x, (int)e->button.y, e->button.button, "", ctx); return 1;
    case SDL_EVENT_MOUSE_BUTTON_UP:
      cb(EV_MOUSE_UP, win_handle_from_id(e->button.windowID),
         (int)e->button.x, (int)e->button.y, e->button.button, "", ctx); return 1;
    case SDL_EVENT_MOUSE_MOTION:
      cb(EV_MOUSE_MOVE, win_handle_from_id(e->motion.windowID),
         (int)e->motion.x, (int)e->motion.y, 0, "", ctx); return 1;
    case SDL_EVENT_MOUSE_WHEEL:
      // scaled x100 so sub-line trackpad deltas survive the integer boundary
      cb(EV_WHEEL, win_handle_from_id(e->wheel.windowID),
         (int)(e->wheel.x * 100.0f), (int)(e->wheel.y * 100.0f), 0, "", ctx); return 1;
    case SDL_EVENT_KEY_DOWN:
      cb(EV_KEY_DOWN, win_handle_from_id(e->key.windowID),
         (int)e->key.key, (int)e->key.mod, e->key.repeat ? 1 : 0, "", ctx); return 1;
    case SDL_EVENT_KEY_UP:
      cb(EV_KEY_UP, win_handle_from_id(e->key.windowID),
         (int)e->key.key, (int)e->key.mod, 0, "", ctx); return 1;
    case SDL_EVENT_TEXT_INPUT: {
      char buf[64];
      SDL_strlcpy(buf, e->text.text ? e->text.text : "", sizeof(buf));
      cb(EV_TEXT, win_handle_from_id(e->text.windowID), 0, 0, 0, buf, ctx); return 1;
    }
    case SDL_EVENT_DROP_BEGIN:
      cb(EV_DROP_BEGIN, win_handle_from_id(e->drop.windowID), 0, 0, 0, "", ctx); return 1;
    case SDL_EVENT_DROP_FILE: {
      // The path goes through as SDL hands it over, whatever its length: the
      // callback borrows it for the call and the runtime copies it out.
      const char *data = e->drop.data ? e->drop.data : "";
      cb(EV_DROP_FILE, win_handle_from_id(e->drop.windowID),
         (int)e->drop.x, (int)e->drop.y, 0, data, ctx);
      if (e->drop.source == g_test_source) SDL_free((void *)e->drop.data);
      return 1;
    }
    case SDL_EVENT_DROP_COMPLETE:
      cb(EV_DROP_COMPLETE, win_handle_from_id(e->drop.windowID),
         (int)e->drop.x, (int)e->drop.y, 0, "", ctx); return 1;
    default:
      if (e->type == g_dialog_event) return dispatch_dialog(e, cb, ctx);
      if (e->type == g_media_event) return 0;      // a wake-up only; the loop polls
      if (e->type == g_tray_event) {
        cb(EV_TRAY, e->user.code, 0, 0, 0, "", ctx);
        return 1;
      }
      return 0;
  }
}

int mu_pump_events(mu_event_cb cb, void *ctx) {
  if (!g_ready) return MU_ERR_INIT;
  SDL_Event e;
  int n = 0;
  while (SDL_PollEvent(&e)) n += dispatch(&e, cb, ctx);
  return n;
}

// Block until something happens or `timeout_ms` elapses, then drain. This is the
// difference between an idle app costing 0% CPU and one spinning at 60fps for a
// screen that is not changing.
int mu_wait_events(int timeout_ms, mu_event_cb cb, void *ctx) {
  if (!g_ready) return MU_ERR_INIT;
  SDL_Event e;
  int n = 0;
  if (SDL_WaitEventTimeout(&e, timeout_ms)) {
    n += dispatch(&e, cb, ctx);
    while (SDL_PollEvent(&e)) n += dispatch(&e, cb, ctx);
  }
  return n;
}

int mu_text_input(int win, int enabled) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  int ok = enabled ? SDL_StartTextInput(s->w) : SDL_StopTextInput(s->w);
  return ok ? MU_OK : MU_ERR_PLATFORM;
}

int mu_set_cursor(int shape) {
  static SDL_Cursor *cache[4];
  SDL_SystemCursor ids[4] = {
    SDL_SYSTEM_CURSOR_DEFAULT, SDL_SYSTEM_CURSOR_POINTER,
    SDL_SYSTEM_CURSOR_TEXT,    SDL_SYSTEM_CURSOR_NS_RESIZE
  };
  if (shape < 0 || shape > 3) return MU_ERR_ARG;
  if (!cache[shape]) cache[shape] = SDL_CreateSystemCursor(ids[shape]);
  if (!cache[shape]) return MU_ERR_PLATFORM;
  return SDL_SetCursor(cache[shape]) ? MU_OK : MU_ERR_PLATFORM;
}

// ---------------------------------------------------------------- diagnostics

int mu_ticks(void) { return (int)(SDL_GetTicks() & 0x7fffffff); }

// Read the window back into a file. Used by the screenshot tests, which is the
// only honest way to assert that a layout engine produced the right pixels.
int mu_capture(int win, const uint8_t *path, size_t len) {
  MuWin *s = win_of(win);
  if (!s) return MU_ERR_HANDLE;
  char buf[512];
  size_t n = len < sizeof(buf) - 1 ? len : sizeof(buf) - 1;
  if (path && n) memcpy(buf, path, n);
  buf[n] = '\0';
  SDL_Surface *surf = SDL_RenderReadPixels(s->r, NULL);
  if (!surf) return MU_ERR_PLATFORM;
  int ok = SDL_SaveBMP(surf, buf);
  SDL_DestroySurface(surf);
  return ok ? MU_OK : MU_ERR_PLATFORM;
}

// Memory accounting, in KiB.
//
// Plain RSS is the wrong headline number for a GPU-accelerated process: on this
// machine ~200 MB of it is shared, read-only pages of the Mesa/NVIDIA stack that
// every accelerated process maps, Electron included. Charging that to the app
// would flatter nobody and mislead everyone. `MU_MEM_PRIVATE` (Private_Dirty) is
// what this process actually costs the system; `MU_MEM_PSS` is its fair share of
// everything it touches. The benchmark quotes all three.
enum { MU_MEM_RSS = 0, MU_MEM_PSS = 1, MU_MEM_PRIVATE = 2, MU_MEM_ANON = 3, MU_MEM_HEAP = 4 };

static int read_kb(const char *path, const char *key) {
  FILE *f = fopen(path, "r");
  if (!f) return MU_ERR_PLATFORM;
  size_t klen = strlen(key);
  char line[256];
  int kb = MU_ERR_PLATFORM;
  while (fgets(line, sizeof(line), f)) {
    if (strncmp(line, key, klen) == 0) { kb = atoi(line + klen); break; }
  }
  fclose(f);
  return kb;
}

int mu_mem_kb(int which) {
  switch (which) {
    case MU_MEM_RSS:     return read_kb("/proc/self/status", "VmRSS:");
    case MU_MEM_PSS:     return read_kb("/proc/self/smaps_rollup", "Pss:");
    case MU_MEM_PRIVATE: return read_kb("/proc/self/smaps_rollup", "Private_Dirty:");
    case MU_MEM_ANON:    return read_kb("/proc/self/smaps_rollup", "Pss_Anon:");
    case MU_MEM_HEAP: {
      // Bytes the program holds from malloc right now, across every arena,
      // mmapped chunks included. The page counts above move with the
      // allocator's own caching and the renderer's surfaces; this one moves
      // only when something is allocated and not freed.
      struct mallinfo2 mi = mallinfo2();
      return (int)((mi.uordblks + mi.hblkhd) / 1024);
    }
    default: return MU_ERR_ARG;
  }
}

int mu_rss_kb(void) { return mu_mem_kb(MU_MEM_RSS); }

int mu_waker_stop(void);

int mu_quit(void) {
  // SDL_Quit disconnects (frees) the Wayland display, and the waker may be
  // prepared to read it and blocked in poll; stop it first. Idempotent, so
  // the runtime's own stop afterwards is a no-op.
  mu_waker_stop();
  notification_bus_close();
  memset(g_test_notification, 0, sizeof(g_test_notification));
  g_notification_action_ready = 0;
  g_notification_action_id[0] = '\0';
  g_notification_action_name[0] = '\0';
  g_notification_action_target[0] = '\0';
  g_notification_activation_token[0] = '\0';
  for (int i = 0; i < MU_MAX_RECORD; i++)
    if (g_record[i].used) record_release(&g_record[i], 0);
  if (g_record_devices) { SDL_free(g_record_devices); g_record_devices = NULL; }
  g_record_device_count = 0;
  for (int i = 0; i < MU_MAX_MEDIA; i++)
    if (g_media[i].used) media_release(&g_media[i]);
  for (int i = 0; i < MU_MAX_IMAGE; i++)
    if (g_image[i].used) { SDL_DestroyTexture(g_image[i].tex); g_image[i].used = 0; }
  if (g_clip) { SDL_free(g_clip); g_clip = NULL; g_clip_len = 0; }
  for (int i = 0; i < MU_TEXT_CACHE; i++)
    if (g_text[i].used) { text_cache_release(&g_text[i]); }
  for (int i = 0; i < MU_MAX_FONT; i++)
    if (g_font[i].used) font_release(&g_font[i], mu_pack(i, g_font[i].gen));
  for (int i = 0; i < MU_MAX_TRAY; i++)
    if (g_tray[i].used) tray_release(mu_pack(i, g_tray[i].gen), &g_tray[i]);
  for (int i = 0; i < MU_MAX_WIN; i++)
    if (g_win[i].used) { SDL_DestroyRenderer(g_win[i].r); SDL_DestroyWindow(g_win[i].w); g_win[i].used = 0; }
  if (g_ready) { TTF_Quit(); SDL_Quit(); g_ready = 0; }
  g_notification_test = 0;
  g_tray_test = 0;
  return MU_OK;
}
