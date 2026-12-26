/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType, QuantityType, RelationshipGraphBuilder, RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractMaterialVolumes, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { configureMutationView } from '@/utils/configureMutationView';
import { collectShares, type LcaModelInput } from './collect-shares';
import { readElementVolumes, type ReadElementVolumes } from './volumes-reader';

const IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCMATERIAL('Beton',$,$);
#12=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#21=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;`;

describe('readElementVolumes (#13356)', () => {
  it('reads a parsed model\'s material volumes through its live edits', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties ?? null, 'a');
    configureMutationView(view, store);
    const volumes = (version: number) => collectShares([{ modelId: 'a', store, idOffset: 0, view }], version)
      .map((s) => [s.elementId, s.ifcType, s.materialName, s.quantities.m3]);

    assert.deepEqual(volumes(0), [[10, 'IfcWall', 'Beton', 8]]);
    view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume);
    assert.deepEqual(volumes(1), [[10, 'IfcWall', 'Beton', 12]]);
  });

  it('decodes a shared material association once for an unedited model (Neon r4 on #13582)', async () => {
    const { store, decodes, unedited } = await sharedModel();
    const linear = unedited();
    assert.deepEqual(linear.map((s) => [s.materialName, s.quantities.m3]), Array(WALLS).fill(['Beton', 8]));
    assert.ok(decodes() <= 2, `the association was decoded ${decodes()} times for ${WALLS} walls`);
    // Same shares as reading without a view, which decodes it per wall.
    assert.deepEqual(unedited(store, nullView), linear);
    assert.ok(decodes() >= WALLS);
  });

  it('keeps the source-only path while relationships are still pending (Neon r5 on #13582)', async () => {
    const { store, decodes, unedited } = await sharedModel();
    const pending: IfcDataStore = { ...store, relationshipsPending: true };
    const expected = unedited(pending, nullView);
    decodes();
    assert.deepEqual(unedited(pending), expected);
    assert.equal(decodes(), 0);
  });

  it('keeps the source-only path for a store without a relationship graph (Neon r5 on #13582)', async () => {
    // A second project sends unit resolution through the ownership graph, which an empty view reads directly.
    const { store, unedited } = await sharedModel("#5=IFCPROJECT('p2',$,'Second',$,$,$,$,$,#2);");
    const graphless: IfcDataStore = { ...store, relationships: undefined as unknown as IfcDataStore['relationships'] };
    assert.deepEqual(unedited(graphless), unedited(graphless, nullView));
  });
});

/** Two walls: #10 of one material, #13 of two, split by the widths in its quantities; its net volume has no value. */
const EDITED = IFC.replace('#11=', `#13=IFCWALL('w2',$,'Second',$,$,$,$,$,$);
#14=IFCMATERIAL('Glas',$,$);
#15=IFCMATERIALCONSTITUENT('A',$,#11,$,$);
#16=IFCMATERIALCONSTITUENT('B',$,#14,$,$);
#17=IFCMATERIALCONSTITUENTSET('S',$,(#15,#16));
#18=IFCRELASSOCIATESMATERIAL('b',$,$,$,(#13),#17);
#30=IFCQUANTITYVOLUME('NetVolume',$,$,$,$);
#31=IFCQUANTITYVOLUME('GrossVolume',$,$,6.,$);
#32=IFCELEMENTQUANTITY('q2',$,'Qto_WallBaseQuantities',$,$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#13),#32);
#34=IFCQUANTITYLENGTH('Width',$,$,0.1,$);
#35=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#36=IFCPHYSICALCOMPLEXQUANTITY('A',$,(#34),'layer',$,$);
#37=IFCPHYSICALCOMPLEXQUANTITY('B',$,(#35),'layer',$,$);
#38=IFCELEMENTQUANTITY('q3',$,'Widths',$,$,(#36,#37));
#39=IFCRELDEFINESBYPROPERTIES('r3',$,$,$,(#13),#38);
#11=`);

describe('collectShares after an edit (#15259)', () => {
  /** A model with a live view and the ids the panel's reader was asked for. */
  async function edited() {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(EDITED).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties ?? null, 'a');
    configureMutationView(view, store);
    const asked: number[] = [];
    const read: ReadElementVolumes = (s, id, v) => { asked.push(id); return readElementVolumes(s, id, v); };
    let version = 0;
    const model = (over: Partial<LcaModelInput> = {}): LcaModelInput => ({ modelId: 'a', store, idOffset: 0, view, ...over });
    /** The shares and the elements read for them. */
    const collect = (...models: LcaModelInput[]) => {
      asked.length = 0;
      const shares = collectShares(models.length ? models : [model()], version++, read);
      return { shares, read: [...asked] };
    };
    // A reader of its own has nothing kept, so it reads every element with the edits, as before.
    const inFull = (over: Partial<LcaModelInput> = {}) => collectShares([model({ ...over, store: { ...store } })], version, (_s, id, v) => readElementVolumes(store, id, v));
    return { store, view, model, collect, inFull };
  }
  const volumeOf = (shares: ReturnType<typeof collectShares>, id: number) => shares.filter((s) => s.elementId === id).map((s) => s.quantities.m3 ?? null);

  it('reads only the edited element after an edit that cannot reach materials, and none when nothing changed', async () => {
    const { view, collect, inFull } = await edited();
    const first = collect();
    assert.deepEqual(first.read, [10, 13]);
    assert.deepEqual(collect(), { shares: first.shares, read: [] });
    view.setProperty(10, 'Pset_New', 'P', 'x', PropertyValueType.String);
    assert.deepEqual(collect(), { shares: first.shares, read: [10] });
    view.setAttribute(10, 'Name', 'Renamed');
    assert.deepEqual(collect(), { shares: first.shares, read: [10] });
    assert.deepEqual(inFull(), first.shares);
  });

  it('reads every element after an edit that can reach materials, and the file\'s shares return when it is taken back', async () => {
    const { view, collect } = await edited();
    const { shares } = collect();
    view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume);
    const after = collect();
    assert.deepEqual([after.read, volumeOf(after.shares, 10)], [[10, 13], [12]]);
    view.removeQuantityMutation(10, 'Qto_WallBaseQuantities', 'NetVolume');
    assert.deepEqual(collect().shares, shares);
    view.setAttribute(11, 'Name', 'Holz');
    assert.deepEqual(collect().shares[0].materialName, 'Holz');
    view.clear();
    assert.deepEqual(collect(), { shares, read: [] });
  });

  it('sees a missing volume set to zero, which shows as the same quantity', async () => {
    const { view, collect, inFull } = await edited();
    // First read with the edit pending: what is kept is still the file's.
    view.setQuantity(13, 'Qto_WallBaseQuantities', 'NetVolume', 0, QuantityType.Volume);
    const { shares } = collect();
    assert.deepEqual(volumeOf(shares, 13), [0, 0]);
    assert.deepEqual(shares, inFull());
    view.clear();
    assert.deepEqual(volumeOf(collect().shares, 13), [2, 4]);
  });

  it('reads one edited model of a federation, not the others', async () => {
    const a = await edited(), b = await edited();
    const both = () => a.collect(a.model(), b.model({ modelId: 'b', idOffset: 1000 }));
    const first = both();
    assert.deepEqual(first.read, [10, 13, 10, 13]);
    b.view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume);
    const after = both();
    assert.deepEqual(after.read, [10, 13]);
    assert.deepEqual([volumeOf(after.shares, 10), volumeOf(after.shares, 1010)], [[8], [12]]);
  });

  it('keeps no shares under another offset, class or reader', async () => {
    const { store, model, collect } = await edited();
    collect();
    assert.deepEqual(collect(model({ idOffset: 1000 })).shares.map((s) => s.elementId), [1010, 1013, 1013]);
    assert.deepEqual(collect().shares.map((s) => s.elementId), [10, 13, 13]);
    store.entities.setTypeOverride(10, 'IfcSlab');
    assert.equal(collect().shares[0].ifcType, 'IfcSlab');
    store.entities.setTypeOverride(10, null);
    assert.equal(collect().shares[0].ifcType, 'IfcWall');
    assert.deepEqual(volumeOf(collectShares([model()], 0, (_s, entityId) => ({ entityId, elementVolume: 1, complete: true, associations: [] })), 10), [1]);
  });

  it('keeps nothing while the relationships are still loading', async () => {
    const { store, model, collect } = await edited();
    const pending = model({ store: { ...store, relationshipsPending: true }, view: null });
    assert.deepEqual([collect(pending).read, collect(pending).read], [[10, 13], [10, 13]]);
  });

  it('reads the file again when the store gets another graph, index or quantity map in place', async () => {
    const { store, model, collect } = await edited();
    const { shares } = collect(model({ view: null }));
    const full = store.relationships;
    const partial = new RelationshipGraphBuilder();
    partial.addEdge(21, 10, RelationshipType.DefinesByProperties, 22);
    store.relationships = partial.build();
    assert.deepEqual(collect(model({ view: null })).shares.map((s) => s.materialName).includes('Beton'), false);
    store.relationships = full;
    assert.deepEqual(collect(model({ view: null })).shares, shares);
    for (const part of ['selectionRelationshipIndex', 'onDemandQuantityMap', 'entityIndex'] as const) {
      const before = store[part];
      Object.assign(store, { [part]: before instanceof Map ? new Map(before) : { ...before } });
      assert.deepEqual([collect().read, collect().read], [[10, 13], []], part);
    }
  });

  it('drops what it kept when the relationships of the same store are loading again', async () => {
    const { store, collect } = await edited();
    collect();
    store.relationshipsPending = true;
    assert.deepEqual(collect().read, [10, 13]);
    store.relationshipsPending = false;
    assert.deepEqual([collect().read, collect().read], [[10, 13], []]);
  });
});

const WALLS = 40;
const nullView: ReadElementVolumes = (s, id) => extractMaterialVolumes(s, id, null);

/** 40 walls sharing one material association and one quantity set, plus `extra` records, and a counter of the association's decodes. */
async function sharedModel(extra = '') {
  const ids = Array.from({ length: WALLS }, (_, i) => `#${100 + i}`).join(',');
  const walls = Array.from({ length: WALLS }, (_, i) => `#${100 + i}=IFCWALL('w${i}',$,'Wall',$,$,$,$,$,$);`).join('\n');
  const text = IFC.replace(/#10=IFCWALL[^\n]*\n/, `${walls}\n`).replaceAll('(#10)', `(${ids})`).replace('#11=', `${extra}\n#11=`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  // The parser decodes the association's record on every uncached lookup.
  const byId = store.entityIndex.byId;
  const get = byId.get.bind(byId);
  let count = 0;
  byId.get = (id) => { if (id === 12) count++; return get(id); };
  const decodes = () => { const n = count; count = 0; return n; };
  const unedited = (s: IfcDataStore = store, read?: ReadElementVolumes) => collectShares([{ modelId: 'a', store: s, idOffset: 0, view: null }], 0, read);
  return { store, decodes, unedited };
}

it('reads each element once after a bulk edit, not the file and the edited ones as well (#15259)', async () => {
  const { store } = await sharedModel();
  const view = new MutablePropertyView(store.properties ?? null, 'a');
  configureMutationView(view, store);
  let version = 0, count = 0;
  const read: ReadElementVolumes = (s, id, v) => { count++; return readElementVolumes(s, id, v); };
  const reads = () => { count = 0; collectShares([{ modelId: 'a', store, idOffset: 0, view }], version++, read); return count; };
  const edit = (walls: number) => { for (let i = 0; i < walls; i++) view.setProperty(100 + i, 'Pset_New', 'P', 'x', PropertyValueType.String); };
  edit(11);
  assert.deepEqual([reads(), reads()], [WALLS, WALLS]);
  // With the file's shares kept, a quarter of the elements is still read on its own.
  view.clear();
  assert.deepEqual([reads(), reads()], [WALLS, 0]);
  edit(10);
  assert.equal(reads(), 10);
  edit(11);
  assert.equal(reads(), WALLS);
});
