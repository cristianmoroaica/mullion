#!/usr/bin/env python3
"""Fixture WebSocket server: echo, a large message, a burst, and a server ping."""
import asyncio, sys, websockets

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
    async with websockets.serve(handler, "127.0.0.1", port, max_size=None):
        await asyncio.Future()

asyncio.run(main())
