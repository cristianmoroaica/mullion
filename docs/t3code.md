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
cannot poll this endpoint — it must take one snapshot and then follow the
WebSocket, which needs `/api/auth/websocket-ticket` and a WebSocket client
Mullion does not have yet.

`tests/t3/probe.ts` is deliberately not in the test suite: it needs a live
server and real data, so it is a measurement tool, not an assertion.

## The client

`apps/t3/` is a Mullion-native front end: `client.ts` is the protocol,
`main.tsx` the interface. It pairs, persists the bearer token under
`~/.config/mullion-t3/token`, loads the read model, and shows projects, threads
and messages in three panes. `startTurn` dispatches `thread.turn.start` over
`/api/orchestration/dispatch`, so the write path is HTTP too -- no WebSocket
required for either reading or commanding.

The command shape is verified without running an agent against real data: a
malformed command is refused at 400 by schema validation, while a well-formed
one for a nonexistent thread reaches execution and fails at 500. The difference
between those two responses is the proof.

## What it costs, honestly

Holding the read model dominates this client:

| | |
| --- | --- |
| Peak RSS | 751 MiB |
| Steady Private_Dirty | 419 MiB |
| Steady PSS | 441 MiB |

That is not the toolkit -- the showcase app sits at 22.7 MiB private with two
windows open. It is the 123 MB snapshot.

Pruning was tried and does not help. Keeping a window of 80 messages per thread
and keeping none at all leave the process the same size, with an identical peak.
Resident cost is set by the peak of parsing a 123 MB document, and those pages
are not returned afterwards; dropping references cannot undo that. The message
window stays because it bounds layout work on a thread with thousands of
bubbles, not because it saves memory.

The only real fix is to never materialise the document: narrower queries over
the WebSocket RPC at `GET /ws`, which speaks Effect RPC with JSON serialization
and needs a WebSocket client Mullion does not have. Until then, this client's
memory is a property of the snapshot endpoint rather than of Mullion.
