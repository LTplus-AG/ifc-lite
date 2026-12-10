#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression test for check-lint-ran.mjs losing its output on a pipe.
 *
 * The defect: the gate buffered oxlint's whole output, `process.stdout.write`
 * it, and then `process.exit(status)`. On a PIPE — which is every CI log —
 * Node's stdout is asynchronous, so the exit tore the process down with most
 * of that write still queued. A run producing 120k lines reached the log as
 * ~1k lines, cut off mid-diagnostic, with no summary line and no error line:
 * nothing in the log said the lint had failed, or why. A real CI lint failure
 * (one `eslint(no-control-regex)` error among 226 warnings) was read off such
 * a log as "pre-existing warnings elsewhere, not ours". It was ours.
 *
 * The same run against a TTY or a regular file kept everything, which is why
 * hand-testing never showed it — so the test drives the script through a pipe
 * specifically, and asserts on the BYTES that arrive, not on the exit code
 * (the exit code was always right; the log was the casualty).
 *
 * Run: node --test scripts/check-lint-ran.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Import the gate's TARGETS as DATA. This test asserted a literal 3 and the
 * literal string "across 3 targets"; adding `examples` turned it red (0 pass /
 * 2 fail) with nothing wrong in the gate, and CI runs it (test.yml:829).
 *
 * The first fix regexed the gate's SOURCE TEXT for the count, which is the
 * practice AGENTS.md:136 bans: it certifies a string exists, so a reformat or
 * a comment edit would decide the result instead of behaviour. Importing the
 * array is the same desync-immunity from the value the gate actually uses.
 */
const { TARGETS, oxlintArgs } = await import('./check-lint-ran.mjs');
const TARGET_COUNT = TARGETS.length;
assert.ok(TARGET_COUNT > 0, 'could not read TARGETS out of check-lint-ran.mjs — this test is now blind');

/**
 * A floor, not a mirror. Deriving the count from the gate makes this test
 * desync-proof, but on its own it also makes it BLIND: delete
 * `{ dir: 'scripts' }` and both the gate and the derived count drop to 3
 * together, the assertions still agree, and ~140 files including this gate go
 * unlinted with the suite green. Measured — that mutation passed 2/2 with the
 * derived count alone, and reds 2/2 with this line.
 *
 * `uncoveredWorkspaceGlobs()` only protects targets that are ALSO workspace
 * globs, so `scripts/` has no other guard. Ratchets up only: adding a target is
 * a deliberate edit here, removing one has to be.
 */
const MIN_TARGETS = 4;
assert.ok(
  TARGET_COUNT >= MIN_TARGETS,
  `check-lint-ran.mjs has ${TARGET_COUNT} lint targets, expected at least ${MIN_TARGETS} — ` +
    'a target was removed, so its directory is now linted by nobody',
);
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'check-lint-ran.mjs');
const ROOT = join(HERE, '..');

/** One diagnostic line per source finding, repeated until the output is far
 *  past any pipe buffer (~64KiB on Linux and macOS). 40k lines per target is
 *  ~3MiB, the order of magnitude a failing oxlint run over this repo produces. */
const LINES_PER_TARGET = 40_000;
const TAIL_MARKER = 'LAST-DIAGNOSTIC-LINE';

/**
 * A stand-in for `pnpm exec oxlint …` that prints a realistically large body,
 * then oxlint's summary line, then exits non-zero the way a lint error does.
 *
 * It writes with `fs.writeSync` rather than `process.stdout.write` on purpose:
 * a shim written the natural way reproduces the very bug under test one level
 * down — its own output is truncated before the gate ever sees it — and the
 * test then passes or fails for the wrong reason.
 */
function makeFakeOxlint(status) {
  const dir = mkdtempSync(join(tmpdir(), 'check-lint-ran-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const shim = join(bin, 'pnpm');
  writeFileSync(
    shim,
    `#!/usr/bin/env node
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
`,
    'utf8',
  );
  chmodSync(shim, 0o755);
  return { dir, bin };
}

/** Run the gate with its stdout on a PIPE (spawnSync captures through one). */
function runGate(binDir) {
  return spawnSync(process.execPath, [GATE], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
  });
}

test('a failing lint keeps its whole output when stdout is a pipe', () => {
  const { dir, bin } = makeFakeOxlint(1);
  try {
    const run = runGate(bin);
    const stdout = run.stdout ?? '';

    // The gate must still fail — the fix must not swallow the status.
    assert.equal(run.status, 1, `expected exit 1, got ${run.status}\n${run.stderr}`);

    // One summary per target. This is what vanished: the truncated log ended
    // roughly 1% in, so a reader saw diagnostics and no verdict.
    const summaries = stdout.match(/Finished in [^\n]*? on [\d,]+ files with \d+ rules/g) ?? [];
    assert.equal(summaries.length, TARGET_COUNT, `expected ${TARGET_COUNT} oxlint summaries, got ${summaries.length}`);

    // And the last line before each summary, so this cannot pass on a log that
    // dropped the middle and happened to keep the tail.
    const markers = stdout.match(new RegExp(TAIL_MARKER, 'g')) ?? [];
    assert.equal(markers.length, TARGET_COUNT, `expected ${TARGET_COUNT} tail markers, got ${markers.length}`);

    // Byte-exact: every diagnostic line of every target arrived. Asserting the
    // count rather than "more than a pipe buffer" keeps the test honest if the
    // output grows or the buffer size differs between platforms.
    const diagnostics = stdout.match(/eslint\(no-control-regex\)/g) ?? [];
    assert.equal(diagnostics.length, LINES_PER_TARGET * TARGET_COUNT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a clean lint still reports its own summary line through a pipe', () => {
  const { dir, bin } = makeFakeOxlint(0);
  try {
    const run = runGate(bin);
    assert.equal(run.status, 0, `expected exit 0, got ${run.status}\n${run.stderr}`);
    // 2,000 files per target from the shim, three targets.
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
