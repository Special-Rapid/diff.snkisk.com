# Type safety checks

The application TypeScript build, a compile-only contract and a separate typed ESLint run cover different failures. The application keeps its own compiler. The analyzer uses this directory's lockfile, never the application's ESLint plugins. Install with Node 22.24.0 from the repository root.

```sh
npm ci --prefix .github/quality --ignore-scripts --no-audit --no-fund
bash .github/quality/typecheck.sh
node .github/quality/type-test.mjs
node .github/quality/guard.mjs . ci "$(git merge-base HEAD origin/main)"
```

The shell script uses a clean CI checkout and reinstalls the application dependencies. Read it before local use. For uncommitted changes, include new TypeScript paths in the index. Run `node .github/quality/guard.mjs . inventory` for measurements alone or replace `inventory` with `all` to report historical findings as failures.

The positive assignment in `contract.json` must compile. Only the negative assignment can produce TS2322. The test uses the named application's project and the isolated analyzer compiler. Project typechecking still runs separately.

The analyzer measures tracked TS, TSX, MTS and CTS files, including declarations. Inventory shows the projects' native coverage. Diff and CI modes also request diagnostics for tracked declarations skipped by library checks. Installed library declarations stay outside this supplemental check. The artifact counts the supplemental files separately. Identifier coverage is the share for which this compiler did not infer the TypeScript any flag. This metric cannot establish correctness.

Where the limits enable Deno, the CI analyzer separately runs the pinned Deno compiler with its frozen lockfile over tracked function sources. Files checked exclusively by Deno stay outside the TypeScript project count and typed ESLint. Source checks still flag new explicit any, double assertions, non-null assertions and suppressions there.

Register every active TypeScript configuration in the proposed limits and run its compiler in `typecheck.sh`. The analyzer requests syntax and semantic diagnostics for tracked sources with each active configuration. Classic scripts on different pages can use separate `groups` matching the application build. A grouping must cover the entire project exactly once. Investigate a compiler disagreement in both toolchains.

`limits.json` lists minimum compiler settings by project, known uncovered paths and ceilings for existing bypasses. Changed lines must satisfy the typed rules even when the count stays under the ceiling. `strict.json` defines the target for new projects. For a necessary exception, document the exact file, rule, rationale, safer alternatives, owner, test and removal condition in the Issue. Require explicit owner review of the proposed change before adopting it. Never increase a ceiling or approve a baseline automatically. A failing check stays visible until the cause is resolved.

## Verification for contributors and agents

- QA-01 Select checks for the change and keep required jobs.
- QA-02 Exercise visible behavior in an isolated browser wherever possible.
- QA-03 Include a regression case with each defect fix.
- QA-04 Automate repeatable work. Identify what still needs human judgment.
- QA-05 Define success and failure conditions before testing.
- QA-06 Record the commit, environment, evidence and skipped or blocked work separately.
- QA-07 Preserve acceptance criteria when a test fails.
- QA-08 Require approval for visual baseline changes.
- QA-09 Use fictional data and test credentials, with no production database access.
- QA-10 Keep automation within authorized services and environments.
- QA-11 For a remaining manual check, give prerequisites, steps and the observable result.
- QA-12 Preserve existing review, merge, publication and deployment approvals.

The workflow runs on pull requests and main pushes, with a manual base SHA option. Reports expire after seven days. Branch protection is configured separately. A successful workflow reports only what actually ran.
