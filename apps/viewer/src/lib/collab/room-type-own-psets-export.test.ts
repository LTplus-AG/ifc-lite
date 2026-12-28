/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15360 Commit 2 (L3 Must fix 2): shared rooms seeded before this change
 * never stored `IfcTypeObject.HasPropertySets` in the Yjs doc. Exporting such
 * a legacy room with the new reader must keep the type's own sets (and never
 * crash on read-only predefined sets like `IfcDoorLiningProperties`), while
 * genuine deletions in a newly seeded room still remove the set on export.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { createModelMutationView } from '@/utils/model-mutation-view.js';
import { joiner, localIdOf, ownerShare } from '@/test/collab-room-harness.js';
import { roomStepExportSource } from './room-step-export.js';

const WALL_GUID = '0wall00000000000000000';
const WALL_TYPE_GUID = '0wt0000000000000000001';
const DOOR_TYPE_GUID = '0dt0000000000000000002';

const STEP = [
  'ISO-10303-21;', 'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('room-types.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'Project',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#25=IFCBUILDING('0bldg00000000000000000',$,'B1',$,$,#20,$,$,.ELEMENT.,$,$,$);",
  "#30=IFCBUILDINGSTOREY('0stor00000000000000000',$,'L0',$,$,#20,$,$,.ELEMENT.,0.);",
  "#40=IFCRELAGGREGATES('0ragg10000000000000000',$,$,$,#1,(#25));",
  "#41=IFCRELAGGREGATES('0ragg20000000000000000',$,$,$,#25,(#30));",
  `#50=IFCWALL('${WALL_GUID}',$,'Wall 1',$,$,#20,$,$,.SOLIDWALL.);`,
  "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('0rcon00000000000000000',$,$,$,(#50),#30);",
  // Wall with two same-named sets carrying the same property with different values (and a later null value)
  "#80=IFCPROPERTYSINGLEVALUE('SameKey',$,IFCLABEL('FirstVal'),$);",
  "#86=IFCPROPERTYSINGLEVALUE('KeepFirst',$,IFCLABEL('Early'),$);",
  "#81=IFCPROPERTYSET('0psetw1000000000000000',$,'Pset_WallDup',$,(#80,#86));",
  "#82=IFCPROPERTYSINGLEVALUE('SameKey',$,IFCLABEL('SecondVal'),$);",
  "#87=IFCPROPERTYSINGLEVALUE('KeepFirst',$,$,$);",
  "#83=IFCPROPERTYSET('0psetw2000000000000000',$,'Pset_WallDup',$,(#82,#87));",
  "#84=IFCRELDEFINESBYPROPERTIES('0rdbpw1000000000000000',$,$,$,(#50),#81);",
  "#85=IFCRELDEFINESBYPROPERTIES('0rdbpw2000000000000000',$,$,$,(#50),#83);",
  // Wall with a set mixing a populated + null property and a set with only a null property
  "#90=IFCPROPERTYSINGLEVALUE('Present',$,IFCLABEL('x'),$);",
  "#91=IFCPROPERTYSINGLEVALUE('EmptyVal',$,$,$);",
  "#92=IFCPROPERTYSET('0psetw3000000000000000',$,'Pset_WallPartialNull',$,(#90,#91));",
  "#93=IFCRELDEFINESBYPROPERTIES('0rdbpw3000000000000000',$,$,$,(#50),#92);",
  "#94=IFCPROPERTYSINGLEVALUE('OnlyEmpty',$,$,$);",
  "#95=IFCPROPERTYSET('0psetw4000000000000000',$,'Pset_WallAllNull',$,(#94));",
  "#96=IFCRELDEFINESBYPROPERTIES('0rdbpw4000000000000000',$,$,$,(#50),#95);",
  // WallType with own HasPropertySets (#61: two props + >2^53 integer) AND related IfcRelDefinesByProperties (#63)
  "#60=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCREAL(0.24),$);",
  "#71=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('WT-1'),$);",
  "#102=IFCPROPERTYSINGLEVALUE('BigId',$,IFCINTEGER(9007199254740993),$);",
  "#61=IFCPROPERTYSET('0pset10000000000000000',$,'Pset_WallTypeOwn',$,(#60,#71,#102));",
  "#62=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('Rw52'),$);",
  "#63=IFCPROPERTYSET('0pset20000000000000000',$,'Pset_WallTypeRel',$,(#62));",
  // Same-named own (#73: PropA + SameKey) and related (#75: PropB + SameKey) sets with distinct GlobalIds (L3 b/c + duplicate-prop)
  "#72=IFCPROPERTYSINGLEVALUE('PropA',$,IFCLABEL('FromOwn'),$);",
  "#77=IFCPROPERTYSINGLEVALUE('SameKey',$,IFCLABEL('FromOwn'),$);",
  "#73=IFCPROPERTYSET('0psets1000000000000000',$,'Pset_SharedName',$,(#72,#77));",
  "#74=IFCPROPERTYSINGLEVALUE('PropB',$,IFCLABEL('FromRel'),$);",
  "#78=IFCPROPERTYSINGLEVALUE('SameKey',$,IFCLABEL('FromRel'),$);",
  "#75=IFCPROPERTYSET('0psets2000000000000000',$,'Pset_SharedName',$,(#74,#78));",
  `#64=IFCWALLTYPE('${WALL_TYPE_GUID}',$,'Wall Type A',$,$,(#61,#73),$,$,$,.SOLIDWALL.);`,
  "#65=IFCRELDEFINESBYPROPERTIES('0rdbp10000000000000000',$,$,$,(#64),#63);",
  "#76=IFCRELDEFINESBYPROPERTIES('0rdbp20000000000000000',$,$,$,(#64),#75);",
  "#66=IFCRELDEFINESBYTYPE('0rdbt10000000000000000',$,$,$,(#50),#64);",
  // DoorType with own HasPropertySets (#68 ordinary named 'Lining' beside #69 predefined 'Lining', #99 partial-null, #101 all-null)
  "#67=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI30'),$);",
  "#68=IFCPROPERTYSET('0pset30000000000000000',$,'Lining',$,(#67));",
  "#69=IFCDOORLININGPROPERTIES('0linin0000000000000000',$,'Lining',$,0.05,0.12,$,$,$,$,$,$,$,$,$,$);",
  "#97=IFCPROPERTYSINGLEVALUE('Present',$,IFCLABEL('x'),$);",
  "#98=IFCPROPERTYSINGLEVALUE('EmptyVal',$,$,$);",
  "#99=IFCPROPERTYSET('0psetd1000000000000000',$,'Pset_DoorPartialNull',$,(#97,#98));",
  "#100=IFCPROPERTYSINGLEVALUE('OnlyEmpty',$,$,$);",
  "#101=IFCPROPERTYSET('0psetd2000000000000000',$,'Pset_DoorAllNull',$,(#100));",
  `#70=IFCDOORTYPE('${DOOR_TYPE_GUID}',$,'Door Type A',$,$,(#68,#69,#99,#101),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);`,
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

async function shareRoom(step = STEP) {
  const bytes = new TextEncoder().encode(step);
  const store = await new IfcParser().parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
  const doc = collab.createCollabDoc();
  const blobs = new collab.MemoryBlobStore();
  const slot = collab.modelSlotRef('m0');
  const shared = await ownerShare(doc, blobs, [{
    modelId: 'types', name: 'room-types.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'room-types.ifc', portableStepSource: bytes,
  }], new Map([['types', slot]]));
  assert.deepEqual(shared.outcome, { phase: 'ready', failure: null });
  return { doc, blobs, slot };
}

async function exportStepFromRoom(
  doc: ReturnType<typeof collab.createCollabDoc>,
  blobs: collab.MemoryBlobStore,
  id: string,
  editRoomView?: (
    roomView: ReturnType<typeof createModelMutationView>,
    roomIdForGuid: (guid: string) => number,
  ) => void,
) {
  const guest = joiner(doc, blobs, id);
  try {
    await guest.reconstructor.reconstruct();
    const model = guest.store.state().models.values().next().value;
    assert.ok(model?.ifcDataStore);
    const roomStore = model.ifcDataStore;
    const slot = collab.modelSlotRef('m0');
    const roomIdForGuid = (guid: string): number => localIdOf(model, `${slot.pathPrefix}/${guid}`);
    const roomView = editRoomView ? createModelMutationView(roomStore, model.id) : undefined;
    if (roomView && editRoomView) editRoomView(roomView, roomIdForGuid);
    const portable = roomStepExportSource(roomStore, roomView, model.id);
    assert.ok(portable);
    const output = await new StepExporter(portable.dataStore, portable.mutationView).exportAsync({
      schema: 'IFC4', applyMutations: true, includeGeometry: true,
    });
    const text = typeof output.content === 'string' ? output.content : new TextDecoder().decode(output.content);
    const reparsed = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
    const psetsForGuid = (guid: string) => {
      for (let i = 0; i < reparsed.entities.count; i++) {
        const eid = reparsed.entities.expressId[i];
        if (reparsed.entities.getGlobalId(eid) === guid) return reparsed.getProperties(eid);
      }
      return [];
    };
    const psetNamesForGuid = (guid: string) => psetsForGuid(guid).map((s) => s.name);
    const hasPendingChanges = Boolean(portable.mutationView?.hasPendingChanges());
    const omittedProperties = portable.omittedProperties ?? [];
    const viewPsetsForSource = (sourceId: number) =>
      portable.mutationView?.getForEntity(sourceId) ?? portable.dataStore.getProperties(sourceId);
    return { text, hasPendingChanges, omittedProperties, psetsForGuid, psetNamesForGuid, viewPsetsForSource };
  } finally {
    guest.reconstructor.teardown();
  }
}

const MIXED_STEP = STEP.replace('(#61,#73)', '(#61,#73,#111,#114)').replace('ENDSEC;\nEND-ISO', [
  "#110=IFCPROPERTYSINGLEVALUE('Grade',$,IFCLABEL('A'),$);",
  "#111=IFCPROPERTYSET('0pset60000000000000000',$,'Vendor::Spec',$,(#110));",
  "#112=IFCPROPERTYSINGLEVALUE('U::Value',$,IFCREAL(0.24),$);",
  "#113=IFCPROPERTYSINGLEVALUE('Visible',$,IFCLABEL('yes'),$);",
  "#114=IFCPROPERTYSET('0pset70000000000000000',$,'Pset_Mixed',$,(#112,#113));",
  'ENDSEC;', 'END-ISO',
].join('\n'));

describe('#15360 Commit 2: room STEP export preserves legacy type HasPropertySets and applies new deletions', () => {
  it('shares a type with IFCX delimiters and retains the unshared names on STEP export (#15360)', async () => {
    const { doc, blobs, slot } = await shareRoom(MIXED_STEP);
    const path = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
    assert.equal(collab.getPropertyValue(doc, path, 'Pset_Mixed', 'Visible')?.value, 'yes');
    const first = await exportStepFromRoom(doc, blobs, 'delimiters');
    const original = first.psetsForGuid(WALL_TYPE_GUID);
    assert.equal(original.find(s => s.name === 'Vendor::Spec')?.properties[0]?.value, 'A');
    assert.equal(original.find(s => s.name === 'Pset_Mixed')?.properties.find(p => p.name === 'U::Value')?.value, 0.24);
    assert.ok(first.omittedProperties.some(message => message.includes('Vendor::Spec')));
    assert.ok(first.omittedProperties.some(message => message.includes('U::Value')));

    const local = await exportStepFromRoom(doc, blobs, 'delimiters-local', (view, id) => {
      view.deletePropertySet(id(WALL_TYPE_GUID), 'Pset_Mixed');
    });
    assert.ok(local.psetsForGuid(WALL_TYPE_GUID).some(s => s.properties.some(p => p.name === 'U::Value')));
    assert.ok(local.omittedProperties.some(message => message.includes('Pset_Mixed (')));

    // Removing the final visible sibling must not remove the hidden member.
    assert.ok(collab.deletePropertyValue(doc, path, 'Pset_Mixed', 'Visible'));
    const after = await exportStepFromRoom(doc, blobs, 'delimiters-after');
    const mixed = after.psetsForGuid(WALL_TYPE_GUID).find(s => s.name === 'Pset_Mixed');
    assert.deepEqual(mixed?.properties.map(p => [p.name, p.value]), [['U::Value', 0.24]]);
  });

  for (const action of ['edit then delete', 'add then delete', 'edit then rename']) {
    it(`does not replay stale writes to a mixed set after ${action} (#15360)`, async () => {
      const { doc, blobs, slot } = await shareRoom(MIXED_STEP);
      const path = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
      const rename = action === 'edit then rename';
      const saved = await exportStepFromRoom(doc, blobs, 'mixed-replay', (view, idOf) => {
        const id = idOf(WALL_TYPE_GUID);
        const member = action === 'add then delete' ? 'Added' : 'Visible';
        view.setProperty(id, 'Pset_Mixed', member, 'no', PropertyValueType.Label);
        // Keep both the live journal and the final structured room snapshot.
        if (rename) {
          view.renameProperty([id], { psetName: 'Pset_Mixed' }, { psetName: 'Pset_Fresh' });
          collab.setPropertyValue(doc, path, 'Pset_Fresh', 'Visible', { type: 'IfcLabel', value: 'no' });
        } else {
          view.deletePropertySet(id, 'Pset_Mixed');
        }
        assert.ok(collab.deletePropertyValue(doc, path, 'Pset_Mixed', 'Visible'));
      });
      const sets = saved.psetsForGuid(WALL_TYPE_GUID);
      const members = (name: string) => sets.filter(s => s.name === name).flatMap(s => s.properties.map(p => [p.name, p.value]));
      assert.deepEqual(members('Pset_Mixed'), [['U::Value', 0.24]]);
      assert.deepEqual(members('Pset_Fresh'), rename ? [['Visible', 'no']] : []);
      assert.ok(saved.omittedProperties.some(message => message.includes('Pset_Mixed')));
    });
  }

  async function checkPublishedRename(peer: 'absent' | 'restored' | 'edited') {
    const { doc, blobs, slot } = await shareRoom();
    const path = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
    const from = 'Pset_SharedName', to = 'Pset_Fresh';
    const saved = await exportStepFromRoom(doc, blobs, 'shared-rename', (view, idOf) => {
      view.renameProperty([idOf(WALL_TYPE_GUID)], { psetName: from }, { psetName: to });
      // A local rename and its already published room state reach export together.
      for (const name of ['PropA', 'PropB', 'SameKey']) {
        const value = collab.getPropertyValue(doc, path, from, name);
        assert.ok(value);
        collab.setPropertyValue(doc, path, to, name, value);
        assert.ok(collab.deletePropertyValue(doc, path, from, name));
      }
      // A peer can restore one key or make an independent edit after the move.
      if (peer !== 'absent') collab.setPropertyValue(doc, path, from, 'SameKey', { type: 'IfcLabel', value: 'FromRel' });
      if (peer === 'edited') collab.setPropertyValue(doc, path, from, 'PropA', { type: 'IfcLabel', value: 'Peer' });
    });
    assert.equal(saved.omittedProperties.length, 1);
    assert.match(saved.omittedProperties[0]!, /Pset_SharedName -> Pset_Fresh .*appears more than once/);
    const written = saved.psetsForGuid(WALL_TYPE_GUID);
    assert.ok(!written.some(set => set.name === to));
    const sets = written.filter(set => set.name === from);
    assert.equal(sets.length, 2);
    const own = [['PropA', peer === 'edited' ? 'Peer' : 'FromOwn'], ['SameKey', 'FromOwn']];
    const related = [['PropB', 'FromRel'], ['SameKey', 'FromRel']];
    if (peer === 'edited') {
      // The replay view still identifies each original set by its GlobalId.
      const replayed = saved.viewPsetsForSource(64).filter(set => set.name === from);
      assert.equal(replayed.length, 2);
      const byId = (id: string) => replayed.find(set => set.globalId === id)
        ?.properties.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => [p.name, p.value]);
      assert.deepEqual(byId('0psets1000000000000000'), own);
      assert.deepEqual(byId('0psets2000000000000000'), related);

      // STEP regenerates both namesakes. Match each exported set by its unique member.
      assert.equal(new Set(sets.map(set => set.globalId).filter(Boolean)).size, 2);
      const byMember = (name: string) => sets.find(set => set.properties.some(p => p.name === name))
        ?.properties.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => [p.name, p.value]);
      assert.deepEqual(byMember('PropA'), own);
      assert.deepEqual(byMember('PropB'), related);
      return;
    }
    const members = (id: string) => sets.find(set => set.globalId === id)?.properties.map(p => [p.name, p.value]);
    assert.deepEqual(members('0psets1000000000000000'), own);
    assert.deepEqual(members('0psets2000000000000000'), related);
  }

  it('preserves both source sets when the shared snapshot already reflects a namesake rename (#15360)', async () => {
    await checkPublishedRename('absent');
  });

  it('protects moved members when a peer reuses the source name of a skipped rename (#15360)', async () => {
    await checkPublishedRename('restored');
    await checkPublishedRename('edited');
  });

  async function checkMixedDetachment(write: 'member' | 'whole-set') {
    const { doc, blobs } = await shareRoom(STEP.replace("'SameKey',$,IFCLABEL('FromOwn')", "'U::Value',$,IFCLABEL('FromOwn')"));
    const saved = await exportStepFromRoom(doc, blobs, 'mixed-detach', (view, idOf) => {
      const id = idOf(WALL_TYPE_GUID);
      if (write === 'whole-set') {
        view.createPropertySet(id, 'Pset_SharedName', [
          { name: 'PropA', value: 'Stale', type: PropertyValueType.Label },
          { name: 'PropB', value: 'Changed', type: PropertyValueType.Label },
        ]);
      } else {
        view.setProperty(id, 'Pset_SharedName', 'PropA', 'Stale', PropertyValueType.Label);
        view.setProperty(id, 'Pset_SharedName', 'PropB', 'Changed', PropertyValueType.Label);
      }
      view.applyMutations([{ id: 'detach', timestamp: 1, modelId: 'types', entityId: id,
        type: 'DETACH_PROPERTY_SET', psetName: 'Pset_SharedName', setGlobalId: '0psets1000000000000000' }]);
    });
    assert.ok(saved.omittedProperties.some(message => message.includes('Pset_SharedName (')));
    // The replay view retains the source GlobalIds used by the detachment selector.
    const sets = saved.viewPsetsForSource(64);
    const value = (guid: string, name: string) => sets.find(s => s.globalId === guid)?.properties.find(p => p.name === name)?.value;
    assert.equal(value('0psets1000000000000000', 'U::Value'), 'FromOwn');
    assert.equal(value('0psets1000000000000000', 'PropA'), 'FromOwn');
    assert.equal(value('0psets2000000000000000', 'PropB'), 'Changed');

    // Two source sets share the edited name, so the writer cannot reuse either GlobalId.
    // Identify each reparsed set by its unique member and check its complete contents.
    const written = saved.psetsForGuid(WALL_TYPE_GUID).filter(s => s.name === 'Pset_SharedName');
    assert.equal(written.length, 2);
    assert.equal(new Set(written.map(s => s.globalId)).size, 2);
    const members = (marker: string) => written.find(s => s.properties.some(p => p.name === marker))
      ?.properties.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => [p.name, p.value]);
    assert.deepEqual(members('PropA'), [['PropA', 'FromOwn'], ['U::Value', 'FromOwn']]);
    assert.deepEqual(members('PropB'), [['PropB', 'Changed'], ['SameKey', 'FromRel']]);
  }

  it('keeps an edit on the other GlobalId when a mixed namesake cannot be detached (#15360)',
    () => checkMixedDetachment('member'));
  it('keeps only whole-set edits for the other GlobalId after a refused detachment (#15360)',
    () => checkMixedDetachment('whole-set'));

  const widthStep = STEP.replace("#60=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCREAL(0.24),$);",
    "#110=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#60=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(250),#110);");

  it('delivers a type property in explicit millimetres in a metre project (#15360)', async () => {
    const { doc, blobs, slot } = await shareRoom(widthStep);
    const guest = joiner(doc, blobs, 'explicit-unit');
    try {
      await guest.reconstructor.reconstruct();
      const model = guest.store.state().models.values().next().value;
      assert.ok(model?.ifcDataStore);
      const id = localIdOf(model, `${slot.pathPrefix}/${WALL_TYPE_GUID}`);
      const width = model.ifcDataStore.getProperties(id).find(s => s.name === 'Pset_WallTypeOwn')
        ?.properties.find(p => p.name === 'Width');
      assert.equal(width?.value, 250);
      assert.equal(width?.unit, 'mm');
    } finally {
      guest.reconstructor.teardown();
    }
  });

  for (const [value, unit, expected, expectedUnit] of [
    [250, 'm', 250, 'm'], [0.25, 'm', 0.25, 'm'],
    [300, undefined, 300, 'mm'], [123, 'bogus', 250, 'mm'],
  ] as const) {
    it(`exports a guest snapshot with Width = ${value} ${unit ?? '(legacy)'} over 250 mm (#15360)`, async () => {
      const { doc, blobs, slot } = await shareRoom(widthStep);
      collab.setPropertyValue(doc, `${slot.pathPrefix}/${WALL_TYPE_GUID}`, 'Pset_WallTypeOwn', 'Width',
        { type: 'IfcLengthMeasure', value, ...(unit === undefined ? {} : { unit }) });
      const saved = await exportStepFromRoom(doc, blobs, 'guest-width');
      const width = saved.psetsForGuid(WALL_TYPE_GUID).find(set => set.name === 'Pset_WallTypeOwn')
        ?.properties.find(prop => prop.name === 'Width');
      assert.equal(width?.value, expected);
      assert.equal(width?.unit, expectedUnit);
      assert.equal(width?.dataType?.toUpperCase(), 'IFCLENGTHMEASURE');
      if (unit === 'bogus') assert.ok(saved.omittedProperties.some(message => message.includes('Pset_WallTypeOwn.Width')));
      else assert.deepEqual(saved.omittedProperties, []);
    });
  }

  for (const snapshot of [true, false]) {
    it(`keeps an unseen namesake after a ${snapshot ? 'snapshot' : 'local'} removal (#15360)`, async () => {
      const name = 'Pset_DoorPartialNull';
      const step = STEP.replace('Pset_DoorAllNull', name);
      const { doc, blobs, slot } = await shareRoom(step);
      if (snapshot) assert.ok(collab.deletePropertyValue(doc, `${slot.pathPrefix}/${DOOR_TYPE_GUID}`, name, 'Present'));
      const saved = await exportStepFromRoom(doc, blobs, 'unseeded-namesake', snapshot ? undefined : (view, idOf) => {
        view.deletePropertySet(idOf(DOOR_TYPE_GUID), name);
      });
      const sets = saved.psetsForGuid(DOOR_TYPE_GUID).filter(set => set.name === name);
      assert.deepEqual(sets.find(set => set.globalId === '0psetd2000000000000000')?.properties.map(p => [p.name, p.value]),
        [['OnlyEmpty', null]]);
      assert.equal(sets.find(set => set.globalId === '0psetd1000000000000000')?.properties.find(p => p.name === 'Present')?.value, 'x');
      assert.ok(saved.omittedProperties.some(message => message.includes(name) && message.includes('no values')));
    });
  }

  it('legacy room seeded without type HasPropertySets preserves own sets on absence, partial edit (a), same-named related set (b), and related removal (c)', async () => {
    const { doc, blobs, slot } = await shareRoom();
    const wallTypePath = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
    const doorTypePath = `${slot.pathPrefix}/${DOOR_TYPE_GUID}`;

    // Simulate a room seeded by an older viewer before #15360: no marker, type HasPropertySets never seeded
    // (Pset_WallTypeOwn absent; Pset_SharedName holds only related PropB + SameKey; DoorType own Lining & partial-null absent).
    doc.getMap<unknown>('meta').delete(`stepTypeOwnPsets:${slot.slotId}`);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'ThermalTransmittance'), true);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'Reference'), true);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'BigId'), true);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_SharedName', 'PropA'), true);
    assert.equal(collab.deletePropertyValue(doc, doorTypePath, 'Lining', 'FireRating'), true);
    assert.equal(collab.deletePropertyValue(doc, doorTypePath, 'Pset_DoorPartialNull', 'Present'), true);

    // (b) No edit: unseeded own sets AND same-named own/related sets (including differing SameKey values) survive with zero pending changes
    const baseline = await exportStepFromRoom(doc, blobs, 'legacy-b');
    assert.equal(baseline.hasPendingChanges, false);
    assert.deepEqual(baseline.omittedProperties, []);
    assert.deepEqual(baseline.psetNamesForGuid(WALL_TYPE_GUID), ['Pset_WallTypeOwn', 'Pset_SharedName', 'Pset_WallTypeRel', 'Pset_SharedName']);
    assert.deepEqual(baseline.psetNamesForGuid(DOOR_TYPE_GUID), ['Lining', 'Lining', 'Pset_DoorPartialNull', 'Pset_DoorAllNull']);
    assert.match(baseline.text, /IFCINTEGER\(9007199254740993\)/);
    const sharedPropsB = baseline.psetsForGuid(WALL_TYPE_GUID)
      .filter((s) => s.name === 'Pset_SharedName')
      .flatMap((s) => s.properties.map((p) => [p.name, p.value]));
    assert.deepEqual(sharedPropsB, [
      ['PropA', 'FromOwn'],
      ['SameKey', 'FromOwn'],
      ['PropB', 'FromRel'],
      ['SameKey', 'FromRel'],
    ]);

    // Guest deleting Pset_SharedName through the live guest mutation view must NOT mask unseeded #73 on replay, and reports the skipped delete
    const replayProtected = await exportStepFromRoom(doc, blobs, 'legacy-replay-delete', (roomView, roomIdForGuid) => {
      roomView.deletePropertySet(roomIdForGuid(WALL_TYPE_GUID), 'Pset_SharedName');
    });
    const sharedPropsReplay = replayProtected.psetsForGuid(WALL_TYPE_GUID)
      .filter((s) => s.name === 'Pset_SharedName')
      .flatMap((s) => s.properties.map((p) => [p.name, p.value]));
    assert.ok(sharedPropsReplay.some(([name, value]) => name === 'PropA' && value === 'FromOwn'));
    assert.ok(sharedPropsReplay.some(([name, value]) => name === 'SameKey' && value === 'FromOwn'));
    assert.ok(replayProtected.omittedProperties.some((msg) => msg.includes('Pset_SharedName') && msg.includes('older version')));

    // Adding a temporary property then deleting it in a legacy protected set must cancel the add so Temp does NOT leak into STEP
    const addThenDeleteTemp = await exportStepFromRoom(doc, blobs, 'legacy-add-del-temp', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.setProperty(id, 'Pset_WallTypeOwn', 'Temp', 1, PropertyValueType.Integer);
      roomView.deleteProperty(id, 'Pset_WallTypeOwn', 'Temp');
    });
    const ownAfterTemp = addThenDeleteTemp.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.ok(!ownAfterTemp.properties.some((p) => p.name === 'Temp'));
    assert.deepEqual(addThenDeleteTemp.omittedProperties, []);

    // Editing an existing unseeded property then deleting it cancels the edit (keeps 0.24, not 0.18) and reports the skipped delete
    const editThenDeleteExisting = await exportStepFromRoom(doc, blobs, 'legacy-edit-del-existing', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.setProperty(id, 'Pset_WallTypeOwn', 'ThermalTransmittance', 0.18, PropertyValueType.Real);
      roomView.deleteProperty(id, 'Pset_WallTypeOwn', 'ThermalTransmittance');
    });
    const ownAfterEditDel = editThenDeleteExisting.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.equal(ownAfterEditDel.properties.find((p) => p.name === 'ThermalTransmittance')?.value, 0.24);
    assert.ok(editThenDeleteExisting.omittedProperties.some((msg) => msg.includes('Pset_WallTypeOwn.ThermalTransmittance') && msg.includes('older version')));

    // Adding a property then deleting the whole protected set cancels the add, keeps the original set, and reports the skipped delete
    const addThenDeleteSet = await exportStepFromRoom(doc, blobs, 'legacy-add-del-set', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.setProperty(id, 'Pset_WallTypeOwn', 'Temp', 1, PropertyValueType.Integer);
      roomView.deletePropertySet(id, 'Pset_WallTypeOwn');
    });
    const ownAfterSetDel = addThenDeleteSet.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.ok(!ownAfterSetDel.properties.some((p) => p.name === 'Temp'));
    assert.equal(ownAfterSetDel.properties.find((p) => p.name === 'ThermalTransmittance')?.value, 0.24);
    assert.ok(addThenDeleteSet.omittedProperties.some((msg) => msg.includes('Pset_WallTypeOwn') && msg.includes('older version')));

    // Creating a protected set in an older room then deleting a member that exists in source reverts that member to source (0.24),
    // keeps newly added siblings (New=1), and reports the skipped delete
    const createSetThenDelExisting = await exportStepFromRoom(doc, blobs, 'legacy-create-set-del-existing', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.createPropertySet(id, 'Pset_WallTypeOwn', [
        { name: 'ThermalTransmittance', value: 0.5, type: PropertyValueType.Real },
        { name: 'New', value: 1, type: PropertyValueType.Integer },
      ]);
      roomView.deleteProperty(id, 'Pset_WallTypeOwn', 'ThermalTransmittance');
    });
    const ownAfterCreateDel = createSetThenDelExisting.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.equal(ownAfterCreateDel.properties.find((p) => p.name === 'ThermalTransmittance')?.value, 0.24);
    assert.equal(ownAfterCreateDel.properties.find((p) => p.name === 'New')?.value, 1);
    assert.ok(createSetThenDelExisting.omittedProperties.some((msg) => msg.includes('Pset_WallTypeOwn.ThermalTransmittance') && msg.includes('older version')));

    // Setting ThermalTransmittance to 0.3 after that delete writes 0.3 with New=1 and clears the warning
    const createSetDelThenSet = await exportStepFromRoom(doc, blobs, 'legacy-create-set-del-then-set', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.createPropertySet(id, 'Pset_WallTypeOwn', [
        { name: 'ThermalTransmittance', value: 0.5, type: PropertyValueType.Real },
        { name: 'New', value: 1, type: PropertyValueType.Integer },
      ]);
      roomView.deleteProperty(id, 'Pset_WallTypeOwn', 'ThermalTransmittance');
      roomView.setProperty(id, 'Pset_WallTypeOwn', 'ThermalTransmittance', 0.3, PropertyValueType.Real);
    });
    const ownAfterCreateDelSet = createSetDelThenSet.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.equal(ownAfterCreateDelSet.properties.find((p) => p.name === 'ThermalTransmittance')?.value, 0.3);
    assert.equal(ownAfterCreateDelSet.properties.find((p) => p.name === 'New')?.value, 1);
    assert.deepEqual(createSetDelThenSet.omittedProperties, []);

    // A follow-up createPropertySet adding only New=1 carries PropB's unchanged DELETE tombstone in its setOverlay;
    // that unchanged tombstone must NOT cancel clearAfterReplay or the warning, so PropB reverts to 'FromRel' (ASTRA 1 #1)
    const createDelThenCreateNew = await exportStepFromRoom(doc, blobs, 'legacy-create-del-then-create-new', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.createPropertySet(id, 'Pset_SharedName', [
        { name: 'PropB', value: 'Edited', type: PropertyValueType.Label },
      ]);
      roomView.deleteProperty(id, 'Pset_SharedName', 'PropB');
      roomView.createPropertySet(id, 'Pset_SharedName', [
        { name: 'New', value: 1, type: PropertyValueType.Integer },
      ]);
    });
    const sharedViewAfterCreateDelCreate = createDelThenCreateNew.viewPsetsForSource(64)
      .filter((s) => s.name === 'Pset_SharedName')
      .flatMap((s) => s.properties.map((p) => [p.name, p.value]));
    assert.ok(sharedViewAfterCreateDelCreate.some(([name, value]) => name === 'PropB' && value === 'FromRel'));
    assert.ok(!sharedViewAfterCreateDelCreate.some(([name, value]) => name === 'PropB' && value === 'Edited'));
    assert.ok(sharedViewAfterCreateDelCreate.some(([name, value]) => name === 'New' && value === 1));
    const sharedAfterCreateDelCreate = createDelThenCreateNew.psetsForGuid(WALL_TYPE_GUID)
      .filter((s) => s.name === 'Pset_SharedName')
      .flatMap((s) => s.properties.map((p) => [p.name, p.value]));
    assert.ok(sharedAfterCreateDelCreate.some(([name, value]) => name === 'PropB' && value === 'FromRel'));
    assert.ok(!sharedAfterCreateDelCreate.some(([name, value]) => name === 'PropB' && value === 'Edited'));
    assert.deepEqual(sharedAfterCreateDelCreate.filter(([name]) => name === 'New'), [['New', 1]]);
    assert.ok(createDelThenCreateNew.omittedProperties.some((msg) => msg.includes('Pset_SharedName.PropB') && msg.includes('older version')));

    // Same unchanged-tombstone sequence on single-set Pset_WallTypeOwn verifies full STEP round-trip of New=1 alongside kept 0.24
    const createDelThenCreateOwn = await exportStepFromRoom(doc, blobs, 'legacy-create-del-then-create-own', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.createPropertySet(id, 'Pset_WallTypeOwn', [
        { name: 'ThermalTransmittance', value: 0.5, type: PropertyValueType.Real },
      ]);
      roomView.deleteProperty(id, 'Pset_WallTypeOwn', 'ThermalTransmittance');
      roomView.createPropertySet(id, 'Pset_WallTypeOwn', [
        { name: 'New', value: 1, type: PropertyValueType.Integer },
      ]);
    });
    const ownAfterCreateDelCreate = createDelThenCreateOwn.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.equal(ownAfterCreateDelCreate.properties.find((p) => p.name === 'ThermalTransmittance')?.value, 0.24);
    assert.equal(ownAfterCreateDelCreate.properties.find((p) => p.name === 'New')?.value, 1);
    assert.ok(createDelThenCreateOwn.omittedProperties.some((msg) => msg.includes('Pset_WallTypeOwn.ThermalTransmittance') && msg.includes('older version')));

    // Renaming a legacy protected set filters the rename pair atomically (no "Incomplete rename history" throw) and reports the skip
    const renameLegacySet = await exportStepFromRoom(doc, blobs, 'legacy-rename-set', (roomView, roomIdForGuid) => {
      roomView.renameProperty([roomIdForGuid(WALL_TYPE_GUID)], { psetName: 'Pset_SharedName' }, { psetName: 'Pset_Fresh' });
    });
    assert.ok(!renameLegacySet.psetNamesForGuid(WALL_TYPE_GUID).includes('Pset_Fresh'));
    assert.ok(renameLegacySet.psetsForGuid(WALL_TYPE_GUID).some((s) => s.name === 'Pset_SharedName' && s.properties.some((p) => p.name === 'PropA')));
    assert.ok(renameLegacySet.omittedProperties.some((msg) => msg.includes('Pset_SharedName -> Pset_Fresh') && msg.includes('older version')));

    // (a) Owner edits only ThermalTransmittance in unseeded Pset_WallTypeOwn -> edited value wins AND untouched Reference + BigId stay
    collab.setPropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'ThermalTransmittance', { type: 'IfcReal', value: 0.18 });
    const partialEdit = await exportStepFromRoom(doc, blobs, 'legacy-a');
    const wallOwnA = partialEdit.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeOwn')!;
    assert.deepEqual(
      wallOwnA.properties.filter((p) => p.name !== 'BigId').map((p) => [p.name, p.value]),
      [['ThermalTransmittance', 0.18], ['Reference', 'WT-1']],
    );
    assert.match(partialEdit.text, /IFCINTEGER\(9007199254740993\)/);

    // (c) Guest removes related Pset_SharedName -> by-name deletion is skipped so own Pset_SharedName (PropA, SameKey) is not lost, and omission is reported
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_SharedName', 'PropB'), true);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_SharedName', 'SameKey'), true);
    const relatedRemoved = await exportStepFromRoom(doc, blobs, 'legacy-c');
    const sharedPropsC = relatedRemoved.psetsForGuid(WALL_TYPE_GUID)
      .filter((s) => s.name === 'Pset_SharedName')
      .flatMap((s) => s.properties.map((p) => [p.name, p.value]));
    assert.ok(sharedPropsC.some(([name, value]) => name === 'PropA' && value === 'FromOwn'));
    assert.ok(sharedPropsC.some(([name, value]) => name === 'SameKey' && value === 'FromOwn'));
    assert.ok(relatedRemoved.omittedProperties.some((msg) => msg.includes('Pset_SharedName') && msg.includes('older version')));

    // A distinct-name related set (seeded even by older viewers) that a guest deletes in the legacy room still goes
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeRel', 'AcousticRating'), true);
    const second = await exportStepFromRoom(doc, blobs, 'legacy-delete-rel');
    assert.ok(!second.psetNamesForGuid(WALL_TYPE_GUID).includes('Pset_WallTypeRel'));
    assert.ok(second.psetNamesForGuid(WALL_TYPE_GUID).includes('Pset_WallTypeOwn'));
  });

  it('keeps a warning for A / B.C when a different edit writes A.B / C (#15360)', async () => {
    const { doc, blobs, slot } = await shareRoom(STEP.replaceAll('Pset_WallDup', 'A').replaceAll('SameKey', 'B.C'));
    for (const snapshot of [false, true]) {
      if (snapshot) collab.setPropertyValue(doc, `${slot.pathPrefix}/${WALL_GUID}`, 'A', 'B.C', { type: 'IfcLabel', value: 'Skipped' });
      const saved = await exportStepFromRoom(doc, blobs, `dots-${snapshot}`, (view, idOf) => {
        const id = idOf(WALL_GUID);
        if (!snapshot) {
          view.setProperty(id, 'A', 'B.C', 'Skipped', PropertyValueType.Label);
          view.setProperty(id, 'A.B', 'C', 'Written', PropertyValueType.Label);
        } else {
          view.createPropertySet(id, 'A.B', [{ name: 'C', value: 'Written', type: PropertyValueType.Label }]);
        }
      });
      assert.equal(saved.omittedProperties.length, 1);
      assert.match(saved.omittedProperties[0]!, /A\.B\.C .*appears more than once/);
      const sets = saved.psetsForGuid(WALL_GUID);
      assert.deepEqual(sets.filter(set => set.name === 'A').flatMap(set =>
        set.properties.filter(p => p.name === 'B.C').map(p => p.value)), ['FirstVal', 'SecondVal']);
      assert.equal(sets.find(set => set.name === 'A.B')?.properties.find(p => p.name === 'C')?.value, 'Written');
    }
  });

  it('skips dependent writes but preserves independent edits and explicit recreation (#15360)', async () => {
    const { doc, blobs } = await shareRoom();
    for (const recreate of [false, true]) {
      const saved = await exportStepFromRoom(doc, blobs, `dependent-${recreate}`, (view, idOf) => {
        const id = idOf(WALL_TYPE_GUID);
        view.renameProperty([id], { psetName: 'Pset_SharedName' }, { psetName: 'T' });
        view.setProperty(id, 'T', 'PropA', 'Partial', PropertyValueType.Label);
        view.setProperty(id, 'U', 'C', 'Independent', PropertyValueType.Label);
        if (recreate) {
          view.deletePropertySet(id, 'T');
          view.createPropertySet(id, 'T', [{ name: 'Fresh', value: 'Recreated', type: PropertyValueType.Label }]);
        }
      });
      assert.ok(saved.omittedProperties.some(message => message.includes('Pset_SharedName -> T')));
      assert.ok(saved.omittedProperties.some(message => message.includes('T.PropA') && message.includes('skipped rename')));
      const sets = saved.psetsForGuid(WALL_TYPE_GUID);
      assert.equal(sets.filter(set => set.name === 'Pset_SharedName').length, 2);
      assert.equal(sets.find(set => set.name === 'U')?.properties.find(p => p.name === 'C')?.value, 'Independent');
      assert.deepEqual(sets.filter(set => set.name === 'T').flatMap(set => set.properties.map(p => [p.name, p.value])),
        recreate ? [['Fresh', 'Recreated']] : []);
    }
  });

  it('tracks a skipped property rename through a second rename without suppressing siblings (#15360)', async () => {
    const { doc, blobs } = await shareRoom();
    const saved = await exportStepFromRoom(doc, blobs, 'dependent-member', (view, idOf) => {
      const id = idOf(WALL_TYPE_GUID);
      const destination = { psetName: 'Pset_WallTypeRel', propName: 'Moved' };
      view.renameProperty([id], { psetName: 'Pset_SharedName', propName: 'PropB' }, destination);
      view.renameProperty([id], destination, { ...destination, propName: 'Again' });
      view.setProperty(id, 'Pset_WallTypeRel', 'Again', 'Partial', PropertyValueType.Label);
      view.setProperty(id, 'Pset_WallTypeRel', 'Moved', 'Fresh', PropertyValueType.Label);
      view.setProperty(id, 'Pset_WallTypeRel', 'AcousticRating', 'Rw54', PropertyValueType.Label);
    });
    const props = saved.psetsForGuid(WALL_TYPE_GUID).find(set => set.name === 'Pset_WallTypeRel')?.properties;
    assert.deepEqual(props?.map(p => [p.name, p.value]), [['AcousticRating', 'Rw54'], ['Moved', 'Fresh']]);
    assert.ok(saved.omittedProperties.some(message => message.includes('Again') && message.includes('skipped rename')));
  });

  it('skips a whole-set move containing a skipped member without copying it into the destination (#15360)', async () => {
    const { doc, blobs } = await shareRoom();
    const saved = await exportStepFromRoom(doc, blobs, 'dependent-container', (view, idOf) => {
      const id = idOf(WALL_TYPE_GUID);
      view.renameProperty([id], { psetName: 'Pset_SharedName', propName: 'PropB' },
        { psetName: 'Pset_WallTypeRel', propName: 'Moved' });
      view.renameProperty([id], { psetName: 'Pset_WallTypeRel' }, { psetName: 'T' });
      view.setProperty(id, 'T', 'Moved', 'Partial', PropertyValueType.Label);
    });
    const sets = saved.psetsForGuid(WALL_TYPE_GUID);
    assert.ok(!sets.some(set => set.name === 'T'));
    assert.deepEqual(sets.find(set => set.name === 'Pset_WallTypeRel')?.properties.map(p => [p.name, p.value]),
      [['AcousticRating', 'Rw52']]);
    assert.ok(sets.some(set => set.name === 'Pset_SharedName' && set.properties.some(p => p.name === 'PropB' && p.value === 'FromRel')));
    assert.ok(saved.omittedProperties.some(message => message.includes('Pset_WallTypeRel -> T')));
    assert.ok(saved.omittedProperties.some(message => message.includes('T.Moved') && message.includes('skipped rename')));
  });

  it('omits a published new member of a skipped rename destination (#15360)', async () => {
    const { doc, blobs, slot } = await shareRoom();
    const path = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
    const saved = await exportStepFromRoom(doc, blobs, 'published-extra', (view, idOf) => {
      const id = idOf(WALL_TYPE_GUID);
      view.renameProperty([id], { psetName: 'Pset_SharedName' }, { psetName: 'T' });
      view.setProperty(id, 'T', 'Extra', 'Partial', PropertyValueType.Label);
      for (const name of ['PropA', 'PropB', 'SameKey']) {
        const value = collab.getPropertyValue(doc, path, 'Pset_SharedName', name);
        assert.ok(value);
        collab.setPropertyValue(doc, path, 'T', name, value);
        assert.ok(collab.deletePropertyValue(doc, path, 'Pset_SharedName', name));
      }
      collab.setPropertyValue(doc, path, 'T', 'Extra', { type: 'IfcLabel', value: 'Partial' });
    });
    assert.ok(saved.omittedProperties.some(message => message.includes('T.Extra') && message.includes('skipped rename')));
    assert.ok(!saved.psetNamesForGuid(WALL_TYPE_GUID).includes('T'));
  });

  it('allows a fresh member in a skipped set after moving the set or its last member away (#15360)', async () => {
    // Two source sets collapse to one room set with one visible member.
    const step = STEP.replace('(#72,#77)', '(#77)').replace('(#74,#78)', '(#78)');
    for (const published of [false, true]) for (const wholeSet of [true, false]) {
      const { doc, blobs, slot } = await shareRoom(step);
      const path = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
      const saved = await exportStepFromRoom(doc, blobs, `released-set-${wholeSet}-${published}`, (view, idOf) => {
        const id = idOf(WALL_TYPE_GUID);
        view.renameProperty([id], { psetName: 'Pset_SharedName' }, { psetName: 'T' });
        if (wholeSet) {
          view.renameProperty([id], { psetName: 'T' }, { psetName: 'V' });
        } else {
          view.renameProperty([id], { psetName: 'T', propName: 'SameKey' }, { psetName: 'V', propName: 'SameKey' });
        }
        view.setProperty(id, 'V', 'SameKey', 'Partial', PropertyValueType.Label);
        view.setProperty(id, 'T', 'Fresh', 'Independent', PropertyValueType.Label);
        if (!published) return;
        // The final snapshot contains both the blocked write and a reuse of T.
        assert.ok(collab.deletePropertyValue(doc, path, 'Pset_SharedName', 'SameKey'));
        collab.setPropertyValue(doc, path, 'V', 'SameKey', { type: 'IfcLabel', value: 'Partial' });
        collab.setPropertyValue(doc, path, 'T', 'Fresh', { type: 'IfcLabel', value: 'Independent' });
      });
      const sets = saved.psetsForGuid(WALL_TYPE_GUID);
      assert.ok(!sets.some(set => set.name === 'V'));
      assert.deepEqual(sets.filter(set => set.name === 'T').flatMap(set => set.properties.map(p => [p.name, p.value])),
        [['Fresh', 'Independent']]);
      assert.deepEqual(sets.filter(set => set.name === 'Pset_SharedName').flatMap(set => set.properties.map(p => p.value)),
        ['FromOwn', 'FromRel']);
      assert.ok(saved.omittedProperties.some(message => message.includes('V.SameKey') && message.includes('skipped rename')));
    }
  });

  it('releases a skipped set only after its final member is deleted (#15360)', async () => {
    const { doc, blobs } = await shareRoom();
    for (const last of [false, true]) {
      const saved = await exportStepFromRoom(doc, blobs, `lifetime-${last}`, (view, idOf) => {
        const id = idOf(WALL_TYPE_GUID);
        view.renameProperty([id], { psetName: 'Pset_SharedName' }, { psetName: 'T' });
        view.deleteProperty(id, 'T', 'PropA');
        view.deleteProperty(id, 'T', 'PropB');
        if (last) view.deleteProperty(id, 'T', 'SameKey');
        view.setProperty(id, 'T', 'Fresh', 'New', PropertyValueType.Label);
      });
      const sets = saved.psetsForGuid(WALL_TYPE_GUID);
      assert.equal(sets.filter(s => s.name === 'Pset_SharedName').length, 2);
      assert.deepEqual(sets.filter(s => s.name === 'T').flatMap(s => s.properties.map(p => [p.name, p.value])),
        last ? [['Fresh', 'New']] : []);
      assert.equal(saved.omittedProperties.some(m => m.includes('T.Fresh')), !last);
    }
  });

  for (const mode of ['member', 'set', 'rename']) {
    it(`exports a ${mode} after deleting both same-named source sets (#15360)`, async () => {
      const { doc, blobs } = await shareRoom();
      const name = 'Pset_WallDup';
      const saved = await exportStepFromRoom(doc, blobs, `dup-delete-${mode}`, (view, idOf) => {
        const id = idOf(WALL_GUID);
        view.deletePropertySet(id, name);
        if (mode === 'member') view.setProperty(id, name, 'SameKey', 'New', PropertyValueType.Label);
        else view.createPropertySet(id, name, [{ name: 'SameKey', value: 'New', type: PropertyValueType.Label }]);
        if (mode === 'rename') view.renameProperty([id], { psetName: name }, { psetName: 'Fresh' });
      });
      const sets = saved.psetsForGuid(WALL_GUID).filter(s => s.name === name || s.name === 'Fresh');
      assert.deepEqual(sets.map(s => [s.name, s.properties.map(p => [p.name, p.value])]),
        [[mode === 'rename' ? 'Fresh' : name, [['SameKey', 'New']]]]);
      assert.deepEqual(saved.omittedProperties, []);
    });
  }

  for (const whole of [false, true]) {
    it(`clears only a restored snapshot warning on a ${whole ? 'set' : 'member'} edit (#15360)`, async () => {
      const { doc, blobs, slot } = await shareRoom();
      const path = `${slot.pathPrefix}/${WALL_GUID}`;
      for (const prop of ['SameKey', 'KeepFirst']) {
        collab.setPropertyValue(doc, path, 'Pset_WallDup', prop, { type: 'IfcLabel', value: 'Edited' });
      }
      const saved = await exportStepFromRoom(doc, blobs, `restore-${whole}`, (view, idOf) => {
        const id = idOf(WALL_GUID);
        if (whole) view.createPropertySet(id, 'Pset_WallDup', [{ name: 'SameKey', value: 'SecondVal', type: PropertyValueType.Label }]);
        else view.setProperty(id, 'Pset_WallDup', 'SameKey', 'SecondVal', PropertyValueType.Label);
      });
      assert.deepEqual(saved.psetsForGuid(WALL_GUID).filter(s => s.name === 'Pset_WallDup')
        .flatMap(s => s.properties.filter(p => p.name === 'SameKey').map(p => p.value)), ['FirstVal', 'SecondVal']);
      assert.equal(saved.omittedProperties.length, 1);
      assert.match(saved.omittedProperties[0]!, /Pset_WallDup\.KeepFirst/);
    });
  }

  it('allows a fresh write after the shared snapshot removed both source sets (#15360)', async () => {
    const { doc, blobs, slot } = await shareRoom();
    for (const prop of ['SameKey', 'KeepFirst']) {
      assert.ok(collab.deletePropertyValue(doc, `${slot.pathPrefix}/${WALL_GUID}`, 'Pset_WallDup', prop));
    }
    const saved = await exportStepFromRoom(doc, blobs, 'snapshot-delete', (view, idOf) => {
      view.setProperty(idOf(WALL_GUID), 'Pset_WallDup', 'SameKey', 'New', PropertyValueType.Label);
    });
    const sets = saved.psetsForGuid(WALL_GUID).filter(s => s.name === 'Pset_WallDup');
    assert.deepEqual(sets.flatMap(s => s.properties.map(p => [p.name, p.value])), [['SameKey', 'New']]);
    assert.deepEqual(saved.omittedProperties, []);
  });

  it('rechecks the surviving sets after a GlobalId detachment (#15360)', async () => {
    for (const third of [false, true]) {
      const step = third ? STEP.replace('#85=IFCRELDEFINESBYPROPERTIES', [
        "#110=IFCPROPERTYSINGLEVALUE('SameKey',$,IFCLABEL('ThirdVal'),$);",
        "#111=IFCPROPERTYSET('0psetw5000000000000000',$,'Pset_WallDup',$,(#110));",
        "#112=IFCRELDEFINESBYPROPERTIES('0rdbpw5000000000000000',$,$,$,(#50),#111);",
        '#85=IFCRELDEFINESBYPROPERTIES',
      ].join('\n')) : STEP;
      const { doc, blobs } = await shareRoom(step);
      const saved = await exportStepFromRoom(doc, blobs, `detach-${third}`, (view, idOf) => {
        const id = idOf(WALL_GUID);
        // A replayed journal can select a source GlobalId absent from the collapsed room set.
        view.applyMutations([{ id: 'detach', timestamp: 1, modelId: 'types', entityId: id,
          type: 'DETACH_PROPERTY_SET', psetName: 'Pset_WallDup', setGlobalId: '0psetw1000000000000000' }]);
        view.setProperty(id, 'Pset_WallDup', 'SameKey', 'New', PropertyValueType.Label);
      });
      const sets = saved.psetsForGuid(WALL_GUID).filter(s => s.name === 'Pset_WallDup');
      assert.deepEqual(sets.flatMap(s => s.properties.filter(p => p.name === 'SameKey').map(p => p.value)).sort(),
        third ? ['SecondVal', 'ThirdVal'] : ['New']);
      assert.equal(saved.omittedProperties.length, third ? 1 : 0);
    }
  });

  for (const snapshot of [false, true]) {
    it(`keeps a predefined rename destination after ${snapshot ? 'snapshot' : 'local'} deletion of its namesake (#15360)`, async () => {
      const { doc, blobs, slot } = await shareRoom();
      if (snapshot) assert.ok(collab.deletePropertyValue(doc, `${slot.pathPrefix}/${DOOR_TYPE_GUID}`, 'Lining', 'FireRating'));
      const saved = await exportStepFromRoom(doc, blobs, `rename-lining-${snapshot}`, (view, idOf) => {
        const id = idOf(DOOR_TYPE_GUID);
        if (!snapshot) view.deletePropertySet(id, 'Lining');
        view.renameProperty([id], { psetName: 'Pset_DoorPartialNull' }, { psetName: 'Lining' });
      });
      const sets = saved.psetsForGuid(DOOR_TYPE_GUID);
      assert.deepEqual(sets.filter(s => s.name === 'Lining').map(s => [s.globalId, s.predefined]),
        [['0linin0000000000000000', true]]);
      const source = sets.find(s => s.name === 'Pset_DoorPartialNull');
      assert.equal(source?.globalId, '0psetd1000000000000000');
      assert.equal(source?.properties.find(p => p.name === 'Present')?.value, 'x');
      assert.equal(saved.omittedProperties.length, 1);
      assert.match(saved.omittedProperties[0]!, /Pset_DoorPartialNull -> Lining .*predefined/);
    });
  }

  it('keeps a predefined namesake when an ordinary set is detached (#15360)', async () => {
    const { doc, blobs } = await shareRoom();
    const saved = await exportStepFromRoom(doc, blobs, 'detach-lining', (view, idOf) => {
      view.applyMutations([{ id: 'detach', timestamp: 1, modelId: 'types', entityId: idOf(DOOR_TYPE_GUID),
        type: 'DETACH_PROPERTY_SET', psetName: 'Lining', setGlobalId: '0pset30000000000000000' }]);
    });
    const sets = saved.psetsForGuid(DOOR_TYPE_GUID).filter(s => s.name === 'Lining');
    assert.deepEqual(sets.map(s => s.globalId), ['0linin0000000000000000']);
  });

  it('keeps duplicates protected after a rejected legacy delete (#15360)', async () => {
    const { doc, blobs, slot } = await shareRoom();
    doc.getMap<unknown>('meta').delete(`stepTypeOwnPsets:${slot.slotId}`);
    collab.deletePropertyValue(doc, `${slot.pathPrefix}/${WALL_TYPE_GUID}`, 'Pset_SharedName', 'PropA');
    const saved = await exportStepFromRoom(doc, blobs, 'protected-delete', (view, idOf) => {
      const id = idOf(WALL_TYPE_GUID);
      view.deletePropertySet(id, 'Pset_SharedName');
      view.setProperty(id, 'Pset_SharedName', 'SameKey', 'New', PropertyValueType.Label);
    });
    const sets = saved.psetsForGuid(WALL_TYPE_GUID).filter(s => s.name === 'Pset_SharedName');
    assert.deepEqual(sets.flatMap(s => s.properties.filter(p => p.name === 'SameKey').map(p => p.value)), ['FromOwn', 'FromRel']);
    assert.ok(saved.omittedProperties.some(m => m.includes('Pset_SharedName.SameKey')));
  });

  it('keeps explicit integer edits even when the digits round to the same number as the source (#15360, #15485)', async () => {
    const { doc, blobs, slot } = await shareRoom();
    const path = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
    // The file contains 9007199254740993. Only old numeric snapshots lost the last digit.
    for (const value of ['9007199254740992', 42]) {
      collab.setPropertyValue(doc, path, 'Pset_WallTypeOwn', 'BigId', { type: 'IfcInteger', value });
      const saved = await exportStepFromRoom(doc, blobs, `integer-edit-${value}`);
      assert.equal(saved.hasPendingChanges, true);
      assert.ok(saved.text.includes(`'BigId',$,IFCINTEGER(${value})`));
    }
  });

  it('newly seeded room keeps unmodified own/predefined sets and deletes an own type set removed by a guest', async () => {
    const { doc, blobs, slot } = await shareRoom();
    const wallTypePath = `${slot.pathPrefix}/${WALL_TYPE_GUID}`;
    const doorTypePath = `${slot.pathPrefix}/${DOOR_TYPE_GUID}`;

    const unmodified = await exportStepFromRoom(doc, blobs, 'new-keep');
    assert.equal(unmodified.hasPendingChanges, false);
    assert.deepEqual(unmodified.omittedProperties, []);
    assert.match(unmodified.text, /IFCINTEGER\(9007199254740993\)/);
    assert.deepEqual(unmodified.psetNamesForGuid(WALL_TYPE_GUID), ['Pset_WallTypeOwn', 'Pset_SharedName', 'Pset_WallTypeRel', 'Pset_SharedName']);
    assert.deepEqual(unmodified.psetNamesForGuid(DOOR_TYPE_GUID), ['Lining', 'Lining', 'Pset_DoorPartialNull', 'Pset_DoorAllNull']);
    const propsOf = (guid: string, name: string) =>
      unmodified.psetsForGuid(guid)
        .filter((s) => s.name === name)
        .flatMap((s) => s.properties.map((p) => [p.name, p.value]));
    assert.deepEqual(propsOf(WALL_GUID, 'Pset_WallDup'), [
      ['SameKey', 'FirstVal'],
      ['KeepFirst', 'Early'],
      ['SameKey', 'SecondVal'],
      ['KeepFirst', null],
    ]);
    assert.deepEqual(propsOf(WALL_GUID, 'Pset_WallPartialNull'), [['Present', 'x'], ['EmptyVal', null]]);
    assert.deepEqual(propsOf(WALL_GUID, 'Pset_WallAllNull'), [['OnlyEmpty', null]]);
    assert.deepEqual(propsOf(DOOR_TYPE_GUID, 'Pset_DoorPartialNull'), [['Present', 'x'], ['EmptyVal', null]]);
    assert.deepEqual(propsOf(DOOR_TYPE_GUID, 'Pset_DoorAllNull'), [['OnlyEmpty', null]]);
    assert.deepEqual(propsOf(WALL_TYPE_GUID, 'Pset_SharedName'), [
      ['PropA', 'FromOwn'],
      ['SameKey', 'FromOwn'],
      ['PropB', 'FromRel'],
      ['SameKey', 'FromRel'],
    ]);

    // Deleting an ordinary set sharing a name with a predefined set ('Lining') via live roomView replay succeeds and keeps predefined #69
    const replayDeleteBesidePredefined = await exportStepFromRoom(doc, blobs, 'new-replay-beside-predefined', (roomView, roomIdForGuid) => {
      roomView.deletePropertySet(roomIdForGuid(DOOR_TYPE_GUID), 'Lining');
    });
    const doorSetsReplay = replayDeleteBesidePredefined.psetsForGuid(DOOR_TYPE_GUID);
    assert.equal(doorSetsReplay.filter((s) => s.name === 'Lining').length, 1);
    assert.equal(doorSetsReplay.find((s) => s.name === 'Lining')?.predefined, true);

    // Editing a duplicated same-named property (Pset_SharedName.SameKey) via setProperty, createPropertySet, or Yjs reports ambiguity instead of corrupting #73
    const replayAmbiguousEdit = await exportStepFromRoom(doc, blobs, 'new-replay-ambiguous', (roomView, roomIdForGuid) => {
      roomView.setProperty(roomIdForGuid(WALL_TYPE_GUID), 'Pset_SharedName', 'SameKey', 'Edited', PropertyValueType.Label);
    });
    assert.equal(replayAmbiguousEdit.omittedProperties.length, 1);
    assert.match(replayAmbiguousEdit.omittedProperties[0]!, /Pset_SharedName\.SameKey/);
    assert.deepEqual(
      replayAmbiguousEdit.psetsForGuid(WALL_TYPE_GUID)
        .filter((s) => s.name === 'Pset_SharedName')
        .flatMap((s) => s.properties.map((p) => [p.name, p.value])),
      [['PropA', 'FromOwn'], ['SameKey', 'FromOwn'], ['PropB', 'FromRel'], ['SameKey', 'FromRel']],
    );

    const replayCreateSetAmbiguous = await exportStepFromRoom(doc, blobs, 'new-replay-create-set-ambiguous', (roomView, roomIdForGuid) => {
      roomView.createPropertySet(roomIdForGuid(WALL_TYPE_GUID), 'Pset_SharedName', [
        { name: 'SameKey', value: 'Edited', type: PropertyValueType.Label },
      ]);
    });
    assert.equal(replayCreateSetAmbiguous.omittedProperties.length, 1);
    assert.match(replayCreateSetAmbiguous.omittedProperties[0]!, /Pset_SharedName\.SameKey/);
    assert.deepEqual(
      replayCreateSetAmbiguous.psetsForGuid(WALL_TYPE_GUID)
        .filter((s) => s.name === 'Pset_SharedName')
        .flatMap((s) => s.properties.map((p) => [p.name, p.value])),
      [['PropA', 'FromOwn'], ['SameKey', 'FromOwn'], ['PropB', 'FromRel'], ['SameKey', 'FromRel']],
    );

    // Renaming a duplicated property (Pset_SharedName.SameKey) in a new room skips the rename pair atomically and reports ambiguity
    const renameAmbiguousProp = await exportStepFromRoom(doc, blobs, 'new-rename-ambiguous-prop', (roomView, roomIdForGuid) => {
      roomView.renameProperty(
        [roomIdForGuid(WALL_TYPE_GUID)],
        { psetName: 'Pset_SharedName', propName: 'SameKey' },
        { psetName: 'Pset_SharedName', propName: 'SameKeyRenamed' },
      );
    });
    assert.equal(renameAmbiguousProp.omittedProperties.length, 1);
    assert.match(renameAmbiguousProp.omittedProperties[0]!, /Pset_SharedName\.SameKey -> Pset_SharedName\.SameKeyRenamed/);
    assert.deepEqual(
      renameAmbiguousProp.psetsForGuid(WALL_TYPE_GUID)
        .filter((s) => s.name === 'Pset_SharedName')
        .flatMap((s) => s.properties.map((p) => [p.name, p.value])),
      [['PropA', 'FromOwn'], ['SameKey', 'FromOwn'], ['PropB', 'FromRel'], ['SameKey', 'FromRel']],
    );

    // Renaming an ambiguous set (Pset_SharedName -> Pset_Fresh), a unique prop inside it (PropB -> Fresh),
    // moving a prop into it, or renaming a set sharing a name with a predefined set ('Lining') must skip + report instead of throwing (ASTRA 1 #2)
    const renameAmbiguousSet = await exportStepFromRoom(doc, blobs, 'new-rename-ambiguous-set', (roomView, roomIdForGuid) => {
      roomView.renameProperty([roomIdForGuid(WALL_TYPE_GUID)], { psetName: 'Pset_SharedName' }, { psetName: 'Pset_Fresh' });
    });
    assert.equal(renameAmbiguousSet.omittedProperties.length, 1);
    assert.match(renameAmbiguousSet.omittedProperties[0]!, /Pset_SharedName -> Pset_Fresh/);
    assert.ok(!renameAmbiguousSet.psetNamesForGuid(WALL_TYPE_GUID).includes('Pset_Fresh'));

    const renameUniquePropInAmbiguousSet = await exportStepFromRoom(doc, blobs, 'new-rename-unique-in-ambiguous-set', (roomView, roomIdForGuid) => {
      roomView.renameProperty(
        [roomIdForGuid(WALL_TYPE_GUID)],
        { psetName: 'Pset_SharedName', propName: 'PropB' },
        { psetName: 'Pset_SharedName', propName: 'Fresh' },
      );
    });
    assert.equal(renameUniquePropInAmbiguousSet.omittedProperties.length, 1);
    assert.match(renameUniquePropInAmbiguousSet.omittedProperties[0]!, /Pset_SharedName\.PropB -> Pset_SharedName\.Fresh/);
    assert.deepEqual(
      renameUniquePropInAmbiguousSet.psetsForGuid(WALL_TYPE_GUID)
        .filter((s) => s.name === 'Pset_SharedName')
        .flatMap((s) => s.properties.map((p) => [p.name, p.value])),
      [['PropA', 'FromOwn'], ['SameKey', 'FromOwn'], ['PropB', 'FromRel'], ['SameKey', 'FromRel']],
    );

    const renameIntoAmbiguousSet = await exportStepFromRoom(doc, blobs, 'new-rename-into-ambiguous-set', (roomView, roomIdForGuid) => {
      roomView.renameProperty(
        [roomIdForGuid(WALL_TYPE_GUID)],
        { psetName: 'Pset_WallTypeRel', propName: 'AcousticRating' },
        { psetName: 'Pset_SharedName', propName: 'AcousticRating' },
      );
    });
    assert.equal(renameIntoAmbiguousSet.omittedProperties.length, 1);
    assert.match(renameIntoAmbiguousSet.omittedProperties[0]!, /Pset_WallTypeRel\.AcousticRating -> Pset_SharedName\.AcousticRating/);
    assert.equal(
      renameIntoAmbiguousSet.psetsForGuid(WALL_TYPE_GUID).find((s) => s.name === 'Pset_WallTypeRel')?.properties[0]?.value,
      'Rw52',
    );

    const renameBesidePredefinedSet = await exportStepFromRoom(doc, blobs, 'new-rename-beside-predefined', (roomView, roomIdForGuid) => {
      roomView.renameProperty([roomIdForGuid(DOOR_TYPE_GUID)], { psetName: 'Lining' }, { psetName: 'LiningFresh' });
    });
    assert.equal(renameBesidePredefinedSet.omittedProperties.length, 1);
    assert.match(renameBesidePredefinedSet.omittedProperties[0]!, /Lining -> LiningFresh/);
    assert.equal(renameBesidePredefinedSet.psetsForGuid(DOOR_TYPE_GUID).filter((s) => s.name === 'Lining').length, 2);

    // Changing SameKey and changing it back in the same session produces no false omission warning,
    // and a follow-up createPropertySet adding only BrandNew is NOT blocked by SameKey's unchanged overlay row (ASTRA 1 #1)
    const replayRoundtripAmbiguous = await exportStepFromRoom(doc, blobs, 'new-replay-ambiguous-roundtrip', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_TYPE_GUID);
      roomView.setProperty(id, 'Pset_SharedName', 'SameKey', 'Edited', PropertyValueType.Label);
      roomView.setProperty(id, 'Pset_SharedName', 'SameKey', 'FromRel', PropertyValueType.Label);
      roomView.createPropertySet(id, 'Pset_SharedName', [
        { name: 'BrandNew', value: 'Fresh', type: PropertyValueType.Label },
      ]);
    });
    assert.deepEqual(replayRoundtripAmbiguous.omittedProperties, []);
    assert.ok(
      replayRoundtripAmbiguous.viewPsetsForSource(64)
        .filter((s) => s.name === 'Pset_SharedName')
        .some((s) => s.properties.some((p) => p.name === 'BrandNew' && p.value === 'Fresh')),
    );

    const written = replayRoundtripAmbiguous.psetsForGuid(WALL_TYPE_GUID)
      .filter(set => set.name === 'Pset_SharedName')
      .flatMap(set => set.properties);
    assert.deepEqual(written.filter(p => p.name === 'BrandNew').map(p => p.value), ['Fresh']);
    assert.deepEqual(written.filter(p => p.name === 'SameKey').map(p => p.value).sort(), ['FromOwn', 'FromRel']);

    // Same SameKey round-trip + createPropertySet on Wall #50 Pset_WallDup verifies full STEP round-trip of BrandNew
    const replayRoundtripWallDup = await exportStepFromRoom(doc, blobs, 'new-replay-walldup-roundtrip', (roomView, roomIdForGuid) => {
      const id = roomIdForGuid(WALL_GUID);
      roomView.setProperty(id, 'Pset_WallDup', 'SameKey', 'Edited', PropertyValueType.Label);
      roomView.setProperty(id, 'Pset_WallDup', 'SameKey', 'SecondVal', PropertyValueType.Label);
      roomView.createPropertySet(id, 'Pset_WallDup', [
        { name: 'BrandNew', value: 'Fresh', type: PropertyValueType.Label },
      ]);
    });
    assert.deepEqual(replayRoundtripWallDup.omittedProperties, []);
    assert.ok(
      replayRoundtripWallDup.psetsForGuid(WALL_GUID)
        .filter((s) => s.name === 'Pset_WallDup')
        .some((s) => s.properties.some((p) => p.name === 'BrandNew' && p.value === 'Fresh')),
    );

    // Adding a brand-new property name to a duplicated set still works (not treated as ambiguous)
    const addBrandNewToDupSet = await exportStepFromRoom(doc, blobs, 'new-add-to-dup-set', (roomView, roomIdForGuid) => {
      roomView.setProperty(roomIdForGuid(WALL_GUID), 'Pset_WallDup', 'BrandNew', 'Fresh', PropertyValueType.Label);
    });
    assert.deepEqual(addBrandNewToDupSet.omittedProperties, []);
    assert.ok(
      addBrandNewToDupSet.psetsForGuid(WALL_GUID)
        .filter((s) => s.name === 'Pset_WallDup')
        .some((s) => s.properties.some((p) => p.name === 'BrandNew' && p.value === 'Fresh')),
    );

    // Room seeded before #15100 holds the rounded number 9007199254740992 for IFCINTEGER(9007199254740993):
    // untouched export must report zero pending changes and keep 9007199254740993 in STEP
    collab.setPropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'BigId', { type: 'IfcInteger', value: 9007199254740992 });
    const pre15100BigInt = await exportStepFromRoom(doc, blobs, 'pre-15100-bigint');
    assert.equal(pre15100BigInt.hasPendingChanges, false);
    assert.match(pre15100BigInt.text, /IFCINTEGER\(9007199254740993\)/);
    collab.setPropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'BigId', { type: 'IfcInteger', value: '9007199254740993' });

    collab.setPropertyValue(doc, wallTypePath, 'Pset_SharedName', 'SameKey', { type: 'IfcLabel', value: 'Edited' });
    const snapshotAmbiguousEdit = await exportStepFromRoom(doc, blobs, 'new-snapshot-ambiguous');
    assert.equal(snapshotAmbiguousEdit.omittedProperties.length, 1);
    assert.match(snapshotAmbiguousEdit.omittedProperties[0]!, /Pset_SharedName\.SameKey/);
    assert.deepEqual(
      snapshotAmbiguousEdit.psetsForGuid(WALL_TYPE_GUID)
        .filter((s) => s.name === 'Pset_SharedName')
        .flatMap((s) => s.properties.map((p) => [p.name, p.value])),
      [['PropA', 'FromOwn'], ['SameKey', 'FromOwn'], ['PropB', 'FromRel'], ['SameKey', 'FromRel']],
    );

    // Guest genuinely deletes Pset_WallTypeOwn, ordinary 'Lining' beside predefined 'Lining', and the only seeded prop of Pset_DoorPartialNull ->
    // all three ordinary sets are removed without throwing while predefined 'Lining' and all-null Pset_DoorAllNull stay
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'ThermalTransmittance'), true);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'Reference'), true);
    assert.equal(collab.deletePropertyValue(doc, wallTypePath, 'Pset_WallTypeOwn', 'BigId'), true);
    assert.equal(collab.deletePropertyValue(doc, doorTypePath, 'Lining', 'FireRating'), true);
    assert.equal(collab.deletePropertyValue(doc, doorTypePath, 'Pset_DoorPartialNull', 'Present'), true);
    const deleted = await exportStepFromRoom(doc, blobs, 'new-delete-own');
    assert.ok(!deleted.psetNamesForGuid(WALL_TYPE_GUID).includes('Pset_WallTypeOwn'));
    assert.ok(deleted.psetNamesForGuid(WALL_TYPE_GUID).includes('Pset_WallTypeRel'));
    const doorSetsAfter = deleted.psetsForGuid(DOOR_TYPE_GUID);
    assert.deepEqual(doorSetsAfter.map((s) => s.name), ['Lining', 'Pset_DoorAllNull']);
    assert.equal(doorSetsAfter.find((s) => s.name === 'Lining')?.predefined, true);
  });
});
