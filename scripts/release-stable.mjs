/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The stable candidate belongs to one protected main push. A retry reopens
// the same receipt and archives, then reconciles the registry before writes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { CRATES, fetchLatestPublishedVersion, readWorkspaceVersion } from './lib/crates-io.mjs';
import { recoveryFence } from './lib/release-recovery-fence.mjs';
import { BOOTSTRAP_VERSION } from './bootstrap-npm-package.mjs';
import { readManifests } from './check-publish-guards.mjs';
import { versionAtRev } from './release-version-changed.mjs';
import { currentPlan, verifyPacks } from './release-param-runtime.mjs';

const registry = 'https://registry.npmjs.org/';
const provenance = 'https://slsa.dev/provenance/v1';
const namePattern = /^(?:@ifc-lite\/[a-z0-9-]+|create-ifc-lite)$/;
const stableVersion = /^\d+\.\d+\.\d+$/;
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = (bytes, algorithm, encoding) => createHash(algorithm).update(bytes).digest(encoding);
const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function source(env) {
  assert.equal(env.GITHUB_REPOSITORY, 'LTplus-AG/ifc-lite');
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_REF_PROTECTED, 'true');
  assert.equal(recoveryFence(), null, 'the protected recovery must be retired before stable publication');
  const head = run('git', ['rev-parse', 'HEAD']);
  const base = run('git', ['rev-parse', 'HEAD^1']);
  assert.equal(head, env.GITHUB_SHA);
  assert.equal(base, json(env.GITHUB_EVENT_PATH).before, 'a stable push must start from the candidate parent');
  run('git', ['diff', '--exit-code', 'HEAD', '--']);
  return { head, base, tree: run('git', ['rev-parse', 'HEAD^{tree}']), run: env.GITHUB_RUN_ID };
}

export function changedPublicVersions(root, base) {
  return new Map(readManifests(root).flatMap(({ path, json: pkg }) => {
    if (pkg.private) return [];
    const previous = versionAtRev(root, base, path);
    return previous === pkg.version ? [] : [[pkg.name, { previous, version: pkg.version }]];
  }));
}

export function checkPlan(plan, expected) {
  assert.deepEqual(plan, { version: 1, plan: plan.plan });
  const rows = new Map();
  for (const batch of plan.plan) {
    assert.ok(Array.isArray(batch) && batch.length, 'empty candidate batch');
    for (const row of batch) {
      const { name, version } = row;
      assert.match(name, namePattern);
      assert.match(version, stableVersion);
      assert.deepEqual(row, { kind: 'publish', name, version, access: 'public', tag: 'latest' });
      assert.ok(!rows.has(name), 'duplicate package: ' + name);
      rows.set(name, version);
    }
  }
  assert.deepEqual(rows, expected, 'publish plan differs from the public version changes');
}

async function get(path) {
  const url = new URL(path, registry);
  assert.equal(url.origin, new URL(registry).origin, 'unexpected npm registry origin');
  const response = await fetch(url, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  if (response.status === 404) return null;
  assert.equal(response.status, 200, 'npm registry read failed: ' + path);
  return response.json();
}

const readVersion = row => get(encodeURIComponent(row.name) + '/' + row.version);
const readTags = row => get('-/package/' + encodeURIComponent(row.name) + '/dist-tags');

function archiveRecords(dir, evidence) {
  return evidence.plan.map(batch => batch.map(row => {
    const archive = join(dir, 'packs', row.tarball.path);
    return { ...row, archive, integrity: 'sha512-' + hash(readFileSync(archive), 'sha512', 'base64') };
  }));
}

export function writeReceipt(dir, binding, plan, priorLatest, root = process.cwd()) {
  const evidence = verifyPacks(join(dir, 'packs'), root, plan.plan);
  const receipt = JSON.stringify({ binding, plan, priorLatest, evidence });
  writeFileSync(join(dir, 'receipt.json'), receipt, { flag: 'wx' });
  return hash(receipt, 'sha256', 'hex');
}

export function openReceipt(dir, sha, binding, expected, root = process.cwd()) {
  const bytes = readFileSync(join(dir, 'receipt.json'));
  assert.equal(hash(bytes, 'sha256', 'hex'), sha, 'candidate receipt digest mismatch');
  const { binding: reviewed, plan, priorLatest, evidence } = JSON.parse(bytes);
  assert.deepEqual(reviewed, binding, 'candidate source or run mismatch');
  checkPlan(plan, expected);
  assert.deepEqual(Object.keys(priorLatest).sort(), [...expected.keys()].sort());
  assert.deepEqual(verifyPacks(join(dir, 'packs'), root, plan.plan), evidence);
  return { batches: archiveRecords(dir, evidence), priorLatest };
}

function checkVersion(row, observed) {
  assert.equal(observed.name, row.name);
  assert.equal(observed.version, row.version);
  assert.equal(observed.dist?.integrity, row.integrity, 'immutable npm version differs for ' + row.name);
}

export function checkProvenance(bundle, row, head) {
  const attestation = bundle?.attestations?.find(item => item.predicateType === provenance);
  const statement = JSON.parse(Buffer.from(attestation?.bundle?.dsseEnvelope?.payload ?? '', 'base64'));
  assert.equal(statement.predicateType, provenance);
  const digest = Buffer.from(row.integrity.slice('sha512-'.length), 'base64').toString('hex');
  assert.ok(statement.subject.some(subject => subject.digest.sha512 === digest), 'npm provenance subject mismatch');
  const definition = statement.predicate.buildDefinition;
  assert.deepEqual(definition.externalParameters.workflow, {
    repository: 'https://github.com/LTplus-AG/ifc-lite',
    ref: 'refs/heads/main',
    path: '.github/workflows/release.yml',
  });
  assert.ok(definition.resolvedDependencies.some(dependency =>
    dependency.uri === 'git+https://github.com/LTplus-AG/ifc-lite@refs/heads/main' &&
    dependency.digest.gitCommit === head), 'npm provenance source mismatch');
}

function versionAfter(a, b) {
  const left = a.split('.').map(BigInt);
  const right = b.split('.').map(BigInt);
  const difference = left.findIndex((part, i) => part !== right[i]);
  return difference >= 0 && left[difference] > right[difference];
}

function baselineFailure(baselineClass, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { baselineClass });
}

export async function checkStartingRegistry(row, previous, versionOf = readVersion, tagsOf = readTags) {
  if (await versionOf(row) !== null) throw baselineFailure('target', 'initial candidate already exists: ' + row.name);
  const tags = await tagsOf(row);
  const latest = tags?.latest ?? null;
  if (latest === BOOTSTRAP_VERSION || (latest === null && tags?.bootstrap === BOOTSTRAP_VERSION)) {
    const placeholder = await versionOf({ ...row, version: BOOTSTRAP_VERSION });
    if (placeholder?.name !== row.name) throw baselineFailure('predecessor', 'missing npm bootstrap for ' + row.name);
    if (placeholder.version !== BOOTSTRAP_VERSION) throw baselineFailure('predecessor', `invalid npm bootstrap version for ${row.name}: ${typeof placeholder.version === 'string' ? placeholder.version : typeof placeholder.version}`);
    if (previous && await versionOf({ ...row, version: previous }) !== null) throw baselineFailure('predecessor', 'prior npm stable version exists');
    return latest;
  }
  if (typeof latest !== 'string' || !stableVersion.test(latest)) throw baselineFailure('predecessor', 'verify first publication and trust for ' + row.name);
  if (latest !== previous) throw baselineFailure('predecessor', 'prior release has not reached npm latest for ' + row.name);
  if (!versionAfter(row.version, latest)) throw baselineFailure('target', 'refusing to move latest backwards for ' + row.name);
  return latest;
}

// #15945 merged on top of an unpublished #15943. Check *all* of main,
// including packages absent from the next bump (param-runtime in #15951).
// Use the same registry rules as prepare, without running candidate code.
export async function checkReleaseBaseline(root, squash) {
  function inventory(dir, baselineClass, label) {
    try {
      const packages = new Map();
      for (const { path, json: pkg } of readManifests(dir)) {
        if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw baselineFailure(baselineClass, `invalid package manifest in ${label}: ${path}`);
        if (pkg.private) continue;
        if (typeof pkg.name !== 'string' || !namePattern.test(pkg.name)) throw baselineFailure(baselineClass, `invalid public package name in ${label}: ${path}`);
        if (typeof pkg.version !== 'string' || !stableVersion.test(pkg.version)) {
          throw baselineFailure(baselineClass, `invalid public package version in ${label} for ${pkg.name}: ${typeof pkg.version === 'string' ? pkg.version : typeof pkg.version}`);
        }
        if (packages.has(pkg.name)) throw baselineFailure(baselineClass, `duplicate package in ${label}: ${pkg.name}`);
        packages.set(pkg.name, pkg.version);
      }
      if (!packages.size) throw baselineFailure(baselineClass, `no public packages found in ${label}`);
      return packages;
    } catch (error) {
      if (error?.baselineClass) throw error;
      throw baselineFailure(baselineClass, `unreadable manifests in ${label}: ${error?.message ?? String(error)}`, error);
    }
  }

  const main = inventory(root, 'main-input', 'main');
  const next = inventory(squash, 'target', 'version PR squash');
  if (next.size !== main.size || [...main.keys()].some(name => !next.has(name))) {
    throw baselineFailure('target', 'version PR changed the public package set');
  }
  let version;
  try { version = readWorkspaceVersion(root); } catch (error) { throw baselineFailure('main-input', `unreadable Cargo.toml workspace version on main: ${error.message}`, error); }
  if (!stableVersion.test(version)) throw baselineFailure('main-input', `invalid Cargo.toml workspace version on main: ${version}`);

  const rows = [...main];
  for (let i = 0; i < rows.length; i += 8) {
    await Promise.all(rows.slice(i, i + 8).map(async ([name, previous]) => {
      const target = next.get(name);
      if (target !== previous) {
        await checkStartingRegistry({ name, version: target }, previous);
      } else {
        const tags = await readTags({ name });
        if (tags?.latest !== previous) throw baselineFailure('predecessor', 'unpublished or mismatched main version for ' + name);
      }
    }));
  }

  // npm and Rust can finish independently. Bound retries across all crates.
  const deadline = Date.now() + 90000;
  for (const crate of CRATES) {
    if (crate !== CRATES[0]) await delay(1000);
    const latest = await fetchLatestPublishedVersion(crate, fetch, { deadline });
    if (latest !== version) throw baselineFailure('predecessor', 'unpublished or mismatched main version for ' + crate);
  }
}

function candidateTags(rows, head) {
  const refs = rows.map(({ name, version }) => 'refs/tags/' + name + '@' + version);
  const remote = run('git', ['ls-remote', '--refs', 'origin', ...refs]);
  const existing = new Map(remote ? remote.split('\n').map(line => line.split('\t').reverse()) : []);
  for (const ref of refs) {
    if (existing.has(ref)) assert.equal(existing.get(ref), head, 'release tag points elsewhere: ' + ref);
  }
  return refs.filter(ref => !existing.has(ref));
}

function smokeInstall(dir, rows) {
  const installDir = mkdtempSync(join(dir, 'stable-install-'));
  try {
    writeFileSync(join(installDir, 'package.json'), '{"name":"stable-candidate-install","private":true}');
    execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund',
      '--registry=' + registry, ...rows.map(row => row.archive)], { cwd: installDir, stdio: 'inherit', timeout: 240000 });
    const lock = json(join(installDir, 'package-lock.json'));
    for (const row of rows) {
      const installed = lock.packages['node_modules/' + row.name];
      assert.equal(installed?.version, row.version, 'clean install version mismatch for ' + row.name);
      assert.equal(installed?.integrity, row.integrity, 'clean install integrity mismatch for ' + row.name);
    }
  } finally {
    rmSync(installDir, { force: true, recursive: true });
  }
}

// #13830: package metadata and the tarball can become visible minutes apart.
export async function publicArchiveReady(row, observed) {
  const file = row.name.split('/').at(-1) + '-' + row.version + '.tgz';
  const url = registry + row.name + '/-/' + file;
  assert.equal(observed.dist.tarball, url);
  const response = await fetch(url, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000),
  });
  if (response.status === 404) return false;
  assert.equal(response.status, 200, 'npm archive read failed');
  const digest = createHash('sha512');
  for await (const chunk of response.body) digest.update(chunk);
  assert.equal('sha512-' + digest.digest('base64'), row.integrity, 'public archive differs');
  return true;
}

export async function publishCandidate({ batches, priorLatest }, {
  publish, versionOf = readVersion, tagsOf = readTags,
  wait = () => delay(15000), attempts = 41, report = console.log,
  verifyProvenance, archiveReady = publicArchiveReady,
}) {
  const inventory = [];
  async function verify(row, observed) {
    checkVersion(row, observed);
    assert.equal(observed.dist?.attestations?.provenance?.predicateType, provenance, 'missing npm provenance for ' + row.name);
    if (!await archiveReady(row, observed)) return false;
    return await verifyProvenance(row, observed) !== false;
  }
  async function observe(row) {
    const observed = await versionOf(row);
    if (observed !== null) assert.ok(await verify(row, observed), 'existing npm archive or provenance unavailable');
    const tags = await tagsOf(row);
    assert.ok(tags, 'npm package disappeared: ' + row.name);
    const latest = tags.latest ?? null;
    assert.equal(latest, observed ? row.version : priorLatest[row.name], 'npm latest changed for ' + row.name);
    return observed;
  }
  async function confirm({ row, result }) {
    // A successful client exit does not prove the upload is visible or usable.
    for (let i = 0; i < attempts; i++) {
      const observed = await versionOf(row);
      if (observed) {
        checkVersion(row, observed);
        if (observed.dist?.attestations?.provenance && await verify(row, observed)) {
          const latest = (await tagsOf(row))?.latest ?? null;
          if (latest === row.version) {
            result.status = 'published and verified';
            return;
          }
          assert.equal(latest, priorLatest[row.name], 'npm latest changed for ' + row.name);
        }
      }
      if (i + 1 < attempts) await wait();
    }
    assert.fail('npm did not confirm ' + row.name);
  }
  try {
    // A mismatch anywhere stops the resume before it can mutate another package.
    for (const row of batches.flat()) await observe(row);
    for (const batch of batches) {
      // Packages in one batch do not depend on each other. Upload them all, then
      // wait once: npm takes minutes to show each upload, and waiting per package
      // outran the job's time limit on a 41-package release.
      const uploaded = [];
      const failures = [];
      for (const row of batch) {
        const result = { name: row.name, version: row.version, status: 'pending' };
        inventory.push(result);
        try {
          if (await observe(row)) {
            result.status = 'already verified';
            continue;
          }
          result.status = 'write attempted';
          await publish(row);
          uploaded.push({ row, result });
        } catch (error) {
          failures.push(error);
          break;
        }
      }
      // Confirm what did upload even after a failure, so the inventory is true
      // and a resume finds those packages complete.
      for (const outcome of await Promise.allSettled(uploaded.map(confirm))) {
        if (outcome.status === 'rejected') failures.push(outcome.reason);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join('\n'));
    }
  } finally {
    report(inventory);
  }
  return inventory;
}

async function main([mode]) {
  const env = process.env;
  const binding = source(env);
  const changes = changedPublicVersions(process.cwd(), binding.base);
  if (mode === 'eligible') {
    appendFileSync(env.GITHUB_OUTPUT, 'needed=' + Boolean(changes.size) + '\n');
    return;
  }
  const expected = new Map([...changes].map(([name, { version }]) => [name, version]));
  assert.ok(expected.size, 'no public npm version changes in the candidate');
  const dir = env.STABLE_CANDIDATE_DIR;
  assert.ok(dir, 'stable candidate directory is required');
  if (mode === 'prepare') {
    const plan = currentPlan(env.RUNNER_TEMP, run, 'stable-publish-plan.json');
    checkPlan(plan, expected);
    const priorLatest = Object.fromEntries(await Promise.all(plan.plan.flat().map(async row =>
      [row.name, await checkStartingRegistry(row, changes.get(row.name).previous)])));
    const path = join(env.RUNNER_TEMP, 'stable-publish-plan.json');
    run('pnpm', ['exec', 'changeset', 'pack', '--from-publish-plan', path, '--out-dir', join(dir, 'packs')]);
    const sha = writeReceipt(dir, binding, plan, priorLatest);
    smokeInstall(env.RUNNER_TEMP, openReceipt(dir, sha, binding, expected).batches.flat());
    appendFileSync(env.GITHUB_OUTPUT, 'receipt=' + sha + '\n');
    appendFileSync(env.GITHUB_STEP_SUMMARY, 'Stable candidate `' + binding.head + '`\n\nReceipt SHA-256 `' + sha +
      '`\n\n' + plan.plan.flat().map(row => '- ' + row.name + '@' + row.version).join('\n') + '\n');
    return;
  }
  const candidate = openReceipt(dir, env.STABLE_CANDIDATE_RECEIPT, binding, expected);
  const rows = candidate.batches.flat();
  candidateTags(rows, binding.head);
  if (mode === 'check') return;
  assert.equal(mode, 'publish');
  await publishCandidate(candidate, {
    verifyProvenance: async (row, observed) => {
      const url = observed.dist.attestations.url;
      assert.match(url, /^https:\/\/registry\.npmjs\.org\/-\/npm\/v1\/attestations\//);
      const bundle = await get(url);
      if (bundle === null) return false;
      checkProvenance(bundle, row, binding.head);
      return true;
    },
    publish: row => {
      const { archive, name, version } = row;
      try {
        execFileSync('npm', ['publish', archive, '--registry=' + registry, '--tag=latest', '--access=public',
          '--provenance', '--ignore-scripts'], { timeout: 120000, stdio: 'inherit' });
      } catch (error) {
        console.error('Some packages failed to publish:\n' + name + '@' + version + '\n└ ' + error.message);
        throw error;
      }
      console.log('Successfully published:\n' + name + '@' + version);
    },
    report: inventory => console.log('Stable npm inventory:', JSON.stringify(inventory)),
  });
  const refs = candidateTags(rows, binding.head);
  if (refs.length) {
    run('git', ['push', '--atomic', ...refs.map(ref => '--force-with-lease=' + ref + ':'),
      'origin', ...refs.map(ref => binding.head + ':' + ref)]);
  }
  appendFileSync(env.GITHUB_OUTPUT, 'published=true\n');
}

if (isMainEntry(import.meta.url)) await main(process.argv.slice(2));
