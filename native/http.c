// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

#define _GNU_SOURCE
// A minimal asynchronous HTTP/1.1 client.
//
// Requests run on a worker thread and are polled from the event loop, so the
// UI never blocks on a socket. The response body is written to a file that the
// caller names: the FFI returns scalars only, and copying a 200 KB body back
// one byte at a time would cost 200,000 calls -- the script side reads the
// file instead.
//
// http:// and https:// are both served, through net.c. The plain case is a
// desktop app talking to a helper process on loopback; the secure case is a
// client reaching a service on the Internet, where the certificate is verified
// against the system trust store and there is no way to ask for less.

#include "net.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MU_MAX_HTTP 32

// Wakes the loop's sleep (wake.c), so a finished request is handled at once.
void mu_wake(void);

typedef struct {
  SDL_Thread *th;
  char  method[12];
  char  host[256];
  char  port[8];
  char  path[2048];
  char  out[1024];
  int   tls;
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
static int write_chunked(MuStream *st, FILE *f, char *carry, size_t carry_len) {
  char buf[8192];
  size_t have = carry_len;
  if (have > sizeof(buf)) return MU_NET_ERR_PROTO;
  memcpy(buf, carry, have);

  for (;;) {
    // Pull until a full chunk header (up to CRLF) is in the buffer.
    char *nl = NULL;
    while ((nl = (char *)memchr(buf, '\n', have)) == NULL) {
      if (have >= sizeof(buf)) return MU_NET_ERR_PROTO;
      int n = mu_stream_recv(st, buf + have, sizeof(buf) - have);
      if (n <= 0) return MU_NET_ERR_RECV;
      have += (size_t)n;
    }
    size_t hdr = (size_t)(nl - buf) + 1;
    long chunk = strtol(buf, NULL, 16);
    if (chunk < 0) return MU_NET_ERR_PROTO;
    memmove(buf, buf + hdr, have - hdr);
    have -= hdr;
    if (chunk == 0) return 0;

    size_t need = (size_t)chunk + 2;         // chunk data plus its trailing CRLF
    while (need > 0) {
      if (have == 0) {
        int n = mu_stream_recv(st, buf, sizeof(buf));
        if (n <= 0) return MU_NET_ERR_RECV;
        have = (size_t)n;
      }
      size_t take = have < need ? have : need;
      size_t payload = take;
      if (need <= 2) payload = 0;            // inside the trailing CRLF
      else if (need - take < 2) payload = need - 2;
      if (payload > 0 && fwrite(buf, 1, payload, f) != payload) return MU_NET_ERR_FILE;
      memmove(buf, buf + take, have - take);
      have -= take;
      need -= take;
    }
  }
}

static int worker_run(MuHttp *r) {
  MuStream st;
  int rc = mu_stream_connect(&st, r->host, r->port, r->tls);
  if (rc != 0) { SDL_SetAtomicInt(&r->status, rc); return 0; }

  // Request head. Connection: close keeps the state machine to one response per
  // socket, which is what makes the body framing below tractable.
  char head[8192];
  int hn = snprintf(head, sizeof(head),
                    "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n"
                    "Accept: */*\r\nContent-Length: %zu\r\n%s\r\n",
                    r->method, r->path, r->host, r->body_len,
                    r->headers ? r->headers : "");
  if (hn <= 0 || (size_t)hn >= sizeof(head) || !mu_stream_send(&st, head, (size_t)hn)) {
    mu_stream_close(&st);
    SDL_SetAtomicInt(&r->status, MU_NET_ERR_SEND);
    return 0;
  }
  if (r->body_len > 0 && !mu_stream_send(&st, r->body, r->body_len)) {
    mu_stream_close(&st);
    SDL_SetAtomicInt(&r->status, MU_NET_ERR_SEND);
    return 0;
  }

  // Response head: read until the blank line that ends it.
  char buf[16384];
  size_t have = 0;
  char *sep = NULL;
  while ((sep = (char *)memmem(buf, have, "\r\n\r\n", 4)) == NULL) {
    if (have >= sizeof(buf)) { mu_stream_close(&st); SDL_SetAtomicInt(&r->status, MU_NET_ERR_PROTO); return 0; }
    int n = mu_stream_recv(&st, buf + have, sizeof(buf) - have);
    if (n <= 0) { mu_stream_close(&st); SDL_SetAtomicInt(&r->status, MU_NET_ERR_RECV); return 0; }
    have += (size_t)n;
  }
  size_t head_len = (size_t)(sep - buf) + 4;

  int status = 0;
  if (sscanf(buf, "HTTP/1.%*d %d", &status) != 1 || status <= 0) {
    mu_stream_close(&st);
    SDL_SetAtomicInt(&r->status, MU_NET_ERR_PROTO);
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
  if (!f) { mu_stream_close(&st); SDL_SetAtomicInt(&r->status, MU_NET_ERR_FILE); return 0; }

  rc = 0;
  char *rest = buf + head_len;
  size_t rest_len = have - head_len;

  if (chunked) {
    rc = write_chunked(&st, f, rest, rest_len);
  } else {
    if (rest_len > 0 && fwrite(rest, 1, rest_len, f) != rest_len) rc = MU_NET_ERR_FILE;
    size_t written = rest_len;
    while (rc == 0 && (content_len < 0 || written < (size_t)content_len)) {
      int n = mu_stream_recv(&st, buf, sizeof(buf));
      if (n <= 0) break;                     // close-delimited body, or done
      if (fwrite(buf, 1, (size_t)n, f) != (size_t)n) { rc = MU_NET_ERR_FILE; break; }
      written += (size_t)n;
    }
  }
  fclose(f);
  mu_stream_close(&st);
  SDL_SetAtomicInt(&r->status, rc != 0 ? rc : status);
  return 0;
}

// Every way out of a request sets its status, and then the loop is woken to
// deliver it; nothing polls for it.
static int worker(void *data) {
  int rc = worker_run((MuHttp *)data);
  mu_wake();
  return rc;
}

/** Start a request. Returns a handle, or a negative error if it could not even
 *  be started. `headers` is a raw block, each line CRLF-terminated. */
int mu_http_begin(const uint8_t *method, size_t method_len,
                  const uint8_t *url, size_t url_len,
                  const uint8_t *headers, size_t headers_len,
                  const uint8_t *body, size_t body_len,
                  const uint8_t *out_path, size_t out_len) {
  char u[2048];
  if (url_len >= sizeof(u)) return MU_NET_ERR_URL;
  memcpy(u, url, url_len); u[url_len] = '\0';

  char hostbuf[256], portbuf[8], pathbuf[2048];
  int tls = 0;
  int rc = mu_url_parse(u, "http", "https", hostbuf, sizeof(hostbuf),
                        portbuf, sizeof(portbuf), pathbuf, sizeof(pathbuf), &tls);
  if (rc != 0) return rc;

  for (int i = 0; i < MU_MAX_HTTP; i++) {
    MuHttp *r = &g_http[i];
    if (r->used) continue;
    memset(r, 0, sizeof(*r));
    r->used = 1;
    r->gen = (g_http[i].gen + 1) & 0x7ffff;
    r->tls = tls;

    size_t ml = method_len < sizeof(r->method) - 1 ? method_len : sizeof(r->method) - 1;
    memcpy(r->method, method, ml); r->method[ml] = '\0';
    SDL_strlcpy(r->host, hostbuf, sizeof(r->host));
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
    SDL_SetAtomicInt(&r->status, 0);

    r->th = SDL_CreateThread(worker, "mu_http", r);
    if (!r->th) {
      SDL_free(r->headers); SDL_free(r->body);
      r->used = 0;
      return MU_NET_ERR_CONN;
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
