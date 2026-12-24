/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14563: a storey, building, site or assembly shows the triangles of all it
 * contains. A parsed IFC file supplies the structure and a real `Scene` (only
 * WebGPU allocation is stubbed) supplies the counts.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { Renderer } from '@ifc-lite/renderer';
import { cleanup, render } from '@/test/render.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { waitUntil } from '@/test/settle.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { configureMutationView } from '@/utils/configureMutationView';
import { MultiEntityPanel } from './MultiEntityPanel';
import { TriangleCountRow } from './TriangleCountRow';

const PROJECT = 10, SITE = 20, BUILDING = 30, STOREY = 40, EMPTY_STOREY = 50, SPACE = 60;
const WALL = 100, ASSEMBLY = 110, BEAM = 111, PLATE = 112, CHAIR = 120, LAMP = 121, FACADE = 130;

// The beam is reachable twice: contained in the storey and part of the
// assembly. The plate is part of the beam, one level further down.
const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('containers.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCPROJECT('0Proj00000000000000001',$,'Project',$,$,$,$,$,$);
#20=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#30=IFCBUILDING('0Bldg00000000000000001',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#40=IFCBUILDINGSTOREY('0Stor00000000000000001',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#50=IFCBUILDINGSTOREY('0Stor00000000000000002',$,'Roof',$,$,$,$,$,.ELEMENT.,3.);
#60=IFCSPACE('0Spac00000000000000001',$,'Room',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#100=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,$);
#110=IFCELEMENTASSEMBLY('0Asse00000000000000001',$,'Assembly',$,$,$,$,$,$,$);
#111=IFCBEAM('0Beam00000000000000001',$,'Beam',$,$,$,$,$,$);
#112=IFCPLATE('0Plat00000000000000001',$,'Plate',$,$,$,$,$,$);
#120=IFCFURNITURE('0Furn00000000000000001',$,'Chair',$,$,$,$,$,$);
#121=IFCFURNITURE('0Furn00000000000000002',$,'Lamp',$,$,$,$,$,$);
#130=IFCWALL('0Wall00000000000000002',$,'Facade',$,$,$,$,$,$);
#200=IFCRELAGGREGATES('0Rel000000000000000001',$,$,$,#10,(#20));
#201=IFCRELAGGREGATES('0Rel000000000000000002',$,$,$,#20,(#30));
#202=IFCRELAGGREGATES('0Rel000000000000000003',$,$,$,#30,(#40,#50));
#203=IFCRELAGGREGATES('0Rel000000000000000004',$,$,$,#40,(#60));
#204=IFCRELAGGREGATES('0Rel000000000000000005',$,$,$,#110,(#111));
#205=IFCRELAGGREGATES('0Rel000000000000000006',$,$,$,#111,(#112));
#210=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000007',$,$,$,(#100,#110,#111),#40);
#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000008',$,$,$,(#120,#121),#60);
#212=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000009',$,$,$,(#130),#30);
ENDSEC;END-ISO-10303-21;`;

/** Flat triangles per entity. The site and the room have shapes of their own. */
const FLAT: ReadonlyArray<[id: number, triangles: number]> = [
  [SITE, 5000], [FACADE, 300], [WALL, 10], [BEAM, 2], [PLATE, 1], [SPACE, 40],
];
/** One-triangle GPU instances: the chair is placed three times, the lamp once. */
const PLACEMENTS = [CHAIR, CHAIR, CHAIR, LAMP];

const ASSEMBLY_TOTAL = 2 + 1;
const SPACE_TOTAL = 40 + 3 + 1;
const STOREY_TOTAL = 10 + ASSEMBLY_TOTAL + SPACE_TOTAL;
const BUILDING_TOTAL = 300 + STOREY_TOTAL;
const SITE_TOTAL = 5000 + BUILDING_TOTAL;

const parse = (): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer, { disableWorkerScan: true });

const mesh = (expressId: number, triangles: number): MeshData => ({
  expressId, modelIndex: 0, color: [1, 1, 1, 1],
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array(Array.from({ length: triangles }, () => [0, 1, 2]).flat()),
});

const loaded = (id: string, store: IfcDataStore, idOffset = 0): FederatedModel => ({
  ...fixtureModel(id, { idOffset }), ifcDataStore: store, maxExpressId: 212, loadState: 'complete', geometryLoadState: 'complete',
});

/** The meshes and instances of every offset, uploaded into one scene. */
async function showScene(offsets: readonly number[]) {
  const { scene, device, pipeline } = appearanceInstanceScene(
    offsets.flatMap(offset => PLACEMENTS.map(id => mesh(id + offset, 1))));
  const renderer = { getScene: () => scene } as unknown as Renderer;
  await act(async () => {
    scene.appendToBatches(offsets.flatMap(offset => FLAT.map(([id, n]) => mesh(id + offset, n))), device, pipeline, false);
    scene.setTriangleCountReplayComplete(true);
    setGlobalRendererRef({ current: renderer });
  });
  return scene;
}

function shown(container: HTMLElement): string | undefined {
  return container.querySelector('[title="Triangles"]')?.nextElementSibling?.textContent?.replace(/\D/g, (c) => c === '—' ? c : '');
}
const total = (modelId: string, globalId: number) => shown(render(<TriangleCountRow modelId={modelId} globalId={globalId} />));

beforeEach(() => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({ mutationViews: new Map() });
});
afterEach(() => {
  cleanup();
  setGlobalRendererRef(null);
  useViewerStore.getState().clearAllModels();
});

it('adds up everything a container holds, directly or nested, each element once (#14563)', async () => {
  useViewerStore.setState(fixtureModels(loaded('a', await parse())));
  await showScene([0]);
  assert.equal(total('a', BEAM), String(ASSEMBLY_TOTAL), 'a part with a part of its own');
  assert.equal(total('a', ASSEMBLY), String(ASSEMBLY_TOTAL), 'an assembly without a shape has its parts');
  assert.equal(total('a', SPACE), String(SPACE_TOTAL), 'a room has its own shape and three chair placements');
  assert.equal(total('a', STOREY), String(STOREY_TOTAL), 'the beam counts once, though the storey reaches it twice');
  assert.equal(total('a', BUILDING), String(BUILDING_TOTAL));
  assert.equal(total('a', SITE), String(SITE_TOTAL), 'the terrain drawn under the site itself counts');
  assert.equal(total('a', PROJECT), String(SITE_TOTAL), 'a nested container keeps its own shape');
});

it('keeps a single element its own count and an empty container a measured zero (#14563)', async () => {
  useViewerStore.setState(fixtureModels(loaded('a', await parse())));
  await showScene([0]);
  assert.equal(total('a', WALL), '10');
  assert.equal(total('a', CHAIR), '3', 'one element placed three times');
  assert.equal(total('a', EMPTY_STOREY), '0');
});

it('keeps models apart, and totals a storey that spans models (#14563)', async () => {
  const store = await parse();
  const offset = 1000;
  useViewerStore.setState(fixtureModels(loaded('a', store), loaded('b', store, offset)));
  const scene = await showScene([0, offset]);
  assert.equal(total('b', STOREY + offset), String(STOREY_TOTAL));
  assert.equal(total('a', SITE), String(SITE_TOTAL));
  await act(async () => { scene.removeMeshesForEntity(WALL + offset); });
  assert.equal(total('b', STOREY + offset), String(STOREY_TOTAL - 10), 'only the second model lost its wall');
  assert.equal(total('a', STOREY), String(STOREY_TOTAL));

  const { models } = useViewerStore.getState();
  const refs = [{ modelId: 'a', expressId: STOREY }, { modelId: 'b', expressId: STOREY }];
  const panel = render(<MultiEntityPanel entities={refs} models={models} ifcDataStore={null} />);
  assert.equal(shown(panel), String(2 * STOREY_TOTAL - 10), 'the unified storey has one total');
});

it('shows no number until every model involved has finished loading (#14563)', async () => {
  const store = await parse();
  const offset = 1000;
  const loading: FederatedModel = { ...loaded('b', store, offset), loadState: 'streaming-geometry', geometryLoadState: 'opening' };
  useViewerStore.setState(fixtureModels(loaded('a', store), loading));
  const scene = await showScene([0, offset]);
  const storeyOf = (modelId: string, globalId: number) => render(<TriangleCountRow modelId={modelId} globalId={globalId} />);
  const own = storeyOf('b', STOREY + offset);
  const refs = [{ modelId: 'a', expressId: STOREY }, { modelId: 'b', expressId: STOREY }];
  const both = render(<MultiEntityPanel entities={refs} models={useViewerStore.getState().models} ifcDataStore={null} />);
  assert.equal(shown(own), '—');
  assert.equal(shown(both), '—', 'half a storey is no total');
  assert.equal(total('a', STOREY), String(STOREY_TOTAL), 'the finished model keeps its total');

  act(() => useViewerStore.setState(fixtureModels(loaded('a', store), loaded('b', store, offset))));
  assert.equal(shown(own), String(STOREY_TOTAL));
  assert.equal(shown(both), String(2 * STOREY_TOTAL));

  await act(async () => { scene.setTriangleCountReplayComplete(false); });
  assert.equal(shown(own), '—', 'meshes still on their way to the scene');
});

it('follows an edit that takes an element out of the container (#14563)', async () => {
  const store = await parse();
  const view = new MutablePropertyView(store.properties, 'a');
  configureMutationView(view, store);
  useViewerStore.setState({ ...fixtureModels(loaded('a', store)), mutationViews: new Map([['a', view]]) });
  await showScene([0]);
  const row = render(<TriangleCountRow modelId="a" globalId={BUILDING} />);
  assert.equal(shown(row), String(BUILDING_TOTAL));
  // Panels take an edit once it has settled (#10535), not in the same turn.
  await act(async () => {
    view.deleteEntity(WALL);
    useViewerStore.setState(state => ({ mutationVersion: state.mutationVersion + 1 }));
    await waitUntil(() => shown(row) !== String(BUILDING_TOTAL), 'the edit never reached the row');
  });
  assert.equal(shown(row), String(BUILDING_TOTAL - 10));
});
