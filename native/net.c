// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

#define _GNU_SOURCE
// See net.h. One TLS context serves every connection: it holds the trust store,
// which is loaded once, and nothing per-connection lives in it.

#include "net.h"

#include <SDL3/SDL.h>
#include <arpa/inet.h>
#include <errno.h>
#include <limits.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <openssl/err.h>
#include <openssl/x509v3.h>
#include <signal.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static SSL_CTX *g_ctx;
static int g_ctx_tried;
static SDL_SpinLock g_ctx_lock;

/** The shared context, built on first use. Workers run on their own threads,
 *  so the first two connections can race here; the spinlock makes one of them
 *  wait the few milliseconds the trust store takes to load. */
static SSL_CTX *shared_ctx(void) {
  SDL_LockSpinlock(&g_ctx_lock);
  if (!g_ctx_tried) {
    g_ctx_tried = 1;
    SSL_CTX *c = SSL_CTX_new(TLS_client_method());
    if (c) {
      SSL_CTX_set_min_proto_version(c, TLS1_2_VERSION);
      // SSL_VERIFY_PEER with no callback: a chain that does not verify fails the
      // handshake outright. There is deliberately no path that relaxes this.
      SSL_CTX_set_verify(c, SSL_VERIFY_PEER, NULL);
      // The system store, or SSL_CERT_FILE / SSL_CERT_DIR when those are set --
      // OpenSSL's own convention, honoured here so a test can bring its own CA.
      if (!SSL_CTX_set_default_verify_paths(c)) { SSL_CTX_free(c); c = NULL; }
    }
    // OpenSSL writes through write(2), not send(2) with MSG_NOSIGNAL, so a peer
    // that has gone away would raise SIGPIPE and kill the process. The plain
    // path never needed this; the TLS path does, and a UI process has no other
    // use for the signal.
    signal(SIGPIPE, SIG_IGN);
    g_ctx = c;
  }
  SDL_UnlockSpinlock(&g_ctx_lock);
  return g_ctx;
}

int mu_url_parse(const char *url, const char *plain, const char *secure,
                 char *host, size_t host_cap, char *port, size_t port_cap,
                 char *path, size_t path_cap, int *tls) {
  size_t pl = strlen(plain), sl = strlen(secure);
  const char *rest;
  if (SDL_strncasecmp(url, secure, sl) == 0 && strncmp(url + sl, "://", 3) == 0) {
    *tls = 1; rest = url + sl + 3;
  } else if (SDL_strncasecmp(url, plain, pl) == 0 && strncmp(url + pl, "://", 3) == 0) {
    *tls = 0; rest = url + pl + 3;
  } else {
    return MU_NET_ERR_URL;
  }

  char hostport[300];
  const char *slash = strchr(rest, '/');
  size_t hl = slash ? (size_t)(slash - rest) : strlen(rest);
  if (hl == 0 || hl >= sizeof(hostport)) return MU_NET_ERR_URL;
  memcpy(hostport, rest, hl); hostport[hl] = '\0';
  SDL_strlcpy(path, slash ? slash : "/", path_cap);

  char *colon = strrchr(hostport, ':');
  if (colon) { SDL_strlcpy(port, colon + 1, port_cap); *colon = '\0'; }
  else SDL_strlcpy(port, *tls ? "443" : "80", port_cap);
  if (hostport[0] == '\0' || port[0] == '\0') return MU_NET_ERR_URL;
  SDL_strlcpy(host, hostport, host_cap);
  return 0;
}

int mu_stream_connect(MuStream *st, const char *host, const char *port, int tls) {
  st->fd = -1;
  st->ssl = NULL;

  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(host, port, &hints, &res) != 0 || !res) return MU_NET_ERR_DNS;

  int fd = -1;
  for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
    fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
    if (fd < 0) continue;
    if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
    close(fd);
    fd = -1;
  }
  freeaddrinfo(res);
  if (fd < 0) return MU_NET_ERR_CONN;
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
  st->fd = fd;
  if (!tls) return 0;

  SSL_CTX *ctx = shared_ctx();
  SSL *ssl = ctx ? SSL_new(ctx) : NULL;
  if (!ssl) { close(fd); st->fd = -1; return MU_NET_ERR_TLS; }

  // The name the certificate has to answer for. A literal address is matched
  // against IP subjectAltNames and gets no SNI, since SNI carries host names
  // only; anything else is matched as a DNS name and sent as SNI so a server
  // holding several certificates can pick the right one.
  unsigned char ip[16];
  int literal = inet_pton(AF_INET, host, ip) == 1 || inet_pton(AF_INET6, host, ip) == 1;
  int named = literal
    ? X509_VERIFY_PARAM_set1_ip_asc(SSL_get0_param(ssl), host)
    : (SSL_set1_host(ssl, host) && SSL_set_tlsext_host_name(ssl, host));
  if (!named || !SSL_set_fd(ssl, fd)) {
    SSL_free(ssl); close(fd); st->fd = -1;
    return MU_NET_ERR_TLS;
  }

  ERR_clear_error();
  if (SSL_connect(ssl) != 1) {
    // A chain or name that did not verify is reported as such; everything
    // else -- a peer that is not speaking TLS, no protocol in common -- is a
    // handshake failure.
    int rc = SSL_get_verify_result(ssl) != X509_V_OK ? MU_NET_ERR_CERT : MU_NET_ERR_TLS;
    SSL_free(ssl); close(fd); st->fd = -1;
    return rc;
  }
  st->ssl = ssl;
  return 0;
}

int mu_stream_send(MuStream *st, const void *buf, size_t n) {
  const char *p = (const char *)buf;
  size_t sent = 0;
  while (sent < n) {
    size_t want = n - sent;
    if (want > INT_MAX) want = INT_MAX;
    ssize_t k;
    if (st->ssl) {
      ERR_clear_error();
      int w = SSL_write(st->ssl, p + sent, (int)want);
      k = w > 0 ? w : -1;
    } else {
      k = send(st->fd, p + sent, want, MSG_NOSIGNAL);
    }
    if (k <= 0) return 0;
    sent += (size_t)k;
  }
  return 1;
}

int mu_stream_recv(MuStream *st, void *buf, size_t n) {
  if (n > INT_MAX) n = INT_MAX;
  if (!st->ssl) {
    ssize_t k = recv(st->fd, buf, n, 0);
    if (k > 0) return (int)k;
    if (k == 0) return 0;
    return (errno == EAGAIN || errno == EWOULDBLOCK) ? -2 : -1;
  }
  ERR_clear_error();
  int k = SSL_read(st->ssl, buf, (int)n);
  if (k > 0) return k;
  int e = SSL_get_error(st->ssl, k);
  if (e == SSL_ERROR_ZERO_RETURN) return 0;                  // close_notify
  // The socket timeout fired under a blocking read. OpenSSL keeps whatever
  // partial record it has and the next SSL_read carries on from there.
  if (e == SSL_ERROR_WANT_READ || e == SSL_ERROR_WANT_WRITE) return -2;
  // EOF with no close_notify: servers do this routinely, and for a response
  // whose length we already know it is indistinguishable from a clean end.
  if (e == SSL_ERROR_SYSCALL && errno == 0) return 0;
  return -1;
}

void mu_stream_set_timeout(MuStream *st, int ms) {
  struct timeval tv;
  tv.tv_sec = ms / 1000;
  tv.tv_usec = (ms % 1000) * 1000;
  setsockopt(st->fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
}

void mu_stream_close(MuStream *st) {
  if (st->ssl) {
    // One-way close_notify; waiting for the peer's would block for no benefit.
    SSL_shutdown(st->ssl);
    SSL_free(st->ssl);
    st->ssl = NULL;
  }
  if (st->fd >= 0) { close(st->fd); st->fd = -1; }
}
