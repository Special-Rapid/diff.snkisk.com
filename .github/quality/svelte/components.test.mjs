import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from './components.mjs';

const path = 'web/src/App.svelte';
test('typed lint checks assignments, suppression and both script contexts at source lines', async () => {
  const result = await analyze(path, [
    '<script module lang="ts">',
    '  export const code: any = 1;',
    '</script>',
    '<script lang="ts">',
    '  // @ts-ignore',
    '  let example = JSON.parse("[]");',
    '  let second = (example as unknown) as number;',
    '</script>',
    '<p>{second as unknown as string}</p>',
  ].join('\n'));
  assert.deepEqual(result.counts, { any:1, nonNull:0, doubleAssertion:2, suppression:1 });
  for (const [rule,line] of [['@typescript-eslint/no-explicit-any',2],['suppression',5],
    ['@typescript-eslint/no-unsafe-assignment',6],['doubleAssertion',7],['doubleAssertion',9]]) {
    assert.ok(result.messages.some(m => m.rule === rule && m.line === line), rule);
  }
});
test('text content is not code, but broken source cannot silently pass', async () => {
  const safe = await analyze(path, '<script lang="ts">const label: string = "any";</script><p>{label} as unknown as string</p>');
  assert.deepEqual(safe.messages,[]);
  await assert.rejects(analyze(path, '<script lang="ts">const incomplete: =</script>'));
});
