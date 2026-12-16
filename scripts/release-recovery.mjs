/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830. Only the explicit recovery jobs call this entry point.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { authorize, classify, command, digest, dispatch, source, train } from './lib/recovery-authority.mjs';
import { archiveIntegrities, inspectPlan, metadata, noTags, openReceipt, publishBatches,
  reviewPacks } from './lib/recovery-artifacts.mjs';
import { resolveVersionCommit } from './release-tag-commit.mjs';
import { parseTokenMintedAtMs, publishAllCrates } from './release-crates.mjs';

const run = (tool, args) => execFileSync(tool, args, { stdio: 'inherit' });
function tagCommand(tool, args) {
  assert.ok(process.env.RELEASE_PAT, 'release credential missing');
  if (tool === 'git') return run(tool, args);
  // RELEASE_PAT is required to emit the server-binaries release event.
  execFileSync(tool, args, { stdio: 'inherit', env: { ...process.env, GH_TOKEN: process.env.RELEASE_PAT } });
}
const crateURL = name => 'https://crates.io/api/v1/crates/' + name + '/' + train.cargo;

export async function verifyPublished(receipt, dir, read = metadata) {
  const expected = [...receipt.seven, ...archiveIntegrities(receipt, dir)];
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

// release-crates ordinarily treats a failed pre-check as advisory. Recovery
// needs positive evidence of absence at each launch, even on a read error.
export async function crates(env, guard, read = metadata, publish = run, execute = publishAllCrates) {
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
  const root = 'v' + train.root;
  const server = 'server-v' + train.serverBin;
  // Bootstrap and the manual first publish leave all seven prerequisite tags for this step.
  const tags = new Map(train.npm.map(row => [row.name + '@' + row.version, binding.head]));
  tags.set(root, resolve(process.cwd(), 'package.json', train.root));
  tags.set(server, resolve(process.cwd(), 'packages/server-bin/package.json', train.serverBin));
  for (const tag of [root, server]) assert.equal(tags.get(tag), train.versionCommit, 'wrong version commit');
  noTags(read);
  // Create only absent refs. An existing tag, even one on the expected SHA,
  // invalidates the transaction rather than silently backfilling a release.
  const refs = [...tags.keys()].map(tag => 'refs/tags/' + tag);
  guard();
  console.log('Attempting atomic tag creation', [...tags.keys()]);
  publish('git', ['push', '--atomic', ...refs.map(ref => '--force-with-lease=' + ref + ':'),
    'origin', ...[...tags].map(([tag, sha]) => sha + ':refs/tags/' + tag)]);
  for (const tag of [root, server]) {
    const ref = 'refs/tags/' + tag;
    assert.equal(read('git', ['ls-remote', '--tags', 'origin', ref]), train.versionCommit + '\t' + ref);
    guard();
    console.log('Attempting release', tag);
    const notes = tag === root ? 'See CHANGELOG.md for details' :
      'Native server binary for @ifc-lite/server-bin v' + train.serverBin + '. See CHANGELOG.md.';
    publish('gh', ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes', notes,
      ...(tag === server ? ['--latest=false'] : [])]);
  }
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
  if (operation === 'review') {
    if (stage === 'check') return;
    assert.equal(stage, 'review');
    const state = await inspect(binding, env.RECOVERY_SEVEN);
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
  if (binding.phase === 'continue') assert.equal(digest(JSON.stringify(receipt.seven)), env.RECOVERY_SEVEN);
  try {
    await execute();
  } finally {
    // Include partial failures and time spent waiting for the crates index.
    guard();
  }

  async function execute() {
    if (stage === 'npm') {
      const state = await inspect(binding, env.RECOVERY_SEVEN);
      assert.deepEqual(state.plan, receipt.plan, 'registry plan changed after review');
      assert.deepEqual(state.seven, receipt.seven);
      assert.deepEqual(check(env, inputs), binding);
      await writer(dir, receipt, guard, args => invoke('pnpm', args), read);
      return;
    }
    assert.equal(binding.phase, 'continue');
    await verify(receipt, dir);
    if (stage === 'crates') {
      noTags();
      for (const name of train.cratesInOrder) assert.equal(await read(crateURL(name)), null);
      await crateWriter(env, guard);
    } else {
      for (const name of train.cratesInOrder) {
        const data = await read(crateURL(name));
        assert.equal(data?.version?.crate, name);
        assert.equal(data.version.num, train.cargo);
        assert.equal(data.version.yanked, false);
      }
      tagWriter(binding, guard);
    }
  }
}

if (isMainEntry(import.meta.url)) {
  const env = process.env;
  const inputs = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).inputs ?? {};
  const stage = process.argv[2];
  if (stage === 'route') {
    appendFileSync(env.GITHUB_OUTPUT, 'route=' + classify(env, inputs) + '\n');
  } else {
    await recover(stage, env, inputs);
  }
}
