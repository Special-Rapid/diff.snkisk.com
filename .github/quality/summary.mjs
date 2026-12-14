import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
const env = process.env;
const lines = ['### Type safety', '', '| Check | Result |', '| --- | --- |'];
const state = outcome => ({success:'PASS',failure:'FAIL',skipped:'NOT_RUN',cancelled:'BLOCKED'}[outcome] ?? 'NOT_RUN');
for (const [label, result] of [['Project typecheck',env.APP_RESULT],['Accepted and rejected input',env.CONTRACT_RESULT],['Typed lint',env.LINT_RESULT]]) {
  lines.push('| ' + label + ' | ' + state(result) + ' |');
}
try {
  const file = join(env.RUNNER_TEMP, 'type-safety.json');
  if (!statSync(file).isFile() || statSync(file).size > 2 * 1024 ** 2) throw new Error('Out of bounds');
  const r = JSON.parse(readFileSync(file, 'utf8'));
  if (r.schema !== 1 || r.mode !== 'diff' || !r.lint || !/^[0-9a-f]{40}$/.test(r.head) ||
    r.head !== env.EXPECTED_HEAD || r.base !== env.EXPECTED_BASE) throw new Error('Wrong comparison');
  const numbers = [r.checked, r.files, r.typed, r.identifiers, r.totals.any, r.totals.doubleAssertion,
    r.totals.nonNull, r.totals.suppression];
  if (!numbers.every(n => Number.isSafeInteger(n) && n >= 0) || r.files < 1 || r.typed > r.identifiers ||
      ![r.uncovered,r.errors,r.findings].every(Array.isArray) || r.checked + r.uncovered.length !== r.files)
    throw new Error('Invalid counters');
  const coverage = r.identifiers ? (r.typed / r.identifiers * 100).toFixed(2) + '%' : 'n/a';
  lines.push('', 'Head `' + r.head + '`', '', 'Base `' + r.base + '`', '', 'Project files ' + r.checked + '/' + r.files +
    ' · Identifiers without any ' + coverage, '',
    'Explicit any ' + r.totals.any + ' · Double assertions ' + r.totals.doubleAssertion +
    ' · Non-null assertions ' + r.totals.nonNull + ' · Suppressions ' + r.totals.suppression,
    '', 'Supplemental declarations ' + r.supplemental.length + ' · Separate Deno checks ' + r.deno.length,
    '', 'Files outside these TypeScript projects ' + r.uncovered.length +
    ' · Config errors ' + r.errors.length + ' · Blocking findings ' + r.findings.length);
  for (const item of [...r.errors,...r.findings].slice(0,30)) {
    const detail = [item.file, item.line, item.rule ?? item.code].join(' ').replace(/[^a-z0-9_./: -]/gi, '?');
    lines.push('- `' + detail.slice(0,240) + '`');
  }
  if (r.errors.length || r.findings.length) process.exitCode = 1;
} catch {
  lines.push('', 'The metrics artifact is missing, stale or invalid.');
  process.exitCode = 1;
}
appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
