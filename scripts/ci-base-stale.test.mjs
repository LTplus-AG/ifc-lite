/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The base-stale sweep end to end against a fake GitHub: a PR's file list is
 * pinned to the PR's own recorded base commit (`pull.base.sha`), not main's
 * tip, so a PR behind main gets a real verdict; a base that moves while the
 * files are paged still fails closed.
 *
 * Run: node --test scripts/ci-base-stale.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './ci-base-stale.mjs';
import { createDiffReaders } from './lib/base-stale-diffs.mjs';

const REPO = 'owner/repo';
const MAIN_TIP = 'a'.repeat(40);
const PR_BASE = 'b'.repeat(40); // the PR's recorded base: behind main
const TESTED_BASE = 'c'.repeat(40); // main as the PR's Test run merged it
const HEAD = 'd'.repeat(40);
const NUMBER = 7;

const families = ['bundle', 'native-instructions'].map((family) => ({ family, metrics: [{ id: 'size', value: 50 }] }));

/**
 * A fake io for one labelled PR. `pullBases` is the PR's `base.sha` per
 * successive `GET pulls/<n>` read (the last repeats). `mainMoved` is what
 * main changed since the PR's tested base.
 */
function fakeIo({ pullBases, mainMoved }) {
  const stats = { calls: 0, downloads: 0, cacheHits: 0 };
  const store = { mainMeasurements: {}, prMeasurements: {}, prFiles: {}, posted: {}, released: {} };
  let reads = 0;
  const pull = (number) => {
    assert.equal(number, NUMBER);
    const sha = pullBases[Math.min(reads, pullBases.length - 1)];
    reads += 1;
    return { number, head: { sha: HEAD, repo: { full_name: REPO } }, base: { ref: 'main', sha } };
  };
  const api = (path) => {
    stats.calls += 1;
    if (path.startsWith(`repos/${REPO}/pulls/${NUMBER}/files`)) return [{ filename: 'rust/geometry/src/lib.rs' }];
    throw new Error(`unexpected API call ${path}`);
  };
  const { prFiles } = createDiffReaders({ repo: REPO, cwd: process.cwd(), api, git: () => '', haveCommit: () => false, pull, prFileCache: store.prFiles, stats });
  return {
    stats,
    store,
    setBudget() {},
    coreRemaining: () => null,
    mainTip: () => MAIN_TIP,
    ceilingsAt: () => new Map(families.map(({ family }) => [family, { entries: [{ id: 'size', ceiling: 100, tolerance: { kind: 'exact', value: 0 } }] }])),
    queueCandidates: () => ({ prs: [{ number: NUMBER, headRefOid: HEAD, isCrossRepository: false, baseRefName: 'main' }], capped: false }),
    inRunOnHeads: () => new Set(),
    pull,
    prFiles,
    prMeasurement: () => ({ families, testedBase: TESTED_BASE, runId: 99 }),
    mainMeasurementAt: () => ({ sha: TESTED_BASE, families }),
    latestMainMeasurement: () => ({ sha: MAIN_TIP, families }),
    movedSince: (base, tip) => {
      assert.equal(base, TESTED_BASE);
      assert.equal(tip, MAIN_TIP);
      return { files: mainMoved, commits: 3, capped: false };
    },
    mergeParents: () => null,
    existingStatus: () => null,
    postStatus: () => assert.fail('a dry run posts no status'),
  };
}

function sweep(io) {
  const dir = mkdtempSync(join(tmpdir(), 'base-stale-test-'));
  try {
    const jsonOut = join(dir, 'verdicts.jsonl');
    const log = console.log;
    console.log = () => {};
    try {
      assert.equal(run({ mode: 'sweep', pr: null, dryRun: true, jsonOut }, { GITHUB_REPOSITORY: REPO }, () => io), 0);
    } finally {
      console.log = log;
    }
    const rows = readFileSync(jsonOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.length, 1);
    return rows[0];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a PR behind main (pull.base.sha != main tip) is judged stale, not unknown', () => {
  const row = sweep(fakeIo({ pullBases: [PR_BASE], mainMoved: ['rust/geometry/src/other.rs'] }));
  assert.equal(row.verdict, 'stale', `verdict ${row.verdict}: ${row.reasons.join('; ')}`);
  assert.equal(row.mainTip, MAIN_TIP);
  assert.deepEqual(row.rust.overlap, ['rust/geometry']);
});

test('a PR behind main whose main changes miss its crates is judged fresh, not unknown', () => {
  const row = sweep(fakeIo({ pullBases: [PR_BASE], mainMoved: ['rust/other-crate/src/lib.rs'] }));
  assert.equal(row.verdict, 'fresh', `verdict ${row.verdict}: ${row.reasons.join('; ')}`);
});

test("a PR whose base commit advances while its files are paged still fails closed to unknown", () => {
  const row = sweep(fakeIo({ pullBases: [PR_BASE, MAIN_TIP], mainMoved: ['rust/geometry/src/other.rs'] }));
  assert.equal(row.verdict, 'unknown');
  assert.deepEqual(row.reasons, [`harness: PR #${NUMBER} base advanced while its files were read`]);
});

test('prFiles pins the PR base it read before paging and caches the list under it', () => {
  const stats = { calls: 0, downloads: 0, cacheHits: 0 };
  const cache = {};
  let base = PR_BASE;
  const pull = () => ({ head: { sha: HEAD }, base: { ref: 'main', sha: base } });
  const api = () => {
    stats.calls += 1;
    return [{ filename: 'b.rs', previous_filename: 'a.rs' }];
  };
  const { prFiles } = createDiffReaders({ repo: REPO, cwd: process.cwd(), api, git: () => '', haveCommit: () => false, pull, prFileCache: cache, stats });
  assert.deepEqual(prFiles(NUMBER, HEAD, 'main'), ['b.rs', 'a.rs']);
  assert.equal(cache[`${HEAD}#${NUMBER}@main`].baseSha, PR_BASE);
  assert.deepEqual(prFiles(NUMBER, HEAD, 'main'), ['b.rs', 'a.rs']);
  assert.equal(stats.cacheHits, 1);
  assert.equal(stats.calls, 1);
  // The PR's recorded base moved (a push re-based it): the old list is not reused.
  base = MAIN_TIP;
  prFiles(NUMBER, HEAD, 'main');
  assert.equal(stats.calls, 2);
  assert.equal(cache[`${HEAD}#${NUMBER}@main`].baseSha, MAIN_TIP);
});
