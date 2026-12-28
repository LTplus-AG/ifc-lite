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
import { StepExporter } from '@ifc-lite/export';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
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
});
