#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Fixture server for the HTTP capability test.

Serves the cases the client has to get right: a plain body, a 404, an echoed
POST, a deliberately chunked response, and a body large enough that reading it
byte-at-a-time would never have been viable.

    server.py PORT [CERT KEY]

With a certificate it serves the same routes over TLS. A client that rejects
the certificate simply fails its handshake; the server logs nothing and goes on
to the next connection, so one refused peer cannot wedge the fixture.
"""
import json, ssl, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer

BIG = ("0123456789abcdef" * 64 + "\n") * 300          # ~308 KB

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a): pass

    def _send(self, code, body, chunked=False, ctype="text/plain"):
        raw = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        if chunked:
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for i in range(0, len(raw), 7):          # tiny chunks on purpose
                part = raw[i:i + 7]
                self.wfile.write(b"%x\r\n" % len(part) + part + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")
        else:
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/hello":       self._send(200, "hello mullion")
        elif self.path == "/chunked":   self._send(200, "chunk one chunk two chunk three", chunked=True)
        elif self.path == "/big":       self._send(200, BIG, chunked=True)
        elif self.path == "/utf8":      self._send(200, "héllo — ünïcode ✓")
        elif self.path == "/header":
            self._send(200, self.headers.get("X-Probe", "<none>"))
        elif self.path == "/slow":
            time.sleep(1.5)                      # longer than the client's deadline
            self._send(200, "late")
        else:                           self._send(404, "nope")

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(n).decode()
        try:
            obj = json.loads(raw)
        except Exception:
            self._send(400, "bad json")
            return
        self._send(200, json.dumps({"echo": obj, "len": n}), ctype="application/json")

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    srv = HTTPServer(("127.0.0.1", port), H)
    if len(sys.argv) > 3:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(sys.argv[2], sys.argv[3])
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print(srv.server_address[1], flush=True)
    srv.serve_forever()
