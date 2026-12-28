/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer placement copy-on-write regressions (#15403):
 * - translateEntity / setEntityPosition / rotateEntity on shared point, direction, axis, LP
 * - 1-step Undo and Redo restoring original shared refs with 0 leftover clones
 * - duplicate + rotate (copy and original independent)
 * - moveAttachedTargetIn finding the copied point mutation
 * - moveWithGeneratedRooms & rotateWithGeneratedRooms on shared records
 * - shared collab room: owner == guest export across move, rotate, Undo, Redo
 * - real duplex.ifc proof when tests/models is present
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { IfcParser, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { placementIntoFile } from '@/lib/collab/placement-into-file';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { yawOf } from '@/lib/collab/placement-sweep';
import { canExportRoomAsStep } from '@/lib/collab/room-step-export';
import { unsentEdits } from '@/lib/collab/sent-edits';
import { CollabAttempt, collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { toast } from '@/components/ui/toast';
import { setRemeshClientFactory } from '@/lib/remesh/remesh-service';
import { revertedMutationIds } from './mutation-inverse-registry';
import { noteMove } from './mutation-room-history';
import { joiner, localIdOf, recipientState } from '@/test/collab-room-harness';
import { toGlobalIdFromModels } from '@/store/globalId';
import { reconcilePlacement } from './collabSlice.placement';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { isTurned } from '@/lib/model-placement/displayed-move';
import { sourceWatermark } from '@/utils/source-watermark';
import { noticesEn } from '@/i18n/catalogues/notices.en';
import { noticesDe } from '@/i18n/locales/de/notices';
import { noticesFr } from '@/i18n/locales/fr/notices';
import { noticesIt } from '@/i18n/locales/it/notices';
import { noticesRu } from '@/i18n/locales/ru/notices';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { readAttributes } from '@/lib/placement-core.js';
import { AnchorEntityReader } from '../../../../../packages/create/src/in-store/resolve-anchor.js';
import { placementInAncestor, refId } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';
import { addSlabToStore } from '../../../../../packages/create/src/in-store/slab.js';
import { addWallToStore } from '../../../../../packages/create/src/in-store/wall.js';
import { setWallSectionInStore } from '../../../../../packages/create/src/in-store/wall-section-edit.js';
import { readWallJoinEndpoints } from '../../../../../packages/create/src/in-store/wall-join-read.js';
import { resolveWallEditChain } from '@/lib/placement-edit.js';
import { setTopConstraintInStore } from '../../../../../packages/create/src/in-store/storey/storey-top-constraint.js';
import { newStorey } from '../../../../../packages/create/src/in-store/wall-join-mesh.oracle.js';
import { duplicateInStore } from '../../../../../packages/create/src/in-store/duplicate.js';

const state = () => useViewerStore.getState();
/** Undo the newest step there is. The first press only says so when a peer ended a newer one (#14874). */
const undoOlderStep = () => {
  const depth = () => state().undoStacks.get(WALL_MODEL)?.length, before = depth();
  state().undo(WALL_MODEL);
  if (depth() === before) state().undo(WALL_MODEL);
};

function close(actual: readonly number[] | null | undefined, expected: readonly number[], tol = 1e-5, label = ''): void {
  assert.ok(actual && actual.length === expected.length, `${label}: expected [${expected}], got ${JSON.stringify(actual)}`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i]! - expected[i]!) <= tol, `${label}[${i}]: ${actual[i]} != ${expected[i]}`);
  }
}

async function parseStep(text: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
}

function worldOrigins(store: IfcDataStore): Map<number, [number, number, number]> {
  const reader = new AnchorEntityReader(store, null);
  const out = new Map<number, [number, number, number]>();
  for (const id of store.entities.expressId) {
    if (!getInheritanceChainAcrossSchemas(store.entities.getTypeName(id)).includes('IfcProduct')) continue;
    const lp = refId(reader.entity(id)?.attributes[5]);
    if (lp === null) continue;
    const frame = placementInAncestor(reader, lp, null);
    if (frame) out.set(id, [...frame.o]);
  }
  return out;
}

function movedProducts(before: ReadonlyMap<number, [number, number, number]>, after: ReadonlyMap<number, [number, number, number]>, tol = 1e-4) {
  const out = new Map<number, [number, number, number]>();
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) continue;
    const d: [number, number, number] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    if (Math.hypot(d[0], d[1], d[2]) > tol) out.set(id, d);
  }
  return out;
}

function exportLiveStep(modelId: string): string {
  const dataStore = state().models.get(modelId)!.ifcDataStore!;
  const view = state().mutationViews.get(modelId)!;
  return new TextDecoder().decode(new StepExporter(dataStore, view).export({ schema: 'IFC4', applyMutations: true }).content);
}

/** Two walls sharing origin point #22 and RefDirection #55. */
const TWO_WALLS_SHARED_POINT = (step: string) => step
  .replace('#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);', '#52=IFCAXIS2PLACEMENT3D(#22,#54,#55);')
  .replace('ENDSEC;\nEND-ISO', `
#90=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#91,#80,$,.STANDARD.);
#91=IFCLOCALPLACEMENT(#41,#92);
#92=IFCAXIS2PLACEMENT3D(#22,#54,#55);
#95=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#96,$);
#96=IFCLOCALPLACEMENT(#41,#21);
ENDSEC;
END-ISO`);

describe('viewer shared placement copy-on-write (#15403)', () => {
  it('translateEntity, setEntityPosition, and rotateEntity copy shared point/direction and undo/redo atomically', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1, TWO_WALLS_SHARED_POINT);
    const before = worldOrigins(state().models.get(WALL_MODEL)!.ifcDataStore!);
    const view = state().mutationViews.get(WALL_MODEL)!;

    // 1. Move WALL (#50): clones shared point #22 once.
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    assert.equal(view.getNewEntities().length, 1, 'exactly one IfcCartesianPoint cloned');

    // 2. Second move in a row reuses the cloned point (no second clone).
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [0, 2, 0]).ok, true);
    assert.equal(view.getNewEntities().length, 1, 'second move creates no additional clone');

    // 3. Export & verify ONLY WALL (#50) moved; Storey (#40) and Wall 2 (#90) stayed at origin.
    const moved1 = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
    assert.deepEqual([...moved1.keys()], [WALL]);
    close(moved1.get(WALL), [1, 2, 0]);

    // 4. Rotate WALL (#50): clones shared RefDirection #55 once.
    assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);
    assert.equal(view.getNewEntities().length, 2, 'one point + one direction cloned');
    close(state().readEntityRotation(WALL_MODEL, WALL)?.refDirection, [0, 1, 0]);
    close(state().readEntityRotation(WALL_MODEL, 90)?.refDirection, [1, 0, 0]);

    // 5. Move Wall 2 (#90) via setEntityPosition: gets its own copy while Storey (#40) stays at [0,0,0].
    assert.equal(state().setEntityPosition(WALL_MODEL, 90, [0, 0, 3]).ok, true);
    const movedBoth = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
    assert.deepEqual([...movedBoth.keys()].sort((a, b) => a - b), [WALL, 90]);
    close(movedBoth.get(WALL), [1, 2, 0]);
    close(movedBoth.get(90), [0, 0, 3]);

    // 6. Undo all 4 operations: back to 0 new entities and original #22 / #55 refs.
    for (let i = 0; i < 4; i++) state().undo(WALL_MODEL);
    assert.equal(state().undoStacks.get(WALL_MODEL)?.length ?? 0, 0, 'all 4 edits undone in 4 steps');
    assert.equal(view.getNewEntities().length, 0, 'cloned records removed on undo');
    const ds = state().models.get(WALL_MODEL)!.ifcDataStore!;
    const ed = state().storeEditors.get(WALL_MODEL)!;
    assert.equal(refId(readAttributes(ds, view, ed, 52)?.[0]), 22, 'original Location ref restored');
    assert.equal(refId(readAttributes(ds, view, ed, 52)?.[2]), 55, 'original RefDirection ref restored');
    assert.equal(movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)))).size, 0);

    // 7. Redo all 4 operations: restores both moves and rotation identically.
    for (let i = 0; i < 4; i++) state().redo(WALL_MODEL);
    const redone = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
    assert.deepEqual([...redone.keys()].sort((a, b) => a - b), [WALL, 90]);
    close(redone.get(WALL), [1, 2, 0]);
    close(redone.get(90), [0, 0, 3]);
    close(state().readEntityRotation(WALL_MODEL, WALL)?.refDirection, [0, 1, 0]);
    close(state().readEntityRotation(WALL_MODEL, 90)?.refDirection, [1, 0, 0]);
  });

  it('duplicate + rotate leaves the other wall untouched (both copy-rotated and original-rotated)', async () => {
    for (const which of ['copy', 'original'] as const) {
      await seedRectangleWall(WALL_UNITS[0].unit, 1);
      const view = state().mutationViews.get(WALL_MODEL)!;
      const ds = state().models.get(WALL_MODEL)!.ifcDataStore!;
      const editor = new StoreEditor(ds, view);
      useViewerStore.setState({ storeEditors: new Map([[WALL_MODEL, editor]]) });
      const dup = duplicateInStore(editor, {
        type: 'IfcWall',
        attributes: ['3cUkl32yn9qRSPvBJVyWYp', null, 'W', null, null, '#51', '#80', null, '.STANDARD.'],
        placementExpressId: 51,
        parentPlacementId: 41,
        sourceLocation: [2, 1, 0],
        representationId: 80,
        ownerHistoryId: null,
        axisRef: '#54',
        refDirectionRef: '#55',
        storeyId: 40,
      }, { offset: [5, 0, 0] });

      const target = which === 'copy' ? dup.newId : WALL;
      const untouched = which === 'copy' ? WALL : dup.newId;
      assert.equal(state().rotateEntity(WALL_MODEL, target, Math.PI / 2).ok, true);
      close(state().readEntityRotation(WALL_MODEL, target)?.refDirection, [0, 1, 0]);
      close(state().readEntityRotation(WALL_MODEL, untouched)?.refDirection, [1, 0, 0]);

      const reopened = await parseStep(exportLiveStep(WALL_MODEL));
      const rv = new MutablePropertyView(null, 'r'), re = new StoreEditor(reopened, rv);
      const dirOf = (id: number) => {
        const lp = refId(readAttributes(reopened, rv, re, id)?.[5])!;
        const ax = refId(readAttributes(reopened, rv, re, lp)?.[1])!;
        const dir = refId(readAttributes(reopened, rv, re, ax)?.[2])!;
        return readAttributes(reopened, rv, re, dir)?.[0] as number[];
      };
      close(dirOf(target), [0, 1, 0]);
      close(dirOf(untouched), [1, 0, 0]);
    }
  });

  it('moveAttachedTargetIn matches the copied point mutation and leaves a sibling sharing that point untouched', async () => {
    const s = await newStorey();
    const slab = addSlabToStore(s.editor, s.anchor, { Position: [0, 0, 4], Width: 10, Depth: 8, Thickness: 0.3, ExtrudedDirection: [0, 0, -1] }).slabId;
    const wall = addWallToStore(s.editor, s.anchor, { Start: [1, 2, 0], End: [9, 2, 0], Height: 3, Thickness: 0.2 }).wallId;
    const sibling = addWallToStore(s.editor, s.anchor, { Start: [1, 6, 0], End: [9, 6, 0], Height: 3, Thickness: 0.2 }).wallId;
    setTopConstraintInStore(s.store, s.editor, wall, { kind: 'slab', slabId: slab });
    // Force slab and sibling to share slab's IfcCartesianPoint.
    const slabLp = refId(readAttributes(s.store, s.view, s.editor, slab)?.[5])!;
    const slabAxis = refId(readAttributes(s.store, s.view, s.editor, slabLp)?.[1])!;
    const slabPoint = refId(readAttributes(s.store, s.view, s.editor, slabAxis)?.[0])!;
    const sibLp = refId(readAttributes(s.store, s.view, s.editor, sibling)?.[5])!;
    const sibAxis = refId(readAttributes(s.store, s.view, s.editor, sibLp)?.[1])!;
    s.editor.setPositionalAttribute(sibAxis, 0, `#${slabPoint}`);

    const mirrored: unknown[] = [];
    const origMirrorPlacementEdit = state().mirrorPlacementEdit;
    try {
      useViewerStore.setState({
        ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: s.store }),
        editEnabled: true, collabRoomId: null, collabSession: null,
        mutationViews: new Map([['m', s.view]]), storeEditors: new Map([['m', s.editor]]),
        undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), removedNewEntities: new Map(),
        mutationMeshTranslations: new Map(), pendingMeshTranslations: null,
        dirtyModels: new Set(), mutationVersion: 0, canCollabEdit: () => true,
        mirrorPlacementEdit: (modelId, id, delta) => { mirrored.push([modelId, id, delta]); },
      });

      const beforeSibling = state().readEntityPosition('m', sibling)!;
      const res = state().translateEntity('m', slab, [0, 0, 1]);
      assert.equal(res.ok, true, res.ok ? '' : res.reason);
      assert.deepEqual(mirrored, [['m', slab, [0, 0, 1]]], 'room mirror still receives the slab move after point copy');
      close(state().readEntityPosition('m', slab), [0, 0, 5]);
      close(state().readEntityPosition('m', sibling), beforeSibling, 1e-6, 'sibling sharing slab point did not move');

      state().undo('m');
      close(state().readEntityPosition('m', slab), [0, 0, 4]);
      close(state().readEntityPosition('m', sibling), beforeSibling);
    } finally {
      useViewerStore.setState({ mirrorPlacementEdit: origMirrorPlacementEdit });
    }
  });

  it('moveWithGeneratedRooms copies a shared point without moving sibling wall and undoes cleanly', async () => {
    const withRoom = (step: string) => TWO_WALLS_SHARED_POINT(step).replace('ENDSEC;\nEND-ISO', `
#98=IFCSPACE('2cUkl32yn9qRSPvBJVyWYa',$,'Room',$,'IfcLite:GeneratedSpace',$,$,$,.ELEMENT.,.INTERNAL.,$);
#99=IFCRELAGGREGATES('2dUkl32yn9qRSPvBJVyWYa',$,$,$,#40,(#98));
ENDSEC;
END-ISO`);
    await seedRectangleWall(WALL_UNITS[0].unit, 1, withRoom);
    const before = worldOrigins(state().models.get(WALL_MODEL)!.ifcDataStore!);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    const moved = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
    assert.deepEqual([...moved.keys()], [WALL]);
    close(moved.get(WALL), [1, 0, 0]);
    state().undo(WALL_MODEL);
    assert.equal(movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)))).size, 0);
  });

  it('shared room: owner move + rotate on shared point/direction keeps guest STEP export matching across Undo and Redo', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1, TWO_WALLS_SHARED_POINT);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    const before = worldOrigins(store!);
    try {
      await state().startCollab({
        roomId: `shared-cow-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'shared.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
      assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);

      const verifyOwnerAndGuest = async (expectMoved: boolean) => {
        const ownerParsed = await parseStep(exportLiveStep(WALL_MODEL));
        const ownerMoved = movedProducts(before, worldOrigins(ownerParsed));
        assert.deepEqual([...ownerMoved.keys()], expectMoved ? [WALL] : []);
        if (expectMoved) close(ownerMoved.get(WALL), [1, 0, 0]);

        const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `guest-${crypto.randomUUID()}`);
        try {
          await guest.reconstructor.reconstruct();
          const joined = guest.store.state().models.values().next().value!;
          assert.equal(canExportRoomAsStep(joined.ifcDataStore!), true, 'guest room stays STEP-exportable (no leaked raw STEP clones)');
          const { content, stats } = await exportModelStep({
            modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
          });
          assert.deepEqual(stats.warnings.filter((w) => w.includes('old place')), []);
          const guestText = typeof content === 'string' ? content : new TextDecoder().decode(content);
          const guestParsed = await parseStep(guestText);
          const guestMoved = movedProducts(before, worldOrigins(guestParsed));
          assert.deepEqual([...guestMoved.keys()], expectMoved ? [WALL] : []);
          if (expectMoved) close(guestMoved.get(WALL), [1, 0, 0]);
        } finally {
          guest.reconstructor.teardown();
        }
      };

      await verifyOwnerAndGuest(true);
      state().undo(WALL_MODEL);
      state().undo(WALL_MODEL);
      await verifyOwnerAndGuest(false);
      state().redo(WALL_MODEL);
      state().redo(WALL_MODEL);
      await verifyOwnerAndGuest(true);
    } finally {
      state().stopCollab();
    }
  });

  it('shared room: undo A after peer invalidates B keeps A at origin (shared point, direction, and IfcLocalPlacement)', async () => {
    const sharedLp = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#90=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#51,#80,$,.STANDARD.);
#95=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#96,$);
#96=IFCLOCALPLACEMENT(#41,#21);
ENDSEC;
END-ISO`);
    for (const [label, rewrite] of [
      ['shared point/direction', TWO_WALLS_SHARED_POINT],
      ['shared IfcLocalPlacement', sharedLp],
    ] as const) {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
      const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
      const before = worldOrigins(store!);
      try {
        await state().startCollab({
          roomId: `l5-peer-undo-${crypto.randomUUID()}`,
          role: 'admin',
          seed: {
            models: [{
              modelId: WALL_MODEL, name: 'peer-undo.ifc', store: store!, isIfcx: false,
              meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
              portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
            }],
          },
        });
        // 1. Move A (#50) by 1m, then move B (#90) by 5m.
        assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true, label);
        assert.equal(state().translateEntity(WALL_MODEL, 90, [5, 0, 0]).ok, true, label);
        // 2. Colleague edits B -> drops B's local move from undo stack.
        state().invalidateHistoryForEntity(WALL_MODEL, 90);
        // 3. Undo pops A's move: A MUST return to its original position, NOT B's +5m position!
        undoOlderStep();
        const after = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
        assert.deepEqual([...after.keys()], [90], `${label}: only B (#90) stays moved after undoing A`);
        close(after.get(90), [5, 0, 0], 1e-5, label);

        // Same check for rotate: rotate A, rotate B, invalidate B, undo A -> A returns to [1,0,0], B stays rotated.
        assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true, label);
        assert.equal(state().rotateEntity(WALL_MODEL, 90, -Math.PI / 2).ok, true, label);
        state().invalidateHistoryForEntity(WALL_MODEL, 90);
        undoOlderStep();
        close(state().readEntityRotation(WALL_MODEL, WALL)?.refDirection, [1, 0, 0], 1e-5, `${label} rotate A restored`);
        close(state().readEntityRotation(WALL_MODEL, 90)?.refDirection, [0, -1, 0], 1e-5, `${label} rotate B kept`);
      } finally {
        state().stopCollab();
      }
    }
  });

  it('setEntityPosition writes exact typed decimal text (e.g. 12.22 stays 12.22)', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1, TWO_WALLS_SHARED_POINT);
    for (const [x, y, z] of [[12.22, -3.14, 0.07], [0.3, 19.99, 1.15], [12.22, 4.56, 0]] as const) {
      assert.equal(state().setEntityPosition(WALL_MODEL, WALL, [x, y, z]).ok, true);
      const exported = exportLiveStep(WALL_MODEL);
      assert.ok(exported.includes(`IFCCARTESIANPOINT((${x},${y},${z === 0 ? '0.' : z}))`) || exported.includes(`IFCCARTESIANPOINT((${x},${y},${z}))`),
        `expected exact (${x},${y},${z}) in exported STEP`);
    }
  });

  it('carried window mesh follows wall move on shared IfcLocalPlacement and reverses on Undo/Redo', async () => {
    const withWindow = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#59=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Shelf',$,$,#51,$,$);
#61=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Op',$,$,#62,$,$,.OPENING.);
#62=IFCLOCALPLACEMENT(#51,#63);
#63=IFCAXIS2PLACEMENT3D(#64,$,$);
#64=IFCCARTESIANPOINT((1.,0.,0.));
#65=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#61);
#71=IFCWINDOW('0dUkl32yn9qRSPvBJVyWYs',$,'Win',$,$,#72,$,$,1.,1.,$,$,$);
#72=IFCLOCALPLACEMENT(#62,#73);
#73=IFCAXIS2PLACEMENT3D(#74,$,$);
#74=IFCCARTESIANPOINT((0.,0.,0.5));
#75=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyWYt',$,$,$,#61,#71);
ENDSEC;
END-ISO`);
    await seedRectangleWall(WALL_UNITS[0].unit, 1, withWindow);
    useViewerStore.setState({ pendingMeshTranslations: null, mutationMeshTranslations: new Map() });
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
    const pending = state().pendingMeshTranslations;
    assert.ok(pending?.has(WALL), 'wall mesh moved');
    assert.ok(pending?.has(71), 'carried window mesh moved along with wall');
    const tag = [...state().mutationMeshTranslations.values()].at(-1);
    assert.ok(tag?.extraGlobalIds?.includes(71), 'carried window recorded for undo/redo');

    state().clearPendingMeshTranslations();
    state().undo(WALL_MODEL);
    assert.ok(state().pendingMeshTranslations?.has(71), 'undo moves carried window mesh back');
    state().clearPendingMeshTranslations();
    state().redo(WALL_MODEL);
    assert.ok(state().pendingMeshTranslations?.has(71), 'redo moves carried window mesh forward');
  });

  it('ambiguous shared-LP refusal returns localized user-friendly message in all 5 locales without raw #ids', async () => {
    const ambiguous = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#59=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Shelf',$,$,#51,$,$);
#61=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Op',$,$,#62,$,$,.OPENING.);
#62=IFCLOCALPLACEMENT(#51,#21);
#65=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#61);
#71=IFCBUILDINGELEMENTPROXY('0dUkl32yn9qRSPvBJVyWYs',$,'Pipe',$,$,#72,$,$,$);
#72=IFCLOCALPLACEMENT(#62,#21);
ENDSEC;
END-ISO`);
    await seedRectangleWall(WALL_UNITS[0].unit, 1, ambiguous);
    const moveRes = state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]);
    assert.equal(moveRes.ok, false);
    if (!moveRes.ok) assert.equal(moveRes.message?.labelKey, 'notices.edit.sharedPlacementMove');
    const rotRes = state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2);
    assert.equal(rotRes.ok, false);
    if (!rotRes.ok) assert.equal(rotRes.message?.labelKey, 'notices.edit.sharedPlacementRotate');

    for (const catalogue of [noticesEn, noticesDe, noticesFr, noticesIt, noticesRu]) {
      for (const key of [
        'notices.edit.sharedPlacementMove',
        'notices.edit.sharedPlacementRotate',
        'notices.edit.placement2dMoveZ',
        'notices.edit.placement2dRotate',
      ] as const) {
        const text = catalogue[key];
        assert.equal(typeof text, 'string');
        assert.ok(text.length > 20 && !text.includes('#'), `localized notice ${key} must be plain text without #ids: ${text}`);
      }
    }

    // 2D IfcAxis2Placement2D Z-move refusal is localized (not raw English).
    const axis2d = (step: string) => step
      .replace('#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);', '#52=IFCAXIS2PLACEMENT2D(#53,#55);')
      .replace('#53=IFCCARTESIANPOINT((2.,1.,0.));', '#53=IFCCARTESIANPOINT((2.,1.));')
      .replace('#55=IFCDIRECTION((1.,0.,0.));', '#55=IFCDIRECTION((1.,0.));');
    await seedRectangleWall(WALL_UNITS[0].unit, 1, axis2d);
    const zMove = state().translateEntity(WALL_MODEL, WALL, [0, 0, 1]);
    assert.equal(zMove.ok, false);
    if (!zMove.ok) assert.equal(zMove.message?.labelKey, 'notices.edit.placement2dMoveZ');
    const zSet = state().setEntityPosition(WALL_MODEL, WALL, [2, 1, 9]);
    assert.equal(zSet.ok, false);
    if (!zSet.ok) assert.equal(zSet.message?.labelKey, 'notices.edit.placement2dMoveZ');
  });

  it('window placed on the storey (not under the wall) stays put in both picture and file when the wall moves', async () => {
    const storeyPlacedWin = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#61=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Op',$,$,#62,$,$,.OPENING.);
#62=IFCLOCALPLACEMENT(#51,#63);
#63=IFCAXIS2PLACEMENT3D(#64,$,$);
#64=IFCCARTESIANPOINT((1.,0.,0.));
#65=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#61);
#71=IFCWINDOW('0dUkl32yn9qRSPvBJVyWYs',$,'Win',$,$,#72,#80,$,1.,1.,$,$,$);
#72=IFCLOCALPLACEMENT(#41,#73);
#73=IFCAXIS2PLACEMENT3D(#74,$,$);
#74=IFCCARTESIANPOINT((3.,1.,0.5));
#75=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyWYt',$,$,$,#61,#71);
#76=IFCRELCONTAINEDINSPATIALSTRUCTURE('1kTvXnbbzCWw8lcMd1dR4a',$,$,$,(#71),#40);
ENDSEC;
END-ISO`);
    setRemeshClientFactory(async () => { throw new Error('no worker'); });
    try {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, storeyPlacedWin);
      const before = worldOrigins(state().models.get(WALL_MODEL)!.ifcDataStore!);
      useViewerStore.setState({ pendingMeshTranslations: null, mutationMeshTranslations: new Map() });
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
      assert.ok(state().pendingMeshTranslations?.has(WALL), 'wall moved in picture');
      assert.equal(state().pendingMeshTranslations?.has(71) ?? false, false, 'storey-placed window must not move in picture');
      const moved = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
      assert.equal(moved.has(71), false, 'storey-placed window did not move in file');

      useViewerStore.setState({ pendingMeshTranslations: null });
      assert.equal(state().setEntityPosition(WALL_MODEL, WALL, [5, 1, 0]).ok, true);
      assert.equal(state().pendingMeshTranslations?.has(71) ?? false, false, 'setEntityPosition also keeps storey-placed window still');
    } finally {
      setRemeshClientFactory(null);
    }
  });

  it('shared room with live remesher: owner picture, newcomer picture, and file agree for wall+window, slab, and random solo/room sequences', async () => {
    const settle = (ms = 35) => new Promise((done) => setTimeout(done, ms));
    const shapesFromStep = async (text: string, ids: readonly number[]) => {
      const store = await parseStep(text);
      const reader = new AnchorEntityReader(store, null);
      const out = new Map<number, number[]>();
      for (const id of ids) {
        const lp = refId(reader.entity(id)?.attributes[5]);
        if (lp === null) continue;
        const f = placementInAncestor(reader, lp, null);
        if (!f) continue;
        const at = (a: number, c: number) => {
          const w = f.o.map((v, i) => v + a * f.x[i]! + (i === 2 ? c : 0));
          return [w[0]!, w[2]!, -w[1]!];
        };
        out.set(id, [...at(0, 0), ...at(1, 0), ...at(1, 1), ...at(0, 1)]);
      }
      return out;
    };
    const installScriptedMesher = () => {
      setRemeshClientFactory(async () => ({
        alive: true,
        remesh: async (req: { buffer: ArrayBuffer; targets: Iterable<number> }) => {
          const got = await shapesFromStep(new TextDecoder().decode(new Uint8Array(req.buffer)), [...req.targets]);
          const base = state().models.get(WALL_MODEL)!.geometryResult!.meshes[0]!;
          return {
            meshes: [...got].map(([id, positions]) => ({
              ...base,
              expressId: id,
              positions: Float32Array.from(positions),
              normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
              indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
            })),
            csgFailures: 0,
            ms: { prepass: 1, produce: 1 },
          };
        },
        styleWire: async () => ({
          styleIds: new Uint32Array(), styleColors: new Uint8Array(),
          materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
        }),
        setConfig() {},
        dispose() {},
      }) as never);
    };
    const ownerDrawn = (id: number): number[] => {
      const mesh = state().models.get(WALL_MODEL)!.geometryResult!.meshes.filter((m) => m.expressId === id).at(-1)!;
      const copy = { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() };
      const scene = new Scene();
      scene.addMeshData(copy);
      scene.translateMeshesForEntities(state().pendingMeshTranslations ?? new Map());
      scene.rotateMeshesForEntities(state().pendingMeshRotations ?? new Map());
      const origin = (copy as { origin?: number[] }).origin;
      return [...copy.positions].map((v, i) => v + (origin?.[i % 3] ?? 0));
    };
    const newcomerDrawn = async (id: number): Promise<number[]> => {
      const store = state().models.get(WALL_MODEL)!.ifcDataStore!;
      const doc = state().collabSession!.doc;
      const path = pathForEntity(store, id)!;
      // #14992: only the wall has a room move. Replay the entire placement
      // sweep before drawing a child, so missing and double carries both fail.
      const roomId = `pic-${crypto.randomUUID()}`;
      const recipient = recipientState(roomId), attempt = new CollabAttempt(roomId);
      attempt.apis = collabAttemptApis(collab);
      const g = joiner(doc, await liveCollabAttempt()!.blobStore(), roomId, {
        store: recipient,
        applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
        reconcile: (modelId, guestStore, entityId, placement) =>
          reconcilePlacement(attempt, recipient.getState, () => undefined, modelId, guestStore, doc, entityId, placement),
      });
      try {
        await g.reconstructor.reconstruct();
        const { models, pendingMeshTranslations, pendingMeshRotations } = recipient.get();
        const joined = [...models.values()][0]!;
        const globalId = toGlobalIdFromModels(models, joined.id, localIdOf(joined, path));
        const mesh = joined.geometryResult!.meshes.filter(m => m.expressId === globalId).at(-1)!;
        const copy = { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() };
        const scene = new Scene();
        scene.addMeshData(copy);
        scene.translateMeshesForEntities(pendingMeshTranslations ?? new Map());
        scene.rotateMeshesForEntities(pendingMeshRotations ?? new Map());
        const origin = (copy as { origin?: number[] }).origin;
        return [...copy.positions].map((v, i) => v + (origin?.[i % 3] ?? 0));
      } finally {
        g.reconstructor.teardown();
      }
    };
    const assertPictureMatchesFile = async (ids: readonly number[], inRoom: boolean, label: string) => {
      const expected = await shapesFromStep(exportLiveStep(WALL_MODEL), ids);
      for (const [id, want] of expected) {
        close(ownerDrawn(id), want, 1e-3, `${label} owner #${id}`);
        if (inRoom) close(await newcomerDrawn(id), want, 1e-3, `${label} newcomer #${id}`);
      }
    };
    const seedMeshes = async (rewrite: (step: string) => string, ids: readonly number[], inRoom: boolean) => {
      state().stopCollab();
      state().clearPendingMeshTranslations();
      state().clearPendingMeshRotations();
      useViewerStore.setState({ mutationMeshTranslations: new Map() });
      await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
      const model = state().models.get(WALL_MODEL)!;
      const base = model.geometryResult!.meshes[0]!;
      const initial = await shapesFromStep(exportLiveStep(WALL_MODEL), ids);
      model.geometryResult!.meshes.splice(0, 1, ...[...initial].map(([id, positions]) => ({
        ...base, expressId: id, positions: Float32Array.from(positions),
        normals: base.normals.slice(), indices: base.indices.slice(),
      })));
      if (inRoom) {
        await state().startCollab({
          roomId: `pic-sync-${crypto.randomUUID()}`,
          role: 'admin',
          seed: {
            models: [{
              modelId: WALL_MODEL, name: 'pic.ifc', store: model.ifcDataStore!, isIfcx: false,
              meshes: model.geometryResult!.meshes, idOffset: model.idOffset, schemaVersion: 'IFC4',
              portableStepSource: model.ifcDataStore!.source.materialize(), portableStepSourceFormat: 'step',
            }],
          },
        });
      }
    };

    const wallWithWindow = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#61=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Op',$,$,#62,$,$,.OPENING.);
#62=IFCLOCALPLACEMENT(#51,#63);
#63=IFCAXIS2PLACEMENT3D(#64,$,$);
#64=IFCCARTESIANPOINT((1.,0.,0.));
#65=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#61);
#71=IFCWINDOW('0dUkl32yn9qRSPvBJVyWYs',$,'Win',$,$,#72,#80,$,1.,1.,$,$,$);
#72=IFCLOCALPLACEMENT(#62,#73);
#73=IFCAXIS2PLACEMENT3D(#74,$,$);
#74=IFCCARTESIANPOINT((0.,0.,0.5));
#75=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyWYt',$,$,$,#61,#71);
#76=IFCRELCONTAINEDINSPATIALSTRUCTURE('1kTvXnbbzCWw8lcMd1dR4a',$,$,$,(#71),#40);
ENDSEC;
END-ISO`);
    const slabWithSibling = (step: string) => TWO_WALLS_SHARED_POINT(step).replace(/IFCWALL\((.*)\.STANDARD\.\)/g, 'IFCSLAB($1.FLOOR.)');

    installScriptedMesher();
    try {
      // 1. Wall + window in a shared room: translate, setEntityPosition, undo, redo must NOT double-translate wall.
      await seedMeshes(wallWithWindow, [WALL, 71], true);
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
      await settle();
      await assertPictureMatchesFile([WALL, 71], true, 'wall+win translate');
      assert.equal(state().setEntityPosition(WALL_MODEL, WALL, [7, 3, 0]).ok, true);
      await settle();
      await assertPictureMatchesFile([WALL, 71], true, 'wall+win setPos');
      state().undo(WALL_MODEL);
      await settle();
      await assertPictureMatchesFile([WALL, 71], true, 'wall+win undo');
      state().redo(WALL_MODEL);
      await settle();
      await assertPictureMatchesFile([WALL, 71], true, 'wall+win redo');

      // 2. Slab sharing point in a shared room: move, setEntityPosition, undo, redo must NOT double-translate slab.
      await seedMeshes(slabWithSibling, [WALL, 90], true);
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [1.5, 0, 0]).ok, true);
      await settle();
      await assertPictureMatchesFile([WALL, 90], true, 'slab translate');
      assert.equal(state().setEntityPosition(WALL_MODEL, WALL, [6, 2, 0]).ok, true);
      await settle();
      await assertPictureMatchesFile([WALL, 90], true, 'slab setPos');
      state().undo(WALL_MODEL);
      await settle();
      await assertPictureMatchesFile([WALL, 90], true, 'slab undo');
      state().redo(WALL_MODEL);
      await settle();
      await assertPictureMatchesFile([WALL, 90], true, 'slab redo');

      // 3. Fixed-seed random sequence (solo and shared room): owner picture, newcomer picture, and file match after every step.
      for (const inRoom of [false, true]) {
        await seedMeshes(wallWithWindow, [WALL, 71], inRoom);
        let seed = inRoom ? 154032 : 154031;
        const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
        for (let step = 0; step < 12; step++) {
          const op = Math.floor(rand() * 5);
          if (op === 0) state().translateEntity(WALL_MODEL, WALL, [Math.round((rand() * 4 - 2) * 10) / 10 || 0.5, 0, 0]);
          else if (op === 1) state().setEntityPosition(WALL_MODEL, WALL, [Math.round((rand() * 10 - 5) * 100) / 100, Math.round((rand() * 6 - 3) * 100) / 100, 0]);
          else if (op === 2) state().rotateEntity(WALL_MODEL, WALL, Math.PI / 4);
          else if (op === 3) state().undo(WALL_MODEL);
          else state().redo(WALL_MODEL);
          await settle();
          await assertPictureMatchesFile([WALL, 71], inRoom, `rand(${inRoom ? 'room' : 'solo'}) step=${step}`);
        }
      }
    } finally {
      state().stopCollab();
      setRemeshClientFactory(null);
    }
  });

  it('fixed-seed random sequence in a room with typed decimals, peer invalidations, and Undo preserves exact positions', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1, TWO_WALLS_SHARED_POINT);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    const expectedPos = new Map<number, [number, number, number]>([[WALL, [0, 0, 0]], [90, [0, 0, 0]]]);
    const history: Array<{ id: number; prev: [number, number, number]; next: [number, number, number] }> = [];
    let seed = 15403;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

    try {
      await state().startCollab({
        roomId: `rand-room-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'rand.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      for (let step = 0; step < 24; step++) {
        const id = rand() < 0.5 ? WALL : 90;
        const action = step % 4;
        if (action === 0 || action === 1) {
          const x = Number((rand() * 20 - 10).toFixed(2));
          const y = Number((rand() * 20 - 10).toFixed(2));
          const z = Number((rand() * 4).toFixed(2));
          const prev = expectedPos.get(id)!;
          if (x === prev[0] && y === prev[1] && z === prev[2]) continue;
          assert.equal(state().setEntityPosition(WALL_MODEL, id, [x, y, z]).ok, true);
          expectedPos.set(id, [x, y, z]);
          history.push({ id, prev, next: [x, y, z] });
          const exported = exportLiveStep(WALL_MODEL);
          const fmt = (n: number) => (Number.isInteger(n) ? `${n}.` : String(n));
          assert.ok(exported.includes(`IFCCARTESIANPOINT((${fmt(x)},${fmt(y)},${fmt(z)}))`),
            `step ${step}: typed (${x},${y},${z}) must appear verbatim in STEP`);
        } else if (action === 2 && history.length > 1) {
          state().invalidateHistoryForEntity(WALL_MODEL, 90);
          for (let i = history.length - 1; i >= 0; i--) {
            if (history[i]!.id === 90) history.splice(i, 1);
          }
          if (history.length > 0) {
            const popped = history.pop()!;
            undoOlderStep();
            expectedPos.set(popped.id, popped.prev);
          }
        } else if (history.length > 0) {
          const popped = history.pop()!;
          undoOlderStep();
          expectedPos.set(popped.id, popped.prev);
        }
        const origins = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
        close(origins.get(WALL), expectedPos.get(WALL)!, 1e-5, `step ${step} WALL`);
        close(origins.get(90), expectedPos.get(90)!, 1e-5, `step ${step} W2`);
      }
    } finally {
      state().stopCollab();
    }
  });

  it('shared room: owner move + rotate on shared IfcLocalPlacement matches guest STEP export across Undo and Redo', async () => {
    const sharedLpRoom = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#90=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#51,#80,$,.STANDARD.);
#95=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#96,$);
#96=IFCLOCALPLACEMENT(#41,#21);
ENDSEC;
END-ISO`);
    await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedLpRoom);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    const before = worldOrigins(store!);
    try {
      await state().startCollab({
        roomId: `shared-lp-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'shared-lp.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
      assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);

      const check = async (expectMoved: boolean) => {
        const ownerMoved = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
        assert.deepEqual([...ownerMoved.keys()], expectMoved ? [WALL] : []);
        if (expectMoved) close(ownerMoved.get(WALL), [2, 0, 0]);

        const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `guest-lp-${crypto.randomUUID()}`);
        try {
          await guest.reconstructor.reconstruct();
          const joined = guest.store.state().models.values().next().value!;
          assert.equal(canExportRoomAsStep(joined.ifcDataStore!), true);
          const { content, stats } = await exportModelStep({
            modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
          });
          assert.deepEqual(stats.warnings.filter((w) => w.includes('old place')), []);
          const guestText = typeof content === 'string' ? content : new TextDecoder().decode(content);
          const guestMoved = movedProducts(before, worldOrigins(await parseStep(guestText)));
          assert.deepEqual([...guestMoved.keys()], expectMoved ? [WALL] : []);
          if (expectMoved) close(guestMoved.get(WALL), [2, 0, 0]);
        } finally {
          guest.reconstructor.teardown();
        }
      };

      await check(true);
      state().undo(WALL_MODEL);
      state().undo(WALL_MODEL);
      await check(false);
      state().redo(WALL_MODEL);
      state().redo(WALL_MODEL);
      await check(true);
    } finally {
      state().stopCollab();
    }
  });

  it('shared room: copy-on-write placement clones are marked sent (no false unsent notice), while real unsent edits stay reported', async (t) => {
    const notices: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { notices.push(message); });
    const sharedLp = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#90=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'W2',$,$,#51,#80,$,.STANDARD.);
#95=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#96,$);
#96=IFCLOCALPLACEMENT(#41,#21);
ENDSEC;
END-ISO`);

    for (const [label, rewrite] of [
      ['shared point/direction', TWO_WALLS_SHARED_POINT],
      ['shared IfcLocalPlacement', sharedLp],
    ] as const) {
      notices.length = 0;
      await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
      const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
      try {
        await state().startCollab({
          roomId: `unsent-cow-${crypto.randomUUID()}`,
          role: 'admin',
          seed: {
            models: [{
              modelId: WALL_MODEL, name: 'unsent-cow.ifc', store: store!, isIfcx: false,
              meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
              portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
            }],
          },
        });
        assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true, `${label} move`);
        assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 4).ok, true, `${label} rotate`);
        const view = state().getMutationView(WALL_MODEL)!;
        assert.deepEqual(
          unsentEdits(view, revertedMutationIds(useViewerStore, WALL_MODEL)),
          [],
          `${label}: cloned placement records must not appear as unsent edits`,
        );
        await new Promise((done) => setTimeout(done, 40));
        assert.deepEqual(notices, [], `${label}: must not fire false unsent-edits notice`);

        // A real element created in the same batch as a move MUST remain reported as unsent.
        const lastMove = state().undoStacks.get(WALL_MODEL)!.at(-1)!;
        const batch = state().mutationBatchTags.get(lastMove.id)!;
        const real = new StoreEditor(store!, view).addEntity('IfcWall', ['2dUkl32yn9qRSPvBJVyWYz', null, 'UnsentWall', null, null, null, null, null, '.STANDARD.']);
        const realMut = view.getMutations().find((m) => m.type === 'CREATE_ENTITY' && m.entityId === real.expressId)!;
        useViewerStore.setState({
          undoStacks: new Map([...state().undoStacks, [WALL_MODEL, [...state().undoStacks.get(WALL_MODEL)!, realMut]]]),
        });
        state().tagMutationBatch([realMut.id], batch);
        noteMove(state(), WALL_MODEL, lastMove, true);
        const afterBatch = unsentEdits(view, revertedMutationIds(useViewerStore, WALL_MODEL));
        assert.ok(
          afterBatch.some((m) => m.id === realMut.id),
          `${label}: real element CREATE_ENTITY in the same batch must still be reported as unsent`,
        );

        // A later genuinely unsent edit (retype) after a sent shared-record move still fires the unsent-edits notice.
        state().setEntityType(WALL_MODEL, WALL, 'IFCCOLUMN', null);
        const afterRetype = unsentEdits(view, revertedMutationIds(useViewerStore, WALL_MODEL));
        assert.ok(afterRetype.some((m) => m.type === 'UPDATE_ENTITY_TYPE'), `${label}: retype stays unsent`);
        await new Promise((done) => setTimeout(done, 40));
        assert.equal(notices.length, 1, `${label}: real unsent edit after sent move still triggers the notice`);
      } finally {
        state().stopCollab();
      }
    }
  });

  it('shared room: duplicate A as B, rotate B then A, invalidate A, undo B restores B original yaw in reparsed STEP (#15403)', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    try {
      await state().startCollab({
        roomId: `dup-undo-yaw-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'dup-yaw.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      const dup = state().duplicateEntity(WALL_MODEL, WALL, '+X');
      assert.ok('expressId' in dup, 'error' in dup ? dup.error : '');
      const copyId = dup.expressId;
      assert.equal(state().rotateEntity(WALL_MODEL, copyId, Math.PI / 2).ok, true);
      assert.equal(state().rotateEntity(WALL_MODEL, WALL, -Math.PI / 2).ok, true);
      state().invalidateHistoryForEntity(WALL_MODEL, WALL);
      undoOlderStep();

      const reparsed = await parseStep(exportLiveStep(WALL_MODEL));
      const reader = new AnchorEntityReader(reparsed, null);
      const axisX = (id: number) => placementInAncestor(reader, refId(reader.entity(id)?.attributes[5])!, null)!.x;
      close(axisX(WALL), [0, -1, 0], 1e-5, 'A stays rotated at -90°');
      close(axisX(copyId), [1, 0, 0], 1e-5, 'B restored to original [1,0,0] yaw, not A yaw');
    } finally {
      state().stopCollab();
    }
  });

  it('shared room: mixed mirror results in one batchId keep the unsent move in unsentEdits (#15403)', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1, TWO_WALLS_SHARED_POINT);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    const origMirror = state().mirrorPlacementEdit;
    try {
      await state().startCollab({
        roomId: `mixed-batch-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'mixed.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      // First entity (#90) has no room path (mirror returns false); second (#50) publishes (returns true), same batchId.
      useViewerStore.setState({
        mirrorPlacementEdit: (mId, entityId, delta, yaw) =>
          entityId === 90 ? false : origMirror(mId, entityId, delta, yaw),
      });
      const sharedBatch = 'shared-drag-batch-15403';
      assert.equal(state().translateEntity(WALL_MODEL, 90, [1, 0, 0], sharedBatch).ok, true);
      const view = state().getMutationView(WALL_MODEL)!;
      const firstUnsentIds = unsentEdits(view, revertedMutationIds(useViewerStore, WALL_MODEL)).map((m) => m.id);
      assert.ok(firstUnsentIds.length > 0, 'first unsent move is recorded in unsentEdits');

      assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0], sharedBatch).ok, true);
      const remainingIds = new Set(unsentEdits(view, revertedMutationIds(useViewerStore, WALL_MODEL)).map((m) => m.id));
      for (const id of firstUnsentIds) {
        assert.ok(remainingIds.has(id), `second sent move in same batchId must not mark first unsent move (${id}) as sent`);
      }
      // Second move's own mutations were marked sent.
      const lastWallMut = state().undoStacks.get(WALL_MODEL)!.at(-1)!;
      assert.equal(remainingIds.has(lastWallMut.id), false, 'published second move is marked sent');

      // Restore real mirrorPlacementEdit before undoing the mixed batch:
      // #90 never published +1, so undo must NOT send -1 for #90 to peers, while #50 DOES send -2.
      const peerDeltas: Array<{ entityId: number; delta: [number, number, number]; yaw: number }> = [];
      useViewerStore.setState({
        mirrorPlacementEdit: (mId, entityId, delta, yaw = 0) => {
          peerDeltas.push({ entityId, delta: [...delta] as [number, number, number], yaw });
          return origMirror(mId, entityId, delta, yaw);
        },
      });
      state().undo(WALL_MODEL);
      assert.deepEqual(
        peerDeltas.map((d) => ({ entityId: d.entityId, dx: d.delta[0] })),
        [{ entityId: WALL, dx: -2 }],
        'undo must only send inverse delta for the published move (#50), never for the unpublished move (#90)',
      );
      assert.equal(
        state().readCollabPlacement(WALL_MODEL, 90)?.location[0] ?? 0,
        0,
        'peer placement for #90 stays at 0 (no spurious -1 from undoing an unpublished move)',
      );

      // History invalidation still tracks unpublished moves separately from publication.
      useViewerStore.setState({
        mirrorPlacementEdit: (mId, entityId, delta, yaw) =>
          entityId === 90 ? false : origMirror(mId, entityId, delta, yaw),
      });
      assert.equal(state().translateEntity(WALL_MODEL, 90, [1.5, 0, 0]).ok, true);
      const beforeInvalidate = state().undoStacks.get(WALL_MODEL)!.length;
      state().invalidateHistoryForEntity(WALL_MODEL, 90);
      assert.ok(
        state().undoStacks.get(WALL_MODEL)!.length < beforeInvalidate,
        'invalidateHistoryForEntity still clears an unpublished local move of #90',
      );
    } finally {
      useViewerStore.setState({ mirrorPlacementEdit: origMirror });
      state().stopCollab();
    }
  });

  it('seeded random room-history sequences with failing publishes never send an inverse for unpublished moves (#15403)', async () => {
    const twoWalls = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#90=IFCWALL('1cUkl32yn9qRSPvBJVyWYq',$,'WallB',$,$,#91,#80,$,.STANDARD.);
#91=IFCLOCALPLACEMENT(#41,#92);
#92=IFCAXIS2PLACEMENT3D(#93,$,$);
#93=IFCCARTESIANPOINT((0.,4.,0.));
ENDSEC;
END-ISO`);
    await seedRectangleWall(WALL_UNITS[0].unit, 1, twoWalls);
    const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
    const origMirror = state().mirrorPlacementEdit;
    try {
      await state().startCollab({
        roomId: `rand-fail-publish-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'rand.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      let allowPublish = true;
      const peerSum = new Map<number, { x: number; yaw: number }>([[WALL, { x: 0, yaw: 0 }], [90, { x: 0, yaw: 0 }]]);
      useViewerStore.setState({
        mirrorPlacementEdit: (mId, entityId, delta, yaw = 0) => {
          if (!allowPublish) return false;
          const ok = origMirror(mId, entityId, delta, yaw);
          if (ok !== false) {
            const cur = peerSum.get(entityId) ?? { x: 0, yaw: 0 };
            peerSum.set(entityId, { x: cur.x + delta[0], yaw: cur.yaw + yaw });
          }
          return ok;
        },
      });

      // Reference model: `allPublished` keeps every op ever published (even after redoRef is cleared); `op.applied` tracks room state.
      const allPublished: Array<{ id: number; dx: number; dyaw: number; applied: boolean }> = [];
      const undoRef: Array<Array<{ id: number; dx: number; dyaw: number; applied: boolean }>> = [];
      const redoRef: Array<Array<{ id: number; dx: number; dyaw: number; applied: boolean }>> = [];
      let seed = 0x2468ace1;
      const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };

      // Deterministic check: failed undo followed by working redo must NOT send +2 a second time (x stays 2, not 4).
      allowPublish = true;
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
      assert.ok(Math.abs(peerSum.get(WALL)!.x - 2) < 1e-6);
      allowPublish = false;
      state().undo(WALL_MODEL);
      assert.ok(Math.abs(peerSum.get(WALL)!.x - 2) < 1e-6, 'failed undo leaves peer at +2');
      allowPublish = true;
      state().redo(WALL_MODEL);
      assert.ok(Math.abs(peerSum.get(WALL)!.x - 2) < 1e-6, 'redo after failed undo must not double-apply (+2, not +4)');
      state().undo(WALL_MODEL);
      assert.ok(Math.abs(peerSum.get(WALL)!.x - 0) < 1e-6, 'subsequent working undo returns peer to 0');
      allowPublish = false;
      state().redo(WALL_MODEL);
      assert.ok(Math.abs(peerSum.get(WALL)!.x - 0) < 1e-6, 'failed redo leaves peer at 0');
      allowPublish = true;
      state().undo(WALL_MODEL);
      assert.ok(Math.abs(peerSum.get(WALL)!.x - 0) < 1e-6, 'undo after failed redo must not send spurious -2');

      for (let step = 0; step < 50; step++) {
        const action = next() % 5;
        if (action === 0 && undoRef.length > 0) {
          allowPublish = (next() % 3) !== 0; // 1/3 of undos fail to publish
          state().undo(WALL_MODEL);
          const batch = undoRef.pop()!;
          if (allowPublish) for (const op of batch) op.applied = false;
          redoRef.push(batch);
        } else if (action === 1 && redoRef.length > 0) {
          allowPublish = (next() % 3) !== 0; // 1/3 of redos fail to publish
          state().redo(WALL_MODEL);
          const batch = redoRef.pop()!;
          if (allowPublish) for (const op of batch) op.applied = true;
          undoRef.push(batch);
        } else if (action === 2) {
          // Standalone rotation with random publish success/failure.
          const id = (next() % 2) === 0 ? WALL : 90;
          allowPublish = (next() % 2) === 0;
          const dyaw = Math.PI / 4;
          assert.equal(state().rotateEntity(WALL_MODEL, id, dyaw).ok, true);
          const op = allowPublish ? { id, dx: 0, dyaw, applied: true } : null;
          if (op) allPublished.push(op);
          undoRef.push(op ? [op] : []);
          redoRef.length = 0;
        } else {
          // Single or mixed 2-step shared-batch translation with random publish success/failure.
          const count = (next() % 2) + 1;
          const batchId = `rand-b-${step}`;
          const publishedOps: Array<{ id: number; dx: number; dyaw: number; applied: boolean }> = [];
          for (let k = 0; k < count; k++) {
            const id = (next() % 2) === 0 ? WALL : 90;
            allowPublish = (next() % 2) === 0;
            const dx = ((next() % 4) + 1) * 0.5;
            assert.equal(state().translateEntity(WALL_MODEL, id, [dx, 0, 0], batchId).ok, true);
            if (allowPublish) {
              const op = { id, dx, dyaw: 0, applied: true };
              allPublished.push(op);
              publishedOps.push(op);
            }
          }
          undoRef.push(publishedOps);
          redoRef.length = 0;
        }
        // Expected peer cumulative delta equals the exact sum of all ops currently applied in the room.
        const expected = new Map<number, { x: number; yaw: number }>([[WALL, { x: 0, yaw: 0 }], [90, { x: 0, yaw: 0 }]]);
        for (const op of allPublished) {
          if (!op.applied) continue;
          const cur = expected.get(op.id)!;
          cur.x += op.dx;
          cur.yaw += op.dyaw;
        }
        for (const id of [WALL, 90]) {
          const got = peerSum.get(id)!;
          const want = expected.get(id)!;
          assert.ok(Math.abs(got.x - want.x) < 1e-6, `step ${step} #${id} peer x=${got.x} != expected ${want.x}`);
          assert.ok(Math.abs(got.yaw - want.yaw) < 1e-6, `step ${step} #${id} peer yaw=${got.yaw} != expected ${want.yaw}`);
        }
      }
    } finally {
      useViewerStore.setState({ mirrorPlacementEdit: origMirror });
      state().stopCollab();
    }
  });

  it('moveAttachedTargetIn includes carried part IDs in remesh targets on move, undo, and redo (#15403)', async () => {
    const slabWithCarriedPart = (step: string) => step
      .replace(/IFCWALL\((.*)\.STANDARD\.\)/, 'IFCSLAB($1.FLOOR.)')
      .replace('ENDSEC;\nEND-ISO', `
#90=IFCSLAB('1cUkl32yn9qRSPvBJVyWYq',$,'StrangerSlab',$,$,#51,#80,$,.FLOOR.);
#71=IFCBUILDINGELEMENTPART('2cUkl32yn9qRSPvBJVyWYr',$,'SlabPart',$,$,#72,#80,$,$);
#72=IFCLOCALPLACEMENT(#51,#73);
#73=IFCAXIS2PLACEMENT3D(#74,$,$);
#74=IFCCARTESIANPOINT((0.5,0.,0.));
#75=IFCRELAGGREGATES('3cUkl32yn9qRSPvBJVyWYs',$,$,$,#50,(#71));
ENDSEC;
END-ISO`);
    const remeshedBatches: number[][] = [];
    setRemeshClientFactory(async () => ({
      alive: true,
      remesh: async (req: { targets: Iterable<number> }) => {
        remeshedBatches.push([...req.targets]);
        return { meshes: [], csgFailures: 0, ms: { prepass: 1, produce: 1 } };
      },
      styleWire: async () => ({
        styleIds: new Uint32Array(), styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
      }),
      setConfig() {},
      dispose() {},
    }) as never);
    try {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, slabWithCarriedPart);
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
      await new Promise((done) => setTimeout(done, 40));
      assert.ok(remeshedBatches.at(-1)?.includes(WALL), 'slab remeshed on move');
      assert.ok(remeshedBatches.at(-1)?.includes(71), 'carried part #71 included in remesh targets on move');

      const countBeforeUndo = remeshedBatches.length;
      state().undo(WALL_MODEL);
      await new Promise((done) => setTimeout(done, 40));
      assert.ok(remeshedBatches.length > countBeforeUndo, 'undo triggers remesh');
      assert.ok(remeshedBatches.at(-1)?.includes(71), 'carried part #71 included in remesh targets on undo');

      const countBeforeRedo = remeshedBatches.length;
      state().redo(WALL_MODEL);
      await new Promise((done) => setTimeout(done, 40));
      assert.ok(remeshedBatches.length > countBeforeRedo, 'redo triggers remesh');
      assert.ok(remeshedBatches.at(-1)?.includes(71), 'carried part #71 included in remesh targets on redo');
    } finally {
      setRemeshClientFactory(null);
    }
  });

  it('shared room: multi-level relative followers (move + rotate) stay synced across remesh, Undo/Redo, guest STEP, and unsent-edits (#15403)', async (t) => {
    const notices: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { notices.push(message); });
    const multiLevel = (step: string) => step.replace('ENDSEC;\nEND-ISO', `
#260=IFCBUILDINGELEMENTPROXY('7bUkl32yn9qRSPvBJVyWYb',$,'Branch',$,$,#261,#80,$,$);
#261=IFCLOCALPLACEMENT(#51,#262);
#262=IFCAXIS2PLACEMENT3D(#263,#54,#55);
#263=IFCCARTESIANPOINT((0.,1.,0.));
#270=IFCBUILDINGELEMENTPROXY('7cUkl32yn9qRSPvBJVyWYc',$,'Apple',$,$,#271,#80,$,$);
#271=IFCLOCALPLACEMENT(#261,#272);
#272=IFCAXIS2PLACEMENT3D(#273,#54,#55);
#273=IFCCARTESIANPOINT((0.5,0.,0.));
#90=IFCWALL('7dUkl32yn9qRSPvBJVyWYd',$,'StrangerSharingPt',$,$,#91,#80,$,.STANDARD.);
#91=IFCLOCALPLACEMENT(#41,#92);
#92=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#95=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#96,$);
#96=IFCLOCALPLACEMENT(#41,#21);
ENDSEC;
END-ISO`);
    const remeshedBatches: number[][] = [];
    setRemeshClientFactory(async () => ({
      alive: true,
      remesh: async (req: { targets: Iterable<number> }) => {
        remeshedBatches.push([...req.targets]);
        return { meshes: [], csgFailures: 0, ms: { prepass: 1, produce: 1 } };
      },
      styleWire: async () => ({
        styleIds: new Uint32Array(), styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
      }),
      setConfig() {},
      dispose() {},
    }) as never);
    try {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, multiLevel);
      const { ifcDataStore: store, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
      const before = worldOrigins(store!);
      await state().startCollab({
        roomId: `multi-level-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'multi-level.ifc', store: store!, isIfcx: false,
            meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      // Move Tree (#50): Branch (#260) and Apple (#270) follow in STEP, remesh, and Undo/Redo; Stranger (#90) stays put.
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
      await new Promise((done) => setTimeout(done, 40));
      assert.ok(remeshedBatches.at(-1)?.includes(260) && remeshedBatches.at(-1)?.includes(270), 'move remeshes multi-level followers');
      const afterMove = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
      assert.deepEqual([...afterMove.keys()].sort((a, b) => a - b), [50, 260, 270]);

      // Rotate Tree (#50): Branch (#260) and Apple (#270) rotate along and are in remesh targets; Stranger (#90) stays unrotated.
      assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);
      await new Promise((done) => setTimeout(done, 40));
      assert.ok(remeshedBatches.at(-1)?.includes(260) && remeshedBatches.at(-1)?.includes(270), 'rotate remeshes multi-level followers');

      // Zero unsent edits and zero false notices.
      const view = state().getMutationView(WALL_MODEL)!;
      assert.deepEqual(unsentEdits(view, revertedMutationIds(useViewerStore, WALL_MODEL)), []);
      assert.deepEqual(notices, []);

      // Guest STEP export matches owner (50, 260, 270 moved/rotated; 90 untouched).
      const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `guest-ml-${crypto.randomUUID()}`);
      try {
        await guest.reconstructor.reconstruct();
        const joined = guest.store.state().models.values().next().value!;
        const { content, stats } = await exportModelStep({
          modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
          options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
        });
        assert.deepEqual(stats.warnings.filter((w) => w.includes('old place')), []);
        const guestText = typeof content === 'string' ? content : new TextDecoder().decode(content);
        const guestMoved = movedProducts(before, worldOrigins(await parseStep(guestText)));
        assert.deepEqual([...guestMoved.keys()].sort((a, b) => a - b), [50, 260, 270]);
      } finally {
        guest.reconstructor.teardown();
      }

      // Undo both -> remeshes followers and restores all origins to 0 delta; peer edit arrives in between; re-move still splits shared point cleanly.
      state().undo(WALL_MODEL);
      state().undo(WALL_MODEL);
      await new Promise((done) => setTimeout(done, 40));
      assert.ok(remeshedBatches.at(-1)?.includes(260) && remeshedBatches.at(-1)?.includes(270), 'undo remeshes multi-level followers');
      assert.equal(movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)))).size, 0);
      // Colleague edit arrives in between cached moves; subsequent move still splits shared point cleanly.
      collab.setAttribute(state().collabSession!.doc, pathForEntity(store!, 90)!, 'bsi::ifc::prop::Description', 'PeerEdit');
      await new Promise((done) => setTimeout(done, 20));
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
      await new Promise((done) => setTimeout(done, 40));
      assert.deepEqual([...movedProducts(before, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)))).keys()].sort((a, b) => a - b), [50, 260, 270]);
    } finally {
      state().stopCollab();
      setRemeshClientFactory(null);
    }
  });

  it('non-silent owner notice when unowned followers stay on a split shared placement, and silent follow after deleting the co-owner (#15403)', async (t) => {
    for (const [locale, cat] of [['en', noticesEn], ['de', noticesDe], ['fr', noticesFr], ['it', noticesIt], ['ru', noticesRu]] as const) {
      const entry = cat['notices.edit.sharedPlacementFollowersStayed'];
      assert.ok(entry && typeof entry === 'object' && typeof entry.one === 'string' && typeof entry.other === 'string',
        `${locale} defines plural notices.edit.sharedPlacementFollowersStayed`);
    }
    const toasts: string[] = [];
    const warns: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { toasts.push(message); });
    t.mock.method(console, 'warn', (...args: unknown[]) => { warns.push(args.map(String).join(' ')); });
    const sharedWithFollower = (step: string) => step.replace('ENDSEC;\nEND-ISO', [
      "#95=IFCWALL('8aUkl32yn9qRSPvBJVyWYa',$,'Sibling',$,$,#51,#80,$,.STANDARD.);",
      "#96=IFCFURNISHINGELEMENT('8bUkl32yn9qRSPvBJVyWYb',$,'UnownedFollower',$,$,#97,#80,$);",
      '#97=IFCLOCALPLACEMENT(#51,#98);',
      '#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);',
      '#99=IFCCARTESIANPOINT((0.,0.,0.));',
      'ENDSEC;\nEND-ISO',
    ].join('\n'));

    // 1. translateEntity on shared LP leaves #96 behind and surfaces a toast + console warning.
    await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedWithFollower);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    assert.equal(toasts.length, 1, 'translateEntity surfaces stayed-followers toast');
    assert.match(toasts[0]!, /shared placement stayed/i);
    assert.ok(warns.some((w) => w.includes('#96')), 'console warning names #96');

    // 2. setEntityPosition on sibling #95 (former co-owner #50 already split) STILL leaves #96 behind and notifies.
    toasts.length = 0;
    warns.length = 0;
    assert.equal(state().setEntityPosition(WALL_MODEL, 95, [2, 6, 0]).ok, true);
    assert.equal(toasts.length, 1, 'setEntityPosition surfaces stayed-followers toast');
    assert.ok(warns.some((w) => w.includes('#96')));

    // 3. rotateEntity on fresh shared LP also leaves #96 behind and notifies.
    await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedWithFollower);
    toasts.length = 0;
    warns.length = 0;
    assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);
    assert.equal(toasts.length, 1, 'rotateEntity surfaces stayed-followers toast');
    assert.ok(warns.some((w) => w.includes('#96')));

    // 4. Deleting the co-owner (#95) first makes #50 the sole remaining user: #96 follows #50 and NO stayed-followers toast fires.
    await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedWithFollower);
    const beforeDel = worldOrigins(state().models.get(WALL_MODEL)!.ifcDataStore!);
    toasts.length = 0;
    warns.length = 0;
    assert.equal(state().removeEntity(WALL_MODEL, 95), true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
    assert.deepEqual(toasts, [], 'no stayed-followers toast when co-owner was deleted');
    const afterDel = movedProducts(beforeDel, worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))));
    assert.deepEqual([...afterDel.keys()].sort((a, b) => a - b), [50, 96]);
    close(afterDel.get(96), [2, 0, 0], 1e-4);

    // 5. Deleting #95, moving or turning #50, then peer clearing #50's history and undoing #95's delete:
    //    #95 MUST return at its original untouched position/orientation, while #50 and #96 keep #50's edit;
    //    and a peer move of #50 writes into #50's own cloned placement in the owner's STEP file.
    for (const kind of ['move', 'rotate'] as const) {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedWithFollower);
      const origStore = state().models.get(WALL_MODEL)!.ifcDataStore!;
      const origFrames = worldOrigins(origStore);
      assert.equal(state().removeEntity(WALL_MODEL, 95), true);
      if (kind === 'move') assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
      else assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);
      // Peer renames #50 -> clears #50's move/rotate from owner's undo stack.
      state().invalidateHistoryForEntity(WALL_MODEL, WALL);
      // Owner presses Undo -> restores deleted #95.
      undoOlderStep();
      const reopened = await parseStep(exportLiveStep(WALL_MODEL));
      const reader = new AnchorEntityReader(reopened, null);
      const lp95 = refId(reader.entity(95)?.attributes[5])!;
      const frame95 = placementInAncestor(reader, lp95, null)!;
      close(frame95.o, origFrames.get(95)!, 1e-4, `${kind}: restored #95 origin`);
      close(frame95.x, [1, 0, 0], 1e-4, `${kind}: restored #95 orientation`);
      const lp50 = refId(reader.entity(50)?.attributes[5])!;
      assert.notEqual(lp50, lp95, `${kind}: #50 owns its own cloned LP distinct from restored #95`);
    }

    // Peer move of #50 after owner deleted #95 and moved #50 writes into owner's STEP file (not refused by elementsAt).
    await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedWithFollower);
    assert.equal(state().removeEntity(WALL_MODEL, 95), true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    const peerWritten = placementIntoFile(useViewerStore.getState, WALL_MODEL, WALL, [0, 2, 0], 0);
    assert.ok(peerWritten && peerWritten.length > 0, 'peer move of #50 writes into #50 cloned LP');
    const afterPeer = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
    close(afterPeer.get(WALL), [3, 1, 2], 1e-4, 'owner STEP includes peer Z+2m move');

    // 6. Guest STEP export MUST NOT be silent when owner deleted #95, moved #50 (carrying #96),
    //    peer cleared #50's history, owner undid delete (#95 back), and #96 also moved itself (before or after).
    for (const order of ['after-undo', 'before-delete'] as const) {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => sharedWithFollower(step).replace(
        'ENDSEC;\nEND-ISO',
        "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);\n#111=IFCLOCALPLACEMENT(#41,#21);\nENDSEC;\nEND-ISO",
      ));
      const { ifcDataStore: curStore, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
      const baseMesh = geometryResult!.meshes[0]!;
      const extraMeshes = [...geometryResult!.meshes, { ...baseMesh, expressId: 95 }, { ...baseMesh, expressId: 96 }];
      await state().startCollab({
        roomId: `bfol-${order}-${crypto.randomUUID()}`,
        role: 'admin',
        seed: {
          models: [{
            modelId: WALL_MODEL, name: 'bfol.ifc', store: curStore!, isIfcx: false,
            meshes: extraMeshes, idOffset, schemaVersion: 'IFC4',
            portableStepSource: curStore!.source.materialize(), portableStepSourceFormat: 'step',
          }],
        },
      });
      try {
        if (order === 'before-delete') assert.equal(state().translateEntity(WALL_MODEL, 96, [0, 1, 0]).ok, true);
        assert.equal(state().removeEntity(WALL_MODEL, 95), true);
        assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
        state().invalidateHistoryForEntity(WALL_MODEL, WALL);
        undoOlderStep();
        if (order === 'after-undo') assert.equal(state().translateEntity(WALL_MODEL, 96, [0, 1, 0]).ok, true);
        const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `bfol-guest-${order}`);
        try {
          await guest.reconstructor.reconstruct();
          const joined = guest.store.state().models.values().next().value!;
          const { stats } = await exportModelStep({
            modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
          });
          assert.ok(
            stats.warnings.some((w) => w.includes('did not follow') && w.includes('UnownedFollower (#96)')),
            `${order}: guest STEP export warns that UnownedFollower (#96) did not follow (got: ${JSON.stringify(stats.warnings)})`,
          );
        } finally {
          guest.reconstructor.teardown();
        }
      } finally {
        state().stopCollab();
      }
    }

    // 7. Owned direct sharer (`IfcRelAggregates(#50 -> #95)`) on #51 with unowned follower #96:
    //    (a) Live #95 alone with #50 (no unrelated sharer): they count as one user -> #50, #95, and #96 move together in place
    //        with 0 notices and 0 new entities across 10 repeated moves.
    //    (b) Live #95 + unrelated stranger #98 on #51: #50 and #95 split ONCE, #96 stays with non-silent notice, and
    //        10 repeated moves add 0 extra dead records.
    //    (c) Deleted #95 + move #50 + peer invalidates #50 + undo #95's delete: #95 returns undisplaced at [2, 1, 0].
    const ownedSharedWithFollower = (step: string) => sharedWithFollower(step).replace(
      'ENDSEC;\nEND-ISO',
      "#115=IFCRELAGGREGATES('7gUkl32yn9qRSPvBJVyWY9',$,$,$,#50,(#95));\nENDSEC;\nEND-ISO",
    );
    toasts.length = 0;
    await seedRectangleWall(WALL_UNITS[0].unit, 1, ownedSharedWithFollower);
    for (let i = 0; i < 10; i++) assert.equal(state().translateEntity(WALL_MODEL, WALL, [0.2, 0, 0]).ok, true);
    const liveOwnedOrigins = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
    close(liveOwnedOrigins.get(WALL), [4, 1, 0]);
    close(liveOwnedOrigins.get(95), [4, 1, 0]);
    close(liveOwnedOrigins.get(96), [4, 1, 0]);
    assert.equal(toasts.length, 0, 'wall and its own part count as one user: no false left-behind notice');
    assert.equal(state().getMutationView(WALL_MODEL)!.getNewEntities().length, 0, '10 repeated moves add 0 dead records');

    const ownedPlusStranger = (step: string) => ownedSharedWithFollower(step).replace(
      'ENDSEC;\nEND-ISO',
      "#116=IFCWALL('7hUkl32yn9qRSPvBJVyWYa',$,'Stranger116',$,$,#51,#80,$,.STANDARD.);\nENDSEC;\nEND-ISO",
    );
    toasts.length = 0;
    await seedRectangleWall(WALL_UNITS[0].unit, 1, ownedPlusStranger);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
    const afterFirstSplitCount = state().getMutationView(WALL_MODEL)!.getNewEntities().length;
    for (let i = 0; i < 9; i++) assert.equal(state().translateEntity(WALL_MODEL, WALL, [0.1, 0, 0]).ok, true);
    assert.equal(state().getMutationView(WALL_MODEL)!.getNewEntities().length, afterFirstSplitCount, 'repeated moves after split add 0 dead records');
    const liveStrOrigins = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
    close(liveStrOrigins.get(WALL), [4.9, 1, 0]);
    close(liveStrOrigins.get(95), [4.9, 1, 0]);
    close(liveStrOrigins.get(96), [2, 1, 0]);
    close(liveStrOrigins.get(116), [2, 1, 0]);
    assert.equal(toasts.length, 1, 'unowned follower #96 staying behind on stranger-shared LP triggers non-silent notice once');

    await seedRectangleWall(WALL_UNITS[0].unit, 1, ownedSharedWithFollower);
    assert.equal(state().removeEntity(WALL_MODEL, 95), true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true);
    state().invalidateHistoryForEntity(WALL_MODEL, WALL);
    undoOlderStep();
    const afterUndoOwnedDel = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
    close(afterUndoOwnedDel.get(WALL), [4, 1, 0]);
    close(afterUndoOwnedDel.get(96), [4, 1, 0]);
    close(afterUndoOwnedDel.get(95), [2, 1, 0]);

    // 8. Owned part moved first, then owner moves/rotates: part follows owner keeping its own offset,
    //    across wall-then-storey, opening-then-wall, and part-then-assembly, with undo/redo, save/reload,
    //    and exact owner-file === guest-file parity in a shared room (#15403).
    const partThenOwnerCases = [
      {
        name: 'wall then storey',
        ownerId: 40,
        partId: WALL,
        siblingId: 95,
        partDelta: [1, 0, 0] as [number, number, number],
        ownerDelta: [5, 0, 0] as [number, number, number],
        rewrite: (step: string) => step
          .replace("#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#41,", "#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#51,")
          .replace("#60=IFCRELCONTAINEDINSPATIALSTRUCTURE('1kTvXnbbzCWw8lcMd1dR4o',$,$,$,(#50),#40);", "#60=IFCRELCONTAINEDINSPATIALSTRUCTURE('1kTvXnbbzCWw8lcMd1dR4o',$,$,$,(#50,#95),#40);")
          .replace('ENDSEC;\nEND-ISO', [
            "#95=IFCWALL('8aUkl32yn9qRSPvBJVyWY0',$,'Wall2',$,$,#51,#80,$,.STANDARD.);",
            "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
            '#111=IFCLOCALPLACEMENT(#41,#21);',
            'ENDSEC;\nEND-ISO',
          ].join('\n')),
        extraMeshes: [40, 95],
      },
      {
        name: 'opening then wall',
        ownerId: WALL,
        partId: 95,
        siblingId: null as number | null,
        partDelta: [0, 0, 0.5] as [number, number, number],
        ownerDelta: [3, 0, 0] as [number, number, number],
        rewrite: (step: string) => step.replace('ENDSEC;\nEND-ISO', [
          "#95=IFCOPENINGELEMENT('8cUkl32yn9qRSPvBJVyWY2',$,'Open1',$,$,#51,#80,$,.OPENING.);",
          "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
          '#111=IFCLOCALPLACEMENT(#41,#21);',
          "#120=IFCRELVOIDSELEMENT('8dUkl32yn9qRSPvBJVyWY3',$,$,$,#50,#95);",
          'ENDSEC;\nEND-ISO',
        ].join('\n')),
        extraMeshes: [95],
      },
      {
        name: 'part then assembly',
        ownerId: 98,
        partId: WALL,
        siblingId: 95,
        partDelta: [1, 0, 0] as [number, number, number],
        ownerDelta: [5, 0, 0] as [number, number, number],
        rewrite: (step: string) => step.replace('ENDSEC;\nEND-ISO', [
          "#98=IFCELEMENTASSEMBLY('8eUkl32yn9qRSPvBJVyWY4',$,'Asm1',$,$,#51,#80,$,$,.NOTDEFINED.);",
          "#95=IFCWALL('8fUkl32yn9qRSPvBJVyWY5',$,'Part2',$,$,#51,#80,$,.STANDARD.);",
          "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
          '#111=IFCLOCALPLACEMENT(#41,#21);',
          "#120=IFCRELAGGREGATES('8gUkl32yn9qRSPvBJVyWY6',$,$,$,#98,(#50,#95));",
          'ENDSEC;\nEND-ISO',
        ].join('\n')),
        extraMeshes: [98, 95],
      },
    ] as const;

    for (const tc of partThenOwnerCases) {
      await seedRectangleWall(WALL_UNITS[0].unit, 1, tc.rewrite);
      const curModel = state().models.get(WALL_MODEL)!;
      const baseMesh = curModel.geometryResult!.meshes[0]!;
      const nextModels = new Map(state().models);
      nextModels.set(WALL_MODEL, {
        ...curModel,
        geometryResult: { ...curModel.geometryResult!, meshes: [...curModel.geometryResult!.meshes, ...tc.extraMeshes.map((expressId) => ({ ...baseMesh, expressId }))] },
      });
      useViewerStore.setState({ models: nextModels });
      const origOrigins = worldOrigins(curModel.ifcDataStore!);
      const seed = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
      await state().startCollab({ roomId: `part-first-${tc.name.replace(/\s+/g, '-')}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
      try {
        // Move part first, then owner.
        assert.equal(state().translateEntity(WALL_MODEL, tc.partId, tc.partDelta).ok, true, `${tc.name}: move part`);
        assert.equal(state().translateEntity(WALL_MODEL, tc.ownerId, tc.ownerDelta).ok, true, `${tc.name}: move owner`);

        const ownerOrigins = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
        const wantOwner = origOrigins.get(tc.ownerId)!.map((v, i) => v + tc.ownerDelta[i]!);
        const wantPart = origOrigins.get(tc.partId)!.map((v, i) => v + tc.partDelta[i]! + tc.ownerDelta[i]!);
        close(ownerOrigins.get(tc.ownerId), wantOwner, 1e-4, `${tc.name}: owner moved`);
        close(ownerOrigins.get(tc.partId), wantPart, 1e-4, `${tc.name}: part followed owner keeping offset`);
        if (tc.siblingId !== null) {
          close(ownerOrigins.get(tc.siblingId), origOrigins.get(tc.siblingId)!.map((v, i) => v + tc.ownerDelta[i]!), 1e-4, `${tc.name}: sibling followed owner`);
        }

        // Guest exported STEP matches owner STEP with 0 omitted/stayed warnings.
        const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `part-first-guest-${tc.ownerId}`);
        try {
          await guest.reconstructor.reconstruct();
          const joined = guest.store.state().models.values().next().value!;
          const { content, stats } = await exportModelStep({
            modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
          });
          assert.deepEqual(stats.warnings, [], `${tc.name}: guest export has no warnings`);
          const guestOrigins = worldOrigins(await parseStep(typeof content === 'string' ? content : new TextDecoder().decode(content)));
          close(guestOrigins.get(tc.ownerId), wantOwner, 1e-4, `${tc.name}: guest owner == owner`);
          close(guestOrigins.get(tc.partId), wantPart, 1e-4, `${tc.name}: guest part == owner`);
          if (tc.siblingId !== null) {
            close(guestOrigins.get(tc.siblingId), origOrigins.get(tc.siblingId)!.map((v, i) => v + tc.ownerDelta[i]!), 1e-4, `${tc.name}: guest sibling == owner`);
          }
        } finally {
          guest.reconstructor.teardown();
        }

        // Undo owner -> part keeps its own offset; redo owner -> part back at combined offset; undo both -> original!
        state().undo(WALL_MODEL);
        const afterUndoOwner = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
        close(afterUndoOwner.get(tc.ownerId), origOrigins.get(tc.ownerId)!, 1e-4, `${tc.name}: undo owner restores owner`);
        close(afterUndoOwner.get(tc.partId), origOrigins.get(tc.partId)!.map((v, i) => v + tc.partDelta[i]!), 1e-4, `${tc.name}: undo owner keeps part offset`);

        state().redo(WALL_MODEL);
        const afterRedoOwner = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
        close(afterRedoOwner.get(tc.partId), wantPart, 1e-4, `${tc.name}: redo owner restores combined offset`);

        // Rotate owner 90 deg -> part turns and orbits with owner.
        assert.equal(state().rotateEntity(WALL_MODEL, tc.ownerId, Math.PI / 2).ok, true, `${tc.name}: rotate owner`);
        const afterRotStore = await parseStep(exportLiveStep(WALL_MODEL));
        const rotReader = new AnchorEntityReader(afterRotStore, null);
        const partFrame = placementInAncestor(rotReader, refId(rotReader.entity(tc.partId)?.attributes[5])!, null)!;
        close(partFrame.x, [0, 1, 0], 1e-4, `${tc.name}: part turned 90 deg with owner`);

        state().undo(WALL_MODEL);
        state().undo(WALL_MODEL);
        state().undo(WALL_MODEL);
        const afterUndoAll = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL)));
        close(afterUndoAll.get(tc.ownerId), origOrigins.get(tc.ownerId)!, 1e-4, `${tc.name}: undo all owner`);
        close(afterUndoAll.get(tc.partId), origOrigins.get(tc.partId)!, 1e-4, `${tc.name}: undo all part`);
      } finally {
        state().stopCollab();
      }
    }

    // 9. Rotated shared ancestor LP (#51 yaw 90 deg): moving owned part #50 in a room, undoing, and redoing
    //    must keep owner STEP, guest STEP, and room placement exact without double-rotating the delta (#15403).
    await seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => step
      .replace("#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#41,", "#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#51,")
      .replace('#55=IFCDIRECTION((1.,0.,0.));', '#55=IFCDIRECTION((0.,1.,0.));')
      .replace('ENDSEC;\nEND-ISO', "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);\n#111=IFCLOCALPLACEMENT(#41,#21);\nENDSEC;\nEND-ISO"));
    const rotModel = state().models.get(WALL_MODEL)!;
    const rotBaseMesh = rotModel.geometryResult!.meshes[0]!;
    const rotModels = new Map(state().models);
    rotModels.set(WALL_MODEL, {
      ...rotModel,
      geometryResult: { ...rotModel.geometryResult!, meshes: [...rotModel.geometryResult!.meshes, { ...rotBaseMesh, expressId: 40 }] },
    });
    useViewerStore.setState({ models: rotModels });
    const rotOrig = worldOrigins(rotModel.ifcDataStore!);
    const rotSeed = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
    await state().startCollab({ roomId: `rot-part-first-${crypto.randomUUID()}`, role: 'admin', seed: { models: rotSeed.models } });
    try {
      assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
      close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(WALL), [3, 1, 0], 1e-4, 'rotated parent: owner #50 moved +1 world X');
      const g1 = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), 'rot-guest-1');
      try {
        await g1.reconstructor.reconstruct();
        const joined = g1.store.state().models.values().next().value!;
        const { content, stats } = await exportModelStep({
          modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
          options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
        });
        assert.deepEqual(stats.warnings, []);
        close(worldOrigins(await parseStep(typeof content === 'string' ? content : new TextDecoder().decode(content))).get(WALL), [3, 1, 0], 1e-4, 'rotated parent: guest #50 == owner');
      } finally {
        g1.reconstructor.teardown();
      }
      state().undo(WALL_MODEL);
      close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(WALL), rotOrig.get(WALL)!, 1e-4, 'rotated parent: undo owner');
      const gUndo = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), 'rot-guest-undo');
      try {
        await gUndo.reconstructor.reconstruct();
        const joined = gUndo.store.state().models.values().next().value!;
        const { content } = await exportModelStep({
          modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
          options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
        });
        close(worldOrigins(await parseStep(typeof content === 'string' ? content : new TextDecoder().decode(content))).get(WALL), rotOrig.get(WALL)!, 1e-4, 'rotated parent: guest undo == orig');
      } finally {
        gUndo.reconstructor.teardown();
      }
      state().redo(WALL_MODEL);
      close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(WALL), [3, 1, 0], 1e-4, 'rotated parent: redo owner');
    } finally {
      state().stopCollab();
    }
  });

  it('hung part keeps pre-split axes and origin across typed positions, repeated X+ clicks on a turned wall, owner moves, undo/redo, session restore, and collab guests (#15403)', async () => {
    const partGuid = '9aUkl32yn9qRSPvBJVyWY1';
    const partOnWall = (turned90: boolean) => (step: string) => {
      const base = turned90 ? step.replace('#55=IFCDIRECTION((1.,0.,0.));', '#55=IFCDIRECTION((0.,1.,0.));') : step;
      return base.replace('ENDSEC;\nEND-ISO', [
        `#95=IFCBUILDINGELEMENTPART('${partGuid}',$,'Part95',$,$,#51,#80,$,$);`,
        "#96=IFCRELAGGREGATES('9bUkl32yn9qRSPvBJVyWY2',$,$,$,#50,(#95));",
        "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
        '#111=IFCLOCALPLACEMENT(#41,#21);',
        'ENDSEC;\nEND-ISO',
      ].join('\n'));
    };

    // 1. Typing 5,1,0 moves part to (5,1,0), fields & result stay (5,1,0), typing 5,1,0 again is a no-op with 0 new records.
    await seedRectangleWall(WALL_UNITS[0].unit, 1, partOnWall(false));
    close(state().readEntityPosition(WALL_MODEL, 95), [2, 1, 0], 1e-6, 'initial part position');
    const firstSet = state().setEntityPosition(WALL_MODEL, 95, [5, 1, 0]);
    assert.equal(firstSet.ok, true);
    if (firstSet.ok) close(firstSet.newCoordinates, [5, 1, 0], 1e-6, 'first setEntityPosition newCoordinates');
    close(state().readEntityPosition(WALL_MODEL, 95), [5, 1, 0], 1e-6, 'fields stay at 5,1,0 after split');
    close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(95), [5, 1, 0], 1e-4, 'STEP at 5,1,0');

    const view1 = state().getMutationView(WALL_MODEL)!;
    const newCountBefore = view1.getNewEntityCount();
    const mutCountBefore = view1.getMutationCount();
    const repeatSet = state().setEntityPosition(WALL_MODEL, 95, [5, 1, 0]);
    assert.equal(repeatSet.ok, true);
    if (repeatSet.ok) close(repeatSet.newCoordinates, [5, 1, 0], 1e-6, 'repeated 5,1,0 newCoordinates');
    assert.equal(view1.getNewEntityCount(), newCountBefore, 'repeated 5,1,0 adds 0 new entities');
    assert.equal(view1.getMutationCount(), mutCountBefore, 'repeated 5,1,0 adds 0 mutations');
    close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(95), [5, 1, 0], 1e-4, 'STEP still at 5,1,0');

    // Typing a new coordinate (7,2,0) lands at (7,2,0) in both fields and STEP.
    const nextSet = state().setEntityPosition(WALL_MODEL, 95, [7, 2, 0]);
    assert.equal(nextSet.ok, true);
    if (nextSet.ok) close(nextSet.newCoordinates, [7, 2, 0], 1e-6, 'second target newCoordinates');
    close(state().readEntityPosition(WALL_MODEL, 95), [7, 2, 0], 1e-6, 'second target fields');
    close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(95), [7, 2, 0], 1e-4, 'second target STEP');

    // 2. Wall turned 90°: every X+ click moves along the SAME pre-split X axis ((2,1,0)->(3,1,0)->(4,1,0)),
    //    isTurned stays false, owner move shifts part fields by the same delta, and undo/redo/restore/guest all agree.
    for (const unit of [WALL_UNITS[0], WALL_UNITS[1]]) {
      await seedRectangleWall(unit.unit, unit.scale, partOnWall(true));
      const m = state().models.get(WALL_MODEL)!;
      const baseMesh = m.geometryResult!.meshes[0]!;
      const models = new Map(state().models);
      models.set(WALL_MODEL, { ...m, geometryResult: { ...m.geometryResult!, meshes: [...m.geometryResult!.meshes, { ...baseMesh, expressId: 95 }] } });
      useViewerStore.setState({ models });

      const seed = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
      await state().startCollab({ roomId: `hung-axes-${unit.scale}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
      try {
        const axesState = () => ({ models: state().models, modelPlacement: state().modelPlacement, mutationViews: state().mutationViews });
        assert.equal(isTurned(axesState(), WALL_MODEL, 95), false, `scale=${unit.scale}: not turned before split`);
        close(state().readEntityPosition(WALL_MODEL, 95), [2, 1, 0], 1e-6, `scale=${unit.scale}: start`);

        const click1 = state().translateEntity(WALL_MODEL, 95, [1, 0, 0]);
        assert.equal(click1.ok, true);
        if (click1.ok) close(click1.newCoordinates, [3, 1, 0], 1e-4, `scale=${unit.scale}: click1 result`);
        close(state().readEntityPosition(WALL_MODEL, 95), [3, 1, 0], 1e-4, `scale=${unit.scale}: click1 fields`);
        assert.equal(isTurned(axesState(), WALL_MODEL, 95), false, `scale=${unit.scale}: still not turned after split`);
        close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(95), [3 * unit.scale, 1 * unit.scale, 0], 1e-3, `scale=${unit.scale}: click1 STEP`);

        const click2 = state().translateEntity(WALL_MODEL, 95, [1, 0, 0]);
        assert.equal(click2.ok, true);
        if (click2.ok) close(click2.newCoordinates, [4, 1, 0], 1e-4, `scale=${unit.scale}: click2 result`);
        close(state().readEntityPosition(WALL_MODEL, 95), [4, 1, 0], 1e-4, `scale=${unit.scale}: click2 fields`);
        close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(95), [4 * unit.scale, 1 * unit.scale, 0], 1e-3, `scale=${unit.scale}: click2 STEP`);

        // Re-typing (4,1,0) on the turned wall is a no-op with 0 new records.
        const viewT = state().getMutationView(WALL_MODEL)!;
        const mutsBeforeNoop = viewT.getMutationCount();
        const noop = state().setEntityPosition(WALL_MODEL, 95, [4, 1, 0]);
        assert.equal(noop.ok, true);
        assert.equal(viewT.getMutationCount(), mutsBeforeNoop, `scale=${unit.scale}: repeat set on turned wall adds 0 mutations`);

        // Owner moves by (0, 5, 0): part's fields shift by (0, 5, 0) -> (4, 6, 0).
        assert.equal(state().translateEntity(WALL_MODEL, WALL, [0, 5, 0]).ok, true);
        close(state().readEntityPosition(WALL_MODEL, 95), [4, 6, 0], 1e-4, `scale=${unit.scale}: owner move shifts part fields`);
        close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(95), [4 * unit.scale, 6 * unit.scale, 0], 1e-3, `scale=${unit.scale}: owner move STEP`);

        // Session restore into a fresh view derives the exact same (4, 6, 0) with zero hidden history.
        const snap = snapshotOverlay(viewT, { sourceContentHash: '0'.repeat(64) });
        const freshView = new MutablePropertyView(m.ifcDataStore!.properties ?? null, WALL_MODEL);
        restoreOverlay(freshView, snap, { sourceContentHash: '0'.repeat(64), replace: true });
        const prevViews = state().mutationViews;
        const prevEditors = state().storeEditors;
        try {
          useViewerStore.setState({ mutationViews: new Map([[WALL_MODEL, freshView]]), storeEditors: new Map() });
          close(state().readEntityPosition(WALL_MODEL, 95), [4, 6, 0], 1e-4, `scale=${unit.scale}: session restore fields`);
        } finally {
          useViewerStore.setState({ mutationViews: prevViews, storeEditors: prevEditors });
        }

        // Guest in the room sees the exact same positions in its exported STEP and room placement delta (+2, 0, 0) for #95.
        const g = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `hung-axes-guest-${unit.scale}`);
        try {
          await g.reconstructor.reconstruct();
          const joined = g.store.state().models.values().next().value!;
          const { content, stats } = await exportModelStep({
            modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
          });
          assert.deepEqual(stats.warnings, []);
          const guestOrigins = worldOrigins(await parseStep(typeof content === 'string' ? content : new TextDecoder().decode(content)));
          close(guestOrigins.get(95), [4 * unit.scale, 6 * unit.scale, 0], 1e-3, `scale=${unit.scale}: guest STEP #95 == owner`);
          close(guestOrigins.get(WALL), [2 * unit.scale, 6 * unit.scale, 0], 1e-3, `scale=${unit.scale}: guest STEP #50 == owner`);
          const guestCollabPos = collab.getEntityPlacement(state().collabSession!.doc, pathForEntity(m.ifcDataStore!, 95)!)?.location;
          close(guestCollabPos, [2, 0, 0], 1e-4, `scale=${unit.scale}: guest room delta for #95 is +2 along X`);
        } finally {
          g.reconstructor.teardown();
        }

        // Undo owner move -> (4,1,0), undo click2 -> (3,1,0), undo click1 -> (2,1,0), redo all -> (4,6,0).
        state().undo(WALL_MODEL);
        close(state().readEntityPosition(WALL_MODEL, 95), [4, 1, 0], 1e-4, `scale=${unit.scale}: undo owner move`);
        state().undo(WALL_MODEL);
        close(state().readEntityPosition(WALL_MODEL, 95), [3, 1, 0], 1e-4, `scale=${unit.scale}: undo click2`);
        state().undo(WALL_MODEL);
        close(state().readEntityPosition(WALL_MODEL, 95), [2, 1, 0], 1e-4, `scale=${unit.scale}: undo click1`);
        state().redo(WALL_MODEL);
        close(state().readEntityPosition(WALL_MODEL, 95), [3, 1, 0], 1e-4, `scale=${unit.scale}: redo click1`);
        state().redo(WALL_MODEL);
        close(state().readEntityPosition(WALL_MODEL, 95), [4, 1, 0], 1e-4, `scale=${unit.scale}: redo click2`);
        state().redo(WALL_MODEL);
        close(state().readEntityPosition(WALL_MODEL, 95), [4, 6, 0], 1e-4, `scale=${unit.scale}: redo owner move`);
      } finally {
        state().stopCollab();
      }
    }
  });

  it('session-created parts and 2D shared placements keep pre-split coordinates and no-op repeat entry (#15403)', async () => {
    const world2dOrigin = (store: IfcDataStore, entityId: number): [number, number] => {
      const reader = new AnchorEntityReader(store, null);
      const chain: number[] = [];
      let lp = refId(reader.entity(entityId)?.attributes[5]);
      while (lp !== null) {
        chain.push(lp);
        lp = refId(reader.entity(lp)?.attributes[0]);
      }
      let ox = 0, oy = 0, ax = 1, ay = 0;
      for (let i = chain.length - 1; i >= 0; i--) {
        const axis = reader.entity(refId(reader.entity(chain[i]!)?.attributes[1]) ?? -1);
        const pt = reader.entity(refId(axis?.attributes[0]) ?? -1)?.attributes[0] as number[];
        const is2D = axis?.type.toUpperCase() === 'IFCAXIS2PLACEMENT2D';
        const refSlot = is2D ? axis?.attributes[1] : axis?.attributes[2];
        const refDir = refId(refSlot) !== null ? (reader.entity(refId(refSlot)!)?.attributes[0] as number[]) : [1, 0];
        const len = Math.hypot(refDir[0]!, refDir[1]!);
        const rx = refDir[0]! / len, ry = refDir[1]! / len;
        const bx = -ay, by = ax;
        ox += ax * pt[0]! + bx * pt[1]!;
        oy += ay * pt[0]! + by * pt[1]!;
        const nax = ax * rx + bx * ry, nay = ay * rx + by * ry;
        ax = nax; ay = nay;
      }
      return [ox, oy];
    };

    // 1. Session-created part #new created on wall #50's shared placement #51 at (2,1,0).
    await seedRectangleWall(WALL_UNITS[0].unit, 1);
    const view = state().getMutationView(WALL_MODEL)!;
    const editor = state().storeEditors.get(WALL_MODEL) ?? new StoreEditor(state().models.get(WALL_MODEL)!.ifcDataStore!, view);
    const createdPart = editor.addEntity('IfcBuildingElementPart', ['9cUkl32yn9qRSPvBJVyWY1', null, 'CreatedPart', null, null, '#51', '#80', null, null]);
    editor.addEntity('IfcRelAggregates', ['9dUkl32yn9qRSPvBJVyWY2', null, null, null, '#50', [`#${createdPart.expressId}`]]);
    close(state().readEntityPosition(WALL_MODEL, createdPart.expressId), [2, 1, 0], 1e-6, 'session-created part initial');
    const cSet1 = state().setEntityPosition(WALL_MODEL, createdPart.expressId, [5, 1, 0]);
    assert.equal(cSet1.ok, true);
    if (cSet1.ok) close(cSet1.newCoordinates, [5, 1, 0], 1e-6, 'session-created part set1 result');
    close(state().readEntityPosition(WALL_MODEL, createdPart.expressId), [5, 1, 0], 1e-6, 'session-created part fields stay 5,1,0');
    const cNewBefore = view.getNewEntityCount(), cMutBefore = view.getMutationCount();
    const cSet2 = state().setEntityPosition(WALL_MODEL, createdPart.expressId, [5, 1, 0]);
    assert.equal(cSet2.ok, true);
    assert.equal(view.getNewEntityCount(), cNewBefore, 'session-created repeat adds 0 entities');
    assert.equal(view.getMutationCount(), cMutBefore, 'session-created repeat adds 0 mutations');
    const cSet3 = state().setEntityPosition(WALL_MODEL, createdPart.expressId, [7, 2, 0]);
    assert.equal(cSet3.ok, true);
    close(state().readEntityPosition(WALL_MODEL, createdPart.expressId), [7, 2, 0], 1e-6, 'session-created part moves to 7,2,0');

    // 2. Source pair sharing IfcAxis2Placement2D with 2-number IfcCartesianPoint((2.,1.)), unturned and turned 90° in 2D.
    for (const turned2d of [false, true]) {
      const to2d = (step: string) => step
        .replace('#53=IFCCARTESIANPOINT((2.,1.,0.));', '#53=IFCCARTESIANPOINT((2.,1.));')
        .replace('#55=IFCDIRECTION((1.,0.,0.));', turned2d ? '#55=IFCDIRECTION((0.,1.));' : '#55=IFCDIRECTION((1.,0.));')
        .replace('#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);', '#52=IFCAXIS2PLACEMENT2D(#53,#55);')
        .replace('ENDSEC;\nEND-ISO', [
          "#95=IFCBUILDINGELEMENTPART('9eUkl32yn9qRSPvBJVyWY3',$,'Part2D',$,$,#51,#80,$,$);",
          "#96=IFCRELAGGREGATES('9fUkl32yn9qRSPvBJVyWY4',$,$,$,#50,(#95));",
          'ENDSEC;\nEND-ISO',
        ].join('\n'));
      await seedRectangleWall(WALL_UNITS[0].unit, 1, to2d);
      close(state().readEntityPosition(WALL_MODEL, 95), [2, 1, 0], 1e-6, `2d(turned=${turned2d}) initial`);
      const s1 = state().setEntityPosition(WALL_MODEL, 95, [5, 1, 0]);
      assert.equal(s1.ok, true);
      if (s1.ok) close(s1.newCoordinates, [5, 1, 0], 1e-4, `2d(turned=${turned2d}) set1 result`);
      close(state().readEntityPosition(WALL_MODEL, 95), [5, 1, 0], 1e-4, `2d(turned=${turned2d}) set1 fields`);
      close(world2dOrigin(await parseStep(exportLiveStep(WALL_MODEL)), 95), [5, 1], 1e-4, `2d(turned=${turned2d}) set1 STEP`);

      const v2d = state().getMutationView(WALL_MODEL)!;
      const nBefore = v2d.getNewEntityCount(), mBefore = v2d.getMutationCount();
      const sRepeat = state().setEntityPosition(WALL_MODEL, 95, [5, 1, 0]);
      assert.equal(sRepeat.ok, true);
      assert.equal(v2d.getNewEntityCount(), nBefore, `2d(turned=${turned2d}) repeat adds 0 entities`);
      assert.equal(v2d.getMutationCount(), mBefore, `2d(turned=${turned2d}) repeat adds 0 mutations`);

      // Repeated X+ nudges move along the same pre-split X axis even when the 2D owner is turned 90°.
      assert.equal(state().translateEntity(WALL_MODEL, 95, [1, 0, 0]).ok, true);
      close(state().readEntityPosition(WALL_MODEL, 95), [6, 1, 0], 1e-4, `2d(turned=${turned2d}) nudge1 fields`);
      close(world2dOrigin(await parseStep(exportLiveStep(WALL_MODEL)), 95), [6, 1], 1e-4, `2d(turned=${turned2d}) nudge1 STEP`);
      assert.equal(state().translateEntity(WALL_MODEL, 95, [1, 0, 0]).ok, true);
      close(state().readEntityPosition(WALL_MODEL, 95), [7, 1, 0], 1e-4, `2d(turned=${turned2d}) nudge2 fields`);
      close(world2dOrigin(await parseStep(exportLiveStep(WALL_MODEL)), 95), [7, 1], 1e-4, `2d(turned=${turned2d}) nudge2 STEP`);
    }
  });

  it('nested hung sub-part below a turned hung part publishes exact room delta across move, undo, and redo (#15403)', async () => {
    const bGuid = '9gUkl32yn9qRSPvBJVyWY5';
    const cGuid = '9hUkl32yn9qRSPvBJVyWY6';
    const nestedChain = (step: string) => step.replace('ENDSEC;\nEND-ISO', [
      `#95=IFCBUILDINGELEMENTPART('${bGuid}',$,'PartB',$,$,#51,#80,$,$);`,
      `#97=IFCBUILDINGELEMENTPART('${cGuid}',$,'SubPartC',$,$,#51,#80,$,$);`,
      "#96=IFCRELAGGREGATES('9iUkl32yn9qRSPvBJVyWY7',$,$,$,#50,(#95));",
      "#98=IFCRELAGGREGATES('9jUkl32yn9qRSPvBJVyWY8',$,$,$,#95,(#97));",
      "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
      '#111=IFCLOCALPLACEMENT(#41,#21);',
      'ENDSEC;\nEND-ISO',
    ].join('\n'));

    await seedRectangleWall(WALL_UNITS[0].unit, 1, nestedChain);
    const m = state().models.get(WALL_MODEL)!;
    const baseMesh = m.geometryResult!.meshes[0]!;
    const models = new Map(state().models);
    models.set(WALL_MODEL, { ...m, geometryResult: { ...m.geometryResult!, meshes: [...m.geometryResult!.meshes, { ...baseMesh, expressId: 95 }, { ...baseMesh, expressId: 97 }] } });
    useViewerStore.setState({ models });

    const seed = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
    await state().startCollab({ roomId: `nested-hang-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
    try {
      // 1. Move B (splits B & carries C onto B' below L), then turn B +90° (turns B' carrying C).
      assert.equal(state().translateEntity(WALL_MODEL, 95, [1, 0, 0]).ok, true);
      assert.equal(state().rotateEntity(WALL_MODEL, 95, Math.PI / 2).ok, true);
      const cBefore = worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(97)!;

      // 2. Nudge C +X 1 m: C splits a second time onto C' below turned B'; room vector MUST be [+1, 0, 0], NOT [0, +1, 0]!
      assert.equal(state().translateEntity(WALL_MODEL, 97, [1, 0, 0]).ok, true);
      close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(97), [cBefore[0] + 1, cBefore[1], cBefore[2]], 1e-4, 'owner STEP C moved +X');
      const cPath = pathForEntity(m.ifcDataStore!, 97)!;
      close(collab.getEntityPlacement(state().collabSession!.doc, cPath)?.location, [1, 0, 0], 1e-4, 'room vector for C after nested hang is [+1,0,0]');

      // 3. Second +X 1 m nudge also publishes [+1, 0, 0] (total [+2, 0, 0]).
      assert.equal(state().translateEntity(WALL_MODEL, 97, [1, 0, 0]).ok, true);
      close(worldOrigins(await parseStep(exportLiveStep(WALL_MODEL))).get(97), [cBefore[0] + 2, cBefore[1], cBefore[2]], 1e-4, 'owner STEP C moved +2X');
      close(collab.getEntityPlacement(state().collabSession!.doc, cPath)?.location, [2, 0, 0], 1e-4, 'room vector for C after 2nd nudge is [+2,0,0]');

      // 4. Undo both moves of C -> room vector returns to [1,0,0] then [0,0,0]; redo both -> [1,0,0] then [2,0,0].
      state().undo(WALL_MODEL);
      close(collab.getEntityPlacement(state().collabSession!.doc, cPath)?.location, [1, 0, 0], 1e-4, 'room vector after undo 2nd nudge');
      state().undo(WALL_MODEL);
      close(collab.getEntityPlacement(state().collabSession!.doc, cPath)?.location, [0, 0, 0], 1e-4, 'room vector after undo nested hang');
      state().redo(WALL_MODEL);
      close(collab.getEntityPlacement(state().collabSession!.doc, cPath)?.location, [1, 0, 0], 1e-4, 'room vector after redo nested hang');
      state().redo(WALL_MODEL);
      close(collab.getEntityPlacement(state().collabSession!.doc, cPath)?.location, [2, 0, 0], 1e-4, 'room vector after redo 2nd nudge');

      // 5. IFCX guest (no STEP placement chain) applying its current XYZ is a no-op with zero Yjs document update.
      const g = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), 'nested-guest');
      try {
        await g.reconstructor.reconstruct();
        const joined = g.store.state().models.values().next().value!;
        const guestCId = entityForPath(joined.ifcDataStore!, cPath)!;
        assert.ok(guestCId !== null && guestCId !== undefined, 'guest IFCX store has SubPartC');
        const doc = state().collabSession!.doc;
        const guestModelId = 'ifcx-guest-noop';
        const prevModels = state().models;
        const prevRoomModels = state().collabRoomModels;
        const prevViews = state().mutationViews;
        const prevEditors = state().storeEditors;
        const nextModels = new Map(prevModels);
        nextModels.set(guestModelId, { ...joined, id: guestModelId });
        const nextRoomModels = new Map(prevRoomModels);
        nextRoomModels.set(guestModelId, prevRoomModels.get(WALL_MODEL)!);
        useViewerStore.setState({ models: nextModels, collabRoomModels: nextRoomModels });
        let docUpdates = 0;
        const onUpdate = () => { docUpdates++; };
        doc.on('update', onUpdate);
        try {
          const curGuestPos = state().readEntityPosition(guestModelId, guestCId)!;
          close(curGuestPos, [2, 0, 0], 1e-4, 'IFCX guest reads current collab location [2,0,0]');
          const noop = state().setEntityPosition(guestModelId, guestCId, [...curGuestPos] as [number, number, number]);
          assert.equal(noop.ok, true);
          assert.equal(docUpdates, 0, 'IFCX guest setEntityPosition with current XYZ must emit 0 Yjs updates');
          // A real move on the IFCX guest still publishes normally.
          const moved = state().setEntityPosition(guestModelId, guestCId, [3, 0, 0]);
          assert.equal(moved.ok, true);
          assert.ok(docUpdates > 0, 'IFCX guest setEntityPosition with new XYZ still publishes');
        } finally {
          doc.off('update', onUpdate);
          useViewerStore.setState({ models: prevModels, collabRoomModels: prevRoomModels, mutationViews: prevViews, storeEditors: prevEditors });
        }
      } finally {
        g.reconstructor.teardown();
      }
    } finally {
      state().stopCollab();
    }
  });

  it('hung part rotations match unshared placement across flat, flipped, and tilted owners (+30/+30, +30/-30, +90/+90, and pure move) (#15403)', async () => {
    const worldXZ = (store: IfcDataStore, id: number) => {
      const reader = new AnchorEntityReader(store, null);
      const frame = placementInAncestor(reader, refId(reader.entity(id)?.attributes[5])!, null)!;
      return { x: [...frame.x], z: [...frame.z] };
    };
    const normAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const deg30 = Math.PI / 6;

    const variants: ReadonlyArray<{ name: string; axisLine: string; refLine: string }> = [
      { name: 'flat', axisLine: '#54=IFCDIRECTION((0.,0.,1.));', refLine: '#55=IFCDIRECTION((1.,0.,0.));' },
      { name: 'flipped', axisLine: '#54=IFCDIRECTION((0.,0.,-1.));', refLine: '#55=IFCDIRECTION((1.,0.,0.));' },
      { name: 'tilted', axisLine: '#54=IFCDIRECTION((0.,0.6,0.8));', refLine: '#55=IFCDIRECTION((1.,0.,0.));' },
    ];

    for (const v of variants) {
      for (const seq of [[deg30, deg30], [deg30, -deg30], [Math.PI / 2, Math.PI / 2]] as const) {
        const makeShared = (step: string) => step
          .replace('#54=IFCDIRECTION((0.,0.,1.));', v.axisLine)
          .replace('#55=IFCDIRECTION((1.,0.,0.));', v.refLine)
          .replace('ENDSEC;\nEND-ISO', [
            "#95=IFCBUILDINGELEMENTPART('9kUkl32yn9qRSPvBJVyWY9',$,'RotPart',$,$,#51,#80,$,$);",
            "#96=IFCRELAGGREGATES('9lUkl32yn9qRSPvBJVyWY0',$,$,$,#50,(#95));",
            'ENDSEC;\nEND-ISO',
          ].join('\n'));
        const makeUnshared = (step: string) => step
          .replace('#54=IFCDIRECTION((0.,0.,1.));', v.axisLine)
          .replace('#55=IFCDIRECTION((1.,0.,0.));', v.refLine);

        // Reference: unshared placement rotated with the exact same sequence.
        await seedRectangleWall(WALL_UNITS[0].unit, 1, makeUnshared);
        for (const angle of seq) assert.equal(state().rotateEntity(WALL_MODEL, WALL, angle).ok, true);
        const refYaw = state().readEntityRotation(WALL_MODEL, WALL)!.yawZ;
        const refXZ = worldXZ(await parseStep(exportLiveStep(WALL_MODEL)), WALL);

        // Shared part: hung below owner on first turn, then turned again.
        await seedRectangleWall(WALL_UNITS[0].unit, 1, makeShared);
        let lastYaw = 0;
        for (const angle of seq) {
          const r = state().rotateEntity(WALL_MODEL, 95, angle);
          assert.equal(r.ok, true, `${v.name} seq=[${seq}]: rotate ok`);
          if (r.ok) lastYaw = r.newYawZ;
        }
        const gotYaw = state().readEntityRotation(WALL_MODEL, 95)!.yawZ;
        const gotXZ = worldXZ(await parseStep(exportLiveStep(WALL_MODEL)), 95);
        assert.ok(Math.abs(normAngle(gotYaw - refYaw)) < 1e-5, `${v.name} seq=[${seq}] readEntityRotation: ${gotYaw} != ${refYaw}`);
        assert.ok(Math.abs(normAngle(lastYaw - refYaw)) < 1e-5, `${v.name} seq=[${seq}] return newYawZ: ${lastYaw} != ${refYaw}`);
        close(gotXZ.x, refXZ.x, 1e-4, `${v.name} seq=[${seq}] world X`);
        close(gotXZ.z, refXZ.z, 1e-4, `${v.name} seq=[${seq}] world Z`);
      }
    }

    // Pure move of a part on a tilted owner with RefDirection=(cos30, sin30, 0) keeps shown angle at 30° (not 20.3°).
    const c30 = Math.cos(deg30), s30 = Math.sin(deg30);
    const tilted30 = (step: string) => step
      .replace('#54=IFCDIRECTION((0.,0.,1.));', '#54=IFCDIRECTION((0.,0.6,0.8));')
      .replace('#55=IFCDIRECTION((1.,0.,0.));', `#55=IFCDIRECTION((${c30},${s30},0.));`)
      .replace('ENDSEC;\nEND-ISO', [
        "#95=IFCBUILDINGELEMENTPART('9mUkl32yn9qRSPvBJVyWY1',$,'TiltMove',$,$,#51,#80,$,$);",
        "#96=IFCRELAGGREGATES('9nUkl32yn9qRSPvBJVyWY2',$,$,$,#50,(#95));",
        'ENDSEC;\nEND-ISO',
      ].join('\n'));
    await seedRectangleWall(WALL_UNITS[0].unit, 1, tilted30);
    const yawBeforeMove = state().readEntityRotation(WALL_MODEL, 95)!.yawZ;
    assert.ok(Math.abs(normAngle(yawBeforeMove - deg30)) < 1e-6, 'initial tilted angle is 30 deg');
    assert.equal(state().translateEntity(WALL_MODEL, 95, [1, 0, 0]).ok, true);
    const yawAfterMove = state().readEntityRotation(WALL_MODEL, 95)!.yawZ;
    assert.ok(Math.abs(normAngle(yawAfterMove - deg30)) < 1e-6, `pure move keeps 30 deg, got ${(yawAfterMove * 180) / Math.PI}`);

    // Flipped owner in a shared room: two +90° turns publish +180° total (not 0°).
    const flippedRoom = (step: string) => step
      .replace('#54=IFCDIRECTION((0.,0.,1.));', '#54=IFCDIRECTION((0.,0.,-1.));')
      .replace('ENDSEC;\nEND-ISO', [
        "#95=IFCBUILDINGELEMENTPART('9pUkl32yn9qRSPvBJVyWY3',$,'FlipRoom',$,$,#51,#80,$,$);",
        "#96=IFCRELAGGREGATES('9qUkl32yn9qRSPvBJVyWY4',$,$,$,#50,(#95));",
        "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
        '#111=IFCLOCALPLACEMENT(#41,#21);',
        'ENDSEC;\nEND-ISO',
      ].join('\n'));
    await seedRectangleWall(WALL_UNITS[0].unit, 1, flippedRoom);
    const mf = state().models.get(WALL_MODEL)!;
    const baseF = mf.geometryResult!.meshes[0]!;
    const modF = new Map(state().models);
    modF.set(WALL_MODEL, { ...mf, geometryResult: { ...mf.geometryResult!, meshes: [...mf.geometryResult!.meshes, { ...baseF, expressId: 95 }] } });
    useViewerStore.setState({ models: modF });
    const seedF = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
    await state().startCollab({ roomId: `flip-rot-${crypto.randomUUID()}`, role: 'admin', seed: { models: seedF.models } });
    try {
      assert.equal(state().rotateEntity(WALL_MODEL, 95, Math.PI / 2).ok, true);
      assert.equal(state().rotateEntity(WALL_MODEL, 95, Math.PI / 2).ok, true);
      const p95 = pathForEntity(mf.ifcDataStore!, 95)!;
      const roomYaw = yawOf(collab.getEntityPlacement(state().collabSession!.doc, p95));
      assert.ok(Math.abs(Math.abs(normAngle(roomYaw)) - Math.PI) < 1e-4, `flipped room yaw is 180 deg, got ${roomYaw}`);
    } finally {
      state().stopCollab();
    }
  });

  it('refuses composed display-origin overflow on hung translate/set before writing to journal or room (#15403)', async () => {
    const extremeShared = (step: string) => step
      .replace('#53=IFCCARTESIANPOINT((2.,1.,0.));', '#53=IFCCARTESIANPOINT((1.E+308,0.,0.));')
      .replace('ENDSEC;\nEND-ISO', [
        "#95=IFCBUILDINGELEMENTPART('9rUkl32yn9qRSPvBJVyWY5',$,'HugePart',$,$,#51,#80,$,$);",
        "#96=IFCRELAGGREGATES('9sUkl32yn9qRSPvBJVyWY6',$,$,$,#50,(#95));",
        "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
        '#111=IFCLOCALPLACEMENT(#41,#21);',
        'ENDSEC;\nEND-ISO',
      ].join('\n'));
    await seedRectangleWall(WALL_UNITS[0].unit, 1, extremeShared);
    const m = state().models.get(WALL_MODEL)!;
    const baseMesh = m.geometryResult!.meshes[0]!;
    const models = new Map(state().models);
    models.set(WALL_MODEL, { ...m, geometryResult: { ...m.geometryResult!, meshes: [...m.geometryResult!.meshes, { ...baseMesh, expressId: 95 }] } });
    useViewerStore.setState({ models });
    const seed = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
    await state().startCollab({ roomId: `overflow-hung-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
    try {
      // Rotate B +90° so B hangs at local (0,0,0) under #51 at (1e308,0,0).
      assert.equal(state().rotateEntity(WALL_MODEL, 95, Math.PI / 2).ok, true);
      close(state().readEntityPosition(WALL_MODEL, 95), [1e308, 0, 0], 1e295, 'hung B readable at (1e308,0,0)');

      const view = state().getMutationView(WALL_MODEL)!;
      const mutsBefore = view.getMutationCount();
      const newBefore = view.getNewEntityCount();
      const p95 = pathForEntity(m.ifcDataStore!, 95)!;
      const roomLocBefore = [...(collab.getEntityPlacement(state().collabSession!.doc, p95)?.location ?? [0, 0, 0])];

      // Translating B by (+1e308, 0, 0) makes local point finite (1e308) but composed display X = 2e308 (Infinity).
      // Must refuse BEFORE writing with 0 journal changes, 0 room changes, and readable old position.
      const tr = state().translateEntity(WALL_MODEL, 95, [1e308, 0, 0]);
      assert.equal(tr.ok, false, 'translateEntity must refuse composed display overflow');
      if (!tr.ok) assert.match(tr.reason, /finite/i);
      assert.equal(view.getMutationCount(), mutsBefore, '0 journal mutations on overflow refusal');
      assert.equal(view.getNewEntityCount(), newBefore, '0 new entities on overflow refusal');
      close(collab.getEntityPlacement(state().collabSession!.doc, p95)?.location ?? [0, 0, 0], roomLocBefore, 1e-6, '0 room changes on overflow refusal');
      close(state().readEntityPosition(WALL_MODEL, 95), [1e308, 0, 0], 1e295, 'old position remains readable after refusal');

      // setEntityPosition to (-1e308, 0, 0) also overflows local target (-2e308) -> refused with 0 changes.
      const sp = state().setEntityPosition(WALL_MODEL, 95, [-1e308, 0, 0]);
      assert.equal(sp.ok, false, 'setEntityPosition must refuse local target overflow');
      if (!sp.ok) assert.match(sp.reason, /finite/i);
      assert.equal(view.getMutationCount(), mutsBefore, '0 journal mutations on setEntityPosition overflow');
      close(state().readEntityPosition(WALL_MODEL, 95), [1e308, 0, 0], 1e295, 'old position remains readable after setEntityPosition refusal');
    } finally {
      state().stopCollab();
    }

    // Millimetre model: translating by 1e306 m overflows native mm (1e309) -> refused before any write.
    await seedRectangleWall(WALL_UNITS[1].unit, WALL_UNITS[1].scale, extremeShared);
    const vMm = state().getMutationView(WALL_MODEL)!;
    const mmMutsBefore = vMm.getMutationCount();
    const mmTr = state().translateEntity(WALL_MODEL, 95, [1e306, 0, 0]);
    assert.equal(mmTr.ok, false, 'mm native overflow refused');
    if (!mmTr.ok) assert.match(mmTr.reason, /finite/i);
    assert.equal(vMm.getMutationCount(), mmMutsBefore, '0 mutations on mm native overflow');
  });

  it('wall split off its storey placement by a pure move stays editable (endpoints, height/thickness, split) both live and after export+reopen (#15403)', async () => {
    // Storey #40 and rectangle Wall #50 share placement #51 with explicit Axis (#54) and RefDirection (#55=(1,0,0)).
    const sharedStoreyWall = (step: string) => step
      .replace('#51=IFCLOCALPLACEMENT(#41,#52);', '#51=IFCLOCALPLACEMENT($,#52);')
      .replace("#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#41,$,$,.ELEMENT.,0.);", "#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#51,$,$,.ELEMENT.,0.);");
    await seedRectangleWall(WALL_UNITS[0].unit, 1, sharedStoreyWall);

    const checkWallEditable = (label: string, modelId: string) => {
      const store = state().models.get(modelId)!.ifcDataStore!;
      const view = state().getMutationView(modelId)!;
      const editor = state().storeEditors.get(modelId) ?? new StoreEditor(store, view);
      const wallEnds = state().readWallEndpoints(modelId, WALL);
      assert.ok(wallEnds !== null, `${label}: readWallEndpoints non-null`);
      const joinEnds = readWallJoinEndpoints(store, view, WALL, 1);
      assert.ok(joinEnds !== null, `${label}: readWallJoinEndpoints non-null`);
      const editChain = resolveWallEditChain(store, view, editor, WALL, 1);
      assert.ok(editChain !== null, `${label}: resolveWallEditChain non-null`);
      const splitTarget = state().readSplitTarget(modelId, WALL);
      assert.equal(splitTarget.ok, true, `${label}: readSplitTarget ok`);
      if (splitTarget.ok) assert.equal(splitTarget.kind, 'wall', `${label}: readSplitTarget kind is wall`);
      const sec = setWallSectionInStore({ dataStore: store, view, editor }, WALL, { height: 3.5, thickness: 0.3 });
      assert.equal(sec.ok, true, `${label}: setWallSectionInStore succeeds (${sec.ok ? '' : sec.reason})`);
      const splitRes = state().splitWallAtDistance(modelId, WALL, 2);
      assert.equal(splitRes.ok, true, `${label}: splitWallAtDistance succeeds (${splitRes.ok ? '' : splitRes.reason})`);
    };

    // Before pure move: readable and sharing #51 with storey #40.
    const initStore = state().models.get(WALL_MODEL)!.ifcDataStore!;
    const initView = state().getMutationView(WALL_MODEL)!;
    assert.equal(refId(new AnchorEntityReader(initStore, initView).entity(40)?.attributes[5]), 51, 'storey #40 starts on #51');
    assert.equal(refId(new AnchorEntityReader(initStore, initView).entity(WALL)?.attributes[5]), 51, 'wall #50 starts on #51');
    assert.ok(state().readWallEndpoints(WALL_MODEL, WALL) !== null, 'before move: readWallEndpoints readable');
    assert.ok(readWallJoinEndpoints(initStore, initView, WALL, 1) !== null, 'before move: join endpoints readable');
    const initSplit = state().readSplitTarget(WALL_MODEL, WALL);
    assert.equal(initSplit.ok && initSplit.kind, 'wall', 'before move: split target is wall');

    // Pure move via setEntityPosition hangs wall #50 below storey #40's placement #51.
    const moveRes = state().setEntityPosition(WALL_MODEL, WALL, [5, 1, 0]);
    assert.equal(moveRes.ok, true);
    const afterReader = new AnchorEntityReader(initStore, initView);
    const afterLp = refId(afterReader.entity(WALL)?.attributes[5]);
    assert.ok(afterLp !== null && afterLp !== 51, 'wall #50 split onto a new placement');
    assert.equal(refId(afterReader.entity(afterLp)?.attributes[0]), 51, 'wall #50 new placement hangs below storey #40 placement #51');
    close(state().readEntityPosition(WALL_MODEL, WALL), [5, 1, 0], 1e-6, 'moved wall fields stay (5,1,0)');

    // Export BEFORE section/split so we can test editing the reopened moved file too!
    const reopenedStep = exportLiveStep(WALL_MODEL);

    // Live after pure move: endpoints, section (height/thickness), and split ALL work!
    checkWallEditable('live after pure move', WALL_MODEL);

    // Reopen exported STEP into a fresh model and verify endpoints, section, and split ALL still work!
    const reopenedStore = await parseStep(reopenedStep);
    const reopenedId = 'reopened-moved-wall';
    const reopenedModel = { ...fixtureModel(reopenedId), maxExpressId: sourceWatermark(reopenedStore), ifcDataStore: reopenedStore } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(reopenedModel),
      editEnabled: true, collabRoomId: null, collabSession: null,
      modelPlacement: emptyPlacementState(),
      mutationViews: new Map([[reopenedId, new MutablePropertyView(reopenedStore.properties || null, reopenedId)]]),
      storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
      mutationBatchTags: new Map(), mutationMeshTranslations: new Map(),
      pendingMeshTranslations: null, pendingMeshRemovals: null, pendingMeshEdits: null,
      dirtyModels: new Set(), mutationVersion: 0,
    });
    checkWallEditable('reopened after export', reopenedId);
  });

  it('splitting a moved wall or slab under a non-storey assembly preserves the assembly parent so both pieces sit at exact world coordinates live and after reopen (#15403)', async () => {
    // Assembly #90 sits on #51 at (2,1,0) below storey #41 at (0,0,0).
    // Plain wall #50 (4 m along +X, explicit RefDirection=(1,0,0)) and slab #92 (4x4 m polygon)
    // are both aggregated members of #90 sharing #51.
    const assemblyFixture = (step: string) => step.replace('ENDSEC;\nEND-ISO', [
      "#90=IFCELEMENTASSEMBLY('9xUkl32yn9qRSPvBJVyWY1',$,'Asm',$,$,#51,$,$,$,.NOTDEFINED.);",
      "#91=IFCRELCONTAINEDINSPATIALSTRUCTURE('9yUkl32yn9qRSPvBJVyWY2',$,$,$,(#90,#92),#40);",
      "#92=IFCSLAB('9zUkl32yn9qRSPvBJVyWY3',$,'S1',$,$,#51,#120,$,.FLOOR.);",
      "#93=IFCRELAGGREGATES('9AUkl32yn9qRSPvBJVyWY4',$,$,$,#90,(#50,#92));",
      '#120=IFCPRODUCTDEFINITIONSHAPE($,$,(#121));',
      "#121=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#122));",
      '#122=IFCEXTRUDEDAREASOLID(#123,#86,#88,0.2);',
      "#123=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#124);",
      '#124=IFCPOLYLINE((#125,#126,#127,#128,#125));',
      '#125=IFCCARTESIANPOINT((0.,0.));',
      '#126=IFCCARTESIANPOINT((4.,0.));',
      '#127=IFCCARTESIANPOINT((4.,4.));',
      '#128=IFCCARTESIANPOINT((0.,4.));',
      'ENDSEC;\nEND-ISO',
    ].join('\n'));
    await seedRectangleWall(WALL_UNITS[0].unit, 1, assemblyFixture);

    const worldSlabBBox = (store: IfcDataStore, view: MutablePropertyView | null, slabId: number) => {
      const reader = new AnchorEntityReader(store, view);
      const lpId = refId(reader.entity(slabId)?.attributes[5])!;
      const frame = placementInAncestor(reader, lpId, null)!;
      const shape = reader.entity(refId(reader.entity(slabId)?.attributes[6])!)!;
      const rep = reader.entity(refId((shape.attributes[2] as unknown[])[0])!)!;
      const solid = reader.entity(refId((rep.attributes[3] as unknown[])[0])!)!;
      const prof = reader.entity(refId(solid.attributes[0])!)!;
      const poly = reader.entity(refId(prof.attributes[2])!)!;
      const pts = (poly.attributes[0] as unknown[]).map((r) => reader.entity(refId(r)!)!.attributes[0] as number[]);
      const xs = pts.map(([x, y]) => frame.o[0] + frame.x[0] * x! + frame.y[0] * y!);
      const ys = pts.map(([x, y]) => frame.o[1] + frame.x[1] * x! + frame.y[1] * y!);
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    };

    // 1. Move wall #50 to (5,1,0) (hangs below #51 at local (3,0,0)), then split at 1 m.
    assert.equal(state().setEntityPosition(WALL_MODEL, WALL, [5, 1, 0]).ok, true);
    const wSplit = state().splitWallAtDistance(WALL_MODEL, WALL, 1);
    assert.equal(wSplit.ok, true, wSplit.ok ? '' : wSplit.reason);
    if (!wSplit.ok) return;

    // 2. Move slab #92 to (5,1,0) (hangs below #51 at local (3,0,0)), then split along local X = 4 (1 m from slab's local origin 3 -> world X = 6).
    assert.equal(state().setEntityPosition(WALL_MODEL, 92, [5, 1, 0]).ok, true);
    const sSplit = state().splitSlabByLine(WALL_MODEL, 92, [4, -1], [4, 6]);
    assert.equal(sSplit.ok, true, sSplit.ok ? '' : sSplit.reason);
    if (!sSplit.ok) return;

    const verifyPieces = (label: string, store: IfcDataStore, view: MutablePropertyView | null) => {
      const reader = new AnchorEntityReader(store, view);
      const wallLeftO = placementInAncestor(reader, refId(reader.entity(wSplit.left.expressId)?.attributes[5])!, null)!.o;
      const wallRightO = placementInAncestor(reader, refId(reader.entity(wSplit.right.expressId)?.attributes[5])!, null)!.o;
      // Left 1 m wall piece starts at world (5,1,0); right 3 m wall piece starts at world (6,1,0).
      close(wallLeftO, [5, 1, 0], 1e-4, `${label}: wall left piece world origin`);
      close(wallRightO, [6, 1, 0], 1e-4, `${label}: wall right piece world origin`);
      // Both pieces hang below assembly #90's placement #51 (not storey #41!).
      assert.equal(refId(reader.entity(refId(reader.entity(wSplit.left.expressId)?.attributes[5])!)?.attributes[0]), 51, `${label}: wall left parent is #51`);
      assert.equal(refId(reader.entity(refId(reader.entity(wSplit.right.expressId)?.attributes[5])!)?.attributes[0]), 51, `${label}: wall right parent is #51`);

      // Slab pieces cover world X [5..6] and [6..9], Y [1..5] (NOT shifted by (-2,-1,0)!).
      const slabBoxes = [worldSlabBBox(store, view, sSplit.left.expressId), worldSlabBBox(store, view, sSplit.right.expressId)]
        .sort((a, b) => a.minX - b.minX);
      close([slabBoxes[0]!.minX, slabBoxes[0]!.maxX, slabBoxes[0]!.minY, slabBoxes[0]!.maxY], [5, 6, 1, 5], 1e-4, `${label}: slab piece 1 world bbox`);
      close([slabBoxes[1]!.minX, slabBoxes[1]!.maxX, slabBoxes[1]!.minY, slabBoxes[1]!.maxY], [6, 9, 1, 5], 1e-4, `${label}: slab piece 2 world bbox`);
      assert.equal(refId(reader.entity(refId(reader.entity(sSplit.left.expressId)?.attributes[5])!)?.attributes[0]), 51, `${label}: slab left parent is #51`);
      assert.equal(refId(reader.entity(refId(reader.entity(sSplit.right.expressId)?.attributes[5])!)?.attributes[0]), 51, `${label}: slab right parent is #51`);
    };

    // Live check:
    const liveStore = state().models.get(WALL_MODEL)!.ifcDataStore!;
    const liveView = state().getMutationView(WALL_MODEL)!;
    verifyPieces('live', liveStore, liveView);

    // Export + reopen check:
    const reopened = await parseStep(exportLiveStep(WALL_MODEL));
    verifyPieces('reopened', reopened, null);
  });

  const duplexPath = [
    process.env.IFC_LITE_MODELS_DIR ? resolve(process.env.IFC_LITE_MODELS_DIR, 'ara3d/duplex.ifc') : '',
    resolve(process.cwd(), '../../tests/models/ara3d/duplex.ifc'),
    resolve(process.cwd(), 'tests/models/ara3d/duplex.ifc'),
  ].find((p) => p && existsSync(p));

  it('duplex.ifc #6426 via viewer translateEntity moves only #6426 and undo restores all', {
    skip: !duplexPath && 'tests/models/ara3d/duplex.ifc not present',
  }, async () => {
    const content = await readFile(duplexPath!, 'utf8');
    const dataStore = await parseStep(content);
    const before = worldOrigins(dataStore);
    const modelId = 'duplex';
    const model = { ...fixtureModel(modelId), maxExpressId: sourceWatermark(dataStore), ifcDataStore: dataStore } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(model),
      editEnabled: true, collabRoomId: null, collabSession: null,
      modelPlacement: emptyPlacementState(),
      mutationViews: new Map([[modelId, new MutablePropertyView(dataStore.properties || null, modelId)]]),
      storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
      mutationBatchTags: new Map(), mutationMeshTranslations: new Map(),
      pendingMeshTranslations: null, pendingMeshRemovals: null, pendingMeshEdits: null,
      dirtyModels: new Set(), mutationVersion: 0,
    });

    const res = state().translateEntity(modelId, 6426, [1, 0, 0]);
    assert.equal(res.ok, true, res.ok ? '' : res.reason);
    const afterMove = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(modelId))));
    assert.deepEqual([...afterMove.keys()], [6426]);
    close(afterMove.get(6426), [1, 0, 0], 1e-4);

    state().undo(modelId);
    const afterUndo = movedProducts(before, worldOrigins(await parseStep(exportLiveStep(modelId))));
    assert.equal(afterUndo.size, 0, 'undo restores every element to its original world position');
  });
});
