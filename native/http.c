#define _GNU_SOURCE
// A minimal asynchronous HTTP/1.1 client.
//
// Plain HTTP only, no TLS. That is a deliberate boundary rather than an
// oversight: the case this exists for is a desktop app talking to a helper
// process on loopback, where a TLS stack would add a dependency and a
// certificate story for no security benefit. A request to an https:// URL is
// rejected loudly instead of being silently downgraded.
//
// Requests run on a worker thread and are polled from the event loop, so the
// UI never blocks on a socket. The response body is written to a file that the
// caller names: the FFI returns scalars only, and copying a 200 KB body back
// one byte at a time would cost 200,000 calls -- the script side reads the
// file instead.

#include <SDL3/SDL.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#define MU_MAX_HTTP 32

enum {
  MU_HTTP_PENDING   =  0,
  MU_HTTP_ERR_DNS   = -10,
  MU_HTTP_ERR_CONN  = -11,
  MU_HTTP_ERR_SEND  = -12,
  MU_HTTP_ERR_RECV  = -13,
  MU_HTTP_ERR_PARSE = -14,
  MU_HTTP_ERR_FILE  = -15,
  MU_HTTP_ERR_URL   = -16,
  MU_HTTP_ERR_TLS   = -17
};

typedef struct {
  SDL_Thread *th;
  char  method[12];
  char  host[256];
  char  port[8];
  char  path[2048];
  char  out[1024];
  char *headers;
  char *body;
  size_t body_len;
  SDL_AtomicInt status;      // 0 pending, >0 HTTP status, <0 one of the errors
  int   used;
  int   gen;
} MuHttp;

static MuHttp g_http[MU_MAX_HTTP];

static int http_pack(int idx, int gen) { return ((gen & 0x7ffff) << 12) | ((idx + 1) & 0xfff); }

static MuHttp *http_of(int h) {
  int i = (h & 0xfff) - 1;
  if (i < 0 || i >= MU_MAX_HTTP) return NULL;
  MuHttp *s = &g_http[i];
  if (!s->used || s->gen != ((h >> 12) & 0x7ffff)) return NULL;
  return s;
}

// Chunked bodies arrive as a sequence of hex-length-prefixed chunks. The server
// this was written against uses them for every response, so this is the common
// path, not a fallback.
static int write_chunked(int fd, FILE *f, char *carry, size_t carry_len) {
  char buf[8192];
  size_t have = carry_len;
  if (have > sizeof(buf)) return MU_HTTP_ERR_PARSE;
  memcpy(buf, carry, have);

  for (;;) {
    // Pull until a full chunk header (up to CRLF) is in the buffer.
    char *nl = NULL;
    while ((nl = (char *)memchr(buf, '\n', have)) == NULL) {
      if (have >= sizeof(buf)) return MU_HTTP_ERR_PARSE;
      ssize_t n = recv(fd, buf + have, sizeof(buf) - have, 0);
      if (n <= 0) return MU_HTTP_ERR_RECV;
      have += (size_t)n;
    }
    size_t hdr = (size_t)(nl - buf) + 1;
    long chunk = strtol(buf, NULL, 16);
    if (chunk < 0) return MU_HTTP_ERR_PARSE;
    memmove(buf, buf + hdr, have - hdr);
    have -= hdr;
    if (chunk == 0) return 0;

    size_t need = (size_t)chunk + 2;         // chunk data plus its trailing CRLF
    while (need > 0) {
      if (have == 0) {
        ssize_t n = recv(fd, buf, sizeof(buf), 0);
        if (n <= 0) return MU_HTTP_ERR_RECV;
        have = (size_t)n;
      }
      size_t take = have < need ? have : need;
      size_t payload = take;
      if (need <= 2) payload = 0;            // inside the trailing CRLF
      else if (need - take < 2) payload = need - 2;
      if (payload > 0 && fwrite(buf, 1, payload, f) != payload) return MU_HTTP_ERR_FILE;
      memmove(buf, buf + take, have - take);
      have -= take;
      need -= take;
    }
  }
}

static int worker(void *data) {
  MuHttp *r = (MuHttp *)data;

  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(r->host, r->port, &hints, &res) != 0 || !res) {
    SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_DNS);
    return 0;
  }

  int fd = -1;
  for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
    fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
    if (fd < 0) continue;
    if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
    close(fd);
    fd = -1;
  }
  freeaddrinfo(res);
  if (fd < 0) { SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_CONN); return 0; }

  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));

  // Request head. Connection: close keeps the state machine to one response per
  // socket, which is what makes the body framing below tractable.
  char head[8192];
  int hn = snprintf(head, sizeof(head),
                    "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n"
                    "Accept: */*\r\nContent-Length: %zu\r\n%s\r\n",
                    r->method, r->path, r->host, r->body_len,
                    r->headers ? r->headers : "");
  if (hn <= 0 || (size_t)hn >= sizeof(head)) {
    close(fd);
    SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_SEND);
    return 0;
  }
  if (send(fd, head, (size_t)hn, MSG_NOSIGNAL) != hn) {
    close(fd);
    SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_SEND);
    return 0;
  }
  if (r->body_len > 0 &&
      send(fd, r->body, r->body_len, MSG_NOSIGNAL) != (ssize_t)r->body_len) {
    close(fd);
    SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_SEND);
    return 0;
  }

  // Response head: read until the blank line that ends it.
  char buf[16384];
  size_t have = 0;
  char *sep = NULL;
  while ((sep = (char *)memmem(buf, have, "\r\n\r\n", 4)) == NULL) {
    if (have >= sizeof(buf)) { close(fd); SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_PARSE); return 0; }
    ssize_t n = recv(fd, buf + have, sizeof(buf) - have, 0);
    if (n <= 0) { close(fd); SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_RECV); return 0; }
    have += (size_t)n;
  }
  size_t head_len = (size_t)(sep - buf) + 4;

  int status = 0;
  if (sscanf(buf, "HTTP/1.%*d %d", &status) != 1 || status <= 0) {
    close(fd);
    SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_PARSE);
    return 0;
  }

  // Header scan is case-insensitive: HTTP header names are, and a server that
  // sends "content-length" would otherwise be read as having no body at all.
  char headers[16384];
  size_t hl = head_len < sizeof(headers) - 1 ? head_len : sizeof(headers) - 1;
  memcpy(headers, buf, hl);
  headers[hl] = '\0';
  for (size_t i = 0; i < hl; i++) headers[i] = (char)SDL_tolower((unsigned char)headers[i]);
  int chunked = strstr(headers, "transfer-encoding: chunked") != NULL;
  long content_len = -1;
  const char *cl = strstr(headers, "content-length:");
  if (cl) content_len = strtol(cl + 15, NULL, 10);

  FILE *f = fopen(r->out, "wb");
  if (!f) { close(fd); SDL_SetAtomicInt(&r->status, MU_HTTP_ERR_FILE); return 0; }

  int rc = 0;
  char *rest = buf + head_len;
  size_t rest_len = have - head_len;

  if (chunked) {
    rc = write_chunked(fd, f, rest, rest_len);
  } else {
    if (rest_len > 0 && fwrite(rest, 1, rest_len, f) != rest_len) rc = MU_HTTP_ERR_FILE;
    size_t written = rest_len;
    while (rc == 0 && (content_len < 0 || written < (size_t)content_len)) {
      ssize_t n = recv(fd, buf, sizeof(buf), 0);
      if (n <= 0) break;                     // close-delimited body, or done
      if (fwrite(buf, 1, (size_t)n, f) != (size_t)n) { rc = MU_HTTP_ERR_FILE; break; }
      written += (size_t)n;
    }
  }
  fclose(f);
  close(fd);
  SDL_SetAtomicInt(&r->status, rc != 0 ? rc : status);
  return 0;
}

/** Start a request. Returns a handle, or a negative error if it could not even
 *  be started. `headers` is a raw block, each line CRLF-terminated. */
int mu_http_begin(const uint8_t *method, size_t method_len,
                  const uint8_t *url, size_t url_len,
                  const uint8_t *headers, size_t headers_len,
                  const uint8_t *body, size_t body_len,
                  const uint8_t *out_path, size_t out_len) {
  char u[2048];
  if (url_len >= sizeof(u)) return MU_HTTP_ERR_URL;
  memcpy(u, url, url_len); u[url_len] = '\0';

  if (SDL_strncasecmp(u, "https://", 8) == 0) return MU_HTTP_ERR_TLS;
  if (SDL_strncasecmp(u, "http://", 7) != 0) return MU_HTTP_ERR_URL;

  char *hostport = u + 7;
  char *slash = strchr(hostport, '/');
  char pathbuf[2048];
  if (slash) {
    SDL_strlcpy(pathbuf, slash, sizeof(pathbuf));
    *slash = '\0';
  } else {
    SDL_strlcpy(pathbuf, "/", sizeof(pathbuf));
  }
  char portbuf[8] = "80";
  char *colon = strrchr(hostport, ':');
  if (colon) { SDL_strlcpy(portbuf, colon + 1, sizeof(portbuf)); *colon = '\0'; }

  for (int i = 0; i < MU_MAX_HTTP; i++) {
    MuHttp *r = &g_http[i];
    if (r->used) continue;
    memset(r, 0, sizeof(*r));
    r->used = 1;
    r->gen = (g_http[i].gen + 1) & 0x7ffff;

    size_t ml = method_len < sizeof(r->method) - 1 ? method_len : sizeof(r->method) - 1;
    memcpy(r->method, method, ml); r->method[ml] = '\0';
    SDL_strlcpy(r->host, hostport, sizeof(r->host));
    SDL_strlcpy(r->port, portbuf, sizeof(r->port));
    SDL_strlcpy(r->path, pathbuf, sizeof(r->path));
    size_t ol = out_len < sizeof(r->out) - 1 ? out_len : sizeof(r->out) - 1;
    memcpy(r->out, out_path, ol); r->out[ol] = '\0';

    if (headers_len > 0) {
      r->headers = (char *)SDL_malloc(headers_len + 1);
      if (r->headers) { memcpy(r->headers, headers, headers_len); r->headers[headers_len] = '\0'; }
    }
    if (body_len > 0) {
      r->body = (char *)SDL_malloc(body_len);
      if (r->body) { memcpy(r->body, body, body_len); r->body_len = body_len; }
    }
    SDL_SetAtomicInt(&r->status, MU_HTTP_PENDING);

    r->th = SDL_CreateThread(worker, "mu_http", r);
    if (!r->th) {
      SDL_free(r->headers); SDL_free(r->body);
      r->used = 0;
      return MU_HTTP_ERR_CONN;
    }
    return http_pack(i, r->gen);
  }
  return -3;                                  // MU_ERR_FULL
}

/** 0 while in flight, the HTTP status once complete, negative on failure. */
int mu_http_poll(int h) {
  MuHttp *r = http_of(h);
  if (!r) return -2;                          // MU_ERR_HANDLE
  return SDL_GetAtomicInt(&r->status);
}

/** Release the slot. Joins the worker, so it is safe to call at any time. */
int mu_http_close(int h) {
  MuHttp *r = http_of(h);
  if (!r) return -2;
  if (r->th) { SDL_WaitThread(r->th, NULL); r->th = NULL; }
  SDL_free(r->headers); r->headers = NULL;
  SDL_free(r->body); r->body = NULL;
  r->used = 0;
  return 0;
}

int mu_http_active(void) {
  int n = 0;
  for (int i = 0; i < MU_MAX_HTTP; i++) if (g_http[i].used) n++;
  return n;
}
