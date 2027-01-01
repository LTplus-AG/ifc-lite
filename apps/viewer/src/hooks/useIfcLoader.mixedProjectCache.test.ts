/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { Blob as NativeBlob } from 'node:buffer';
import { act } from 'react';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';
import { useViewerStore, type FederatedModel } from '@/store';
import { bounds, load, skip, wallMeshes } from '@/test/blank-ifc-loader-harness.js';
import { installRealCacheCompressionTransport } from '@/test/cache-compression-transport.js';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';
import { resolveProductPlacementMeters } from '@/lib/geo/product-origin.js';
import { levelStoreys } from './levelStoreys.js';

// #14634: two 2 x 0.4 x 3 m walls. The second project's storey has no
// Elevation. Its placement is 3000 mm above a building at 10000 mm.
const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mixed-cache.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#6=IFCPROJECT('0111111111111111111111',$,'Metres',$,$,$,$,(#5),#2);
#7=IFCBUILDINGSTOREY('0111111111111111111112',$,'M',$,$,#8,$,$,.ELEMENT.,0.);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0111111111111111111113',$,$,$,#6,(#7));
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,0.4);
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCEXTRUDEDAREASOLID(#10,#4,#11,3.);
#13=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#12));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=IFCLOCALPLACEMENT(#8,#4);
#16=IFCWALL('0111111111111111111114',$,'Metre wall',$,$,#15,#14,$,$);
#17=IFCRELCONTAINEDINSPATIALSTRUCTURE('0111111111111111111115',$,$,$,(#16),#7);
#101=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#102=IFCUNITASSIGNMENT((#101));
#103=IFCCARTESIANPOINT((5000.,2000.,0.));
#104=IFCAXIS2PLACEMENT3D(#103,$,$);
#105=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#106=IFCPROJECT('0222222222222222222221',$,'Millimetres',$,$,$,$,(#105),#102);
#107=IFCBUILDINGSTOREY('0222222222222222222222',$,'MM',$,$,#108,$,$,.ELEMENT.,$);
#108=IFCLOCALPLACEMENT(#122,#124);
#109=IFCRELAGGREGATES('0222222222222222222223',$,$,$,#120,(#107));
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2000.,400.);
#112=IFCEXTRUDEDAREASOLID(#110,#4,#11,3000.);
#113=IFCSHAPEREPRESENTATION(#105,'Body','SweptSolid',(#112));
#114=IFCPRODUCTDEFINITIONSHAPE($,$,(#113));
#115=IFCLOCALPLACEMENT(#108,#104);
#116=IFCWALL('0222222222222222222224',$,'Millimetre wall',$,$,#115,#114,$,$);
#117=IFCRELCONTAINEDINSPATIALSTRUCTURE('0222222222222222222225',$,$,$,(#116),#107);
#120=IFCBUILDING('0222222222222222222226',$,'Building',$,$,#122,$,$,.ELEMENT.,$,$,$);
#121=IFCRELAGGREGATES('0222222222222222222227',$,$,$,#106,(#120));
#122=IFCLOCALPLACEMENT($,#123);
#123=IFCAXIS2PLACEMENT3D(#125,$,$);
#124=IFCAXIS2PLACEMENT3D(#126,$,$);
#125=IFCCARTESIANPOINT((0.,0.,10000.));
#126=IFCCARTESIANPOINT((0.,0.,3000.));
ENDSEC;
END-ISO-10303-21;
`;

function checkCoordinates(model: FederatedModel) {
  const store = model.ifcDataStore;
  assert.ok(store);
  // bounds() restores mesh origins and IFC axes. Each load owns its render frame.
  const offset = renderFrameWorldOffset(model.geometryResult?.coordinateInfo);
  const near = (actual: number, expected: number, what: string) =>
    assert.ok(Math.abs(actual - expected) < 0.001, `${model.loadPath} ${what}: expected ${expected} m, got ${actual}`);
  for (const [id, x, y, z] of [[16, 0, 0, 0], [116, 5, 2, 13]] as const) {
    const placement = resolveProductPlacementMeters(store, id);
    assert.ok(placement, `missing placement for #${id}`);
    const meshes = wallMeshes(model.id, id);
    assert.ok(meshes.length > 0, `missing wall #${id}`);
    const { min, max } = bounds(meshes);
    const { origin } = placement;
    near(origin.x, x, `#${id} placement X`);
    near(origin.y, y, `#${id} placement Y`);
    near(origin.z, z, `#${id} placement Z`);
    near(min[0] + offset.x, x - 1, `#${id} min X`);
    near(max[0] + offset.x, x + 1, `#${id} max X`);
    near(min[1] + offset.y, y - 0.2, `#${id} min Y`);
    near(max[1] + offset.y, y + 0.2, `#${id} max Y`);
    near(min[2] + offset.z, z, `#${id} base`);
    near(max[2] + offset.z, z + 3, `#${id} top`);
  }
  const level = levelStoreys(store, 0).find(({ name }) => name === 'MM');
  assert.ok(level);
  near(level.elevation, 3, 'local storey label');
  near(level.y, 13, 'world storey line');
}

// The primary load publishes before its background cache write finishes.
async function waitForWrite(id: string) {
  if (useViewerStore.getState().models.get(id)?.cacheState !== 'writing') return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error('Mixed-project cache write did not finish'));
    }, 60_000);
    const stop = useViewerStore.subscribe(({ models }) => {
      if (models.get(id)?.cacheState === 'writing') return;
      clearTimeout(timer);
      stop();
      resolve();
    });
  });
}

const projectRecord = step.match(/^#106=.*\n/m)![0];
/** The same walls, with the project in metres or the one in millimetres first: that one gives the file its unit. */
const ORDERS = [
  ['metres', step],
  ['millimetres', step.replace(projectRecord, '').replace(/^#6=/m, `${projectRecord}#6=`)],
] as const;

for (const [first, text] of ORDERS) it(`#14634 draws both projects in their own units after an edit is saved and reopened, ${first} first`, { skip }, async () => {
  const opened = await load(new File([text], 'mixed.ifc', { lastModified: 1 }));
  checkCoordinates(opened);
  const view = new MutablePropertyView(null, opened.id);
  for (const wall of [16, 116]) view.setProperty(wall, 'Pset_Edit', 'Mark', `edited ${wall}`);
  const { content } = new StepExporter(opened.ifcDataStore!, view).export({ schema: 'IFC4', applyMutations: true });
  const saved = new TextDecoder().decode(content);
  assert.equal(saved.match(/'edited \d+'/g)?.length, 2, 'both edits are in the file');
  await act(async () => { useViewerStore.getState().clearAllModels(); });
  const reopened = await load(new File([saved], 'saved.ifc', { lastModified: 2 }));
  checkCoordinates(reopened);
  await act(async () => { useViewerStore.getState().clearAllModels(); });
});

for (const [first, text] of ORDERS) it(`#14634 reopens fresh cached geometry in each owning project’s units, ${first} first`, { skip }, async (t) => {
  // fake-indexeddb clones native blobs. Only the compression worker transport
  // is substituted, leaving the loader, WASM engine and cache codec in place.
  const priorBlob = globalThis.Blob;
  Reflect.set(globalThis, 'Blob', NativeBlob);
  t.after(() => { Reflect.set(globalThis, 'Blob', priorBlob); });
  const transport = installRealCacheCompressionTransport();
  t.after(() => transport.dispose());

  // Whitespace makes the two-wall file eligible for the normal cache tier.
  const bytes = new TextEncoder().encode(text.replace('ENDSEC;\nEND-ISO', ' '.repeat(CACHE_SIZE_THRESHOLD) + 'ENDSEC;\nEND-ISO'));
  const file = () => new File([bytes], `mixed-cache-${first}.ifc`, { lastModified: 4321 });
  const cold = await load(file());
  assert.equal(cold.loadPath, 'wasm');
  checkCoordinates(cold);
  await waitForWrite(cold.id);

  await act(async () => { useViewerStore.getState().clearAllModels(); });
  assert.equal(useViewerStore.getState().models.size, 0);
  const warm = await load(file());
  assert.equal(warm.loadPath, 'cache');
  assert.equal(warm.cacheState, 'hit');
  assert.notEqual(warm.ifcDataStore, cold.ifcDataStore);
  checkCoordinates(warm);
  await act(async () => { useViewerStore.getState().clearAllModels(); });
});
