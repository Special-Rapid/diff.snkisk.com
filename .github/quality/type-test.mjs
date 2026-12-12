// Compile assignments against the project's real source without emitting or running it.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, dirname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export function testContract(root, spec) {
  if (!spec || !['project', 'type', 'accept', 'reject'].every(k =>
    typeof spec[k] === 'string' && spec[k].length > 0 && spec[k].length <= 500 && !/[\r\n;]|\/\*|\/\/|@ts-/i.test(spec[k]))) {
    throw new Error('Expected a project, type and two single-line assignments');
  }
  const project = realpathSync(resolve(root, spec.project));
  const path = relative(realpathSync(root), project);
  if (path.startsWith('..' + sep) || isAbsolute(path) || !/tsconfig(?:\.[^/]+)?\.json$/.test(path))
    throw new Error('Expected a local TypeScript project');
  const config = ts.getParsedCommandLineOfConfigFile(project, {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => { throw new Error('Cannot read project'); },
  });
  if (!config || config.errors.length || !config.fileNames.length || !config.options.strict || config.options.noCheck)
    throw new Error('The type test requires an active strict project');
  const options = {...config.options, noEmit: true};
  const host = ts.createCompilerHost(options);
  const name = resolve(dirname(project), '__quality_contract__.ts');
  const code = [
    'type QualityContract = ' + spec.type + ';',
    'const acceptedContract: QualityContract = ' + spec.accept + ';',
    'const rejectedContract: QualityContract = ' + spec.reject + ';',
    'void acceptedContract; void rejectedContract;',
  ].join('\n');
  if (host.fileExists(name)) throw new Error('Reserved type test filename already exists');
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => file === name
    ? ts.createSourceFile(file, code, options.target ?? ts.ScriptTarget.Latest, true)
    : original(file, ...args);
  const program = ts.createProgram({rootNames:[...config.fileNames, name], options, host, projectReferences:config.projectReferences});
  const source = program.getSourceFile(name);
  if (!source || program.getSyntacticDiagnostics(source).length) throw new Error('Invalid contract syntax');
  const diagnostics = program.getSemanticDiagnostics(source);
  const [error] = diagnostics;
  if (diagnostics.length !== 1 || error.code !== 2322 || error.start === undefined ||
      source.getLineAndCharacterOfPosition(error.start).line !== 2) {
    throw new Error('Expected only TS2322 on the rejected assignment, got ' +
      diagnostics.map(d => d.code + '@' + (source.getLineAndCharacterOfPosition(d.start ?? 0).line+1)).join(', '));
  }
  return {project:spec.project, type:spec.type, accepted:true, rejected:2322, compiler:ts.version};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const input = JSON.parse(readFileSync(new URL('./contract.json', import.meta.url), 'utf8'));
  console.log(JSON.stringify(testContract(process.cwd(), input)));
}
