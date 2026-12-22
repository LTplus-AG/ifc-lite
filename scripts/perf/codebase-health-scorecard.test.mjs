/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
// Namespace import for the UI drift helpers: a reverted change must fail their test, not the file's link.
import * as scorecard from './codebase-health-scorecard.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  analyzeWorkspaceGraph,
  assertOxlintTargets,
  countAmbiguousCfgAnyTest,
  isRustExempt,
  parseKnipReport,
  parseKnipRun,
  parseOxlintReport,
  parseOxlintRun,
  scanRustProduction,
  stripRustCfgTest,
} from './codebase-health-analyzers.mjs';
import {
  allowlistSourceLabel,
  collectScorecard,
  formatDirtyFlag,
  parseCommentedCountedRows,
  parseFunctionLengthAllowlist,
  parsePositionalAllowlist,
  readDataLines,
} from './codebase-health-scorecard.mjs';

test('stripRustCfgTest preserves production code after a test-gated struct field', () => {
  const src = `
struct S {
    #[cfg(test)]
    pub debug_tag: u32,
    pub real: u32,
}
fn prod(x: Option<u32>) -> u32 {
    x.unwrap()
}
`;
  const out = stripRustCfgTest(src);
  assert.match(out, /x\.unwrap\(\)/);
  assert.doesNotMatch(out, /debug_tag/);
});

test('stripRustCfgTest blanks file-level #![cfg(test)] and cfg(all(test, ...))', () => {
  const whole = '#![cfg(test)]\nfn a() { None::<u8>.expect("x"); }\n';
  assert.equal((stripRustCfgTest(whole).match(/expect/g) ?? []).length, 0);

  const compound = '#[cfg(all(test, feature = "extra"))]\nfn t() { None::<u8>.unwrap(); }\nfn p() { Some(1).unwrap(); }\n';
  const stripped = stripRustCfgTest(compound);
  assert.equal((stripped.match(/\.unwrap\(/g) ?? []).length, 1);

  const nested = '#[cfg(all(test, any(feature = "a", feature = "b")))]\nfn n() { None::<u8>.unwrap(); }\n#[cfg(not(test))]\nfn p() { Some(1).unwrap(); }\n';
  const strippedNested = stripRustCfgTest(nested);
  assert.equal((strippedNested.match(/\.unwrap\(/g) ?? []).length, 1);
  assert.doesNotMatch(strippedNested, /fn n/);

  const innerMod = 'fn s() -> &\'static str { "}" }\nfn prod() { Some(1).unwrap(); }\nmod t {\n  #![cfg(test)]\n  fn k() { None::<u8>.unwrap(); }\n}\nfn tail() { Some(2).unwrap(); }\n';
  const strippedInner = stripRustCfgTest(innerMod);
  assert.equal((strippedInner.match(/\.unwrap\(/g) ?? []).length, 2);
  assert.doesNotMatch(strippedInner, /fn k/);
});

test('isRustExempt matches Rust source_walk.rs exemptions including *_test.rs', () => {
  assert.equal(isRustExempt('rust/core/src/foo_test.rs'), true);
  assert.equal(isRustExempt('rust/core/src/foo_tests.rs'), true);
  assert.equal(isRustExempt('rust/core/src/tests.rs'), true);
  assert.equal(isRustExempt('rust/core/src/generated/mod.rs'), true);
  assert.equal(isRustExempt('rust/core/src/decoder.rs'), false);
});

test('parseFunctionLengthAllowlist preserves #2 duplicate keys and rejects malformed rows', () => {
  const rows = parseFunctionLengthAllowlist('# comment\n  200 rust/a/x.rs Foo::bar#2\n');
  assert.deepEqual(rows, [{ lines: 200, path: 'rust/a/x.rs', fn: 'Foo::bar#2' }]);
  assert.throws(() => parseFunctionLengthAllowlist('200 rust/a/x.rs\n'), /malformed/);
  assert.throws(() => parseFunctionLengthAllowlist('1e2 rust/a/x.rs f\n'), /bad budget/);
  assert.throws(
    () => parseFunctionLengthAllowlist('200 rust/a/x.rs f\n210 rust/a/x.rs f\n'),
    /duplicate/,
  );
});

test('parsePositionalAllowlist rejects zero, non-decimal, and duplicate rows', () => {
  assert.deepEqual(parsePositionalAllowlist('3 rust/core/src/a.rs\n'), [
    { reads: 3, path: 'rust/core/src/a.rs' },
  ]);
  assert.throws(() => parsePositionalAllowlist('0 rust/core/src/a.rs\n'), /bad count/);
  assert.throws(() => parsePositionalAllowlist('1e0 rust/core/src/a.rs\n'), /bad count/);
  assert.throws(
    () => parsePositionalAllowlist('1 rust/core/src/a.rs\n2 rust/core/src/a.rs\n'),
    /duplicate/,
  );
});

test('parseKnipReport validates schema and counts issues[].files plus nsExports/nsTypes', () => {
  assert.throws(() => parseKnipReport('{}'), /schema mismatch/);
  const parsed = parseKnipReport(
    JSON.stringify({
      issues: [
        { file: 'a.ts', files: ['a.ts'], exports: ['x'], nsExports: ['y'], nsTypes: ['T'] },
      ],
    }),
  );
  assert.equal(parsed.counts.files, 1);
  assert.equal(parsed.counts.exports, 1);
  assert.equal(parsed.counts.nsExports, 1);
  assert.equal(parsed.counts.nsTypes, 1);
  assert.equal(parsed.totalIssues, 4);

  const distinctObjects = parseKnipReport(
    JSON.stringify({
      issues: [{ file: 'parent.ts', files: [{ file: 'a.ts' }, { file: 'b.ts' }] }],
    }),
  );
  assert.equal(distinctObjects.counts.files, 2);

  const classMemberOnly = parseKnipReport(
    JSON.stringify({
      issues: [{ file: 'cls.ts', owners: [{ name: '@team' }], classMembers: [{ name: 'unusedMethod' }], catalog: ['dep'] }],
    }),
  );
  assert.equal(classMemberOnly.counts.classMembers, 1);
  assert.equal(classMemberOnly.counts.catalog, 1);
  assert.equal(classMemberOnly.totalIssues, 2);
  for (const bad of [
    '{"issues":[],"files":[null]}',
    '{"issues":[{"file":"a.ts","exports":{"x":{}}}]}',
    '{"issues":[{"file":"a.ts","exports":[null]}]}',
    '{"issues":[{"file":"a.ts","classMembers":"bad"}]}',
    '{"issues":[{"file":"a.ts","exportz":["x"]}]}',
    '{"issues":[{"file":"a.ts","files":[null]}]}',
  ]) assert.throws(() => parseKnipReport(bad), /schema mismatch/);
});

test('formatDirtyFlag distinguishes clean, dirty, and unknown git status', () => {
  assert.equal(formatDirtyFlag(false), ' [clean]');
  assert.equal(formatDirtyFlag(true), ' [DIRTY WORKTREE]');
  assert.equal(formatDirtyFlag(null), ' [git status unknown]');
});

test('parseOxlintReport fails closed on missing or incomplete JSON output', () => {
  assert.throws(() => parseOxlintReport('not json'), /no JSON object/);
  assert.throws(() => parseOxlintReport('{}'), /incomplete JSON report/);
  assert.throws(() => parseOxlintReport('{"diagnostics":[],"number_of_files":0}'), /incomplete JSON report/);
  assert.deepEqual(parseOxlintReport('{"diagnostics":[],"number_of_files":12}'), {
    diagnostics: [],
    number_of_files: 12,
  });
});

test('Rust analyzers handle nested all(test), any(test), return braces, shifts, and dot-dirs', () => {
  const nestedAll = '#[cfg(all(unix, all(test)))]\nfn t() { Some(1).unwrap(); }\n#[cfg(any(test))]\nfn t2() { Some(1).unwrap(); }\n#[cfg(all(unix, any(test, feature = "x")))]\nfn p() { Some(2).unwrap(); }\n';
  assert.equal((stripRustCfgTest(nestedAll).match(/\.unwrap\(/g) ?? []).length, 1);

  const genericFn = '#[cfg(test)]\nfn helper<A, B>() -> [u8; {1}] { Some([0; 1]).unwrap() }\n#[cfg(test)]\nfn const_ret() -> Foo<{ 1 }> { None::<u8>.unwrap(); Foo }\nfn host(a: u32, b: u32) {\n#[cfg(test)] if a < b {} else if b < a {} else { None::<u8>.unwrap(); }\n#[cfg(test)] if true {} [Some(2).unwrap()];\n#[cfg(test)] if true {} (Some(3).unwrap());\n#[cfg(test)] let Some(v) = None::<u8> else { None::<u8>.unwrap(); return; };\n}\n';
  const strippedFn = stripRustCfgTest(genericFn);
  assert.equal((strippedFn.match(/\.unwrap\(/g) ?? []).length, 2);
  assert.doesNotMatch(strippedFn, /fn helper|fn const_ret|None::<u8>/);

  const genericField = 'struct S { #[cfg(test)] pub f: HashMap<fn() -> u32, String>, pub real: u32 }\nenum Mode { #[cfg(test)] Test = 1 << 0, Prod = Some(2isize).unwrap() }\n#[cfg(test)] const X: u32 = { let k = 1; k } + Some(1).unwrap();\n#[cfg(test)] const fn cfn() -> u32 { Some(1).unwrap() }\nfn p() { #[cfg(test)] const { Some(1u8) }.unwrap(); #[cfg(test)] const { assert!(true); } S { #[cfg(test)] debug: None::<Option<u8>>, #[cfg(test)] cmp: (1 < 2), #[cfg(test)] cmp2: 1 < 2 && 3 > 4, real: Some(2).unwrap() }; }\n';
  const strippedField = stripRustCfgTest(genericField);
  assert.doesNotMatch(strippedField, /pub f:|const X|const fn cfn|Test =|None::<Option|cmp:|cmp2:/);
  assert.match(strippedField, /pub real: u32/);
  assert.equal((strippedField.match(/\.unwrap\(/g) ?? []).length, 2);

  assert.equal(countAmbiguousCfgAnyTest('#[cfg(any(not(target_arch = "wasm32"), test))]\nfn f() {}\n'), 1);
  assert.equal(countAmbiguousCfgAnyTest('#[cfg(any(all(test, unix), feature = "x"))]\nfn f() {}\n'), 1);
  assert.equal(countAmbiguousCfgAnyTest('#[cfg(any(test))]\nfn f() {}\n'), 0);
  assert.equal(countAmbiguousCfgAnyTest('#[cfg(not(any(test, feature = "x")))]\nfn f() {}\n'), 0);
  assert.equal(countAmbiguousCfgAnyTest('#[cfg(all(test, any(test, feature = "x")))]\nfn f() {}\n'), 0);

  const tmp = mkdtempSync(join(tmpdir(), 'ifc-health-'));
  try {
    mkdirSync(join(tmp, 'rust/core/.support'), { recursive: true });
    mkdirSync(join(tmp, 'rust/core/.git'), { recursive: true });
    writeFileSync(join(tmp, 'rust/core/.support/a.rs'), 'fn a() { Some(1).unwrap(); }\n');
    writeFileSync(join(tmp, 'rust/core/.git/ignored.rs'), 'fn b() { Some(1).unwrap(); }\n');
    const res = scanRustProduction(tmp);
    assert.equal(res.measuredFiles, 1);
    assert.equal(res.panicHotspots.unwrap, 1);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('workspace graph scope, oxlint target check, knip exit status, allowlist provenance, and Git prerequisite', () => {
  assert.throws(() => parseKnipRun({ status: 2, stdout: '{"issues":[]}', stderr: 'plugin error' }), /fatal status 2.*plugin error/);
  assert.equal(parseKnipRun({ status: 1, stdout: '{"issues":[]}', stderr: '' }).totalIssues, 0);
  assert.throws(() => parseOxlintRun({ status: 2, stdout: '{"diagnostics":[],"number_of_files":1}', stderr: 'config err' }), /fatal status 2.*config err/);
  assert.throws(() => parseOxlintRun({ status: 0, stdout: null }), /produced no stdout/);
  assert.equal(parseOxlintRun({ status: 1, stdout: '{"diagnostics":[],"number_of_files":1}', stderr: '' }).number_of_files, 1);
  assert.equal(allowlistSourceLabel('200 a\n', '250 a\n', 'allowlist-budget'), 'worktree-allowlist-budget');
  assert.equal(allowlistSourceLabel('200 a\n', '200 a\n', 'allowlist-budget'), 'committed-allowlist-budget');
  assert.equal(allowlistSourceLabel('200 a\n', null, 'allowlist-budget'), 'worktree-allowlist-budget');

  const tmp = mkdtempSync(join(tmpdir(), 'ifc-health-ts-'));
  try {
    assert.throws(() => collectScorecard(tmp, { skipKnip: true }), /requires a Git checkout/);
    assert.throws(() => parseCommentedCountedRows(join(tmp, 'missing.txt')), /ENOENT/);
    assert.throws(() => readDataLines(join(tmp, 'missing.txt')), /ENOENT/);
    writeFileSync(join(tmp, '.oxlintrc.json'), '{}');
    assert.throws(() => assertOxlintTargets(tmp), /oxlint target\(s\) missing/);
    mkdirSync(join(tmp, 'packages/a'), { recursive: true });
    writeFileSync(join(tmp, 'packages/a/package.json'), JSON.stringify({ name: '@x/a' }));
    const g = analyzeWorkspaceGraph(tmp);
    assert.deepEqual(g.includedRoots, ['packages', 'apps']);
    assert.deepEqual(g.excludedRoots, ['examples']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('UI drift section keeps #13381 preserved sites out of the score and names raw = preserved + counted', () => {
  const counts = (native, hex) => ({ 'arbitrary-value': 1, 'bw-class': 0, 'hex-literal': hex, 'native-control': native, 'palette-class': 2 });
  const scan = {
    totals: counts(5, 3),
    files: { 'b.tsx': counts(5, 3), 'a.tsx': { ...counts(0, 0), 'arbitrary-value': 0, 'palette-class': 0 } },
    preserved: { totals: { ...counts(4, 1), 'arbitrary-value': 0, 'palette-class': 0 }, files: {} },
  };
  const summary = scorecard.uiDriftSummary(scan, { 'native-control': 9 });
  assert.equal(summary.grandTotal, 11, 'counted drift only');
  assert.deepEqual(summary.preserved, { totals: scan.preserved.totals, total: 5 });
  assert.deepEqual(summary.topFiles.map((r) => r.path), ['b.tsx'], 'files with no drift are dropped');
  assert.match(scorecard.formatUiDriftLine(summary), /11 total \(native=5, palette=2, arb=1, hex=3, bw=0\); raw 16 = 5 preserved \+ 11 counted$/);
});

test('a TypeScript size list with no rows left is a budget of zero, and oversized files still count (#13378)', () => {
  const root = mkdtempSync(join(tmpdir(), 'health-scorecard-size-'));
  try {
    for (const dir of ['packages/a', 'apps', 'scripts']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'scripts/module-size-allowlist.txt'), '# no rows left\n');
    writeFileSync(join(root, 'packages/a/big.ts'), 'x;\n'.repeat(500));
    const { budget, live } = scorecard.measureTsModuleSize(root, 'HEAD');
    assert.deepEqual([budget.files, budget.lines], [0, 0]);
    assert.deepEqual(live, { files: 1, lines: 500, topOffenders: [{ path: 'packages/a/big.ts', lines: 500 }] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
