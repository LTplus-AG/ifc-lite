/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { isRustExempt, parseKnipReport, parseOxlintReport, stripRustCfgTest } from './codebase-health-analyzers.mjs';
import {
  formatDirtyFlag,
  parseFunctionLengthAllowlist,
  parsePositionalAllowlist,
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
  assert.throws(
    () => parseFunctionLengthAllowlist('200 rust/a/x.rs f\n210 rust/a/x.rs f\n'),
    /duplicate/,
  );
});

test('parsePositionalAllowlist rejects zero and duplicate rows', () => {
  assert.deepEqual(parsePositionalAllowlist('3 rust/core/src/a.rs\n'), [
    { reads: 3, path: 'rust/core/src/a.rs' },
  ]);
  assert.throws(() => parsePositionalAllowlist('0 rust/core/src/a.rs\n'), /bad count/);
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
  assert.throws(
    () => parseKnipReport('{"issues":[{"file":"a.ts","exports":{"x":{}}}]}'),
    /schema mismatch/,
  );
  assert.throws(
    () => parseKnipReport('{"issues":[{"file":"a.ts","classMembers":"bad"}]}'),
    /schema mismatch/,
  );
  assert.throws(
    () => parseKnipReport('{"issues":[{"file":"a.ts","exportz":["x"]}]}'),
    /schema mismatch/,
  );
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
