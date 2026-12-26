/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unified cross-feature seeded random oracle for shared placement edits (#15403).
 *
 * Mixes equally likely steps across all features that previously interacted:
 *   - move (`translateEntity` / `setEntityPosition`) & rotate (`rotateEntity`) of sharers and followers
 *   - delete (`removeEntity`) of a sharer, undo, redo
 *   - peer rename (`invalidateHistoryForEntity`) and peer move (`placementIntoFile`) between move and undo
 *   - failed room publish (`mirrorPlacementEdit` returning `false`)
 *   - `#id` string labels (`'#51'`, `'#51 West'`)
 *   - third user joining and leaving `#51`
 *   - owned window directly on `#51` + unowned relative follower `#96`
 *   - both STEP record/line orders (`#95` after `#50` and `#45` before `#50`)
 *
 * Runs 60 seeds by default in CI; set `IFC_LITE_RANDOM_SEEDS=500` locally for the full 500-seed sweep.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IfcParser, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { useViewerStore } from '@/store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { placementIntoFile } from '@/lib/collab/placement-into-file';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { canExportRoomAsStep } from '@/lib/collab/room-step-export';
import { unsentEdits } from '@/lib/collab/sent-edits';
import { liveCollabAttempt } from '@/lib/collab/session-attempt';
import { toast } from '@/components/ui/toast';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry';
import { joiner } from '@/test/collab-room-harness';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { AnchorEntityReader } from '../../../../../packages/create/src/in-store/resolve-anchor.js';
import { placementInAncestor, refId } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';

const state = () => useViewerStore.getState();

const WALL_GUID = '3cUkl32yn9qRSPvBJVyWYp';
const SIBLING_GUID = '7cUkl32yn9qRSPvBJVyWYz';
const FOLLOWER_GUID = '7dUkl32yn9qRSPvBJVyWY0';
const WINDOW_GUID = '7fUkl32yn9qRSPvBJVyWY2';
const THIRD_GUID = '8cUkl32yn9qRSPvBJVyWY3';

async function parseStep(text: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

interface Frame { o: [number, number, number]; x: [number, number, number] }

function framesByGuid(store: IfcDataStore): Map<string, Frame> {
  const reader = new AnchorEntityReader(store, null);
  const out = new Map<string, Frame>();
  for (const id of store.entities.expressId) {
    if (!getInheritanceChainAcrossSchemas(store.entities.getTypeName(id)).includes('IfcProduct')) continue;
    const attrs = reader.entity(id)?.attributes;
    const guid = typeof attrs?.[0] === 'string' ? attrs[0] : null;
    const lp = refId(attrs?.[5]);
    if (!guid || lp === null) continue;
    const frame = placementInAncestor(reader, lp, null);
    if (frame) out.set(guid, { o: [...frame.o], x: [...frame.x] });
  }
  return out;
}

function close(actual: readonly number[], expected: readonly number[], label: string, tol = 1e-4): void {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i]! - expected[i]!) <= tol, `${label}[${i}]: ${actual[i]} != ${expected[i]}`);
  }
}

function buildModel(siblingId: number, siblingFirst: boolean, withWindow: boolean, siblingRel: 'none' | 'aggregates' | 'nests'): (step: string) => string {
  return (step) => {
    const siblingLine = `#${siblingId}=IFCWALL('${SIBLING_GUID}',$,'Sibling',$,$,#51,#80,$,.STANDARD.);`;
    const extras = [
      `#96=IFCFURNISHINGELEMENT('${FOLLOWER_GUID}',$,'Follower96',$,$,#97,#80,$);`,
      '#97=IFCLOCALPLACEMENT(#51,#98);',
      '#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);',
      '#99=IFCCARTESIANPOINT((0.,0.,0.));',
      `#130=IFCWALL('${THIRD_GUID}',$,'Third',$,$,#131,#80,$,.STANDARD.);`,
      '#131=IFCLOCALPLACEMENT(#41,#132);',
      '#132=IFCAXIS2PLACEMENT3D(#133,#54,#55);',
      '#133=IFCCARTESIANPOINT((10.,1.,0.));',
      "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
      '#111=IFCLOCALPLACEMENT(#41,#21);',
    ];
    if (siblingRel === 'aggregates') {
      extras.push(`#125=IFCRELAGGREGATES('8cUkl32yn9qRSPvBJVyWY5',$,$,$,#50,(#${siblingId}));`);
    } else if (siblingRel === 'nests') {
      extras.push(`#125=IFCRELNESTS('8dUkl32yn9qRSPvBJVyWY6',$,$,$,#50,(#${siblingId}));`);
    }
    if (withWindow) {
      extras.push(
        "#118=IFCOPENINGELEMENT('7eUkl32yn9qRSPvBJVyWY1',$,'Open',$,$,#119,#80,$,.OPENING.);",
        '#119=IFCLOCALPLACEMENT(#51,#98);',
        `#120=IFCWINDOW('${WINDOW_GUID}',$,'Win',$,$,#51,#80,$,1.,1.);`,
        "#122=IFCRELVOIDSELEMENT('8aUkl32yn9qRSPvBJVyWY3',$,$,$,#50,#118);",
        "#123=IFCRELFILLSELEMENT('8bUkl32yn9qRSPvBJVyWY4',$,$,$,#118,#120);",
      );
    }
    const withSibling = siblingFirst
      ? step.replace('#50=IFCWALL', `${siblingLine}\n#50=IFCWALL`)
      : step.replace('ENDSEC;\nEND-ISO', `${siblingLine}\nENDSEC;\nEND-ISO`);
    return withSibling.replace('ENDSEC;\nEND-ISO', `${extras.join('\n')}\nENDSEC;\nEND-ISO`);
  };
}

describe('cross-feature random oracle: shared LP + delete + peer edit + failed publish + labels + third sharer (#15403)', () => {
  it('maintains owner/guest STEP parity, restored deleted-sibling integrity, room publish balance, notices, and undo-all exact restoration', async (t) => {
    const seedCount = Number(process.env.IFC_LITE_RANDOM_SEEDS ?? '60');
    const toasts: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { toasts.push(message); });

    for (let seedIndex = 0; seedIndex < seedCount; seedIndex++) {
      let rng = (0x9e3779b9 ^ Math.imul(seedIndex + 1, 2246822519)) >>> 0;
      const next = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng; };
      const siblingId = seedIndex % 2 === 0 ? 95 : 45;
      const siblingFirst = siblingId === 45;
      const withWindow = seedIndex % 3 !== 0;
      const siblingRel = (['none', 'none', 'aggregates', 'nests'] as const)[seedIndex % 4]!;

      await seedRectangleWall(WALL_UNITS[0].unit, 1, buildModel(siblingId, siblingFirst, withWindow, siblingRel));
      const cur = state().models.get(WALL_MODEL)!;
      const baseMesh = cur.geometryResult!.meshes[0]!;
      const extraMeshIds = withWindow ? [siblingId, 96, 120, 130] : [siblingId, 96, 130];
      const nextModels = new Map(state().models);
      nextModels.set(WALL_MODEL, {
        ...cur,
        geometryResult: { ...cur.geometryResult!, meshes: [...cur.geometryResult!.meshes, ...extraMeshIds.map((expressId) => ({ ...baseMesh, expressId }))] },
      });
      useViewerStore.setState({ models: nextModels });
      const origStep = new TextDecoder().decode(cur.ifcDataStore!.source.materialize());
      const origFrames = framesByGuid(await parseStep(origStep));

      const seed = await prepareShareSeed(state().models, state().mutationViews, WALL_MODEL, 'all');
      await state().startCollab({ roomId: `xrand-${seedIndex}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });

      // Track net published deltas per entity (only when mirrorPlacementEdit returns true) and whether a peer/delete/third-join occurred.
      const origMirror = state().mirrorPlacementEdit;
      let forceFailPublish = false;
      const publishedSum = new Map<number, [number, number, number]>();
      const publishedYaw = new Map<number, number>();
      const addSum = (id: number, d: readonly [number, number, number], y?: number) => {
        const curSum = publishedSum.get(id) ?? [0, 0, 0];
        publishedSum.set(id, [curSum[0] + d[0], curSum[1] + d[1], curSum[2] + d[2]]);
        publishedYaw.set(id, (publishedYaw.get(id) ?? 0) + (y ?? 0));
      };
      useViewerStore.setState({
        mirrorPlacementEdit: (mId, eId, delta, yaw) => {
          if (forceFailPublish) return false;
          const ok = origMirror(mId, eId, delta, yaw);
          if (ok) addSum(eId, delta, yaw);
          return ok;
        },
      });

      const store = state().models.get(WALL_MODEL)!.ifcDataStore!;
      let rawBypassedRoom = false;
      let peerRenamed = false;
      let failedPublishOccurred = false;
      let ownerTurned = false;
      let siblingDeletedAtFrame: Frame | null = null;
      const label = `seed=${seedIndex} (sibling=#${siblingId}, rel=${siblingRel}, win=${withWindow})`;

      try {
        const stepCount = 6;
        for (let step = 0; step < stepCount; step++) {
          const op = next() % 13;
          const view = state().getMutationView(WALL_MODEL)!;
          const siblingAlive = !view.isDeleted(siblingId);
          toasts.length = 0;

          if (op === 0 || op === 1) {
            // Move #50, sibling, or #96 (occasionally with failed publish).
            const targets = siblingAlive ? [WALL, siblingId, 96] : [WALL, 96];
            const target = targets[next() % targets.length]!;
            const dx = ((next() % 3) + 1) * 0.5;
            const useSet = op === 1;
            forceFailPublish = next() % 5 === 0;
            if (forceFailPublish) failedPublishOccurred = true;
            const posBefore = state().readEntityPosition(WALL_MODEL, target)!;
            const res = useSet
              ? state().setEntityPosition(WALL_MODEL, target, [posBefore[0] + dx, posBefore[1], posBefore[2]])
              : state().translateEntity(WALL_MODEL, target, [dx, 0, 0]);
            forceFailPublish = false;
            assert.equal(res.ok, true, `${label} step=${step} move #${target}`);
            const posAfter = state().readEntityPosition(WALL_MODEL, target)!;
            close(posAfter, res.newCoordinates, `${label} step=${step} readPos == res.newCoordinates #${target}`);
          } else if (op === 2) {
            // Rotate #50, sibling, or #96.
            const targets = siblingAlive ? [WALL, siblingId, 96] : [WALL, 96];
            const target = targets[next() % targets.length]!;
            if (target === WALL) ownerTurned = true;
            const res = state().rotateEntity(WALL_MODEL, target, Math.PI / 2);
            assert.equal(res.ok, true, `${label} step=${step} rotate #${target}`);
          } else if (op === 3 && siblingAlive) {
            // Delete sibling #S, recording its frame right before deletion.
            const snap = framesByGuid(await parseStep(new TextDecoder().decode(
              new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content,
            )));
            siblingDeletedAtFrame = snap.get(SIBLING_GUID)!;
            assert.equal(state().removeEntity(WALL_MODEL, siblingId), true);
          } else if (op === 4 && state().canUndo(WALL_MODEL)) {
            state().undo(WALL_MODEL);
            // If undo restored a deleted sibling, verify it returned to its exact pre-delete frame!
            if (siblingDeletedAtFrame && !state().getMutationView(WALL_MODEL)!.isDeleted(siblingId)) {
              const restoredSnap = framesByGuid(await parseStep(new TextDecoder().decode(
                new StepExporter(store, state().getMutationView(WALL_MODEL)!).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content,
              )));
              const restoredSib = restoredSnap.get(SIBLING_GUID)!;
              close(restoredSib.o, siblingDeletedAtFrame.o, `${label} step=${step} restored sibling origin`);
              close(restoredSib.x, siblingDeletedAtFrame.x, `${label} step=${step} restored sibling xAxis`);
              siblingDeletedAtFrame = null;
            }
          } else if (op === 5 && state().canRedo(WALL_MODEL)) {
            state().redo(WALL_MODEL);
          } else if (op === 6) {
            // Peer renames #50 (invalidates #50's local undo history between move and undo!).
            peerRenamed = true;
            state().invalidateHistoryForEntity(WALL_MODEL, WALL);
          } else if (op === 7) {
            // Peer moves #50 via placementIntoFile.
            rawBypassedRoom = true;
            placementIntoFile(useViewerStore.getState, WALL_MODEL, WALL, [0, 0, -1], 0);
            state().invalidateHistoryForEntity(WALL_MODEL, WALL);
          } else if (op === 8) {
            // String labels containing #51 on Name/Description must never affect ownership (even after retype).
            state().setAttribute(WALL_MODEL, 130, next() % 2 === 0 ? 'Name' : 'Description', next() % 2 === 0 ? '#51' : '#51 West');
          } else if (op === 9) {
            // Retype #130 or sibling at any point; must never turn #130's Name='#51' into a direct owner or break sharing.
            rawBypassedRoom = true;
            const retypeId = siblingAlive && next() % 2 === 0 ? siblingId : 130;
            view.setEntityType(retypeId, (['IfcSlab', 'IfcColumn', 'IfcBeam', 'IfcWall'] as const)[next() % 4]!);
          } else if (op === 10) {
            // Third user #130 joins or leaves #51 via raw positional write.
            rawBypassedRoom = true;
            const editor = state().storeEditors.get(WALL_MODEL);
            if (editor) {
              const cur130 = refId(new AnchorEntityReader(store, view).entity(130)?.attributes[5]);
              editor.setPositionalAttribute(130, 5, cur130 === 51 ? '#131' : '#51');
            }
          } else if (op === 11) {
            // Outside tamper: mutating a returned journal row must never poison ownership or unsent tracking.
            const rows = view.getMutations();
            if (rows.length > 0) rows[0]!.oldValue = '#51';
          } else if (op === 12 && siblingAlive && siblingRel !== 'none') {
            // Explicit "part first, then owner" sequence: moving owned sibling alone, then owner #50, must carry sibling with its offset!
            const beforePair = framesByGuid(await parseStep(new TextDecoder().decode(
              new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content,
            )));
            const sibBefore = beforePair.get(SIBLING_GUID)!;
            const wallBefore = beforePair.get(WALL_GUID)!;
            assert.equal(state().translateEntity(WALL_MODEL, siblingId, [0.5, 0, 0]).ok, true, `${label} step=${step} part-first #${siblingId}`);
            const midPair = framesByGuid(await parseStep(new TextDecoder().decode(
              new StepExporter(store, state().getMutationView(WALL_MODEL)!).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content,
            )));
            const sibMid = midPair.get(SIBLING_GUID)!;
            close(midPair.get(WALL_GUID)!.o, wallBefore.o, `${label} step=${step} part-first leaves owner put`);
            assert.equal(state().translateEntity(WALL_MODEL, WALL, [2, 0, 0]).ok, true, `${label} step=${step} then-owner #50`);
            const afterPair = framesByGuid(await parseStep(new TextDecoder().decode(
              new StepExporter(store, state().getMutationView(WALL_MODEL)!).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content,
            )));
            close(afterPair.get(WALL_GUID)!.o, [wallBefore.o[0] + 2, wallBefore.o[1], wallBefore.o[2]], `${label} step=${step} then-owner world`);
            close(afterPair.get(SIBLING_GUID)!.o, [sibMid.o[0] + 2, sibMid.o[1], sibMid.o[2]], `${label} step=${step} part followed owner keeping offset`);
            void sibBefore;
          }

          // After every step: owner STEP must parse cleanly, picture position/rotation must agree with exported STEP,
          // and owned window must stay aligned with Wall #50.
          const liveView = state().getMutationView(WALL_MODEL)!;
          const stepText = new TextDecoder().decode(new StepExporter(store, liveView).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content);
          const curFrames = framesByGuid(await parseStep(stepText));
          const liveReader = new AnchorEntityReader(store, liveView);
          for (const [id, guid] of [[WALL, WALL_GUID], [130, THIRD_GUID], ...(liveView.isDeleted(siblingId) ? [] : [[siblingId, SIBLING_GUID] as const])] as const) {
            const picPos = state().readEntityPosition(WALL_MODEL, id);
            const picRot = state().readEntityRotation(WALL_MODEL, id);
            const lpId = refId(liveReader.entity(id)?.attributes[5]);
            const parentLp = lpId !== null ? refId(liveReader.entity(lpId)?.attributes[0]) : null;
            // Entities directly under root/storey #41 (at origin) have local === world; entities hung under #51 have local relative to #51.
            if (picPos && (parentLp === null || parentLp === 41)) close(picPos, curFrames.get(guid)!.o, `${label} step=${step} picture pos == exported STEP #${id}`);
            if (picRot && (parentLp === null || parentLp === 41)) {
              const expX = curFrames.get(guid)!.x;
              close([Math.cos(picRot.yawZ), Math.sin(picRot.yawZ)], [expX[0], expX[1]], `${label} step=${step} picture yaw == exported STEP #${id}`);
            }
          }
          if (withWindow) {
            close(curFrames.get(WINDOW_GUID)!.o, curFrames.get(WALL_GUID)!.o, `${label} step=${step} window origin == wall`);
            close(curFrames.get(WINDOW_GUID)!.x, curFrames.get(WALL_GUID)!.x, `${label} step=${step} window xAxis == wall`);
          }
          // When no failed publish or raw edit occurred, room unsent-edits must stay empty for placement edits.
          if (!failedPublishOccurred && !rawBypassedRoom && !peerRenamed && !liveView.isDeleted(siblingId)) {
            const unsent = unsentEdits(liveView, revertedMutationIds(useViewerStore, WALL_MODEL))
              .filter((m) => m.type === 'CREATE_ENTITY' || (m.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && m.entityId !== 130));
            assert.deepEqual(unsent, [], `${label} step=${step}: no false unsent placement edits`);
          }
        }

        // Compare Owner STEP === Guest STEP even after peer renames (catches delete -> move -> peer-rename -> undo -> follower-move!).
        const finalView = state().getMutationView(WALL_MODEL)!;
        if (!rawBypassedRoom && !failedPublishOccurred && !finalView.isDeleted(siblingId)) {
          const ownerStep = new TextDecoder().decode(new StepExporter(store, finalView).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content);
          const ownerFrames = framesByGuid(await parseStep(ownerStep));
          const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `xrand-guest-${seedIndex}`);
          try {
            await guest.reconstructor.reconstruct();
            const joined = guest.store.state().models.values().next().value!;
            if (canExportRoomAsStep(joined.ifcDataStore!)) {
              const { content, stats } = await exportModelStep({
                modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
                options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
              });
              const omitted = stats.warnings.filter((w) => w.includes('old place'));
              const stayed = stats.warnings.filter((w) => w.includes('shared placement did not follow'));
              // Related sharers (aggregates/nests) both moved in the room are legitimately omitted together (named in omitted);
              // otherwise only a follower moved under a turned shared-LP ancestor may be omitted (and must not duplicate in stayed).
              const relatedBothOmitted = siblingRel !== 'none' && ownerTurned && omitted.length === 1
                && omitted[0]!.includes('(#50)') && omitted[0]!.includes(`(#${siblingId})`);
              const followerOmittedOnly = omitted.length === 1 && omitted[0]!.includes('Follower96 (#96)') && !omitted[0]!.includes('(#50)') && !omitted[0]!.includes(`(#${siblingId})`);
              if (omitted.length > 0) {
                assert.equal(followerOmittedOnly || relatedBothOmitted, true, `${label}: unexpected omitted placements: ${omitted.join('; ')}`);
                if (followerOmittedOnly) {
                  assert.equal(stayed.some((w) => w.includes('Follower96 (#96)')), false, `${label}: omitted follower not duplicated in stayed`);
                }
              }
              const guestStep = typeof content === 'string' ? content : new TextDecoder().decode(content);
              const guestFrames = framesByGuid(await parseStep(guestStep));
              const followerWarned = stayed.some((w) => w.includes('Follower96 (#96)')) || followerOmittedOnly;
              for (const [guid, oFrame] of ownerFrames) {
                if (relatedBothOmitted) continue;
                // If peer rename let #50 carry #96 while #S was temporarily deleted and then restored, guest STEP MUST warn about Follower96 (#96)!
                if (guid === FOLLOWER_GUID && (followerOmittedOnly || (peerRenamed && followerWarned))) continue;
                const gFrame = guestFrames.get(guid);
                assert.ok(gFrame, `${label}: guest has ${guid}`);
                close(gFrame.o, oFrame.o, `${label} guest ${guid}.origin`);
                close(gFrame.x, oFrame.x, `${label} guest ${guid}.xAxis`);
              }
            }
          } finally {
            guest.reconstructor.teardown();
          }
        }

        // Undo everything when no peer/raw mutation cleared history -> exported STEP frames return to original file AND published sums return to 0!
        if (!rawBypassedRoom && !peerRenamed) {
          let guard = 0;
          while (state().canUndo(WALL_MODEL) && guard++ < 50) state().undo(WALL_MODEL);
          const undoneStep = new TextDecoder().decode(
            new StepExporter(store, state().getMutationView(WALL_MODEL)!).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content,
          );
          const undoneFrames = framesByGuid(await parseStep(undoneStep));
          for (const [guid, orig] of origFrames) {
            close(undoneFrames.get(guid)!.o, orig.o, `${label} undo-all ${guid}.origin`);
            close(undoneFrames.get(guid)!.x, orig.x, `${label} undo-all ${guid}.xAxis`);
          }
          for (const [eId, sum] of publishedSum) {
            close(sum, [0, 0, 0], `${label} undo-all published delta sum #${eId}`);
            assert.ok(Math.abs(publishedYaw.get(eId) ?? 0) <= 1e-4, `${label} undo-all published yaw sum #${eId}`);
          }
        }
      } finally {
        useViewerStore.setState({ mirrorPlacementEdit: origMirror });
        state().stopCollab();
      }
    }
  });
});
