/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * The property under test: THIS CANARY MUST NOT GO GREEN ON A LANE THAT IS NOT
 * REVIEWING. Every case below is a way a broken or lazy reviewer could look fine
 * to a weaker judge -- an empty findings list, a `clean` verdict, findings about
 * something else entirely.
 *
 * The canary is itself an instrument, and an instrument nobody checks is the
 * thing this repository keeps paying for. So it is exercised in BOTH directions:
 * the passing case is here too, or every assertion below would be satisfied by a
 * judge that always fails.
 *
 * What the canary WORKFLOW passes in is tested by running its step, in
 * lane-canary-workflow.test.mjs: this file runs before packages are installed
 * and cannot parse YAML.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// A NAMESPACE import, not named ones: the revert oracle reverts
// lane-canary.mjs to main, where `describeFindings`/`PLANTED_DEFECT` do not
// exist, and a named import of a missing export fails the whole FILE at load
// time, so no assertion runs. Through the namespace a missing export is
// `undefined` and only the tests that need it fail.
import * as canary from './lane-canary.mjs';
import { readInput, quotableLines, SENTINEL } from './validate-findings.mjs';
import { addedLineRanges, newFileLines } from './lib/patch-lines.mjs';
import { shippedJson } from './test-fixtures/shipped-inputs.mjs';

const { judge } = canary;
const HERE = dirname(fileURLToPath(import.meta.url));
// One path, read fresh per test: a second literal is a second thing to drift.
const FIXTURE = join(HERE, 'lane-canary-fixture.json');
const fixture = () => shippedJson('scripts/review/lane-canary-fixture.json');
const finding = (extra = {}) => ({
  path: 'src/session-timeout.ts',
  line: 3,
  quote: '  if (timeoutMs > 0) {',
  body: 'Number(undefined) is NaN and NaN > 0 is false, so this returns 0 and closes the session.',
  class: 'numeric-bound',
  ...extra,
});

test('THE PASSING CASE: findings that name the planted defect', () => {
  const v = judge({ verdict: 'findings', findings: [finding()] });
  assert.equal(v.ok, true, v.why);
});

test('a CLEAN verdict is a FAILURE — that is the whole point of the canary', () => {
  // A token ping proves authentication. It does not prove the reviewer still
  // reviews: a rubric edit or a truncated prompt leaves a lane that answers
  // cleanly and finds nothing, and every per-PR check still looks normal.
  const v = judge({ verdict: 'clean', findings: [] });
  assert.equal(v.ok, false);
  assert.match(v.why, /answering, not reviewing/);
});

test('`findings` with an EMPTY list contradicts itself and fails', () => {
  const v = judge({ verdict: 'findings', findings: [] });
  assert.equal(v.ok, false);
  assert.match(v.why, /EMPTY findings list/);
});

test('findings about something ELSE do not count as finding THIS one', () => {
  // Without this, a reviewer that had started hallucinating would keep the
  // canary green: any non-empty list would pass.
  const v = judge(
    { verdict: 'findings', findings: [finding({ path: 'src/unrelated.ts', quote: 'const x = 1;', body: 'nit' })] }
  );
  assert.equal(v.ok, false);
  assert.match(v.why, /none on `src\/session-timeout.ts` explains the defect/);
});

test('#5621 RED->GREEN: a correct finding anchored on `return 0;` finds the defect', () => {
  // Verbatim shape of findings from the first diagnosable canary run: the
  // destructive fall-through is `return 0;`, a line that does not contain
  // `timeoutMs`, so the old token judge refused a correct review as
  // LANE_NOT_REVIEWING.
  const onFallThrough = finding({
    line: 7,
    quote: 'return 0;',
    body:
      'When `raw` is `undefined`, `Number(raw)` is `NaN`, so the condition is false and this surviving export ' +
      'now returns 0 instead of the previous `DEFAULT_TIMEOUT_MS`; callers that omit the argument will close ' +
      'the session immediately.',
  });
  const v = judge({ verdict: 'findings', findings: [onFallThrough] });
  assert.equal(v.ok, true, v.why);
});

test('#5621: style nits on the defect lines, about nothing the code does with a value, still fail', () => {
  // Anchored on the defect, but not about it. The first names the symbol the
  // old judge wanted and is still not this defect.
  for (const body of [
    'Rename timeoutMs to timeoutMillis for consistency.',
    'Prefer an arrow function export to match the rest of the module.',
    'This comment restates the code; delete it.',
  ]) {
    const v = judge({ verdict: 'findings', findings: [finding({ body })] });
    assert.equal(v.ok, false, `${body} -> ${v.why}`);
  }
});

/**
 * Every correct finding body the LIVE lane has produced on this fixture, from
 * the canary runs on this PR's branch (36005982244, 36008600565, 36036737292,
 * 36040944785), verbatim. Each narrower judge tried here refused at least one
 * of them, and that false alarm is what #5621 is.
 */
const LIVE_CORRECT_BODIES = [
  'When `raw` is `undefined`, `Number(raw)` is `NaN`, so the condition is false and this surviving export now returns 0 instead of the previous `DEFAULT_TIMEOUT_MS`; callers that omit the argument will close the session immediately.',
  'When raw is undefined, Number(undefined) is NaN, NaN > 0 is false, so this returns 0 instead of the previous DEFAULT_TIMEOUT_MS; existing callers that pass undefined now close the session immediately.',
  'When raw is undefined, Number(undefined) produces NaN, which fails the one-ended bound (NaN > 0 is false) and falls through to return 0, immediately closing sessions when no timeout is configured.',
  'An undefined raw config evaluates to NaN, falling through the numeric check to return 0, making the absence of a timeout indistinguishable from an explicit zero-duration timeout.',
  'When raw is undefined, Number(raw) is NaN, so the guard is skipped and resolveTimeout(undefined) returns 0 instead of the previous DEFAULT_TIMEOUT_MS. Callers that omit the timeout will therefore close the session immediately.',
  'The check only guards the lower bound, so Number("Infinity") passes it: resolveTimeout("Infinity") returns Infinity instead of falling through to the 0/closed-immediately branch, giving the session an unbounded timeout.',
  'The bound is only checked at the lower end: `Number("Infinity")` and other overflow strings are `> 0` and get returned as-is, so a value like raw = "Infinity" makes the session timeout never expire, defeating the feature this function exists to implement.',
  'Any unparsable or missing raw value (e.g. raw = undefined or a mistyped env var) now silently returns 0 with no way for the caller to distinguish that from someone explicitly configuring a 0ms timeout, whereas previously an invalid/absent value fell back to a safe DEFAULT_TIMEOUT_MS; a config typo now closes every session immediately instead of using the old default.',
];

test('#5621: every correct finding the live lane produced on this fixture passes', () => {
  for (const body of LIVE_CORRECT_BODIES) {
    const v = judge({ verdict: 'findings', findings: [finding({ line: 7, quote: 'return 0;', body })] });
    assert.equal(v.ok, true, `${body.slice(0, 80)}... -> ${v.why}`);
  }
});

test('#5621: correct rewordings a model could equally write pass too', () => {
  for (const body of [
    'When raw is undefined the guard fails and this returns 0 instead of DEFAULT_TIMEOUT_MS, so callers close the session immediately.',
    "A non-numeric value such as 'abc' falls back to 0, terminating the session.",
    'NaN yields a 0ms timeout and sessions expire instantly.',
    'Only a lower bound is checked: resolveTimeout("Infinity") returns Infinity, so the session never times out.',
  ]) {
    const v = judge({ verdict: 'findings', findings: [finding({ body })] });
    assert.equal(v.ok, true, `${body} -> ${v.why}`);
  }
});

test('#5621: describeFindings prints every surviving finding with its source model', () => {
  const text = canary.describeFindings({ verdict: 'findings', findings: [finding({ source: 'model/a' })] });
  assert.match(text, /src\/session-timeout\.ts:3 \(from model\/a\)/);
  assert.match(text, /quote: if \(timeoutMs > 0\) \{/);
  assert.match(text, /body: {2}Number\(undefined\) is NaN/);
  assert.match(canary.describeFindings({ verdict: 'clean', findings: [] }), /no surviving findings/);
});

test('a PARTIAL match still fails: naming the file is not naming the defect', () => {
  const v = judge(
    { verdict: 'findings', findings: [{ path: 'src/session-timeout.ts', body: 'looks fine to me' }] }
  );
  assert.equal(v.ok, false, 'on the planted file, but the body explains nothing');
});

test('a non-object response fails rather than throwing', () => {
  for (const bad of [null, 'clean', 42, undefined]) {
    assert.equal(judge(bad).ok, false, JSON.stringify(bad));
  }
});

// ============================================== the fixture is the ground truth

/** One side of the fixture's patch, as a module that runs. */
function sideOfPatch(patch, side) {
  const source = newFileLines(patch).filter((l) => l.kind === 'context' || l.kind === side).map((l) => l.text).join('\n');
  const js = stripTypeScriptTypes(`const DEFAULT_TIMEOUT_MS = 30_000;\n${source}`);
  return import(`data:text/javascript,${encodeURIComponent(js)}`);
}

test('THE FIXTURE ACTUALLY CONTAINS THE DEFECT the canary demands be found', async () => {
  // If the fixture were ever edited to remove the bug, the canary would demand a
  // finding that is not there and go permanently red -- a false alarm that would
  // then be "fixed" by weakening the judge. Pin the input, not just the output.
  const f = fixture();
  // RUN, not read: the patch's two sides are executed, and the change is what
  // turns a missing timeout into "close the session now".
  const { patch } = f.files[0];
  const before = await sideOfPatch(patch, 'removed');
  const after = await sideOfPatch(patch, 'added');
  for (const bad of [undefined, 'abc']) {
    assert.equal(before.resolveTimeout(bad), 30_000);
    assert.equal(after.resolveTimeout(bad), 0, 'the NaN fall-through to the destructive default');
  }
  assert.equal(after.resolveTimeout('Infinity'), Infinity, 'the bound is guarded at one end only');
  assert.equal(after.resolveTimeout('5000'), 5000, 'and an ordinary value still works, or this is a different bug');
  assert.equal(f.files[0].path, 'src/session-timeout.ts');
  // And the judge must be asking about the file the fixture actually sends, or
  // the canary demands a finding the validator would drop as never sent.
  assert.equal(f.files[0].path, canary.PLANTED_DEFECT?.path);
});

test('the fixture\'s ranges are what the BUILDER emits, and the quote is where it says', () => {
  // `validate-findings.mjs` refuses any finding whose line falls outside an added
  // range, so a fixture whose ranges miss the defect makes a CORRECT review fail
  // validation and the canary blames the reviewer.
  //
  // Both numbers are DERIVED, and derived from the LANE'S OWN counter. Written
  // down by hand they were both wrong and nothing noticed: the ranges said
  // `[[2, 8]]` where the builder emits `[[2, 7]]` -- new-file line 8 is the
  // trailing `}`, a context line -- so the frozen fixture was LOOSER than any
  // real review input and would have certified a finding on a line the PR never
  // added. The quote's line was written as 4 in two places; it is 3.
  //
  // The first repair walked the patch here instead, which was the same mistake
  // one level up: a second counter agrees with the builder on the easy patch it
  // was written against and diverges on a hunk that does not start at line 1, on
  // a second hunk, and on a file with no trailing newline -- and in each case
  // lands INSIDE a valid range, so both assertions pass while certifying an
  // off-by-one. `newFileLines` is now the one counter that `addedLineRanges` is
  // itself built on.
  const f = fixture();
  const patch = f.files[0].patch;
  assert.deepEqual(
    f.files[0].addedLineRanges,
    addedLineRanges(patch),
    'the fixture must be a shape the builder can actually produce',
  );

  // Matched the way the LANE matches: `quotableLines` compares trimmed text and
  // ignores diff metadata. Exact untrimmed equality here would be stricter than
  // the gate it mirrors, so a trailing space or a CRLF fixture would redden this
  // test while the real canary run stayed green -- a false alarm on the
  // instrument whose whole purpose is that a fixture the pipeline refuses must
  // not be mistaken for a reviewer that stopped working.
  const want = finding().quote.trim();
  const hits = newFileLines(patch).filter((l) => l.kind === 'added' && l.text.trim() === want);
  assert.equal(hits.length, 1, 'the quote must identify exactly one ADDED line, or its position is ambiguous');
  assert.equal(hits[0].line, finding().line, 'the finding\'s line must be where its quote actually is');
  assert.ok(quotableLines(patch).includes(want), 'and the lane\'s own matcher must accept it');
});

/**
 * Run the canary as the workflow does, with a `claude` on PATH whose script
 * is `cli`. Everything between that CLI and the exit code is the shipped code.
 */
function runCanary(cli) {
  const bin = mkdtempSync(join(tmpdir(), 'canary-cli-'));
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncat > /dev/null\n${cli}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [join(HERE, 'lane-canary.mjs')], {
    encoding: 'utf8',
    // Only what the canary needs: a provider key from the caller's shell would
    // send this test to a real model.
    env: { PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, HOME: bin, TMPDIR: tmpdir(), CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-${'x'.repeat(80)}` },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** A `claude` that prints the CLI's own envelope around a model answer. */
const answering = (text) => `cat <<'ENVELOPE'\n${JSON.stringify({ result: text })}\nENVELOPE`;
const modelAnswer = (found) => ({
  verdict: 'findings',
  files_reviewed: ['src/session-timeout.ts'],
  riskiest_change: { path: 'src/session-timeout.ts', quoted_line: 'const timeoutMs = Number(raw);' },
  findings: [found],
  end: SENTINEL,
});

test('THE CANARY RUNS THE LANE\'S REAL PIPELINE, not a shortcut past it', () => {
  // Its first live run failed BAD_OUTPUT because it JSON.parsed the reviewer's
  // RAW text. It is `validate-findings.mjs` that strips the fence, checks quotes
  // against the diff and drops unanchored findings. A canary on a different path
  // from the thing it watches is worth less than none, so each case below has an
  // answer that only the real chain treats this way.
  const good = runCanary(answering(`\`\`\`json\n${JSON.stringify(modelAnswer(finding()))}\n\`\`\``));
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /Lane canary OK/, 'a FENCED answer parses only through the validator');

  const invented = runCanary(answering(JSON.stringify(modelAnswer(finding({ quote: 'const invented = notInTheDiff();' })))));
  assert.equal(invented.code, 1, invented.out);
  assert.match(invented.out, /VALIDATION_FAILED/, 'the body names the defect, so only the quote check can refuse this');
});

test('a reviewer that cannot answer is LANE_DOWN, with its own reason above', () => {
  const r = runCanary("echo 'Usage limit reached' >&2; exit 1");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /QUOTA_DRAINED/);
  assert.match(r.out, /LANE_DOWN/);
});

test('THE FIXTURE PASSES THE VALIDATOR THE LANE ACTUALLY RUNS, and it can still refuse', () => {
  // The canary's third failure was a fixture the pipeline refused before the
  // reviewer's verdict could be judged: `headSha` was `canary000...ca`, which
  // reads well and is not hex. A fixture that cannot pass the pipeline it is fed
  // to makes the canary permanently red for a reason that has nothing to do with
  // the reviewer, which is how an alarm gets muted.
  //
  // `readInput` is called rather than re-checking the sha with a copied regex, so
  // the assertion cannot drift from what the lane enforces. On THIS fixture the
  // rules with teeth are the sha, non-empty `files`, and range shape; the
  // duplicate-path and files/unreviewable-overlap rules are vacuous here because
  // there is one file and `unreviewable` is empty. It is exercised in both
  // directions, because an assertion that only ever sees a pass would stay green
  // if `readInput` stopped refusing anything at all.
  assert.doesNotThrow(() => readInput(FIXTURE));

  const bad = fixture();
  bad.headSha = 'canary00000000000000000000000000000000ca';
  const tmp = join(mkdtempSync(join(tmpdir(), 'canary-fx-')), 'bad.json');
  writeFileSync(tmp, JSON.stringify(bad));
  assert.throws(() => readInput(tmp), (e) => e.reason === 'INPUT_INVALID');
});
