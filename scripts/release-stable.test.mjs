/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Regression coverage for the ordinary stable lane after #13830.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkPlan, checkProvenance, checkStartingRegistry, openReceipt, publicArchiveReady, publishCandidate, writeReceipt } from './release-stable.mjs';

const row = name => ({ kind: 'publish', name: '@ifc-lite/' + name, version: '2.0.0', access: 'public', tag: 'latest' });
const sdk = row('sdk');
const data = row('data');
const versionMap = (...rows) => new Map(rows.map(({ name, version }) => [name, version]));
const plan = { version: 1, plan: [[sdk]] };

test('stable plan is exactly the changed public versions and only latest publishes', () => {
  checkPlan(plan, versionMap(sdk));
  assert.throws(() => checkPlan(plan, versionMap(data)), /differs/);
  assert.throws(() => checkPlan({ ...plan, plan: [[sdk, sdk]] }, versionMap(sdk)), /duplicate/);
  assert.throws(() => checkPlan({ ...plan, plan: [[{ ...sdk, tag: 'nightly' }]] }, versionMap(sdk)));
  assert.throws(() => checkPlan({ ...plan, plan: [[{ ...sdk, kind: 'tag-only' }]] }, versionMap(sdk)));
});

test('a bootstrapped name needs evidence of the placeholder and no prior stable upload', async () => {
  const tags = async () => ({ bootstrap: '0.0.0-bootstrap' });
  const query = async ({ name, version }) => version === '0.0.0-bootstrap' ? { name, version } : null;
  assert.equal(await checkStartingRegistry(sdk, '0.1.0', query, tags), null);
  await assert.rejects(checkStartingRegistry(sdk, '0.1.0', query, async () => null), /first publication/);
  await assert.rejects(checkStartingRegistry(sdk, '0.1.0', async ({ name, version }) =>
    version === '2.0.0' ? null : { name, version }, tags), /prior npm stable version exists/);
});

test('the writer refuses a different source, receipt or tarball', t => {
  const dir = mkdtempSync(join(tmpdir(), 'stable-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'package');
  const packs = join(dir, 'packs', 'packages');
  mkdirSync(source);
  mkdirSync(packs, { recursive: true });
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    name: sdk.name, version: sdk.version, publishConfig: { access: 'public' },
  }));
  const file = join(packs, 'ifc-lite-sdk-2.0.0.tgz');
  const pack = () => execFileSync('tar', ['-czf', file, '-C', dir, 'package']);
  pack();
  const integrity = 'sha256-' + createHash('sha256').update(readFileSync(file)).digest('base64');
  writeFileSync(join(dir, 'packs', 'publish-plan.json'), JSON.stringify({
    version: 1, plan: [[{ ...sdk, tarball: { path: 'packages/ifc-lite-sdk-2.0.0.tgz', integrity } }]],
  }));
  const binding = { head: 'candidate', run: '42' };
  const sha = writeReceipt(dir, binding, plan, { [sdk.name]: '1.0.0' });
  assert.equal(openReceipt(dir, sha, binding, versionMap(sdk)).batches[0][0].archive, file);
  assert.throws(() => openReceipt(dir, sha, { ...binding, run: '43' }, versionMap(sdk)), /source or run/);
  assert.throws(() => openReceipt(dir, 'wrong', binding, versionMap(sdk)), /digest/);
  writeFileSync(join(source, 'extra.js'), 'different bytes');
  pack();
  assert.throws(() => openReceipt(dir, sha, binding, versionMap(sdk)), /plan or bytes/);
});

const provenance = 'https://slsa.dev/provenance/v1';
const archiveRow = item => ({
  ...item, integrity: 'sha512-' + createHash('sha512').update(item.name).digest('base64'),
});
const record = row => ({
  name: row.name, version: row.version,
  dist: { integrity: row.integrity, attestations: { provenance: { predicateType: provenance } } },
});

test('npm provenance binds the approved artifact and source commit', () => {
  const pkg = archiveRow(sdk);
  const head = 'a'.repeat(40);
  const repository = 'https://github.com/LTplus-AG/ifc-lite';
  const ref = 'refs/heads/main';
  const statement = {
    predicateType: provenance,
    subject: [{ digest: { sha512: Buffer.from(pkg.integrity.slice(7), 'base64').toString('hex') } }],
    predicate: { buildDefinition: {
      externalParameters: { workflow: { repository, ref, path: '.github/workflows/release.yml' } },
      resolvedDependencies: [{ uri: 'git+' + repository + '@' + ref, digest: { gitCommit: head } }],
    } },
  };
  const bundle = { attestations: [{
    predicateType: provenance, bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') } },
  }] };
  checkProvenance(bundle, pkg, head);
  assert.throws(() => checkProvenance(bundle, pkg, 'other'), /source mismatch/);
  assert.throws(() => checkProvenance(bundle, archiveRow(data), head), /subject mismatch/);
});

function fixture() {
  const expected = [archiveRow(data), archiveRow(sdk)];
  const publicVersions = new Map();
  const candidate = {
    batches: expected.map(item => [item]),
    priorLatest: Object.fromEntries(expected.map(item => [item.name, '1.0.0'])),
  };
  const writes = [];
  const put = row => {
    writes.push(row.name);
    publicVersions.set(row.name, record(row));
  };
  const dependencies = {
    publish: put,
    versionOf: async row => publicVersions.get(row.name) ?? null,
    tagsOf: async row => ({ latest: publicVersions.get(row.name)?.version ?? '1.0.0' }),
    verifyProvenance: async () => true,
    archiveReady: async () => true,
    report: () => {},
    wait: async () => {},
    attempts: 2,
  };
  return { candidate, dependencies, expected, publicVersions, put, writes };
}

test('a failed client write that reached npm resumes without uploading it twice', async () => {
  const f = fixture();
  await assert.rejects(publishCandidate(f.candidate, { ...f.dependencies, publish: item => {
    f.put(item);
    throw new Error('connection died after upload');
  }}), /connection died/);
  assert.deepEqual(f.writes, [data.name]);
  const receipts = await publishCandidate(f.candidate, f.dependencies);
  assert.deepEqual(f.writes, [data.name, sdk.name]);
  assert.deepEqual(receipts.map(row => row.status), ['already verified', 'published and verified']);
  await publishCandidate(f.candidate, f.dependencies);
  assert.deepEqual(f.writes, [data.name, sdk.name]);
});

test('a later package with conflicting bytes stops all publishes', async () => {
  const f = fixture();
  const conflict = record(f.expected[1]);
  conflict.dist.integrity = 'wrong-bytes';
  f.publicVersions.set(sdk.name, conflict);
  await assert.rejects(publishCandidate(f.candidate, f.dependencies), /immutable npm version differs/);
  assert.deepEqual(f.writes, []);
});

test('registry read failure or unexpected latest state grants no write', async () => {
  const f = fixture();
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies, versionOf: async () => { throw new Error('registry unavailable'); },
  }), /registry unavailable/);
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies, tagsOf: async () => ({ latest: '3.0.0' }),
  }), /latest changed/);
  assert.deepEqual(f.writes, []);
});

test('dependents wait for registry visibility and provenance of prerequisites', async () => {
  const f = fixture();
  let reports = 0;
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies,
    publish: row => f.writes.push(row.name),
    report: inventory => {
      reports++;
      assert.deepEqual(inventory, [{ name: data.name, version: data.version, status: 'write attempted' }]);
    },
  }), /npm did not confirm/);
  assert.equal(reports, 1);
  assert.deepEqual(f.writes, [data.name]);
  f.put(f.expected[0]);
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies,
    verifyProvenance: async () => { throw new Error('unexpected publisher'); },
  }), /unexpected publisher/);
  assert.ok(!f.writes.includes(sdk.name));
});

test('packages in one batch upload together and share one wait', async () => {
  const f = fixture();
  const parser = archiveRow(row('parser'));
  f.candidate.batches = [[f.expected[0], parser], [f.expected[1]]];
  f.candidate.priorLatest[parser.name] = '1.0.0';
  const pending = [];
  const writesAtWait = [];
  await publishCandidate(f.candidate, {
    ...f.dependencies,
    publish: item => { f.writes.push(item.name); pending.push(item); },
    wait: async () => {
      writesAtWait.push([...f.writes]);
      for (const item of pending.splice(0)) f.publicVersions.set(item.name, record(item));
    },
  });
  // Both level-one uploads precede the first wait; the dependent follows it.
  assert.deepEqual(writesAtWait[0], [data.name, parser.name]);
  assert.deepEqual(f.writes, [data.name, parser.name, sdk.name]);
});

test('a failed upload stops later writes but still confirms the uploads before it', async () => {
  const f = fixture();
  const [parser, query] = ['parser', 'query'].map(name => archiveRow(row(name)));
  f.candidate.batches = [[f.expected[0], parser, query], [f.expected[1]]];
  for (const item of [parser, query]) f.candidate.priorLatest[item.name] = '1.0.0';
  let inventory;
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies,
    publish: item => {
      if (item.name === parser.name) throw new Error('npm refused parser');
      f.put(item);
    },
    report: rows => { inventory = rows; },
  }), /npm refused parser/);
  assert.deepEqual(f.writes, [data.name]);
  assert.deepEqual(inventory.map(item => item.status), ['published and verified', 'write attempted']);
});

test('a failed confirmation still waits for the other uploads of its batch', async () => {
  const f = fixture();
  const parser = archiveRow(row('parser'));
  f.candidate.batches = [[f.expected[0], parser], [f.expected[1]]];
  f.candidate.priorLatest[parser.name] = '1.0.0';
  let inventory;
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies,
    publish: item => {
      f.writes.push(item.name);
      if (item.name === data.name) f.publicVersions.set(item.name, record(item));
    },
    verifyProvenance: async item => {
      if (item.name === data.name) throw new Error('unexpected publisher');
      return true;
    },
    // The other upload becomes visible well after the first confirmation failed.
    wait: async () => {
      await new Promise(resolve => setImmediate(resolve));
      f.publicVersions.set(parser.name, record(parser));
    },
    report: rows => { inventory = structuredClone(rows); },
  }), /unexpected publisher/);
  assert.deepEqual(f.writes, [data.name, parser.name]);
  assert.deepEqual(inventory.map(item => item.status), ['write attempted', 'published and verified']);
});

test('#13830 metadata before download visibility never repeats a write', async t => {
  const f = fixture();
  const pkg = f.expected[0];
  const observed = record(pkg);
  observed.dist.tarball = 'https://registry.npmjs.org/@ifc-lite/data/-/data-2.0.0.tgz';
  let body = null;
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: body ? 200 : 404 }));
  assert.equal(await publicArchiveReady(pkg, observed), false);
  body = 'wrong';
  await assert.rejects(publicArchiveReady(pkg, observed), /public archive differs/);
  body = pkg.name;
  assert.equal(await publicArchiveReady(pkg, observed), true);
  let downloads = 0;
  await publishCandidate(f.candidate, {
    ...f.dependencies, attempts: 41,
    archiveReady: async () => ++downloads > 26,
    wait: async () => assert.deepEqual(f.writes, [data.name]),
  });
  assert.deepEqual(f.writes, [data.name, sdk.name]);
  await assert.rejects(publishCandidate(f.candidate, {
    ...f.dependencies, archiveReady: async () => false,
  }), /existing npm archive/);
  assert.deepEqual(f.writes, [data.name, sdk.name]);
});
