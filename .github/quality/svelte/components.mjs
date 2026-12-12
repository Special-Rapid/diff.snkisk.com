import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import parser from 'svelte-eslint-parser';
import { changedRanges } from '../guard.mjs';
import { policy, rules } from '../type-safety.mjs';

const git = (...args) => execFileSync('git', ['--literal-pathspecs', ...args], {encoding:'utf8'}).trimEnd();
const root = realpathSync(process.cwd());
const valid = value => /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const check = name => {
  if (!name.startsWith('web/src/') || !name.endsWith('.svelte') || !lstatSync(name).isFile() || realpathSync(name) !== resolve(name))
    throw new Error('Component outside the checked source tree');
};

export async function analyze(file, source) {
  check(file);
  const common = policy(root, {project:'./web/tsconfig.json', extraFileExtensions:['.svelte']});
  const options = common.languageOptions;
  let checked = false;
  const counts = {any:0, doubleAssertion:0, nonNull:0, suppression:0};
  const metrics = {
    meta:{schema:[]},
    create(context) {
      const count = (key, node) => {
        counts[key]++;
        if (key === 'doubleAssertion' || key === 'suppression')
          context.report({node, message:key});
      };
      function assertion(node) {
        if (['TSAsExpression','TSTypeAssertion'].includes(node.expression.type)) count('doubleAssertion',node);
      }
      return {
        Program() {
          const {parserServices: services} = context.sourceCode;
          if (!services.program?.getSourceFile(resolve(file)) || !services.program.getCompilerOptions().strict)
            throw new Error('Missing strict project for ' + file);
          checked = true;
          for (const comment of context.sourceCode.getAllComments()) {
            if (/@ts-(?:nocheck|ignore|expect-error)\b/i.test(comment.value)) count('suppression',comment);
          }
        },
        TSAnyKeyword(node) { count('any',node); },
        TSNonNullExpression(node) { count('nonNull',node); },
        TSAsExpression:assertion, TSTypeAssertion:assertion,
      };
    },
  };
  const lint = new ESLint({cwd:root, overrideConfigFile:true, ignore:false, allowInlineConfig:false,
    overrideConfig:{
      ...common,
      files:['**/*.svelte'],
      languageOptions:{parser,parserOptions:{...options.parserOptions,parser:options.parser,svelteConfig:{}}},
      plugins:{...common.plugins, component:{rules:{metrics}}},
      rules:{...rules,'component/metrics':'error'},
    }});
  const [result] = await lint.lintText(source,{filePath:resolve(file)});
  if (!checked || !result || result.messages.some(m => m.fatal || !m.ruleId))
    throw new Error('Missing component lint result for ' + file + ' at ' + (result?.messages[0]?.line ?? 0));
  return {counts, messages:result.messages.map(m => ({
    file,rule:m.ruleId === 'component/metrics' ? m.message : m.ruleId, line:m.line, end:m.endLine ?? m.line,
  }))};
}

export async function inspect(base) {
  if (!valid(base) || git('rev-parse', '--show-toplevel') !== root) throw new Error('Use a full base SHA from the repository root');
  git('cat-file','-e',base+'^{commit}');
  const files = git('ls-files','-z').split('\0').filter(f=>f.endsWith('.svelte'));
  if (!files.length) throw new Error('Missing Svelte components');
  const head = git('rev-parse','HEAD');
  const report = {schema:1,head,base,files:files.length,checked:0,totals:{},ruleCounts:{},changed:0,findings:[]};
  for (const file of files) {
    check(file);
    const ranges = changedRanges(git('diff','--no-color','--no-ext-diff','--no-textconv','--no-renames','--text','-U0',base,'--',file));
    const {counts,messages} = await analyze(file,readFileSync(file,'utf8'));
    report.checked++;
    for (const [key,n] of Object.entries(counts)) report.totals[key] = (report.totals[key] ?? 0) + n;
    for (const m of messages) {
      report.ruleCounts[m.rule] = (report.ruleCounts[m.rule] ?? 0) + 1;
      const changed = ranges.some(([start,end]) => start <= m.end && m.line <= end);
      if (changed) report.changed++;
      // There are no historical component exceptions. Enforce the complete file.
      report.findings.push({...m,changed});
    }
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = await inspect(process.argv[2]);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const {head,base,checked,files,totals,changed,findings} = report;
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '### Svelte type safety', '', 'Head `' + head + '` · Base `' + base + '`','',
      'Checked ' + checked + '/' + files + ' components, including scripts and templates.',
      'Explicit any ' + totals.any + ' · Double assertions ' + totals.doubleAssertion +
        ' · Non-null assertions ' + totals.nonNull + ' · Suppressions ' + totals.suppression,
      'Blocking findings ' + findings.length + ' · On changed lines ' + changed, '',
    ].join('\n'));
  }
  console.log(JSON.stringify(report,null,2));
  if (report.findings.length) process.exitCode = 1;
}
