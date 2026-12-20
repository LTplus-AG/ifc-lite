/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830. Temporary recovery of the already merged train, never a generic release dispatch.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pendingChangesets } from './pending-changesets.mjs';
import { CRATES, readWorkspaceVersion } from './crates-io.mjs';
import { readTarget } from '../release-nightly.mjs';

export const repo = 'LTplus-AG/ifc-lite';
export const workflow = '.github/workflows/release.yml';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const trainHash = 'd4e754f5ca3d4c440c2f0c38965dd761a5fc23d96324d686f2a5209cf8dd0f8a';
const bytes = readFileSync(new URL('./param-recovery-train.json', import.meta.url));
assert.equal(digest(bytes), trainHash);
export const train = JSON.parse(bytes);
const main = 'refs/heads/main';
const maintainer = { login: 'louistrue', id: 78563314 };
// #14045 owns the version and server tag. #14145 owns the package bytes.
export const packageHead = 'ddb1da6e8c6af63c79574c299dddcd3d74940921';
export const packageTree = '20f0e2f2485e2ac461904f32669afb3047b4451c';
const landingBase = '4dbcf08ec078d028fb864b8af5cfb6df996de46d';
const landingTree = '849433c38b5991b3d4b7ffdc57c250ad3ba9a72b';
const updates = [
  workflow,
  '.github/workflows/test-templates.yml',
  'RELEASE.md',
  'scripts/lib/recovery-authority.mjs',
  'scripts/release-nightly.test.mjs',
  'scripts/release-recovery.mjs',
  'scripts/release-recovery.test.mjs',
];
export const command = (tool, args, cwd = process.cwd()) => execFileSync(tool, args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024,
}).trim();
const git = (...args) => command('git', args);
export const github = path => JSON.parse(command('gh', ['api', 'repos/' + repo + '/' + path]));
const shaPattern = /^[a-f0-9]{40}$/;
const id = /^[1-9][0-9]*$/;

export function dispatch(env, inputs) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, main);
  if (env.GITHUB_EVENT_NAME === 'schedule') return 'nightly';
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_ACTOR, maintainer.login);
  assert.equal(env.GITHUB_TRIGGERING_ACTOR, maintainer.login);
  assert.equal(env.GITHUB_ACTOR_ID, String(maintainer.id));
  const { operation, phase, target, review_run, artifact_id, receipt, dry_run, ...extra } = inputs;
  assert.deepEqual(extra, {});
  if (operation === 'nightly') {
    assert.ok(!phase && !target && !review_run && !artifact_id && !receipt);
    return 'nightly';
  }
  assert.ok(['review', 'execute'].includes(operation));
  assert.ok(dry_run === 'false' || dry_run === false);
  assert.ok(['bootstrap', 'continue'].includes(phase));
  assert.match(target, shaPattern);
  assert.equal(target, env.GITHUB_SHA);
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.match(env.GITHUB_RUN_ID, id);
  assert.equal(env.GITHUB_WORKFLOW_REF, repo + '/' + workflow + '@' + main);
  assert.equal(env.GITHUB_WORKFLOW_SHA, target);
  assert.equal(env.GITHUB_REF_PROTECTED, 'true');
  if (operation === 'review') assert.ok(!review_run && !artifact_id && !receipt);
  else {
    assert.match(review_run, id);
    assert.notEqual(review_run, env.GITHUB_RUN_ID);
    assert.match(artifact_id, id);
    assert.match(receipt, /^[a-f0-9]{64}$/);
  }
  return operation;
}

// Fail closed on an unknown checkout, including on pushes after a version edits
// its way out of the guard. Retirement requires a reviewed workflow change.
export function pushRoute(version, pending) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(version, train.root, 'retire the recovery fence before another version');
  return pending.length ? 'refresh' : 'inert';
}

export function classify(env, inputs) {
  if (env.GITHUB_EVENT_NAME !== 'push') return dispatch(env, inputs);
  assert.equal(env.GITHUB_REF, main);
  assert.equal(git('rev-parse', 'HEAD'), env.GITHUB_SHA);
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const before = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).before;
  assert.match(before, shaPattern);
  if (before === landingBase) {
    projection(env.GITHUB_SHA, true);
    assert.equal(version, train.root);
    return 'inert';
  }
  assert.equal(git('merge-base', train.versionCommit, 'HEAD'), train.versionCommit);
  return pushRoute(version, pendingChangesets(process.cwd()));
}

export function checkProjection({ parents, baseTree, versionTree, versionParents, ancestor,
  changes, summary, frozenAncestor, dirty, root, cargo, crates, landingPush = false }) {
  assert.equal(baseTree, landingTree);
  assert.equal(ancestor, train.versionCommit, 'version commit missing from landing base');
  assert.equal(versionTree, train.versionTree);
  assert.deepEqual(versionParents, [train.versionParent], 'unexpected #14045 ancestry');
  assert.deepEqual(parents, [landingBase], 'unexpected landing parent');
  assert.deepEqual(changes, updates.map(path => 'M\t' + path), 'unexpected recovery delta');
  assert.equal(summary, '', 'recovery files must retain their modes');
  assert.equal(frozenAncestor, packageHead);
  assert.equal(dirty, '');
  assert.equal(root, train.root);
  assert.equal(cargo, train.cargo);
  // Only the inert push runs from modern main. Recovery must use the frozen ten.
  const expected = [...train.cratesInOrder];
  if (landingPush) expected.splice(expected.indexOf('ifc-lite-wasm'), 0, 'ifc-lite-city-model');
  assert.deepEqual(crates, expected);
}

function projection(head, landingPush = false) {
  const history = ref => git('show', '-s', '--format=%H %T %P', ref).split(' ');
  const delta = flag => git('diff', '--no-renames', flag, landingBase, head, '--');
  checkProjection({
    parents: history(head).slice(2),
    baseTree: git('rev-parse', landingBase + '^{tree}'),
    ancestor: git('merge-base', train.versionCommit, landingBase),
    versionTree: git('rev-parse', train.versionCommit + '^{tree}'),
    versionParents: history(train.versionCommit).slice(2),
    changes: delta('--name-status').split('\n'),
    summary: delta('--summary'),
    frozenAncestor: git('merge-base', packageHead, landingBase),
    dirty: git('status', '--porcelain', '--untracked-files=normal'),
    root: JSON.parse(readFileSync('package.json', 'utf8')).version,
    cargo: readWorkspaceVersion(process.cwd()), crates: CRATES, landingPush,
  });
}

function verifyPackageSource(checkout) {
  assert.equal(checkout('rev-parse', 'HEAD'), packageHead, 'wrong package source');
  assert.equal(checkout('rev-parse', 'HEAD^{tree}'), packageTree, 'wrong package tree');
}

export function source(env, inputs, checkout = git, inspect = projection, target = readTarget, pending = pendingChangesets) {
  const operation = dispatch(env, inputs);
  assert.ok(operation === 'review' || operation === 'execute');
  verifyPackageSource(checkout);
  assert.deepEqual(pending(process.cwd()), [], 'changesets in frozen source');
  const head = env.GITHUB_SHA;
  const tree = checkout('rev-parse', head + '^{tree}');
  assert.equal(env.RECOVERY_TARGET, [head, tree, trainHash].join(':'), 'unreviewed source');
  inspect(head);
  const green = target({ ...env, REPO: repo });
  assert.equal(green.tip.sha, head, 'main moved from the reviewed head');
  assert.equal(green.sha, head, 'main gate is not green on this exact head');
  return { head, tree, packageHead, packageTree, train: trainHash, versionCommit: train.versionCommit, phase: inputs.phase };
}

export function checkArtifact(binding, inputs, run, artifact) {
  assert.equal(String(run.id), inputs.review_run);
  assert.equal(run.path, workflow);
  assert.equal(run.repository.full_name, repo);
  assert.equal(run.head_repository.full_name, repo);
  assert.equal(run.head_branch, 'main');
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.head_sha, binding.head);
  assert.equal(run.run_attempt, 1);
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.equal(String(artifact.id), inputs.artifact_id);
  assert.equal(artifact.expired, false);
  assert.equal(artifact.name, 'review-' + inputs.review_run + '-' + binding.phase);
  assert.equal(artifact.workflow_run.id, run.id);
  assert.equal(artifact.workflow_run.head_sha, binding.head);
}

export function checkProtection(environment, policies, approvals) {
  assert.equal(environment.name, 'release-publish');
  assert.equal(environment.deployment_branch_policy?.custom_branch_policies, true);
  assert.equal(environment.deployment_branch_policy.protected_branches, false);
  assert.equal(policies.total_count, 1);
  assert.deepEqual(policies.branch_policies.map(({ name, type }) => ({ name, type })),
    [{ name: 'main', type: 'branch' }], 'only the exact main branch may deploy');
  assert.equal(environment.id, 15417404548);
  assert.equal(environment.can_admins_bypass, false);
  const rules = environment.protection_rules.filter(r => r.type === 'required_reviewers');
  assert.equal(rules.length, 1);
  const [rule] = rules;
  assert.equal(rule.prevent_self_review, false);
  assert.equal(rule.reviewers.length, 1);
  assert.equal(rule.reviewers[0].type, 'User');
  checkMaintainer(rule.reviewers[0].reviewer);
  const decisions = approvals.filter(a => a.environments.some(e => e.id === environment.id));
  assert.ok(decisions.length, 'missing environment approval');
  for (const decision of decisions) {
    assert.equal(decision.state, 'approved');
    checkMaintainer(decision.user);
  }
}

function checkMaintainer(user) {
  assert.equal(user.type, 'User');
  assert.equal(user.id, maintainer.id);
  assert.equal(user.login, maintainer.login);
}

export function verifyWindow(binding, inputs, run, approval, hold, queue, tip, now) {
  const unit = { ...binding, run, review: inputs.review_run, artifact: inputs.artifact_id, receipt: inputs.receipt };
  const scope = binding.phase === 'bootstrap' ? 'five-only' : 'remaining-npm+crates+tags+releases';
  assert.deepEqual(approval, { ...unit, scope, expires: approval.expires }, 'execution not approved');
  assert.deepEqual(hold, { ...unit, mainHeld: true, since: hold.since, expires: hold.expires }, 'Central hold mismatch');
  for (const expires of [approval.expires, hold.expires]) {
    assert.ok(Number.isSafeInteger(expires) && expires > now, 'expired execution window');
  }
  assert.equal(queue.repo, repo);
  assert.equal(queue.configured, true);
  assert.equal(queue.baseSha, binding.head);
  assert.equal(queue.lastTick?.ok, true);
  assert.ok(now >= queue.lastTick.at && now - queue.lastTick.at < 120000, 'stale queue observation');
  assert.equal(queue.pause?.safety, null, 'safety pause or unknown state');
  const manual = queue.pause.manual;
  assert.equal(manual?.kind, 'manual');
  assert.equal(manual.source, 'command');
  assert.ok(Number.isSafeInteger(hold.since) && hold.since > 0 && hold.since <= queue.lastTick.at);
  assert.equal(manual.since, hold.since, 'Central hold changed');
  assert.deepEqual(queue.batches, [], 'in-flight or landing batch');
  assert.equal(tip, binding.head, 'main moved');
}

// A breach latches this process closed. The workflow also rejects all reruns.
export function windowGuard(read) {
  let stopped = false;
  return () => {
    assert.ok(!stopped, 'recovery stopped, reconcile before new review');
    stopped = true;
    read();
    stopped = false;
  };
}

export function authorize(env, inputs, binding) {
  checkArtifact(binding, inputs, github('actions/runs/' + inputs.review_run), github('actions/artifacts/' + inputs.artifact_id));
  const environment = 'environments/release-publish';
  checkProtection(github(environment), github(environment + '/deployment-branch-policies'),
    github('actions/runs/' + env.GITHUB_RUN_ID + '/approvals'));
  const approval = JSON.parse(env.RECOVERY_APPROVAL);
  const hold = JSON.parse(env.RECOVERY_HOLD);
  const guard = windowGuard(() => {
    verifyPackageSource(git);
    assert.equal(git('status', '--porcelain'), '', 'dirty package source');
    const snapshot = JSON.parse(command('curl', ['--fail', '--silent', '--show-error', '--max-time', '15',
      '-H', 'Cache-Control: no-cache', 'https://queue-bot-prod.louis-6c5.workers.dev/status?format=json']));
    const tip = github('git/ref/heads/main').object.sha;
    console.log('Main observation', tip, 'queue tick', snapshot.lastTick?.at);
    verifyWindow(binding, inputs, env.GITHUB_RUN_ID, approval, hold, snapshot, tip, Date.now());
  });
  guard();
  return guard;
}
