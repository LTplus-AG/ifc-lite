/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyTscOutput } from './lib/unused-locals-classify.mjs';
import { assertCompleteTscRun, runUnusedLocals, tscRunDetails } from './lib/unused-locals-run.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('runUnusedLocals invokes native TS7 (not Node-hosted TS6) and catches TS6133/TS6192 unused locals', () => {
  withTempDir('ifclite-unused-locals-ts7-', (root) => {
    const srcDir = join(root, 'src');
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        skipLibCheck: true,
      },
      include: ['src'],
    }));
    writeFileSync(join(srcDir, 'helper.ts'), 'export const helperA = 1;\nexport const helperB = 2;\n');
    writeFileSync(join(srcDir, 'index.ts'), [
      "import { helperA, helperB } from './helper';",
      'export function run(): number {',
      '  const unusedLocal = 42;',
      '  return 1;',
      '}',
      '',
    ].join('\n'));

    // A preload probe in NODE_OPTIONS only executes if runUnusedLocals spawns
    // Node (TS6); native TS7 is a Go binary and never invokes Node.
    const marker = join(root, 'node-invoked');
    const probe = join(root, 'node-probe.cjs');
    writeFileSync(probe, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'node');\n`);

    const prevNodeOptions = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = prevNodeOptions ? `${prevNodeOptions} --require=${probe}` : `--require=${probe}`;
    let run;
    let cleanRun;
    try {
      run = runUnusedLocals('tsconfig.json', root);
      writeFileSync(join(srcDir, 'index.ts'), [
        "import { helperA, helperB } from './helper';",
        'export function run(): number {',
        '  return helperA + helperB;',
        '}',
        '',
      ].join('\n'));
      cleanRun = runUnusedLocals('tsconfig.json', root);
    } finally {
      if (prevNodeOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = prevNodeOptions;
    }

    assertCompleteTscRun(run);
    assert.equal(
      existsSync(marker),
      false,
      'runUnusedLocals must invoke the native TS7 binary directly, not Node-hosted TS6',
    );
    assert.notEqual(run.status, 0, `expected unused-locals diagnostics\n${tscRunDetails(run)}`);
    const output = `${run.stdout}${run.stderr}`;
    assert.match(output, /error TS6133:/);
    assert.match(output, /error TS6192:/);
    assert.deepEqual(classifyTscOutput(output), { kind: 'violations', count: 2 });

    assertCompleteTscRun(cleanRun);
    assert.equal(cleanRun.status, 0, `clean fixture must pass\n${tscRunDetails(cleanRun)}`);
  });
});

test('check-unused-locals discovers workspace packages from pnpm-workspace.yaml without spawning pnpm', () => {
  withTempDir('ifclite-unused-locals-discover-', (root) => {
    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });
    const marker = join(root, 'pnpm-invoked');
    const fakePnpm = join(binDir, 'pnpm');
    writeFileSync(fakePnpm, `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\nexit 99\n`);
    chmodSync(fakePnpm, 0o755);

    const run = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/check-unused-locals.mjs'), '--list-packages'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}` },
    });

    assert.equal(
      existsSync(marker),
      false,
      'check-unused-locals must discover workspace packages directly instead of spawning pnpm',
    );
    assert.equal(run.status, 0, `expected --list-packages to exit 0\nstdout: ${run.stdout}\nstderr: ${run.stderr}`);
    const discovered = JSON.parse(run.stdout);
    const baseline = JSON.parse(readFileSync(join(REPO_ROOT, 'scripts/unused-locals-baseline.json'), 'utf8'));
    assert.deepEqual(discovered, Object.keys(baseline).sort());
  });
});

test('check-unused-locals rejects unsupported pnpm-workspace.yaml glob syntax instead of silently skipping packages', () => {
  for (const badGlob of ['tools/{one,two}', 'tools/?', 'tools/[ab]', 'tools/+(a|b)', 'packages/**', 'tools/?/*']) {
    withTempDir('ifclite-unused-locals-badglob-', (root) => {
      const binDir = join(root, 'bin');
      mkdirSync(binDir, { recursive: true });
      const fakePnpm = join(binDir, 'pnpm');
      writeFileSync(fakePnpm, '#!/bin/sh\necho unexpected-pnpm >&2\nexit 99\n');
      chmodSync(fakePnpm, 0o755);

      mkdirSync(join(root, 'packages', 'ok'), { recursive: true });
      writeFileSync(join(root, 'packages', 'ok', 'package.json'), '{"name":"ok"}\n');
      writeFileSync(join(root, 'packages', 'ok', 'tsconfig.json'), '{}\n');
      writeFileSync(join(root, 'pnpm-workspace.yaml'), `packages:\n  - "packages/*"\n  - "${badGlob}"\n`);

      const run = spawnSync(
        process.execPath,
        [join(REPO_ROOT, 'scripts/check-unused-locals.mjs'), '--list-packages', '--root', root],
        {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}` },
        },
      );

      assert.notEqual(run.status, 0, `expected ${badGlob} to fail closed`);
      assert.match(
        `${run.stdout}${run.stderr}`,
        /unsupported pnpm-workspace\.yaml glob/,
        `expected unsupported-glob error for ${badGlob}, got:\n${run.stdout}${run.stderr}`,
      );
    });
  }
});
