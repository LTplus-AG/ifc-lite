/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { cleanup, render, settle } from '@/test/render';
import { IfcParser } from '@ifc-lite/parser';
import { useLevelDisplayEffect } from './useLevelDisplayEffect.js';

afterEach(() => { cleanup(); useViewerStore.getState().clearAllModels(); });

const GROUND = 5, WALL = 20, CONTAINED = 24;
/** Two storeys, a wall with a placement of its own in the upper one. */
const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0aaaTW4LLX4xv5uCqZZG01',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCBUILDING('0aaaTW4LLX4xv5uCqZZG04',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#${GROUND}=IFCBUILDINGSTOREY('0aaaTW4LLX4xv5uCqZZG05',$,'0',$,$,$,$,$,.ELEMENT.,0.);
#6=IFCBUILDINGSTOREY('0aaaTW4LLX4xv5uCqZZG06',$,'1',$,$,$,$,$,.ELEMENT.,3.);
#7=IFCRELAGGREGATES('0aaaTW4LLX4xv5uCqZZG07',$,$,$,#1,(#4));
#8=IFCRELAGGREGATES('0aaaTW4LLX4xv5uCqZZG08',$,$,$,#4,(#${GROUND},#6));
#${WALL}=IFCWALL('0aaaTW4LLX4xv5uCqZZG20',$,'W',$,$,#21,$,$,$);
#21=IFCLOCALPLACEMENT($,#22);
#22=IFCAXIS2PLACEMENT3D(#23,$,$);
#23=IFCCARTESIANPOINT((0.,0.,3.));
#${CONTAINED}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0aaaTW4LLX4xv5uCqZZG24',$,$,$,(#${WALL}),#6);
ENDSEC;
END-ISO-10303-21;
`;
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer as ArrayBuffer, { disableWorkerScan: true });

const OTHER = 1000, state = () => useViewerStore.getState();
function Effect(): null { useLevelDisplayEffect(); return null; }

async function model(id: string, idOffset: number) {
  const mesh = { expressId: idOffset + WALL, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] } as MeshData;
  return { ...fixtureModel(id, { idOffset }), ifcDataStore: await parse(), maxExpressId: 88, geometryResult: { meshes: [mesh], totalTriangles: 1, totalVertices: 3 } as unknown as GeometryResult };
}

it('#14953 dragging a wall in Exploded does not go through the shapes of the open models, and a storey change still lifts', async () => {
  const small = await model('small', 0), large = await model('large', OTHER);
  const views = new Map([small, large].map((m) => [m.id, new MutablePropertyView(m.ifcDataStore.properties, m.id)]));
  useViewerStore.setState({ ...fixtureModels(small, large), mutationViews: views, mutationVersion: 0, levelDisplayMode: 'exploded', explodedGap: 5,
    editEnabled: true, appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null } as never);
  await settle();
  render(<Effect />);
  const lifted = state().appliedEntityLevelOffsets;
  assert.deepEqual([...lifted.keys()], ['small', 'large'], 'setup: both are lifted');
  const visits = { small: 0, large: 0, lifts: 0 };
  const count = (list: object, what: keyof typeof visits, values: () => IterableIterator<unknown>) =>
    Object.defineProperty(list, Symbol.iterator, { value: () => { visits[what]++; return values(); } });
  for (const m of [small, large]) { const { meshes } = m.geometryResult; count(meshes, m.id as 'small' | 'large', () => Array.prototype.values.call(meshes)); }
  const { offsets } = lifted.get('large')!;
  count(offsets, 'lifts', () => offsets.entries());

  for (let step = 0; step < 3; step++) {
    act(() => { const moved = state().translateEntity('small', WALL, [0.1, 0, 0]); assert.ok(moved.ok, JSON.stringify(moved)); });
    await settle();
  }
  assert.ok(state().mutationVersion >= 3, 'setup: every step is an edit');
  assert.deepEqual(visits, { small: 0, large: 0, lifts: 0 });
  assert.equal(state().appliedEntityLevelOffsets, lifted, 'no lift changed');

  act(() => {
    state().clearPendingMeshTranslations();
    views.get('large')!.setAttribute(CONTAINED, 'RelatingStructure', `#${GROUND}`);
    state().bumpMutationVersion();
  });
  await settle();
  assert.deepEqual([...state().pendingMeshTranslations ?? []], [[OTHER + WALL, [0, -2, 0]]], 'the wall of the other model joins its new storey');
});
