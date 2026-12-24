/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { EMPTY_SOURCE_BYTES, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { configureMutationView } from '@/utils/configureMutationView.js';
import { createPhotorealPresetLookup, PhotorealEditWatch, photorealPresetKey } from './photoreal-viewer-lookups';
import { useViewerStore } from '@/store';
import type { PhotorealPresetId } from './photoreal-material-presets';
import { collectPhotorealScene, isFreshGroup } from './photoreal-scene';
import { photorealMaterialParams } from './photoreal-materials';

async function parse(bytes: Uint8Array): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
}

async function fixture(t: TestContext, name: string): Promise<IfcDataStore | null> {
  try { return await parse(new Uint8Array(await readFile(new URL(`../../../../../tests/models/ara3d/${name}`, import.meta.url)))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    t.skip(`run pnpm fixtures to fetch ${name}`); return null;
  }
}

/** Preset per element of one IFC class, counted. */
function presetsOf(store: IfcDataStore, type: string): Map<PhotorealPresetId | 'none', number> {
  const lookup = createPhotorealPresetLookup((id) => ({ dataStore: store, expressId: id, view: null }));
  const counts = new Map<PhotorealPresetId | 'none', number>();
  for (const id of store.entityIndex.byType.get(type) ?? []) {
    const preset = lookup({ expressId: id } as MeshData) ?? 'none';
    counts.set(preset, (counts.get(preset) ?? 0) + 1);
  }
  return counts;
}

it('real Revit model: curtain-wall glass and mullions get presets, stud walls do not (#12436)', async (t) => {
  const store = await fixture(t, 'dental_clinic.ifc');
  if (!store) return;
  const plates = presetsOf(store, 'IFCPLATE');
  assert.equal(plates.get('glass'), 167);
  assert.equal(plates.get('metal'), 5);
  assert.equal(presetsOf(store, 'IFCMEMBER').get('metal'), 522);
  // Plasterboard on metal studs: the thickest layer is metal, the faces are not.
  assert.deepEqual([...presetsOf(store, 'IFCWALLSTANDARDCASE').keys()], ['none']);
});

it('real Archicad model: a layer slice names its own material, constituent-set windows stay unpreset (#12436)', async (t) => {
  const store = await fixture(t, 'ISSUE_159_kleine_Wohnung_R22.ifc');
  if (!store) return;
  const lookup = createPhotorealPresetLookup((id) => ({ dataStore: store, expressId: id, view: null }));
  const materialNamed = (name: string) => {
    const id = [...store.entityIndex.byType.get('IFCMATERIAL') ?? []].find((m) => store.entities.getName(m) === name);
    assert.ok(id, name);
    return id;
  };
  const piece = (materialId: number) => ({ expressId: 1, materialId } as MeshData);
  assert.equal(lookup(piece(materialNamed('Glas'))), 'glass');
  assert.equal(lookup(piece(materialNamed('Stahlbeton - Fertigbeton'))), 'concrete');
  assert.equal(lookup(piece(materialNamed('Ziegel'))), 'brick');
  // Every window pairs `Glas` with a frame in one IfcMaterialConstituentSet.
  assert.equal(presetsOf(store, 'IFCWINDOW').get('glass'), undefined);
  assert.ok((presetsOf(store, 'IFCWALL').get('brick') ?? 0) > 0);
});

// Three styled triangles: authored roughness under a steel name, a glass name
// with no transparency, and authored transparency under a steel name.
const AUTHORED = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('render material presets'),'2;1');
FILE_NAME('presets.ifc','2026-12-06',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCLOCALPLACEMENT($,#5);
#10=IFCBUILDINGELEMENTPROXY('1ProxyPresetSteel00000',$,'Steel',$,$,#7,#11,$,$);
#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#13));
#13=IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3)),$);
#14=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#15=IFCSTYLEDITEM(#13,(#16),$);
#16=IFCSURFACESTYLE('Steel finish',.BOTH.,(#17));
#17=IFCSURFACESTYLERENDERING(#18,0.,$,$,$,$,$,IFCSPECULARROUGHNESS(0.2),.NOTDEFINED.);
#18=IFCCOLOURRGB($,0.5,0.5,0.5);
#20=IFCBUILDINGELEMENTPROXY('1ProxyPresetGlass00000',$,'Glass',$,$,#7,#21,$,$);
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#22=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#23));
#23=IFCTRIANGULATEDFACESET(#24,$,.F.,((1,2,3)),$);
#24=IFCCARTESIANPOINTLIST3D(((2.,0.,0.),(3.,0.,0.),(2.,1.,0.)));
#30=IFCBUILDINGELEMENTPROXY('1ProxyPresetTinted0000',$,'Tinted',$,$,#7,#31,$,$);
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));
#32=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#33));
#33=IFCTRIANGULATEDFACESET(#34,$,.F.,((1,2,3)),$);
#34=IFCCARTESIANPOINTLIST3D(((4.,0.,0.),(5.,0.,0.),(4.,1.,0.)));
#35=IFCSTYLEDITEM(#33,(#36),$);
#36=IFCSURFACESTYLE('Tinted',.BOTH.,(#37));
#37=IFCSURFACESTYLERENDERING(#38,0.6,$,$,$,$,$,$,.NOTDEFINED.);
#38=IFCCOLOURRGB($,0.2,0.4,0.6);
#40=IFCMATERIAL('Metal - Steel',$,$);
#41=IFCMATERIAL('Glass',$,$);
#42=IFCRELASSOCIATESMATERIAL('2RelPresetSteel0000000',$,$,$,(#10,#30),#40);
#43=IFCRELASSOCIATESMATERIAL('2RelPresetGlass0000000',$,$,$,(#20),#41);
#50=IFCWALL('3WallPresetStud0000000',$,'Stud',$,$,#7,$,$,$);
#51=IFCMATERIALLAYERSET((#52,#53),'Steel stud partition',$);
#52=IFCMATERIALLAYER(#54,0.0125,$,$,$,$,$);
#53=IFCMATERIALLAYER(#40,0.1,$,$,$,$,$);
#54=IFCMATERIAL('Plasterboard',$,$);
#55=IFCRELASSOCIATESMATERIAL('2RelPresetStud00000000',$,$,$,(#50),#51);
#60=IFCBUILDINGELEMENTPROXY('1ProxyPresetPanel00000',$,'Panel',$,$,#7,$,$,$);
#61=IFCMATERIAL('Aluminium frame',$,$);
#62=IFCRELASSOCIATESMATERIAL('2RelPresetPanelA000000',$,$,$,(#60),#41);
#63=IFCRELASSOCIATESMATERIAL('2RelPresetPanelB000000',$,$,$,(#60),#61);
ENDSEC;
END-ISO-10303-21;`);

it('authored style values win over presets through the real WASM path (#12436)', async (t) => {
  const wasmUrl = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
  try { await access(wasmUrl); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    t.skip('run pnpm build:wasm (or build:wasm:fetch) for the authored-style contract'); return;
  }
  // Initialise from bytes: the DOM test shim's fetch refuses file URLs.
  const { default: init } = await import('@ifc-lite/wasm');
  await init({ module_or_path: await readFile(wasmUrl) });
  const store = await parse(AUTHORED);
  const processor = new GeometryProcessor();
  let meshes: MeshData[];
  try {
    await processor.init();
    meshes = (await processor.process(AUTHORED.slice())).meshes;
  } finally { processor.dispose(); }
  const scene = collectPhotorealScene({ iterateMeshData: () => meshes }, {
    materialPreset: createPhotorealPresetLookup((id) => ({ dataStore: store, expressId: id, view: null })),
  });
  const byPreset = (preset: PhotorealPresetId, alpha: (a: number) => boolean) => {
    const group = scene.groups.filter(isFreshGroup).find((g) => g.material.preset === preset && alpha(g.material.color[3]));
    assert.ok(group, `${preset} group`);
    return photorealMaterialParams(group.material);
  };
  // Steel name + authored IfcSpecularRoughness 0.2: the preset supplies metalness only.
  const steel = byPreset('metal', (a) => a === 1);
  assert.equal(steel.baseMetalness, 1);
  assert.ok(Math.abs(steel.specularRoughness - 0.2) < 1e-6);
  // Glass name, no style at all: transmissive from the name.
  const glass = byPreset('glass', () => true);
  assert.equal(glass.transmissionWeight, 1);
  // Steel name + authored Transparency 0.6: still glazing.
  const tinted = byPreset('metal', (a) => a < 0.95);
  assert.equal(tinted.transmissionWeight, 1);
  assert.equal(tinted.baseMetalness, 0);
});

it('reads live material edits, every association, and no set it cannot open (#12436)', async () => {
  const store = await parse(AUTHORED);
  const preset = (id: number, dataStore = store, view: MutablePropertyView | null = null, materialId?: number) =>
    createPhotorealPresetLookup((globalId) => ({ dataStore, expressId: globalId, view }))({ expressId: id, materialId } as MeshData);
  assert.equal(preset(10), 'metal');
  // Plasterboard over steel studs, and glass with an aluminium frame, disagree.
  assert.equal(preset(50), undefined);
  assert.equal(preset(60), undefined);
  // Without source bytes the layer set is opaque: its own name must not stand in for its layers.
  const sourceless = { ...store, source: EMPTY_SOURCE_BYTES };
  assert.equal(preset(50, sourceless), undefined);
  const sourcelessView = new MutablePropertyView(store.properties ?? null, 'sourceless');
  configureMutationView(sourcelessView, sourceless); // base names, as the viewer wires every model's view
  assert.equal(preset(50, sourceless, sourcelessView, 40), 'metal', 'a source-less slice still names its material');
  sourcelessView.setAttribute(41, 'Name', 'Oak');
  assert.equal(preset(50, sourceless, sourcelessView, 40), 'metal', 'and keeps it through an unrelated rename');
  sourcelessView.setAttribute(40, 'Description', 'Brushed');
  assert.equal(preset(50, sourceless, sourcelessView, 40), 'metal', 'a description edit leaves the name alone');
  sourcelessView.setAttribute(40, 'Name', 'Oak');
  assert.equal(preset(50, sourceless, sourcelessView, 40), undefined, 'its own rename cannot be read: no preset, not steel');
  sourcelessView.setAttribute(40, 'Name', 'Metal - Steel', 'Oak');
  assert.equal(preset(50, sourceless, sourcelessView, 40), 'metal', 'an undone rename is no edit');
  const deleted = new MutablePropertyView(store.properties ?? null, 'deleted');
  deleted.deleteEntity(40);
  assert.equal(preset(50, sourceless, deleted, 40), undefined, 'nor once it is deleted');
  const view = new MutablePropertyView(store.properties ?? null, 'presets');
  const before = createPhotorealPresetLookup((globalId) => ({ dataStore: store, expressId: globalId, view }));
  assert.equal(before({ expressId: 10 } as MeshData), 'metal');
  view.setAttribute(10, 'Name', 'Renamed proxy');
  assert.equal(preset(10, store, view), 'metal', 'an unrelated edit changes nothing');
  // A slice keeps its geometry's layer material, read through renames, until an edit could move a layer.
  const lookup = () => createPhotorealPresetLookup((globalId) => ({ dataStore: store, expressId: globalId, view }));
  const slice = (expressId: number, materialId = 54) => lookup()({ expressId, materialId } as MeshData);
  assert.equal(slice(50), undefined, 'Plasterboard');
  view.setAttribute(40, 'Name', 'Glass');
  assert.equal(preset(10, store, view), 'glass');
  assert.equal(slice(50), undefined, 'renaming another material leaves the slice alone');
  assert.equal(slice(50, 40), 'glass', 'the stud layer reads its renamed material, not the whole wall');
  view.setAttribute(54, 'Name', 'Glass');
  assert.equal(slice(50), 'glass', 'the renamed layer material');
  // One lookup kept across an edit reads the new revision.
  const kept = lookup();
  assert.equal(kept({ expressId: 10 } as MeshData), 'glass');
  view.setAttribute(40, 'Name', 'Oak');
  assert.equal(kept({ expressId: 10 } as MeshData), 'timber');
  view.setAttribute(51, 'Description', 'Partition');
  assert.equal(slice(50), 'glass', 'glass over oak studs still: a description edit on the layer set moves no layer');
  view.setAttribute(42, 'Name', 'Renamed association');
  assert.equal(slice(50), 'glass', 'renaming an unrelated association moves no layer');
  view.setAttribute(51, 'LayerSetName', 'Renamed partition');
  assert.equal(slice(50), 'glass', 'nor does renaming the layer set');
  view.deleteEntity(52);
  assert.equal(slice(50), undefined, 'a layer edit reads the element whole, where glass and oak disagree');
  assert.equal(slice(10), 'timber', 'and keys each element apart');
});

it('#14932 the preset key changes with every edit that reaches a material, and with no other', async () => {
  const store = await parse(AUTHORED), view = new MutablePropertyView(store.properties ?? null, 'key');
  configureMutationView(view, store);
  view.setExpressIdWatermark(1000); // new records get ids of their own
  let last = photorealPresetKey(store, view);
  const changes = (edit: () => unknown): boolean => { edit(); const before = last; last = photorealPresetKey(store, view); return last !== before; };
  const others = (after: string) => {
    assert.equal(changes(() => view.setProperty(10, 'Pset_Own', 'Room', after)), false, `a property after ${after}`);
    assert.equal(changes(() => view.setAttribute(10, 'Name', after)), false, `an element's name after ${after}`);
  };
  others('nothing');
  assert.equal(changes(() => view.setAttribute(40, 'Name', 'Glass')), true);
  others('a renamed material');
  assert.equal(changes(() => view.setAttribute(40, 'Name', 'Oak')), true, 'renamed once more');
  assert.equal(changes(() => view.deleteEntity(52)), true);
  others('a deleted layer');
  const link = view.createEntity('IFCRELASSOCIATESMATERIAL', ['0'.repeat(22), null, null, null, ['#60'], '#40']);
  assert.equal(changes(() => {}), true, 'a new link');
  others('a new link');
  assert.equal(changes(() => { view.deleteEntity(link.expressId); view.restoreNewEntity({ ...link, attributes: [...link.attributes.slice(0, 5), '#41'] }); }), true, 'the same link to another material');
});

it('gives no preset, once logged, when the material graph cannot be read (#12436)', async (t) => {
  const store = await parse(AUTHORED);
  const malformed = () => { throw new Error('malformed material record'); };
  const broken = { ...store, relationships: { getRelated: malformed, inverse: { getEdges: malformed } } } as unknown as IfcDataStore;
  const warn = t.mock.method(console, 'warn', () => {});
  const lookup = createPhotorealPresetLookup((globalId) => ({ dataStore: broken, expressId: globalId, view: null }));
  assert.equal(lookup({ expressId: 10 } as MeshData), undefined);
  assert.equal(lookup({ expressId: 20 } as MeshData), undefined);
  assert.equal(warn.mock.callCount(), 1);
});

it('notices model edits so Render re-collects presets without a geometry event (#12436)', async () => {
  const store = await parse(AUTHORED);
  const view = new MutablePropertyView(store.properties ?? null, 'edits');
  useViewerStore.setState({ mutationViews: new Map([['edits', view]]) });
  try {
    const watch = new PhotorealEditWatch();
    assert.equal(watch.changed(), false);
    view.setAttribute(40, 'Name', 'Glass');
    assert.equal(watch.changed(), true);
    assert.equal(watch.changed(), false);
    // A different view at the same revision is still a change.
    const swapped = new MutablePropertyView(store.properties ?? null, 'edits');
    swapped.setAttribute(40, 'Name', 'Oak');
    assert.equal(swapped.getMutationRevision(), view.getMutationRevision());
    useViewerStore.setState({ mutationViews: new Map([['edits', swapped]]) });
    assert.equal(watch.changed(), true);
  } finally { useViewerStore.setState({ mutationViews: new Map() }); }
});
