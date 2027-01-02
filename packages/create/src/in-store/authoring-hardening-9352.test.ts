/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it, vi } from 'vitest';
import { RelationshipType, type IfcEntity } from '@ifc-lite/data';
import { EMPTY_SOURCE_BYTES, EntityExtractor, type EntityRef, type IfcDataStore } from '@ifc-lite/parser';
import { IfcCreator } from '../ifc-creator.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { addHostedElementInStore } from './hosted-element.js';
import { AnchorEntityReader, resolveSpatialAnchor } from './resolve-anchor.js';
import { readRelatedLists } from './resolve-relations.js';
import { duplicateInStore } from './duplicate.js';
import { resolveDuplicateSource } from './resolve-source.js';
import { readStoreyInventory } from './storey/storey-model.js';
import { addStoreyInStore } from './storey/storey-add.js';
import { levelTopFaceAbove } from './storey/storey-attached.js';
import { parse, session } from './__test__/storey-fixtures.oracle.js';

async function setup() {
  const creator = new IfcCreator({ Name: 'Authoring' });
  creator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
  const s = session(await parse(creator.toIfc().content));
  const home = readStoreyInventory(s.store, s.view).storeys[0].expressId;
  const wall = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
    { kind: 'wall', params: { Start: [0, 0, 0], End: [12, 0, 0], Thickness: .2, Height: 3 } });
  return { s, home, wall };
}

for (const kind of ['door', 'window'] as const) {
  it(`#9352 hosted ${kind} types distinguish an IFC enumeration from matching free text`, async () => {
    let { s, wall } = await setup();
    const field = kind === 'door' ? 'OperationType' : 'PartitioningType';
    const enumeration = kind === 'door' ? 'REVOLVING' : 'DOUBLE_PANEL_VERTICAL';
    const add = (offset: number, value: string) => addHostedElementInStore(s.store, s.editor, wall,
      kind === 'door' ? { kind, params: { Offset: offset, Width: .9, Height: 2.1, OperationType: value } }
        : { kind, params: { Offset: offset, Sill: .5, Width: .9, Height: 2.1, PartitioningType: value } }).expressId;
    const a = add(1, enumeration), b = add(3, enumeration.toLowerCase()), c = add(5, enumeration);
    const typeOf = (id: number) => {
      const type = readRelatedLists(s.store, 'IfcRelDefinesByType', s.view).find(r => r.relatedIds.includes(id))?.relatingId;
      if (typeof type !== 'number') throw new Error(`The fixture fill #${id} needs a type assignment`);
      return type;
    };
    const first = typeOf(a), second = typeOf(b);
    expect(second).not.toBe(first);
    expect(typeOf(c)).toBe(first);
    const check = () => {
      const reader = new AnchorEntityReader(s.store, s.view);
      const value = (id: number, name: string) => { const row = reader.entity(id)!; return row.attributes[row.names.indexOf(name)]; };
      expect(String(value(first, field)).replace(/\./g, '')).toBe(enumeration);
      expect(String(value(second, field)).replace(/\./g, '')).toBe('USERDEFINED');
      expect(value(second, `UserDefined${field}`)).toBe(enumeration.toLowerCase());
    };
    check();
    s = session(await parse(s.text()));
    check();
  });
}

it('#9352 an empty operation text has a distinct reusable door type through reopen', async () => {
  const { s, wall } = await setup();
  const make = (offset: number, OperationType: string) => addHostedElementInStore(s.store, s.editor, wall,
    { kind: 'door', params: { Offset: offset, Width: .9, Height: 2.1, OperationType } }).expressId;
  const a = make(1, 'SINGLE_SWING_LEFT'), b = make(3, ''), c = make(5, '');
  const check = (current: typeof s) => {
    const types = readRelatedLists(current.store, 'IfcRelDefinesByType', current.view);
    const typeOf = (id: number) => types.find(r => r.relatedIds.includes(id))!.relatingId;
    expect(typeOf(b)).not.toBe(typeOf(a));
    expect(typeOf(c)).toBe(typeOf(b));
  };
  check(s);
  check(session(await parse(s.text())));
});

it('#9352 duplicate refuses an incomplete external association before writing', async () => {
  const { s, wall } = await setup();
  const source = resolveDuplicateSource(s.store, wall, s.editor);
  const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
  const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`], `#${type.expressId}`]);
  source.associations = [{ relType: 'IfcRelDefinesByType', relId: rel.expressId, relatingExpressId: type.expressId,
    ownerHistoryId: null, name: null, description: null }];
  const before = s.snapshot();
  expect(() => duplicateInStore(s.editor, source)).toThrow(/relatedIds/);
  expect(s.snapshot()).toEqual(before);
});

it('#9352 duplicate still replays a material association that carries only relId', async () => {
  const { s, wall } = await setup();
  const source = resolveDuplicateSource(s.store, wall, s.editor);
  const material = s.editor.addEntity('IfcMaterial', ['Concrete', null, null]);
  const rel = s.editor.addEntity('IfcRelAssociatesMaterial', ['0000000000000000000003', null, null, null, [`#${wall}`], `#${material.expressId}`]);
  source.associations = [{ relType: 'IfcRelAssociatesMaterial', relId: rel.expressId, relatingExpressId: material.expressId,
    ownerHistoryId: null, name: null, description: null }];
  const duplicate = duplicateInStore(s.editor, source);
  const check = (current: typeof s) => {
    const replays = readRelatedLists(current.store, 'IfcRelAssociatesMaterial', current.view)
      .filter(r => r.relatedIds.includes(duplicate.newId));
    expect(replays).toHaveLength(1);
    expect(replays[0].relId).not.toBe(rel.expressId);
    expect(replays[0].relatedIds).toEqual([duplicate.newId]);
    expect(replays[0].relatingId).toBe(material.expressId);
    expect(duplicate.associationRelIds).toContain(replays[0].relId);
  };
  check(s);
  check(session(await parse(s.text())));
});

it.each(['delete', 'remove member', 'retype storey'])('#14903 a room copy respects a spatial edit (%s)', async (edit) => {
  const { s: built, wall, home } = await setup();
  const s = session(await parse(built.text()));
  const relation = readStoreyInventory(s.store, s.view).incoming.get(wall)![0].id;
  s.store.sharedFile = { schemaVersion: 'IFC4', records: new Map() };
  expect(resolveDuplicateSource(s.store, wall, s.editor).storeyId).toBe(home);
  if (edit === 'retype storey') expect(s.editor.setEntityType(home, 'IfcBuilding')).toBe(true);
  else if (edit === 'delete') s.editor.removeEntity(relation);
  else s.editor.setPositionalAttribute(relation, 4, []);
  expect(resolveDuplicateSource(s.store, wall, s.editor).storeyId).toBeNull();
});

it('#9352 a source nested part follows its host through a new containment', async () => {
  let { s, home, wall } = await setup();
  const placement = new AnchorEntityReader(s.store, s.view).entity(wall)!.attributes[5];
  if (typeof placement !== 'string' && typeof placement !== 'number') throw new Error('The fixture wall needs a placement reference');
  const part = s.editor.addEntity('IfcBuildingElementProxy', ['0000000000000000000001', null, 'Part', null, null,
    placement, null, null, '.NOTDEFINED.']).expressId;
  const nest = s.editor.addEntity('IfcRelNests', ['0000000000000000000002', null, null, null, `#${wall}`, [`#${part}`]]).expressId;
  s = session(await parse(s.text()));
  const other = addStoreyInStore(s.store, s.editor, { Name: 'Other', Elevation: 4 }).storeyId;
  for (const rel of readStoreyInventory(s.store, s.view).incoming.get(wall) ?? []) s.editor.removeEntity(rel.id);
  s.editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000003', null, null, null, [`#${wall}`], `#${other}`]);
  // Nests is an independent graph edge kind. A source reader must not rely
  // on the TS parser's optional Aggregates alias for that same relationship.
  const inverse = s.store.relationships.inverse, edges = inverse.getEdges.bind(inverse);
  const nativeKinds = vi.spyOn(inverse, 'getEdges').mockImplementation((id, kind) =>
    edges(id, kind).filter(edge => kind !== RelationshipType.Aggregates || edge.relationshipId !== nest));
  try { expect(resolveDuplicateSource(s.store, part, s.editor).storeyId).toBe(other); }
  finally { nativeKinds.mockRestore(); }
  expect(home).not.toBe(other);
});

it('#9352 a level X-aligned beam without RefDirection uses the IFC default projection axis', async () => {
  const { s, home } = await setup();
  const beam = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
    { kind: 'beam', params: { Start: [0, 3, 2.8], End: [5, 3, 2.8], Width: .2, Height: .4 } });
  const reader = new AnchorEntityReader(s.store, s.view);
  const placement = reader.entity(Number(String(reader.entity(beam)!.attributes[5]).replace('#', '')))!;
  const axis = Number(String(placement.attributes[1]).replace('#', ''));
  s.editor.setPositionalAttribute(axis, 2, null);
  expect(levelTopFaceAbove({ dataStore: s.store, view: s.view, editor: s.editor }, beam, 'linear')).toBeCloseTo(.2, 8);
});

function roomStoreWithTypeRel(
  base: IfcDataStore,
  relId: number,
  relMembers: readonly number[] | null,
  typeId: number,
  relType = 'IfcRelDefinesByType',
): IfcDataStore {
  const extractor = new EntityExtractor(base.source);
  const records = new Map<number, Pick<IfcEntity, 'type' | 'attributes'>>();
  for (const ref of base.entityIndex.byId.values()) {
    const entity = extractor.extractEntity(ref);
    if (entity) records.set(ref.expressId, { type: entity.type, attributes: entity.attributes });
  }
  if (relMembers === null) {
    records.delete(relId);
  } else {
    records.set(relId, {
      type: relType,
      attributes: ['0000000000000000000002', null, null, null, relMembers.map(id => `#${id}`), `#${typeId}`],
    });
  }
  return {
    ...base,
    source: EMPTY_SOURCE_BYTES,
    entityIndex: { byId: new Map<number, EntityRef>(), byType: base.entityIndex.byType },
    deferredEntityIndex: undefined,
    sharedFile: { schemaVersion: 'IFC4', records },
  };
}

for (const spoofShared of [false, true] as const) {
  for (const list of ['empty', 'missing source', 'missing other', 'extra'] as const) {
    it(`#9352 duplicate refuses ${list} relatedIds on a parsed type relationship${spoofShared ? ' even with sharedRecord set' : ''} before writing`, async () => {
      let { s, wall, home } = await setup();
      const other = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
        { kind: 'wall', params: { Start: [0, 2, 0], End: [12, 2, 0], Thickness: .2, Height: 3 } });
      const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
      const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`, `#${other}`], `#${type.expressId}`]);
      s = session(await parse(s.text()));
      expect(s.editor.getNewEntity(rel.expressId)).toBeNull();
      const source = resolveDuplicateSource(s.store, wall, s.editor);
      const association = source.associations!.find(a => a.relId === rel.expressId)!;
      expect(association.relatedIds).toEqual([wall, other]);
      association.relatedIds = list === 'empty' ? [] : list === 'missing source' ? [other]
        : list === 'missing other' ? [wall] : [wall, other, home];
      if (spoofShared) Object.assign(association, { sharedRecord: true });
      const before = s.snapshot(), text = s.text();
      expect(() => duplicateInStore(s.editor, source)).toThrow(/relatedIds/);
      expect(s.snapshot()).toEqual(before);
      expect(s.text()).toBe(text);
    });
  }
}

it('#9352 duplicate checks parsed type members even when sharedFile has a partial record', async () => {
  let { s, wall, home } = await setup();
  const other = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
    { kind: 'wall', params: { Start: [0, 2, 0], End: [12, 2, 0], Thickness: .2, Height: 3 } });
  const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
  const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`, `#${other}`], `#${type.expressId}`]);
  s = session(await parse(s.text()));
  s.store.sharedFile = {
    schemaVersion: 'IFC4',
    records: new Map([[rel.expressId, {
      type: 'IfcRelDefinesByType',
      attributes: ['0000000000000000000002', null, null, null, [`#${wall}`], `#${type.expressId}`],
    }]]),
  };
  const source = resolveDuplicateSource(s.store, wall, s.editor);
  const association = source.associations!.find(a => a.relId === rel.expressId)!;
  expect(association.relatedIds).toEqual([wall, other]);
  association.relatedIds = [wall];
  const before = s.snapshot(), text = s.text();
  expect(() => duplicateInStore(s.editor, source)).toThrow(/relatedIds/);
  expect(s.snapshot()).toEqual(before);
  expect(s.text()).toBe(text);
});

for (const list of ['empty', 'missing source', 'missing other', 'extra'] as const) {
  it(`#9352 duplicate refuses ${list} relatedIds on a rebuilt room type relationship before writing`, async () => {
    let { s, wall, home } = await setup();
    const other = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
      { kind: 'wall', params: { Start: [0, 2, 0], End: [12, 2, 0], Thickness: .2, Height: 3 } });
    const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
    const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`, `#${other}`], `#${type.expressId}`]);
    s = session(await parse(s.text()));
    const room = session(roomStoreWithTypeRel(s.store, rel.expressId, [wall, other], type.expressId));
    const source = resolveDuplicateSource(room.store, wall, room.editor);
    const association = source.associations!.find(a => a.relId === rel.expressId)!;
    expect(association.relatedIds).toEqual([wall, other]);
    association.relatedIds = list === 'empty' ? [] : list === 'missing source' ? [other]
      : list === 'missing other' ? [wall] : [wall, other, home];
    Object.assign(association, { sharedRecord: true });
    const before = room.snapshot();
    expect(() => duplicateInStore(room.editor, source)).toThrow(/relatedIds/);
    expect(room.snapshot()).toEqual(before);
  });
}

it('#9352 duplicate refuses a missing or wrong-class room type relationship before writing', async () => {
  let { s, wall, home } = await setup();
  const other = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
    { kind: 'wall', params: { Start: [0, 2, 0], End: [12, 2, 0], Thickness: .2, Height: 3 } });
  const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
  const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`, `#${other}`], `#${type.expressId}`]);
  s = session(await parse(s.text()));
  const source = resolveDuplicateSource(s.store, wall, s.editor);
  for (const room of [
    session(roomStoreWithTypeRel(s.store, rel.expressId, null, type.expressId)),
    session(roomStoreWithTypeRel(s.store, rel.expressId, [wall, other], type.expressId, 'IfcRelAssociatesMaterial')),
  ]) {
    const before = room.snapshot();
    expect(() => duplicateInStore(room.editor, source)).toThrow(/relatedIds/);
    expect(room.snapshot()).toEqual(before);
  }
});

it('#9352 complete rebuilt room type members survive repeated copies', async () => {
  let { s, wall, home } = await setup();
  const other = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
    { kind: 'wall', params: { Start: [0, 2, 0], End: [12, 2, 0], Thickness: .2, Height: 3 } });
  const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
  const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`, `#${other}`], `#${type.expressId}`]);
  s = session(await parse(s.text()));
  const room = session(roomStoreWithTypeRel(s.store, rel.expressId, [wall, other], type.expressId));
  const source = resolveDuplicateSource(room.store, wall, room.editor);
  const first = duplicateInStore(room.editor, source).newId;
  const second = duplicateInStore(room.editor, source).newId;
  expect(room.view.getPositionalMutationsForEntity(rel.expressId)?.get(4))
    .toEqual([`#${wall}`, `#${other}`, `#${first}`, `#${second}`]);
});

it('#9352 complete parsed type members survive repeated copies and export/reopen', async () => {
  let { s, wall, home } = await setup();
  const other = addOrdinaryElementInStore(s.editor, d => resolveSpatialAnchor(s.store, home, d.getMutationView()),
    { kind: 'wall', params: { Start: [0, 2, 0], End: [12, 2, 0], Thickness: .2, Height: 3 } });
  const type = s.editor.addEntity('IfcWallType', ['0000000000000000000001', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
  const rel = s.editor.addEntity('IfcRelDefinesByType', ['0000000000000000000002', null, null, null, [`#${wall}`, `#${other}`], `#${type.expressId}`]);
  s = session(await parse(s.text()));
  const source = resolveDuplicateSource(s.store, wall, s.editor);
  const materialize = vi.spyOn(s.store.source, 'materialize');
  const copies: number[] = [];
  try {
    copies.push(duplicateInStore(s.editor, source).newId);
    // Reusing the same snapshot must keep the earlier live extension.
    copies.push(duplicateInStore(s.editor, source).newId);
    expect(materialize).not.toHaveBeenCalled();
  } finally { materialize.mockRestore(); }
  s = session(await parse(s.text()));
  expect(readRelatedLists(s.store, 'IfcRelDefinesByType', s.view).find(row => row.relId === rel.expressId)?.relatedIds)
    .toEqual([wall, other, ...copies]);
});
