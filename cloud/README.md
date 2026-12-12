# Optional line ID comparison

The checked-in Worker has no route and rejects requests by default. It uses
a SQLite-backed Durable Object on the Free plan. The browser must obtain
consent for each job before verification and send only the encoded line IDs
described in [the web planner](../web/README.md). Neither R2 nor Containers
are used. The server cannot determine whether a client has shown its consent UI.

A same-origin POST to `/api/v1/reserve` carries a Turnstile proof and no
body. A single Durable Object owns the rolling budget. After Siteverify,
one synchronous SQL transaction rejects repeated proofs and limits admission
to four slots globally and one per network for 90 seconds, and 40 globally
and four per network over 24 hours. Slots stay charged even on cancellation.
A second POST to `/api/v1/compare` spends the network-bound ticket once,
before reading the bounded ID body. A failed or ambiguous request is never
retried with that ticket. Discard late responses and use local comparison
when assistance is unavailable. An app quota cannot guarantee availability
of the shared account's Free limits.

The response contains packed little-endian uint32 ranges in encoded byte
coordinates. Protocol v1 uses the same Rust engine as the client. Only hashes
of tickets and proofs, keyed network identifiers, timestamps and spent flags
enter SQLite. Alarm cleanup and reservation-time pruning remove rows after
24 hours. Database recovery history may retain metadata. Encoded inputs
and results are transient, never written to the database or application logs.

## Verification

Build [the web WASM module](../web/README.md) first. From the repository root:

```sh
npm ci --prefix cloud
npm run --prefix cloud check
npm test --prefix cloud
bash cloud/test/run.sh
```

The loopback smoke test uses synthetic proofs and simulated network groups
with real local Durable Object storage and WASM. Never deploy the test entrypoint.
Remote activation requires separate application and verification hostnames,
Turnstile credentials, a private admission salt and explicit activation.

Static files are served directly. Only API paths invoke the Worker.
Verification is served at `/api/cloud/check` on a separate origin; the
parent checks the sending window, origin and per-comparison channel.
Use the matching verification host and check the deployed frame policy
before enabling admission. Build both WASM and the web assets before
starting the smoke test or deploying.
