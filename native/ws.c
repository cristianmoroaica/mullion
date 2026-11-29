// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

#define _GNU_SOURCE
// A WebSocket client (RFC 6455).
//
// The shape mirrors native/http.c and for the same reasons: a worker thread
// owns the socket so the UI never blocks on it, and received messages are
// handed to the script side through a file rather than through the FFI, because
// scalar-only returns would otherwise mean one call per byte. Messages here run
// to hundreds of kilobytes.
//
// ws:// and wss:// both go through net.c; over wss the frames below ride a
// verified TLS session and nothing else changes. The server's
// Sec-WebSocket-Accept is checked: it proves the peer completed *this*
// handshake rather than replaying one, and the SHA-1 it needs comes with the
// TLS library, so it no longer costs anything to carry.

#include "net.h"

#include <SDL3/SDL.h>
#include <openssl/evp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MU_MAX_WS       8
// A ceiling on one message, so a broken or hostile peer cannot make us allocate
// without bound. It is generous because t3code sends a whole thread -- every
// message and every tool result -- as a single value, and the largest real
// thread on this machine is 45 MB. Exceeding it drops that one message rather
// than closing the socket: one pathological thread must not take down the shell
// subscription the rest of the UI is reading.
#define MU_WS_MAX_MSG   (128u << 20)

/** The ceiling, overridable through MULLION_WS_MAX_MSG (bytes). The override
 *  exists so a test can provoke the drop path without moving a hundred
 *  megabytes through a fixture; it is read once per connection. */
static size_t ws_max_msg(void) {
  const char *e = SDL_getenv("MULLION_WS_MAX_MSG");
  if (!e || !*e) return MU_WS_MAX_MSG;
  long v = SDL_strtol(e, NULL, 10);
  return v > 0 ? (size_t)v : MU_WS_MAX_MSG;
}

enum {
  MU_WS_CONNECTING = 0,
  MU_WS_OPEN       = 1,
  MU_WS_CLOSED     = 2
  // Failures are the shared MU_NET_ERR_* codes from net.h.
};

typedef struct MuMsg {
  struct MuMsg *next;
  size_t len;
  char *data;
} MuMsg;

typedef struct {
  SDL_Thread *th;
  char host[256], port[8], path[1024];
  int tls;
  char *headers;

  MuStream st;
  SDL_AtomicInt state;
  SDL_AtomicInt stop;
  SDL_AtomicInt dropped;         // messages refused for exceeding MU_WS_MAX_MSG

  SDL_Mutex *lock;
  MuMsg *in_head, *in_tail;      // received messages, oldest first
  MuMsg *out_head, *out_tail;    // queued for the worker to send
  int in_count;

  int used, gen;
} MuWs;

static MuWs g_ws[MU_MAX_WS];

static int ws_pack(int i, int gen) { return ((gen & 0x7ffff) << 12) | ((i + 1) & 0xfff); }

static MuWs *ws_of(int h) {
  int i = (h & 0xfff) - 1;
  if (i < 0 || i >= MU_MAX_WS) return NULL;
  MuWs *s = &g_ws[i];
  if (!s->used || s->gen != ((h >> 12) & 0x7ffff)) return NULL;
  return s;
}

static void queue_push(MuMsg **head, MuMsg **tail, char *data, size_t len) {
  MuMsg *m = (MuMsg *)SDL_malloc(sizeof(MuMsg));
  if (!m) { SDL_free(data); return; }
  m->next = NULL; m->data = data; m->len = len;
  if (*tail) (*tail)->next = m; else *head = m;
  *tail = m;
}

static MuMsg *queue_pop(MuMsg **head, MuMsg **tail) {
  MuMsg *m = *head;
  if (!m) return NULL;
  *head = m->next;
  if (!*head) *tail = NULL;
  return m;
}

static void queue_clear(MuMsg **head, MuMsg **tail) {
  MuMsg *m = *head;
  while (m) { MuMsg *n = m->next; SDL_free(m->data); SDL_free(m); m = n; }
  *head = NULL; *tail = NULL;
}

// ------------------------------------------------------------------- base64

static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static void b64(const unsigned char *in, size_t n, char *out) {
  size_t i = 0, o = 0;
  while (i + 2 < n) {
    unsigned v = (unsigned)(in[i] << 16 | in[i + 1] << 8 | in[i + 2]);
    out[o++] = B64[(v >> 18) & 63]; out[o++] = B64[(v >> 12) & 63];
    out[o++] = B64[(v >> 6) & 63];  out[o++] = B64[v & 63];
    i += 3;
  }
  if (i < n) {
    unsigned v = (unsigned)(in[i] << 16);
    int two = (i + 1 < n);
    if (two) v |= (unsigned)(in[i + 1] << 8);
    out[o++] = B64[(v >> 18) & 63];
    out[o++] = B64[(v >> 12) & 63];
    out[o++] = two ? B64[(v >> 6) & 63] : '=';
    out[o++] = '=';
  }
  out[o] = '\0';
}

// --------------------------------------------------------------- framing

/** Write one frame. Client frames must be masked -- a server will close the
 *  connection over an unmasked one, which is a confusing way to learn this. */
static int send_frame(MuStream *st, int opcode, const char *payload, size_t len) {
  unsigned char head[14];
  size_t h = 0;
  head[h++] = (unsigned char)(0x80 | opcode);            // FIN + opcode
  unsigned char mask[4];
  for (int i = 0; i < 4; i++) mask[i] = (unsigned char)(SDL_rand(256));

  if (len < 126) {
    head[h++] = (unsigned char)(0x80 | len);
  } else if (len <= 0xffff) {
    head[h++] = 0x80 | 126;
    head[h++] = (unsigned char)((len >> 8) & 0xff);
    head[h++] = (unsigned char)(len & 0xff);
  } else {
    head[h++] = 0x80 | 127;
    for (int i = 7; i >= 0; i--) head[h++] = (unsigned char)((len >> (i * 8)) & 0xff);
  }
  for (int i = 0; i < 4; i++) head[h++] = mask[i];
  if (!mu_stream_send(st, head, h)) return 0;

  if (len == 0) return 1;
  char buf[4096];
  size_t off = 0;
  while (off < len) {
    size_t take = len - off < sizeof(buf) ? len - off : sizeof(buf);
    for (size_t i = 0; i < take; i++)
      buf[i] = (char)((unsigned char)payload[off + i] ^ mask[(off + i) & 3]);
    if (!mu_stream_send(st, buf, take)) return 0;
    off += take;
  }
  return 1;
}

/** Bytes that arrived with the handshake response but belong to the frames
 *  after it. They are served before the socket is read again, so a first frame
 *  the server sent eagerly is never lost. */
typedef struct {
  MuStream *st;
  SDL_AtomicInt *stop;
  char buf[16384];
  size_t have;
} Reader;

/** Read exactly `n` bytes. Returns 1 when they are in, 0 when the stream
 *  ended or failed, and -1 only when `idle_ok` is set and the receive timeout
 *  passed before the first byte -- the moment the worker uses to send what the
 *  UI has queued. Once a byte of something has arrived the rest is waited for. */
static int read_exact(Reader *rd, char *out, size_t n, int idle_ok) {
  size_t got = 0;
  if (rd->have > 0) {
    size_t take = rd->have < n ? rd->have : n;
    memcpy(out, rd->buf, take);
    memmove(rd->buf, rd->buf + take, rd->have - take);
    rd->have -= take;
    got = take;
  }
  while (got < n) {
    int k = mu_stream_recv(rd->st, out + got, n - got);
    if (k == -2) {
      if (got == 0 && idle_ok) return -1;
      if (SDL_GetAtomicInt(rd->stop)) return 0;
      continue;
    }
    if (k <= 0) return 0;
    got += (size_t)k;
  }
  return 1;
}

/** Discard `n` bytes of payload we have decided not to keep. */
static int skip_exact(Reader *rd, size_t n) {
  char sink[16384];
  while (n > 0) {
    size_t want = n < sizeof(sink) ? n : sizeof(sink);
    if (read_exact(rd, sink, want, 0) != 1) return 0;
    n -= want;
  }
  return 1;
}

/** The value the server must echo back: base64(SHA-1(key + GUID)). */
static void accept_for(const char *key, char *out) {
  static const char GUID[] = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  char joined[96];
  snprintf(joined, sizeof(joined), "%s%s", key, GUID);
  unsigned char digest[EVP_MAX_MD_SIZE];
  unsigned int dl = 0;
  EVP_Digest(joined, strlen(joined), digest, &dl, EVP_sha1(), NULL);
  b64(digest, dl, out);
}

/** Find a header's value in a response head, name matched without case.
 *  Copies the trimmed value into `out`; returns 0 if the header is absent. */
static int header_value(const char *head, size_t head_len, const char *name,
                        char *out, size_t cap) {
  size_t nl = strlen(name);
  for (size_t i = 0; i + nl < head_len; i++) {
    if ((i == 0 || head[i - 1] == '\n') && SDL_strncasecmp(head + i, name, nl) == 0) {
      const char *v = head + i + nl;
      const char *end = memchr(v, '\r', head_len - (i + nl));
      if (!end) end = head + head_len;
      while (v < end && *v == ' ') v++;
      size_t vl = (size_t)(end - v);
      if (vl >= cap) vl = cap - 1;
      memcpy(out, v, vl); out[vl] = '\0';
      return 1;
    }
  }
  return 0;
}

// ------------------------------------------------------------------ worker

static int flush_outgoing(MuWs *s) {
  for (;;) {
    SDL_LockMutex(s->lock);
    MuMsg *m = queue_pop(&s->out_head, &s->out_tail);
    SDL_UnlockMutex(s->lock);
    if (!m) return 1;
    int ok = send_frame(&s->st, 0x1, m->data, m->len);   // text
    SDL_free(m->data); SDL_free(m);
    if (!ok) return 0;
  }
}

// Wakes the loop's sleep (wake.c): the socket opened, a message is queued, one
// was dropped, or the connection ended.
void mu_wake(void);

static int fail(MuWs *s, int code) {
  mu_stream_close(&s->st);
  SDL_SetAtomicInt(&s->state, code);
  return 0;
}

static int worker_run(MuWs *s) {
  int rc = mu_stream_connect(&s->st, s->host, s->port, s->tls);
  if (rc != 0) { SDL_SetAtomicInt(&s->state, rc); return 0; }

  unsigned char nonce[16];
  for (int i = 0; i < 16; i++) nonce[i] = (unsigned char)(SDL_rand(256));
  char key[32];
  b64(nonce, 16, key);

  char head[8192];
  int hn = snprintf(head, sizeof(head),
                    "GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\n"
                    "Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\n"
                    "Sec-WebSocket-Version: 13\r\n%s\r\n",
                    s->path, s->host, key, s->headers ? s->headers : "");
  if (hn <= 0 || (size_t)hn >= sizeof(head) || !mu_stream_send(&s->st, head, (size_t)hn))
    return fail(s, MU_NET_ERR_SEND);

  // Read the handshake response. Anything already buffered past the blank line
  // is the first frame and must not be dropped.
  Reader rd;
  rd.st = &s->st;
  rd.stop = &s->stop;
  rd.have = 0;
  char *sep = NULL;
  while ((sep = (char *)memmem(rd.buf, rd.have, "\r\n\r\n", 4)) == NULL) {
    if (rd.have >= sizeof(rd.buf)) return fail(s, MU_NET_ERR_PROTO);
    int k = mu_stream_recv(&s->st, rd.buf + rd.have, sizeof(rd.buf) - rd.have);
    if (k <= 0) return fail(s, MU_NET_ERR_RECV);
    rd.have += (size_t)k;
  }
  int status = 0;
  if (sscanf(rd.buf, "HTTP/1.%*d %d", &status) != 1 || status != 101)
    return fail(s, MU_NET_ERR_PROTO);
  size_t head_len = (size_t)(sep - rd.buf) + 4;

  char expected[32], got[64];
  accept_for(key, expected);
  if (!header_value(rd.buf, head_len, "sec-websocket-accept:", got, sizeof(got)) ||
      strcmp(got, expected) != 0)
    return fail(s, MU_NET_ERR_PROTO);

  memmove(rd.buf, rd.buf + head_len, rd.have - head_len);
  rd.have -= head_len;

  SDL_SetAtomicInt(&s->state, MU_WS_OPEN);
  mu_wake();

  // Frame loop. The socket gets a short timeout so outgoing messages queued by
  // the UI thread go out promptly even while nothing is arriving.
  mu_stream_set_timeout(&s->st, 50);

  char *msg = NULL;                 // accumulates across continuation frames
  size_t msg_len = 0;
  size_t msg_cap = 0;
  const size_t max_msg = ws_max_msg();
  int skipping = 0;                 // draining the tail of an oversized message
  int msg_op = 0;

  while (!SDL_GetAtomicInt(&s->stop)) {
    if (!flush_outgoing(s)) break;

    unsigned char h2[2];
    int r = read_exact(&rd, (char *)h2, 2, 1);
    if (r < 0) continue;                       // idle: loop to flush and re-check stop
    if (r == 0) break;
    int fin = (h2[0] & 0x80) != 0;
    int opcode = h2[0] & 0x0f;
    int masked = (h2[1] & 0x80) != 0;
    size_t len = h2[1] & 0x7f;

    if (len == 126) {
      unsigned char e[2];
      if (read_exact(&rd, (char *)e, 2, 0) != 1) break;
      len = ((size_t)e[0] << 8) | e[1];
    } else if (len == 127) {
      unsigned char e[8];
      if (read_exact(&rd, (char *)e, 8, 0) != 1) break;
      len = 0;
      for (int i = 0; i < 8; i++) len = (len << 8) | e[i];
    }
    unsigned char mask[4];
    if (masked && read_exact(&rd, (char *)mask, 4, 0) != 1) break;

    if (len > max_msg || msg_len + len > max_msg) {
      // Drain and discard: the frames are already on the wire, and leaving them
      // there would desynchronise every message that follows.
      int ok = skip_exact(&rd, len);
      SDL_free(msg); msg = NULL; msg_len = 0; msg_cap = 0;
      SDL_SetAtomicInt(&s->dropped, SDL_GetAtomicInt(&s->dropped) + 1);
      mu_wake();
      if (!ok) break;
      if (!fin) skipping = 1;
      continue;
    }
    if (skipping) {
      // A continuation of a message we already gave up on.
      if (!skip_exact(&rd, len)) break;
      if (fin) skipping = 0;
      continue;
    }

    char *payload = NULL;
    if (len > 0) {
      payload = (char *)SDL_malloc(len);
      if (!payload) break;
      if (read_exact(&rd, payload, len, 0) != 1) { SDL_free(payload); break; }
      if (masked)
        for (size_t i = 0; i < len; i++)
          payload[i] = (char)((unsigned char)payload[i] ^ mask[i & 3]);
    }

    if (opcode == 0x9) {                        // ping -> pong with the same body
      send_frame(&s->st, 0xa, payload ? payload : "", len);
      SDL_free(payload);
      continue;
    }
    if (opcode == 0xa) { SDL_free(payload); continue; }   // pong
    if (opcode == 0x8) { SDL_free(payload); break; }      // close

    if (opcode == 0x1 || opcode == 0x2) { msg_op = opcode; }
    // opcode 0 is a continuation of the message already being built.

    // Grow geometrically. A 45 MB message arrives in hundreds of frames, and
    // reallocating to the exact size on each one would copy the whole buffer
    // every time -- quadratic in the message size, and measurably so.
    if (msg_len + len + 1 > msg_cap) {
      size_t want = msg_cap ? msg_cap : 8192;
      while (want < msg_len + len + 1) want *= 2;
      char *grown = (char *)SDL_realloc(msg, want);
      if (!grown) { SDL_free(payload); break; }
      msg = grown; msg_cap = want;
    }
    if (len > 0) memcpy(msg + msg_len, payload, len);
    msg_len += len;
    SDL_free(payload);

    if (fin) {
      msg[msg_len] = '\0';
      if (msg_op == 0x1 || msg_op == 0x2) {
        SDL_LockMutex(s->lock);
        queue_push(&s->in_head, &s->in_tail, msg, msg_len);
        s->in_count++;
        SDL_UnlockMutex(s->lock);
        mu_wake();
      } else {
        SDL_free(msg);
      }
      msg = NULL; msg_len = 0; msg_cap = 0;
    }
  }

  SDL_free(msg);
  send_frame(&s->st, 0x8, "", 0);
  mu_stream_close(&s->st);
  int st = SDL_GetAtomicInt(&s->state);
  if (st >= 0) SDL_SetAtomicInt(&s->state, MU_WS_CLOSED);
  return 0;
}

// Every way out sets a final state (closed, or the error), then wakes the loop.
static int worker(void *data) {
  int rc = worker_run((MuWs *)data);
  mu_wake();
  return rc;
}

// -------------------------------------------------------------------- API

/** Open a connection. `headers` is a raw block, each line CRLF-terminated. */
int mu_ws_open(const uint8_t *url, size_t url_len,
               const uint8_t *headers, size_t headers_len) {
  char u[2048];
  if (url_len >= sizeof(u)) return MU_NET_ERR_URL;
  memcpy(u, url, url_len); u[url_len] = '\0';

  char hostbuf[256], portbuf[8], pathbuf[1024];
  int tls = 0;
  int rc = mu_url_parse(u, "ws", "wss", hostbuf, sizeof(hostbuf),
                        portbuf, sizeof(portbuf), pathbuf, sizeof(pathbuf), &tls);
  if (rc != 0) return rc;

  for (int i = 0; i < MU_MAX_WS; i++) {
    MuWs *s = &g_ws[i];
    if (s->used) continue;
    int gen = (s->gen + 1) & 0x7ffff;
    memset(s, 0, sizeof(*s));
    s->used = 1; s->gen = gen; s->tls = tls;
    s->st.fd = -1; s->st.ssl = NULL;
    SDL_strlcpy(s->host, hostbuf, sizeof(s->host));
    SDL_strlcpy(s->port, portbuf, sizeof(s->port));
    SDL_strlcpy(s->path, pathbuf, sizeof(s->path));
    if (headers_len > 0) {
      s->headers = (char *)SDL_malloc(headers_len + 1);
      if (s->headers) { memcpy(s->headers, headers, headers_len); s->headers[headers_len] = '\0'; }
    }
    s->lock = SDL_CreateMutex();
    SDL_SetAtomicInt(&s->state, MU_WS_CONNECTING);
    SDL_SetAtomicInt(&s->stop, 0);
    SDL_SetAtomicInt(&s->dropped, 0);
    s->th = SDL_CreateThread(worker, "mu_ws", s);
    if (!s->th) {
      SDL_free(s->headers); SDL_DestroyMutex(s->lock); s->used = 0;
      return MU_NET_ERR_CONN;
    }
    return ws_pack(i, gen);
  }
  return -3;
}

/** 0 connecting, 1 open, 2 closed, negative on failure. */
int mu_ws_state(int h) {
  MuWs *s = ws_of(h);
  if (!s) return -2;
  return SDL_GetAtomicInt(&s->state);
}

/** Queue a text message. It is sent by the worker, so this never blocks. */
int mu_ws_send(int h, const uint8_t *text, size_t len) {
  MuWs *s = ws_of(h);
  if (!s) return -2;
  if (SDL_GetAtomicInt(&s->state) < 0) return SDL_GetAtomicInt(&s->state);
  char *copy = (char *)SDL_malloc(len + 1);
  if (!copy) return -1;
  memcpy(copy, text, len); copy[len] = '\0';
  SDL_LockMutex(s->lock);
  queue_push(&s->out_head, &s->out_tail, copy, len);
  SDL_UnlockMutex(s->lock);
  return 0;
}

/** How many messages this socket has refused for exceeding MU_WS_MAX_MSG. The
 *  count is cumulative: a caller waiting on a reply that never arrives can see
 *  that it was dropped rather than sit on a silent stall. */
int mu_ws_dropped(int h) {
  MuWs *s = ws_of(h);
  if (!s) return -2;
  return SDL_GetAtomicInt(&s->dropped);
}

/** Byte length of the next queued message, or 0 if none is waiting. */
int mu_ws_pending(int h) {
  MuWs *s = ws_of(h);
  if (!s) return -2;
  SDL_LockMutex(s->lock);
  int n = s->in_head ? (int)s->in_head->len : 0;
  SDL_UnlockMutex(s->lock);
  return n;
}

/** Write the next message to `path` and drop it from the queue. Returns its
 *  byte length, or 0 if there was nothing waiting. Going through a file is the
 *  same trade as in http.c: these messages are hundreds of kilobytes. */
int mu_ws_take(int h, const uint8_t *path, size_t path_len) {
  MuWs *s = ws_of(h);
  if (!s) return -2;
  SDL_LockMutex(s->lock);
  MuMsg *m = queue_pop(&s->in_head, &s->in_tail);
  if (m) s->in_count--;
  SDL_UnlockMutex(s->lock);
  if (!m) return 0;

  char p[1024];
  size_t n = path_len < sizeof(p) - 1 ? path_len : sizeof(p) - 1;
  memcpy(p, path, n); p[n] = '\0';

  FILE *f = fopen(p, "wb");
  int written = 0;
  if (f) {
    written = fwrite(m->data, 1, m->len, f) == m->len ? (int)m->len : 0;
    fclose(f);
  }
  SDL_free(m->data); SDL_free(m);
  return written;
}

int mu_ws_close(int h) {
  MuWs *s = ws_of(h);
  if (!s) return -2;
  SDL_SetAtomicInt(&s->stop, 1);
  if (s->th) { SDL_WaitThread(s->th, NULL); s->th = NULL; }
  queue_clear(&s->in_head, &s->in_tail);
  queue_clear(&s->out_head, &s->out_tail);
  SDL_free(s->headers); s->headers = NULL;
  if (s->lock) { SDL_DestroyMutex(s->lock); s->lock = NULL; }
  s->used = 0;
  return 0;
}

int mu_ws_active(void) {
  int n = 0;
  for (int i = 0; i < MU_MAX_WS; i++) if (g_ws[i].used) n++;
  return n;
}
