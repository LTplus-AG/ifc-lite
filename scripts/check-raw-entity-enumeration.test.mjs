/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE_CLI = fileURLToPath(new URL('./check-raw-entity-enumeration.mjs', import.meta.url));
// The changed-test oracle removes newly added production files. Keep this test
// loadable in that state so a missing detector fails an assertion, not import.
const detector = await import('./lib/raw-entity-enumeration.mjs').catch(() => null);
const scanRawEntityAccess = (...args) => {
  assert.ok(detector, 'raw entity detector must be available');
  return detector.scanRawEntityAccess(...args);
};
const excessRawAccess = (...args) => {
  assert.ok(detector, 'raw entity detector must be available');
  return detector.excessRawAccess(...args);
};
const changedPathBaselines = (...args) => {
  assert.ok(detector, 'raw entity detector must be available');
  return detector.changedPathBaselines(...args);
};

const path = 'packages/mcp/src/tools/example.ts';
const scan = (source) => scanRawEntityAccess(path, source);

test('#5236 raw-access gate finds a new enumerator, including a duplicate in the same function', () => {
  const old = scan('function query(m) { for (const row of m.store.entityIndex.byType) use(row); }');
  const added = scan('function query(m) { for (const row of m.store.entityIndex.byType) use(row); for (const row of m.store.entityIndex.byType) use(row); }');
  assert.equal(old.length, 1);
  assert.equal(excessRawAccess(old, added).length, 1);
});

test('#5236 a renamed file keeps its source budget while a new file starts empty', () => {
  const baselines = changedPathBaselines('R100\told.ts\trenamed.ts\nM\tedited.ts\nA\tnew.ts');
  assert.equal(baselines.get('renamed.ts'), 'old.ts');
  assert.equal(baselines.get('edited.ts'), 'edited.ts');
  assert.equal(baselines.get('new.ts'), null);
});

test('#5236 moving a raw read between callbacks cannot reuse its old budget slot', () => {
  const old = scan('function query(items, store) { return items.map(() => store.entityIndex.byType); }');
  const moved = scan('function query(items, store) { return items.filter(() => store.entityIndex.byType); }');
  assert.equal(excessRawAccess(old, moved).length, 1);
});

test('#5236 identical call names in separate callbacks keep separate slots', () => {
  const old = scan('function q(items, store) { const a = items.map(() => store.entityIndex.byType); const b = items.map(() => use()); }');
  const moved = scan('function q(items, store) { const a = items.map(() => use()); const b = items.map(() => store.entityIndex.byType); }');
  assert.equal(old.length, 1);
  assert.equal(excessRawAccess(old, moved).length, 1);
});

test('#5236 anonymous arguments of one call keep separate callback slots', () => {
  const old = scan('function q(store) { run(() => store.entityIndex.byType, () => use()); }');
  const moved = scan('function q(store) { run(() => use(), () => store.entityIndex.byType); }');
  assert.equal(old.length, 1);
  assert.equal(excessRawAccess(old, moved).length, 1);
});

test('#5236 raw arguments of one call keep separate slots', () => {
  const old = scan('function q(store) { run(store.entityIndex.byType, use()); }');
  const moved = scan('function q(store) { run(use(), store.entityIndex.byType); }');
  assert.equal(old.length, 1);
  assert.equal(excessRawAccess(old, moved).length, 1);
});

test('#5236 moving a raw read between ordinary call statements uses a new slot', () => {
  const old = scan('function q(store, a, b) { if (a) use(store.entityIndex.byType); if (b) use(x); }');
  const moved = scan('function q(store, a, b) { if (a) use(x); if (b) use(store.entityIndex.byType); }');
  assert.equal(old.length, 1);
  assert.equal(excessRawAccess(old, moved).length, 1);
});

test('#5236 same-named owners have separate budget slots', () => {
  const old = scan('function query() { return store.entityIndex.byType; }');
  const moved = scan('function query() { return []; } function query() { return store.entityIndex.byType; }');
  assert.equal(excessRawAccess(old, moved).length, 1);
});

test('#5236 formatted and optional table-count reads reach the AST detector', () => {
  const hits = scan('function count(entities) { return entities\n.count + entities?.count; }');
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((hit) => hit.key.split('|')[2]), ['entities.count', 'entities.count']);
});

test('#5236 raw-access gate catches table-count loops and byId point reads', () => {
  const hits = scan('function select(entities, store) { for (let i = 0; i < entities.count; i++) use(i); store.entityIndex.byId.get(7); }');
  assert.deepEqual(hits.map((hit) => hit.key.split('|')[2]), ['entities.count', 'entityIndex.byId']);
  assert.equal(excessRawAccess([], hits).length, 2);
});

test('#5236 direct index bindings and getByType calls cannot bypass the raw-access gate', () => {
  const hits = scan(`function select(entityIndex, entities, store) {
    for (const ids of entityIndex.byType.values()) use(ids);
    entityIndex.byId.get(7);
    entities.getByType(3);
    store.entities.getByType(4);
  }`);
  assert.deepEqual(hits.map((hit) => hit.key.split('|')[2]), [
    'entityIndex.byType', 'entityIndex.byId', 'entities.getByType', 'entities.getByType',
  ]);
  assert.equal(excessRawAccess([], hits).length, 4);
});

test('#5249 spatial containment indexes are scanned with optional and direct receivers', () => {
  const hits = scan(`function select(store, spatialHierarchy, unrelated) {
    store.spatialHierarchy?.byStorey.get(1);
    store.spatialHierarchy.byBuilding.get(2);
    spatialHierarchy.bySite.get(3);
    spatialHierarchy.bySpace.get(4);
    store.spatialHierarchy?.elementToStorey.get(5);
    unrelated.byStorey.get(6);
  }`);
  assert.deepEqual(hits.map((hit) => hit.kind), [
    'spatialHierarchy.byStorey', 'spatialHierarchy.byBuilding',
    'spatialHierarchy.bySite', 'spatialHierarchy.bySpace',
    'spatialHierarchy.elementToStorey',
  ]);
});

test('#5249 existing spatial reads retain a temporary slot, while new reads fail', () => {
  const old = scan('function q(store) { return store.spatialHierarchy.byStorey.get(1); }');
  assert.deepEqual(excessRawAccess(old, old, true), []);
  const added = scan('function q(store) { if (store.spatialHierarchy.byStorey.get(2)) use(); return store.spatialHierarchy.byStorey.get(1); }');
  assert.equal(excessRawAccess(old, added, true).length, 1,
    'one added read cannot reuse the old slot');
  assert.equal(excessRawAccess(old, added).length, 1,
    'unreviewed files also reject a new spatial read');
  const documented = scan(`function q(store) {
    // @raw-entity-enumeration-ok freshly parsed store with no mutation view
    return store.spatialHierarchy.byStorey.get(1);
  }`);
  assert.deepEqual(excessRawAccess(old, documented, true), []);
});

test('#5236 removal shrinks the raw-access census', () => {
  const old = scan('function query(m) { for (const row of m.store.entityIndex.byType) use(row); }');
  assert.equal(old.length, 1);
  assert.deepEqual(excessRawAccess(old, scan('function query(m) { use(m); }')), []);
});

test('#5236 a reviewed file loses its old raw-access allowance', () => {
  const old = scan('function query(store) { return store.entityIndex.byType; }');
  assert.equal(excessRawAccess(old, old).length, 0, 'unreviewed files retain the temporary baseline');
  assert.equal(excessRawAccess(old, old, true).length, 1, 'reviewed files require an explicit reason even for an old site');
  const documented = scan(`function query(store) {
    // @raw-entity-enumeration-ok source snapshot only; no live overlay can reach this helper
    return store.entityIndex.byType;
  }`);
  assert.equal(excessRawAccess(old, documented, true).length, 0);
});

test('#5236 deliberate raw read needs an adjacent reason', () => {
  const intentional = scan(`function watermark(store) {
  // @raw-entity-enumeration-ok Keep tombstones so express IDs are never reused.
  for (const id of store.entityIndex.byId.keys()) use(id);
}`);
  assert.equal(intentional[0].reason, 'Keep tombstones so express IDs are never reused.');
  assert.deepEqual(excessRawAccess([], intentional), []);
  const unmarked = scan('function watermark(store) { for (const id of store.entityIndex.byId.keys()) use(id); }');
  assert.equal(excessRawAccess([], unmarked).length, 1);
  assert.equal(excessRawAccess(intentional, unmarked).length, 1,
    'an annotated base site cannot lend its slot to a new unmarked read');
});

test('a tag or branch named origin/main at HEAD cannot hide a new raw enumeration', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'raw-entity-enum-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hermetic = [
    '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
  ];
  const git = (...args) => execFileSync('git', [...hermetic, ...args], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  mkdirSync(join(dir, 'packages/example/src'), { recursive: true });
  mkdirSync(join(dir, 'apps/viewer/src'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'packages/example/src/example.ts'), 'export const ok = 1;\n');
  writeFileSync(join(dir, 'apps/viewer/src/example.ts'), 'export function read(store: any) { return store; }\n');
  writeFileSync(join(dir, 'scripts/raw-entity-enumeration-reviewed-files.txt'), '# none\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  git('checkout', '-q', '-b', 'feature');
  writeFileSync(
    join(dir, 'apps/viewer/src/example.ts'),
    'export function read(store: any) { return store.entityIndex.byType; }\n',
  );
  git('add', 'apps/viewer/src/example.ts');
  git('commit', '-qm', 'add raw read');
  // An abbreviated `origin/main` resolves to these refs at HEAD, hiding the committed change.
  git('tag', 'origin/main', 'HEAD');
  git('branch', 'origin/main', 'HEAD');

  const res = spawnSync(process.execPath, [GATE_CLI, '--root', dir], { encoding: 'utf8' });
  const out = `${res.stdout}${res.stderr}`;
  assert.equal(res.status, 1, `expected gate to fail on new raw read:\n${out}`);
  assert.match(out, /NEW raw entity access: apps\/viewer\/src\/example\.ts\|.*\|entityIndex\.byType\|.* at line 1/);
});
