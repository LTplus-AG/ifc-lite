/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for the federation id math gate (#12215). Everything runs against
 * synthetic TypeScript, in memory or in an `mkdtemp` tree, never against the
 * repo, so a change to the sources cannot make these vacuously green.
 *
 * Run: `node --test scripts/check-federation-id-math.test.mjs`
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

// The changed-test oracle removes newly added scripts. Keep this test loadable
// in that state so a missing gate fails an assertion, not the import.
const gate = await import('./check-federation-id-math.mjs').catch(() => null);
const api = () => {
  assert.ok(gate, 'federation id math gate must be available');
  return gate;
};

const PROD = 'apps/viewer/src/x.ts';
const sites = (src, path = PROD) => api().scanSource(path, src).map((h) => h.text);

test('#12215 the spellings the issue counted are hits', () => {
  // Verbatim from the sites #12215 classified.
  assert.deepEqual(sites('const l = mesh.expressId - idOffset;'), ['mesh.expressId - idOffset']);
  assert.deepEqual(sites('const g = h.productId + model.idOffset;'), ['h.productId + model.idOffset']);
  assert.deepEqual(sites('const g = expressId + state.models.get(id)!.idOffset;'), ['expressId + state.models.get(id)!.idOffset']);
  assert.deepEqual(sites('const g = expressId + (model.idOffset ?? 0);'), ['expressId + (model.idOffset ?? 0)']);
  assert.deepEqual(sites('mesh.expressId += provisional.value.idOffset;'), ['mesh.expressId += provisional.value.idOffset']);
  assert.deepEqual(sites('const l = g - this.idOffset;'), ['g - this.idOffset']);
  assert.deepEqual(sites("const l = g - m['idOffset'];"), ["g - m['idOffset']"]);
  assert.deepEqual(sites('const l = g - (m.idOffset as number);'), ['g - (m.idOffset as number)']);
});

test('#12215 a .tsx file is parsed as TSX', () => {
  assert.equal(sites('const a = <div id={String(g - model.idOffset)} />;', 'apps/viewer/src/x.tsx').length, 1);
});

test('#12215 comments, strings, offset-vs-offset ordering and other names are not hits', () => {
  assert.deepEqual(sites('// g = local + idOffset\n/* idOffset + 1 */ const s = "x - idOffset";'), []);
  assert.deepEqual(sites('const t = `$' + '{a} + idOffset`;'), [], 'template text is not code');
  assert.deepEqual(sites('models.sort((a, b) => a.idOffset - b.idOffset);'), [], 'a comparator orders offsets');
  assert.deepEqual(sites('gidOffset += ge - gs; const o = model.idOffset;'), [], 'a read without arithmetic is not a site');
  assert.deepEqual(sites('const x = a * idOffset;'), [], 'only + and - translate ids');
});

test('#12215 test sources, test support and fixtures are not production', () => {
  const { isProductionSource } = api();
  assert.equal(isProductionSource('x.ts'), true);
  assert.equal(isProductionSource('x.tsx'), true);
  for (const name of ['x.test.ts', 'x.test.tsx', 'x.spec.ts', 'x.d.ts', 'x.test-support.ts', 'store-fixture.ts', 'x.mjs']) {
    assert.equal(isProductionSource(name), false, name);
  }
});

test('#12215 reviewed rows need a count, a path and a reason', () => {
  const { parseReviewed } = api();
  assert.deepEqual([...parseReviewed('# header\n\n2 apps/a.ts  # ingest\n')], [['apps/a.ts', 2]]);
  assert.throws(() => parseReviewed('2 apps/a.ts\n'), /reason/);
  assert.throws(() => parseReviewed('apps/a.ts  # no count\n'), /reason/);
  assert.throws(() => parseReviewed('1 apps/a.ts  # x\n1 apps/a.ts  # y\n'), /duplicate/);
});

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'fed-id-math-'));
  for (const [path, src] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), src);
  }
  return root;
}

test('#12215 an unreviewed site fails, a reviewed one passes, a removed one is stale', (t) => {
  const { runCheck } = api();
  const root = tree({
    'apps/viewer/src/ingest.ts': 'm.expressId = m.expressId + idOffset;',
    'apps/viewer/src/panel.ts': 'const local = g - model.idOffset;',
    'apps/viewer/src/clean.ts': 'const g = toGlobalIdFromModels(models, id, local);',
    'apps/viewer/src/test/helper.ts': 'const local = g - model.idOffset;',
    'apps/viewer/src/panel.test.ts': 'const local = g - model.idOffset;',
    'packages/pkg/src/a.ts': 'const local = g - model.idOffset;',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reviewed = new Map([['apps/viewer/src/ingest.ts', 1], ['apps/viewer/src/clean.ts', 1]]);
  const r = runCheck(root, { reviewed, fileFloor: 1 });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.violations.map((v) => `${v.path}:${v.line}`).sort(), ['apps/viewer/src/panel.ts:1', 'packages/pkg/src/a.ts:1']);
  assert.deepEqual(r.stale, [{ path: 'apps/viewer/src/clean.ts', count: 1, found: 0 }]);
  assert.equal(r.scanned, 4, 'test dirs and *.test.ts are skipped');
});

test('#12215 a reviewed file that gains a site fails', (t) => {
  const { runCheck } = api();
  const root = tree({ 'apps/viewer/src/ingest.ts': 'a = b + idOffset; c = d - idOffset;' });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = runCheck(root, { reviewed: new Map([['apps/viewer/src/ingest.ts', 1]]), fileFloor: 1 });
  assert.equal(r.violations.length, 2);
});

test('#12215 a broken walker fails loudly instead of passing an empty tree', (t) => {
  const { runCheck } = api();
  const root = tree({ 'apps/viewer/src/a.ts': 'export {};' });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.match(runCheck(root).errors.join('\n'), /suspiciously small/);
  assert.match(runCheck(root, { roots: ['apps/missing/src'], fileFloor: 0 }).errors.join('\n'), /scan root missing/);
  const empty = tree({});
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.match(runCheck(empty, { fileFloor: 0 }).errors.join('\n'), /no packages/);
});
