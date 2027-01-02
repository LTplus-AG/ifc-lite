/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as packed from './consumer/packed-packages.mjs';

function withCommandFixture(action) {
  const root = mkdtempSync(join(tmpdir(), 'ifclite-packed-required-'));
  try {
    mkdirSync(join(root, 'scripts/consumer'), { recursive: true });
    // Execute the real command/helper; assertions inspect runtime output.
    for (const path of ['check-packed-workflows.mjs', 'consumer/packed-packages.mjs']) {
      copyFileSync(new URL(path, import.meta.url), join(root, 'scripts', path));
    }
    action(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const invoke = (root, script, env = process.env) => spawnSync(process.execPath, [join(root, script)], {
  cwd: root, env, encoding: 'utf8', timeout: 10000,
});

test('packed command refuses a missing committed wall even with an optional fixture present (PR #7648)', () => {
  withCommandFixture(root => {
    const optional = join(root, 'tests/models/ara3d/AC20-FZK-Haus.ifc');
    mkdirSync(join(root, 'tests/models/ara3d'), { recursive: true });
    // Its existence is the condition under test; its bytes must never be read.
    writeFileSync(optional, 'optional fixture placeholder');
    const result = invoke(root, 'scripts/check-packed-workflows.mjs');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Required committed fixture .*hello-wall\.ifc is missing/);
    assert.equal(result.stdout, '');
  });
});

test('#16104 CI refuses a missing five-door fixture', () => {
  withCommandFixture(root => {
    mkdirSync(join(root, 'apps/viewer/public/samples'), { recursive: true });
    writeFileSync(join(root, 'apps/viewer/public/samples/hello-wall.ifc'), 'present');
    const result = invoke(root, 'scripts/check-packed-workflows.mjs', { ...process.env, CI: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Required CI fixture .*AC20-FZK-Haus\.ifc is missing/);
  });
});

for (const fixture of [
  { label: 'runtime', name: '@fixture/unbuilt', built: [], missing: 'dist/index.js', remedy: /Run pnpm build/ },
  { label: 'declaration', name: '@fixture/unbuilt', built: ['dist/index.js'], missing: 'dist/index.d.ts', remedy: /Run pnpm build/ },
  { label: 'WASM', name: '@ifc-lite/wasm', built: ['dist/index.js', 'dist/index.d.ts'], missing: 'pkg/ifc-lite_bg.wasm', remedy: /pnpm build:wasm:fetch/ },
]) {
  test(`packing names a missing ${fixture.label} entry and its build remedy before writing tarballs (PR #7648)`, () => {
    withCommandFixture(root => {
      const pkg = join(root, 'packages/unbuilt');
      mkdirSync(pkg, { recursive: true });
      mkdirSync(join(root, 'tarballs'));
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: fixture.name, version: '1.0.0', type: 'module',
        main: './dist/index.js', types: './dist/index.d.ts', files: ['dist', 'pkg'],
        exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          ...(fixture.label === 'WASM' ? { './ifc-lite_bg.wasm': './pkg/ifc-lite_bg.wasm' } : {}) } }));
      for (const file of fixture.built) {
        mkdirSync(join(pkg, 'dist'), { recursive: true });
        writeFileSync(join(pkg, file), 'export {};\n');
      }
      writeFileSync(join(root, 'pack.mjs'), `import { packClosure } from './scripts/consumer/packed-packages.mjs';
packClosure(process.cwd(), ${JSON.stringify(join(root, 'tarballs'))}, [${JSON.stringify(fixture.name)}]);\n`);
      const result = invoke(root, 'pack.mjs');
      assert.notEqual(result.status, 0, result.stderr);
      assert.match(result.stderr, /Missing built entry point/);
      assert.ok(result.stderr.includes(fixture.name));
      assert.ok(result.stderr.includes(fixture.missing));
      assert.match(result.stderr, fixture.remedy);
      assert.deepEqual(readdirSync(join(root, 'tarballs')), []);
    });
  });
}

// Node guards already runs the full pnpm test:packed command, including
// the installed SDK checks. Do not launch Chromium again in scripts-tests.
// Exercise the real check-packed-workflows.mjs CLI entry point (present on main)
// with stubbed pack/install commands so the revert oracle observes receipt
// validation without importing helpers absent on main.
test('#16104 the packed command rejects a bundle-only, partial or failed browser run', () => {
  withCommandFixture(root => {
    mkdirSync(join(root, 'apps/viewer/public/samples'), { recursive: true });
    writeFileSync(join(root, 'apps/viewer/public/samples/hello-wall.ifc'), 'present');
    mkdirSync(join(root, 'tests/models/ara3d'), { recursive: true });
    writeFileSync(join(root, 'tests/models/ara3d/AC20-FZK-Haus.ifc'), 'present');
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      devDependencies: { typescript: '5.0.0', '@types/node': '22.0.0' },
      pnpm: { overrides: { vite: '8.0.0' } },
    }));
    for (const [dir, name, deps] of [
      ['sdk', '@ifc-lite/sdk', { '@ifc-lite/wasm': 'workspace:^' }],
      ['parser', '@ifc-lite/parser', {}],
      ['geometry', '@ifc-lite/geometry', { '@ifc-lite/wasm': 'workspace:^' }],
      ['renderer', '@ifc-lite/renderer', {}],
      ['drawing-2d', '@ifc-lite/drawing-2d', {}],
      ['ids', '@ifc-lite/ids', {}],
      ['wasm', '@ifc-lite/wasm', {}],
    ]) {
      const pkg = join(root, 'packages', dir);
      mkdirSync(join(pkg, 'dist'), { recursive: true });
      writeFileSync(join(pkg, 'dist/index.js'), 'export {};\n');
      writeFileSync(join(pkg, 'dist/index.d.ts'), 'export {};\n');
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({
        name, version: '1.0.0', type: 'module', main: './dist/index.js', types: './dist/index.d.ts', dependencies: deps,
      }));
    }
    writeFileSync(join(root, 'scripts/consumer/packed-workflow.mjs'),
      "process.stdout.write(JSON.stringify({ type: process.argv[3], count: Number(process.argv[4]), meshes: 1 }) + '\\n');\n");
    writeFileSync(join(root, 'scripts/consumer/packed-types.mts'), 'export {};\n');
    writeFileSync(join(root, 'scripts/consumer/packed-renderer-types.mts'), 'export {};\n');
    writeFileSync(join(root, 'scripts/consumer/packed-browser.mjs'),
      "process.stdout.write(process.env.TEST_BROWSER_RECEIPT + '\\n');\n");
    mkdirSync(join(root, 'scripts/bundlers'), { recursive: true });
    writeFileSync(join(root, 'scripts/bundlers/check.mjs'),
      "import { appendFileSync } from 'node:fs';\nif (process.env.TEST_TRACE_LOG) appendFileSync(process.env.TEST_TRACE_LOG, JSON.stringify({ kind: 'bundlers', consumer: process.argv[2] }) + '\\n');\n");
    writeFileSync(join(root, 'fake-pnpm.cjs'), '');
    const preload = join(root, 'stub-pack-install.mjs');
    writeFileSync(preload, `import childProcess from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

const originalSpawnSync = childProcess.spawnSync;
childProcess.spawnSync = function patchedSpawnSync(command, args = [], options = {}) {
  const list = Array.isArray(args) ? args : [];
  const outIndex = list.indexOf('--out');
  if (list.includes('pack') && outIndex !== -1 && list[outIndex + 1]) {
    writeFileSync(list[outIndex + 1], '');
    return { status: 0, stdout: '', stderr: '' };
  }
  if (list.includes('install') && list.includes('--ignore-scripts')) {
    const manifest = JSON.parse(readFileSync(join(options.cwd, 'package.json'), 'utf8'));
    if (process.env.TEST_TRACE_LOG) {
      appendFileSync(process.env.TEST_TRACE_LOG, JSON.stringify({ kind: 'install', devDependencies: manifest.devDependencies }) + '\\n');
    }
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      const dir = join(options.cwd, 'node_modules', ...name.split('/'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    }
    for (const compiler of ['typescript', 'typescript-5']) {
      const tscDir = join(options.cwd, 'node_modules', compiler, 'bin');
      mkdirSync(tscDir, { recursive: true });
      writeFileSync(join(tscDir, 'tsc'), \`import { appendFileSync, readFileSync } from 'node:fs';
if (process.env.TEST_TRACE_LOG) {
  const project = process.argv[process.argv.indexOf('--project') + 1];
  appendFileSync(process.env.TEST_TRACE_LOG, JSON.stringify({
    kind: 'tsc', compiler: \${JSON.stringify(compiler)}, project, tsconfig: JSON.parse(readFileSync(project, 'utf8')),
  }) + '\\\\n');
}
\`);
    }
    return { status: 0, stdout: '', stderr: '' };
  }
  return originalSpawnSync.call(this, command, args, options);
};
syncBuiltinESMExports();
`);
    const runWithReceipt = (receipt, traceLog) => spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, join(root, 'scripts/check-packed-workflows.mjs')],
      {
        cwd: root,
        env: {
          ...process.env,
          npm_execpath: join(root, 'fake-pnpm.cjs'),
          TEST_BROWSER_RECEIPT: JSON.stringify(receipt),
          ...(traceLog ? { TEST_TRACE_LOG: traceLog } : {}),
        },
        encoding: 'utf8',
        timeout: 15000,
      },
    );

    const bundleOnly = runWithReceipt({ files: ['geometry.worker.js', 'geometry.wasm'] });
    assert.notEqual(bundleOnly.status, 0, 'bundle-only browser receipt must fail');
    assert.match(bundleOnly.stderr, /Missing Chromium/);

    const partial = runWithReceipt({ chromium: 'test', controls: { packed: 1 }, cases: [] });
    assert.notEqual(partial.status, 0, 'incomplete browser receipt must fail');
    assert.match(partial.stderr, /Incomplete published example/);

    const failed = runWithReceipt({
      chromium: 'test',
      controls: { packed: 1 },
      cases: [{ example: 'index', model: 'doors', passed: false }],
    });
    assert.notEqual(failed.status, 0, 'failed browser case must fail');
    assert.match(failed.stderr, /index\/doors failed/);

    const traceLog = join(root, 'complete-trace.jsonl');
    const complete = runWithReceipt({
      chromium: 'test',
      controls: { packed: 1 },
      cases: [
        ...['mainThread', 'streamGuide']
          .flatMap(example => ['doors', 'tiny', 'catalogue'].map(model => ({ example, model, passed: true }))),
        ...['index', 'streaming', 'quickstart', 'renderer']
          .flatMap(example => ['doors', 'tiny'].map(model => ({ example, model, passed: true }))),
        { example: 'typeLibrary', model: 'catalogue', passed: true },
      ],
    }, traceLog);
    assert.equal(complete.status, 0, complete.stderr);
    const report = JSON.parse(complete.stdout);
    assert.ok(report.packageVersions['@ifc-lite/sdk']);
    assert.ok(report.packageVersions['@ifc-lite/wasm']);
    assert.ok(report.packageVersions['@ifc-lite/renderer']);
    assert.ok(report.packageVersions['@ifc-lite/drawing-2d']);
    assert.equal(report.declarationsChecked, true);
    assert.deepEqual(report.rendererDeclarationsChecked, { ts6: true, ts5: true });
    assert.equal(report.receipts.find(receipt => receipt.type === 'IfcWall')?.count, 1);
    assert.equal(report.receipts.find(receipt => receipt.type === 'IfcDoor')?.count, 5);
    const events = readFileSync(traceLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const installEvent = events.find(event => event.kind === 'install');
    assert.equal(installEvent?.devDependencies?.['typescript-5'], 'npm:typescript@^5.9.0');
    assert.equal(installEvent?.devDependencies?.vite7, 'npm:vite@7.3.8');
    const tscRuns = events.filter(event => event.kind === 'tsc');
    assert.deepEqual(
      tscRuns.map(({ compiler, project }) => [compiler, project]),
      [['typescript', 'tsconfig.json'], ['typescript', 'tsconfig.renderer.json'], ['typescript-5', 'tsconfig.renderer.json']],
    );
    for (const rendererRun of tscRuns.slice(1)) {
      assert.deepEqual(rendererRun.tsconfig.files, ['packed-renderer-types.mts']);
      assert.equal(rendererRun.tsconfig.compilerOptions.strict, true);
      assert.equal(rendererRun.tsconfig.compilerOptions.skipLibCheck, false);
      assert.deepEqual(rendererRun.tsconfig.compilerOptions.types, []);
    }
    assert.equal(events.some(event => event.kind === 'bundlers'), true);
  });
});

test('#16104 a stuck child fails with its last diagnostic', () => {
  const child = "process.stderr.write('waiting for WebGPU'); setInterval(() => {}, 5000)";
  assert.throws(() => packed.run(process.execPath, ['-e', child], process.cwd(),
    { timeout: 5000, killSignal: 'SIGKILL' }), /timed out after 5s\nwaiting for WebGPU/);
});

test('#16104 published examples extract cleanly from current docs and parse without duplicate declarations', () => {
  const examplesUrl = new URL('./consumer/published-examples.mjs', import.meta.url);
  assert.ok(existsSync(examplesUrl), 'published-examples.mjs must exist');
  const entryUrl = new URL('./bundlers/entry.mjs', import.meta.url);
  assert.ok(existsSync(entryUrl), 'scripts/bundlers/entry.mjs must exist');
  const dir = mkdtempSync(join(tmpdir(), 'ifclite-published-examples-'));
  try {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `
        import { createRequire } from 'node:module';
        import { existsSync, readFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { prepareExamples } from ${JSON.stringify(examplesUrl.href)};
        const ts = createRequire(${JSON.stringify(import.meta.url)})('typescript');
        const examples = prepareExamples();
        const all = [...examples, 'blank', 'original'];
        const diagnostics = [];
        for (const name of all) {
          const file = join(process.cwd(), 'recipe-' + name + '.ts');
          const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
          const host = ts.createCompilerHost({ target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, noResolve: true, noLib: true });
          const getSourceFile = host.getSourceFile.bind(host);
          host.getSourceFile = (f, l) => (f === file ? sf : getSourceFile(f, l));
          const program = ts.createProgram([file], { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, noResolve: true, noLib: true }, host);
          for (const d of [
            ...program.getSyntacticDiagnostics(sf),
            ...program.getSemanticDiagnostics(sf).filter(x => [2451, 2300, 2403, 2440, 2484].includes(x.code)),
          ]) {
            diagnostics.push({ name, code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, ' ') });
          }
        }
        const entryInfo = ts.preProcessFile(readFileSync(new URL(${JSON.stringify(entryUrl.href)}), 'utf8'), true, true);
        const entryImports = entryInfo.importedFiles.map(i => i.fileName).filter(spec => spec.startsWith('./'));
        const missingEntryImports = entryImports.filter(spec => !existsSync(join(process.cwd(), spec)));
        console.log(JSON.stringify({ examples, diagnostics, entryImports, missingEntryImports }));
      `],
      { cwd: dir, encoding: 'utf8', timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout.trim());
    assert.deepEqual(report.examples, ['index', 'quickstart', 'renderer', 'streaming', 'mainThread', 'streamGuide', 'typeLibrary']);
    assert.deepEqual(report.diagnostics, []);
    assert.ok(report.entryImports.includes('./recipe-index.ts'));
    assert.deepEqual(report.missingEntryImports, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
