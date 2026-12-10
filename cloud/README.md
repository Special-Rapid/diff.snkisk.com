# Cloud comparison

The browser can keep a comparison on the device or explicitly authorize a cloud job. The same-origin Worker accepts raw UTF-8 bytes in separate slots, without filesystem names. Each job requires an independent random capability. R2 is private. A SQLite Durable Object owns admission, write leases, output publication, and cleanup. The Workflow uses the job ID and invokes the Rust engine in a container with outbound Internet access disabled.

The current configuration admits up to four active jobs and up to forty in a rolling day. Each input may contain up to 40 MB and 10 million Unicode code points. Jobs become inaccessible after 15 minutes or immediately upon cancellation. The cleanup alarm waits for outstanding writes to settle, then deletes the job prefix and retries deletion on failure. It checks cleaned prefixes again before dropping the minimal admission record. A bucket lifecycle rule is required as a fallback for writes that settle later than the cleanup checks. Application logs do not receive inputs, results, or authorization headers.

## Run locally

Build the web app as documented in [web](../web/README.md). Install and start Docker, then run these commands from the repository root:

```sh
npm ci --prefix cloud
npm run --prefix cloud check
npm test --prefix cloud
node cloud/scripts/smoke-config.mjs /tmp/diff-cloud-smoke.json
cloud/node_modules/.bin/wrangler dev --config /tmp/diff-cloud-smoke.json \
  --ip 127.0.0.1 --port 19823
```

Run `node cloud/scripts/smoke.mjs 19823` against a fresh local instance. Add `--large` for the three-input, 10-million-code-point case. The smoke test uses generated data and exercises the HTTP Worker, private local object storage, Workflows, and Docker. Its separate local entrypoint supplies deterministic verification. The deployment entrypoint always calls Siteverify.

## Deployment prerequisites

The checked-in configuration disables cloud processing and public routes. Test against isolated, access-restricted resources with generated data. Configure deployment-specific Turnstile keys and a secret admission salt. Set the browser workspace and verification origins before serving the first offline-capable build. Serve the isolated verification page from a dedicated hostname on the same Worker and register that hostname in Turnstile. Its script runs inside the verification frame and cannot reach the editor on the app origin. Verify the widget, intended hostname and action, and single-use proof with the actual configuration. Create a dedicated private Standard R2 bucket, configure its lifecycle as a backup to alarm cleanup, and check the paid-plan capacity and usage budget before accepting jobs. Verify that account-level logging and forwarding exclude request bodies and capability headers.

Record the Worker version and its container image. Verify successful and rejected jobs, cancellation, deletion, and cost in the target environment. Check HTTPS, the static asset security headers, and offline behavior before adding a production route. Disable admission using `CLOUD_ENABLED=false` if cloud processing needs to be suspended. Keep cleanup running until existing object prefixes are cleared. Check the previous release for matching Durable Object exports and assets before rolling traffic back.

A new reservation requires server-verified visitor proof. Before reaching the storage or compute stages, the JobStore checks the global budget and the per-network budget in the same SQLite transaction that writes the reservation. Verification happens outside that transaction. Retrying the same authorized reservation returns its existing state without consuming another quota slot.
The network limit is one active reservation and four reservations per rolling day per IPv4 address or IPv6 /64. Cancellation immediately revokes result access. The reservation continues to count toward the limits until the first cleanup succeeds. This includes clients sharing an address. No raw address is stored in the JobStore. Verified proof hashes are retained briefly to prevent double redemption, even when upstream verification races.
