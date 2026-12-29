/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { SiteContextLayer } from '@ifc-lite/site-context';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { applySiteContextVisualStyle, clearSavedSiteContextDrapes } from './apply-lookdev-style';
import { siteContextViewerModel } from './site-context-model';
import { resolveContextPalette } from './context-lookdev';

function layerWithParts(kind: SiteContextLayer['kind'], names: string[]): SiteContextLayer {
  const triangles = names.map((_, i) => [i, 0, 0, i + 1, 0, 0, i, 1, 0]);
  return {
    kind, complete: true, attribution: [], issues: [],
    features: [{
      id: 'source:4711', name: 'Context', ifcType: kind === 'buildings' ? 'IfcBuilding' : 'IfcGeographicElement',
      attributes: {}, provenance: {}, origin: [0, 0, 0],
      mesh: {
        positions: Float32Array.from(triangles.flat()),
        normals: Float32Array.from(names.flatMap(() => [0, 0, 1, 0, 0, 1, 0, 0, 1])),
        indices: Uint32Array.from({ length: names.length * 3 }, (_, i) => i),
        parts: names.map((name, i) => ({ name, firstIndex: i * 3, indexCount: 3 })),
      },
    }],
  };
}

for (const layer of [
  layerWithParts('terrain', ['water', 'road', 'bridge']),
  layerWithParts('vegetation', ['trunk', 'canopy']),
  layerWithParts('buildings', ['wall', 'roof']),
]) {
  it(`preserves ${layer.kind} part finishes across style changes without altering geometry`, () => {
    const original = useViewerStore.getState();
    const frame = { origin: [0, 0, 0] as [number, number, number], crs: 'EPSG:2056', verticalCrs: 'EPSG:5728' };
    const { geometryResult } = siteContextViewerModel(frame, layer, new ArrayBuffer(0), 0);
    const model = { ...fixtureModel('ctx'), geometryResult };
    const meshes = geometryResult.meshes;
    assert.equal(new Set(meshes.map(m => m.color.join())).size, meshes.length);
    assert.equal(new Set(meshes.map(m => m.material?.roughness)).size, meshes.length);
    try {
      useViewerStore.setState({
        siteContextVisualStyle: 'architectural-clay',
        models: new Map([['ctx', model]]),
        siteContextModels: new Map([['ctx', { kind: layer.kind, origin: frame.origin, complete: true, issues: [], attribution: [] }]]),
      });
      for (const style of ['topographic-elevation', 'architectural-clay'] as const) {
        applySiteContextVisualStyle(style);
        const changed = useViewerStore.getState().models.get('ctx')!.geometryResult!.meshes;
        const direct = siteContextViewerModel(frame, layer, new ArrayBuffer(0), 0, { style }).geometryResult.meshes;
        assert.deepEqual(changed.map(m => m.color), direct.map(m => m.color));
        for (const [i, mesh] of changed.entries()) {
          assert.equal(mesh.positions, meshes[i].positions);
          assert.equal(mesh.indices, meshes[i].indices);
          assert.equal(mesh.expressId, meshes[i].expressId);
          assert.notDeepEqual(mesh.color, resolveContextPalette(style).parcel);
        }
      }
    } finally {
      clearSavedSiteContextDrapes('ctx');
      useViewerStore.setState(original, true);
    }
  });
}

it('respects an active sun clock and restores the original angular diameter on exit and project reset', () => {
  const original = useViewerStore.getState();
  try {
    for (const reset of [false, true]) {
      useViewerStore.setState({
        siteContextVisualStyle: 'architectural-clay', envPreset: 'default', envSunAngle: 2.2,
        envSunTimeEnabled: true, envSunTime: 9, envShadowsEnabled: false,
      });
      applySiteContextVisualStyle('shadow-study');
      assert.equal(useViewerStore.getState().envSunTime, 9);
      useViewerStore.getState().setEnvSunTime(10);
      applySiteContextVisualStyle('shadow-study');
      assert.equal(useViewerStore.getState().envSunTime, 10);
      if (reset) clearSavedSiteContextDrapes();
      else applySiteContextVisualStyle('architectural-clay');
      const restored = useViewerStore.getState();
      assert.equal(restored.envSunAngle, 2.2);
      assert.equal(restored.envSunTime, 9);
      assert.equal(restored.envShadowsEnabled, false);
    }
  } finally {
    clearSavedSiteContextDrapes();
    useViewerStore.setState(original, true);
  }
});
