#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression test for check-lint-ran.mjs:
 *  - preserving complete output on a pipe (no `process.exit()` truncation),
 *  - invoking the workspace `node_modules/.bin/oxlint` directly (no `pnpm`
 *    subprocess overhead),
 *  - single-pass `--with-ratchets` mode enforcing both lint-ran and
 *    lint-ratchets invariants from one pass over `TARGETS`,
 *  - failing on unused `eslint-disable` / `oxlint-disable` directives.
 *
 * Run: node --test scripts/check-lint-ran.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Import the gate's TARGETS as DATA (exact exports `main` carries so the revert
 * oracle can always load this file against base).
 */
const { TARGETS, oxlintArgs } = await import('./check-lint-ran.mjs');
const TARGET_COUNT = TARGETS.length;
assert.ok(TARGET_COUNT > 0, 'could not read TARGETS out of check-lint-ran.mjs — this test is now blind');

const MIN_TARGETS = 4;
assert.ok(
  TARGET_COUNT >= MIN_TARGETS,
  `check-lint-ran.mjs has ${TARGET_COUNT} lint targets, expected at least ${MIN_TARGETS} — ` +
    'a target was removed, so its directory is now linted by nobody',
);

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'check-lint-ran.mjs');
const ROOT = join(HERE, '..');

/** One diagnostic line per source finding, repeated until the output is far
 *  past any pipe buffer (~64KiB on Linux and macOS). 40k lines per target is
 *  ~3MiB, the order of magnitude a failing oxlint run over this repo produces. */
const LINES_PER_TARGET = 40_000;
const TAIL_MARKER = 'LAST-DIAGNOSTIC-LINE';

function writeExecutable(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
  chmodSync(path, 0o755);
}

/**
 * A stand-in workspace with a fake oxlint shim installed both at
 * `node_modules/.bin/oxlint` and as `bin/pnpm` (so the pipe regression tests
 * exercise the gate regardless of how it launches oxlint).
 */
function makeFakeOxlint(status) {
  const dir = mkdtempSync(join(tmpdir(), 'check-lint-ran-'));
  const bin = join(dir, 'bin');
  copyFileSync(join(ROOT, 'pnpm-workspace.yaml'), join(dir, 'pnpm-workspace.yaml'));
  const shimSource = `#!/usr/bin/env node
const fs = require('node:fs');
const target = process.argv[process.argv.length - 1];
let out = '';
for (let i = 0; i < ${LINES_PER_TARGET}; i++) {
  out += '  x eslint(no-control-regex): Unexpected control character ' + target + ' ' + i + '\\n';
}
out += '${TAIL_MARKER} ' + target + '\\n';
out += 'Finished in 120ms on 2000 files with 300 rules using 8 threads.\\n';
fs.writeSync(1, out);
process.exitCode = ${status};
`;
  writeExecutable(join(dir, 'node_modules', '.bin', 'oxlint'), shimSource);
  writeExecutable(join(bin, 'pnpm'), shimSource);
  return { dir, bin };
}

/** Create a synthetic repo tree for testing `--with-ratchets` single-pass mode. */
function makeUnifiedTree({ oxlintScript, baselines = {}, viewerEffects = 1 }) {
  const dir = mkdtempSync(join(tmpdir(), 'check-lint-unified-'));
  const bin = join(dir, 'bin');
  copyFileSync(join(ROOT, 'pnpm-workspace.yaml'), join(dir, 'pnpm-workspace.yaml'));
  writeFileSync(join(dir, '.oxlintrc.json'), '{}\n', 'utf8');
  for (const { dir: targetDir } of TARGETS) mkdirSync(join(dir, targetDir), { recursive: true });
  mkdirSync(join(dir, 'apps', 'viewer', 'src'), { recursive: true });
  const effectLines = '  useEffect(() => { console.log(a); }, [a]);\n'.repeat(viewerEffects);
  writeFileSync(
    join(dir, 'apps', 'viewer', 'src', 'Panel.tsx'),
    `import { useEffect } from 'react';\nexport function P({ a }: { a: number }) {\n${effectLines}  return null;\n}\n`,
    'utf8',
  );
  const defaultBaselines = {
    'jsx-a11y-baseline.json': {},
    'exhaustive-deps-baseline.json': {},
    'set-state-in-effect-baseline.json': {},
    'viewer-use-effect-baseline.json': { 'apps/viewer/src': 1 },
    ...baselines,
  };
  for (const [name, data] of Object.entries(defaultBaselines)) {
    writeFileSync(join(dir, 'scripts', name), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  }
  writeExecutable(join(dir, 'node_modules', '.bin', 'oxlint'), oxlintScript);
  // Trap `pnpm` on PATH so any accidental `pnpm exec` subprocess fails loudly.
  writeExecutable(
    join(bin, 'pnpm'),
    `#!/usr/bin/env node\nconsole.error('UNEXPECTED_PNPM_INVOCATION');\nprocess.exit(99);\n`,
  );
  return { dir, bin };
}

/** Run the gate with its stdout on a PIPE (spawnSync captures through one). */
function runGate(cwd, binDir, args = []) {
  return spawnSync(process.execPath, [GATE, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
  });
}

test('a failing lint keeps its whole output when stdout is a pipe', () => {
  const { dir, bin } = makeFakeOxlint(1);
  try {
    const run = runGate(dir, bin);
    const stdout = run.stdout ?? '';

    assert.equal(run.status, 1, `expected exit 1, got ${run.status}\n${run.stderr}`);

    const summaries = stdout.match(/Finished in [^\n]*? on [\d,]+ files with \d+ rules/g) ?? [];
    assert.equal(summaries.length, TARGET_COUNT, `expected ${TARGET_COUNT} oxlint summaries, got ${summaries.length}`);

    const markers = stdout.match(new RegExp(TAIL_MARKER, 'g')) ?? [];
    assert.equal(markers.length, TARGET_COUNT, `expected ${TARGET_COUNT} tail markers, got ${markers.length}`);

    const diagnostics = stdout.match(/eslint\(no-control-regex\)/g) ?? [];
    assert.equal(diagnostics.length, LINES_PER_TARGET * TARGET_COUNT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a clean lint still reports its own summary line through a pipe', () => {
  const { dir, bin } = makeFakeOxlint(0);
  try {
    const run = runGate(dir, bin);
    assert.equal(run.status, 0, `expected exit 0, got ${run.status}\n${run.stderr}`);
    assert.match(
      run.stdout,
      new RegExp(
        `lint: ${(2000 * TARGET_COUNT).toLocaleString()} files across ${TARGET_COUNT} targets ` +
          '\\(\\d+ workspace globs, all covered\\), 300 rules, no errors\\.',
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('standalone check-lint-ran invokes workspace oxlint directly without spawning pnpm', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-lint-direct-'));
  const bin = join(dir, 'bin');
  try {
    copyFileSync(join(ROOT, 'pnpm-workspace.yaml'), join(dir, 'pnpm-workspace.yaml'));
    writeExecutable(
      join(dir, 'node_modules', '.bin', 'oxlint'),
      `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeSync(1, 'Finished in 10ms on 2000 files with 161 rules using 4 threads.\\n');
`,
    );
    writeExecutable(
      join(bin, 'pnpm'),
      `#!/usr/bin/env node\nconsole.error('UNEXPECTED_PNPM_INVOCATION');\nprocess.exit(99);\n`,
    );
    const run = runGate(dir, bin);
    assert.equal(run.status, 0, `expected exit 0 without calling pnpm, got ${run.status}\n${run.stderr}`);
    assert.doesNotMatch(run.stderr, /UNEXPECTED_PNPM_INVOCATION/);
    assert.match(run.stdout, new RegExp(`lint: ${(2000 * TARGET_COUNT).toLocaleString()} files across ${TARGET_COUNT} targets`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--with-ratchets runs one single oxlint pass over TARGETS without spawning pnpm', () => {
  const invocationsFile = join(tmpdir(), `oxlint-invocations-${process.pid}-${Date.now()}.log`);
  const { dir, bin } = makeUnifiedTree({
    oxlintScript: `#!/usr/bin/env node
const fs = require('node:fs');
const target = process.argv[process.argv.length - 1];
fs.appendFileSync(${JSON.stringify(invocationsFile)}, target + '\\n');
fs.writeSync(1, JSON.stringify({
  diagnostics: [],
  number_of_files: 2000,
  number_of_rules: 161,
  threads_count: 4,
  start_time: 0.05,
}));
`,
  });
  try {
    const run = runGate(dir, bin, ['--with-ratchets']);
    assert.equal(run.status, 0, `expected exit 0, got ${run.status}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    assert.doesNotMatch(run.stderr, /UNEXPECTED_PNPM_INVOCATION/);
    const invoked = readFileSync(invocationsFile, 'utf8').trim().split('\n').sort();
    assert.deepEqual(invoked, TARGETS.map((t) => t.dir).sort(), 'oxlint must run exactly once per target');
    assert.match(run.stdout, new RegExp(`check-lint-ratchets: OK \\(${2000 * TARGET_COUNT} file\\(s\\) linted\\)`));
    assert.match(
      run.stdout,
      new RegExp(`lint: ${(2000 * TARGET_COUNT).toLocaleString()} files across ${TARGET_COUNT} targets`),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(invocationsFile, { force: true });
  }
});

test('--with-ratchets fails on error diagnostics and drains large output through a pipe', () => {
  const { dir, bin } = makeUnifiedTree({
    oxlintScript: `#!/usr/bin/env node
const fs = require('node:fs');
const target = process.argv[process.argv.length - 1];
const diagnostics = [];
for (let i = 0; i < 5000; i++) {
  diagnostics.push({
    code: 'eslint(no-control-regex)',
    severity: 'error',
    message: 'Unexpected control character ' + target + ' ' + i,
    filename: target + '/file.ts',
    labels: [{ span: { line: i + 1, column: 1 } }],
  });
}
diagnostics.push({
  severity: 'error',
  message: 'Unused eslint-disable directive ${TAIL_MARKER} ' + target,
  filename: target + '/file.ts',
  labels: [{ span: { line: 9999, column: 1 } }],
});
fs.writeSync(1, JSON.stringify({
  diagnostics,
  number_of_files: 2000,
  number_of_rules: 161,
  threads_count: 4,
  start_time: 0.05,
}));
process.exitCode = 1;
`,
  });
  try {
    const run = runGate(dir, bin, ['--with-ratchets']);
    assert.equal(run.status, 1, `expected exit 1, got ${run.status}\n${run.stderr}`);
    const summaries = run.stdout.match(/Finished in [^\n]*? on [\d,]+ files with \d+ rules/g) ?? [];
    assert.equal(summaries.length, TARGET_COUNT);
    const markers = run.stdout.match(new RegExp(TAIL_MARKER, 'g')) ?? [];
    assert.equal(markers.length, TARGET_COUNT);
    const errors = run.stdout.match(/eslint\(no-control-regex\)/g) ?? [];
    assert.equal(errors.length, 5000 * TARGET_COUNT);
    assert.match(run.stdout, /Unused eslint-disable directive/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--with-ratchets fails on a ratchet rise from the same single oxlint pass', () => {
  const { dir, bin } = makeUnifiedTree({
    oxlintScript: `#!/usr/bin/env node
const fs = require('node:fs');
const target = process.argv[process.argv.length - 1];
const diagnostics = target === 'apps'
  ? [{
      code: 'jsx-a11y(click-events-have-key-events)',
      severity: 'warning',
      message: 'Clickable div must have keyboard listener',
      filename: 'apps/ui/Widget.tsx',
      labels: [{ span: { line: 3, column: 5 } }],
    }]
  : [];
fs.writeSync(1, JSON.stringify({
  diagnostics,
  number_of_files: 2000,
  number_of_rules: 161,
  threads_count: 4,
  start_time: 0.05,
}));
`,
  });
  try {
    const run = runGate(dir, bin, ['--with-ratchets']);
    assert.equal(run.status, 1, `expected exit 1 on ratchet rise, got ${run.status}\n${run.stdout}`);
    assert.match(run.stderr, /jsx-a11y warnings increased/);
    assert.match(run.stderr, /apps\/ui\/Widget\.tsx: 1 \(baseline 0, \+1\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--with-ratchets fails when a target shrinks past its file-count floor', () => {
  const { dir, bin } = makeUnifiedTree({
    oxlintScript: `#!/usr/bin/env node
const fs = require('node:fs');
const target = process.argv[process.argv.length - 1];
fs.writeSync(1, JSON.stringify({
  diagnostics: [],
  number_of_files: target === 'examples' ? 5 : 2000,
  number_of_rules: 161,
  threads_count: 4,
  start_time: 0.05,
}));
`,
  });
  try {
    const run = runGate(dir, bin, ['--with-ratchets']);
    assert.equal(run.status, 1, `expected exit 1 on floor breach, got ${run.status}`);
    assert.match(run.stderr, /examples: 5 files \(expected at least 15\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The unused-directive gate, against REAL oxlint on a scratch fixture (a shim
 * cannot say whether oxlint reports a directive as dead). Same arguments the
 * gate passes, via `oxlintArgs`. `no-eval` is enabled by `.oxlintrc.json`, so
 * the directive over `eval` suppresses a real finding; the one over a plain
 * constant suppresses nothing.
 */
function lintFixture(source) {
  const dir = mkdtempSync(join(tmpdir(), 'check-lint-ran-fixture-'));
  try {
    const file = join(dir, 'fixture.ts');
    writeFileSync(file, source, 'utf8');
    return spawnSync('pnpm', oxlintArgs(file), { cwd: ROOT, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a directive that suppresses nothing fails the lint', () => {
  for (const tool of ['eslint', 'oxlint']) {
    const run = lintFixture(`// ${tool}-disable-next-line no-eval\nexport const a = 1;\n`);
    assert.notEqual(run.status, 0, `${tool}-disable on a clean line must fail\n${run.stdout}${run.stderr}`);
    assert.match(run.stdout, new RegExp(`Unused ${tool}-disable directive`));
  }
});

test('a directive that suppresses a real finding still passes', () => {
  const run = lintFixture('// eslint-disable-next-line no-eval\neval("1");\n');
  assert.equal(run.status, 0, `a live directive must not fail\n${run.stdout}${run.stderr}`);
});

test('standalone and --with-ratchets work in a checkout path containing spaces (and prefer JS entry without shell)', () => {
  const outer = mkdtempSync(join(tmpdir(), 'check lint spaces '));
  const dir = join(outer, 'work tree checkout');
  const bin = join(outer, 'bin');
  try {
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(ROOT, 'pnpm-workspace.yaml'), join(dir, 'pnpm-workspace.yaml'));
    writeFileSync(join(dir, '.oxlintrc.json'), '{}\n', 'utf8');
    for (const { dir: targetDir } of TARGETS) mkdirSync(join(dir, targetDir), { recursive: true });
    mkdirSync(join(dir, 'apps', 'viewer', 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'apps', 'viewer', 'src', 'Panel.tsx'),
      `import { useEffect } from 'react';\nexport function P({ a }: { a: number }) {\n  useEffect(() => { console.log(a); }, [a]);\n  return null;\n}\n`,
      'utf8',
    );
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    for (const [name, data] of Object.entries({
      'jsx-a11y-baseline.json': {},
      'exhaustive-deps-baseline.json': {},
      'set-state-in-effect-baseline.json': {},
      'viewer-use-effect-baseline.json': { 'apps/viewer/src': 1 },
    })) {
      writeFileSync(join(dir, 'scripts', name), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    }

    // Install fake package JS entrypoint at node_modules/oxlint/bin/oxlint (the real pnpm layout)
    // and assert --config receives the intact path with spaces intact.
    writeExecutable(
      join(dir, 'node_modules', 'oxlint', 'bin', 'oxlint'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const cfgIdx = args.indexOf('--config');
const cfg = cfgIdx >= 0 ? args[cfgIdx + 1] : '';
if (args.includes('json')) {
  if (!cfg.includes('work tree checkout')) {
    console.error('CONFIG_PATH_SPLIT: ' + cfg);
    process.exit(2);
  }
  fs.writeSync(1, JSON.stringify({
    diagnostics: [],
    number_of_files: 2000,
    number_of_rules: 161,
    threads_count: 4,
    start_time: 0.02,
  }));
} else {
  fs.writeSync(1, 'Finished in 10ms on 2000 files with 161 rules using 4 threads.\\n');
}
`,
    );
    writeExecutable(
      join(bin, 'pnpm'),
      `#!/usr/bin/env node\nconsole.error('UNEXPECTED_PNPM_INVOCATION');\nprocess.exit(99);\n`,
    );

    const standalone = runGate(dir, bin);
    assert.equal(standalone.status, 0, `standalone in spaced path failed:\n${standalone.stdout}\n${standalone.stderr}`);
    assert.doesNotMatch(standalone.stderr, /UNEXPECTED_PNPM_INVOCATION/);

    const unified = runGate(dir, bin, ['--with-ratchets']);
    assert.equal(unified.status, 0, `--with-ratchets in spaced path failed:\n${unified.stdout}\n${unified.stderr}`);
    assert.doesNotMatch(unified.stderr, /UNEXPECTED_PNPM_INVOCATION|CONFIG_PATH_SPLIT/);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});
