/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14805: a guest of a room exports what the owner exports, also for a georeferencing that is not complete. */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { Ifc5Exporter, resolveIfc5Georeference } from '@ifc-lite/export';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createStore } from 'zustand/vanilla';
import type { GeorefMutationDataLike } from '@/lib/geo/effective-georef.js';
import { getEffectiveGeoreference } from '@/lib/geo/effective-georef.js';
import { editsGeoreferencing } from '@/lib/geo/georef-changes.js';
import { ifcxGeorefEdits, pendingGeoreferencing } from '@/lib/geo/georef-in-file.js';
import { useViewerStore, type ViewerState } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';
import { roomSlotRef } from './model-slot-ref.js';
import { createRoomSpatialContext, decodeRoomSpatialContext, restoreRoomSpatialFacts } from './room-spatial-context.js';
import { attachRoomSpatialContextMirror } from './room-spatial-context-mirror.js';

const CRS = "#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#30);";
const CONVERSION = '#41=IFCMAPCONVERSION(#20,#40,2600000.,1200000.,450.,1.,0.,1.);';
const step = (records: string, site = '$,$,$'): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,(#20),#29);
#2=IFCSITE('0Site00000000000000002',$,'Site',$,$,$,$,$,$,${site},$,$);
#3=IFCRELAGGREGATES('0Rel000000000000000003',$,$,$,#1,(#2));
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#22,$);
#21=IFCCARTESIANPOINT((0.,0.,0.));
#22=IFCAXIS2PLACEMENT3D(#21,$,$);
#29=IFCUNITASSIGNMENT((#30));
#30=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#34=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#60=IFCCONTEXTDEPENDENTUNIT(#34,.LENGTHUNIT.,'CUBIT');
#61=IFCCONVERSIONBASEDUNIT(#34,.LENGTHUNIT.,'LINK',#62);
#62=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.201168),#30);
${records}
ENDSEC;
END-ISO-10303-21;`;
const load = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

/** The georeferencing in the exported file, and what was left out. */
function exported(store: IfcDataStore, edits?: GeorefMutationDataLike, changesOnly = false, applyMutations = true) {
  const { content, stats } = new Ifc5Exporter(store).export({
    georefMutations: ifcxGeorefEdits(store, edits), applyMutations, ...(changesOnly ? { changesOnly, isolatedEntityIds: new Set<number>() } : {}),
  });
  const { data } = JSON.parse(content) as { data: Array<{ attributes?: Record<string, unknown> }> };
  const value = data.map(({ attributes }) => attributes?.['ifclite::georeference::v1']).find(Boolean) as { IfcMapConversion: { Eastings: number; Northings: number } } | undefined;
  return { value, reasons: stats.georeferencingLeftOut.map(({ reason }) => reason) };
}

/** In property sets: a room refuses an IfcRigidOperation, whatever was edited. */
const GEOGRAPHIC = `#50=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(8.5),$);
#51=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(47.3),$);
#52=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(400.),$);
#53=IFCPROPERTYSET('0Pset00000000000000053',$,'ePSet_RigidOperation',$,(#50,#51,#52));
#54=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000054',$,$,$,(#2),#53);
#55=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#56=IFCPROPERTYSINGLEVALUE('AngleUnit',$,IFCLABEL('DEGREE'),$);
#57=IFCPROPERTYSET('0Pset00000000000000057',$,'ePSet_GeographicCRS',$,(#55,#56));
#58=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000058',$,$,$,(#2),#57);`;
const CASES: Array<[name: string, text: string, edits: GeorefMutationDataLike | undefined, reasons: string[]]> = [
  ['a complete georeferencing', step(CRS + CONVERSION), undefined, []],
  ['a map unit nobody can read', step(CRS.replace('#30', '#60') + CONVERSION), undefined, ['mapUnit']],
  ['the same with another edit', step(CRS.replace('#30', '#60') + CONVERSION), { mapConversion: { eastings: 5 } }, ['mapUnit']],
  ['that unit edited', step(CRS.replace('#30', '#60') + CONVERSION), { projectedCRS: { mapUnit: 'FOOT' } }, []],
  ['a map unit edited to one nobody can read', step(CRS + CONVERSION), { projectedCRS: { mapUnit: 'CUBIT' } }, ['mapUnit']],
  ['empty Eastings', step(CRS + CONVERSION.replace('2600000.', '$')), undefined, ['incomplete']],
  ['the same with another edit', step(CRS + CONVERSION.replace('2600000.', '$')), { mapConversion: { northings: 5 } }, ['incomplete']],
  ['the same with the edit undone', step(CRS + CONVERSION.replace('2600000.', '$')), { mapConversion: { eastings: 0, northings: 5 } }, ['incomplete']],
  ['those Eastings edited', step(CRS + CONVERSION.replace('2600000.', '$')), { mapConversion: { eastings: 5 } }, []],
  ['an edit of one coordinate where the file has none', step(CRS), { mapConversion: { eastings: 5 } }, ['incomplete']],
  ['a factor of 0', step(CRS + "#41=IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,0.,1.,1.);"), undefined, ['invalid']],
  ['the same with the edit undone', step(CRS + "#41=IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,0.,1.,1.);"), { mapConversion: { factorX: 1, eastings: 5 } }, ['invalid']],
  ['a geographic system with a new name and one new coordinate', step(GEOGRAPHIC), { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000 } }, ['geographic|incomplete']],
  ['a geographic system with a new name and position, but the old height', step(GEOGRAPHIC), { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000 } }, ['geographic|incomplete']],
  ['a geographic system with a new name, position and height', step(GEOGRAPHIC), { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 450 } }, []],
  ['a geographic system at height 0 with a new name and position', step(GEOGRAPHIC.replace('400.', '0.')), { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000 } }, []],
  ['a geographic system that got its old name back, with another height', step(GEOGRAPHIC), { projectedCRS: { name: 'EPSG:4326' }, mapConversion: { orthogonalHeight: 450 } }, ['geographic']],
  ['a map unit with a factor of its own that got its old name back', step(CRS.replace('#30', '#61') + CONVERSION), { projectedCRS: { mapUnit: 'LINK' }, mapConversion: { eastings: 5 } }, []],
  ['a reference system with an empty name', step(CRS.replace('EPSG:2056', '') + CONVERSION), undefined, ['epsgCode']],
  ['a new georeferencing beside the position of the site', step('', '(47,22,0),(8,32,0),400.'), { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } }, []],
];

describe('the georeferencing a guest exports (#14805)', () => {
  for (const [name, text, edits, reasons] of CASES) it(`is that of the owner: ${name}`, async () => {
    const owner = await load(text), guest = await load(text);
    const allowed = reasons.map((reason) => reason.split('|'));
    const context = decodeRoomSpatialContext(createRoomSpatialContext(owner, undefined, edits));
    assert.ok(context);
    restoreRoomSpatialFacts(guest, context);
    const [ofOwner, ofGuest] = [exported(owner, edits), exported(guest)];
    for (const found of [ofOwner, ofGuest]) {
      assert.equal(found.reasons.length, allowed.length, JSON.stringify(found));
      assert.ok(found.reasons.every((reason, i) => allowed[i].includes(reason)), JSON.stringify(found));
      assert.equal(found.value !== undefined, allowed.length === 0);
    }
    assert.deepEqual(ofGuest.value, ofOwner.value);
  });

  it('refuses markers it does not know', async () => {
    const valid = createRoomSpatialContext(await load(step(CRS + CONVERSION)));
    const georeferencing = valid.georeferencing as { mapConversion: object };
    for (const marker of [{ unstated: ['scale'] }, { unstated: 'eastings' }, { zeroFactors: [0] }]) {
      const bad = { ...valid, georeferencing: { ...georeferencing, mapConversion: { ...georeferencing.mapConversion, ...marker } } };
      assert.throws(() => decodeRoomSpatialContext(bad), /invalid or unsupported spatial metadata/);
    }
  });

  it('leaves the values the viewer places the model with as they were', async () => {
    const shown = getEffectiveGeoreference(await load(step(CRS.replace('#30', '#60') + CONVERSION.replace('2600000.', '$'))));
    assert.deepEqual([shown?.projectedCRS?.mapUnitScale, shown?.mapConversion?.eastings, shown?.mapConversion?.northings], [1, 0, 1200000]);
  });
});

describe('an edit of a collaborator in the export of the owner (#14805)', () => {
  /** The owner's model in a room. `receive` is a change of the shared georeferencing by somebody else. */
  async function inRoom(text: string) {
    const store = await load(text);
    const slot = roomSlotRef(0), doc = collab.createCollabDoc();
    doc.getMap('models').set(slot.slotId, { name: 'A', order: 0, spatialContext: createRoomSpatialContext(store) });
    const session = await collab.createCollabSession({ roomId: 'georef-export', provider: 'memory', doc, user: { id: 'owner', name: 'Owner', color: '#123456' } });
    const model = { id: 'A', ifcDataStore: store, geometryResult: null } as unknown as FederatedModel;
    const api = createStore<ViewerState>()(() => ({ ...useViewerStore.getInitialState(), models: new Map([['A', model]]), activeModelId: 'A',
      ifcDataStore: store, collabRoomId: 'georef-export', collabSession: session, collabRoomModels: new Map([['A', slot]]) }));
    const detach = attachRoomSpatialContextMirror(api, session);
    const receive = async (edits: GeorefMutationDataLike | null): Promise<GeorefMutationDataLike | undefined> => {
      const spatialContext = createRoomSpatialContext(await load(text), undefined, edits ?? undefined);
      doc.getMap('models').set(slot.slotId, { name: 'A', order: 0, spatialContext: edits ? spatialContext : { ...spatialContext, georeferencing: null } });
      return api.getState().georefMutations.get('A');
    };
    return { store, api, receive, leave: (): void => { detach(); session.dispose(); doc.destroy(); } };
  }

  it('is an edit of the file too, and the source stays what the file states', async () => {
    const { store, receive, leave } = await inRoom(step(CRS + CONVERSION.replace('450.', '$')));
    try {
      const partial = await receive({ mapConversion: { eastings: 2600500 } });
      assert.deepEqual(exported(store, partial), { value: undefined, reasons: ['incomplete'] }, 'the height nobody stated is still missing');
      const whole = await receive({ mapConversion: { eastings: 2600500, orthogonalHeight: 451 } });
      assert.equal(exported(store, whole, true).value?.IfcMapConversion.Eastings, 2600500, 'a changes-only file holds the edit');
      assert.deepEqual(pendingGeoreferencing('IFC5', store, whole, null), { edited: true, written: true, leftOut: null });
      assert.deepEqual(exported(store, whole, false, false), { value: undefined, reasons: ['incomplete'] }, 'the source alone has no height');
    } finally { leave(); }
  });

  it('stays cleared when the room cleared the georeferencing', async () => {
    const { store, receive, leave } = await inRoom(step(CRS + CONVERSION));
    try {
      const edits = await receive(null);
      assert.equal(edits, undefined);
      assert.deepEqual(exported(store, edits), { value: undefined, reasons: [] });
      assert.deepEqual(pendingGeoreferencing('IFC5', store, edits, null), { edited: true, written: true, leftOut: null }, 'a changes-only file takes it away');
      const position = { eastings: 2600000, northings: 1200000, orthogonalHeight: 450 }; // as in the file
      const again = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: position };
      assert.equal(exported(store, again).value?.IfcMapConversion.Eastings, 2600000);
      assert.deepEqual(exported(store, { mapConversion: position }).reasons, ['incomplete'], 'the old reference system does not come back');
      assert.equal(exported(store, await receive({ mapConversion: { eastings: 7 } })).value?.IfcMapConversion.Eastings, 7);
    } finally { leave(); }
  });

  it('counts as a change when the room cleared it, exactly where the file is told so', async () => {
    const cases: Array<[text: string, counts: boolean]> = [
      [step(CRS + CONVERSION), true], [step(CRS), true], [step(CRS.replace('EPSG:2056', '')), true], [step(''), false], [step('', '(47,22,0),(8,32,0),400.'), false], // the position of the site is no map conversion
    ];
    for (const [text, counts] of cases) {
      const { store, receive, leave } = await inRoom(text);
      try {
        const edits = await receive(null);
        assert.equal(editsGeoreferencing('IFC5', store, edits, null), counts, text);
        assert.equal(resolveIfc5Georeference({ dataStore: store, georefMutations: edits, changesOnly: true }).cleared ?? false, counts, text);
      } finally { leave(); }
    }
  });

  it('is what the room shows, also after the owner discarded the pending edits or typed one back', async () => {
    const { store, receive, leave } = await inRoom(step(CRS + CONVERSION));
    try {
      const received = await receive({ mapConversion: { eastings: 2600500, northings: 1200500 } });
      for (const changesOnly of [false, true]) {
        assert.equal(exported(store, undefined, changesOnly).value?.IfcMapConversion.Eastings, 2600500);
        const typedBack = { ...received, mapConversion: { ...received?.mapConversion, northings: 1200000 } };
        const { value } = exported(store, typedBack, changesOnly);
        assert.deepEqual([value?.IfcMapConversion.Eastings, value?.IfcMapConversion.Northings], [2600500, 1200000]);
      }
    } finally { leave(); }
  });

  for (const [omitted, expectedAttr] of [['mapConversion', 'IfcMapConversion'], ['projectedCRS', 'IfcProjectedCRS']] as const) {
    it(`does not resurrect ${omitted} when a partial non-null room snapshot omits it (#14805)`, async () => {
      const { store, api, leave } = await inRoom(step(CRS + CONVERSION));
      try {
        const baseCtx = createRoomSpatialContext(store);
        const fullGeoref = baseCtx.georeferencing as Record<string, unknown>;
        const partialGeoref = omitted === 'mapConversion'
          ? { hasGeoreference: true, projectedCRS: fullGeoref.projectedCRS }
          : { hasGeoreference: true, mapConversion: fullGeoref.mapConversion };
        // Restore through the real room mirror path (decodeRoomSpatialContext + restoreRoomSpatialFacts).
        const session = api.getState().collabSession!;
        const slotId = api.getState().collabRoomModels.get('A')!.slotId;
        session.doc.getMap('models').set(slotId, { name: 'A', order: 0, spatialContext: { ...baseCtx, georeferencing: partialGeoref } });
        const edits = api.getState().georefMutations.get('A');

        // Full export must not fill the omitted component from sourceGeoreferencing.
        const full = exported(store, edits, false, true);
        assert.equal(full.value, undefined);
        assert.deepEqual(full.reasons, ['incomplete']);
        assert.deepEqual(resolveIfc5Georeference({ dataStore: store, georefMutations: ifcxGeorefEdits(store, edits) }).leftOut, [{ reason: 'incomplete', attributes: [expectedAttr] }]);

        // Changes-only export writes null to clear the source georeference and reports incomplete.
        const deltaExport = new Ifc5Exporter(store).export({
          georefMutations: ifcxGeorefEdits(store, edits),
          changesOnly: true,
          isolatedEntityIds: new Set<number>(),
        });
        const deltaData = (JSON.parse(deltaExport.content) as { data: Array<{ attributes?: Record<string, unknown> }> }).data;
        assert.ok(deltaData.some(({ attributes }) => attributes?.['ifclite::georeference::v1'] === null), 'changes-only clears the old source georeference');
        assert.deepEqual(deltaExport.stats.georeferencingLeftOut, [{ reason: 'incomplete', attributes: [expectedAttr] }]);
        assert.equal(editsGeoreferencing('IFC5', store, edits, null), true);
        assert.deepEqual(pendingGeoreferencing('IFC5', store, edits, null), { edited: true, written: true, leftOut: 'exportDialog.ifcxGeoref.incomplete' });

        // applyMutations: false still exports what the file itself states.
        const sourceOnly = exported(store, edits, false, false);
        assert.equal(sourceOnly.value?.IfcMapConversion.Eastings, 2600000);
        assert.deepEqual(sourceOnly.reasons, []);
      } finally { leave(); }
    });
  }
});
