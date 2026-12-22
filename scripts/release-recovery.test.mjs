/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830. No launch of gh, pnpm, cargo, npm, or a network client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { batches as original, cohort } from './release-param-runtime.mjs';
import * as authority from './lib/recovery-authority.mjs';
import { checkArtifact, checkProjection, checkProtection, digest, dispatch, pushRoute,
  repo, source, train, trainHash, verifyWindow, windowGuard, workflow } from './lib/recovery-authority.mjs';
import { metadata, inspectPlan, openReceipt, publishBatches, registryEvidence, remaining, reviewPacks, selectPlan } from './lib/recovery-artifacts.mjs';
import { crates, recover, releaseTags, verifyPublished } from './release-recovery.mjs';

const head = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const phase = 'bootstrap';
const frozen = 'ddb1da6e8c6af63c79574c299dddcd3d74940921';
const frozenTree = '20f0e2f2485e2ac461904f32669afb3047b4451c';
const binding = { head, tree, packageHead: frozen, packageTree: frozenTree, train: trainHash, versionCommit: train.versionCommit, phase };
const owner = { login: 'louistrue', id: 78563314, type: 'User' };
const env = { GITHUB_ACTOR: owner.login, GITHUB_ACTOR_ID: String(owner.id), GITHUB_TRIGGERING_ACTOR: owner.login,
  GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '42', GITHUB_SHA: head, GITHUB_WORKFLOW_SHA: head,
  GITHUB_WORKFLOW_REF: repo + '/' + workflow + '@refs/heads/main', GITHUB_REF_PROTECTED: 'true',
  RECOVERY_TARGET: [head, tree, trainHash].join(':'), RUNNER_TEMP: '/unused' };
const review = { operation: 'review', phase, target: head, dry_run: 'false' };
const inputs = { ...review, operation: 'execute', review_run: '41', artifact_id: '33', receipt: 'c'.repeat(64) };
const pins = new Map([
  ['@ifc-lite/wasm-lifecycle', 'sha512-uhEzyLuQRp4CqZQRHfmaekUi76IG1uzwvpVWqLPizjN3skqoX1u1WGn/IyhnJ9EwsR+sIWnrPDr5bb3YXxE/+w=='],
  ['@ifc-lite/data', 'sha512-TciiPMQoP7FlhGGdkZ69bCTmoK1r4m+nb3A8+i5C/etYNr4tzKyf2xqmnR3CZnM50GB0YzpdPHcBON6pyF6G6A=='],
  ['@ifc-lite/wasm', 'sha512-917gcWHWwS07ZF9cj6HGv5VF53/vRAtHfy/kQ19qIKaw3tBCkK/tUiMh1hIM5wLz5iHlUtsyxMp78M3viaWpiA=='],
]);
const batches = [[cohort[3], cohort[4]], [cohort[5]], [cohort[6]]];
const plan = { version: 1, plan: [...batches, [cohort.at(-1)], remaining] };
const rest = { version: 1, plan: [remaining.slice(0, 15), remaining.slice(15)] };
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, data) => writeFileSync(file, JSON.stringify(data));
const { jobs, on } = parse(readFileSync(workflow, 'utf8'));

test('#13830 1–3: only the reviewed workflow successor with #14145 ancestry', () => {
  const paths = [
    workflow,
    'RELEASE.md',
    'scripts/lib/recovery-artifacts.mjs',
    'scripts/lib/recovery-authority.mjs',
    'scripts/release-recovery.test.mjs',
  ];
  const landing = {
    parents: ['fd810a175e4b40f3c9e766cdc54f45433bd8bf39'],
    baseTree: '85a44da1ab345db25b860a098bed59f7e07312c2',
    versionTree: train.versionTree, versionParents: [train.versionParent], ancestor: train.versionCommit,
    changes: paths.map(path => 'M\t' + path), summary: '',
    frozenAncestor: frozen, dirty: '', root: train.root, cargo: train.cargo, crates: train.cratesInOrder,
  };
  checkProjection(landing);
  const modern = [...train.cratesInOrder];
  modern.splice(8, 0, 'ifc-lite-city-model');
  checkProjection({ ...landing, crates: modern, landingPush: true });
  assert.throws(() => checkProjection({ ...landing, crates: modern }));
  assert.throws(() => checkProjection({ ...landing, landingPush: true }));
  for (const delta of [{ parents: [train.rootVersionCommit] }, { parents: [head] },
    { versionParents: [head] }, { versionParents: [train.versionParent, head] },
    { parents: [train.versionCommit] }, { parents: [...landing.parents, head] },
    { ancestor: head }, { versionTree: tree }, { changes: landing.changes.slice(1) }, { summary: 'mode change 100644 => 100755 RELEASE.md' },
    { changes: ['D\tRELEASE.md', ...landing.changes.slice(1)] }, { changes: [...landing.changes, 'M\t' + workflow] },
    { changes: [...landing.changes, 'M\tscripts/lib/param-recovery-train.json'] },
    { frozenAncestor: head }, { root: '17.2.0' }, { baseTree: tree }, { dirty: 'M package.json' },
    { cargo: '35.0.0' }, { crates: [] }]) {
    assert.throws(() => checkProjection({ ...landing, ...delta }));
  }
  assert.equal(pushRoute(train.root, []), 'inert');
  assert.equal(pushRoute(train.root, ['change.md']), 'refresh');
  assert.throws(() => pushRoute(undefined, []));
  assert.throws(() => pushRoute('17.2.0', []));
  assert.deepEqual(jobs.route.permissions, { contents: 'read' });
  assert.deepEqual(jobs.release.needs, ['route', 'stable-candidate']);
  for (const id of ['verify-npm-publish', 'verify-crates-publish']) {
    const clauses = jobs[id].if.split(' && ');
    assert.equal(clauses[2], "needs.release.result != 'skipped'");
  }
});

test('#13830 4–5: disjoint routes, attempts, checked-out and live SHA, tree and train', () => {
  assert.equal(on.workflow_dispatch.inputs.operation.default, 'nightly');
  assert.equal(dispatch({ ...env, GITHUB_EVENT_NAME: 'schedule' }, {}), 'nightly');
  assert.equal(dispatch(env, { operation: 'nightly', dry_run: true }), 'nightly');
  assert.equal(dispatch(env, review), 'review');
  assert.equal(dispatch(env, inputs), 'execute');
  for (const bad of [{ operation: 'nightly' }, { operation: 'other' }, { dry_run: true }, { operation: 'review' },
    { target: 'bad' }, { phase: '' }, { review_run: '42' }, { artifact_id: '' }, { receipt: '' }]) {
    assert.throws(() => dispatch(env, { ...inputs, ...bad }));
  }
  const check = (delta, rev = frozen, gate = 'success', bytes = frozenTree, pending = []) =>
    source({ ...env, ...delta }, inputs, (_, ref) => {
      if (ref === 'HEAD') return rev;
      if (ref === 'HEAD^{tree}') return bytes;
      assert.equal(ref, head + '^{tree}');
      return tree;
    }, (h, execution) => { assert.equal(h, head); assert.equal(execution, delta.GITHUB_SHA ?? head); }, () => gate, () => pending);
  assert.deepEqual(check({}), binding);
  assert.throws(() => check({}, head), /wrong package source/);
  assert.throws(() => check({}, frozen, undefined, tree), /wrong package tree/);
  assert.throws(() => check({}, frozen, undefined, frozenTree, ['late.md']), /changesets in frozen/);
  for (const bad of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_REF: 'refs/heads/topic' }, { GITHUB_REF_PROTECTED: 'false' },
    { GITHUB_WORKFLOW_REF: 'other' }, { GITHUB_WORKFLOW_SHA: tree }, { GITHUB_REPOSITORY: 'fork/name' },
    { GITHUB_SHA: tree }, { GITHUB_EVENT_NAME: 'push' }, { RECOVERY_TARGET: [head, head, trainHash].join(':') },
    { RECOVERY_TARGET: [head, tree, inputs.receipt].join(':') }]) assert.throws(() => check(bad));
  assert.throws(() => check({}, tree));
  assert.throws(() => check({}, frozen, 'failure'));
  assert.equal(dispatch({ ...env, GITHUB_SHA: tree, GITHUB_WORKFLOW_SHA: tree }, review), 'review');
  assert.deepEqual(check({ GITHUB_SHA: tree, GITHUB_WORKFLOW_SHA: tree }), binding);
});

function published(url) {
  const row = cohort.find(r => decodeURIComponent(url) === 'https://registry.npmjs.org/' + r.name + '/' + r.version);
  if (!row || !pins.has(row.name)) return null;
  return { ...row, dist: { integrity: pins.get(row.name),
    attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } } };
}

test('#13830 partial bootstrap rejects stale plans, changed levels and registry drift', async () => {
  assert.deepEqual(selectPlan(phase, plan), batches);
  assert.throws(() => selectPlan(phase, { version: 1, plan: [...original, [cohort.at(-1)], remaining] }));
  for (const mutate of [p => p.pop(), p => p[0].push(cohort[0]), p => p[0].reverse(),
    p => p[0].push(p[1].pop()), p => { p[0][0].version = '9.9.9'; }]) {
    const changed = structuredClone(plan);
    mutate(changed.plan);
    assert.throws(() => selectPlan(phase, changed));
  }
  for (const name of pins.keys()) {
    for (const change of [() => null, row => ({ ...row, version: '9.9.9' }),
      row => ({ ...row, dist: { ...row.dist, integrity: ('sha512-' + Buffer.alloc(64).toString('base64')) } }),
      row => ({ ...row, dist: { integrity: row.dist.integrity } })]) {
      await assert.rejects(registryEvidence(phase, [], url => {
        const row = published(url);
        return row?.name === name ? change(row) : row;
      }));
    }
  }
  const unexpected = url => decodeURIComponent(url) === 'https://registry.npmjs.org/@ifc-lite/geo/0.2.2'
    ? cohort[3] : published(url);
  await assert.rejects(registryEvidence(phase, [], unexpected), /unexpected version @ifc-lite\/geo/);
});

test('#13830 reject changed public bytes even with the reviewed metadata', async t => {
  const archive = 'https://registry.npmjs.org/@ifc-lite/data/-/data-7.3.1.tgz';
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === archive) return new Response('changed');
    const record = published(url);
    if (!record) return new Response(null, { status: 404 });
    record.dist.tarball = archive;
    return Response.json(record);
  });
  await assert.rejects(registryEvidence(phase, []), /public archive changed @ifc-lite\/data/);
});

test('#13830 6: stale approval cannot turn a review into a publisher', async () => {
  const job = jobs['recovery-review'];
  assert.equal(job.if, "needs.route.outputs.mode == 'review'");
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.permissions, { actions: 'read', checks: 'read', contents: 'read' });
  assert.equal(job.steps[1].with['persist-credentials'], false);
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|changesets\/action/);
  const writes = [];
  const checksum = await recover('review', { ...env, RECOVERY_APPROVAL: 'stale' }, review, {
    check: () => binding, inspect: () => ({ plan }), prepare: () => inputs.receipt,
    permit: () => assert.fail(), writer: () => writes.push('npm'),
  });
  assert.equal(checksum, inputs.receipt);
  assert.deepEqual(writes, []);
  let reads = 0;
  assert.equal((await registryEvidence(phase, [], url => { reads++; return published(url); })).length, 3);
  assert.equal(reads, 59);
  await assert.rejects(registryEvidence(phase, [], () => ({})));
});

test('#13830 7: completed review, immutable artifact and maintainer protection required', () => {
  const repository = { full_name: repo };
  const run = { id: 41, path: workflow, repository, head_repository: repository, head_branch: 'main',
    event: 'workflow_dispatch', head_sha: head, run_attempt: 1, status: 'completed', conclusion: 'success' };
  const artifact = { id: 33, name: 'review-41-bootstrap', expired: false, workflow_run: run };
  checkArtifact(binding, inputs, run, artifact);
  const newer = { ...run, head_sha: tree };
  const moved = { ...artifact, workflow_run: newer };
  const equivalent = (from, to) => assert.deepEqual([from, to], [head, tree]);
  checkArtifact(binding, inputs, newer, moved, equivalent);
  assert.throws(() => checkArtifact(binding, inputs, newer, artifact, equivalent));
  assert.throws(() => checkArtifact(binding, inputs, newer, moved, () => { throw Error('drift'); }), /drift/);
  for (const delta of [{ run_attempt: 2 }, { conclusion: 'cancelled' }, { path: 'other' }]) {
    assert.throws(() => checkArtifact(binding, inputs, { ...run, ...delta }, artifact));
  }
  for (const delta of [{ id: 34 }, { expired: true }, { name: 'review-41-continue' }, { workflow_run: { id: 42 } }]) {
    assert.throws(() => checkArtifact(binding, inputs, run, { ...artifact, ...delta }));
  }
  const policy = { custom_branch_policies: true, protected_branches: false };
  const rule = { type: 'required_reviewers', prevent_self_review: false, reviewers: [{ type: 'User', reviewer: owner }] };
  const live = { id: 15417404548, can_admins_bypass: false, name: 'release-publish', deployment_branch_policy: policy,
    protection_rules: [{ type: 'branch_policy' }] };
  const protection = { ...live, protection_rules: [...live.protection_rules, rule] };
  const main = { name: 'main', type: 'branch', id: 22 };
  const policies = { total_count: 1, branch_policies: [main] };
  const approvals = [{ state: 'approved', user: owner, environments: [{ id: live.id }] }];
  checkProtection(protection, policies, approvals);
  assert.throws(() => checkProtection(live, policies, approvals));
  assert.throws(() => checkProtection(protection, policies, []));
  assert.throws(() => checkProtection(protection, policies, [{ ...approvals[0], state: 'rejected' }]));
  assert.throws(() => checkProtection(protection, policies, [{ ...approvals[0], environments: [{ id: 2 }] }]));
  for (const change of [{ prevent_self_review: true }, { reviewers: [] }]) {
    assert.throws(() => checkProtection({ ...live, protection_rules: [{ ...rule, ...change }] }, policies, approvals));
  }
  for (const value of [null, { ...policy, protected_branches: true }, { ...policy, custom_branch_policies: false }]) {
    assert.throws(() => checkProtection({ ...protection, deployment_branch_policy: value }, policies, approvals));
  }
  for (const change of [{ total_count: 2 }, { branch_policies: [] }, { branch_policies: [main, main] },
    { branch_policies: [{ ...main, type: 'tag' }] }, { branch_policies: [{ ...main, name: 'main*' }] }]) {
    assert.throws(() => checkProtection(protection, { ...policies, ...change }, approvals));
  }
  assert.throws(() => checkProtection(protection, undefined, approvals));
});

// Exercise actual archive validation, copying and argument construction. Package
// contents are synthetic fixtures, not evidence about the built release.
function packs(t, mode) {
  const dir = mkdtempSync(join(tmpdir(), 'offline-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'approved-packs');
  // #14045: model the historical source tree alongside its archives. The
  // checkout may already contain the next train's package versions.
  const sourceFile = name => join(dir, 'packages', name.split('/')[1], 'package.json');
  if (mode === phase) {
    for (const { name, version } of original.flat()) {
      mkdirSync(dirname(sourceFile(name)), { recursive: true });
      const manifest = read('packages/' + name.split('/')[1] + '/package.json');
      write(sourceFile(name), { ...manifest, version });
      for (const [dep, range] of Object.entries(manifest.dependencies ?? {})) {
        if (range !== 'workspace:^' || cohort.some(row => row.name === dep)) continue;
        mkdirSync(dirname(sourceFile(dep)), { recursive: true });
        write(sourceFile(dep), read('packages/' + dep.split('/')[1] + '/package.json'));
      }
    }
    t.mock.method(process, 'cwd', () => dir);
  }
  const b = { ...binding, phase: mode };
  const state = { plan: mode === phase ? plan : rest, prerequisites: [] };
  state.selected = selectPlan(mode, state.plan);
  const hash = reviewPacks(path, b, '41', state, (tool, args) => {
    assert.equal(tool, 'pnpm');
    assert.deepEqual(args.slice(0, 4), ['exec', 'changeset', 'pack', '--from-publish-plan']);
    const expected = read(args[4]);
    const out = args[6];
    mkdirSync(join(out, 'packages'), { recursive: true });
    for (const row of expected.plan.flat()) {
      const tmp = join(dir, row.name);
      const folder = join(tmp, 'package');
      mkdirSync(folder, { recursive: true });
      const manifest = cohort.some(r => r.name === row.name) ? read(sourceFile(row.name)) :
        { name: row.name, version: row.version, publishConfig: { access: 'public' } };
      for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
        if (range === 'workspace:^') manifest.dependencies[name] = '^' + read(sourceFile(name)).version;
      }
      write(join(folder, 'package.json'), manifest);
      const add = target => {
        if (typeof target === 'string') {
          const f = join(folder, target);
          mkdirSync(join(f, '..'), { recursive: true });
          if (f !== join(folder, 'package.json')) write(f, 'fixture');
        } else if (target && typeof target === 'object') Object.values(target).forEach(add);
      };
      add([manifest.main, manifest.types, manifest.exports, manifest.bin, 'pkg-core/ifc-lite.js', 'pkg-core/ifc-lite_bg.wasm']);
      const file = 'packages/' + row.name.replace('@ifc-lite/', 'ifc-lite-') + '-' + row.version + '.tgz';
      const archive = join(out, file);
      execFileSync('tar', ['-czf', archive, '-C', tmp, 'package']);
      row.tarball = { path: file, integrity: 'sha256-' + createHash('sha256').update(readFileSync(archive)).digest('base64') };
    }
    write(join(out, 'publish-plan.json'), expected);
  });
  const request = { ...inputs, phase: mode, receipt: hash };
  const receipt = openReceipt(path, b, request);
  const writes = [];
  const publish = args => {
    assert.deepEqual(args.slice(0, 4), ['exec', 'changeset', 'publish', '--from-pack-dir']);
    assert.equal(args.at(-1), '--no-git-tag');
    const { plan: [batch] } = read(join(args[4], 'publish-plan.json'));
    writes.push(batch.map(r => r.name));
  };
  const registry = async url => {
    const { name, version, tarball } = receipt.evidence.plan.flat().find(row =>
      decodeURIComponent(url) === 'https://registry.npmjs.org/' + row.name + '/' + row.version);
    assert.ok(new Set(writes.at(-1)).has(name), 'read back the current batch before starting another');
    const bytes = readFileSync(join(path, 'packs', tarball.path));
    return { name, version, dist: { integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') } };
  };
  return { path, request, receipt, writes, publish, state, registry, sourceFile };
}

test('#14045 a source version change after review blocks the first write', async t => {
  const { path, receipt, request, writes, publish, registry, sourceFile } = packs(t, phase);
  const file = sourceFile('@ifc-lite/geo');
  write(file, { ...read(file), version: '99.0.0' });
  assert.throws(() => openReceipt(path, binding, request), /99\.0\.0/);
  await assert.rejects(publishBatches(path, receipt, () => {}, publish, registry), /99\.0\.0/);
  assert.deepEqual(writes, []);
});

test('#13830 8 + 13: exactly 2/1/1, stop on corruption, partial failure and a lost approval', async t => {
  const { path, request, receipt, writes, publish, registry } = packs(t, phase);
  assert.equal(receipt.manifests.length, 4);
  assert.throws(() => openReceipt(path, binding, inputs));
  assert.throws(() => openReceipt(path, binding, { ...request, review_run: '45' }));
  let valid = false;
  const guard = windowGuard(() => assert.ok(valid));
  await assert.rejects(publishBatches(path, receipt, guard, publish, registry));
  valid = true;
  assert.throws(guard);
  assert.deepEqual(writes, []);
  await publishBatches(path, receipt, () => {}, publish, registry);
  assert.deepEqual(writes, batches.map(batch => batch.map(r => r.name)));
  writes.length = 0;
  const live = windowGuard(() => assert.ok(valid));
  await assert.rejects(publishBatches(path, receipt, live, args => { publish(args); valid = false; }, registry));
  valid = true;
  assert.throws(live);
  assert.equal(writes.length, 1);
  await assert.rejects(publishBatches(path, receipt, () => {}, args => { publish(args); throw Error('partial'); }, registry), /partial/);
  assert.equal(writes.length, 2);
  write(join(path, 'packs', receipt.evidence.plan[0][0].tarball.path), 'different');
  assert.throws(() => openReceipt(path, binding, request));
});

test('#14368 continuation verifies the unscoped create-ifc-lite tarball', async t => {
  const { name, version } = remaining.find(row => row.name === 'create-ifc-lite');
  const url = 'https://registry.npmjs.org/create-ifc-lite/' + version;
  const tarball = 'https://registry.npmjs.org/create-ifc-lite/-/create-ifc-lite-' + version + '.tgz';
  const bytes = Buffer.from('reviewed CLI tarball');
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === url) return Response.json({ name, version, dist: { integrity, tarball } });
    assert.equal(path, tarball);
    return new Response(bytes);
  });
  assert.equal((await metadata(url, { name, version, integrity })).dist.integrity, integrity);
});

test('#13830 after upload the registry can advertise a tarball before serving it', async t => {
  const { name, version } = cohort[3];
  const bytes = Buffer.from('reviewed archive');
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const expected = { name, version, integrity };
  const url = 'https://registry.npmjs.org/@ifc-lite%2fgeo/' + version;
  const tarball = 'https://registry.npmjs.org/@ifc-lite/geo/-/geo-' + version + '.tgz';
  let archive = null;
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === url) return Response.json({ name, version, dist: { integrity, tarball } });
    assert.equal(path, tarball);
    return new Response(archive, { status: archive ? 200 : 404 });
  });
  assert.equal(await metadata(url, expected), null);
  await assert.rejects(metadata(url, { ...expected, integrity: 'wrong' }), /integrity mismatch/);
  archive = Buffer.from('unexpected bytes');
  await assert.rejects(metadata(url, expected), /public archive changed/);
  archive = bytes;
  assert.equal((await metadata(url, expected)).dist.integrity, integrity);
});

test('#13830 delayed visibility retries reads only and checks the approval expiry', async t => {
  const { path, receipt, writes, publish, registry } = packs(t, phase);
  let missing = 8;
  let waits = 0;
  const delayed = async url => missing-- > 0 ? null : registry(url);
  await publishBatches(path, receipt, () => {}, publish, delayed, async ms => {
    assert.equal(ms, 15000);
    assert.equal(writes.length, 1);
    waits++;
  });
  assert.equal(waits, 8);
  assert.deepEqual(writes, batches.map(batch => batch.map(row => row.name)));
  writes.length = 0;
  let held = true;
  await assert.rejects(publishBatches(path, receipt, () => assert.ok(held, 'lost approval'),
    publish, async () => null, async () => { held = false; }), /lost approval/);
  assert.equal(writes.length, 1);
});

test('#13843 a zero exit cannot advance past missing or mismatched registry bytes', async t => {
  const { path, receipt, writes, publish, registry, state, request } = packs(t, phase);
  for (const [target, change, expectedBatches] of [
    ['geo', row => ({ ...row, dist: { integrity: 'sha512-' + Buffer.alloc(64).toString('base64') } }), 1],
    ['mutations', () => null, 1],
    ['pointcloud', row => ({ ...row, version: '0.0.0' }), 2],
    ['ifcx', () => { throw Error('read failed'); }, 3],
  ]) {
    writes.length = 0;
    const services = {
      check: () => binding, permit: () => () => {}, open: () => receipt, inspect: () => state,
      invoke: (_, args) => publish(args),
      writer: (...args) => publishBatches(...args, async () => {}),
      read: async url => {
        const row = await registry(url);
        return row.name === '@ifc-lite/' + target ? change(row) : row;
      },
    };
    await assert.rejects(recover('npm', { ...env, RUNNER_TEMP: join(path, '..') }, request, services),
      /registry mismatch|read failed/);
    assert.deepEqual(writes, batches.slice(0, expectedBatches).map(batch => batch.map(r => r.name)));
  }
});

test('#13830 9: require all eight exact registry identities and seven provenance records', async () => {
  const integrity = 'sha512-' + Buffer.alloc(64).toString('base64');
  const installed = cohort.map(r => [r.name, r.version, pins.get(r.name) ?? integrity]);
  const record = url => {
    const row = cohort.find(r => decodeURIComponent(url) === 'https://registry.npmjs.org/' + r.name + '/' + r.version);
    return row ? { ...row, dist: { integrity: pins.get(row.name) ?? integrity, attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } } } : null;
  };
  const prerequisites = await registryEvidence('continue', installed, record);
  assert.equal(prerequisites.length, 8);
  for (const pkg of ['param-runtime', 'wasm-lifecycle']) {
    await assert.rejects(registryEvidence('continue', installed, url => {
      const row = record(url);
      return row?.name === '@ifc-lite/' + pkg ? null : row;
    }));
  }
  await assert.rejects(registryEvidence('continue', installed.slice(1), record));
  await assert.rejects(registryEvidence('continue', installed, url => {
    const row = record(url);
    return row?.name === '@ifc-lite/ifcx' ? { ...row, dist: { integrity } } : row;
  }));
  const receipt = { prerequisites, evidence: { plan: [] } };
  const latest = new Map(cohort.map(r => ['https://registry.npmjs.org/-/package/' + r.name.replace('/', '%2f') + '/dist-tags', { latest: r.version }]));
  const live = url => latest.get(url) ?? record(url);
  await verifyPublished(receipt, '', live);
  await assert.rejects(verifyPublished(receipt, '', url => latest.has(url)
    ? { latest: '0.0.0' } : record(url)), /latest drift/);
  await assert.rejects(verifyPublished(receipt, '', url => ({ ...live(url), dist: { integrity: 'other' } })));
});

test('#13830 after 50874252583 continuation verifies npm without launching a writer', async t => {
  const { path, request, receipt } = packs(t, 'continue');
  const opts = { ...env, RECOVERY_EIGHT: digest(JSON.stringify(receipt.prerequisites)), RUNNER_TEMP: join(path, '..') };
  const services = { check: () => receipt.binding, permit: () => () => {}, writer: assert.fail,
    inspect: assert.fail, invoke: assert.fail, crateWriter: assert.fail, tagWriter: assert.fail };
  await assert.rejects(recover('npm', opts, request, services), /missing pinned npm evidence/);
  for (const row of [cohort[0], cohort.at(-1), { ...remaining[0], tag: 'nightly' }]) {
    assert.throws(() => selectPlan('continue', { version: 1, plan: [...rest.plan, [row]] }));
  }
  assert.throws(() => selectPlan('continue', { version: 1, plan: rest.plan.slice(1) }));
  for (const stage of ['crates', 'tags', 'review']) await assert.rejects(recover(stage, env, inputs, { check: () => binding, permit: () => assert.fail() }));
  const { publishedCrates, lastCrates } = await import('./lib/recovery-artifacts.mjs');
  const events = [];
  const read = url => {
    const name = url.split('/').at(-2);
    events.push(name);
    const checksum = publishedCrates[name];
    return checksum ? { version: { crate: name, num: train.cargo, yanked: false, checksum } } : null;
  };
  const checked = { ...services, open: (dir, b, i, final) => { assert.equal(final, true); return receipt; },
    verify: () => events.push('npm'), tags: () => events.push('tags'), read };
  await assert.rejects(recover('npm', opts, request, { ...checked, permit: () => { throw Error('unauthorized'); } }), /unauthorized/);
  await recover('npm', opts, request, checked);
  assert.deepEqual(events, ['npm', 'tags', ...train.cratesInOrder]);
  for (const drift of [null, { yanked: true }, { checksum: 'different' }]) {
    await assert.rejects(recover('crates', opts, request, { ...checked, read: url => {
      const data = read(url);
      return drift ? { version: { ...data.version, ...drift } } : null;
    } }), /crate drift|strictly equal/);
  }
  await assert.rejects(recover('crates', opts, request, { ...checked, read: url => read(url) ?? {} }), /unexpected crate/);
  await assert.rejects(recover('tags', opts, request, checked), /strictly equal/);
  assert.deepEqual(lastCrates, ['ifc-lite-ifcx-kernel', 'ifc-lite-wasm', 'ifc-lite-geometry-runtime']);
});

test('#13830 Cargo receives a non-cacheable credential only for the approved kernel upload', async () => {
  const registry = { 'index-url': 'https://github.com/rust-lang/crates.io-index', name: 'crates-io' };
  const approved = { v: 1, kind: 'get', operation: 'publish', registry, name: 'ifc-lite-ifcx-kernel',
    vers: '35.1.0', cksum: '59920793e3669522ff993ad43864a01cb6642718673431b2afc51e3b4581a627' };
  const rejected = [{ name: 'other' }, { vers: '35.0.0' }, { cksum: '0'.repeat(64) },
    { cksum: undefined }, { operation: 'yank' }, { kind: 'login' }, { v: 2 },
    { registry: { 'index-url': 'https://invalid.example/' } }];
  const requests = [{ operation: 'read' }, ...rejected, {}].map(delta => JSON.stringify({ ...approved, ...delta }));
  // Cargo puts --cargo-plugin BEFORE any configured arguments (#13830).
  const { kernelProviderConfig } = await import('./release-recovery.mjs');
  const [program, ...args] = JSON.parse(kernelProviderConfig());
  const runProvider = token => execFileSync(program, ['--cargo-plugin', ...args], {
    input: requests.join('\n') + '\n', encoding: 'utf8', env: { PATH: process.env.PATH, RECOVERY_KERNEL_TOKEN: token },
  }).trim().split('\n').map(line => JSON.parse(line));
  const [hello, probe, ...results] = runProvider('test-only');
  assert.deepEqual(hello, { v: [1] });
  assert.equal(probe.Ok.cache, 'never');
  assert.notEqual(probe.Ok.token, 'test-only');
  assert.deepEqual(results.pop(), { Ok: { kind: 'get', cache: 'never', operation_independent: false, token: 'test-only' } });
  assert.equal(results.length, rejected.length);
  for (const result of results) assert.equal(result.Err.kind, 'other');
  assert.equal(runProvider('').at(-1).Err.kind, 'other');
});

test('#13830 11: fail-closed crate precheck, expiry and exact crate order', async () => {
  const writes = [];
  const token = { CARGO_REGISTRY_TOKEN: 'fixture', CRATES_TOKEN_MINTED_AT_MS: String(Date.now()) };
  const publish = (tool, args) => { assert.equal(tool, 'cargo'); writes.push(args[2]); };
  const guard = () => {};
  const offline = async options => {
    const { publishAllCrates } = await import('./release-crates.mjs');
    return publishAllCrates({ ...options, indexCheckFn: () => true });
  };
  await assert.rejects(crates({ ...token, CRATES_TOKEN_MINTED_AT_MS: '1' }, guard, () => null, publish, offline));
  await assert.rejects(crates(token, guard, () => { throw Error('unreadable'); }, publish, offline));
  await assert.rejects(crates(token, guard, () => ({}), publish, offline));
  assert.deepEqual(writes, []);
  await crates(token, guard, () => null, publish, offline);
  assert.deepEqual(writes, ['ifc-lite-ifcx-kernel', 'ifc-lite-wasm', 'ifc-lite-geometry-runtime']);
});

test('#13830 11: no tag on failed verification or existing ref, exact sidecar and version targets', async () => {
  assert.equal(jobs['recovery-scaffolds'].with['frozen-recovery'], true);
  for (const id of ['recovery-review', 'recovery-execute', 'recovery-tags']) {
    const steps = jobs[id].steps;
    assert.equal(steps[1].with['fetch-depth'], 0);
    assert.equal(steps[2].run, jobs['recovery-review'].steps[2].run);
    assert.equal(steps[2].shell, 'bash');
  }
  const job = jobs['recovery-execute'];
  assert.equal(job.environment, jobs['recovery-tags'].environment);
  assert.equal(job.if, "needs.route.outputs.mode == 'execute'");
  const steps = job.steps.slice(job.steps.findIndex(s => s.run === 'node "$RECOVERY_CONTROLLER/scripts/release-recovery.mjs" npm') + 1);
  assert.ok(steps.length);
  for (const step of steps) assert.equal(step.if, "inputs.phase == 'continue'");
  assert.deepEqual(steps.filter(s => s.run && s.id !== 'minted').map(s => s.run.split(' --')[0]),
    ['node scripts/verify-npm-publish.js', 'pnpm check:rust-semver', 'node "$RECOVERY_CONTROLLER/scripts/release-recovery.mjs" crates',
      'node scripts/verify-crates-publish.js']);
  assert.equal(jobs['recovery-scaffolds'].uses, './.github/workflows/test-templates.yml');
  assert.deepEqual(jobs['recovery-tags'].needs, ['recovery-execute', 'recovery-scaffolds']);
  assert.equal(jobs['recovery-tags'].environment, 'release-publish');
  const b = { ...binding, phase: 'continue' };
  const writes = [];
  const invoke = (...args) => writes.push(args);
  const resolve = (_, path) => path === 'package.json' ? train.rootVersionCommit : train.versionCommit;
  const tag = 'server-v' + train.serverBin;
  const hash = 'b'.repeat(64);
  const assets = ['linux-x64', 'linux-arm64', 'linux-x64-musl', 'darwin-x64', 'darwin-arm64', 'win32-x64']
    .flatMap(t => ['', '.sha256'].map(ext => 'ifc-lite-server-' + t + (t.startsWith('win') ? '.zip' : '.tar.gz') + ext))
    .map((name, i) => ({ name, id: i + 1, size: 99, state: 'uploaded', digest: 'sha256:' + hash }));
  const release = { tag_name: tag, draft: false, prerelease: false, assets };
  const endpoint = 'repos/' + repo + '/releases/tags/' + tag;
  const readRef = (tool, args) => {
    if (tool === 'pnpm') return write(args.at(-1), plan);
    if (tool === 'git') return args.length === 4 ? train.rootVersionCommit + '\t' + args.at(-1) : train.versionCommit + '\trefs/tags/' + tag;
    if (args[1] === endpoint) return JSON.stringify(release);
    return hash + '  ' + assets[Number(args[1].split('/').at(-1)) - 2].name;
  };
  const inspect = run => inspectPlan(binding, undefined, run, published);
  assert.deepEqual((await inspect(readRef)).selected, batches);
  await assert.rejects(inspect(() => ''), /unexpected release refs/);
  await assert.rejects(inspect(() => train.rootVersionCommit + '\trefs/tags/' + tag), /unexpected release refs/);
  assert.throws(() => releaseTags(b, () => {}, () => train.versionCommit, invoke, readRef));
  assert.throws(() => releaseTags(b, () => {}, resolve, invoke, () => ''), /unexpected release refs/);
  for (const bad of [{ draft: true }, { prerelease: true }, { tag_name: 'other' },
    ...assets.map(a => ({ assets: assets.filter(b => a !== b) }))]) {
    const drift = (tool, args) => args[1] === endpoint ? JSON.stringify({ ...release, ...bad }) : readRef(tool, args);
    await assert.rejects(inspect(drift));
    assert.throws(() => releaseTags(b, () => {}, resolve, invoke, drift));
  }
  const mismatch = (tool, args) => tool === 'gh' && args[1] !== endpoint ? 'bad' : readRef(tool, args);
  await assert.rejects(inspect(mismatch), /bad checksum/);
  assert.throws(() => releaseTags(b, () => {}, resolve, invoke, mismatch), /bad checksum/);
  assert.throws(() => releaseTags(b, () => {}, resolve, invoke, () => 'tag already exists'));
  assert.throws(() => releaseTags(b, () => {}, () => head, invoke, readRef));
  assert.throws(() => releaseTags(b, () => { throw Error('approval lost'); }, resolve, invoke, readRef));
  assert.deepEqual(writes, []);
  releaseTags(b, () => {}, resolve, invoke, readRef);
  assert.equal(writes.length, 2);
  const packages = train.npm.map(row => 'refs/tags/' + row.name + '@' + row.version);
  const releases = ['refs/tags/v17.1.0'];
  assert.equal(packages.length, 49);
  assert.deepEqual(writes[0], ['git', ['push', '--atomic',
    ...[...packages, ...releases].map(ref => '--force-with-lease=' + ref + ':'),
    'origin', ...packages.map(ref => frozen + ':' + ref),
    ...releases.map(ref => train.rootVersionCommit + ':' + ref)]]);
  assert.deepEqual(writes.slice(1).map(([, args]) => args[2]), ['v17.1.0']);
});

test('#13830 a later main can execute the receipt only with the same release controller', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'controller-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = path => {
    mkdirSync(join(cwd, dirname(path)), { recursive: true });
    writeFileSync(join(cwd, path), 'change');
    git('add', path);
    git('-c', 'user.name=Release', '-c', 'user.email=test@example.org', 'commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  };
  const reviewed = commit('README.md');
  const later = commit('apps/viewer/change');
  authority.verifyController(reviewed, later, git);
  assert.throws(() => authority.verifyController(later, reviewed, git), /descendant/);
  let parent = later;
  for (const path of [workflow, '.github/workflows/test-templates.yml', 'scripts/release-recovery.mjs',
    'scripts/lib/recovery-artifacts.mjs', 'scripts/lib/recovery-authority.mjs', 'scripts/lib/param-recovery-train.json']) {
    const changed = commit(path);
    assert.throws(() => authority.verifyController(parent, changed, git), /controller changed/);
    parent = changed;
  }
});

test('#13830 candidate CI follows the reviewed push even when a newer tip is green', () => {
  const run = { id: 12, status: 'completed', check_suite_id: 23, run_attempt: 1 };
  const gate = (conclusion, count = 1) => authority.candidateGate(head, path => {
    if (path === 'actions/runs/12') return run;
    const { pathname, searchParams } = new URL(path, 'https://api.github.com/');
    if (pathname === '/check-suites/23/check-runs') {
      assert.equal(searchParams.get('check_name'), 'Build + WASM + Rust + Node');
      return { total_count: count, check_runs: [{ conclusion }] };
    }
    assert.equal(pathname, '/actions/workflows/test.yml/runs');
    assert.equal(searchParams.get('head_sha'), head);
    assert.equal(searchParams.get('event'), 'push');
    assert.equal(searchParams.get('branch'), 'main');
    return { total_count: 1, workflow_runs: [run] };
  });
  assert.equal(gate('success'), 'success');
  assert.equal(gate('failure'), 'failure');
  assert.throws(() => gate('success', 2), /ambiguous/);
});

test('#13830 one approval binds execution SHA, reviewed candidate, scope, receipt and expiry', () => {
  const a = { ...binding, executionHead: tree, run: '42', review: '41', artifact: '33',
    receipt: inputs.receipt, expires: 400000, scope: 'four-only' };
  const continuation = { ...binding, phase: 'continue' };
  const next = { ...a, phase: 'continue', scope: 'final-three-crates+tags+releases' };
  verifyWindow(continuation, inputs, '42', tree, next, 200010);
  assert.throws(() => verifyWindow(continuation, inputs, '42', tree,
    { ...next, scope: 'remaining-npm+crates+tags+releases' }, 200010));
  const check = delta => verifyWindow(binding, inputs, '42', tree, { ...a, ...delta }, 200010);
  check();
  for (const delta of [{ scope: 'seven-only' }, { executionHead: head }, { packageHead: head },
    { packageTree: tree }, { head: tree }, { run: '43' }, { phase: 'continue' }, { review: '43' },
    { artifact: '34' }, { receipt: 'other' }, { expires: 200010 }, { mainHeld: true }]) {
    assert.throws(() => check(delta));
  }
});

test('#13830 solo recovery requires the named maintainer, pinned environment and an actual approval', () => {
  for (const request of [review, inputs, { ...inputs, phase: 'continue' }, { operation: 'nightly' }]) {
    for (const delta of [{ GITHUB_ACTOR: 'other' }, { GITHUB_ACTOR_ID: '1' }, { GITHUB_TRIGGERING_ACTOR: 'other' }]) {
      assert.throws(() => dispatch({ ...env, ...delta }, request));
    }
  }
  assert.throws(() => dispatch(env, { ...inputs, operation: 'solo' }));
  const rule = { type: 'required_reviewers', prevent_self_review: false, reviewers: [{ type: 'User', reviewer: owner }] };
  const environment = { name: 'release-publish', id: 15417404548, can_admins_bypass: false, protection_rules: [rule],
    deployment_branch_policy: { custom_branch_policies: true, protected_branches: false } };
  const policies = { total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] };
  const approval = { state: 'approved', environments: [{ id: environment.id }], user: owner };
  const check = (changes = {}, decisions = [approval]) =>
    checkProtection({ ...environment, ...changes }, policies, decisions);
  check();
  assert.throws(() => check({}, [approval, { ...approval, state: 'rejected' }]));
  for (const change of [{ id: 28 }, { name: 'other' }, { can_admins_bypass: true },
    { can_admins_bypass: undefined }, { protection_rules: [] }]) assert.throws(() => check(change));
  for (const reviewers of [[], [...rule.reviewers, ...rule.reviewers], [{ type: 'Team', reviewer: owner }],
    [{ type: 'User', reviewer: { ...owner, id: 12 } }]]) {
    assert.throws(() => check({ protection_rules: [{ ...rule, reviewers }] }));
  }
  for (const decisions of [[], [{ ...approval, state: 'rejected' }], [{ ...approval, environments: [{ id: 4 }] }],
    [{ ...approval, user: { ...owner, id: 12 } }], [{ ...approval, user: { ...owner, login: 'other' } }]]) {
    assert.throws(() => check({}, decisions));
  }
  for (const name of ['release', 'nightly', 'recovery-execute', 'recovery-tags']) {
    assert.equal(jobs[name].environment, 'release-publish');
  }
});
