/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { fakeSession, roomYjs } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { entityForPath, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply } from './mutation-bridge.js';
import { treeBefore } from './tree-relations.js';

afterEach(leaveRoom);

const cases = [
  { label: '[A] → []', start: [50], writes: [[]] },
  { label: '[A] → [] → [A]', start: [50], writes: [[], [50]] },
  { label: '[A,B] → [B] → []', start: [50, 51], writes: [[51], []] },
  { label: 'named [B] → []', start: [50], named: 51, writes: [[]] },
  { label: 'named [B] → refused () → []', start: [50], named: 51, refused: true, writes: [[]] },
];

for (const kind of ['IfcRelAggregates', 'IfcRelNests'] as const) {
  for (const { label, start, writes, named, refused } of cases) {
    it(`#15350 joined editor and STEP owner replay ${kind} ${label} as one commit`, async () => {
      const file = stepFile([
        "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
        '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
        "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
        '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
        "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Lower',$,$,$,$,$,.ELEMENT.,0.);",
        "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
        "#50=IFCWALL('0wall00000000000000000',$,'A',$,$,$,$,$,$);",
        "#51=IFCWALL('1wall00000000000000000',$,'B',$,$,$,$,$,$);",
        `#73=${kind.toUpperCase()}('0rellink00000000000000',$,$,$,#30,(${start.map(id => `#${id}`).join(',')}));`,
      ]);
      const path = roomPath('ifc-lite-ref-73');
      const parent = roomPath('0storey000000000000000');
      const child = (id: number) => roomPath(id === 50 ? '0wall00000000000000000' : '1wall00000000000000000');
      const { doc, modelId } = await joinRoom(file, {
        beforeJoin(room) {
          for (const wall of start) collab.setChild(room, parent, child(wall), child(wall));
          collab.createEntity(room, path, {
            ifcClass: kind,
            attributes: {
              'bsi::ifc::prop::RelatingObject': { 'ifc-lite::entityPath': parent },
              'bsi::ifc::prop::RelatedObjects': start.map(wall => ({ 'ifc-lite::entityPath': child(wall) })),
            },
          });
        },
      });
      const joined = useViewerStore.getState().models.get(modelId)?.ifcDataStore;
      assert.ok(joined);
      const id = entityForPath(joined, path);
      assert.ok(id);
      const localId = (wall: number) => {
        const local = entityForPath(joined, child(wall));
        assert.ok(local);
        return local;
      };
      const source = await new IfcParser().parseColumnar(new TextEncoder().encode(file).slice().buffer, { disableWorkerScan: true });
      registerStoreSlot(source, roomSlotRef(0));
      registerEntityPath(source, 73, path);
      const view = new MutablePropertyView(source.properties, 'owner');
      const peer = collab.createCollabDoc();
      const sync = () => roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
      sync();
      const rejected: string[] = [];
      const detach = attachRemoteApply(
        { ...collab, XFORMOP_KEY: collab.USD_XFORMOP, placementFromXformOp: () => null },
        fakeSession(peer),
        () => ({ modelId: 'owner', store: source }),
        {
          isLocallyDeleted: (_, entity) => view.isDeleted(entity),
          onRejectedWrite: reason => rejected.push(reason),
          onProperty: () => {},
          onPropertyDelete: () => {},
          onAttribute: (_, entity, name, value) => {
            const reason = applyRemoteAttribute(view, source, entity, name, value);
            if (reason) rejected.push(reason);
          },
        },
      );
      const mirror = useViewerStore.getState().mirrorAttributeEdit;
      let publications = 0;
      const related = (target: MutablePropertyView, entity: number) =>
        target.getAttributeMutationsForEntity(entity, true).find(edit => edit.name === 'RelatedObjects');
      const snapshot = () => {
        sync();
        const local = useViewerStore.getState().getMutationView(modelId);
        assert.ok(local);
        const override = related(local, id);
        const editor = treeBefore(joined, local, [id]).relations.get(id);
        const owner = treeBefore(source, view, [73]).relations.get(73);
        return {
          editor: override?.value === '()' ? override : override ? override.value : editor && [...editor.children],
          owner: owner && [...owner.children],
          publications,
        };
      };
      const expected = (walls: number[], count: number, useNamed = false) => ({
        editor: useNamed ? `#${localId(walls[0]!)}` : walls.map(localId), owner: walls, publications: count,
      });
      try {
        if (named !== undefined) {
          assert.ok(useViewerStore.getState().setAttribute(modelId, id, 'RelatedObjects', `#${localId(named)}`));
        }
        const initial = snapshot();
        const refusedEdit = () => ({ name: 'RelatedObjects', value: '()', earlierLists: [`#${localId(51)}`] });
        if (refused) {
          // Deliver the writable edit separately so both peers retain B behind the refusal.
          assert.deepEqual(initial, expected([51], 0, true));
          assert.ok(useViewerStore.getState().setAttribute(modelId, id, 'RelatedObjects', '()'));
          sync();
          const local = useViewerStore.getState().getMutationView(modelId);
          assert.ok(local);
          assert.deepEqual(related(local, id), refusedEdit());
          assert.deepEqual(related(view, 73), { name: 'RelatedObjects', value: '()', earlierLists: [['#51']] });
        }
        recordModellingCommit(useViewerStore, modelId, editor => {
          for (const walls of writes) editor.setPositionalAttribute(id, 5, walls.map(wall => `#${localId(wall)}`));
        });
        const forward = snapshot();
        // Count history calls before Yjs coalesces multiple writes to the same key.
        useViewerStore.setState({
          mirrorAttributeEdit(model, entity, name, value) {
            if (model === modelId && entity === id && name === 'bsi::ifc::prop::RelatedObjects') publications++;
            return mirror(model, entity, name, value);
          },
        });
        useViewerStore.getState().undo(modelId);
        const undo = snapshot();
        publications = 0;
        useViewerStore.getState().redo(modelId);
        const redo = snapshot();
        const before = named === undefined ? start : [named], end = writes[writes.length - 1]!;
        assert.deepEqual(rejected, []);
        assert.deepEqual({ initial, forward, undo, redo }, {
          initial: expected(before, 0, named !== undefined),
          forward: expected(end, 0),
          undo: refused ? { editor: refusedEdit(), owner: [51], publications: 1 } : expected(before, 1, named !== undefined),
          redo: expected(end, 1),
        });
      } finally {
        useViewerStore.setState({ mirrorAttributeEdit: mirror });
        detach();
        peer.destroy();
      }
    });
  }
}
