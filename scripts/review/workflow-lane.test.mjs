/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The runner behind the workflow tests (test-fixtures/workflow-lane.mjs). It is an
 * instrument, so it is checked against GitHub's documented rules here: a runner
 * that skipped a step it should run would make every test on it pass emptily.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { conditionHolds, evaluate, interpolate, references, referencesIn } from './test-fixtures/workflow-expressions.mjs';
import { loadWorkflows, on, ROOT, runJob } from './test-fixtures/workflow-lane.mjs';
import { readArtifact, shippedJson } from './test-fixtures/shipped-inputs.mjs';

test('expressions follow GitHub: loose equality, operand-valued && and ||, missing values are empty', () => {
  const context = { vars: { A: 'True', N: '' }, steps: { one: { outputs: { ok: 'true' } } } };
  for (const [source, want] of [
    ["vars.A == 'true'", true],
    ["vars.MISSING != 'true'", true],
    ["vars.MISSING == ''", true],
    ["steps.one.outputs.ok == 'true' && '--yes' || '--no'", '--yes'],
    ["steps.none.outputs.ok == 'true' && '--yes' || '--no'", '--no'],
    ["!(vars.A == 'x' || startsWith(vars.A, 'tr'))", false],
    ["vars.A == 'x' || vars.A == 'true' && vars.N != ''", false],
    ["'it''s'", "it's"],
  ]) assert.equal(evaluate(source, context), want, source);
  // oxlint-disable-next-line no-template-curly-in-string
  assert.equal(interpolate('a ${{ vars.A }} b ${{ vars.MISSING }}.', context), 'a True b .');
});

test('an `if:` implies success() unless it names a status function', () => {
  const failed = { status: 'failure', vars: { A: 'true' } };
  assert.equal(conditionHolds(undefined, failed), false);
  assert.equal(conditionHolds("vars.A == 'true'", failed), false);
  assert.equal(conditionHolds("always() && vars.A == 'true'", failed), true);
  assert.equal(conditionHolds('success() || failure()', failed), true);
  assert.equal(conditionHolds("vars.A == 'true'", { ...failed, status: 'success' }), true);
});

test('what it cannot evaluate is an error, never a quiet false', () => {
  assert.throws(() => evaluate("contains(vars.A, 'x')", { vars: {} }), /does not implement/);
  assert.throws(() => evaluate('gihtub.actor', {}), /Unknown context/);
  assert.throws(() => evaluate("vars.A = 'x'", {}), /Cannot read/);
});

test('it parses every expression in this repository, and lists the paths they read', () => {
  assert.deepEqual(references("github.event['changes'].base && !vars.X"), ['github.event.changes.base', 'github.event.changes', 'github.event', 'github', 'vars.X', 'vars']);
  const read = [...loadWorkflows().values()].flatMap((wf) => referencesIn(wf));
  assert.ok(read.length > 100, `only ${read.length} paths found`);
});

const job = (...steps) => ({ jobs: { j: { steps } } });
const context = { github: {}, secrets: {}, vars: {}, needs: {} };

test('steps run in order, share outputs, and stop after a failure unless they say otherwise', () => {
  const wf = job(
    { id: 'a', name: 'a', run: 'echo v=1 >> "$GITHUB_OUTPUT"' },
    // oxlint-disable-next-line no-template-curly-in-string
    { name: 'b', run: 'test "${{ steps.a.outputs.v }}" = 1' },
    { name: 'tolerated', run: 'exit 3', 'continue-on-error': true },
    { name: 'c', run: 'false\necho unreachable' },
    { name: 'skipped', run: 'echo never' },
    { name: 'always', if: 'always()', run: 'echo cleanup' },
  );
  const r = runJob(wf, 'j', { context, rules: [] });
  assert.equal(r.status, 'failure');
  assert.deepEqual(r.steps.map((s) => s.outcome), ['success', 'success', 'failure', 'failure', 'skipped', 'success']);
  assert.equal(r.steps[3].output, '', 'bash -e stops at the first failing command');
});

test('a call no rule answers fails the run, even behind `|| true`', () => {
  const wf = job({ name: 'quiet', run: 'gh api secret/thing || true' });
  assert.throws(() => runJob(wf, 'j', { context, rules: [] }), /no rule answers:\nquiet: gh api secret\/thing/);
  assert.equal(runJob(wf, 'j', { context, rules: [on('gh', 'secret/thing', { exit: 1 })] }).status, 'success');
});

test('an answer that writes a file needs the flag and its value, even behind `|| true`', () => {
  const rules = [on('gh', 'make', { writes: { '--out': 'x' } })];
  const go = (run) => runJob(job({ name: 'w', run }), 'j', { context, rules });
  // Without the check the first of these wrote to a file named after the subcommand.
  for (const args of ['make', 'make --out']) {
    assert.throws(() => go(`gh ${args} || true`), /could not write its file:\nw: gh make.*named by --out, which the call does not pass/);
  }
  assert.deepEqual(go('gh make --out "$RUNNER_TEMP/f"').temp, { f: 'x' });
  assert.deepEqual(go('gh make --out "$RUNNER_TEMP/../temp/f"').temp, { f: 'x' });
});

test('a write that fails is refused, even behind `|| true`', () => {
  const rules = [on('gh', 'make', { writes: { '--out': 'x' } })];
  const go = (run) => runJob(job({ name: 'w', run }), 'j', { context, rules });
  assert.throws(() => go('gh make --out "$RUNNER_TEMP" || true'), /could not write its file:\nw: gh make.*the write failed: EISDIR/);
});

test('a stand-in never writes into the repository, whichever way the path leads there', () => {
  const probe = 'scripts/review/workflow-lane-probe.tmp';
  const probes = [probe, 'scripts/workflow-lane-probe.tmp', '..workflow-lane-probe.tmp'];
  const links = mkdtempSync(join(tmpdir(), 'workflow-lane-links-'));
  try {
    symlinkSync(join(ROOT, 'scripts/review'), join(links, 'dir'));
    symlinkSync(join(ROOT, probe), join(links, 'dangling'));
    symlinkSync('loop', join(links, 'loop'));
    const rules = [on('gh', 'make', { writes: { '--out': 'x' } })];
    for (const [path, reason] of [
      [probe, /part of the repository/],
      [join(ROOT, probe), /part of the repository/],
      [join(links, 'dir', 'workflow-lane-probe.tmp'), /part of the repository/],
      // Not join(), which would drop `dir/..`. The system follows the link first, to scripts/.
      [`${links}/dir/../workflow-lane-probe.tmp`, /names scripts\/workflow-lane-probe\.tmp, which is part of the repository/],
      [join(links, 'dangling'), /cannot be checked/],
      [join(links, 'loop'), /cannot be checked/],
      [join(links, 'missing', 'f'), /cannot be checked/],
      [join(ROOT, '..workflow-lane-probe.tmp'), /part of the repository/],
    ]) {
      const wf = job({ name: 'w', run: `gh make --out '${path}' || true` });
      assert.throws(() => runJob(wf, 'j', { context, rules }), reason, path);
    }
    for (const path of probes) assert.equal(existsSync(join(ROOT, path)), false, path);
  } finally {
    rmSync(links, { recursive: true, force: true });
    for (const path of probes) rmSync(join(ROOT, path), { force: true });
  }
});

test('a multi-line output without its closing line is an error, not an endless loop', () => {
  const go = (run) => runJob(job({ id: 'a', name: 'a', run }), 'j', { context, rules: [] });
  assert.throws(() => go("printf 'v<<END\\none\\ntwo\\n' >> \"$GITHUB_OUTPUT\""), /`v` has no closing line `END`/);
  assert.deepEqual(go("printf 'v<<END\\none\\ntwo\\nEND\\n' >> \"$GITHUB_OUTPUT\"").steps[0].outputs, { v: 'one\ntwo' });
});

test('the artifact reader refuses repository files, so it cannot be used to read source', () => {
  assert.throws(() => readArtifact(new URL('./run-reviewer.mjs', import.meta.url).pathname), /part of the repository/);
  assert.throws(() => shippedJson('.github/workflows/test.yml'), /not JSON data/);
  const links = mkdtempSync(join(tmpdir(), 'workflow-lane-links-'));
  try {
    symlinkSync(join(ROOT, 'scripts/review'), join(links, 'dir'));
    assert.throws(() => readArtifact(`${links}/dir/../review/run-reviewer.mjs`), /part of the repository/);
  } finally {
    rmSync(links, { recursive: true, force: true });
  }
});
