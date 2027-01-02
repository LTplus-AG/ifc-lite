/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exercise the actual run steps from parsed workflow configuration. Only
 * external commands are substituted: no live GitHub mutation or git push.
 * The cadence decision itself is tested in ci-release-cadence.test.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { QUEUE_LABELS } from './lib/base-stale.mjs';
import { QUEUE_LABEL } from './ci-release-cadence.mjs';
import { recoveryFence } from './lib/release-recovery-fence.mjs';

const workflow = name => parse(readFileSync(new URL('../.github/workflows/' + name, import.meta.url), 'utf8'));
const policy = parse(readFileSync(new URL('../.github/queue-bot.yml', import.meta.url), 'utf8'));
const expr = s => '$' + '{{ ' + s + ' }}';
const runStep = (step, doubles, env = {}) => {
  assert.ok(step, 'workflow step must exist');
  const executed = spawnSync('bash', ['-euc', doubles + '\n' + step.run], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  assert.equal(executed.status, 0, executed.stderr);
  return executed;
};
const version = workflow('version-packages.yml');
const refresh = version.jobs.refresh;
const cadence = refresh.steps.find(s => s.name === 'Check release cadence after version refresh');
const legacy = refresh.steps.find(s => s.name === 'Queue the release PR (CI_RELEASE_LANE=on)');

test('queue admission, release cadence and base checks use one label', () => {
  assert.deepEqual(policy.labels.queue, ['queue']);
  assert.deepEqual([QUEUE_LABEL], policy.labels.queue);
  assert.deepEqual(QUEUE_LABELS, policy.labels.queue);
  assert.equal(policy.labels.hold, 'queue:hold');
  const stale = workflow('base-stale.yml');
  const trigger = "github.event.label.name == '" + QUEUE_LABEL + "'";
  assert.equal(stale.jobs.judge.if, "github.event_name != 'pull_request_target' || " + trigger);
  assert.deepEqual(stale.concurrency, {
    group: "base-stale-" + expr("github.event_name == 'pull_request_target' && (" + trigger + " && format('pr-{0}', github.event.pull_request.number) || format('other-label-{0}', github.run_id)) || inputs.pr && format('pr-{0}', inputs.pr) || 'sweep'"),
    'cancel-in-progress': expr("github.event_name == 'pull_request_target' && " + trigger + " || inputs.pr != '' && inputs.pr != null"),
  });
});

test('oracle sweep adds the queue label when it creates its PR', () => {
  const sweep = workflow('oracle-file-sweep.yml').jobs.sweep.steps.find(s => s.name === 'Open or update the sweep PR');
  const doubles = `
git() { if [ "$1" = diff ]; then return 1; fi; }
gh() {
  case "$2" in
    list) return 0 ;;
    create) printf '%s\\n' "$@" >&2 ;;
    *) return 99 ;;
  esac
}
`;
  const result = runStep(sweep, doubles, { PUSH_TOKEN: 'fixture-only', REPO: 'o/r', SWEEP_BRANCH: 'chore/test' });
  const args = result.stderr.trim().split('\n');
  const labels = args.flatMap((arg, i) => arg === '--label' ? [args[i + 1]] : []);
  assert.deepEqual(labels, ['unqueued', 'revert-oracle-exempt', QUEUE_LABEL]);
});

test('cron is scheduled every 15 minutes, and dispatch runs the actual scheduled command', () => {
  const wf = workflow('release-pr-cadence.yml');
  assert.deepEqual(wf.on.schedule.map(s => s.cron), ['7,22,37,52 * * * *']);
  assert.equal(Object.hasOwn(wf.on, 'workflow_dispatch'), true);
  const step = wf.jobs.cadence.steps.find(s => s.env?.CI_RELEASE_CADENCE);
  assert.equal(step.env.CI_RELEASE_LANE, expr('vars.CI_RELEASE_LANE'));
  assert.equal(step.env.CI_RELEASE_CADENCE, expr('vars.CI_RELEASE_CADENCE'));
  assert.equal(wf.jobs.cadence.permissions['pull-requests'], 'write');
  assert.equal(wf.jobs.cadence.permissions.issues, 'read');
  assert.equal(wf.jobs.cadence.if, "(vars.CI_RELEASE_CADENCE == 'on' && vars.CI_RELEASE_LANE == 'on') || github.event_name == 'workflow_dispatch'");
  assert.equal(wf.jobs['report-scheduled-failure'].if, "always() && github.event_name == 'schedule' && (needs.cadence.result == 'failure' || needs.cadence.result == 'cancelled')");
  const result = runStep(step, 'node() { printf "%s\\n" "$@"; }');
  assert.deepEqual(result.stdout.trim().split('\n'), ['scripts/ci-release-cadence.mjs', '--scheduled']);
});

test('refresh uses mutually exclusive guards and least-privilege credentials', () => {
  assert.ok(cadence);
  assert.ok(legacy);
  assert.equal(legacy.if, "steps.current.outputs.number != '' && needs.prepare.outputs.fenced == 'false' && vars.CI_RELEASE_LANE == 'on' && vars.CI_RELEASE_CADENCE != 'on'");
  assert.equal(cadence.if, "steps.current.outputs.number != '' && needs.prepare.outputs.fenced == 'false' && vars.CI_RELEASE_LANE == 'on' && vars.CI_RELEASE_CADENCE == 'on'");
  assert.deepEqual(cadence.env, {
    GH_TOKEN: expr('github.token'), REPO: expr('github.repository'),
    CI_RELEASE_LANE: expr('vars.CI_RELEASE_LANE'), CI_RELEASE_CADENCE: expr('vars.CI_RELEASE_CADENCE'),
  });
  assert.equal(cadence['continue-on-error'], true);
  assert.deepEqual(refresh.permissions, { contents: 'read', 'pull-requests': 'write', issues: 'read', checks: 'read', statuses: 'read' });
  assert.equal(refresh.concurrency, undefined);
  assert.deepEqual(version.concurrency, { group: 'version-packages-main', queue: 'max' });
});

test('current main refresh calls the automatic cadence; stale checkout or moved main has no queue effect', () => {
  const doubles = `
git() { [ "$*" = 'rev-parse HEAD' ] || return 99; echo "$CHECKOUT"; }
gh() {
  [ "$*" = 'api repos/o/r/commits/main --jq .sha' ] || return 99
  echo "$TIP"
}
node() { printf '%s\\n' "$@" >&2; }
`;
  for (const [CHECKOUT, TIP, expected] of [['abc', 'abc', true], ['abc', 'def', false], ['def', 'abc', false], ['def', 'def', false]]) {
    const result = runStep(cadence, doubles, { CHECKOUT, TIP, GITHUB_SHA: 'abc', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_NAME: 'workflow_dispatch' });
    assert.equal(result.stderr, expected ? 'scripts/ci-release-cadence.mjs\n--scheduled\n--automatic\n' : '');
    if (!expected) assert.equal(result.stdout.trim(), '::notice::Main moved after refresh; the next cadence check will retry');
  }
  const result = runStep(legacy, 'gh() { printf "%s\\n" "$@"; }', { PR: '42', REPO: 'o/r' });
  assert.deepEqual(result.stdout.trim().split('\n'), ['pr', 'edit', '42', '--repo', 'o/r', '--add-label', QUEUE_LABEL]);
});

test('actual refresh shell and cadence CLI queue exactly once, honouring current-window history even on dispatch', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'cadence-workflow-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const writes = join(tmp, 'writes.jsonl');
  // Fix the clock in the child only; exercise the actual CLI and jq selectors.
  const clock = join(tmp, 'clock.mjs');
  writeFileSync(clock, `const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : ['2026-12-02T13:00:00Z'])); }
  static now() { return RealDate.parse('2026-12-02T13:00:00Z'); }
};\n`);
  writeFileSync(join(tmp, 'gh'), `#!/bin/bash
set -eu
[ "$1" = api ] || exit 99
shift
if [ "$1" = --paginate ]; then shift; fi
endpoint="$1"
shift
case "$endpoint" in
  repos/o/r/commits/main) raw='{"sha":"abc"}' ;;
  repos/o/r/pulls?state=open*) raw='[{"number":42,"draft":false,"head":{"sha":"prsha"},"labels":[]}]' ;;
  repos/o/r/pulls?state=closed*) raw='[]' ;;
  repos/o/r/issues/42/events?*)
    if [ "$SERVED" = true ]; then
      raw='[{"event":"unlabeled","created_at":"2026-12-02T09:10:00Z","actor":{"type":"User"},"label":{"name":"queue"}}]'
    else
      raw='[]'
    fi ;;
  repos/o/r/commits/prsha/check-runs?*) raw='{"check_runs":[{"name":"build","status":"completed","conclusion":"success","app":{"slug":"github-actions"}}]}' ;;
  repos/o/r/commits/prsha/status?*) raw='{"statuses":[]}' ;;
  repos/o/r/pulls/42) raw='{"number":42,"draft":false,"head":{"sha":"prsha"},"labels":[]}' ;;
  repos/o/r/issues/42/labels)
    printf '%s\\n' "$endpoint" "$@" >> "$WRITES"
    exit 0 ;;
  *) echo "Unexpected fixture API endpoint: $endpoint" >&2; exit 99 ;;
esac
[ "$1" = --jq ] || exit 99
printf '%s' "$raw" | jq -c -r "$2"
`, { mode: 0o755 });
  for (const SERVED of ['true', 'false']) {
    writeFileSync(writes, '');
    const result = runStep(cadence, 'git() { echo abc; }', {
      PATH: tmp + ':' + process.env.PATH, NODE_OPTIONS: '--import=' + clock,
      WRITES: writes, SERVED, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'abc',
      REPO: 'o/r', CI_RELEASE_LANE: 'on', CI_RELEASE_CADENCE: 'on', GITHUB_EVENT_NAME: 'workflow_dispatch',
    });
    assert.equal(result.stderr, '');
    assert.equal(readFileSync(writes, 'utf8'), SERVED === 'true' ? '' : 'repos/o/r/issues/42/labels\n-f\nlabels[]=queue\n');
  }
});

test('#13830 the retired fence holds nothing: the production command reports fenced=false', t => {
  assert.equal(recoveryFence(), null);
  const tmp = mkdtempSync(join(tmpdir(), 'cadence-fence-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const output = join(tmp, 'fence-output');
  runStep(version.jobs.prepare.steps.find(s => s.id === 'fence'), '', { GITHUB_OUTPUT: output });
  assert.equal(readFileSync(output, 'utf8'), 'fenced=false\n');
});

test('freshness drafts a stale PR without touching queue labels; ready PR gets success status', () => {
  const judge = workflow('release-pr-freshness.yml').jobs.freshness.steps.find(s => s.env?.FENCED);
  const doubles = `
git() { echo mainsha; }
node() { return "$VERDICT"; }
gh() {
  case "$2" in
    */pulls[?]*) echo '{"number":42,"draft":false,"head":{"sha":"prsha"}}' ;;
    */commits/main) echo mainsha ;;
    */pulls/42) echo prsha ;;
    ready) printf '%s\\n' "$@" >&2 ;;
    */statuses/prsha) printf '%s\\n' "$@" >&2 ;;
    *) return 99 ;;
  esac
}
`;
  for (const [VERDICT, state] of [['1', 'failure'], ['3', 'failure'], ['0', 'success']]) {
    const result = runStep(judge, doubles, { REPO: 'o/r', OWNER: 'o', FENCED: 'false', VERDICT });
    const status = ['api', 'repos/o/r/statuses/prsha', '-f', 'state=' + state, '-f', 'context=Version Packages freshness v2', '-f',
      VERDICT === '3' ? 'description=Release baseline unverified against npm or crates.io for mainsha (#5951)' :
      state === 'failure' ? 'description=Stale version inputs, conflict or unverified squash against mainsha (#5951)' : 'description=Base mainsha'];
    assert.deepEqual(result.stderr.trim().split('\n'), state === 'failure' ? ['pr', 'ready', '42', '--repo', 'o/r', '--undo', ...status] : status);
  }
});
