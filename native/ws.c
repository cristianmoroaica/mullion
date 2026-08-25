#define _GNU_SOURCE
// A WebSocket client (RFC 6455), sized for talking to a helper process on
// loopback.
//
// The shape mirrors native/http.c and for the same reasons: a worker thread
// owns the socket so the UI never blocks on it, and received messages are
// handed to the script side through a file rather than through the FFI, because
// scalar-only returns would otherwise mean one call per byte. Messages here run
// to hundreds of kilobytes.
//
// Plain ws:// only. wss:// is refused rather than silently downgraded.
//
// Deliberate omission: the server's Sec-WebSocket-Accept is not verified. That
// check exists to prove the peer understood the handshake rather than to
// provide security, and verifying it would mean carrying a SHA-1 implementation
// for one comparison against a loopback process we just spoke HTTP to. The
// upgrade is still required to be a 101.

#include <SDL3/SDL.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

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
  MU_WS_CLOSED     = 2,
  MU_WS_ERR_DNS    = -10,
  MU_WS_ERR_CONN   = -11,
  MU_WS_ERR_SEND   = -12,
  MU_WS_ERR_RECV   = -13,
  MU_WS_ERR_PROTO  = -14,
  MU_WS_ERR_URL    = -16,
  MU_WS_ERR_TLS    = -17
};

typedef struct MuMsg {
  struct MuMsg *next;
  size_t len;
  char *data;
} MuMsg;

typedef struct {
  SDL_Thread *th;
  char host[256], port[8], path[1024];
  char *headers;

  int fd;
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

static int send_all(int fd, const char *p, size_t n) {
  size_t sent = 0;
  while (sent < n) {
    ssize_t k = send(fd, p + sent, n - sent, MSG_NOSIGNAL);
    if (k <= 0) return 0;
    sent += (size_t)k;
  }
  return 1;
}

/** Write one frame. Client frames must be masked -- a server will close the
 *  connection over an unmasked one, which is a confusing way to learn this. */
static int send_frame(int fd, int opcode, const char *payload, size_t len) {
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
  if (!send_all(fd, (const char *)head, h)) return 0;

  if (len == 0) return 1;
  char buf[4096];
  size_t off = 0;
  while (off < len) {
    size_t take = len - off < sizeof(buf) ? len - off : sizeof(buf);
    for (size_t i = 0; i < take; i++)
      buf[i] = (char)((unsigned char)payload[off + i] ^ mask[(off + i) & 3]);
    if (!send_all(fd, buf, take)) return 0;
    off += take;
  }
  return 1;
}

static int recv_exact(int fd, char *buf, size_t n) {
  size_t got = 0;
  while (got < n) {
    ssize_t k = recv(fd, buf + got, n - got, 0);
    if (k <= 0) return 0;
    got += (size_t)k;
  }
  return 1;
}

// ------------------------------------------------------------------ worker

static int flush_outgoing(MuWs *s) {
  for (;;) {
    SDL_LockMutex(s->lock);
    MuMsg *m = queue_pop(&s->out_head, &s->out_tail);
    SDL_UnlockMutex(s->lock);
    if (!m) return 1;
    int ok = send_frame(s->fd, 0x1, m->data, m->len);   // text
    SDL_free(m->data); SDL_free(m);
    if (!ok) return 0;
  }
}

static int worker(void *data) {
  MuWs *s = (MuWs *)data;

  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(s->host, s->port, &hints, &res) != 0 || !res) {
    SDL_SetAtomicInt(&s->state, MU_WS_ERR_DNS); return 0;
  }
  int fd = -1;
  for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
    fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
    if (fd < 0) continue;
    if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
    close(fd); fd = -1;
  }
  freeaddrinfo(res);
  if (fd < 0) { SDL_SetAtomicInt(&s->state, MU_WS_ERR_CONN); return 0; }
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
  s->fd = fd;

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
  if (hn <= 0 || (size_t)hn >= sizeof(head) || !send_all(fd, head, (size_t)hn)) {
    close(fd); SDL_SetAtomicInt(&s->state, MU_WS_ERR_SEND); return 0;
  }

  // Read the handshake response. Anything already buffered past the blank line
  // is the first frame and must not be dropped.
  char buf[16384];
  size_t have = 0;
  char *sep = NULL;
  while ((sep = (char *)memmem(buf, have, "\r\n\r\n", 4)) == NULL) {
    if (have >= sizeof(buf)) { close(fd); SDL_SetAtomicInt(&s->state, MU_WS_ERR_PROTO); return 0; }
    ssize_t k = recv(fd, buf + have, sizeof(buf) - have, 0);
    if (k <= 0) { close(fd); SDL_SetAtomicInt(&s->state, MU_WS_ERR_RECV); return 0; }
    have += (size_t)k;
  }
  int status = 0;
  if (sscanf(buf, "HTTP/1.%*d %d", &status) != 1 || status != 101) {
    close(fd); SDL_SetAtomicInt(&s->state, MU_WS_ERR_PROTO); return 0;
  }
  size_t head_len = (size_t)(sep - buf) + 4;
  size_t carry = have - head_len;
  memmove(buf, buf + head_len, carry);

  SDL_SetAtomicInt(&s->state, MU_WS_OPEN);

  // Frame loop. The socket gets a short timeout so outgoing messages queued by
  // the UI thread go out promptly even while nothing is arriving.
  struct timeval tv; tv.tv_sec = 0; tv.tv_usec = 50000;
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

  char *msg = NULL;                 // accumulates across continuation frames
  size_t msg_len = 0;
  size_t msg_cap = 0;
  const size_t max_msg = ws_max_msg();
  int skipping = 0;                 // draining the tail of an oversized message
  int msg_op = 0;

  while (!SDL_GetAtomicInt(&s->stop)) {
    if (!flush_outgoing(s)) break;

    unsigned char h2[2];
    if (carry >= 2) { memcpy(h2, buf, 2); memmove(buf, buf + 2, carry - 2); carry -= 2; }
    else {
      ssize_t k = recv(fd, (char *)h2, 2, MSG_WAITALL);
      if (k == 0) break;
      if (k < 0) continue;                     // timeout: loop to flush and re-check stop
      if (k != 2) break;
    }
    int fin = (h2[0] & 0x80) != 0;
    int opcode = h2[0] & 0x0f;
    int masked = (h2[1] & 0x80) != 0;
    size_t len = h2[1] & 0x7f;

    if (len == 126) {
      unsigned char e[2];
      if (!recv_exact(fd, (char *)e, 2)) break;
      len = ((size_t)e[0] << 8) | e[1];
    } else if (len == 127) {
      unsigned char e[8];
      if (!recv_exact(fd, (char *)e, 8)) break;
      len = 0;
      for (int i = 0; i < 8; i++) len = (len << 8) | e[i];
    }
    unsigned char mask[4];
    if (masked && !recv_exact(fd, (char *)mask, 4)) break;

    if (len > max_msg || msg_len + len > max_msg) {
      // Drain and discard: the frames are already on the wire, and leaving them
      // there would desynchronise every message that follows.
      char sink[16384];
      size_t left = len;
      int ok = 1;
      while (left > 0 && ok) {
        size_t want = left < sizeof(sink) ? left : sizeof(sink);
        ok = recv_exact(fd, sink, want);
        left -= want;
      }
      SDL_free(msg); msg = NULL; msg_len = 0; msg_cap = 0;
      SDL_SetAtomicInt(&s->dropped, SDL_GetAtomicInt(&s->dropped) + 1);
      if (!ok) break;
      if (!fin) skipping = 1;
      continue;
    }
    if (skipping) {
      // A continuation of a message we already gave up on.
      char sink[16384];
      size_t left = len;
      int ok = 1;
      while (left > 0 && ok) {
        size_t want = left < sizeof(sink) ? left : sizeof(sink);
        ok = recv_exact(fd, sink, want);
        left -= want;
      }
      if (!ok) break;
      if (fin) skipping = 0;
      continue;
    }

    char *payload = NULL;
    if (len > 0) {
      payload = (char *)SDL_malloc(len);
      if (!payload) break;
      if (!recv_exact(fd, payload, len)) { SDL_free(payload); break; }
      if (masked)
        for (size_t i = 0; i < len; i++)
          payload[i] = (char)((unsigned char)payload[i] ^ mask[i & 3]);
    }

    if (opcode == 0x9) {                        // ping -> pong with the same body
      send_frame(fd, 0xa, payload ? payload : "", len);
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
      } else {
        SDL_free(msg);
      }
      msg = NULL; msg_len = 0; msg_cap = 0;
    }
  }

  SDL_free(msg);
  send_frame(fd, 0x8, "", 0);
  close(fd);
  s->fd = -1;
  int st = SDL_GetAtomicInt(&s->state);
  if (st >= 0) SDL_SetAtomicInt(&s->state, MU_WS_CLOSED);
  return 0;
}

// -------------------------------------------------------------------- API

/** Open a connection. `headers` is a raw block, each line CRLF-terminated. */
int mu_ws_open(const uint8_t *url, size_t url_len,
               const uint8_t *headers, size_t headers_len) {
  char u[2048];
  if (url_len >= sizeof(u)) return MU_WS_ERR_URL;
  memcpy(u, url, url_len); u[url_len] = '\0';

  if (SDL_strncasecmp(u, "wss://", 6) == 0) return MU_WS_ERR_TLS;
  if (SDL_strncasecmp(u, "ws://", 5) != 0) return MU_WS_ERR_URL;

  char *hostport = u + 5;
  char pathbuf[1024];
  char *slash = strchr(hostport, '/');
  if (slash) { SDL_strlcpy(pathbuf, slash, sizeof(pathbuf)); *slash = '\0'; }
  else SDL_strlcpy(pathbuf, "/", sizeof(pathbuf));
  char portbuf[8] = "80";
  char *colon = strrchr(hostport, ':');
  if (colon) { SDL_strlcpy(portbuf, colon + 1, sizeof(portbuf)); *colon = '\0'; }

  for (int i = 0; i < MU_MAX_WS; i++) {
    MuWs *s = &g_ws[i];
    if (s->used) continue;
    int gen = (s->gen + 1) & 0x7ffff;
    memset(s, 0, sizeof(*s));
    s->used = 1; s->gen = gen; s->fd = -1;
    SDL_strlcpy(s->host, hostport, sizeof(s->host));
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
      return MU_WS_ERR_CONN;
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
