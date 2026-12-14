# Svelte checks

The Svelte component safety job in Verify covers tracked components separately from the TypeScript project inventory. It applies the same nine typed rules to both scripts and template expressions. It also rejects double assertions and type suppressions. Every finding fails the job, including unchanged lines. New components outside the checked Web project must be brought under a strict project before the check can pass.

Run these commands at the repository root in a clean checkout with Node 22.24.0.

```sh
npm ci --prefix .github/quality --ignore-scripts --no-audit --no-fund
npm ci --prefix .github/quality/svelte --ignore-scripts --no-audit --no-fund
npm ci --prefix web --ignore-scripts --no-audit --no-fund
node --test .github/quality/svelte/components.test.mjs
node .github/quality/svelte/components.mjs "$(git merge-base HEAD origin/main)"
```

Compare the component report with the matching base and head in the Type safety artifact. Add the file counts once. The TypeScript identifier percentage excludes Svelte. Keep the separate Web build and svelte-check for component diagnostics and event binding contracts.
