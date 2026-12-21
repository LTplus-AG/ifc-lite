/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830. Only the explicit recovery jobs call this entry point.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { authorize, classify, command, digest, dispatch, packageHead, source, train } from './lib/recovery-authority.mjs';
import { archiveIntegrities, inspectPlan, metadata, checkTags, openReceipt, publishBatches,
  reviewPacks } from './lib/recovery-artifacts.mjs';
import { resolveVersionCommit } from './release-tag-commit.mjs';
import { parseTokenMintedAtMs, publishAllCrates } from './release-crates.mjs';

const run = (tool, args) => execFileSync(tool, args, { stdio: 'inherit' });
function tagCommand(tool, args) {
  assert.ok(process.env.RELEASE_PAT, 'release credential missing');
  if (tool === 'git') return run(tool, args);
  // Use the release credential for the root release.
  execFileSync(tool, args, { stdio: 'inherit', env: { ...process.env, GH_TOKEN: process.env.RELEASE_PAT } });
}
const crateURL = name => 'https://crates.io/api/v1/crates/' + name + '/' + train.cargo;

export async function verifyPublished(receipt, dir, read = metadata) {
  const expected = [...receipt.prerequisites, ...archiveIntegrities(receipt, dir)];
  for (const { name, version, integrity } of expected) {
    const record = await read('https://registry.npmjs.org/' + name.replace('/', '%2f') + '/' + version);
    assert.equal(record?.name, name);
    assert.equal(record.version, version);
    assert.equal(record.dist.integrity, integrity, 'published bytes differ for ' + name);
    if (name !== '@ifc-lite/param-runtime') {
      assert.equal(record.dist.attestations?.provenance?.predicateType, 'https://slsa.dev/provenance/v1');
    }
  }
}

// #13830. Louis approved this one archive, not a version range. Verify a
// hosted rehearsal before npm writes. Cargo repacks at publish time, so also
// enforce the checksum on Cargo's actual publish request before authentication.
const kernel = 'ifc-lite-ifcx-kernel';
const kernelHash = '59920793e3669522ff993ad43864a01cb6642718673431b2afc51e3b4581a627';

export function checkKernel(temp) {
  assert.equal(train.cargo, '35.1.0');
  const target = join(temp, 'kernel-rehearsal');
  const packages = ['ifc-lite-core', 'ifc-lite-clash', 'ifc-lite-geometry', kernel];
  run('cargo', ['+stable', 'package', '--locked', '--no-verify', '--target-dir', target,
    ...packages.flatMap(name => ['-p', name])]);
  const file = join(target, 'package', kernel + '-' + train.cargo + '.crate');
  assert.equal(digest(readFileSync(file)), kernelHash, 'unapproved hosted kernel');
  console.log('Verified kernel archive', kernel, train.cargo, kernelHash);
}

// Cargo may request a read credential before it has packaged the crate.
// Never send the publisher credential for that probe or cache its response.
function credential(request) {
  const registry = request.registry?.['index-url'];
  if (request.v !== 1 || request.kind !== 'get' ||
      !['https://github.com/rust-lang/crates.io-index', 'sparse+https://index.crates.io/'].includes(registry)) return;
  if (request.operation === 'read') return 'public-read';
  if (request.operation === 'publish' && request.name === kernel &&
      request.vers === '35.1.0' && request.cksum === kernelHash) return process.env.RECOVERY_KERNEL_TOKEN;
}

async function kernelProvider() {
  const lines = createInterface({ input: process.stdin });
  process.stdout.write('{"v":[1]}\n');
  for await (const line of lines) {
    const token = credential(JSON.parse(line));
    const reply = token ? { Ok: { kind: 'get', token, cache: 'never', operation_independent: false } }
      : { Err: { kind: 'other', message: 'unapproved kernel publication' } };
    process.stdout.write(JSON.stringify(reply) + '\n');
  }
}

function publishCrate(tool, args) {
  if (args[2] !== kernel) return run(tool, args);
  const { CARGO_REGISTRY_TOKEN, ...env } = process.env;
  const provider = JSON.stringify([process.execPath, fileURLToPath(import.meta.url)]);
  execFileSync(tool, ['+stable', ...args, '--registry', 'crates-io', '--config',
    'registry.credential-provider=' + provider], {
    stdio: 'inherit', env: { ...env, RECOVERY_KERNEL_TOKEN: CARGO_REGISTRY_TOKEN },
  });
}

// release-crates ordinarily treats a failed pre-check as advisory. Recovery
// needs positive evidence of absence at each launch, even on a read error.
export async function crates(env, guard, read = metadata, publish = publishCrate, execute = publishAllCrates) {
  const tokenMintedAtMs = parseTokenMintedAtMs(env);
  assert.ok(env.CARGO_REGISTRY_TOKEN && tokenMintedAtMs && tokenMintedAtMs <= Date.now());
  let cleared;
  await execute({
    version: train.cargo, crates: train.cratesInOrder, tokenMintedAtMs,
    preCheckFn: async name => {
      cleared = undefined;
      assert.equal(await read(crateURL(name)), null, 'crate drift');
      cleared = name;
      return false;
    },
    publishFn: name => {
      assert.equal(name, cleared, 'crate not cleared');
      cleared = undefined;
      guard();
      console.log('Attempting crate', name, train.cargo);
      publish('cargo', ['publish', '-p', name, '--locked']);
      guard();
    },
  });
}

export function releaseTags(binding, guard, resolve = resolveVersionCommit, publish = tagCommand, read = command) {
  assert.equal(binding.phase, 'continue');
  assert.equal(binding.packageHead, packageHead);
  const root = 'v' + train.root;
  // Bootstrap and the manual first publish leave all eight prerequisite tags for this step.
  const tags = new Map(train.npm.map(row => [row.name + '@' + row.version, binding.packageHead]));
  tags.set(root, resolve(process.cwd(), 'package.json', train.root));
  assert.equal(tags.get(root), train.rootVersionCommit, 'wrong version commit');
  assert.equal(resolve(process.cwd(), 'packages/server-bin/package.json', train.serverBin), train.versionCommit);
  checkTags(binding.phase, read);
  // Create only absent refs. An existing tag, even one on the expected SHA,
  // invalidates the transaction rather than silently backfilling a release.
  const refs = [...tags.keys()].map(tag => 'refs/tags/' + tag);
  guard();
  console.log('Attempting atomic tag creation', [...tags.keys()]);
  publish('git', ['push', '--atomic', ...refs.map(ref => '--force-with-lease=' + ref + ':'),
    'origin', ...[...tags].map(([tag, sha]) => sha + ':refs/tags/' + tag)]);
  const ref = 'refs/tags/' + root;
  assert.equal(read('git', ['ls-remote', '--tags', 'origin', ref]), train.rootVersionCommit + '\t' + ref);
  guard();
  publish('gh', ['release', 'create', root, '--verify-tag', '--title', root, '--notes', 'See CHANGELOG.md for details']);
  guard();
}

export async function recover(stage, env, inputs, services = {}) {
  const { check = source, permit = authorize, inspect = inspectPlan, prepare = reviewPacks,
    open = openReceipt, writer = publishBatches, invoke = run, verify = verifyPublished,
    crateWriter = crates, tagWriter = releaseTags, read = metadata } = services;
  const operation = dispatch(env, inputs);
  assert.ok(['check', 'review', 'npm', 'crates', 'tags'].includes(stage));
  assert.ok(operation === 'review' || operation === 'execute');
  const binding = check(env, inputs);
  const dir = join(env.RUNNER_TEMP, 'approved-packs');
  if (binding.phase === 'continue' && stage === 'check') checkKernel(env.RUNNER_TEMP);
  if (operation === 'review') {
    if (stage === 'check') return;
    assert.equal(stage, 'review');
    const state = await inspect(binding, env.RECOVERY_EIGHT);
    const checksum = prepare(dir, binding, env.GITHUB_RUN_ID, state);
    assert.deepEqual(check(env, inputs), binding);
    console.log('Review only. Receipt SHA-256', checksum);
    return checksum;
  }
  assert.notEqual(stage, 'review');
  if (stage === 'crates' || stage === 'tags') assert.equal(binding.phase, 'continue');
  const guard = permit(env, inputs, binding);
  if (stage === 'check') return;
  const receipt = open(dir, binding, inputs);
  if (binding.phase === 'continue') assert.equal(digest(JSON.stringify(receipt.prerequisites)), env.RECOVERY_EIGHT);
  try {
    await execute();
  } finally {
    // Include partial failures and time spent waiting for the crates index.
    guard();
  }

  async function execute() {
    if (stage === 'npm') {
      const state = await inspect(binding, env.RECOVERY_EIGHT);
      assert.deepEqual(state.plan, receipt.plan, 'registry plan changed after review');
      assert.deepEqual(state.prerequisites, receipt.prerequisites);
      assert.deepEqual(check(env, inputs), binding);
      await writer(dir, receipt, guard, args => invoke('pnpm', args), read);
      return;
    }
    assert.equal(binding.phase, 'continue');
    await verify(receipt, dir);
    if (stage === 'crates') {
      checkTags(binding.phase);
      for (const name of train.cratesInOrder) assert.equal(await read(crateURL(name)), null);
      await crateWriter(env, guard);
    } else {
      for (const name of train.cratesInOrder) {
        const data = await read(crateURL(name));
        assert.equal(data?.version?.crate, name);
        assert.equal(data.version.num, train.cargo);
        assert.equal(data.version.yanked, false);
        if (name === kernel) assert.equal(data.version.checksum, kernelHash);
      }
      tagWriter(binding, guard);
    }
  }
}

if (isMainEntry(import.meta.url) && process.argv[2] === '--cargo-plugin') {
  await kernelProvider();
} else if (isMainEntry(import.meta.url)) {
  const env = process.env;
  const inputs = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).inputs ?? {};
  const stage = process.argv[2];
  if (stage === 'route') {
    appendFileSync(env.GITHUB_OUTPUT, 'route=' + classify(env, inputs) + '\n');
  } else {
    await recover(stage, env, inputs);
  }
}
