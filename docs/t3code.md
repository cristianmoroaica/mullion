# Talking to t3code

The goal is a Mullion-native front end driving an **unmodified** t3code server.
This is what that requires, and the one thing it cannot do.

## What is not possible, and why

t3code's shipped UI is a ~57 MB React bundle across ~380 chunks (React, shiki,
Effect), loaded by `main.cjs` with `loadURL(applicationUrl)`. Running *that*
renderer on Mullion would mean Mullion being a browser engine, which is the
opposite of what this project is. So "t3code, byte for byte, on Mullion" is not
a reachable target and never was.

What *is* reachable: the server is a separate process with a documented HTTP
API, and it runs standalone. A Mullion client replaces the renderer, not the
product.

## Running the server alone

```
ELECTRON_RUN_AS_NODE=1 /opt/t3code-bin/t3code \
  /opt/t3code-bin/resources/app.asar.unpacked/apps/server/dist/bin.mjs --port 47311
```

It runs migrations, prints `Listening on http://127.0.0.1:47311`, and prints a
pairing URL of the form `http://localhost:47311/pair#token=XXXXXXXXXXXX`.

## The handshake

Guessing this from the minified bundle failed repeatedly. It did not need to be
guessed: `apps/server/dist/bin.mjs.map` ships a sourcemap with
`sourcesContent` for all 386 original TypeScript sources, including the API
contract. Read the contract instead of the output.

Two facts made every earlier attempt fail:

- `POST /api/auth/browser-session` takes `{"credential": "..."}`. Not `token`,
  `oneTimeToken`, or `code` — which is why it returned 400 with an empty body.
- `POST /oauth/token` is **form-urlencoded**, not JSON.

The browser-session route ends in a cookie. A non-browser client wants the other
one: the contract lists `bearer-access-token` as a first-class session method
"suitable for non-cookie or non-browser clients". That is the path to take.

Exchange the short-lived pairing token for a bearer access token:

```
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
subject_token=<the token from the pairing URL fragment>
subject_token_type=urn:t3:params:oauth:token-type:environment-bootstrap
requested_token_type=urn:ietf:params:oauth:token-type:access_token
client_label=Mullion
client_device_type=desktop
```

The reply carries `access_token`, `token_type: "Bearer"`, and `expires_in` —
30 days in practice. Send it as `Authorization: Bearer <token>` thereafter.
`GET /api/auth/session` then reports `authenticated: true` with all eight
scopes: orchestration read/operate, terminal:operate, review:write, access
read/write, relay read/write.

## Endpoints that matter

| Endpoint | Method | Notes |
| --- | --- | --- |
| `/api/auth/session` | GET | Unauthenticated too; reports which methods exist |
| `/oauth/token` | POST | Form-urlencoded token exchange, above |
| `/api/orchestration/snapshot` | GET | The entire read model |
| `/api/orchestration/dispatch` | POST | Commands |
| `/api/auth/websocket-ticket` | POST | For incremental updates |

## The snapshot is enormous

Against a real installation the snapshot is **123 MB of JSON** — 8 projects,
120 threads, and one thread alone weighing 45 MB, because it carries every
message and activity. There is no server-side filter.

Measured through Mullion's own client (`tests/t3/probe.ts`):

| Step | Cost |
| --- | --- |
| Fetch 123.5 MB | 2.4 s |
| `JSON.parse` | 0.5 s |
| Peak RSS | 544 MiB |

Two conclusions follow. Staging response bodies to a file was not a
micro-optimisation: 123 MB over a byte-at-a-time FFI would have been ~123
million calls, and the capability would simply not exist. And a real client
cannot poll this endpoint at all -- which is what sent this client to the
WebSocket instead.

`tests/t3/probe.ts` is deliberately not in the test suite: it needs a live
server and real data, so it is a measurement tool, not an assertion.

## The WebSocket is the read path

`GET /ws` speaks Effect RPC with JSON serialization, and it is what t3code's own
renderer uses. The client sends a JSON **array** of envelopes:

```json
[{"_tag":"Request","id":"1","tag":"orchestration.subscribeShell",
  "payload":{},"headers":[]}]
```

`headers` must be an array of pairs. An object there is not an error -- the
server simply closes the connection, which is a long way to look for a typo.
The server replies with `{"_tag":"Chunk","requestId":...,"values":[...]}`, and
**every chunk must be acknowledged** with `[{"_tag":"Ack","requestId":...}]` or
the stream stops after the first one. `{"_tag":"Ping"}` wants a `Pong`; `Exit`
and `Defect` end a stream.

Two subscriptions replace the snapshot:

| Method | Payload | Cost |
| --- | --- | --- |
| `orchestration.subscribeShell` | `{}` | 116 KB: every project, every thread's metadata, then live deltas |
| `orchestration.subscribeThread` | `{"threadId":...}` | one thread's messages, on demand |

That is a thousandfold reduction on the opening read, and it is why the client
starts in a second rather than in five.

## The client

`apps/t3/` is a Mullion-native front end: `rpc.ts` is the wire, `client.ts` the
pairing and commands, `main.tsx` the interface. It pairs, persists the bearer
token under `~/.config/mullion-t3/token`, subscribes to the shell, opens a
thread on demand, and shows projects, threads and messages in three panes.
`startTurn` dispatches `thread.turn.start` over `/api/orchestration/dispatch`,
so the write path stays HTTP.

The command shape is verified without running an agent against real data: a
malformed command is refused at 400 by schema validation, while a well-formed
one for a nonexistent thread reaches execution and fails at 500. The difference
between those two responses is the proof.

## What it costs, honestly

The protocol layer is cheap. `tests/t3/probe.ts` subscribes to the shell, opens
a thread, holds the parsed result and never lets it go, and peaks at **14 MiB**
-- the whole read model of 8 projects and 118 threads, plus one thread's 153
messages, for less than the toolkit's own window.

The client is larger, and the reason is worth stating plainly rather than
blaming the toolkit:

| | |
| --- | --- |
| Idle, paired, nothing loaded | 280 MiB RSS |
| Shell loaded, no thread open | 297 MiB RSS |
| One 44 MB thread open | 658 MiB RSS / 445 MiB private |

The jump is one thread. The largest real thread on this machine carries 44 MB
of JSON, and parsing it costs roughly ten times that in live objects. Those
pages are never returned: glibc's heap only shrinks from the top, so a single
transient spike sets the resident size for the life of the process. Opening the
same client on any ordinary thread -- 100 KB, 7 messages -- leaves it at 297
MiB, and the toolkit's own showcase app sits at 22.7 MiB private with two
windows open.

So the honest summary is that Mullion costs about 20 MiB, the read model costs
about 15 MiB, and one pathological thread costs 350 MiB. Bounding the third
means asking the server for a slice of a thread rather than all of it, which
`orchestration.subscribeThread` does not currently offer.

Two things that thread found in the toolkit, both since fixed:

- Layout re-wrapped every string on every frame. Carrying the previous frame's
  wrapped lines cut a 44 MB thread from 439,000 wrap calls to 11,000 and its
  frame time from 1.15 s to 12 ms.
- A pane holding a scrolling list would not shrink, because its floor was its
  whole content height, so a long thread pushed the composer off the bottom of
  the window. This is the `min-height: 0` footgun, faithfully reproduced; the
  floor is now the height of the parts that cannot scroll.
