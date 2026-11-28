// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The transport under http.c and ws.c: a connected stream that is either a
// plain TCP socket or a TLS session over one, behind the same four calls.
//
// TLS is OpenSSL, linked from the system like SDL. Verification is never
// optional: the peer's certificate chain is checked against the system trust
// store and its name against the host in the URL, and there is no switch to
// turn either off. A test that needs its own CA points SSL_CERT_FILE at it,
// which is OpenSSL's own environment variable and replaces the store rather
// than disabling the check.
#ifndef MU_NET_H
#define MU_NET_H

#include <stddef.h>
#include <openssl/ssl.h>

// Failure codes shared by both clients. They are distinct so a caller can tell
// a certificate it should not trust from a host that does not exist.
enum {
  MU_NET_ERR_DNS   = -10,   // name did not resolve
  MU_NET_ERR_CONN  = -11,   // no address accepted the connection
  MU_NET_ERR_SEND  = -12,
  MU_NET_ERR_RECV  = -13,
  MU_NET_ERR_PROTO = -14,   // the peer's reply was not what the protocol allows
  MU_NET_ERR_FILE  = -15,
  MU_NET_ERR_URL   = -16,
  MU_NET_ERR_TLS   = -17,   // handshake failed for a reason other than trust
  MU_NET_ERR_CERT  = -18    // chain not trusted, or the name does not match
};

typedef struct {
  int fd;
  SSL *ssl;                 // NULL for a plain socket
} MuStream;

/** Split scheme://host[:port]/path. `plain` and `secure` are the two scheme
 *  names ("http"/"https", "ws"/"wss"); the secure one sets *tls. Ports default
 *  to 80 and 443. Returns 0 or MU_NET_ERR_URL. */
int mu_url_parse(const char *url, const char *plain, const char *secure,
                 char *host, size_t host_cap, char *port, size_t port_cap,
                 char *path, size_t path_cap, int *tls);

/** Resolve, connect, and if `tls` is set, complete a verified handshake.
 *  Returns 0 or one of the codes above; on failure nothing is left open. */
int mu_stream_connect(MuStream *st, const char *host, const char *port, int tls);

/** Send all of `n` bytes. Returns 1, or 0 once the stream is unusable. */
int mu_stream_send(MuStream *st, const void *buf, size_t n);

/** Receive up to `n` bytes. Returns the count, 0 when the peer has finished,
 *  -1 on failure, and -2 when the receive timeout passed with nothing arriving
 *  -- which is only possible after mu_stream_set_timeout, and means "try
 *  again", not "give up". */
int mu_stream_recv(MuStream *st, void *buf, size_t n);

/** Bound how long a receive waits, so a worker can come back to check for
 *  work of its own. */
void mu_stream_set_timeout(MuStream *st, int ms);

void mu_stream_close(MuStream *st);

#endif
