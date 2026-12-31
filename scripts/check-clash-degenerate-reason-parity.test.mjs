#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression harness for scripts/check-clash-degenerate-reason-parity.mjs.
 *
 * A parity gate that silently matches nothing is worse than no gate, so each
 * way it could go false-green is an executable case here: a reason removed from
 * the TS union, a reason added on the Rust side, and either extractor broken so
 * it returns the empty set (the vacuity guard — two empty sets are "equal").
 *
 * Method matches scripts/check-server-bin-targets.test.mjs: mutate a copy of
 * the REAL sources in a temp tree outside the repo, run the UNMODIFIED checker
 * against it via `--root`, and assert exit code plus message. Every edit must
 * change the file it is applied to, so a drifted anchor fails the suite instead
 * of quietly testing nothing.
 *
 * Run: node --test scripts/check-clash-degenerate-reason-parity.test.mjs
 * (wired as a step of the CI node-test job in .github/workflows/test.yml).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kernelReasons, declaredReasons } from './check-clash-degenerate-reason-parity.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPTS, '..');
const CHECKER = join(SCRIPTS, 'check-clash-degenerate-reason-parity.mjs');

const RUST_REL = 'rust/wasm-bindings/src/api/clash_solid.rs';
const TS_REL = 'apps/viewer/src/lib/clash/intersection-solid.ts';

/**
 * Copies the real sources to a temp dir, applies the given edits there, and
 * runs the checker on the result. An edit that changes nothing fails the test:
 * its anchor has drifted, and the case would otherwise test nothing.
 */
function runOn({ rust, ts }) {
  const dir = mkdtempSync(join(tmpdir(), 'clash-reason-parity-'));
  try {
    for (const [rel, edit] of [[RUST_REL, rust], [TS_REL, ts]]) {
      const abs = join(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      copyFileSync(join(ROOT, rel), abs);
      if (edit === undefined) continue;
      const before = readFileSync(abs, 'utf8');
      const after = edit(before);
      assert.notEqual(after, before, `mutation anchor drifted, the edit did not change ${rel}`);
      writeFileSync(abs, after);
    }
    const r = spawnSync(process.execPath, [CHECKER, '--root', dir], { encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The edit that swaps the first `anchor` for `replacement`. */
const replaceOnce = (anchor, replacement) => (source) => source.replace(anchor, () => replacement);

test('the unmutated repo passes', () => {
  const { status, out } = runOn({});
  assert.equal(status, 0, out);
  assert.match(out, /check-clash-degenerate-reason-parity: OK/);
});

test('RED when a member is removed from the TS union', () => {
  const ts = replaceOnce("  | 'malformed-operand'\n", '');
  const { status, out } = runOn({ ts });
  assert.equal(status, 1, out);
  assert.match(out, /kernel can emit 'malformed-operand' but ClashSolidDegenerateReason does not declare it/);
});

test('RED when a reason literal is added on the Rust side', () => {
  const rust = replaceOnce(
    'DegenerateReason::NoOverlap => ("no-overlap", 0.0, 0.0),',
    'DegenerateReason::NoOverlap => ("no-overlap", 0.0, 0.0),\n                DegenerateReason::Invented => ("invented-reason", 0.0, 0.0),',
  );
  const { status, out } = runOn({ rust });
  assert.equal(status, 1, out);
  assert.match(out, /kernel can emit 'invented-reason' but ClashSolidDegenerateReason does not declare it/);
});

test('RED when the union declares a reason the kernel cannot emit', () => {
  const ts = replaceOnce("  | 'no-overlap'\n", "  | 'no-overlap'\n  | 'phantom-reason'\n");
  const { status, out } = runOn({ ts });
  assert.equal(status, 1, out);
  assert.match(out, /declares 'phantom-reason' but the kernel can never emit it/);
});

test('RED (vacuity guard) when the Rust extractor finds nothing', () => {
  // Nothing left for either Rust pattern to match: the gate must fail rather
  // than compare an empty set against an empty set and call that parity.
  const { status, out } = runOn({ rust: () => '// no reasons here at all\n' });
  assert.equal(status, 1, out);
  assert.match(out, /no reason strings extracted from/);
});

test('RED (vacuity guard) when the TS extractor finds nothing', () => {
  const { status, out } = runOn({ ts: () => '// the union has been renamed away\n' });
  assert.equal(status, 1, out);
  assert.match(out, /no members extracted from ClashSolidDegenerateReason/);
});

test('RED (vacuity guard) when BOTH extractors find nothing — two empty sets are not parity', () => {
  const { status, out } = runOn({ rust: () => '// nothing\n', ts: () => '// nothing\n' });
  assert.equal(status, 1, out);
  assert.match(out, /no reason strings extracted from/);
  assert.match(out, /no members extracted from ClashSolidDegenerateReason/);
});

test('the vacuity path does NOT print the update-the-union remedy', () => {
  // The remedy is destructive for this class: with the kernel set read as
  // empty, "match exactly, in both directions" means empty the union, which
  // silences the gate and breaks the type the wasm boundary casts to. The
  // header must not blame the union either -- nothing drifted between the two
  // declarations, the gate simply could not read one of them.
  const { status, out } = runOn({ rust: () => '// no reasons here at all\n' });
  assert.equal(status, 1, out);
  assert.match(out, /this gate could not read one of its inputs/);
  assert.doesNotMatch(out, /to match .* exactly, in both directions/);
  assert.doesNotMatch(out, /ClashSolidDegenerateReason has drifted from clash_solid\.rs/);
  // And it must say plainly that no parity was assessed.
  assert.match(out, /compared nothing/);
});

test('a real parity failure still gets the update-the-union remedy', () => {
  // The other half of the dispatch: narrowing the vacuity path must not have
  // taken the actual remedy away from the class that needs it.
  const ts = replaceOnce("  | 'malformed-operand'\n", '');
  const { status, out } = runOn({ ts });
  assert.equal(status, 1, out);
  assert.match(out, /ClashSolidDegenerateReason has drifted from clash_solid\.rs/);
  assert.match(out, /to match .* exactly, in both directions/);
  assert.doesNotMatch(out, /this gate could not read one of its inputs/);
});

test('a reason named only in a comment does not count, on either side', () => {
  assert.deepEqual([...kernelReasons('    // - `"invented-reason"` — prose only.\n')], []);
  // Not just FULL-LINE `//`: a trailing comment and a `/* … */` block are prose
  // too, and the Rust side must drop them exactly as the TS side already does.
  assert.deepEqual([...kernelReasons('let x = 1; // reason: "trailing-reason"\n')], []);
  assert.deepEqual(
    [...kernelReasons('/*\n    reason: "commented-out-reason",\n*/\nlet x = 1;\n')],
    [],
  );
  assert.deepEqual(
    [...declaredReasons(
      "export type ClashSolidDegenerateReason =\n  /** prose about 'invented-reason' */\n  | 'no-overlap';",
    )],
    ['no-overlap'],
  );
});

test('RED when a Rust arm is COMMENTED OUT but the union still declares it', () => {
  // The false-GREEN this guards: delete a reason from the binding by commenting
  // its arm out, and a comment-blind extractor still "finds" it in the block
  // comment — so the phantom check never fires and the TS union keeps a member
  // the kernel can no longer emit.
  const rust = replaceOnce(
    'DegenerateReason::NoOverlap => ("no-overlap", 0.0, 0.0),',
    '/* DegenerateReason::NoOverlap => ("no-overlap", 0.0, 0.0), */',
  );
  const { status, out } = runOn({ rust });
  assert.equal(status, 1, out);
  assert.match(out, /declares 'no-overlap' but the kernel can never emit it/);
});

test('a reason named only in a Rust #[cfg(test)] module does not count', () => {
  const rust = (source) => `${source}\n#[cfg(test)]\nmod tests {\n    const X: &str = "test-only-reason";\n}\n`;
  const { status, out } = runOn({ rust });
  assert.equal(status, 0, out);
});
