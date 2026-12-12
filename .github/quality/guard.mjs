/**
 * Standalone check for tracked TypeScript. Install the adjacent lockfile first.
 * Do not load repository ESLint plugins or execute application code here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, lstatSync } from 'node:fs';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { policy, rules } from './type-safety.mjs';

const controls = ['strict', 'noUncheckedIndexedAccess', 'exactOptionalPropertyTypes', 'noImplicitReturns',
  'noFallthroughCasesInSwitch', 'noImplicitOverride', 'noPropertyAccessFromIndexSignature'];
const strictOptions = ['noImplicitAny', 'strictNullChecks', 'strictFunctionTypes', 'strictBindCallApply',
  'strictPropertyInitialization', 'noImplicitThis', 'useUnknownInCatchVariables', 'strictBuiltinIteratorReturn'];
const git = (cwd, ...args) => execFileSync('git', ['--literal-pathspecs', ...args], {
  cwd, encoding: 'utf8', maxBuffer: 64 * 1024 ** 2,
});
const tracked = root => git(root, 'ls-files', '-z').split('\0').filter(Boolean);
const typeFile = name => /\.(?:[cm]?ts|tsx)$/.test(name);
const projectFile = name => /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(name) && !/(?:^|\/)tsconfig\.base\.json$/.test(name);
const declaration = name => /\.d\.[cm]?ts$/.test(name);
const typeTest = name => /(?:^|\/)(?:tests?|__tests__|type-tests)\/|\.(?:test|spec|types)\.[cm]?tsx?$/.test(name);

export function changedRanges(diff) {
  const ranges = [];
  for (const line of diff.split('\n')) {
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match && match[2] !== '0') ranges.push([Number(match[1]), Number(match[1]) + Number(match[2] ?? 1) - 1]);
  }
  return ranges;
}

function describe(node) {
  if (node.kind === ts.SyntaxKind.AnyKeyword) return 'any';
  if (ts.isNonNullExpression(node)) return 'nonNull';
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    let inner = node.expression;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner)) return 'doubleAssertion';
    if (ts.isTypeReferenceNode(node.type) && ts.isIdentifier(node.type.typeName) && node.type.typeName.text === 'const') return;
    return 'assertion';
  }
}

function sourceFacts(file, contents, report) {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true);
  const counts = { any: 0, nonNull: 0, assertion: 0, doubleAssertion: 0, suppression: 0 };
  const at = pos => source.getLineAndCharacterOfPosition(pos).line + 1;
  const seen = new Set();
  function comments(pos, trailing) {
    const ranges = trailing ? ts.getTrailingCommentRanges(contents,pos) : ts.getLeadingCommentRanges(contents,pos);
    for (const c of ranges ?? []) {
      if (seen.has(c.pos)) continue;
      seen.add(c.pos);
      for (const m of contents.slice(c.pos,c.end).matchAll(/@ts-(ignore|nocheck|expect-error)\b/gi)) {
        counts.suppression++;
        if (m[1] !== 'expect-error' || !typeTest(file)) report('suppression', at(c.pos + m.index));
      }
    }
  }
  function visit(node) {
    const kind = describe(node);
    if (kind) {
      counts[kind]++;
      if (kind === 'doubleAssertion' || kind === 'any') report(kind, at(node.getStart(source)), at(node.end));
    }
    comments(node.pos, false);
    comments(node.end, true);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return counts;
}

// A checked-in floor prevents removing a project, turning off a check or excluding
// an unchanged file. The owner reviews changes to the floor alongside the code.
export function enforce(result, floor, {checkForNew = true} = {}) {
  if (!floor || floor.schema !== 1 || !Array.isArray(floor.uncovered) ||
      !floor.uncovered.every(name => typeof name === 'string' && typeFile(name)) ||
      !floor.projects || typeof floor.projects !== 'object' || !Object.keys(floor.projects).length)
    throw new Error('Invalid project floor');
  const failures = [];
  const fail = (file, rule) => failures.push({file, rule, line:1});
  if (checkForNew) {
    for (const config of result.configs)
      if (config.roots && !Object.hasOwn(floor.projects,config.file)) fail(config.file,'unregistered-project');
  }
  for (const file of result.uncovered) if (!floor.uncovered.includes(file)) fail(file, 'coverage-regression');
  for (const [file, keys] of Object.entries(floor.projects)) {
    if (!projectFile(file) || !Array.isArray(keys) || !keys.includes('strict') || !keys.every(k => controls.includes(k)))
      throw new Error('Invalid compiler option floor');
    const config = result.configs.find(c => c.file === file);
    if (!config || !config.roots) fail(file, 'project-removed');
    else for (const key of keys) if (!config.flags[key]) fail(file, 'disabled-' + key);
  }
  for (const key of ['any','doubleAssertion','nonNull','suppression']) {
    const ceiling = floor.maximum?.[key];
    if (!Number.isSafeInteger(ceiling) || ceiling < 0) throw new Error('Invalid metric limit');
    if (result.totals[key] > ceiling) fail('.github/quality/limits.json', 'increase-' + key);
  }
  if (floor.rules) {
    for (const key of Object.keys(rules)) {
      const ceiling = floor.rules[key];
      if (!Number.isSafeInteger(ceiling) || ceiling < 0) throw new Error('Invalid rule limit');
      if ((result.ruleCounts[key] ?? 0) > ceiling) fail('.github/quality/limits.json', 'increase-' + key);
    }
  }
  return failures;
}

// Classic scripts sharing a page have a common global scope. Different pages
// may intentionally use the same global names for unrelated controls.
function programs(root, config, groups) {
  if (groups === undefined) return [config];
  if (!Array.isArray(groups) || !groups.length || groups.length > 50 ||
      config.options.module !== ts.ModuleKind.None) throw new Error('Expected classic script groups');
  const names = new Set(config.fileNames);
  const grouped = groups.map(group => {
    if (!Array.isArray(group) || !group.length) throw new Error('Empty script group');
    const fileNames = group.map(file => {
      if (typeof file !== 'string' || !typeFile(file) || !names.delete(join(root,file)))
        throw new Error('Unknown or duplicate script');
      return join(root,file);
    });
    return {...config,fileNames};
  });
  if (names.size) throw new Error('Missing script from group');
  return grouped;
}

export async function inspect(target, { base, lint = true, strict = false, limits } = {}) {
  const root = realpathSync(target);
  if (realpathSync(git(root,'rev-parse','--show-toplevel').trim()) !== root) throw new Error('Use the repository root');
  const head = git(root, 'rev-parse', 'HEAD').trim();
  if (base !== undefined) {
    if (!/^[0-9a-f]{40}$/.test(base) || /^0+$/.test(base)) throw new Error('Expected the full base commit');
    git(root, 'cat-file', '-e', base + '^{commit}');
  }
  const paths = tracked(root);
  const files = paths.filter(typeFile);
  const projects = paths.filter(projectFile);
  if (!files.length || !projects.length) throw new Error('No tracked TypeScript or no project');
  for (const file of [...files, ...projects]) {
    const local = join(root, file);
    const resolved = relative(root, realpathSync(local));
    if (resolved.startsWith('..' + sep) || isAbsolute(resolved) || !lstatSync(local).isFile() ||
        resolved.split(sep).join('/') !== file)
      throw new Error('Invalid tracked path');
  }
  const changed = new Map();
  if (base) {
    const names = git(root,'diff','--no-renames','--name-only','-z',base,'--').split('\0');
    for (const file of names.filter(typeFile)) {
      const diff = git(root,'diff','--no-color','--no-ext-diff','--no-textconv','--no-renames','--text','--unified=0',base,'--',file);
      changed.set(file, changedRanges(diff));
    }
  }
  const intersects = (file, line, end) => strict || (changed.get(file) ?? []).some(([a,b]) => a <= end && line <= b);
  const facts = {};
  const findings = [];
  for (const file of files) {
    facts[file] = sourceFacts(file, readFileSync(join(root,file),'utf8'), (rule,line,end=line) => {
      if (intersects(file,line,end)) findings.push({file,rule,line});
    });
  }
  const configs = [];
  const pending = new Set(files);
  const checked = new Set();
  let identifiers = 0, typed = 0;
  const errors = [];
  const ruleCounts = {};
  const policyFile = join(root,'.github/quality/limits.json');
  const groups = limits?.groups ?? ((base || strict) && existsSync(policyFile)
    ? JSON.parse(readFileSync(policyFile,'utf8')).groups : undefined);
  const deferred = new Map();
  const supplemental = [];
  for (const file of projects) {
    const config = ts.getParsedCommandLineOfConfigFile(join(root,file), {}, {
      ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => errors.push({file,code:d.code}),
    });
    if (!config) continue;
    for (const d of config.errors) errors.push({ file, code: d.code });
    const options = config.options;
    const flags = Object.fromEntries(controls.map(k => [k,options[k] === true]));
    const disabled = strictOptions.filter(k => options[k] === false);
    configs.push({file,flags,roots:config.fileNames.length,noCheck:options.noCheck === true,disabled});
    if ((base || strict || limits) && config.fileNames.length) {
      if (options.noCheck) findings.push({file,rule:'noCheck',line:1});
      if (!flags.strict) findings.push({file,rule:'strict-required',line:1});
      for (const key of disabled) findings.push({file,rule:'disabled-' + key,line:1});
    }
    if (!config.fileNames.length || options.noCheck) continue;
    for (const entry of programs(root,config,groups?.[file])) await checkProgram(entry,false,file);
  }

  // Some projects must ignore ambient library conflicts. Recheck the repository's
  // own declarations with library checks enabled and request diagnostics for those
  // files alone. Do this last so a normal, stricter project always wins.
  async function checkProgram(config, supplement, project) {
    const options = supplement ? {...config.options, skipLibCheck:false} : config.options;
    const program = ts.createProgram({rootNames:config.fileNames,options,projectReferences:config.projectReferences});
    const checker = program.getTypeChecker();
    const subset = [];
    for (const source of program.getSourceFiles()) {
      const name = relative(root, source.fileName).split(sep).join('/');
      if (!Object.hasOwn(facts,name)) continue;
      if (supplement && !declaration(name)) continue;
      if (options.skipLibCheck && declaration(name)) {
        deferred.set(name,config);
        continue;
      }
      if (!supplement || pending.has(name)) {
        // Membership alone is not proof of checking. A tracked source shared by
        // several projects must also compile under each project's own options.
        if (base || strict || limits) {
          for (const d of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)])
            errors.push({file:name,project,code:d.code,line:source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1});
        }
        if (supplement) supplemental.push(name);
      }
      if (!pending.has(name)) continue;
      pending.delete(name);
      checked.add(name);
      subset.push(name);
      const visit = node => {
        if (ts.isIdentifier(node)) {
          identifiers++;
          if (!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any)) typed++;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    if (lint && subset.length) {
      const engine = new ESLint({cwd:root, overrideConfigFile:true, ignore:false, allowInlineConfig:false,
        overrideConfig:policy(root, { programs: [program] })});
      const results = await engine.lintFiles(subset.map(f => join(root,f)));
      if (results.length !== subset.length) throw new Error('Incomplete lint coverage');
      for (const result of results) {
        const name = relative(root,result.filePath).split(sep).join('/');
        for (const m of result.messages) {
          const rule = m.ruleId ?? 'parser';
          ruleCounts[rule] = (ruleCounts[rule] ?? 0) + 1;
          if (!m.ruleId || m.fatal || intersects(name,m.line,m.endLine ?? m.line))
            findings.push({file:name,rule,line:m.line ?? 0});
        }
      }
    }
  }
  if (strict || base || limits) {
    for (const [file,config] of deferred) if (pending.has(file))
      await checkProgram(config,true,relative(root,config.options.configFilePath));
  }
  const deno = [];
  if (limits?.deno === true) {
    const dir = 'supabase/functions';
    const targets = files.filter(file => file.startsWith(dir + '/'));
    if (!targets.length || !paths.includes(dir + '/deno.lock')) throw new Error('Deno inputs are missing');
    execFileSync('deno',['check','--frozen',...targets.map(name => './' + name.slice(dir.length + 1))],
      {cwd:join(root,dir),stdio:['ignore','ignore','inherit']});
    deno.push(...targets);
  }
  for (const file of pending) {
    if (deno.includes(file)) {
      const source = ts.createSourceFile(file,readFileSync(join(root,file),'utf8'),ts.ScriptTarget.Latest,true);
      function visit(node) {
        if (ts.isNonNullExpression(node)) {
          const line = source.getLineAndCharacterOfPosition(node.end - 1).line + 1;
          if (intersects(file,line,line)) findings.push({file,rule:'nonNull',line});
        }
        ts.forEachChild(node,visit);
      }
      visit(source);
      continue;
    }
    if (strict || (changed.get(file)?.length ?? 0) > 0) findings.push({file,rule:'outside-project',line:1});
  }
  const totals = {};
  for (const metrics of Object.values(facts)) for (const [key,count] of Object.entries(metrics))
    totals[key] = (totals[key] ?? 0) + count;
  const result = {schema:1, head, base:base ?? null, typescript:ts.version, lint, mode:strict?'all':base?'diff':'inventory',
    files:files.length, checked:checked.size, uncovered:[...pending], supplemental, deno, identifiers, typed,
    typeCoverage:identifiers ? typed/identifiers : null, totals, configs, errors, ruleCounts, findings};
  if (limits) {
    findings.push(...enforce(result, limits));
    const path = '.github/quality/limits.json';
    if (base && git(root,'ls-tree','-z',base,'--',path)) {
      const previous = JSON.parse(git(root,'show',base + ':' + path));
      if (previous.deno === true && limits.deno !== true) findings.push({file:path,rule:'deno-removed',line:1});
      for (const finding of enforce(result,previous,{checkForNew:false})) {
        if (!findings.some(f => f.file === finding.file && f.rule === finding.rule)) findings.push(finding);
      }
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const [root, mode, base] = args;
  if (!root || !['inventory','diff','all','ci'].includes(mode) || (['diff','ci'].includes(mode) ? args.length !== 3 : args.length !== 2))
    throw new Error('Usage: node guard.mjs ROOT inventory|all|diff|ci [BASE_SHA]');
  const limits = mode === 'ci' ? JSON.parse(readFileSync(join(root,'.github/quality/limits.json'),'utf8')) : undefined;
  if (mode === 'ci' && !limits) throw new Error('Missing limits');
  const result = await inspect(root, {base, strict:mode==='all', limits});
  process.stdout.write(JSON.stringify(result,null,2) + '\n');
  if (result.errors.length || result.findings.length) process.exitCode = 1;
}
