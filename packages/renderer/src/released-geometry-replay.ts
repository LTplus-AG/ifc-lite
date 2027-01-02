/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded scene replay for hosts that released CPU geometry after upload
 * (#10264). The host streams its stored flat meshes back in batches; each
 * batch is uploaded through the scene's ephemeral streaming path (GPU
 * fragments only, no CPU pieces kept) and may be dropped as soon as the call
 * for it returns. Per-entity world bounds are kept as the batches pass, so
 * picking, framing and placement keep working, and the scene finishes in the
 * released state it started from. Peak CPU memory is one batch.
 *
 * Fencing: `isCurrent` is checked between batches (a newer reload or a lost
 * device supersedes this one) and `signal` cancels. Replays of one scene run
 * one at a time: each opens, owns and closes its own ephemeral pass, so one
 * can never finalize another's. A replay is all or nothing, as a transaction:
 * it owns the fragments its own batches appended, and stages the entity and
 * placement bounds they union in private maps that reach the scene only when
 * it completes. One that errors, is cancelled, is superseded or fails to
 * finalize destroys its own fragments still in the scene and drops its staged
 * bounds, so no surviving box ever holds its extent and nothing has to be
 * recomputed. A `clear()` or a device-recovery reset since it was called (the
 * scene's replay epoch) voids it.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from './renderer.js';
import { destroyGpuResources } from './scene-geometry.js';
import {
  boundsMap, entityBoundsMap, fragments, fragmentSet, fragmentsInclude, fragmentsWithout, releasedPieceRegistry,
  sceneReplayEpoch, sceneReplayHost, setEphemeralConsolidateScope,
  type BatchedFragment, type SceneReplayHost,
} from './scene-replay-host.js';
import { mergeReleasedPieceBoxes, unionBox } from './released-entity-bounds.js';
import type { BoundingBox } from './scene-raycaster.js';

/** Per scene, the tail of its replay passes: the next one opens only after this settles. */
const passes = new WeakMap<object, Promise<void>>();

/** What one replay owns: its fragments, and its bounds staged until it commits. The epoch is read off the scene itself (`undefined` when it has none). */
class ReplayTransaction {
  private readonly fragments = new Set<BatchedFragment>();
  private readonly boxes = new Map<number, BoundingBox>();
  private readonly groups = new Map<number, Map<number, BoundingBox>>();
  private readonly host: SceneReplayHost;
  constructor(private readonly scene: object, readonly epoch: unknown) { this.host = sceneReplayHost(scene); }

  /** The scene's replay epoch now (an adapter without one reads `undefined`, so it never reads as moved). */
  currentEpoch(): unknown { return sceneReplayEpoch(this.scene); }

  /** Run one synchronous append: its fragments become this replay's, its bounds land in the staging. */
  record(append: () => void): void {
    const { host } = this, translations = host.modelTranslations;
    const before = fragmentSet(host.streamingFragments), boxes = host.boundingBoxes, groups = translations.releasedEntities;
    host.boundingBoxes = this.boxes; translations.releasedEntities = this.groups;
    try { append(); } finally {
      host.boundingBoxes = boxes; translations.releasedEntities = groups;
      for (const fragment of fragments(host.streamingFragments)) if (!before.has(fragment)) this.fragments.add(fragment);
    }
  }

  /** Run finalize with exact source→replacement ownership so only this replay's fragments consolidate and roll back (#15080). */
  async finalize(run: () => Promise<void>, shouldCommit: () => boolean): Promise<void> {
    if (this.fragments.size === 0) {
      await run();
      return;
    }
    setEphemeralConsolidateScope(this.scene, {
      allowed: this.fragments,
      onReplaced: (sources, replacement) => {
        for (const source of sources) this.fragments.delete(source);
        this.fragments.add(replacement);
      },
      shouldCommit,
    });
    try {
      await run();
    } finally {
      setEphemeralConsolidateScope(this.scene, undefined);
    }
  }

  /** Complete: union the staged bounds into the scene's, placed at each model's live translation (nothing after a clear() or recovery reset). */
  commit(): void {
    const { host } = this;
    if (this.currentEpoch() === this.epoch) {
      const placed = new Map<number, BoundingBox>();
      let lastPieceRegistry: ReturnType<typeof releasedPieceRegistry>;
      for (const [id, staged] of this.groups) {
        const translations = host.modelTranslations;
        const liveEntities = entityBoundsMap(translations.releasedEntities);
        const pieceRegistry = releasedPieceRegistry(translations.releasedPieceBoxes);
        if (pieceRegistry) lastPieceRegistry = pieceRegistry;
        const current = liveEntities.get(id) ?? new Map<number, BoundingBox>();
        let moved: BoundingBox | undefined;
        let allMoved = true;
        for (const [index, box] of staged) {
          const prior = current.get(index);
          current.set(index, prior ? unionBox(prior, box) : box);
          if (pieceRegistry) mergeReleasedPieceBoxes(liveEntities, pieceRegistry, this.groups, id, index, prior, box);
          const delta = translations.offset(index);
          if (!delta) { allMoved = false; continue; }
          const shifted: BoundingBox = {
            min: { x: box.min.x + delta[0], y: box.min.y + delta[1], z: box.min.z + delta[2] },
            max: { x: box.max.x + delta[0], y: box.max.y + delta[1], z: box.max.z + delta[2] },
          };
          moved = moved ? unionBox(moved, shifted) : shifted;
        }
        if (allMoved && moved) placed.set(id, moved);
        entityBoundsMap(host.modelTranslations.releasedEntities).set(id, current);
      }
      lastPieceRegistry?.delete(this.groups);
      for (const [id, rawBox] of this.boxes) {
        const box = placed.get(id) ?? rawBox;
        const prior = boundsMap(host.boundingBoxes).get(id);
        boundsMap(host.boundingBoxes).set(id, prior ? unionBox(prior, box) : box);
      }
    }
    this.fragments.clear(); this.boxes.clear(); this.groups.clear();
  }

  /** Not complete: destroy its fragments still in the scene and drop its staged bounds; idempotent. */
  rollBack(): void {
    const { host } = this;
    const gone = new Set([...this.fragments].filter((f) => fragmentsInclude(host.batchedMeshes, f) || fragmentsInclude(host.streamingFragments, f)));
    for (const fragment of gone) destroyGpuResources(fragment);
    if (gone.size > 0) {
      host.streamingFragments = fragmentsWithout(host.streamingFragments, gone);
      host.batchedMeshes = fragmentsWithout(host.batchedMeshes, gone);
    }
    this.fragments.clear(); this.boxes.clear(); this.groups.clear();
  }
}

export interface ReleasedGeometryReplayOptions {
  signal?: AbortSignal;
  /** False once this replay is superseded (newer content version, device change). */
  isCurrent?: () => boolean;
}

export type ReleasedGeometryReplayResult =
  | { status: 'complete'; batches: number; meshes: number }
  | { status: 'cancelled' | 'superseded'; batches: number; meshes: number }
  | { status: 'unavailable'; reason: 'no-device' | 'no-pipeline' };

/**
 * Upload `batches` of model-local flat meshes (as stored: the scene places them
 * in the current model frame) into `renderer`'s scene and finish released.
 */
export async function replayReleasedGeometry(
  renderer: Pick<Renderer, 'getScene' | 'getGPUDevice' | 'getPipeline' | 'requestRender'>,
  batches: AsyncIterable<readonly MeshData[]>,
  options: ReleasedGeometryReplayOptions = {},
  calledAtEpoch?: unknown, // the scene's replay epoch when the public entry was called (`released-geometry-replay-lazy.ts`)
): Promise<ReleasedGeometryReplayResult> {
  const device = renderer.getGPUDevice();
  if (!device) return { status: 'unavailable', reason: 'no-device' };
  const pipeline = renderer.getPipeline();
  if (!pipeline) return { status: 'unavailable', reason: 'no-pipeline' };
  const scene = renderer.getScene();
  // The scene's replay epoch when this replay was CALLED: a clear() or recovery reset since voids it.
  const calledAt = calledAtEpoch ?? sceneReplayEpoch(scene);
  // One pass at a time per scene: wait for the previous replay to close its own pass.
  const prior = passes.get(scene) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((done) => { release = done; });
  const tail = prior.then(() => mine);
  passes.set(scene, tail);
  await prior;
  try {
    return await replayOwnPass(renderer, scene, device, pipeline, batches, options, calledAt);
  } finally {
    release();
    if (passes.get(scene) === tail) passes.delete(scene);
  }
}

async function replayOwnPass(
  renderer: Pick<Renderer, 'getGPUDevice' | 'requestRender'>, scene: ReturnType<Renderer['getScene']>, device: GPUDevice,
  pipeline: NonNullable<ReturnType<Renderer['getPipeline']>>, batches: AsyncIterable<readonly MeshData[]>, options: ReleasedGeometryReplayOptions,
  calledAt: unknown,
): Promise<ReleasedGeometryReplayResult> {
  const startDevice = device;
  const current = () => (options.isCurrent?.() ?? true) && renderer.getGPUDevice() === startDevice;
  let count = 0, meshes = 0;
  const tx = new ReplayTransaction(scene, calledAt);
  const reason = (): 'cancelled' | 'superseded' | undefined =>
    options.signal?.aborted ? 'cancelled' : !current() || tx.currentEpoch() !== tx.epoch ? 'superseded' : undefined;
  // Superseded (or the scene cleared) while waiting for the pass: never open one.
  let stopped = reason();
  if (stopped) return { status: stopped, batches: 0, meshes: 0 };
  let ok = false, failure: { error: unknown } | undefined;
  scene.setEphemeralStreamingMode(true, true);
  try {
    for await (const batch of batches) {
      stopped = reason();
      if (stopped) break;
      if (batch.length === 0) continue;
      tx.record(() => scene.appendToBatches([...batch], device, pipeline, true));
      count++; meshes += batch.length;
      renderer.requestRender();
    }
    // The iterator's final next() is asynchronous too: re-check before committing.
    stopped ??= reason();
    ok = !stopped;
  } catch (error) {
    failure = { error }; // rethrown once the pass is closed below
  }
  // All or nothing: a replay that does not complete removes what it owns, so a retry never
  // draws a batch twice. Its own pass is always closed (unless a clear() or reset already did).
  if (!ok) tx.rollBack();
  try {
    if (tx.currentEpoch() === tx.epoch && scene.isEphemeralStreaming()) {
      await tx.finalize(() => scene.finalizeStreamingAsync(device, pipeline), () => reason() === undefined);
    }
  } catch (error) {
    tx.rollBack(); // a replay whose finalize failed is not complete either
    if (tx.currentEpoch() === tx.epoch) scene.setEphemeralStreamingMode(false);
    renderer.requestRender();
    throw error;
  }
  renderer.requestRender();
  if (failure) throw failure.error;
  // Finalization is asynchronous: a change during it must not report (or keep) a complete replay.
  stopped = reason();
  if (stopped) tx.rollBack(); else tx.commit();
  renderer.requestRender();
  return stopped ? { status: stopped, batches: count, meshes } : { status: 'complete', batches: count, meshes };
}
