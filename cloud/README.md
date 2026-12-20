# Optional line ID comparison

The line ID Worker in [wrangler.jsonc](wrangler.jsonc) has no configured route.
It uses a SQLite-backed Durable Object and disables cloud comparison by default.
The browser must obtain consent for each job before verification and send
only the encoded line IDs described in [the web planner](../web/README.md).
This configuration uses neither R2 nor Containers. The server cannot determine
whether a client has shown its consent UI.

A same-origin POST to `/api/v1/reserve` carries a Turnstile proof and no
body. A single Durable Object owns the rolling budget. After Siteverify,
one synchronous SQL transaction rejects repeated proofs and limits admission
to four slots globally and one per network for 90 seconds, and 40 globally
and four per network over 24 hours. Slots stay charged even on cancellation.
A second POST to `/api/v1/compare` spends the network-bound ticket once,
before reading the bounded ID body. A failed or ambiguous request is never
retried with that ticket. Discard late responses and use local comparison
when assistance is unavailable. These admission limits apply regardless of the
Workers plan. Check shared account usage and the Workers Paid budget before
enabling cloud comparison.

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

## Opt-in full-text jobs on Workers Paid

The separate paid.jsonc entrypoint retains the line ID API. Build the web
app with VITE_CONTAINER_JOBS=true for the additional explicit choice. Both
CLOUD_ENABLED and JOBS_ENABLED must be true for /api/jobs. Use environment-specific
private R2 buckets with a one-day expiration rule as a backstop, separate
Workflows, verification hosts and secrets. Leave public bucket access off.
Enable only one deployment for admissions at a time.

Both APIs reserve from the same rolling budget above. If job creation fails
after reservation, the reservation stays charged. A second transaction in
JobStore assigns one of four fixed container slots until cleanup. Each slot
starts a fresh Rust process with internet access disabled. Workflow input is
a random job ID. JobStore holds hashes and object references, never text.
Use a random 32-byte bearer capability for all operations on a job.
Upload each declared UTF-8 input (up to 40,000,000 bytes and 10,000,000
Unicode scalar values) before requesting comparison. Retrieve only verified
edit coordinates. Three-way results prefix the two edit streams with the
little-endian uint32 byte length of the first stream.

JobStore checks the stored JSON against its SQLite ID, creation time and
phase before using the record. Older rows without quota hashes or container
slots can still expire or be cancelled. A damaged record cannot authorize
another admission under that ID or supply a deletion prefix. The alarm skips
it, rechecks it later and continues cleaning other jobs. Keep the independent
bucket expiration rule in place.

Access ends after 15 minutes or cancellation. The client requests cancellation
after retrieval. Cleanup allows two minutes for outstanding writes and retries
failed deletes. Storage deletion is asynchronous. Keep the alarm handler and
bucket binding deployed during rollback. To stop new jobs, disable the job
flag and remove the build option. This also stops retrieval, so drain first
for planned changes. Never use real private inputs in smoke tests.

For local testing with Docker, after building web assets, generate a temporary
config with `node cloud/scripts/smoke-config.mjs "$TMPDIR/diff-test.json"`.
Start Wrangler dev with --local, that config, fresh storage and port 19823.
Run `node cloud/scripts/smoke.mjs 19823 --large` in another terminal. The
fixture injects synthetic network identities and proofs. Never deploy it.

## UI distribution

Bind a dedicated KV namespace as `UI_MODE` in the deployment configuration. Its single key `mode` accepts `classic`, `split`, `random` (sticky) or `per-load` (fresh draw). Before rolling back to a Worker without `per-load` support, switch to a supported value and check propagation. The app origin serves a read-only GET at `/api/ui-mode`. Keep the dashboard outside the public asset directory.

Protect the exact `/admin` route with a self-hosted Cloudflare Access application, a single owner email policy and One-time PIN. Configure `ADMIN_ISSUER` (HTTPS team origin), `ADMIN_AUD` (application audience) and `ADMIN_EMAIL` in the private deployment configuration. Keep the Worker-first route in the asset settings. The Worker checks the signed application token on both GET and POST. Missing configuration denies access.

The hosted dashboard submits a single absolute mode per write. The last stored value wins across tabs and operators. Acknowledgment follows KV completion. The public read can lag behind or show a later write. Recheck before retrying an uncertain write. Reload to discard a stale pending selection.

For optional local operation on a trusted operator machine, put the namespace ID in the ignored file `.local/ab/id`. With project dependencies installed and Wrangler authenticated, run `node cloud/scripts/ui-admin.mjs` from the repository root. Open http://127.0.0.1:19872/ in a browser on that machine. Stop the server when finished. Only run it on a trusted single-user machine. Never forward its port.

A single local dashboard process serializes writes. Each write replaces one key. Repeating a value is idempotent and the latest stored value wins. The dashboard checks the saved value and one public edge separately. If a request times out or the values disagree, refresh status before retrying. Other edges may still be converging. To roll back the UI, select the classic layout. Existing tabs keep their current layout until reload.
