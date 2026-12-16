/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { batches, cleanInstall, cohort, currentPlan, validatePlan, verifyPacks } from '../release-param-runtime.mjs';
import { command, digest, train } from './recovery-authority.mjs';

const protectedNames = new Set(cohort.map(r => r.name));
export const remaining = train.npm.filter(r => !protectedNames.has(r.name));
const write = (file, data) => writeFileSync(file, JSON.stringify(data));
const sorted = rows => [...rows].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

export function selectPlan(phase, plan) {
  assert.equal(validatePlan(plan), phase);
  const bootstrap = phase === 'bootstrap';
  assert.deepEqual(sorted(plan.plan.flat()), bootstrap ? train.npm : remaining, 'release train changed');
  return bootstrap ? batches : plan.plan;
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

export function noTags(run = command) {
  const refs = tagNames().map(tag => 'refs/tags/' + tag);
  assert.equal(run('git', ['ls-remote', '--tags', 'origin', ...refs]), '', 'release tags already present');
}

export async function metadata(url) {
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'ifc-lite release reconciliation' },
    signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (res.status === 404) return null;
  assert.equal(res.status, 200, 'registry read failed for ' + url);
  const data = await res.json();
  assert.ok(data && typeof data === 'object');
  return data;
}

const versionURL = row => 'https://registry.npmjs.org/' + row.name.replace('/', '%2f') + '/' + row.version;

export async function registryEvidence(phase, installed, read = metadata) {
  // Exact-version GETs distinguish absence from a failed index or plan read.
  const seven = [];
  for (const row of train.npm) {
    const data = await read(versionURL(row));
    if (phase === 'bootstrap' || !protectedNames.has(row.name)) {
      assert.equal(data, null, 'unexpected version ' + row.name);
      continue;
    }
    const sri = installed.find(([name]) => name === row.name)?.[2];
    assert.match(sri, /^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.equal(data?.name, row.name);
    assert.equal(data.version, row.version);
    assert.equal(data.dist.integrity, sri);
    const provenance = data.dist.attestations?.provenance?.predicateType;
    // The human first publish may have no OIDC attestation. Its exact bytes
    // and publisher must be independently verified before the protected pin.
    if (row.name !== '@ifc-lite/param-runtime') assert.equal(provenance, 'https://slsa.dev/provenance/v1');
    seven.push({ name: row.name, version: row.version, integrity: sri, provenance: provenance ?? null });
  }
  for (const crate of train.cratesInOrder) {
    assert.equal(await read('https://crates.io/api/v1/crates/' + crate + '/' + train.cargo), null, 'crate already present');
  }
  return seven;
}

export async function inspectPlan(binding, verifiedSeven, run = command, read = metadata) {
  noTags(run);
  const { plan, selected, installed } = scratch(dir => {
    const plan = currentPlan(dir, run, 'plan.json');
    const selected = selectPlan(binding.phase, plan);
    const installed = binding.phase === 'continue' ? cleanInstall(dir, run) : [];
    return { plan, selected, installed };
  });
  const seven = await registryEvidence(binding.phase, installed, read);
  if (binding.phase === 'continue') {
    assert.equal(seven.length, 7);
    assert.equal(digest(JSON.stringify(seven)), verifiedSeven, 'seven verified registry records required');
  }
  const fresh = scratch(dir => currentPlan(dir, run, 'fresh.json'));
  assert.deepEqual(fresh, plan, 'registry plan drift');
  return { plan, selected, seven };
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
  const receipt = { binding, review, attempt: 1, plan: state.plan, seven: state.seven,
    absentCrates: train.cratesInOrder, evidence, manifests: manifests(packs, evidence) };
  const bytes = JSON.stringify(receipt);
  writeFileSync(join(dir, 'receipt.json'), bytes);
  return digest(bytes);
}

export function openReceipt(dir, binding, inputs) {
  assert.deepEqual(readdirSync(dir).sort(), ['packs', 'receipt.json']);
  assert.ok(lstatSync(join(dir, 'packs')).isDirectory());
  const file = join(dir, 'receipt.json');
  assert.ok(lstatSync(file).isFile());
  const bytes = readFileSync(file);
  assert.equal(digest(bytes), inputs.receipt, 'review receipt mismatch');
  const receipt = JSON.parse(bytes);
  assert.deepEqual(receipt.binding, binding);
  assert.equal(receipt.review, inputs.review_run);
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
export async function publishBatches(dir, receipt, guard, publish, read = metadata) {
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
        const record = await read(versionURL(row));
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
