/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14891 follow-up: splitting a room carries every non-area property of the
 * original room's `Pset_SpaceCommon` (such as `PubliclyAccessible`, a custom
 * `Reference`, `IsExternal = true` when `PredefinedType` is `$`, and
 * structured IFC property subtypes: list, enumerated, bounded, table,
 * reference, complex) onto the new room while keeping `#14893` / `#14921`
 * area rules and `.EXTERNAL.` -> `IsExternal = true` intact.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { STOREY, candidate, face, missingRefs, open, type Session } from './__test__/room-relations.oracle.js';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { splitElementInStore } from './element-split.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';
import { asRef, refList } from './style-entity-reader.js';

const COMMON = 'Pset_SpaceCommon';

async function openRooms(text?: string): Promise<Session> {
  const s = await open(text);
  configureAuthoredQuantityReader(s.store, s.view);
  return s;
}

async function savedCommon(s: Session, id: number): Promise<Record<string, unknown>> {
  const { view } = await openRooms(s.save());
  const sets = view.getForEntity(id).filter(set => set.name === COMMON);
  expect(sets, `${COMMON} count on #${id}`).toHaveLength(1);
  return Object.fromEntries(sets[0].properties.map(({ name, value }) => [
    name,
    typeof value === 'number' ? Number(value.toFixed(6)) : value,
  ]));
}

/** Read the exact STEP lines of every property member in `id`'s exported `Pset_SpaceCommon`. */
async function exportedCommonMemberLines(text: string, id: number): Promise<Map<string, string>> {
  const { store } = await openRooms(text);
  const reader = new AnchorEntityReader(store, null);
  const psetIds = [...reader.ids('IFCRELDEFINESBYPROPERTIES')].flatMap(relId => {
    const rel = reader.entity(relId);
    if (!rel || !refList(rel.attributes[4]).includes(id)) return [];
    const defId = asRef(rel.attributes[5]);
    const def = defId === null ? null : reader.entity(defId);
    return def?.type.toUpperCase() === 'IFCPROPERTYSET' && def.attributes[2] === COMMON ? [defId!] : [];
  });
  expect(psetIds, `exported ${COMMON} definitions on #${id}`).toHaveLength(1);
  const memberIds = refList(reader.entity(psetIds[0])?.attributes[4]);
  const linesById = new Map(text.split('\n').flatMap(line => {
    const match = /^#(\d+)=(.+);$/.exec(line.trim());
    return match ? [[Number(match[1]), match[2]] as const] : [];
  }));
  const members = new Map<string, string>();
  for (const memberId of memberIds) {
    const entity = reader.entity(memberId);
    const name = typeof entity?.attributes[0] === 'string' ? entity.attributes[0] : '';
    const raw = linesById.get(memberId);
    if (name && raw) members.set(name, raw);
  }
  return members;
}

async function seedRoom(origin: 'file' | 'session' | 'drawn', setup: (s: Session, room: number) => void) {
  const s = await openRooms();
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{
    outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Lobby', grossArea: 12, netArea: 12, derived: false,
  }]);
  // Clear PredefinedType so IsExternal is NOT implied by slot 9 (.EXTERNAL.).
  s.editor.setPositionalAttribute(room, 9, null);
  if (origin === 'drawn') {
    setup(s, room);
    return { s, room };
  }
  if (origin === 'file') {
    setup(s, room);
    return { s: await openRooms(s.save()), room };
  }
  const reopened = await openRooms(s.save());
  setup(reopened, room);
  return { s: reopened, room };
}

const ways = [
  {
    tool: 'split tool',
    cut: ({ store, view }: Session, room: number, draft = view) =>
      splitElementInStore(store, new StoreEditor(store, draft), room, { kind: 'slab', a: [22.5, 19], b: [22.5, 24] }).addedId,
    cutSecond: ({ store, view }: Session, room: number, draft = view) =>
      splitElementInStore(store, new StoreEditor(store, draft), room, { kind: 'slab', a: [23.25, 19], b: [23.25, 24] }).addedId,
  },
  {
    tool: 'room layout',
    cut: ({ store, view }: Session, room: number, draft = view) => {
      const { created } = syncRoomLayoutInStore(store, new StoreEditor(store, draft), [candidate(1, 20, 24, room)], [face(1, 20, 22.5), face(3, 22.5, 24)]);
      expect(created).toHaveLength(1);
      return created[0];
    },
    cutSecond: ({ store, view }: Session, room: number, draft = view) => {
      const { created } = syncRoomLayoutInStore(store, new StoreEditor(store, draft), [candidate(3, 22.5, 24, room)], [face(3, 22.5, 23.25), face(4, 23.25, 24)]);
      expect(created).toHaveLength(1);
      return created[0];
    },
  },
] as const;

describe.each(ways)('#14891 Pset_SpaceCommon carried by $tool', ({ cut, cutSecond }) => {
  describe.each(['file', 'session', 'drawn'] as const)('values from %s', origin => {
    it('keeps PubliclyAccessible, custom Reference, and IsExternal = true with no PredefinedType, while recalculating areas', async () => {
      const { s, room } = await seedRoom(origin, ({ view }, id) => {
        view.setProperty(id, COMMON, 'Reference', 'B-101', PropertyValueType.Label);
        view.setProperty(id, COMMON, 'IsExternal', true, PropertyValueType.Boolean);
        view.setProperty(id, COMMON, 'PubliclyAccessible', true, PropertyValueType.Boolean);
        view.setProperty(id, COMMON, 'OccupancyType', 'Office', PropertyValueType.Label);
        view.setProperty(id, COMMON, 'GrossPlannedArea', 20, PropertyValueType.Real);
      });

      const added = cut(s, room);
      expect(await savedCommon(s, room)).toEqual({
        Reference: 'B-101',
        IsExternal: true,
        PubliclyAccessible: true,
        OccupancyType: 'Office',
        GrossPlannedArea: 20,
        NetPlannedArea: 7.5,
      });
      expect(await savedCommon(s, added)).toEqual({
        Reference: 'B-101',
        IsExternal: true,
        PubliclyAccessible: true,
        OccupancyType: 'Office',
        GrossPlannedArea: 4.5,
        NetPlannedArea: 4.5,
      });
    });

    it('omits Reference when deleted from the original set', async () => {
      const { s, room } = await seedRoom(origin, ({ view }, id) => {
        view.deleteProperty(id, COMMON, 'Reference');
        view.setProperty(id, COMMON, 'PubliclyAccessible', true, PropertyValueType.Boolean);
      });
      const added = cut(s, room);
      const props = await savedCommon(s, added);
      expect(props.Reference).toBeUndefined();
      expect(props.PubliclyAccessible).toBe(true);
    });

    it('one undo reverts the split and leaves the original Pset_SpaceCommon intact, and re-applying restores it', async () => {
      const { s, room } = await seedRoom(origin, ({ view }, id) => {
        view.setProperty(id, COMMON, 'Reference', 'B-101', PropertyValueType.Label);
        view.setProperty(id, COMMON, 'IsExternal', true, PropertyValueType.Boolean);
        view.setProperty(id, COMMON, 'PubliclyAccessible', true, PropertyValueType.Boolean);
      });
      const before = await savedCommon(s, room);
      let added = 0;
      recordCompoundMutation(s.view, draft => { added = cut(s, room, draft); });
      expect(await savedCommon(s, added)).toMatchObject({ Reference: 'B-101', IsExternal: true, PubliclyAccessible: true });

      undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The split must record one compound'); });
      expect(s.view.hasNewEntity(added)).toBe(false);
      expect(await savedCommon(s, room)).toEqual(before);

      // Re-applying the split after undo restores all carried Pset_SpaceCommon properties on the new room.
      let redone = 0;
      recordCompoundMutation(s.view, draft => { redone = cut(s, room, draft); });
      expect(s.view.hasNewEntity(redone)).toBe(true);
      expect(await savedCommon(s, redone)).toMatchObject({ Reference: 'B-101', IsExternal: true, PubliclyAccessible: true });
    });
  });

  describe('EXTERNAL rooms always give the new room IsExternal = true', () => {
    it('does not attach a renamed flag under its old name when forcing IsExternal (#14891)', async () => {
      const { s, room } = await seedRoom('file', ({ editor, view }, id) => {
        editor.setPositionalAttribute(id, 9, '.EXTERNAL.');
        view.deleteProperty(id, COMMON, 'IsExternal');
        view.setProperty(id, COMMON, 'Reference', 'Terrace', PropertyValueType.Label);
        view.setProperty(id, 'Pset_X', 'LegacyFlag', true, PropertyValueType.Boolean);
      });
      s.view.renameProperty([room], { psetName: 'Pset_X', propName: 'LegacyFlag' }, { psetName: COMMON, propName: 'IsExternal' });
      const check = async (id: number) => {
        const reopened = await openRooms(s.save());
        const sets = reopened.view.getForEntity(id).filter(set => set.name === COMMON);
        expect(sets).toHaveLength(1);
        const members = sets[0].properties;
        expect(members.map(p => p.name).sort()).toEqual(['GrossPlannedArea', 'IsExternal', 'NetPlannedArea', 'Reference']);
        expect(Object.fromEntries(members.map(p => [p.name, p.value]))).toMatchObject({ IsExternal: true, Reference: 'Terrace' });
      };
      await check(room);
      const split = () => recordCompoundMutation(s.view, draft => cut(s, room, draft));
      const added = split();
      await check(added);
      undoRecordedMutationOperations(s.view, 1, () => { throw new Error('Expected a compound split'); });
      expect(s.view.hasNewEntity(added)).toBe(false);
      await check(room);
      const redone = split();
      await check(redone);
      const third = cutSecond(s, redone);
      await check(redone);
      await check(third);
    });

    it('drawn room set to EXTERNAL via setEntityType gives the new room IsExternal = true', async () => {
      const s = await openRooms();
      const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{
        outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Terrace', grossArea: 12, netArea: 12, derived: false,
      }]);
      s.editor.setEntityType(room, 'IfcSpace', { predefinedType: 'EXTERNAL' });
      const added = cut(s, room);
      expect((await savedCommon(s, added)).IsExternal).toBe(true);
    });

    it('splitting a new room a second time after setting it to EXTERNAL gives the third room IsExternal = true', async () => {
      const { s, room } = await seedRoom('drawn', ({ view }, id) => {
        view.setProperty(id, COMMON, 'PubliclyAccessible', true, PropertyValueType.Boolean);
      });
      const second = cut(s, room);
      s.editor.setEntityType(second, 'IfcSpace', { predefinedType: 'EXTERNAL' });
      const third = cutSecond(s, second);
      const thirdProps = await savedCommon(s, third);
      expect(thirdProps.IsExternal).toBe(true);
      expect(thirdProps.PubliclyAccessible).toBe(true);
    });

    it.each(['set to false', 'deleted'] as const)('EXTERNAL room with IsExternal %s still gives the new room IsExternal = true', async mode => {
      const { s, room } = await seedRoom('file', ({ editor, view }, id) => {
        editor.setPositionalAttribute(id, 9, '.EXTERNAL.');
        view.setProperty(id, COMMON, 'IsExternal', true, PropertyValueType.Boolean);
      });
      if (mode === 'set to false') s.view.setProperty(room, COMMON, 'IsExternal', false, PropertyValueType.Boolean);
      else s.view.deleteProperty(room, COMMON, 'IsExternal');

      const added = cut(s, room);
      const sourceProps = await savedCommon(s, room);
      expect(sourceProps.IsExternal).toBe(mode === 'set to false' ? false : undefined);
      expect((await savedCommon(s, added)).IsExternal).toBe(true);
    });
  });

  it('carries file Pset_SpaceCommon values and session edits without an on-demand property reader', async () => {
    const { s, room } = await seedRoom('file', ({ view }, id) => {
      view.setProperty(id, COMMON, 'Reference', 'C-303', PropertyValueType.Label);
      view.setProperty(id, COMMON, 'IsExternal', true, PropertyValueType.Boolean);
      view.setProperty(id, COMMON, 'PubliclyAccessible', true, PropertyValueType.Boolean);
    });
    const text = s.save();
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
    const bareView = new MutablePropertyView(null, 'm');
    bareView.setProperty(room, COMMON, 'OccupancyType', 'Atrium', PropertyValueType.Label);
    const added = cut({ store, view: bareView, editor: new StoreEditor(store, bareView), save: () => '' }, room, bareView);
    const saved = new TextDecoder().decode(new StepExporter(store, bareView).export({ schema: 'IFC4', applyMutations: true }).content);
    const reopened = await openRooms(saved);
    const sets = reopened.view.getForEntity(added).filter(set => set.name === COMMON);
    expect(sets).toHaveLength(1);
    const map = Object.fromEntries(sets[0].properties.map(({ name, value }) => [name, value]));
    expect(map).toMatchObject({ Reference: 'C-303', IsExternal: true, PubliclyAccessible: true, OccupancyType: 'Atrium' });
  });

  it('does not invent Reference or IsExternal for an area-only saved Pset_SpaceCommon without a property reader', async () => {
    const { s, room } = await seedRoom('file', ({ view }, id) => {
      view.deleteProperty(id, COMMON, 'Reference');
      view.deleteProperty(id, COMMON, 'IsExternal');
    });
    const text = s.save();

    const normal = await openRooms(text);
    const normalAdded = cut(normal, room);
    const normalMap = await savedCommon(normal, normalAdded);

    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
    const bareView = new MutablePropertyView(null, 'm');
    const bareAdded = cut({ store, view: bareView, editor: new StoreEditor(store, bareView), save: () => '' }, room, bareView);
    const bareSaved = new TextDecoder().decode(new StepExporter(store, bareView).export({ schema: 'IFC4', applyMutations: true }).content);
    const bareReopened = await openRooms(bareSaved);
    const bareSets = bareReopened.view.getForEntity(bareAdded).filter(set => set.name === COMMON);
    expect(bareSets).toHaveLength(1);
    const bareMap = Object.fromEntries(bareSets[0].properties.map(({ name, value }) => [
      name,
      typeof value === 'number' ? Number(value.toFixed(6)) : value,
    ]));

    expect(Object.keys(normalMap).sort()).toEqual(['GrossPlannedArea', 'NetPlannedArea']);
    expect(bareMap).toEqual(normalMap);
  });

  describe('structured Pset_SpaceCommon properties keep their IFC class and values on export', () => {
    const EXTRA_RECORDS = [
      "#9001=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);",
      "#9002=IFCPROPERTYENUMERATION('FireClassEnum',(IFCLABEL('A'),IFCLABEL('B')),$);",
      "#9003=IFCPROPERTYENUMERATEDVALUE('FireClass',$,(IFCLABEL('A')),#9002);",
      "#9004=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(2.),IFCREAL(1.),$,$);",
      "#9005=IFCPROPERTYTABLEVALUE('Curve',$,(IFCREAL(1.),IFCREAL(2.)),(IFCREAL(10.),IFCREAL(20.)),$,$,$,$);",
      "#9006=IFCDOCUMENTREFERENCE($,$,'Spec',$,$);",
      "#9007=IFCPROPERTYREFERENCEVALUE('Doc',$,$,#9006);",
      "#9008=IFCPROPERTYSINGLEVALUE('C1',$,IFCLABEL('c1'),$);",
      "#9009=IFCCOMPLEXPROPERTY('Nested',$,'Usage',(#9008));",
    ].join('\n');

    async function roomWithStructuredCommon(editReference = false) {
      const { s, room } = await seedRoom('file', ({ view }, id) => {
        view.setProperty(id, COMMON, 'Reference', 'Struct-1', PropertyValueType.Label);
      });
      const step = s.save()
        .replace(/(=IFCPROPERTYSET\('[^']+',[^,]*,'Pset_SpaceCommon',[^,]*,\()([^)]*)\)/, '$1$2,#9001,#9003,#9004,#9005,#9007,#9009)')
        .replace('ENDSEC;\nEND-ISO', `${EXTRA_RECORDS}\nENDSEC;\nEND-ISO`);
      const opened = await openRooms(step);
      if (editReference) opened.view.setProperty(room, COMMON, 'Reference', 'Struct-Edited', PropertyValueType.Label);
      return { s: opened, room };
    }

    const expectedKinds: ReadonlyArray<readonly [string, string]> = [
      ['Layers', "IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$)"],
      ['FireClass', "IFCPROPERTYENUMERATEDVALUE('FireClass',$,(IFCLABEL('A')),#9002)"],
      ['Range', "IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(2.),IFCREAL(1.),$,$)"],
      ['Curve', "IFCPROPERTYTABLEVALUE('Curve',$,(IFCREAL(1.),IFCREAL(2.)),(IFCREAL(10.),IFCREAL(20.)),$,$,$,$)"],
      ['Doc', "IFCPROPERTYREFERENCEVALUE('Doc',$,$,#9006)"],
      ['Nested', "IFCCOMPLEXPROPERTY('Nested',$,'Usage',(#9008))"],
    ];

    it.each(expectedKinds)('preserves %s without flattening into text', async (name, expectedStep) => {
      const { s, room } = await roomWithStructuredCommon(false);
      const added = cut(s, room);
      const text = s.save();
      const addedMembers = await exportedCommonMemberLines(text, added);
      expect(addedMembers.get(name)).toBe(expectedStep);
      expect(addedMembers.get('GrossPlannedArea')).toMatch(/^IFCPROPERTYSINGLEVALUE\('GrossPlannedArea',\$,IFCREAL\(4\.5\),/);
    });

    it('preserves all structured kinds when another property was edited in the session and across a second split', async () => {
      const { s, room } = await roomWithStructuredCommon(true);
      const added = cut(s, room);
      const third = cutSecond(s, added);
      const text = s.save();
      for (const piece of [added, third]) {
        const members = await exportedCommonMemberLines(text, piece);
        expect(members.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Struct-Edited'),$)");
        for (const [name, expectedStep] of expectedKinds) {
          expect(members.get(name), `${name} on #${piece}`).toBe(expectedStep);
        }
      }
    });

    it('editing, deleting or undoing a property on one room leaves the other room intact, including visible-only export of one room', async () => {
      const { s, room } = await roomWithStructuredCommon(false);
      const added = cut(s, room);
      const exportWithout = (hiddenId: number) => new TextDecoder().decode(new StepExporter(s.store, s.view).export({
        schema: 'IFC4', applyMutations: true, visibleOnly: true, hiddenEntityIds: new Set([hiddenId]),
      }).content);

      // Edit and delete on `added` only: `room` stays unchanged.
      recordCompoundMutation(s.view, draft => {
        draft.setProperty(added, COMMON, 'Reference', 'Only-Added', PropertyValueType.Label);
        draft.deleteProperty(added, COMMON, 'Layers');
      });
      // Edit and delete on `room` only: `added` keeps its own values and `Curve`.
      recordCompoundMutation(s.view, draft => {
        draft.setProperty(room, COMMON, 'Reference', 'Only-Original', PropertyValueType.Label);
        draft.deleteProperty(room, COMMON, 'Curve');
      });

      const full = s.save();
      const roomMembers = await exportedCommonMemberLines(full, room);
      const addedMembers = await exportedCommonMemberLines(full, added);
      expect(roomMembers.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Only-Original'),$)");
      expect(roomMembers.get('Layers')).toBe(expectedKinds[0][1]);
      expect(roomMembers.has('Curve')).toBe(false);
      expect(addedMembers.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Only-Added'),$)");
      expect(addedMembers.has('Layers')).toBe(false);
      expect(addedMembers.get('Curve')).toBe(expectedKinds[3][1]);

      // Visible-only export of ONLY `added` (hiding `room`) keeps every surviving structured member and no missing refs.
      const onlyAdded = exportWithout(room);
      expect(missingRefs(onlyAdded)).toEqual([]);
      const onlyAddedMembers = await exportedCommonMemberLines(onlyAdded, added);
      expect(onlyAddedMembers.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Only-Added'),$)");
      expect(onlyAddedMembers.has('Layers')).toBe(false);
      for (const [name, expectedStep] of expectedKinds.slice(1)) {
        expect(onlyAddedMembers.get(name), `visible-only added ${name}`).toBe(expectedStep);
      }

      // Visible-only export of ONLY `room` (hiding `added`) keeps `room`'s values and `Layers` with no missing refs.
      const onlyRoom = exportWithout(added);
      expect(missingRefs(onlyRoom)).toEqual([]);
      const onlyRoomMembers = await exportedCommonMemberLines(onlyRoom, room);
      expect(onlyRoomMembers.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Only-Original'),$)");
      expect(onlyRoomMembers.get('Layers')).toBe(expectedKinds[0][1]);
      expect(onlyRoomMembers.has('Curve')).toBe(false);

      // Undo only `room`'s edit/delete: `room` restores `Reference` and `Curve`, while `added` keeps its own edit/delete.
      undoRecordedMutationOperations(s.view, 1, () => { throw new Error('Expected one compound for room edit'); });
      const afterUndoOne = s.save();
      const roomRestored = await exportedCommonMemberLines(afterUndoOne, room);
      const addedStillEdited = await exportedCommonMemberLines(afterUndoOne, added);
      expect(roomRestored.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Struct-1'),$)");
      expect(roomRestored.get('Curve')).toBe(expectedKinds[3][1]);
      expect(addedStillEdited.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Only-Added'),$)");
      expect(addedStillEdited.has('Layers')).toBe(false);

      // Undo `added`'s edit/delete too: `added` restores `Reference` and `Layers`.
      undoRecordedMutationOperations(s.view, 1, () => { throw new Error('Expected one compound for added edit'); });
      const afterUndoBoth = s.save();
      const addedRestored = await exportedCommonMemberLines(afterUndoBoth, added);
      expect(addedRestored.get('Reference')).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Struct-1'),$)");
      expect(addedRestored.get('Layers')).toBe(expectedKinds[0][1]);
    });

    it('keeps list and enumerated IFC classes when renamed in-session before a split (and across a second split)', async () => {
      const { s, room } = await roomWithStructuredCommon(false);
      s.view.renameProperty([room], { psetName: COMMON, propName: 'Layers' }, { psetName: COMMON, propName: 'FinishLayers' });
      s.view.renameProperty([room], { psetName: COMMON, propName: 'FireClass' }, { psetName: COMMON, propName: 'FireRatingClass' });
      const added = cut(s, room);
      const third = cutSecond(s, added);
      const text = s.save();
      for (const piece of [room, added, third]) {
        const members = await exportedCommonMemberLines(text, piece);
        expect(members.has('Layers'), `old Layers on #${piece}`).toBe(false);
        expect(members.has('FireClass'), `old FireClass on #${piece}`).toBe(false);
        expect(members.get('FinishLayers'), `FinishLayers on #${piece}`).toBe("IFCPROPERTYLISTVALUE('FinishLayers',$,(IFCLABEL('p'),IFCLABEL('q')),$)");
        expect(members.get('FireRatingClass'), `FireRatingClass on #${piece}`).toBe("IFCPROPERTYENUMERATEDVALUE('FireRatingClass',$,(IFCLABEL('A')),#9002)");
      }
    });

    it('exports moved structured properties from a separate set (Pset_X -> Pset_SpaceCommon) without throwing across splits', async () => {
      const { s, room } = await seedRoom('file', ({ view }, id) => {
        view.setProperty(id, COMMON, 'Reference', 'Move-1', PropertyValueType.Label);
      });
      const movedRecords = [
        "#9101=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);",
        "#9102=IFCPROPERTYENUMERATION('FireClassEnum',(IFCLABEL('A'),IFCLABEL('B')),$);",
        "#9103=IFCPROPERTYENUMERATEDVALUE('FireClass',$,(IFCLABEL('A')),#9102);",
        "#9104=IFCPROPERTYSET('0000000000000000009104',$,'Pset_X',$,(#9101,#9103));",
        `#9105=IFCRELDEFINESBYPROPERTIES('0000000000000000009105',$,$,$,(#${room}),#9104);`,
      ].join('\n');
      const opened = await openRooms(s.save().replace('ENDSEC;\nEND-ISO', `${movedRecords}\nENDSEC;\nEND-ISO`));

      // 1. Move Layers (same name) and FireClass (renamed) out of standalone Pset_X into Pset_SpaceCommon.
      opened.view.renameProperty([room], { psetName: 'Pset_X', propName: 'Layers' }, { psetName: COMMON, propName: 'Layers' });
      opened.view.renameProperty([room], { psetName: 'Pset_X', propName: 'FireClass' }, { psetName: COMMON, propName: 'MovedFireClass' });

      // 2. Split the room (and split the new room a second time).
      const added = cut(opened, room);
      const third = cutSecond(opened, added);

      // 3. Export STEP: must not throw "Cannot recover source record", and every piece keeps structured IFC classes.
      const text = opened.save();
      expect(missingRefs(text)).toEqual([]);
      for (const piece of [room, added, third]) {
        const members = await exportedCommonMemberLines(text, piece);
        expect(members.get('Reference'), `Reference on #${piece}`).toBe("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Move-1'),$)");
        expect(members.get('Layers'), `Layers on #${piece}`).toBe("IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$)");
        expect(members.get('MovedFireClass'), `MovedFireClass on #${piece}`).toBe("IFCPROPERTYENUMERATEDVALUE('MovedFireClass',$,(IFCLABEL('A')),#9102)");
        expect(members.has('FireClass'), `old FireClass on #${piece}`).toBe(false);
      }
    });

    it('quotes token-like Pset_SpaceCommon descriptions such as #12 on split and second split', async () => {
      const { s, room } = await seedRoom('file', ({ view }, id) => {
        view.setProperty(id, COMMON, 'Reference', 'Desc-1', PropertyValueType.Label);
      });
      const step = s.save().replace(/(=IFCPROPERTYSET\('[^']+',[^,]*,'Pset_SpaceCommon',)\$,/, "$1'#12',");
      const opened = await openRooms(step);
      const added = cut(opened, room);
      const third = cutSecond(opened, added);
      const text = opened.save();
      expect(missingRefs(text)).toEqual([]);
      const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
      const reader = new AnchorEntityReader(parsed, null);
      for (const piece of [room, added, third]) {
        const sets = [...reader.ids('IFCRELDEFINESBYPROPERTIES')].flatMap(relId => {
          const rel = reader.entity(relId);
          if (!refList(rel?.attributes[4]).includes(piece)) return [];
          const defId = asRef(rel?.attributes[5]);
          const def = defId === null ? null : reader.entity(defId);
          return def?.attributes[2] === COMMON ? [def] : [];
        });
        expect(sets, `Pset_SpaceCommon on #${piece}`).toHaveLength(1);
        expect(sets[0].attributes[3], `Description on #${piece}`).toBe('#12');
      }
    });

    it('reads named attribute edits on saved Pset_SpaceCommon Description, member Name, and set Name before splitting', async () => {
      const findPset = (store: Session['store'], owner: number, name: string) => {
        const reader = new AnchorEntityReader(store, null);
        return [...reader.ids('IFCRELDEFINESBYPROPERTIES')].flatMap(relId => {
          const rel = reader.entity(relId);
          if (!refList(rel?.attributes[4]).includes(owner)) return [];
          const defId = asRef(rel?.attributes[5]);
          const def = defId === null ? null : reader.entity(defId);
          return def?.type.toUpperCase() === 'IFCPROPERTYSET' && def.attributes[2] === name
            ? [{ id: defId!, entity: def }] : [];
        });
      };

      // 1. Clearing a saved set's '#12' Description with view.setAttribute('', '$') must not resurrect '#12'.
      for (const [cleared, expected] of [['', ''], ['$', null]] as const) {
        const { s, room } = await seedRoom('file', ({ view }, id) => {
          view.setProperty(id, COMMON, 'Reference', 'Clear-Desc', PropertyValueType.Label);
        });
        const step = s.save().replace(/(=IFCPROPERTYSET\('[^']+',[^,]*,'Pset_SpaceCommon',)\$,/, "$1'#12',");
        const opened = await openRooms(step);
        const [commonSet] = findPset(opened.store, room, COMMON);
        opened.view.setAttribute(commonSet.id, 'Description', cleared);
        const added = cut(opened, room);
        const text = opened.save();
        expect(missingRefs(text)).toEqual([]);
        const saved = await openRooms(text);
        for (const piece of [room, added]) {
          const sets = findPset(saved.store, piece, COMMON);
          expect(sets, `${COMMON} on #${piece} (${cleared || 'empty'})`).toHaveLength(1);
          expect(sets[0].entity.attributes[3], `Description on #${piece} (${cleared || 'empty'})`).toBe(expected);
        }
      }

      // 2. Renaming GrossPlannedArea to BudgetArea via view.setAttribute keeps BudgetArea on the split piece.
      {
        const { s, room } = await seedRoom('file', ({ view }, id) => {
          view.setProperty(id, COMMON, 'Reference', 'Keep-Budget', PropertyValueType.Label);
        });
        const [commonSet] = findPset(s.store, room, COMMON);
        const reader = new AnchorEntityReader(s.store, null);
        const grossPropId = refList(commonSet.entity.attributes[4]).find(id => reader.entity(id)?.attributes[0] === 'GrossPlannedArea');
        expect(grossPropId).toBeDefined();
        s.view.setAttribute(grossPropId!, 'Name', 'BudgetArea');
        const added = cut(s, room);
        const text = s.save();
        expect(missingRefs(text)).toEqual([]);
        const saved = await openRooms(text);
        for (const piece of [room, added]) {
          const members = await exportedCommonMemberLines(text, piece);
          expect(members.has('BudgetArea'), `BudgetArea on #${piece}`).toBe(true);
          expect(members.get('Reference'), `Reference on #${piece}`).toContain("'Keep-Budget'");
          const commonProps = Object.fromEntries(
            saved.view.getForEntity(piece).find(set => set.name === COMMON)!.properties.map(({ name, value }) => [
              name,
              typeof value === 'number' ? Number(value.toFixed(6)) : value,
            ]),
          );
          expect(commonProps.BudgetArea, `BudgetArea value on #${piece}`).toBe(12);
          if (piece === added) expect(commonProps.GrossPlannedArea, `fresh GrossPlannedArea on #${added}`).toBe(4.5);
        }
      }

      // 3. Renaming Pset_SpaceCommon to Pset_CustomSpace shares Pset_CustomSpace intact and creates a fresh Pset_SpaceCommon.
      {
        const { s, room } = await seedRoom('file', ({ view }, id) => {
          view.setProperty(id, COMMON, 'Reference', 'Keep-Custom', PropertyValueType.Label);
        });
        const [commonSet] = findPset(s.store, room, COMMON);
        s.view.setAttribute(commonSet.id, 'Name', 'Pset_CustomSpace');
        const added = cut(s, room);
        const text = s.save();
        expect(missingRefs(text)).toEqual([]);
        const saved = await openRooms(text);
        const addedCustom = saved.view.getForEntity(added).filter(set => set.name === 'Pset_CustomSpace');
        expect(addedCustom, `shared Pset_CustomSpace on #${added}`).toHaveLength(1);
        expect(addedCustom[0].properties.find(p => p.name === 'Reference')?.value).toBe('Keep-Custom');
        expect(addedCustom[0].properties.find(p => p.name === 'GrossPlannedArea')?.value).toBeCloseTo(12, 4);
        const addedCommon = saved.view.getForEntity(added).filter(set => set.name === COMMON);
        expect(addedCommon, `fresh ${COMMON} on #${added}`).toHaveLength(1);
        expect(addedCommon[0].properties.find(p => p.name === 'GrossPlannedArea')?.value).toBeCloseTo(4.5, 4);
      }

      // 4. Renaming Pset_Other to Pset_SpaceCommon treats it as Pset_SpaceCommon (no duplicate set or inherited area).
      {
        const { s, room } = await seedRoom('file', ({ view }, id) => {
          view.deletePropertySet(id, COMMON);
          view.setProperty(id, 'Pset_Other', 'Zone', 'North', PropertyValueType.Label);
          view.setProperty(id, 'Pset_Other', 'GrossPlannedArea', 99, PropertyValueType.Real);
        });
        const [otherSet] = findPset(s.store, room, 'Pset_Other');
        s.view.setAttribute(otherSet.id, 'Name', COMMON);
        const added = cut(s, room);
        const text = s.save();
        expect(missingRefs(text)).toEqual([]);
        const saved = await openRooms(text);
        const addedCommon = saved.view.getForEntity(added).filter(set => set.name === COMMON);
        expect(addedCommon, `single ${COMMON} on #${added}`).toHaveLength(1);
        expect(addedCommon[0].properties.find(p => p.name === 'Zone')?.value).toBe('North');
        expect(addedCommon[0].properties.find(p => p.name === 'GrossPlannedArea')?.value).toBeCloseTo(4.5, 4);
      }
    });

    async function sharedRecordFixture() {
      const { s, room } = await seedRoom('file', ({ view }, id) => {
        view.setProperty(id, COMMON, 'Reference', 'Office', PropertyValueType.Label);
      });
      const baseText = s.save();
      const reader = new AnchorEntityReader(s.store, null);
      const commonSet = [...reader.ids('IFCRELDEFINESBYPROPERTIES')].flatMap(relId => {
        const rel = reader.entity(relId);
        if (!refList(rel?.attributes[4]).includes(room)) return [];
        const defId = asRef(rel?.attributes[5]);
        const def = defId === null ? null : reader.entity(defId);
        return def?.type.toUpperCase() === 'IFCPROPERTYSET' && def.attributes[2] === COMMON
          ? [{ id: defId!, entity: def }] : [];
      })[0];
      expect(commonSet).toBeDefined();
      const refId = refList(commonSet.entity.attributes[4]).find(id => reader.entity(id)?.attributes[0] === 'Reference');
      expect(refId).toBeDefined();
      const updated = baseText
        .replace(/(=IFCPROPERTYSET\('[^']+',[^,]*,'Pset_SpaceCommon',[^,]*,\()([^)]*)\)/, '$1$2,#9001)')
        .replace('ENDSEC;\nEND-ISO', [
          "#9001=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);",
          `#9100=IFCPROPERTYSET('0000000000000000000098',$,'Pset_X',$,(#${refId},#9001));`,
          `#9101=IFCRELDEFINESBYPROPERTIES('0000000000000000000099',$,$,$,(#${room}),#9100);`,
          'ENDSEC;\nEND-ISO',
        ].join('\n'));
      return { updated, room };
    }

    it('repeats the draft property and relationship GlobalIds for a seeded shared list move (#14891)', async () => {
      const { updated, room } = await sharedRecordFixture();
      const ids = async () => {
        const { store, view, editor } = await openRooms(updated);
        view.renameProperty([room], { psetName: 'Pset_X', propName: 'Reference' }, { psetName: COMMON, propName: 'Alias' });
        view.renameProperty([room], { psetName: 'Pset_X', propName: 'Layers' }, { psetName: COMMON, propName: 'LayersAlias' });
        let seed = 17;
        const guidRandom = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32);
        if (cut === ways[0].cut) {
          splitElementInStore(store, editor, room, { kind: 'slab', a: [22.5, 19], b: [22.5, 24] }, { guidRandom });
        } else {
          syncRoomLayoutInStore(store, editor, [candidate(1, 20, 24, room)], [face(1, 20, 22.5), face(3, 22.5, 24)], [], undefined, { guidRandom });
        }
        const records = view.getNewEntities();
        const origin = records.find(e => e.type.toUpperCase() === 'IFCPROPERTYSET' && e.attributes[2] === 'Pset_X');
        expect(origin).toBeDefined();
        const relation = records.find(e => e.type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES' && asRef(e.attributes[5]) === origin!.expressId);
        expect(relation).toBeDefined();
        return [origin!.attributes[0], relation!.attributes[0]];
      };
      expect(await ids()).toEqual(await ids());
    });

    it('keeps both the original and moved alias when Pset_X and Pset_SpaceCommon share a property record', async () => {
      const { updated, room } = await sharedRecordFixture();
      const live = await openRooms(updated);
      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'Reference' }, { psetName: COMMON, propName: 'Alias' });
      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'Layers' }, { psetName: COMMON, propName: 'LayersAlias' });

      const added = cut(live, room);
      const third = cutSecond(live, added);
      const text = live.save();
      expect(missingRefs(text)).toEqual([]);
      const reopened = await openRooms(text);
      for (const piece of [room, added, third]) {
        const members = await exportedCommonMemberLines(text, piece);
        expect(members.get('Reference'), `Reference on #${piece}`).toContain("'Office'");
        expect(members.get('Alias'), `Alias on #${piece}`).toContain("'Office'");
        expect(members.get('Layers'), `Layers on #${piece}`).toMatch(/^IFCPROPERTYLISTVALUE\('Layers',/);
        expect(members.get('LayersAlias'), `LayersAlias on #${piece}`).toMatch(/^IFCPROPERTYLISTVALUE\('LayersAlias',/);
        expect(reopened.view.getForEntity(piece).some(set => set.name === 'Pset_X'), `vacated Pset_X on #${piece}`).toBe(false);
      }
    });

    it('preserves custom FOOT (0.3048006 m), ambiguous SPAN, same-symbol edits, and explicit mm overrides on shared-record moves across splits', async () => {
      const { s, room } = await seedRoom('file', () => {});
      const updated = s.save()
        .replace(/(=IFCPROPERTYSET\('[^']+',[^,]*,'Pset_SpaceCommon',[^,]*,\()([^)]*)\)/, '$1$2,#9210,#9211,#9212,#9213,#9214)')
        .replace('ENDSEC;\nEND-ISO', [
          '#9200=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);',
          '#9201=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048006),#3);',
          "#9202=IFCCONVERSIONBASEDUNIT(#9200,.LENGTHUNIT.,'FOOT',#9201);",
          '#9203=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#3);',
          "#9204=IFCCONVERSIONBASEDUNIT(#9200,.LENGTHUNIT.,'SPAN',#9203);",
          '#9205=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.23),#3);',
          "#9206=IFCCONVERSIONBASEDUNIT(#9200,.LENGTHUNIT.,'SPAN',#9205);",
          "#9210=IFCPROPERTYSINGLEVALUE('Depth',$,IFCLENGTHMEASURE(10.),#9202);",
          "#9211=IFCPROPERTYSINGLEVALUE('Span',$,IFCLENGTHMEASURE(5.),#9206);",
          "#9212=IFCPROPERTYSINGLEVALUE('DepthEdited',$,IFCLENGTHMEASURE(10.),#9202);",
          "#9213=IFCPROPERTYSINGLEVALUE('SpanEdited',$,IFCLENGTHMEASURE(5.),#9206);",
          "#9214=IFCPROPERTYSINGLEVALUE('Clearance',$,IFCLENGTHMEASURE(10.),#9202);",
          "#9220=IFCPROPERTYSET('0000000000000000000095',$,'Pset_X',$,(#9210,#9211,#9212,#9213,#9214));",
          `#9221=IFCRELDEFINESBYPROPERTIES('0000000000000000000096',$,$,$,(#${room}),#9220);`,
          'ENDSEC;\nEND-ISO',
        ].join('\n'));
      const live = await openRooms(updated);
      const psetXProps = new Map(
        live.view.getForEntity(room).find(set => set.name === 'Pset_X')!.properties.map(prop => [prop.name, prop]),
      );
      const footSymbol = psetXProps.get('DepthEdited')?.unit;
      const spanSymbol = psetXProps.get('SpanEdited')?.unit;
      expect(footSymbol).toBeTruthy();
      expect(spanSymbol).toBe('SPAN');
      // Same-symbol edits before rename set `origin.unitChanged = true` while preserving file `unitSiScale`.
      live.view.setProperty(room, 'Pset_X', 'DepthEdited', 11, PropertyValueType.Real, footSymbol, false, 'IFCLENGTHMEASURE');
      live.view.setProperty(room, 'Pset_X', 'SpanEdited', 6, PropertyValueType.Real, spanSymbol, false, 'IFCLENGTHMEASURE');
      // Explicit unit override to mm clears file `unitSiScale` and keeps `'mm'`.
      live.view.setProperty(room, 'Pset_X', 'Clearance', 250, PropertyValueType.Real, 'mm', false, 'IFCLENGTHMEASURE');

      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'Depth' }, { psetName: COMMON, propName: 'DepthAlias' });
      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'Span' }, { psetName: COMMON, propName: 'SpanAlias' });
      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'DepthEdited' }, { psetName: COMMON, propName: 'DepthEditedAlias' });
      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'SpanEdited' }, { psetName: COMMON, propName: 'SpanEditedAlias' });
      live.view.renameProperty([room], { psetName: 'Pset_X', propName: 'Clearance' }, { psetName: COMMON, propName: 'ClearanceAlias' });

      const added = cut(live, room);
      const third = cutSecond(live, added);
      const exported = new StepExporter(live.store, live.view).export({ schema: 'IFC4', applyMutations: true });
      expect(exported.stats.warnings).toEqual([]);
      expect(exported.stats.unitWarnings ?? []).toEqual([]);
      const text = new TextDecoder().decode(exported.content);
      expect(missingRefs(text)).toEqual([]);
      const reopened = await openRooms(text);
      for (const piece of [room, added, third]) {
        const sets = reopened.view.getForEntity(piece).filter(set => set.name === COMMON);
        expect(sets, `${COMMON} on #${piece}`).toHaveLength(1);
        const byName = new Map(sets[0].properties.map(prop => [prop.name, prop]));
        for (const [propName, value, scale] of [
          ['Depth', 10, 0.3048006],
          ['DepthAlias', 10, 0.3048006],
          ['Span', 5, 0.23],
          ['SpanAlias', 5, 0.23],
          ['DepthEdited', 10, 0.3048006],
          ['DepthEditedAlias', 11, 0.3048006],
          ['SpanEdited', 5, 0.23],
          ['SpanEditedAlias', 6, 0.23],
          ['Clearance', 10, 0.3048006],
          ['ClearanceAlias', 250, 0.001],
        ] as const) {
          const prop = byName.get(propName);
          expect(prop?.value, `${propName} value on #${piece}`).toBe(value);
          expect(prop?.unitSiScale, `${propName} unitSiScale on #${piece}`).toBeCloseTo(scale, 9);
        }
        expect(reopened.view.getForEntity(piece).some(set => set.name === 'Pset_X'), `vacated Pset_X on #${piece}`).toBe(false);
      }
    });
  });
});
