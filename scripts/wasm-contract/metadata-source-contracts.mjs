/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseMeshesViaPrePass } from '../lib/mesh-via-prepass.mjs';

/**
 * Metadata and source-attribution boundary contracts:
 * - Schema-local keyword labelling across WASM (#4203)
 * - geometryClass ordinals (Rust -> TS contract)
 * - Source ids: IfcRepresentationItem vs IfcMaterial layer (#3199)
 */
export function runMetadataAndSourceContracts({
  api,
  columnContent,
  layeredAvailable,
  layeredIfc,
  fixturesHint,
  test,
  skip,
}) {
  // ===== schema-local keywords keep their exact type across WASM (#4203) =====
  console.log('\n📋 schema-local keyword labelling (Rust → JS, #4203)');

  test('a schema-local keyword crosses as its exact type, not "Unknown" (#4203)', () => {
    const modern = columnContent;
    assert.ok(modern.includes('IFCCOLUMN('), 'fixture lost its columns — the respelling would test nothing');
    const legacy = modern.replace(/IFCCOLUMN\(/g, 'IFCBEAMSTANDARDCASE(');

    const collect = (content) => {
      const collection = parseMeshesViaPrePass(api, content);
      const types = [];
      try {
        for (let i = 0; i < collection.length; i++) {
          const m = collection.get(i);
          if (!m) continue;
          try {
            types.push(m.ifcType);
          } finally {
            m.free();
          }
        }
      } finally {
        collection.free();
      }
      return types;
    };

    const before = collect(modern);
    const after = collect(legacy);

    assert.ok(before.length > 0, 'the fixture must produce meshes, or this pins nothing');
    assert.equal(after.length, before.length, 'the respelling changed how many meshes are produced');
    assert.ok(
      after.every((t) => t === 'IfcBeamStandardCase'),
      `expected every mesh to label as IfcBeamStandardCase, saw ${JSON.stringify([...new Set(after)])}`,
    );
  });

  // ===== geometryClass ordinals, pinned at the real boundary =====
  if (layeredAvailable) {
    console.log('\n📋 geometryClass ordinals (Rust → TS contract)');
    const layeredContent = readFileSync(layeredIfc, 'utf-8');

    test('a layered wall emits GEOM_CLASS_LAYER_SLICE === 3', () => {
      const collection = parseMeshesViaPrePass(api, layeredContent);
      const classes = new Set();
      try {
        for (let i = 0; i < collection.length; i++) {
          const m = collection.get(i);
          if (!m) continue;
          try {
            classes.add(m.geometryClass);
          } finally {
            m.free();
          }
        }
      } finally {
        collection.free();
      }

      assert.ok(
        classes.has(3),
        `expected a material-layer slice tagged 3; saw classes ${[...classes].sort().join(', ')}`,
      );
      assert.ok(
        classes.has(0),
        `expected placed occurrences tagged 0; saw classes ${[...classes].sort().join(', ')}`,
      );
    });

    // ===== source ids: representation item vs material layer (#3199) =====
    console.log('\n📋 source ids: representation item vs material layer (#3199)');

    const rawCollection = (content) => {
      const bytes = new TextEncoder().encode(content);
      try {
        const pre = api.buildPrePassOnce(bytes);
        const rtc = (pre && pre.rtcOffset) || [0, 0, 0];
        return api.processGeometryBatch(
          bytes, pre.jobs, pre.unitScale, rtc[0] || 0, rtc[1] || 0, rtc[2] || 0, pre.needsShift,
          pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
        );
      } finally {
        if (api.clearPrePassCache) api.clearPrePassCache();
      }
    };

    const readIds = (content) => {
      const col = rawCollection(content);
      const rows = [];
      try {
        for (let i = 0; i < col.length; i++) {
          const m = col.get(i);
          if (!m) continue;
          try {
            rows.push({
              expressId: m.expressId,
              geometryClass: m.geometryClass,
              geometryItemId: m.geometryItemId,
              materialId: m.materialId,
            });
          } finally {
            m.free();
          }
        }
      } finally {
        col.free();
      }
      return rows;
    };

    let layeredRowsMemo = null;
    const layeredRows = () => (layeredRowsMemo ??= readIds(layeredContent));

    test('every mesh carries exactly one source id, never both and never neither', () => {
      const rows = layeredRows();
      assert.ok(rows.length > 0, 'the fixture produced no meshes, so nothing below is pinned');
      const both = rows.filter((r) => r.geometryItemId !== undefined && r.materialId !== undefined);
      const neither = rows.filter((r) => r.geometryItemId === undefined && r.materialId === undefined);
      assert.equal(both.length, 0, `${both.length} mesh(es) carry BOTH ids, e.g. #${both[0]?.expressId}`);
      assert.equal(neither.length, 0, `${neither.length} mesh(es) carry NO id, e.g. #${neither[0]?.expressId}`);
    });

    test('a two-item element carries a distinct geometryItemId per piece, and no material id', () => {
      const rows = layeredRows();
      const byElement = new Map();
      for (const r of rows) {
        if (r.geometryItemId === undefined) continue;
        let ids = byElement.get(r.expressId);
        if (!ids) byElement.set(r.expressId, (ids = new Set()));
        ids.add(r.geometryItemId);
      }
      const multi = [...byElement.entries()].filter(([, ids]) => ids.size >= 2);
      assert.ok(
        multi.length > 0,
        'no element produced two distinct geometryItemIds — either the fixture stopped ' +
          'producing multi-item elements, or every piece is being stamped with the same id',
      );
      for (const [, ids] of byElement) {
        for (const id of ids) {
          assert.ok(Number.isInteger(id) && id > 0, `geometryItemId ${id} is not a plausible express id`);
        }
      }
      const multiIds = new Set(multi.map(([expressId]) => expressId));
      const stray = rows.filter((r) => multiIds.has(r.expressId) && r.materialId !== undefined);
      assert.equal(stray.length, 0, `a multi-item element also reported a materialId: #${stray[0]?.expressId}`);
    });

    test('a material-layered wall reports materialId, and geometryItemId undefined', () => {
      const rows = layeredRows();
      const sliced = rows.filter((r) => r.materialId !== undefined);
      assert.ok(sliced.length > 0, 'no mesh carried a materialId — the layer slicer did not run');
      for (const r of sliced) {
        assert.equal(r.geometryItemId, undefined, `#${r.expressId} carries a materialId AND a geometryItemId`);
        assert.equal(r.geometryClass, 3, `#${r.expressId} carries a materialId at class ${r.geometryClass}`);
      }
    });

    test('geometryClass 3 does NOT imply a material id: a bailed slice keeps its item id', () => {
      const rows = layeredRows();
      const classThree = rows.filter((r) => r.geometryClass === 3);
      assert.ok(classThree.length > 0, 'no class-3 meshes at all — this pins nothing');
      const bailed = classThree.filter((r) => r.geometryItemId !== undefined);
      assert.ok(
        bailed.length > 0,
        'every class-3 mesh carried a materialId, so this fixture can no longer ' +
          'distinguish "the flag comes from the collection" from "the flag is derived from geometryClass"',
      );
      for (const r of bailed) {
        assert.equal(r.materialId, undefined, `#${r.expressId} carries both ids`);
      }
    });

    test('an air-gap layer reports NO material, not IfcMaterial #0', () => {
      const withMaterial = /IFCMATERIALLAYER\(#3876,/g;
      assert.ok(
        withMaterial.test(layeredContent),
        'the fixture no longer has the layer this test edits — pick another IFCMATERIALLAYER',
      );
      const airGap = layeredContent.replace(withMaterial, 'IFCMATERIALLAYER($,');

      const before = layeredRows().filter((r) => r.materialId === 3876);
      assert.ok(before.length > 0, 'material #3876 sliced no layers, so the edit below proves nothing');

      const after = readIds(airGap).filter((r) => r.geometryClass === 3);
      assert.ok(!after.some((r) => r.materialId === 3876), 'a slice still reports the material id that was removed from the file');

      const zeros = after.filter((r) => r.materialId === 0);
      assert.equal(zeros.length, 0, `${zeros.length} air-gap slice(s) reported IfcMaterial #0 (e.g. #${zeros[0]?.expressId})`);

      const unattributed = after.filter((r) => r.materialId === undefined && r.geometryItemId === undefined);
      assert.ok(
        unattributed.length >= before.length,
        `dropping the material ref should leave ${before.length} slice(s) present but unattributed, saw ${unattributed.length}`,
      );
      for (const r of unattributed) {
        assert.equal(r.geometryItemId, undefined, `air-gap slice #${r.expressId} adopted a geometryItemId instead of reporting nothing`);
      }
    });

    test('the prepass FACADE carries both ids, not just the raw collection', () => {
      const meshes = parseMeshesViaPrePass(api, layeredContent);
      let items = 0;
      let materials = 0;
      let both = 0;
      try {
        for (let i = 0; i < meshes.length; i++) {
          const m = meshes.get(i);
          if (!m) continue;
          try {
            const hasItem = m.geometryItemId !== undefined && m.geometryItemId !== null;
            const hasMaterial = m.materialId !== undefined && m.materialId !== null;
            if (hasItem && hasMaterial) both++;
            else if (hasItem) items++;
            else if (hasMaterial) materials++;
          } finally {
            if (m.free) m.free();
          }
        }
      } finally {
        if (meshes.free) meshes.free();
      }

      const raw = layeredRows();
      assert.equal(items, raw.filter((r) => r.geometryItemId !== undefined).length, 'the facade dropped or invented geometryItemId relative to the raw collection');
      assert.equal(materials, raw.filter((r) => r.materialId !== undefined).length, 'the facade dropped or invented materialId relative to the raw collection');
      assert.equal(both, 0, `${both} mesh(es) carried BOTH ids through the facade`);
      assert.ok(items > 0 && materials > 0, `non-vacuity: items=${items} materials=${materials}`);
    });

    test('takeMesh reports the same ids as get, and stays read-once', () => {
      const viaGet = layeredRows();
      const col = rawCollection(layeredContent);
      const viaTake = [];
      try {
        for (let i = 0; i < col.length; i++) {
          const m = col.takeMesh(i);
          if (!m) continue;
          try {
            viaTake.push({
              expressId: m.expressId,
              geometryItemId: m.geometryItemId,
              materialId: m.materialId,
              vertexCount: m.vertexCount,
            });
          } finally {
            m.free();
          }
        }

        assert.equal(viaTake.length, viaGet.length, 'takeMesh and get disagree on how many meshes there are');
        for (let i = 0; i < viaTake.length; i++) {
          assert.equal(viaTake[i].expressId, viaGet[i].expressId, `mesh ${i}: express ids diverged`);
          assert.equal(viaTake[i].geometryItemId, viaGet[i].geometryItemId, `mesh ${i} (#${viaGet[i].expressId}): takeMesh geometryItemId disagrees with get`);
          assert.equal(viaTake[i].materialId, viaGet[i].materialId, `mesh ${i} (#${viaGet[i].expressId}): takeMesh materialId disagrees with get`);
        }
        assert.ok(viaTake.some((r) => r.vertexCount > 0), 'the first take returned no geometry at all');
        assert.notEqual(viaTake[0].expressId, 0, 'fixture mesh 0 has no express id to lose');

        const again = col.takeMesh(0);
        assert.ok(again, 'a second takeMesh returned nothing at all');
        try {
          assert.equal(again.vertexCount, 0, 'a second takeMesh still returned vertex data');
          assert.equal(again.expressId, 0, 'a second takeMesh should report a default expressId');
          for (const field of ['geometryItemId', 'materialId']) {
            assert.equal(again[field], undefined, `a second takeMesh should report no ${field}, got ${again[field]}`);
          }
        } finally {
          again.free();
        }
      } finally {
        col.free();
      }
    });
  } else {
    skip('geometryClass ordinals (Rust \u2192 TS contract)', `${layeredIfc} missing \u2014 ${fixturesHint}`);
    skip('source ids: representation item vs material layer (#3199)', `${layeredIfc} missing — ${fixturesHint}`);
  }
}
