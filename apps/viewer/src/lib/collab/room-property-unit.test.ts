/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14996 (A1): in a shared room, a plain numeric property edit by a participant
 * must preserve the measure dataType and unit (`mm`, `#31`) on the owner's view,
 * the owner's STEP export, and the participant's STEP export — including when an
 * older peer sends generic `IfcReal` / `IfcInteger`. Explicit measure-kind changes
 * (`IfcMassMeasure`) and non-numeric edits (`IfcLabel`) still drop the unit.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { extractPropertiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { createModelMutationView } from '@/utils/model-mutation-view.js';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { roomStepExportSource } from './room-step-export.js';

const SLOT = roomSlotRef(0);
const WALL = '0wall00000000000000000';
const STOREY = '0storey000000000000000';
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('room-unit.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#9=IFCUNITASSIGNMENT((#8));',
  '#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
  "#60=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Custom',$,(#61,#63,#64,#65,#66,#67,#68));",
  "#61=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);",
  "#63=IFCPROPERTYSINGLEVALUE('Ratio',$,IFCNORMALISEDRATIOMEASURE(0.5),$);",
  "#64=IFCPROPERTYSINGLEVALUE('PosLen',$,IFCPOSITIVELENGTHMEASURE(5.),#31);",
  "#65=IFCPROPERTYSINGLEVALUE('TagCode',$,IFCLABEL('x'),$);",
  "#66=IFCPROPERTYSINGLEVALUE('BlankLength',$,$,#31);",
  "#67=IFCPROPERTYSINGLEVALUE('PlainReal',$,IFCREAL(45.),#31);",
  "#68=IFCPROPERTYSINGLEVALUE('PlainInt',$,IFCINTEGER(3),#31);",
  "#62=IFCRELDEFINESBYPROPERTIES('0reldef000000000000000',$,$,$,(#50),#60);",
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const path = (guid: string) => roomSlotPath(SLOT, guid);
let rooms = 0;

const parse = (text: string) =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).slice().buffer as ArrayBuffer, { disableWorkerScan: true });

function propLine(stepText: string, name = 'Width'): string {
  const line = stepText.split('\n').find((l) => l.includes(`IFCPROPERTYSINGLEVALUE('${name}'`));
  assert.ok(line, `${name} line missing in:\n${stepText}`);
  return line;
}
const widthLine = (stepText: string) => propLine(stepText, 'Width');

async function seedRoom() {
  const ownerStore = await parse(STEP);
  const doc: RoomDoc = collab.createCollabDoc();
  const blobs = await collab.createIndexedDbBlobStore(); // where a joining viewer looks for the file
  registerStoreSlot(ownerStore, SLOT);
  await ownerShare(doc, blobs, [{
    modelId: 'owner', name: 'room-unit.ifc', store: ownerStore, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'room-unit.ifc', portableStepSource: new TextEncoder().encode(STEP),
  }], new Map([['owner', SLOT]]));
  return { doc, blobs, ownerStore };
}

async function startPeer(seeded: RoomDoc, ownerStore?: IfcDataStore) {
  state().stopCollab();
  useViewerStore.setState(initial, true);
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(seeded));
  };
  await state().startCollab({ roomId: `room-unit-${++rooms}`, role: 'editor' });
  if (ownerStore) {
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: ownerStore }),
      collabRoomModels: new Map([['owner', SLOT]]),
    });
  }
  const modelId = [...state().collabRoomModels.keys()][0];
  assert.ok(modelId, 'joined room model');
  modelEditTarget(state(), modelId);
  useViewerStore.setState({ editEnabled: true });
  const store = state().models.get(modelId)!.ifcDataStore!;
  const wallId = entityForPath(store, path(WALL))!;
  return { doc: session.doc as RoomDoc, modelId, store, wallId };
}

afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  useViewerStore.setState(initial, true);
});

describe('shared room property unit preservation (#14996 A1)', () => {
  it('keeps mm and IFCLENGTHMEASURE on owner panel, owner STEP export, and participant STEP export after a participant plain value edit', async () => {
    const { doc: seeded, blobs, ownerStore } = await seedRoom();

    // 1. Participant joins the room and changes Width 42 -> 45 without an explicit dataType.
    const participant = await startPeer(seeded);
    state().setProperty(participant.modelId, participant.wallId, 'Pset_Custom', 'Width', 45, PropertyValueType.Real);

    const participantUpdate = roomYjs.encodeStateAsUpdate(participant.doc);

    // Participant's own STEP export via roomStepExportSource keeps IFCLENGTHMEASURE(45.),#31.
    const participantView = state().getMutationView(participant.modelId) ?? undefined;
    const participantSource = roomStepExportSource(participant.store, participantView, participant.modelId);
    assert.ok(participantSource, 'participant can export room as STEP');
    const participantStep = new TextDecoder().decode(
      new StepExporter(participantSource.dataStore, participantSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(participantStep), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // 2. Owner receives the participant's CRDT update while holding the original STEP model.
    const owner = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(owner.doc, participantUpdate);

    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerWidth = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(ownerWidth?.value, 45);
    assert.equal(ownerWidth?.unit, 'mm', 'owner panel keeps mm');
    assert.equal(ownerWidth?.dataType?.toUpperCase(), 'IFCLENGTHMEASURE', 'owner panel keeps IFCLENGTHMEASURE');

    const ownerStep = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerStep), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // 3. A late-joining participant reconstructing from the room doc also exports IFCLENGTHMEASURE(45.),#31.
    const lateDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(lateDoc, participantUpdate);
    const { reconstructor, store: lateStore } = joiner(lateDoc, blobs, 'late');
    await reconstructor.reconstruct();
    const lateModel = [...lateStore.get().models.values()][0].ifcDataStore!;
    const lateSource = roomStepExportSource(lateModel, undefined, 'late');
    assert.ok(lateSource);
    const lateStep = new TextDecoder().decode(
      new StepExporter(lateSource.dataStore, lateSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(lateStep), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // 4. Outbound from owner: a plain numeric edit without explicit dataType mirrors IFCLENGTHMEASURE (not generic IfcReal) to the room doc.
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'Width', 48, PropertyValueType.Real);
    const mirrored = collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'Width');
    assert.equal(mirrored?.value, 48);
    assert.equal(mirrored?.type?.toUpperCase(), 'IFCLENGTHMEASURE', 'outbound mirror sends the effective measure dataType');
  });

  it('keeps mm when an older peer sends generic IfcReal/IfcInteger, and still drops mm on explicit IfcMassMeasure or IfcLabel', async () => {
    const { doc: seeded, ownerStore } = await seedRoom();

    // Simulate an older participant writing generic IfcReal directly into a forked Y.Doc.
    const olderPeerDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(olderPeerDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(olderPeerDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcReal', value: 45, source: 'manual' });
    const olderUpdate = roomYjs.encodeStateAsUpdate(olderPeerDoc);

    // Owner receives the older peer's generic IfcReal edit -> keeps mm and IFCLENGTHMEASURE.
    const owner = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(owner.doc, olderUpdate);
    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerWidth = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(ownerWidth?.value, 45);
    assert.equal(ownerWidth?.unit, 'mm', 'owner keeps mm against older peer generic IfcReal');
    assert.equal(ownerWidth?.dataType?.toUpperCase(), 'IFCLENGTHMEASURE');
    const ownerStep = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerStep), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // A participant who receives that older peer edit and exports STEP also keeps #31.
    const peer = await startPeer(seeded);
    roomYjs.applyUpdate(peer.doc, olderUpdate);
    const peerView = state().getMutationView(peer.modelId) ?? undefined;
    const peerSource = roomStepExportSource(peer.store, peerView, peer.modelId);
    assert.ok(peerSource);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(peerStep), /IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // Explicit measure-kind change (IfcMassMeasure) in the room still drops mm on owner and participant export.
    collab.setPropertyValue(olderPeerDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcMassMeasure', value: 5, source: 'manual' });
    const massUpdate = roomYjs.encodeStateAsUpdate(olderPeerDoc);
    const owner2 = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(owner2.doc, massUpdate);
    const owner2View = state().getMutationView(owner2.modelId)!;
    assert.equal(owner2View.getForEntity(owner2.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width')?.unit, undefined);
    const owner2Step = new TextDecoder().decode(
      new StepExporter(owner2.store, owner2View).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(owner2Step), /IFCMASSMEASURE\(5\.?\),\$\);/);
  });

  it('falls back to valueType without throwing on out-of-domain or text-subtype edits, and surfaces a notice if mirroring still fails (#14996 R2-1)', async () => {
    const { doc: seeded, ownerStore } = await seedRoom();
    const owner = await startPeer(seeded, ownerStore);

    // Out-of-domain edits on constrained measures (ratio 0.5 -> 50, positive length 5 -> -1) must not throw and must reach peers as IfcReal.
    assert.doesNotThrow(() => state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'Ratio', 50, PropertyValueType.Real));
    assert.doesNotThrow(() => state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'PosLen', -1, PropertyValueType.Real));
    // Text subtype change (IFCLABEL -> Identifier) must mirror IfcIdentifier, not keep IFCLABEL.
    assert.doesNotThrow(() => state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'TagCode', 'ID-1', PropertyValueType.Identifier));

    assert.deepEqual(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'Ratio'), { type: 'IfcReal', value: 50, source: 'manual' });
    assert.deepEqual(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'PosLen'), { type: 'IfcReal', value: -1, unit: 'mm', source: 'manual' });
    assert.deepEqual(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'TagCode'), { type: 'IfcIdentifier', value: 'ID-1', source: 'manual' });

    // If a direct mirrorPropertyEdit call still cannot be serialized, surface collabGeometryNotice instead of throwing.
    useViewerStore.setState({ collabGeometryNotice: null });
    assert.doesNotThrow(() => state().mirrorPropertyEdit(owner.modelId, owner.wallId, 'Pset_Custom', 'PosLen', -5, PropertyValueType.Real, 'IFCPOSITIVELENGTHMEASURE'));
    assert.ok(state().collabGeometryNotice, 'unsendable mirror surfaces a room notice');

    // Deliver the owner's edits to a second participant and verify they receive every value, the Identifier type, and matching STEP exports.
    const ownerStep = new TextDecoder().decode(
      new StepExporter(owner.store, state().getMutationView(owner.modelId) ?? undefined).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(ownerStep, 'Ratio'), /IFCRATIOMEASURE\(50\.?\),\$\);/);
    assert.match(propLine(ownerStep, 'PosLen'), /IFCLENGTHMEASURE\(-1\.?\),#31\);/);
    assert.match(propLine(ownerStep, 'TagCode'), /IFCIDENTIFIER\('ID-1'\),\$\);/);

    const ownerUpdate = roomYjs.encodeStateAsUpdate(owner.doc);
    const peer = await startPeer(seeded);
    roomYjs.applyUpdate(peer.doc, ownerUpdate);
    const peerView = state().getMutationView(peer.modelId)!;
    const peerProps = peerView.getForEntity(peer.wallId).flatMap((s) => s.properties);
    assert.equal(peerProps.find((p) => p.name === 'Ratio')?.value, 50);
    assert.equal(peerProps.find((p) => p.name === 'PosLen')?.value, -1);
    const peerTag = peerProps.find((p) => p.name === 'TagCode');
    assert.equal(peerTag?.value, 'ID-1');
    assert.equal(peerTag?.dataType?.toUpperCase(), 'IFCIDENTIFIER');
    const peerSource = roomStepExportSource(peer.store, peerView, peer.modelId);
    assert.ok(peerSource);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(peerStep, 'Ratio'), /IFCRATIOMEASURE\(50\.?\),\$\);/);
    assert.match(propLine(peerStep, 'PosLen'), /IFCLENGTHMEASURE\(-1\.?\),#31\);/);
    assert.match(propLine(peerStep, 'TagCode'), /IFCIDENTIFIER\('ID-1'\),\$\);/);
  });

  it('keeps #31 (mm) across owner and participant STEP exports when IFCREAL(45.),#31 is set to 48 (Integer) or IFCINTEGER(3),#31 is set to 3.5 (#14996 R3)', async () => {
    const { doc: seeded, ownerStore } = await seedRoom();

    // 1. Owner sets IFCREAL(45.),#31 to whole number 48 (Integer), IFCINTEGER(3),#31 to 3.5 (Real), and IFCLABEL('x') to 'y' (generic String).
    const owner = await startPeer(seeded, ownerStore);
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'PlainReal', 48, PropertyValueType.Integer);
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'PlainInt', 3.5, PropertyValueType.Real);
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'TagCode', 'y', PropertyValueType.String);

    assert.equal(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'PlainReal')?.type.toUpperCase(), 'IFCREAL');
    assert.equal(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'PlainInt')?.type.toUpperCase(), 'IFCREAL');
    assert.equal(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'TagCode')?.type.toUpperCase(), 'IFCLABEL');

    const ownerStep = new TextDecoder().decode(
      new StepExporter(owner.store, state().getMutationView(owner.modelId) ?? undefined).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(ownerStep, 'PlainReal'), /IFCREAL\(48\.?\),#31\);/);
    assert.match(propLine(ownerStep, 'PlainInt'), /IFCREAL\(3\.5\),#31\);/);

    // Connected participant receives the edits and exports STEP with #31 preserved on both.
    const ownerUpdate = roomYjs.encodeStateAsUpdate(owner.doc);
    const peer = await startPeer(seeded);
    roomYjs.applyUpdate(peer.doc, ownerUpdate);
    const peerSource = roomStepExportSource(peer.store, state().getMutationView(peer.modelId) ?? undefined, peer.modelId);
    assert.ok(peerSource);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(peerStep, 'PlainReal'), /IFCREAL\(48\.?\),#31\);/);
    assert.match(propLine(peerStep, 'PlainInt'), /IFCREAL\(3\.5\),#31\);/);

    // 2. Roles swapped: participant edits PlainReal -> 48 (Integer) and PlainInt -> 3.5 (Real); owner keeps mm in panel and #31 in STEP.
    const participant = await startPeer(seeded);
    state().setProperty(participant.modelId, participant.wallId, 'Pset_Custom', 'PlainReal', 48, PropertyValueType.Integer);
    state().setProperty(participant.modelId, participant.wallId, 'Pset_Custom', 'PlainInt', 3.5, PropertyValueType.Real);
    const peerUpdate = roomYjs.encodeStateAsUpdate(participant.doc);

    const owner2 = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(owner2.doc, peerUpdate);
    const owner2View = state().getMutationView(owner2.modelId)!;
    const props2 = owner2View.getForEntity(owner2.wallId).flatMap((s) => s.properties);
    assert.equal(props2.find((p) => p.name === 'PlainReal')?.unit, 'mm', 'owner panel keeps mm on PlainReal -> 48');
    assert.equal(props2.find((p) => p.name === 'PlainInt')?.unit, 'mm', 'owner panel keeps mm on PlainInt -> 3.5');
    const owner2Step = new TextDecoder().decode(
      new StepExporter(owner2.store, owner2View).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(owner2Step, 'PlainReal'), /#31\);/);
    assert.match(propLine(owner2Step, 'PlainInt'), /IFCREAL\(3\.5\),#31\);/);
  });

  it('keeps #31 (mm) when an unset file property with a unit (BlankLength) is filled through a shared room (#14996 R2-2)', async () => {
    const { doc: seeded, blobs, ownerStore } = await seedRoom();

    // Direction A: owner fills BlankLength ($, #31) with 45 -> late participant's STEP export keeps #31.
    const ownerA = await startPeer(seeded, ownerStore);
    state().setProperty(ownerA.modelId, ownerA.wallId, 'Pset_Custom', 'BlankLength', 45, PropertyValueType.Real);
    const updateA = roomYjs.encodeStateAsUpdate(ownerA.doc);
    const lateDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(lateDoc, updateA);
    const { reconstructor, store: lateStore } = joiner(lateDoc, blobs, 'late-blank');
    await reconstructor.reconstruct();
    const lateModel = [...lateStore.get().models.values()][0].ifcDataStore!;
    const lateSource = roomStepExportSource(lateModel, undefined, 'late-blank');
    assert.ok(lateSource);
    const lateStep = new TextDecoder().decode(
      new StepExporter(lateSource.dataStore, lateSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(lateStep, 'BlankLength'), /IFCREAL\(45\.?\),#31\);/);

    // Direction B: participant fills BlankLength with 45 -> owner keeps mm in panel and #31 in STEP export.
    const participant = await startPeer(seeded);
    state().setProperty(participant.modelId, participant.wallId, 'Pset_Custom', 'BlankLength', 45, PropertyValueType.Real);
    const updateB = roomYjs.encodeStateAsUpdate(participant.doc);
    const ownerB = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(ownerB.doc, updateB);
    const ownerBView = state().getMutationView(ownerB.modelId)!;
    const blank = ownerBView.getForEntity(ownerB.wallId).flatMap((s) => s.properties).find((p) => p.name === 'BlankLength');
    assert.equal(blank?.value, 45);
    assert.equal(blank?.unit, 'mm', 'owner panel keeps mm when participant fills BlankLength');
    const ownerBStep = new TextDecoder().decode(
      new StepExporter(ownerB.store, ownerBView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(ownerBStep, 'BlankLength'), /IFCREAL\(45\.?\),#31\);/);
  });

  it('preserves explicit IFCINTEGER and IFCREAL over IFCLENGTHMEASURE across owner, peer, and late-joiner round trips (#14996)', async () => {
    const { doc: seeded, blobs, ownerStore } = await seedRoom();

    for (const [explicitType, value, valueType, expectedPattern] of [
      ['IFCINTEGER', 5, PropertyValueType.Integer, /IFCINTEGER\(5\),\$\);/],
      ['IFCREAL', 5.5, PropertyValueType.Real, /IFCREAL\(5\.5\),\$\);/],
    ] as const) {
      // Direction A: participant chooses explicit IFCINTEGER / IFCREAL over Width (IFCLENGTHMEASURE(42.),#31).
      const participant = await startPeer(seeded);
      state().setProperty(participant.modelId, participant.wallId, 'Pset_Custom', 'Width', value, valueType, explicitType);
      const participantView = state().getMutationView(participant.modelId)!;
      const participantWidth = participantView.getForEntity(participant.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
      assert.equal(participantWidth?.unit, undefined, `participant panel drops mm on explicit ${explicitType}`);
      assert.equal(participantWidth?.dataType?.toUpperCase(), explicitType);

      const participantSource = roomStepExportSource(participant.store, participantView, participant.modelId);
      assert.ok(participantSource);
      const participantStep = new TextDecoder().decode(
        new StepExporter(participantSource.dataStore, participantSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(participantStep), expectedPattern);

      const participantUpdate = roomYjs.encodeStateAsUpdate(participant.doc);

      // Owner receives participant's explicit edit -> drops mm in panel and exports explicit type without #31.
      const owner = await startPeer(seeded, ownerStore);
      roomYjs.applyUpdate(owner.doc, participantUpdate);
      const ownerView = state().getMutationView(owner.modelId)!;
      const ownerWidth = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
      assert.equal(ownerWidth?.value, value);
      assert.equal(ownerWidth?.unit, undefined, `owner panel drops mm on peer explicit ${explicitType}`);
      assert.equal(ownerWidth?.dataType?.toUpperCase(), explicitType);
      const ownerStep = new TextDecoder().decode(
        new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(ownerStep), expectedPattern);

      // Late-joining participant reconstructing from the room doc also exports explicit type without #31.
      const lateDocA: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(lateDocA, participantUpdate);
      const { reconstructor: recA, store: lateStoreA } = joiner(lateDocA, blobs, `late-a-${explicitType}`);
      await recA.reconstruct();
      const lateModelA = [...lateStoreA.get().models.values()][0].ifcDataStore!;
      const lateSourceA = roomStepExportSource(lateModelA, undefined, `late-a-${explicitType}`);
      assert.ok(lateSourceA);
      const lateStepA = new TextDecoder().decode(
        new StepExporter(lateSourceA.dataStore, lateSourceA.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(lateStepA), expectedPattern);

      // Direction B: owner chooses explicit IFCINTEGER / IFCREAL -> connected participant and late joiner drop mm and export explicit type.
      const ownerB = await startPeer(seeded, ownerStore);
      state().setProperty(ownerB.modelId, ownerB.wallId, 'Pset_Custom', 'Width', value, valueType, explicitType);
      const ownerBStep = new TextDecoder().decode(
        new StepExporter(ownerB.store, state().getMutationView(ownerB.modelId) ?? undefined).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(ownerBStep), expectedPattern);

      const ownerUpdate = roomYjs.encodeStateAsUpdate(ownerB.doc);
      const peer = await startPeer(seeded);
      roomYjs.applyUpdate(peer.doc, ownerUpdate);
      const peerView = state().getMutationView(peer.modelId)!;
      const peerWidth = peerView.getForEntity(peer.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
      assert.equal(peerWidth?.value, value);
      assert.equal(peerWidth?.unit, undefined, `connected peer panel drops mm on owner explicit ${explicitType}`);
      assert.equal(peerWidth?.dataType?.toUpperCase(), explicitType);
      const peerSource = roomStepExportSource(peer.store, peerView, peer.modelId);
      assert.ok(peerSource);
      const peerStep = new TextDecoder().decode(
        new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(peerStep), expectedPattern);

      const lateDocB: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(lateDocB, ownerUpdate);
      const { reconstructor: recB, store: lateStoreB } = joiner(lateDocB, blobs, `late-b-${explicitType}`);
      await recB.reconstruct();
      const lateModelB = [...lateStoreB.get().models.values()][0].ifcDataStore!;
      const lateSourceB = roomStepExportSource(lateModelB, undefined, `late-b-${explicitType}`);
      assert.ok(lateSourceB);
      const lateStepB = new TextDecoder().decode(
        new StepExporter(lateSourceB.dataStore, lateSourceB.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(lateStepB), expectedPattern);
    }
  });

  it('keeps explicit generic numeric type across follow-up plain edits by a reconstructed participant, owner, and late joiner', async () => {
    const { doc: seeded, blobs, ownerStore } = await seedRoom();

    for (const [explicitType, firstVal, firstType, nextVal, nextType, expectedPattern] of [
      ['IFCINTEGER', 5, PropertyValueType.Integer, 6, PropertyValueType.Integer, /IFCINTEGER\(6\),\$\);/],
      ['IFCINTEGER', 5, PropertyValueType.Integer, 5.5, PropertyValueType.Real, /IFCREAL\(5\.5\),\$\);/],
      ['IFCREAL', 5.5, PropertyValueType.Real, 6, PropertyValueType.Integer, /IFCREAL\(6\.?\),\$\);/],
      ['IFCREAL', 5.5, PropertyValueType.Real, 6.5, PropertyValueType.Real, /IFCREAL\(6\.5\),\$\);/],
    ] as const) {
      // 1. Owner explicitly changes Width (IFCLENGTHMEASURE(42.),#31) to IFCINTEGER / IFCREAL.
      const owner = await startPeer(seeded, ownerStore);
      state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'Width', firstVal, firstType, explicitType);
      const afterExplicit = roomYjs.encodeStateAsUpdate(owner.doc);

      // 2. A participant joins/reconstructs from the doc holding that explicit edit, then makes a plain follow-up edit.
      const afterExplicitDoc: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(afterExplicitDoc, afterExplicit);
      const participant = await startPeer(afterExplicitDoc);
      state().setProperty(participant.modelId, participant.wallId, 'Pset_Custom', 'Width', nextVal, nextType);

      const wire = collab.getPropertyValue(participant.doc, path(WALL), 'Pset_Custom', 'Width');
      assert.equal(wire?.source, 'manual:explicit', `follow-up plain edit preserves manual:explicit (${explicitType} -> ${nextVal})`);

      const participantSource = roomStepExportSource(participant.store, state().getMutationView(participant.modelId) ?? undefined, participant.modelId);
      assert.ok(participantSource);
      const participantStep = new TextDecoder().decode(
        new StepExporter(participantSource.dataStore, participantSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(participantStep), expectedPattern);

      // 3. Owner and late joiner agree with the participant's STEP export.
      const followUpUpdate = roomYjs.encodeStateAsUpdate(participant.doc);
      const ownerAfter = await startPeer(seeded, ownerStore);
      roomYjs.applyUpdate(ownerAfter.doc, afterExplicit);
      roomYjs.applyUpdate(ownerAfter.doc, followUpUpdate);
      const ownerAfterStep = new TextDecoder().decode(
        new StepExporter(ownerAfter.store, state().getMutationView(ownerAfter.modelId) ?? undefined).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(ownerAfterStep), expectedPattern);

      const lateDoc: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(lateDoc, followUpUpdate);
      const { reconstructor, store: lateStore } = joiner(lateDoc, blobs, `late-followup-${explicitType}-${nextVal}`);
      await reconstructor.reconstruct();
      const lateModel = [...lateStore.get().models.values()][0].ifcDataStore!;
      const lateSource = roomStepExportSource(lateModel, undefined, `late-followup-${explicitType}-${nextVal}`);
      assert.ok(lateSource);
      const lateStep = new TextDecoder().decode(
        new StepExporter(lateSource.dataStore, lateSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
      );
      assert.match(widthLine(lateStep), expectedPattern);
    }

    // Also preserve explicitness when a reconstructed base carries a generic numeric type without a wire source field,
    // without promoting an implicit out-of-domain fallback (`source: 'manual'`) to explicit.
    const docNoSource: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(docNoSource, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(docNoSource, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcInteger', value: 5 });
    collab.setPropertyValue(docNoSource, path(WALL), 'Pset_Custom', 'PosLen', { type: 'IfcReal', value: -1, unit: 'mm', source: 'manual' });
    const peer = await startPeer(docNoSource);
    state().setProperty(peer.modelId, peer.wallId, 'Pset_Custom', 'Width', 6, PropertyValueType.Integer);
    state().setProperty(peer.modelId, peer.wallId, 'Pset_Custom', 'PosLen', -2, PropertyValueType.Real);

    assert.equal(collab.getPropertyValue(peer.doc, path(WALL), 'Pset_Custom', 'Width')?.source, 'manual:explicit');
    assert.equal(collab.getPropertyValue(peer.doc, path(WALL), 'Pset_Custom', 'PosLen')?.source, 'manual');
    const peerSource = roomStepExportSource(peer.store, state().getMutationView(peer.modelId) ?? undefined, peer.modelId);
    assert.ok(peerSource);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(peerStep), /IFCINTEGER\(6\),\$\);/);
    assert.match(propLine(peerStep, 'PosLen'), /IFCLENGTHMEASURE\(-2\.?\),#31\);/);
  });

  it('keeps an explicit unit matching own.unit when an explicit type change switches measure kind across live view and STEP export', async () => {
    const { doc: seeded, blobs, ownerStore } = await seedRoom();

    // Case A: no prior session unit edit (`named = false`).
    const peerDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(peerDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcReal', value: 5, unit: 'mm', source: 'manual:explicit' });
    const explicitWithUnit = roomYjs.encodeStateAsUpdate(peerDoc);

    const owner = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(owner.doc, explicitWithUnit);
    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerWidth = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(ownerWidth?.value, 5);
    assert.equal(ownerWidth?.dataType?.toUpperCase(), 'IFCREAL');
    assert.equal(ownerWidth?.unit, 'mm', 'owner panel keeps explicit mm across IFCLENGTHMEASURE -> IFCREAL');
    const ownerStep = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerStep), /IFCREAL\(5\.?\),#31\);/);

    // Case B: prior unit edit in the session (`named = true`) followed by explicit type change carrying source unit `mm`.
    const priorUnitDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(priorUnitDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(priorUnitDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcLengthMeasure', value: 43, unit: 'm', source: 'manual' });
    const priorUnitUpdate = roomYjs.encodeStateAsUpdate(priorUnitDoc);
    collab.setPropertyValue(priorUnitDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcReal', value: 5, unit: 'mm', source: 'manual:explicit' });
    const afterPriorUpdate = roomYjs.encodeStateAsUpdate(priorUnitDoc);

    const peer = await startPeer(seeded);
    roomYjs.applyUpdate(peer.doc, priorUnitUpdate);
    roomYjs.applyUpdate(peer.doc, afterPriorUpdate);
    const peerView = state().getMutationView(peer.modelId)!;
    assert.equal(peerView.getForEntity(peer.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width')?.unit, 'mm');
    const peerSource = roomStepExportSource(peer.store, peerView, peer.modelId);
    assert.ok(peerSource);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(peerStep), /IFCREAL\(5\.?\),#31\);/);

    // Late joiner reconstructing from the doc also keeps #31 on STEP export.
    const lateDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(lateDoc, explicitWithUnit);
    const { reconstructor, store: lateStore } = joiner(lateDoc, blobs, 'late-explicit-same-unit');
    await reconstructor.reconstruct();
    const lateModel = [...lateStore.get().models.values()][0].ifcDataStore!;
    const lateSource = roomStepExportSource(lateModel, undefined, 'late-explicit-same-unit');
    assert.ok(lateSource);
    const lateStep = new TextDecoder().decode(
      new StepExporter(lateSource.dataStore, lateSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(lateStep), /IFCREAL\(5\.?\),#31\);/);
  });

  it('validates room property units against the resolved effective measure rather than raw incoming IfcReal', async () => {
    const velocityStep = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('room-unit-measure.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
      '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
      "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
      '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#11=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);',
      '#9=IFCUNITASSIGNMENT((#8,#11));',
      '#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      '#20=IFCLOCALPLACEMENT($,#6);',
      `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
      `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
      "#60=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Custom',$,(#61,#69));",
      "#61=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);",
      "#69=IFCPROPERTYSINGLEVALUE('Speed',$,IFCLINEARVELOCITYMEASURE(2.),$);",
      "#62=IFCRELDEFINESBYPROPERTIES('0reldef000000000000000',$,$,$,(#50),#60);",
      "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
      "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    const customStore = await parse(velocityStep);
    const seeded: RoomDoc = collab.createCollabDoc();
    const blobs = await collab.createIndexedDbBlobStore();
    registerStoreSlot(customStore, SLOT);
    await ownerShare(seeded, blobs, [{
      modelId: 'owner', name: 'room-unit-measure.ifc', store: customStore, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'room-unit-measure.ifc', portableStepSource: new TextEncoder().encode(velocityStep),
    }], new Map([['owner', SLOT]]));

    // Simulate an older peer sending generic IfcReal with:
    // - incompatible mass unit 'kg' on Length property 'Width' (must be rejected/omitted, never applied as kg),
    // - valid project derived unit 'm/s' on LinearVelocity property 'Speed' (must be accepted and written as 3.).
    const olderPeerDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(olderPeerDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(olderPeerDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcReal', value: 45, unit: 'kg', source: 'manual' });
    collab.setPropertyValue(olderPeerDoc, path(WALL), 'Pset_Custom', 'Speed', { type: 'IfcReal', value: 3, unit: 'm/s', source: 'manual' });
    const olderUpdate = roomYjs.encodeStateAsUpdate(olderPeerDoc);

    // 1. Late joiner owner-snapshot reconciliation (`room-step-owner-properties.ts`):
    const lateDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(lateDoc, olderUpdate);
    const { reconstructor, store: lateStore } = joiner(lateDoc, blobs, 'late-effective-measure');
    await reconstructor.reconstruct();
    const lateModel = [...lateStore.get().models.values()][0].ifcDataStore!;
    const lateSource = roomStepExportSource(lateModel, undefined, 'late-effective-measure');
    assert.ok(lateSource);
    assert.ok(
      lateSource.omittedProperties?.some((entry) => entry.includes('Pset_Custom.Width') && entry.includes('unit cannot be written to STEP')),
      `Width with incompatible kg unit must be omitted, got: ${JSON.stringify(lateSource.omittedProperties)}`,
    );
    assert.ok(
      !lateSource.omittedProperties?.some((entry) => entry.includes('Pset_Custom.Speed')),
      `Speed with valid project unit m/s must not be omitted, got: ${JSON.stringify(lateSource.omittedProperties)}`,
    );
    const lateStep = new TextDecoder().decode(
      new StepExporter(lateSource.dataStore, lateSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(lateStep), /IFCLENGTHMEASURE\(42\.?\),#31\);/);
    assert.match(propLine(lateStep, 'Speed'), /IFCLINEARVELOCITYMEASURE\(3\.?\),\$\);/);

    // 2. Live connected owner receiving the same edits (`remote-create-data.ts`):
    const owner = await startPeer(seeded, customStore);
    roomYjs.applyUpdate(owner.doc, olderUpdate);
    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerProps = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties);
    const ownerWidth = ownerProps.find((p) => p.name === 'Width');
    const ownerSpeed = ownerProps.find((p) => p.name === 'Speed');
    assert.equal(ownerWidth?.value, 42, 'live owner rejects incompatible kg on IFCLENGTHMEASURE');
    assert.equal(ownerWidth?.unit, 'mm', 'live owner keeps original mm on rejected edit');
    assert.equal(ownerSpeed?.value, 3, 'live owner accepts valid project unit m/s on IFCLINEARVELOCITYMEASURE');
    assert.equal(ownerSpeed?.dataType?.toUpperCase(), 'IFCLINEARVELOCITYMEASURE');

    // 3. Receiving explicit IFCMASSMEASURE + kg and then legacy manual IfcReal + kg keeps live view and STEP export on mass + kg.
    const massThenLegacyDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(massThenLegacyDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(massThenLegacyDoc, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcMassMeasure', value: 5, unit: 'kg', source: 'manual:explicit' });
    const massUpdate = roomYjs.encodeStateAsUpdate(massThenLegacyDoc);
    // #15790: an old client writes directly, without the current declaration helper.
    const sets = collab.getEntity(massThenLegacyDoc, path(WALL))!.get('psets') as Map<string, Map<string, unknown>>;
    sets.get('Pset_Custom')!.set('Width', { type: 'IfcReal', value: 7, unit: 'kg', source: 'manual' });
    const legacyMassUpdate = roomYjs.encodeStateAsUpdate(massThenLegacyDoc);

    const ownerMass = await startPeer(seeded, customStore);
    roomYjs.applyUpdate(ownerMass.doc, massUpdate);
    const ownerMassView = state().getMutationView(ownerMass.modelId)!;
    assert.equal(ownerMassView.getPropertyMutation(ownerMass.wallId, 'Pset_Custom', 'Width')?.value, 5,
      'the explicit mass edit reaches the owner before the legacy overwrite');
    roomYjs.applyUpdate(ownerMass.doc, legacyMassUpdate);
    const ownerMassWidth = ownerMassView.getForEntity(ownerMass.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(ownerMassWidth?.value, 7);
    assert.equal(ownerMassWidth?.dataType?.toUpperCase(), 'IFCMASSMEASURE', 'live owner retains IFCMASSMEASURE on legacy IfcReal + kg');
    assert.equal(ownerMassWidth?.unit, 'kg', 'live owner retains kg on legacy IfcReal + kg');
    const ownerMassStep = new TextDecoder().decode(
      new StepExporter(ownerMass.store, ownerMassView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerMassStep), /IFCMASSMEASURE\(7\.?\),#11\);/);

    const peerMass = await startPeer(seeded);
    roomYjs.applyUpdate(peerMass.doc, massUpdate);
    roomYjs.applyUpdate(peerMass.doc, legacyMassUpdate);
    const peerMassView = state().getMutationView(peerMass.modelId)!;
    const peerMassWidth = peerMassView.getForEntity(peerMass.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(peerMassWidth?.value, 7);
    assert.equal(peerMassWidth?.dataType?.toUpperCase(), 'IFCMASSMEASURE', 'live peer retains IFCMASSMEASURE on legacy IfcReal + kg');
    assert.equal(peerMassWidth?.unit, 'kg');
    const peerMassSource = roomStepExportSource(peerMass.store, peerMassView, peerMass.modelId);
    assert.ok(peerMassSource);
    assert.deepEqual(peerMassSource.omittedProperties, []);
    const peerMassStep = new TextDecoder().decode(
      new StepExporter(peerMassSource.dataStore, peerMassSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(peerMassStep), /IFCMASSMEASURE\(7\.?\),#11\);/);

    const lateMass = await startPeer(massThenLegacyDoc);
    const recovered = roomStepExportSource(lateMass.store, undefined, lateMass.modelId);
    assert.ok(recovered);
    assert.deepEqual(recovered.omittedProperties, []);
    const exported = new StepExporter(recovered.dataStore, recovered.mutationView)
      .export({ schema: 'IFC4', applyMutations: true, preserveSource: true });
    assert.match(widthLine(new TextDecoder().decode(exported.content)), /IFCMASSMEASURE\(7\.?\),#11\);/);
    assert.deepEqual(collab.getPropertyValue(lateMass.doc, path(WALL), 'Pset_Custom', 'Width'), {
      type: 'IfcMassMeasure', value: 7, unit: 'kg', source: 'manual:explicit',
    });
  });

  it('#15790 preserves the file and omission when numeric replay inherits a rejected mass unit', async () => {
    const { doc } = await seedRoom();
    collab.setPropertyValue(doc, path(WALL), 'Pset_Custom', 'Width',
      { type: 'IfcMassMeasure', value: 5, unit: 'mm', source: 'manual:explicit' });
    const peer = await startPeer(doc);
    const local = new MutablePropertyView(peer.store.properties ?? null, peer.modelId);
    local.setProperty(peer.wallId, 'Pset_Custom', 'Width', 8, PropertyValueType.Real);
    const source = roomStepExportSource(peer.store, local, peer.modelId);
    assert.ok(source);
    assert.ok(source.omittedProperties?.some(row => row.includes('Pset_Custom.Width') && row.includes('unit cannot be written')));
    const exported = new StepExporter(source.dataStore, source.mutationView)
      .export({ schema: 'IFC4', applyMutations: true, preserveSource: true });
    assert.match(widthLine(new TextDecoder().decode(exported.content)), /IFCLENGTHMEASURE\(42\.?\),#31\);/);
  });

  it('keeps explicit declaration and explicit unit across same-session plain follow-ups on owner, connected peer, and reconstructed peer replay', async () => {
    const { doc: seeded, blobs, ownerStore } = await seedRoom();

    // 1. Same-session owner (no rejoin): IFCLENGTHMEASURE(42.),#31 -> explicit IFCINTEGER(5) -> plain Integer 6 -> plain Real 5.5.
    const owner = await startPeer(seeded, ownerStore);
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'Width', 5, PropertyValueType.Integer, 'IFCINTEGER');
    const afterExplicitInt = roomYjs.encodeStateAsUpdate(owner.doc);
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'Width', 6, PropertyValueType.Integer);

    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerWidthInt = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(ownerWidthInt?.value, 6);
    assert.equal(ownerWidthInt?.dataType?.toUpperCase(), 'IFCINTEGER', 'same-session owner keeps IFCINTEGER on plain follow-up');
    assert.equal(ownerWidthInt?.unit, undefined);
    assert.equal(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'Width')?.source, 'manual:explicit');
    const ownerStepInt = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerStepInt), /IFCINTEGER\(6\),\$\);/);

    // Plain decimal follow-up (5.5) on the same owner relaxes IFCINTEGER -> IFCREAL without reverting to IFCLENGTHMEASURE.
    state().setProperty(owner.modelId, owner.wallId, 'Pset_Custom', 'Width', 5.5, PropertyValueType.Real);
    assert.equal(collab.getPropertyValue(owner.doc, path(WALL), 'Pset_Custom', 'Width')?.source, 'manual:explicit');
    const ownerStepReal = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerStepReal), /IFCREAL\(5\.5\),\$\);/);

    // 2. Already-connected participant (before reconstruct): receives explicit IFCINTEGER(5), then makes plain follow-up Integer 6.
    const connectedPeer = await startPeer(seeded);
    roomYjs.applyUpdate(connectedPeer.doc, afterExplicitInt);
    state().setProperty(connectedPeer.modelId, connectedPeer.wallId, 'Pset_Custom', 'Width', 6, PropertyValueType.Integer);
    assert.equal(collab.getPropertyValue(connectedPeer.doc, path(WALL), 'Pset_Custom', 'Width')?.source, 'manual:explicit');
    const connectedView = state().getMutationView(connectedPeer.modelId)!;
    const connectedWidth = connectedView.getForEntity(connectedPeer.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(connectedWidth?.dataType?.toUpperCase(), 'IFCINTEGER', 'connected peer keeps IFCINTEGER on plain follow-up');
    assert.equal(connectedWidth?.unit, undefined);
    const connectedSource = roomStepExportSource(connectedPeer.store, connectedView, connectedPeer.modelId);
    assert.ok(connectedSource);
    const connectedStep = new TextDecoder().decode(
      new StepExporter(connectedSource.dataStore, connectedSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(connectedStep), /IFCINTEGER\(6\),\$\);/);

    // 3. Reconstructed participant replay: explicit IFCREAL(5) + mm -> plain follow-up 6.5 keeps #31 on participant and late joiner.
    const docRealMm: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(docRealMm, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(docRealMm, path(WALL), 'Pset_Custom', 'Width', { type: 'IfcReal', value: 5, unit: 'mm', source: 'manual:explicit' });

    const reconstructedPeer = await startPeer(docRealMm);
    state().setProperty(reconstructedPeer.modelId, reconstructedPeer.wallId, 'Pset_Custom', 'Width', 6.5, PropertyValueType.Real);
    assert.deepEqual(collab.getPropertyValue(reconstructedPeer.doc, path(WALL), 'Pset_Custom', 'Width'), {
      type: 'IfcReal', value: 6.5, unit: 'mm', source: 'manual:explicit',
    });
    const recPeerSource = roomStepExportSource(
      reconstructedPeer.store,
      state().getMutationView(reconstructedPeer.modelId) ?? undefined,
      reconstructedPeer.modelId,
    );
    assert.ok(recPeerSource);
    const recPeerStep = new TextDecoder().decode(
      new StepExporter(recPeerSource.dataStore, recPeerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(recPeerStep), /IFCREAL\(6\.5\),#31\);/);

    const lateDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(lateDoc, roomYjs.encodeStateAsUpdate(reconstructedPeer.doc));
    const { reconstructor, store: lateStore } = joiner(lateDoc, blobs, 'late-explicit-real-mm-followup');
    await reconstructor.reconstruct();
    const lateModel = [...lateStore.get().models.values()][0].ifcDataStore!;
    const lateSource = roomStepExportSource(lateModel, undefined, 'late-explicit-real-mm-followup');
    assert.ok(lateSource);
    const lateStep = new TextDecoder().decode(
      new StepExporter(lateSource.dataStore, lateSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(lateStep), /IFCREAL\(6\.5\),#31\);/);
  });

  it('keeps explicit IFCREAL and mm through a late edit under the old set name and journal replay (#15089, #15790)', async () => {
    const { doc, ownerStore } = await seedRoom();
    const owner = await startPeer(doc, ownerStore);
    const live = state().getMutationView(owner.modelId)!;
    live.setAttribute(60, 'Name', 'Renamed');

    // The sender still knows Pset_Custom. Its explicit declaration overrides the
    // file's IFCLENGTHMEASURE, even when the next wire value is a plain integer.
    collab.setPropertyValue(doc, path(WALL), 'Pset_Custom', 'Width', {
      type: 'IfcReal', value: 5, unit: 'mm', source: 'manual:explicit',
    });
    roomYjs.applyUpdate(owner.doc, roomYjs.encodeStateAsUpdate(doc));
    const checkWidth = (view: MutablePropertyView, value: number) => {
      const sets = view.getForEntity(owner.wallId);
      assert.equal(sets.some(set => set.name === 'Pset_Custom'), false);
      const widths = sets.filter(set => set.name === 'Renamed')
        .flatMap(set => set.properties.filter(prop => prop.name === 'Width'));
      assert.equal(widths.length, 1);
      assert.equal(widths[0].value, value);
      assert.equal(widths[0].dataType?.toUpperCase(), 'IFCREAL');
      assert.equal(widths[0].unit, 'mm');
    };
    checkWidth(live, 5);
    collab.setPropertyValue(doc, path(WALL), 'Pset_Custom', 'Width', {
      type: 'IfcInteger', value: 7, unit: 'mm', source: 'manual',
    });
    roomYjs.applyUpdate(owner.doc, roomYjs.encodeStateAsUpdate(doc));

    const fresh = await parse(STEP);
    const replay = createModelMutationView(fresh, owner.modelId);
    replay.importMutations(live.exportMutations());
    for (const [store, view] of [[ownerStore, live], [fresh, replay]] as const) {
      checkWidth(view, 7);
      const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true });
      const text = new TextDecoder().decode(exported.content);
      assert.match(widthLine(text), /IFCREAL\(7\.?\),#31\);/);
      const sets = extractPropertiesOnDemand(await parse(text), owner.wallId);
      assert.deepEqual(sets.map(set => set.name), ['Renamed']);
      assert.equal(sets[0].properties.find(prop => prop.name === 'Width')?.value, 7);
    }
  });

  it('preserves inherited explicit generic declaration provenance during connected participant STEP replay', async () => {
    const { doc: seeded, ownerStore } = await seedRoom();

    // Two separate updates: manual:explicit IfcReal 5 mm, then legacy manual IfcInteger 7 mm.
    const updatesDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(updatesDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(updatesDoc, path(WALL), 'Pset_Custom', 'Width', {
      type: 'IfcReal', value: 5, unit: 'mm', source: 'manual:explicit',
    });
    const explicitRealUpdate = roomYjs.encodeStateAsUpdate(updatesDoc);
    collab.setPropertyValue(updatesDoc, path(WALL), 'Pset_Custom', 'Width', {
      type: 'IfcInteger', value: 7, unit: 'mm', source: 'manual',
    });
    const legacyIntUpdate = roomYjs.encodeStateAsUpdate(updatesDoc);

    // Connected participant receives both updates in order: live view and STEP export both stay IFCREAL(7.),#31.
    const connectedPeer = await startPeer(seeded);
    roomYjs.applyUpdate(connectedPeer.doc, explicitRealUpdate);
    roomYjs.applyUpdate(connectedPeer.doc, legacyIntUpdate);
    const peerView = state().getMutationView(connectedPeer.modelId)!;
    const peerWidth = peerView.getForEntity(connectedPeer.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(peerWidth?.value, 7);
    assert.equal(peerWidth?.dataType?.toUpperCase(), 'IFCREAL', 'connected peer live row keeps IFCREAL');
    assert.equal(peerWidth?.unit, 'mm', 'connected peer live row keeps mm');
    const peerSource = roomStepExportSource(connectedPeer.store, peerView, connectedPeer.modelId);
    assert.ok(peerSource);
    assert.deepEqual(peerSource.omittedProperties, []);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(peerStep), /IFCREAL\(7\.?\),#31\);/);

    // Connected owner receiving the same two updates also stays IFCREAL(7.),#31 on live view and STEP export.
    const owner = await startPeer(seeded, ownerStore);
    roomYjs.applyUpdate(owner.doc, explicitRealUpdate);
    roomYjs.applyUpdate(owner.doc, legacyIntUpdate);
    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerWidth = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    assert.equal(ownerWidth?.value, 7);
    assert.equal(ownerWidth?.dataType?.toUpperCase(), 'IFCREAL', 'connected owner live row keeps IFCREAL');
    assert.equal(ownerWidth?.unit, 'mm');
    const ownerStep = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(ownerStep), /IFCREAL\(7\.?\),#31\);/);

    // Control: two implicit manual updates (IfcReal 5 mm, then IfcInteger 7 mm) still stay IFCLENGTHMEASURE(7.),#31.
    const implicitDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(implicitDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(implicitDoc, path(WALL), 'Pset_Custom', 'Width', {
      type: 'IfcReal', value: 5, unit: 'mm', source: 'manual',
    });
    const implicitRealUpdate = roomYjs.encodeStateAsUpdate(implicitDoc);
    collab.setPropertyValue(implicitDoc, path(WALL), 'Pset_Custom', 'Width', {
      type: 'IfcInteger', value: 7, unit: 'mm', source: 'manual',
    });
    const implicitIntUpdate = roomYjs.encodeStateAsUpdate(implicitDoc);

    const implicitPeer = await startPeer(seeded);
    roomYjs.applyUpdate(implicitPeer.doc, implicitRealUpdate);
    roomYjs.applyUpdate(implicitPeer.doc, implicitIntUpdate);
    const implicitView = state().getMutationView(implicitPeer.modelId)!;
    const implicitSource = roomStepExportSource(implicitPeer.store, implicitView, implicitPeer.modelId);
    assert.ok(implicitSource);
    const implicitStep = new TextDecoder().decode(
      new StepExporter(implicitSource.dataStore, implicitSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(widthLine(implicitStep), /IFCLENGTHMEASURE\(7\.?\),#31\);/);
  });

  it('keeps an existing authored unit on a dimensionless ratio property across live peer/owner edits while still rejecting new incompatible units', async () => {
    const ratioUnitStep = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('room-ratio-unit.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
      '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
      "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
      '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#11=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);',
      '#9=IFCUNITASSIGNMENT((#8,#11));',
      '#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      '#20=IFCLOCALPLACEMENT($,#6);',
      `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
      `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
      "#60=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Custom',$,(#63));",
      "#63=IFCPROPERTYSINGLEVALUE('RatioU',$,IFCNORMALISEDRATIOMEASURE(0.5),#31);",
      "#62=IFCRELDEFINESBYPROPERTIES('0reldef000000000000000',$,$,$,(#50),#60);",
      "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
      "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');

    const customStore = await parse(ratioUnitStep);
    const seeded: RoomDoc = collab.createCollabDoc();
    const blobs = await collab.createIndexedDbBlobStore();
    registerStoreSlot(customStore, SLOT);
    await ownerShare(seeded, blobs, [{
      modelId: 'owner', name: 'room-ratio-unit.ifc', store: customStore, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'room-ratio-unit.ifc', portableStepSource: new TextEncoder().encode(ratioUnitStep),
    }], new Map([['owner', SLOT]]));

    // 1. Peer edits RatioU in-domain (0.25) and then out-of-domain (48): live owner accepts both without dropping #31.
    const peer = await startPeer(seeded);
    state().setProperty(peer.modelId, peer.wallId, 'Pset_Custom', 'RatioU', 0.25, PropertyValueType.Real);
    const inDomainUpdate = roomYjs.encodeStateAsUpdate(peer.doc);
    state().setProperty(peer.modelId, peer.wallId, 'Pset_Custom', 'RatioU', 48, PropertyValueType.Integer);
    const outOfDomainUpdate = roomYjs.encodeStateAsUpdate(peer.doc);

    const owner = await startPeer(seeded, customStore);
    roomYjs.applyUpdate(owner.doc, inDomainUpdate);
    const ownerView = state().getMutationView(owner.modelId)!;
    const ownerInDomain = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'RatioU');
    assert.equal(ownerInDomain?.value, 0.25, 'live owner accepts in-domain edit keeping authored #31 on RatioU');
    assert.equal(ownerInDomain?.unit, 'mm');
    const ownerInDomainStep = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(ownerInDomainStep, 'RatioU'), /IFCNORMALISEDRATIOMEASURE\(0\.25\),#31\);/);

    roomYjs.applyUpdate(owner.doc, outOfDomainUpdate);
    const ownerOutOfDomain = ownerView.getForEntity(owner.wallId).flatMap((s) => s.properties).find((p) => p.name === 'RatioU');
    assert.equal(ownerOutOfDomain?.value, 48, 'live owner accepts out-of-domain edit keeping authored #31 on RatioU');
    assert.equal(ownerOutOfDomain?.unit, 'mm');
    const ownerOutOfDomainStep = new TextDecoder().decode(
      new StepExporter(owner.store, ownerView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(ownerOutOfDomainStep, 'RatioU'), /IFCRATIOMEASURE\(48\.?\),#31\);/);

    // 2. Owner edits RatioU to 3.5 -> connected participant live view and STEP export both accept and preserve #31.
    const ownerSender = await startPeer(seeded, customStore);
    state().setProperty(ownerSender.modelId, ownerSender.wallId, 'Pset_Custom', 'RatioU', 3.5, PropertyValueType.Real);
    const ownerDecimalUpdate = roomYjs.encodeStateAsUpdate(ownerSender.doc);

    const connectedPeer = await startPeer(seeded);
    roomYjs.applyUpdate(connectedPeer.doc, ownerDecimalUpdate);
    const peerView = state().getMutationView(connectedPeer.modelId)!;
    const peerRatio = peerView.getForEntity(connectedPeer.wallId).flatMap((s) => s.properties).find((p) => p.name === 'RatioU');
    assert.equal(peerRatio?.value, 3.5, 'live peer accepts owner decimal edit keeping authored #31 on RatioU');
    assert.equal(peerRatio?.unit, 'mm');
    const peerSource = roomStepExportSource(connectedPeer.store, peerView, connectedPeer.modelId);
    assert.ok(peerSource);
    assert.deepEqual(peerSource.omittedProperties, []);
    const peerStep = new TextDecoder().decode(
      new StepExporter(peerSource.dataStore, peerSource.mutationView).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content,
    );
    assert.match(propLine(peerStep, 'RatioU'), /IFCRATIOMEASURE\(3\.5\),#31\);/);

    // 3. Control: naming a different incompatible unit ('kg') on RatioU is still rejected live and omitted on STEP export.
    const badUnitDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(badUnitDoc, roomYjs.encodeStateAsUpdate(seeded));
    collab.setPropertyValue(badUnitDoc, path(WALL), 'Pset_Custom', 'RatioU', {
      type: 'IfcInteger', value: 10, unit: 'kg', source: 'manual',
    });
    const badUnitUpdate = roomYjs.encodeStateAsUpdate(badUnitDoc);

    const ownerBad = await startPeer(seeded, customStore);
    roomYjs.applyUpdate(ownerBad.doc, badUnitUpdate);
    const ownerBadView = state().getMutationView(ownerBad.modelId)!;
    const ownerBadRatio = ownerBadView.getForEntity(ownerBad.wallId).flatMap((s) => s.properties).find((p) => p.name === 'RatioU');
    assert.equal(ownerBadRatio?.value, 0.5, 'live owner still rejects a new incompatible kg unit on RatioU');
    assert.equal(ownerBadRatio?.unit, 'mm');

    const lateBadDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(lateBadDoc, badUnitUpdate);
    const { reconstructor, store: lateBadStore } = joiner(lateBadDoc, blobs, 'late-ratio-bad-unit');
    await reconstructor.reconstruct();
    const lateBadModel = [...lateBadStore.get().models.values()][0].ifcDataStore!;
    const lateBadSource = roomStepExportSource(lateBadModel, undefined, 'late-ratio-bad-unit');
    assert.ok(lateBadSource);
    assert.ok(
      lateBadSource.omittedProperties?.some((entry) => entry.includes('Pset_Custom.RatioU') && entry.includes('unit cannot be written to STEP')),
      `RatioU with new incompatible kg unit must be omitted, got: ${JSON.stringify(lateBadSource.omittedProperties)}`,
    );
  });
});
