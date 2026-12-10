# Cloud comparison

The browser can keep a comparison on the device or explicitly authorize a cloud job. The same-origin Worker accepts raw UTF-8 bytes in separate slots, without filesystem names. Each job requires an independent random capability. R2 is private. A SQLite Durable Object owns admission, write leases, output publication, and cleanup. The Workflow uses the job ID and invokes the Rust engine in a container with outbound Internet access disabled.

The current configuration admits up to four active jobs and up to forty in a rolling day. Each input may contain up to 40 MB and 10 million Unicode code points. Jobs become inaccessible after 15 minutes or immediately upon cancellation. The cleanup alarm waits for outstanding writes to settle, then deletes the job prefix and retries deletion on failure. It checks cleaned prefixes again before dropping the minimal admission record. A bucket lifecycle rule is required as a fallback for writes that settle later than the cleanup checks. Application logs do not receive inputs, results, or authorization headers.

## Run locally

Build the web app as documented in [web](../web/README.md). Install and start Docker, then run these commands from the repository root:

```sh
npm ci --prefix cloud
npm run --prefix cloud check
npm test --prefix cloud
cloud/node_modules/.bin/wrangler dev --config cloud/wrangler.jsonc \
  --ip 127.0.0.1 --port 19823 --var CLOUD_ENABLED:true
```

Run `node cloud/scripts/smoke.mjs 19823` against a fresh local instance. Add `--large` for the three-input, 10-million-code-point case. The smoke test uses generated data and exercises the HTTP Worker, private local object storage, Workflows, and Docker.

## Deployment prerequisites

The checked-in configuration disables cloud processing and public routes. Test against isolated, access-restricted resources with generated data. Create a dedicated private Standard R2 bucket, configure its lifecycle as a backup to alarm cleanup, and check the paid-plan capacity and usage budget before accepting jobs. Verify that account-level logging and forwarding exclude request bodies and capability headers.

Record the Worker version and its container image. Verify successful and rejected jobs, cancellation, deletion, and cost in the target environment. Check HTTPS, the static asset security headers, and offline behavior before adding a production route. Disable admission using `CLOUD_ENABLED=false` if cloud processing needs to be suspended. Keep cleanup running until existing object prefixes are cleared. Check the previous release for matching Durable Object exports and assets before rolling traffic back.
