#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Fixture WebSocket server: echo, a large message, a burst, and a server ping.

    wsserver.py PORT [CERT KEY]

With a certificate it is the same server over TLS.
"""
import asyncio, ssl, sys, websockets

BIG = "x" * 300000

async def handler(ws):
    async for raw in ws:
        if raw == "big":
            await ws.send(BIG)
        elif raw == "burst":
            for i in range(10):
                await ws.send("burst-" + str(i))
        elif raw == "ping":
            await ws.ping()                      # exercises our pong path
            await ws.send("pinged")
        elif raw == "bye":
            await ws.close()
            return
        else:
            await ws.send("echo:" + raw)

async def main():
    port = int(sys.argv[1])
    ctx = None
    if len(sys.argv) > 3:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(sys.argv[2], sys.argv[3])
    async with websockets.serve(handler, "127.0.0.1", port, max_size=None, ssl=ctx):
        await asyncio.Future()

asyncio.run(main())
