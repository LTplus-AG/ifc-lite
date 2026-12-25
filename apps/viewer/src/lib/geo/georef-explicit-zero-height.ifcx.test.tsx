/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15192: IFCX export distinguishes an explicitly entered OrthogonalHeight of 0
 * from an undone or auto-completed height on a renamed geographic system and on
 * conversions with unstated coordinates.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { Ifc5Exporter } from '@ifc-lite/export';
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { GeorefRow } from '@/components/viewer/properties/georef-rows';
import { resolve } from '@/i18n/registry.js';
import { changeOperations } from '@/lib/changes/change-operations';
import { revertChangeOperation } from '@/lib/changes/revert-change-operation';
import { createRoomSpatialContext, decodeRoomSpatialContext, restoreRoomSpatialFacts } from '@/lib/collab/room-spatial-context';
import { editsGeoreferencing } from '@/lib/geo/georef-changes';
import { ifcxGeorefEdits, pendingGeoreferencing } from '@/lib/geo/georef-in-file';
import { useViewerStore } from '@/store';
import { inverseMutationTargets } from '@/store/slices/mutation-inverse-registry';
import { model, seed } from '@/test/agent-tools-fixture';
import { cleanup, click, render } from '@/test/render';

const initial = useViewerStore.getState();
const store = () => useViewerStore.getState();
const MODEL_ID = 'A';

const step = (records: string, schema = 'IFC4X3', site = '$,$,$'): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,(#20),#29);
#2=IFCSITE('0Site00000000000000002',$,'Site',$,$,$,$,$,$,${site},$,$);
#3=IFCRELAGGREGATES('0Rel000000000000000003',$,$,$,#1,(#2));
#4=IFCWALL('0Wall00000000000000004',$,'Wall',$,$,$,$,$,$);
#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel00000000000000005',$,$,$,(#4),#2);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#22,$);
#21=IFCCARTESIANPOINT((0.,0.,0.));
#22=IFCAXIS2PLACEMENT3D(#21,$,$);
#29=IFCUNITASSIGNMENT((#30));
#30=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
${records}
ENDSEC;
END-ISO-10303-21;`;

const GEO_RIGID = step(`#40=IFCGEOGRAPHICCRS('EPSG:4326',$,$,$,$,$);
#41=IFCRIGIDOPERATION(#20,#40,IFCPLANEANGLEMEASURE(8.5),IFCPLANEANGLEMEASURE(47.3),400.);`);

const GEO_EPSET = step(`#50=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(8.5),$);
#51=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(47.3),$);
#52=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(400.),$);
#53=IFCPROPERTYSET('0Pset00000000000000053',$,'ePSet_RigidOperation',$,(#50,#51,#52));
#54=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000054',$,$,$,(#2),#53);
#55=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#56=IFCPROPERTYSET('0Pset00000000000000056',$,'ePSet_GeographicCRS',$,(#55));
#57=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000057',$,$,$,(#2),#56);`, 'IFC2X3');

const GEO_SITE = step('', 'IFC4', '(47,22,0),(8,32,0),400.');

const PROJECTED_UNSTATED_HEIGHT = step(`#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#30);
#41=IFCMAPCONVERSION(#20,#40,2600000.,1200000.,$,1.,0.,1.);`, 'IFC4');

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

async function open(source: string): Promise<IfcDataStore> {
  const dataStore = await parse(source);
  useViewerStore.setState({ georefMutations: new Map() });
  seed([model(MODEL_ID, dataStore, { schemaVersion: 'IFC5' })]);
  return dataStore;
}

async function exportIfcx(dataStore: IfcDataStore, changesOnly = false) {
  const edits = store().georefMutations.get(MODEL_ID);
  const { content, stats } = new Ifc5Exporter(dataStore).export({
    georefMutations: ifcxGeorefEdits(dataStore, edits),
    ...(changesOnly ? { changesOnly: true, isolatedEntityIds: new Set<number>() } : {}),
  });
  const bytes = new TextEncoder().encode(content).buffer as ArrayBuffer;
  const georeferencing = buildIfcxDataStore(await parseIfcx(bytes), bytes).georeferencing ?? undefined;
  return { content, georeferencing, leftOut: stats.georeferencingLeftOut };
}

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial);
});

describe('IFCX export of explicit zero OrthogonalHeight vs undo (#15192)', () => {
  const geographicVariants: Array<{
    name: string;
    source: string;
    nameOnlyLeftOut: Array<{ reason: string; attributes: string[] }>;
    missingHeightLeftOut: Array<{ reason: string; attributes: string[] }>;
  }> = [
    {
      name: 'IfcGeographicCRS + IfcRigidOperation (height 400)',
      source: GEO_RIGID,
      nameOnlyLeftOut: [{ reason: 'geographic', attributes: ['Eastings', 'Northings', 'OrthogonalHeight'] }],
      missingHeightLeftOut: [{ reason: 'geographic', attributes: ['OrthogonalHeight'] }],
    },
    {
      name: 'ePSet_GeographicCRS + ePSet_RigidOperation (height 400)',
      source: GEO_EPSET,
      nameOnlyLeftOut: [{ reason: 'geographic', attributes: ['Eastings', 'Northings', 'OrthogonalHeight'] }],
      missingHeightLeftOut: [{ reason: 'geographic', attributes: ['OrthogonalHeight'] }],
    },
    {
      name: 'IfcSite geographic location (elevation 400)',
      source: GEO_SITE,
      nameOnlyLeftOut: [{ reason: 'incomplete', attributes: ['IfcMapConversion'] }],
      missingHeightLeftOut: [{ reason: 'incomplete', attributes: ['OrthogonalHeight'] }],
    },
  ];

  for (const { name, source, nameOnlyLeftOut, missingHeightLeftOut } of geographicVariants) {
    it(`${name}: deliberate 0 exports OrthogonalHeight=0 while undone/missing/name-only refuse`, async () => {
      // 1. Name change alone must never turn degrees into metres or export auto-completed 0s.
      let dataStore = await open(source);
      act(() => { store().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056', 'EPSG:4326'); });
      for (const changesOnly of [false, true]) {
        const res = await exportIfcx(dataStore, changesOnly);
        assert.equal(res.georeferencing, undefined);
        assert.equal(res.content.includes('ifclite::georeference'), false);
        assert.deepEqual(res.leftOut, nameOnlyLeftOut);
      }

      // 2. Name + Eastings + Northings without height still refuses and diagnoses OrthogonalHeight.
      act(() => {
        store().setGeorefFields(MODEL_ID, 'mapConversion', [
          { field: 'eastings', value: 2600000, oldValue: 0 },
          { field: 'northings', value: 1200000, oldValue: 0 },
        ]);
      });
      for (const changesOnly of [false, true]) {
        const res = await exportIfcx(dataStore, changesOnly);
        assert.equal(res.georeferencing, undefined);
        assert.deepEqual(res.leftOut, missingHeightLeftOut);
      }

      // 3. Deliberately entering 0 for OrthogonalHeight exports the complete projected conversion.
      act(() => { store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 0, 0); });
      assert.deepEqual(
        pendingGeoreferencing('IFC5', dataStore, store().georefMutations.get(MODEL_ID), null),
        { edited: true, written: true, leftOut: null },
      );
      for (const changesOnly of [false, true]) {
        const res = await exportIfcx(dataStore, changesOnly);
        assert.deepEqual(res.leftOut, []);
        assert.equal(res.georeferencing?.projectedCRS?.name, 'EPSG:2056');
        assert.deepEqual(
          [res.georeferencing?.mapConversion?.eastings, res.georeferencing?.mapConversion?.northings, res.georeferencing?.mapConversion?.orthogonalHeight],
          [2600000, 1200000, 0],
        );
      }

      // 4. Separate history: edit height to 450 then undo -> leaves 0 in the record but still refuses.
      dataStore = await open(source);
      act(() => {
        store().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056', 'EPSG:4326');
        store().setGeorefFields(MODEL_ID, 'mapConversion', [
          { field: 'eastings', value: 2600000, oldValue: 0 },
          { field: 'northings', value: 1200000, oldValue: 0 },
        ]);
        store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 450, 0);
        store().undo(MODEL_ID);
      });
      assert.equal(store().georefMutations.get(MODEL_ID)?.mapConversion?.orthogonalHeight, 0, 'undo leaves 0 in mapConversion');
      for (const changesOnly of [false, true]) {
        const res = await exportIfcx(dataStore, changesOnly);
        assert.equal(res.georeferencing, undefined);
        assert.equal(res.content.includes('ifclite::georeference'), false);
        assert.deepEqual(res.leftOut, missingHeightLeftOut);
      }
    });
  }

  it('undo/redo preserves explicit 0 across stacked height edits and clears georefMutations when fully undone', async () => {
    const dataStore = await open(GEO_RIGID);
    act(() => {
      store().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056');
      store().setGeorefFields(MODEL_ID, 'mapConversion', [
        { field: 'eastings', value: 2600000, oldValue: 0 },
        { field: 'northings', value: 1200000, oldValue: 0 },
      ]);
      store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 0, 0);
      store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 450, 0);
    });
    assert.equal((await exportIfcx(dataStore)).georeferencing?.mapConversion?.orthogonalHeight, 450);

    // Undo 450 -> returns to deliberate 0 (still explicit).
    act(() => { store().undo(MODEL_ID); });
    const backToExplicitZero = await exportIfcx(dataStore);
    assert.deepEqual(backToExplicitZero.leftOut, []);
    assert.equal(backToExplicitZero.georeferencing?.mapConversion?.orthogonalHeight, 0);

    // Undo deliberate 0 -> back to implicit height -> refused.
    act(() => { store().undo(MODEL_ID); });
    const undoneZero = await exportIfcx(dataStore);
    assert.equal(undoneZero.georeferencing, undefined);
    assert.deepEqual(undoneZero.leftOut, [{ reason: 'geographic', attributes: ['OrthogonalHeight'] }]);

    // Redo deliberate 0 -> explicit 0 exports again.
    act(() => { store().redo(MODEL_ID); });
    const redoneZero = await exportIfcx(dataStore);
    assert.deepEqual(redoneZero.leftOut, []);
    assert.equal(redoneZero.georeferencing?.mapConversion?.orthogonalHeight, 0);

    // Undo every edit -> model entry is deleted cleanly (no leftover empty lists).
    while ((store().undoStacks.get(MODEL_ID)?.length ?? 0) > 0) {
      act(() => { store().undo(MODEL_ID); });
    }
    assert.equal(store().georefMutations.has(MODEL_ID), false, 'georefMutations entry removed once fully undone');

    // Redo all three steps up to deliberate 0 -> exports OrthogonalHeight = 0 again.
    for (let i = 0; i < 3; i++) act(() => { store().redo(MODEL_ID); });
    const redoneAll = await exportIfcx(dataStore);
    assert.deepEqual(redoneAll.leftOut, []);
    assert.equal(redoneAll.georeferencing?.mapConversion?.orthogonalHeight, 0);
  });

  it('out-of-order Changes-panel revert of deliberate 0 restores refusal, and undoing the revert restores 0', async () => {
    const dataStore = await open(GEO_RIGID);
    act(() => {
      store().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056', 'EPSG:4326');
      store().setGeorefFields(MODEL_ID, 'mapConversion', [
        { field: 'eastings', value: 2600000, oldValue: 0 },
        { field: 'northings', value: 1200000, oldValue: 0 },
      ]);
      store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 0, 0);
      store().setGeorefField(MODEL_ID, 'projectedCRS', 'description', 'Survey CRS');
    });
    assert.equal((await exportIfcx(dataStore)).georeferencing?.mapConversion?.orthogonalHeight, 0);

    const ops = changeOperations(store().undoStacks, store().mutationBatchTags, inverseMutationTargets(useViewerStore));
    const heightOp = ops.find((op) => op.mutations.some((m) => m.attributeName === 'georef.mapConversion.orthogonalHeight'));
    assert.ok(heightOp);
    const reverted = revertChangeOperation(useViewerStore, heightOp);
    assert.deepEqual(reverted, { ok: true, mode: 'inverse' });
    const afterRevert = await exportIfcx(dataStore);
    assert.equal(afterRevert.georeferencing, undefined);
    assert.deepEqual(afterRevert.leftOut, [{ reason: 'geographic', attributes: ['OrthogonalHeight'] }]);

    // Undoing the Revert puts deliberate 0 back into effect.
    act(() => { store().undo(MODEL_ID); });
    const afterUndoRevert = await exportIfcx(dataStore);
    assert.equal(afterUndoRevert.georeferencing?.mapConversion?.orthogonalHeight, 0);
    assert.deepEqual(afterUndoRevert.leftOut, [{ reason: 'notCarried', attributes: ['Description'] }]);
  });

  it('projected conversion with unstated OrthogonalHeight: deliberate 0 exports while edit+undo does not', async () => {
    const dataStore = await open(PROJECTED_UNSTATED_HEIGHT);
    act(() => { store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 0, 0); });
    assert.equal(editsGeoreferencing('IFC5', dataStore, store().georefMutations.get(MODEL_ID), null), true);
    assert.deepEqual(
      pendingGeoreferencing('IFC5', dataStore, store().georefMutations.get(MODEL_ID), null),
      { edited: true, written: true, leftOut: null },
    );
    for (const changesOnly of [false, true]) {
      const res = await exportIfcx(dataStore, changesOnly);
      assert.deepEqual(res.leftOut, []);
      assert.equal(res.georeferencing?.mapConversion?.orthogonalHeight, 0);
    }

    // Undo deliberate 0 -> no pending IFCX change and full export refuses incomplete height.
    act(() => { store().undo(MODEL_ID); });
    assert.equal(editsGeoreferencing('IFC5', dataStore, store().georefMutations.get(MODEL_ID), null), false);
    assert.deepEqual((await exportIfcx(dataStore, false)).leftOut, [{ reason: 'incomplete', attributes: ['OrthogonalHeight'] }]);

    // Redo deliberate 0 -> exports 0 again.
    act(() => { store().redo(MODEL_ID); });
    assert.equal((await exportIfcx(dataStore, true)).georeferencing?.mapConversion?.orthogonalHeight, 0);

    // Separate history: edit height to 450 then undo -> leaves 0 in record but refuses.
    const fresh = await open(PROJECTED_UNSTATED_HEIGHT);
    act(() => {
      store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 450, 0);
      store().undo(MODEL_ID);
    });
    assert.equal(store().georefMutations.get(MODEL_ID)?.mapConversion?.orthogonalHeight, 0);
    assert.equal(editsGeoreferencing('IFC5', fresh, store().georefMutations.get(MODEL_ID), null), false);
    assert.deepEqual((await exportIfcx(fresh, false)).leftOut, [{ reason: 'incomplete', attributes: ['OrthogonalHeight'] }]);
  });

  it('shared room guest matches owner for both deliberate 0 and undone height on a geographic system', async () => {
    // Deliberate 0
    const ownerExplicit = await open(GEO_EPSET);
    const guestExplicit = await parse(GEO_EPSET);
    act(() => {
      store().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056', 'EPSG:4326');
      store().setGeorefFields(MODEL_ID, 'mapConversion', [
        { field: 'eastings', value: 2600000, oldValue: 0 },
        { field: 'northings', value: 1200000, oldValue: 0 },
      ]);
      store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 0, 0);
    });
    const ctxExplicit = decodeRoomSpatialContext(createRoomSpatialContext(ownerExplicit, undefined, store().georefMutations.get(MODEL_ID)));
    assert.ok(ctxExplicit);
    restoreRoomSpatialFacts(guestExplicit, ctxExplicit);
    const guestExplicitOut = new Ifc5Exporter(guestExplicit).export({ georefMutations: ifcxGeorefEdits(guestExplicit, undefined) });
    assert.deepEqual(guestExplicitOut.stats.georeferencingLeftOut, []);
    const guestExplicitBytes = new TextEncoder().encode(guestExplicitOut.content).buffer as ArrayBuffer;
    assert.equal(buildIfcxDataStore(await parseIfcx(guestExplicitBytes), guestExplicitBytes).georeferencing?.mapConversion?.orthogonalHeight, 0);

    // Edit 450 then undo
    const ownerUndone = await open(GEO_EPSET);
    const guestUndone = await parse(GEO_EPSET);
    act(() => {
      store().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056', 'EPSG:4326');
      store().setGeorefFields(MODEL_ID, 'mapConversion', [
        { field: 'eastings', value: 2600000, oldValue: 0 },
        { field: 'northings', value: 1200000, oldValue: 0 },
      ]);
      store().setGeorefField(MODEL_ID, 'mapConversion', 'orthogonalHeight', 450, 0);
      store().undo(MODEL_ID);
    });
    const ctxUndone = decodeRoomSpatialContext(createRoomSpatialContext(ownerUndone, undefined, store().georefMutations.get(MODEL_ID)));
    assert.ok(ctxUndone);
    restoreRoomSpatialFacts(guestUndone, ctxUndone);
    const guestUndoneOut = new Ifc5Exporter(guestUndone).export({ georefMutations: ifcxGeorefEdits(guestUndone, undefined) });
    assert.deepEqual(guestUndoneOut.stats.georeferencingLeftOut, [{ reason: 'incomplete', attributes: ['OrthogonalHeight'] }]);
  });

  it('GeorefRow allows confirming 0 when unstated and keeps confirming unchanged stated 0 a no-op', () => {
    const savedUnstated: Array<string | number> = [];
    render(
      <GeorefRow
        label="OrthogonalHeight"
        value={0}
        isNumber
        editable
        unstated
        fieldEntity="mapConversion"
        fieldName="orthogonalHeight"
        onSave={(v) => savedUnstated.push(v)}
      />,
    );
    click(document.querySelector('button[aria-label="OrthogonalHeight: 0"]')!);
    click(document.querySelector(`button[aria-label="${resolve('properties.georef.saveField', { field: 'OrthogonalHeight' })}"]`)!);
    assert.deepEqual(savedUnstated, [0]);

    cleanup();
    const savedStated: Array<string | number> = [];
    render(
      <GeorefRow
        label="OrthogonalHeight"
        value={0}
        isNumber
        editable
        fieldEntity="mapConversion"
        fieldName="orthogonalHeight"
        onSave={(v) => savedStated.push(v)}
      />,
    );
    click(document.querySelector('button[aria-label="OrthogonalHeight: 0"]')!);
    click(document.querySelector(`button[aria-label="${resolve('properties.georef.saveField', { field: 'OrthogonalHeight' })}"]`)!);
    assert.deepEqual(savedStated, []);
  });
});
