/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Permanent 84-case owner-vs-guest STEP export parity matrix for shared
 * `IfcLocalPlacement` edits (#15403):
 *   3 fixtures (plain shared LP, owned window directly on shared LP, owned
 *     window inside an opening relative to shared LP)
 *   x 3 STEP line + record-ID orderings (#95 after #50, #95 before #50, #45 before #50)
 *   x 9 owner action sequences (single move, both moves in both orders, move
 *     away + move other + move back to net 0, rotate + move, move + rotate,
 *     undo + redo)
 *   + 3 deleted co-owner cases (co-owner deleted before share -> follower
 *     moves along for both owner and guest with zero warnings).
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IfcParser, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { useViewerStore } from '@/store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { liveCollabAttempt } from '@/lib/collab/session-attempt';
import { toast } from '@/components/ui/toast';
import { joiner } from '@/test/collab-room-harness';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { AnchorEntityReader } from '../../../../../packages/create/src/in-store/resolve-anchor.js';
import { placementInAncestor, refId } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';

const state = () => useViewerStore.getState();

const SIBLING_GUID = '7cUkl32yn9qRSPvBJVyWYz';
const FOLLOWER_GUID = '7dUkl32yn9qRSPvBJVyWY0';
const WINDOW_GUID = '7fUkl32yn9qRSPvBJVyWY2';

async function parseStep(text: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

interface Frame { o: [number, number, number]; x: [number, number, number] }

function worldFramesByGuid(store: IfcDataStore): Map<string, Frame> {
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
  assert.equal(actual.length, expected.length, `${label}: length mismatch`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i]! - expected[i]!) <= tol, `${label}[${i}]: ${actual[i]} != ${expected[i]}`);
  }
}

type FixtureKind = 'plain' | 'window-on-shared-lp' | 'window-in-opening';
interface Ordering { readonly name: string; readonly siblingId: number; readonly siblingFirst: boolean }

const ORDERINGS: readonly Ordering[] = [
  { name: 'sibling-95-after', siblingId: 95, siblingFirst: false },
  { name: 'sibling-95-before', siblingId: 95, siblingFirst: true },
  { name: 'sibling-45-before', siblingId: 45, siblingFirst: true },
];

function buildRewrite(fixture: FixtureKind, ordering: Ordering): (step: string) => string {
  return (step) => {
    const siblingLine = `#${ordering.siblingId}=IFCWALL('${SIBLING_GUID}',$,'Sibling',$,$,#51,#80,$,.STANDARD.);`;
    const extraLines = [
      `#96=IFCFURNISHINGELEMENT('${FOLLOWER_GUID}',$,'Follower96',$,$,#97,#80,$);`,
      '#97=IFCLOCALPLACEMENT(#51,#98);',
      '#98=IFCAXIS2PLACEMENT3D(#99,#54,#55);',
      '#99=IFCCARTESIANPOINT((0.,0.,0.));',
      "#110=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#111,$);",
      '#111=IFCLOCALPLACEMENT(#41,#21);',
    ];
    if (fixture === 'window-on-shared-lp') {
      extraLines.push(
        "#118=IFCOPENINGELEMENT('7eUkl32yn9qRSPvBJVyWY1',$,'Open',$,$,#119,#80,$,.OPENING.);",
        '#119=IFCLOCALPLACEMENT(#51,#98);',
        `#120=IFCWINDOW('${WINDOW_GUID}',$,'Win',$,$,#51,#80,$,1.,1.);`,
        "#122=IFCRELVOIDSELEMENT('8aUkl32yn9qRSPvBJVyWY3',$,$,$,#50,#118);",
        "#123=IFCRELFILLSELEMENT('8bUkl32yn9qRSPvBJVyWY4',$,$,$,#118,#120);",
      );
    } else if (fixture === 'window-in-opening') {
      extraLines.push(
        "#118=IFCOPENINGELEMENT('7eUkl32yn9qRSPvBJVyWY1',$,'Open',$,$,#119,#80,$,.OPENING.);",
        '#119=IFCLOCALPLACEMENT(#51,#98);',
        `#120=IFCWINDOW('${WINDOW_GUID}',$,'Win',$,$,#121,#80,$,1.,1.);`,
        '#121=IFCLOCALPLACEMENT(#119,#98);',
        "#122=IFCRELVOIDSELEMENT('8aUkl32yn9qRSPvBJVyWY3',$,$,$,#50,#118);",
        "#123=IFCRELFILLSELEMENT('8bUkl32yn9qRSPvBJVyWY4',$,$,$,#118,#120);",
      );
    }
    const withSibling = ordering.siblingFirst
      ? step.replace('#50=IFCWALL', `${siblingLine}\n#50=IFCWALL`)
      : step.replace('ENDSEC;\nEND-ISO', `${siblingLine}\nENDSEC;\nEND-ISO`);
    return withSibling.replace('ENDSEC;\nEND-ISO', `${extraLines.join('\n')}\nENDSEC;\nEND-ISO`);
  };
}

interface Sequence {
  readonly name: string;
  readonly run: (siblingId: number) => void;
}

const SEQUENCES: readonly Sequence[] = [
  { name: 'move-sibling-only', run: (s) => { assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true); } },
  { name: 'move-wall-only', run: () => { assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true); } },
  { name: 'move-sibling-then-wall', run: (s) => {
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
  } },
  { name: 'move-wall-then-sibling', run: (s) => {
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true);
  } },
  { name: 'move-sibling-wall-sibling-back', run: (s) => {
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, -5, 0]).ok, true);
  } },
  { name: 'move-wall-sibling-wall-back', run: (s) => {
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [-1, 0, 0]).ok, true);
  } },
  { name: 'rotate-sibling-then-move-wall', run: (s) => {
    assert.equal(state().rotateEntity(WALL_MODEL, s, Math.PI / 2).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
  } },
  { name: 'move-sibling-then-rotate-wall', run: (s) => {
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true);
    assert.equal(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok, true);
  } },
  { name: 'move-both-undo-redo-wall', run: (s) => {
    assert.equal(state().translateEntity(WALL_MODEL, s, [0, 5, 0]).ok, true);
    assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
    state().undo(WALL_MODEL);
    state().redo(WALL_MODEL);
  } },
];

async function shareCurrentModel(roomId: string, extraMeshIds: readonly number[]) {
  const cur = state().models.get(WALL_MODEL)!;
  const baseMesh = cur.geometryResult!.meshes[0]!;
  if (extraMeshIds.length > 0) {
    const meshes = [...cur.geometryResult!.meshes, ...extraMeshIds.map((expressId) => ({ ...baseMesh, expressId }))];
    const nextModels = new Map(state().models);
    nextModels.set(WALL_MODEL, { ...cur, geometryResult: { ...cur.geometryResult!, meshes } });
    useViewerStore.setState({ models: nextModels });
  }
  const { models, mutationViews } = state();
  const seed = await prepareShareSeed(models, mutationViews, WALL_MODEL, 'all');
  await state().startCollab({ roomId, role: 'admin', seed: { models: seed.models } });
}

describe('shared IfcLocalPlacement owner-vs-guest STEP parity matrix (84 cases, #15403)', () => {
  it('81 shared-LP cases (3 fixtures x 3 ID/line orders x 9 sequences): owner STEP === guest STEP with non-silent notices', async (t) => {
    const toasts: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { toasts.push(message); });
    let cases = 0;

    for (const fixture of ['plain', 'window-on-shared-lp', 'window-in-opening'] as const) {
      for (const ordering of ORDERINGS) {
        for (const seq of SEQUENCES) {
          const label = `${fixture}/${ordering.name}/${seq.name}`;
          toasts.length = 0;
          await seedRectangleWall(WALL_UNITS[0].unit, 1, buildRewrite(fixture, ordering));
          const extraMeshes = fixture === 'plain' ? [ordering.siblingId, 96] : [ordering.siblingId, 96, 120];
          await shareCurrentModel(`parity-${cases}-${crypto.randomUUID()}`, extraMeshes);
          const store = state().models.get(WALL_MODEL)!.ifcDataStore!;
          try {
            seq.run(ordering.siblingId);
            assert.ok(toasts.some((msg) => /shared placement stayed/i.test(msg)), `${label}: owner receives stayed-followers notice`);

            const ownerView = state().mutationViews.get(WALL_MODEL)!;
            const ownerStep = new TextDecoder().decode(new StepExporter(store!, ownerView).export({ schema: 'IFC4', applyMutations: true }).content);
            const ownerFrames = worldFramesByGuid(await parseStep(ownerStep));

            const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `guest-${cases}`);
            try {
              await guest.reconstructor.reconstruct();
              const joined = guest.store.state().models.values().next().value!;
              const { content, stats } = await exportModelStep({
                modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
                options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
              });
              const omitted = stats.warnings.filter((w) => w.includes('old place'));
              const stayed = stats.warnings.filter((w) => w.includes('shared placement did not follow'));
              assert.deepEqual(omitted, [], `${label}: guest has no omitted moves`);
              assert.ok(stayed.some((w) => w.includes('Follower96 (#96)')), `${label}: guest warns about Follower96 (#96)`);

              const guestStep = typeof content === 'string' ? content : new TextDecoder().decode(content);
              const guestFrames = worldFramesByGuid(await parseStep(guestStep));

              for (const [guid, ownerFrame] of ownerFrames) {
                const guestFrame = guestFrames.get(guid);
                assert.ok(guestFrame, `${label}: guest has product ${guid}`);
                close(guestFrame.o, ownerFrame.o, `${label} ${guid}.origin`);
                close(guestFrame.x, ownerFrame.x, `${label} ${guid}.xAxis`);
              }
              // Unowned Follower96 always stays at original (2, 1, 0) in both owner and guest files.
              close(ownerFrames.get(FOLLOWER_GUID)!.o, [2, 1, 0], `${label} follower stayed`);
              // Owned window always matches Wall #50's frame in both files.
              if (fixture !== 'plain') {
                close(ownerFrames.get(WINDOW_GUID)!.o, ownerFrames.get('3cUkl32yn9qRSPvBJVyWYp')!.o, `${label} window follows wall`);
                close(ownerFrames.get(WINDOW_GUID)!.x, ownerFrames.get('3cUkl32yn9qRSPvBJVyWYp')!.x, `${label} window rotates with wall`);
              }
            } finally {
              guest.reconstructor.teardown();
            }
          } finally {
            state().stopCollab();
          }
          cases++;
        }
      }
    }
    assert.equal(cases, 81);
  });

  it('3 deleted co-owner cases (all 3 ID/line orders): follower moves with remaining owner in both owner and guest STEP with 0 notices', async (t) => {
    const toasts: string[] = [];
    t.mock.method(toast, 'info', (message: string) => { toasts.push(message); });
    for (const ordering of ORDERINGS) {
      toasts.length = 0;
      await seedRectangleWall(WALL_UNITS[0].unit, 1, buildRewrite('plain', ordering));
      // Delete co-owner before sharing so the room's portable source reflects the deletion.
      assert.equal(state().removeEntity(WALL_MODEL, ordering.siblingId), true);
      await shareCurrentModel(`parity-del-${ordering.name}-${crypto.randomUUID()}`, [96]);
      const store = state().models.get(WALL_MODEL)!.ifcDataStore!;
      const preView = state().mutationViews.get(WALL_MODEL)!;
      try {
        assert.equal(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok, true);
        assert.deepEqual(toasts, [], `${ordering.name}: no stayed-followers toast after deleting co-owner`);
        const ownerStep = new TextDecoder().decode(new StepExporter(store, preView).export({ schema: 'IFC4', applyMutations: true, includeGeometry: true }).content);
        const ownerFrames = worldFramesByGuid(await parseStep(ownerStep));
        close(ownerFrames.get(FOLLOWER_GUID)!.o, [3, 1, 0], `${ordering.name}: follower moves with #50 in owner STEP`);

        const guest = joiner(state().collabSession!.doc, await liveCollabAttempt()!.blobStore(), `guest-del-${ordering.name}`);
        try {
          await guest.reconstructor.reconstruct();
          const joined = guest.store.state().models.values().next().value!;
          const { content, stats } = await exportModelStep({
            modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never,
          });
          assert.deepEqual(stats.warnings.filter((w) => w.includes('old place') || w.includes('shared placement did not follow')), [],
            `${ordering.name}: guest has 0 placement warnings`);
          const guestStep = typeof content === 'string' ? content : new TextDecoder().decode(content);
          const guestFrames = worldFramesByGuid(await parseStep(guestStep));
          close(guestFrames.get(FOLLOWER_GUID)!.o, [3, 1, 0], `${ordering.name}: follower moves with #50 in guest STEP`);
          close(guestFrames.get('3cUkl32yn9qRSPvBJVyWYp')!.o, [3, 1, 0], `${ordering.name}: wall moves in guest STEP`);
        } finally {
          guest.reconstructor.teardown();
        }
      } finally {
        state().stopCollab();
      }
    }
  });
});
