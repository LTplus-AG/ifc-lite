/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { batches, cleanInstall, cohort, currentPlan, validatePlan, verifyPacks } from '../release-param-runtime.mjs';
import { command, digest, repo, train } from './recovery-authority.mjs';

const protectedNames = new Set(cohort.map(r => r.name));
export const remaining = train.npm.filter(r => !protectedNames.has(r.name));
const write = (file, data) => writeFileSync(file, JSON.stringify(data));
const sorted = rows => [...rows].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

// Pinned public bytes from runs 50341651473 and 50728054604.
const published = new Map([
  ['@ifc-lite/wasm-lifecycle', 'sha512-uhEzyLuQRp4CqZQRHfmaekUi76IG1uzwvpVWqLPizjN3skqoX1u1WGn/IyhnJ9EwsR+sIWnrPDr5bb3YXxE/+w=='],
  ['@ifc-lite/data', 'sha512-TciiPMQoP7FlhGGdkZ69bCTmoK1r4m+nb3A8+i5C/etYNr4tzKyf2xqmnR3CZnM50GB0YzpdPHcBON6pyF6G6A=='],
  ['@ifc-lite/wasm', 'sha512-917gcWHWwS07ZF9cj6HGv5VF53/vRAtHfy/kQ19qIKaw3tBCkK/tUiMh1hIM5wLz5iHlUtsyxMp78M3viaWpiA=='],
]);
const pending = train.npm.filter(row => !published.has(row.name));
const four = batches.map(batch => batch.filter(row => !published.has(row.name))).filter(batch => batch.length);

export function selectPlan(phase, plan) {
  if (phase === 'continue') {
    assert.equal(validatePlan(plan), phase);
    assert.deepEqual(sorted(plan.plan.flat()), remaining, 'release train changed');
    return plan.plan;
  }
  assert.equal(phase, 'bootstrap');
  assert.deepEqual(plan, { version: 1, plan: plan.plan });
  assert.ok(plan.plan.every(batch => Array.isArray(batch) && batch.length > 0));
  assert.deepEqual(sorted(plan.plan.flat()), pending, 'partial release train changed');
  const levels = plan.plan.map(batch => batch.filter(row => protectedNames.has(row.name)));
  assert.deepEqual(levels.slice(0, 4), [...four, [cohort.at(-1)]]);
  return four;
}

export function scratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'recovery-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const tagNames = () => [
  ...train.npm.map(r => r.name + '@' + r.version), 'v' + train.root, 'server-v' + train.serverBin,
];

// The first major-5 binary has no compatible fallback. Before either phase
// the separately approved server release must already be downloadable.
export function checkTags(phase, run = command) {
  assert.ok(['bootstrap', 'continue'].includes(phase));
  const refs = tagNames().map(tag => 'refs/tags/' + tag);
  const server = 'server-v' + train.serverBin;
  const expected = train.versionCommit + '\trefs/tags/' + server;
  assert.equal(run('git', ['ls-remote', '--tags', 'origin', ...refs]), expected, 'unexpected release refs');
  const api = 'repos/' + repo + '/releases/';
  const release = JSON.parse(run('gh', ['api', api + 'tags/' + server]));
  assert.equal(release.tag_name, server);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  const asset = name => {
    const matches = release.assets.filter(a => a.name === name);
    assert.equal(matches.length, 1, 'missing or duplicate asset ' + name);
    const [file] = matches;
    assert.equal(file.state, 'uploaded');
    assert.ok(Number.isSafeInteger(file.id) && file.id > 0 && file.size > 0);
    return file;
  };
  for (const target of ['linux-x64', 'linux-arm64', 'linux-x64-musl', 'darwin-x64', 'darwin-arm64', 'win32-x64']) {
    const name = 'ifc-lite-server-' + target + (target === 'win32-x64' ? '.zip' : '.tar.gz');
    const archive = asset(name);
    assert.match(archive.digest, /^sha256:[0-9a-f]{64}$/);
    const sidecar = asset(name + '.sha256');
    const line = run('gh', ['api', api + 'assets/' + sidecar.id, '-H', 'Accept: application/octet-stream']);
    const hash = archive.digest.slice(7);
    assert.ok([hash + '  ' + name, hash + ' *' + name].includes(line), 'bad checksum ' + name);
  }
}

async function registryResponse(url) {
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'ifc-lite release reconciliation' },
    signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (res.status === 404) return null;
  assert.equal(res.status, 200, 'registry read failed for ' + url);
  return res;
}

export async function metadata(url, uploaded) {
  const res = await registryResponse(url);
  if (!res) return null;
  const data = await res.json();
  assert.ok(data && typeof data === 'object');
  if (uploaded) {
    assert.equal(data.name, uploaded.name);
    assert.equal(data.version, uploaded.version);
    assert.equal(data.dist?.integrity, uploaded.integrity, 'published integrity mismatch');
  }
  const pin = uploaded?.integrity ?? published.get(data.name);
  if (pin) {
    const row = train.npm.find(item => item.name === data.name);
    assert.equal(url, versionURL(row));
    const archive = 'https://registry.npmjs.org/' + row.name + '/-/' + row.name.split('/').at(-1) + '-' + row.version + '.tgz';
    assert.equal(data.dist.tarball, archive);
    const response = await registryResponse(archive);
    if (!response && uploaded) return null;
    assert.ok(response, 'missing archive ' + row.name);
    const hash = createHash('sha512');
    for await (const chunk of response.body) hash.update(chunk);
    assert.equal('sha512-' + hash.digest('base64'), pin, 'public archive changed ' + row.name);
  }
  return data;
}

const versionURL = row => 'https://registry.npmjs.org/' + row.name.replace('/', '%2f') + '/' + row.version;

export async function registryEvidence(phase, installed, read = metadata) {
  // Exact-version GETs distinguish absence from a failed index or plan read.
  const prerequisites = [];
  for (const row of train.npm) {
    const data = await read(versionURL(row));
    const pin = published.get(row.name);
    if ((phase === 'bootstrap' && !pin) || !protectedNames.has(row.name)) {
      assert.equal(data, null, 'unexpected version ' + row.name);
      continue;
    }
    const sri = phase === 'bootstrap' ? pin : installed.find(([name]) => name === row.name)?.[2];
    if (pin) assert.equal(sri, pin, 'prior archive changed ' + row.name);
    assert.match(sri, /^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.equal(data?.name, row.name);
    assert.equal(data.version, row.version);
    assert.equal(data.dist.integrity, sri);
    const provenance = data.dist.attestations?.provenance?.predicateType;
    // The human first publish may have no OIDC attestation. Its exact bytes
    // and publisher must be independently verified before the protected pin.
    if (row.name !== '@ifc-lite/param-runtime') assert.equal(provenance, 'https://slsa.dev/provenance/v1');
    prerequisites.push({ name: row.name, version: row.version, integrity: sri, provenance: provenance ?? null });
  }
  for (const crate of train.cratesInOrder) {
    assert.equal(await read('https://crates.io/api/v1/crates/' + crate + '/' + train.cargo), null, 'crate already present');
  }
  return prerequisites;
}

export async function inspectPlan(binding, verifiedEight, run = command, read = metadata) {
  checkTags(binding.phase, run);
  const { plan, selected, installed } = scratch(dir => {
    const plan = currentPlan(dir, run, 'plan.json');
    const selected = selectPlan(binding.phase, plan);
    const installed = binding.phase === 'continue' ? cleanInstall(dir, run) : [];
    return { plan, selected, installed };
  });
  const prerequisites = await registryEvidence(binding.phase, installed, read);
  if (binding.phase === 'continue') {
    assert.equal(prerequisites.length, 8);
    assert.equal(digest(JSON.stringify(prerequisites)), verifiedEight, 'eight verified registry records required');
  }
  const fresh = scratch(dir => currentPlan(dir, run, 'fresh.json'));
  assert.deepEqual(fresh, plan, 'registry plan drift');
  return { plan, selected, prerequisites };
}

function manifests(packs, evidence) {
  return evidence.plan.flat().map(row => {
    const data = command('tar', ['-xOzf', join(packs, row.tarball.path), 'package/package.json']);
    return JSON.parse(data);
  });
}

export function reviewPacks(dir, binding, review, state, run = command) {
  const packs = join(dir, 'packs');
  mkdirSync(dir);
  scratch(tmp => {
    const file = join(tmp, 'selected.json');
    write(file, { version: 1, plan: state.selected });
    run('pnpm', ['exec', 'changeset', 'pack', '--from-publish-plan', file, '--out-dir', packs]);
  });
  const evidence = verifyPacks(packs, process.cwd(), state.selected);
  const receipt = { binding, review, attempt: 1, plan: state.plan, prerequisites: state.prerequisites,
    absentCrates: train.cratesInOrder, evidence, manifests: manifests(packs, evidence) };
  const bytes = JSON.stringify(receipt);
  writeFileSync(join(dir, 'receipt.json'), bytes);
  return digest(bytes);
}

// The failed run published all npm packages, then exactly this prefix of
// 35.1.0. Never infer a new write set from the registry.
export const publishedCrates = Object.freeze({
  'ifc-lite-core': 'cadde9c45704fa1c3c5111331f8f704b50d10c28e9c9e833791146321ef460e8',
  'ifc-lite-clash': 'd4cfc0df8e7d3f3ac7b5f9560ada298332c79112ca0491ea72be66d90469c9fd',
  'ifc-lite-geometry': '2b115172d35c48fe5eb4619d1304d10f9c990e8f92dc0db95c50dbbc675e4d63',
  'ifc-lite-processing': 'a1f9bcc6152c537eb638ea2288f76387bc7b61c7117155ea8e89365a246c745b',
  'ifc-lite-landxml': 'ec026bb98c8d79c90a7b6db41a8a16981fd6c3ccc5b32c72d77e19c535d017e9',
  'ifc-lite-export': 'c90c189ecb0dc7069943590736be2daed1c634cb4f24ec45b366cfe629c55c64',
  'ifc-lite-ffi': '1f57b23c806faafe4138b5e07525ca1ef4a2f3a7d8ef34fb70438480cb894b4c'
});
export const lastCrates = Object.freeze(['ifc-lite-ifcx-kernel', 'ifc-lite-wasm', 'ifc-lite-geometry-runtime']);
assert.deepEqual([...Object.keys(publishedCrates), ...lastCrates], train.cratesInOrder);
const priorHash = '3dd7149e01d5dca31b57202dd604de8fa1cd404895bb8144d97e1262a88b6f65';

function finalReceipt(binding, review, prior) {
  assert.equal(binding.phase, 'continue');
  assert.ok(prior, 'missing pinned npm evidence');
  assert.equal(digest(JSON.stringify(prior)), priorHash, 'unexpected npm receipt');
  return { binding, review, attempt: 1, publishedCrates, absentCrates: lastCrates, prior };
}

// Keep the signed-off npm evidence intact. The new receipt binds the
// three remaining writes to a new reviewed controller and review run.
export function reviewFinal(dir, binding, review) {
  const file = join(dir, 'receipt.json');
  const bytes = readFileSync(file);
  assert.equal(digest(bytes), priorHash, 'unexpected npm receipt');
  const prior = JSON.parse(bytes);
  openReceipt(dir, prior.binding, { review_run: '50855108274', receipt: priorHash });
  const next = JSON.stringify(finalReceipt(binding, review, prior));
  writeFileSync(file, next);
  return digest(next);
}

export function openReceipt(dir, binding, inputs, final = false) {
  assert.deepEqual(readdirSync(dir).sort(), ['packs', 'receipt.json']);
  assert.ok(lstatSync(join(dir, 'packs')).isDirectory());
  const file = join(dir, 'receipt.json');
  assert.ok(lstatSync(file).isFile());
  const bytes = readFileSync(file);
  assert.equal(digest(bytes), inputs.receipt, 'review receipt mismatch');
  const parsed = JSON.parse(bytes);
  assert.deepEqual(parsed.binding, binding);
  assert.equal(parsed.review, inputs.review_run);
  if (final) assert.deepEqual(parsed, finalReceipt(binding, inputs.review_run, parsed.prior));
  const receipt = final ? parsed.prior : parsed;
  assert.equal(receipt.attempt, 1);
  assert.deepEqual(receipt.absentCrates, train.cratesInOrder);
  const selected = selectPlan(binding.phase, receipt.plan);
  const packs = join(dir, 'packs');
  assert.deepEqual(verifyPacks(packs, process.cwd(), selected), receipt.evidence);
  assert.deepEqual(manifests(packs, receipt.evidence), receipt.manifests);
  return receipt;
}

// Publish one dependency batch at a time. The only plan the CLI can see is
// built from approved tarballs. Registry drift can veto but never add rows.
export async function publishBatches(dir, receipt, guard, publish, read = metadata, delay = wait) {
  const selected = selectPlan(receipt.binding.phase, receipt.plan);
  assert.equal(selected.length, receipt.evidence.plan.length);
  const inventory = [];
  try {
    for (const [i, rows] of receipt.evidence.plan.entries()) {
      const attempt = { targets: rows.map(r => r.name + '@' + r.version), outcome: 'reconcile' };
      const expected = scratch(tmp => {
        mkdirSync(join(tmp, 'packages'));
        for (const row of rows) {
          const path = row.tarball.path;
          assert.match(path, /^packages\/[a-z0-9.-]+\.tgz$/);
          copyFileSync(join(dir, 'packs', path), join(tmp, path));
        }
        const batch = { version: 1, plan: [rows] };
        write(join(tmp, 'publish-plan.json'), batch);
        assert.deepEqual(verifyPacks(tmp, process.cwd(), [selected[i]]), batch);
        const records = rows.map(row => archiveRecord(tmp, row));
        guard();
        inventory.push(attempt);
        console.log('Attempting npm batch', attempt.targets);
        publish(['exec', 'changeset', 'publish', '--from-pack-dir', tmp, '--no-git-tag']);
        guard();
        return records;
      });
      // Changesets can exit zero for an already published version. Never
      // advance to dependents on the strength of the command exit alone.
      for (const row of expected) {
        attempt.outcome = 'registry read incomplete';
        attempt.expected = row;
        // #13830 run 50728054604 saw a transient 404 after a committed upload.
        // Retry only absence. Never repeat a write or accept conflicting bytes.
        let record = await read(versionURL(row), row);
        for (let retry = 0; record === null && retry < 40; retry++) {
          await delay(15_000);
          guard();
          record = await read(versionURL(row), row);
        }
        if (record?.name !== row.name || record.version !== row.version || record.dist?.integrity !== row.integrity) {
          attempt.outcome = 'registry mismatch';
          attempt.observed = record ? {
            name: record.name, version: record.version, integrity: record.dist?.integrity,
          } : null;
          assert.fail('registry mismatch for ' + row.name + '@' + row.version);
        }
      }
      delete attempt.expected;
      attempt.outcome = 'registry integrity verified';
    }
  } finally {
    console.log('npm write inventory', JSON.stringify(inventory));
  }
}

function archiveRecord(packs, { name, version, tarball }) {
  const bytes = readFileSync(join(packs, tarball.path));
  return { name, version, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
}

export function archiveIntegrities(receipt, dir) {
  return receipt.evidence.plan.flat().map(row => archiveRecord(join(dir, 'packs'), row));
}
