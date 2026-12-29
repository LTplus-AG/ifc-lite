/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The instanced half of a federation alignment (#14862).
 *
 * Alignment rewrites the vertices of a model's ordinary meshes. Its repeated
 * parts exist once per shape plus one transform per occurrence, in shard bytes
 * that the cache and the geometry backing also hold, so nothing is rewritten
 * here: the model records the frame it was aligned into, the renderer applies
 * it to the occurrences (`Renderer.setModelInstanceFrame`), and whoever reads
 * the raw bytes instead of the scene applies the same frame (`instanceFrameAt`).
 */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { InstanceExtent, InstanceFrame, InstancePointMap, Renderer, SceneContents } from '@ifc-lite/renderer/core';
import { moveShapes } from '@/lib/geometry-backing/shape-moves';
import { currentLevel } from '@/lib/geometry-backing/stored-placement';
import { instancesHalfPlaced, placeInstances } from '@/lib/model-placement/instance-turns';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { peekViewerStore } from '@/store/viewerStoreHandle';
import { localIdInParseRange } from '@/store/globalId';
import type { FederatedModel } from '@/store/types';

/** An occurrence is drawn with one affine transform while that is estimated to stay this close to the exact map. */
export const INSTANCE_ALIGNMENT_TOLERANCE_M = 0.001;

/** `FederatedModel.instanceAlignment`: where an aligned model's repeated parts are drawn. */
export interface ModelInstanceAlignment {
  readonly frame: InstanceFrame;
  /** Express ids, the model's own, of elements with a part too large for one transform; they are re-meshed as ordinary meshes. */
  readonly oversized: ReadonlySet<number>;
  /**
   * The model's own pre-alignment coordinate frame that `frame.map` expects as input (#15099).
   * Kept immutable across later `convergeFederationRtcFrame` rebases of `preAlignment` so
   * symbolic and alignment overlay parsers stay in the model's native small-coordinate frame
   * instead of quantizing local coordinates against a distant foreign RTC anchor.
   */
  readonly sourceCoordinateInfo?: CoordinateInfo;
}

type AlignedModel = Pick<FederatedModel, 'instanceAlignment' | 'idOffset' | 'maxExpressId'>;

/** What a point map does to a model's occurrences; the alignment asks before it commits. `instance-measure.ts` has the answers. */
export type MeasureInstances = (map: InstancePointMap) => InstanceExtent;

/** Grow `bounds` by the occurrences; false when there are none. */
export function growBounds(bounds: CoordinateInfo['shiftedBounds'], extent: InstanceExtent): boolean {
  if (extent.count === 0) return false;
  (['x', 'y', 'z'] as const).forEach((axis, i) => {
    bounds.min[axis] = Math.min(bounds.min[axis], extent.min[i]);
    bounds.max[axis] = Math.max(bounds.max[axis], extent.max[i]);
  });
  return true;
}

/** One alignment's view of the model's repeated parts: measured while staging, kept when it commits. */
export class InstanceAlignmentPass {
  private aligned: ModelInstanceAlignment | undefined;
  constructor(private readonly measure: MeasureInstances) {}

  /** Measure the occurrences under `map`; null refuses the alignment because one has no place in the target frame. */
  stage(map: InstancePointMap, sourceCoordinateInfo?: CoordinateInfo): InstanceExtent | null {
    const extent = this.measure(map);
    if (extent.unmapped > 0) return null;
    this.aligned = {
      frame: { map },
      oversized: extent.oversized,
      ...(sourceCoordinateInfo ? { sourceCoordinateInfo: structuredClone(sourceCoordinateInfo) } : {}),
    };
    return extent;
  }

  /** The record of a completed alignment, also when no occurrence has arrived yet; none for a model that did not move. */
  record(status: FederatedModel['federationAlignmentStatus']): ModelInstanceAlignment | undefined {
    return status === 'same-crs' || status === 'reprojected' ? this.aligned : undefined;
  }
}

/**
 * The frame the occurrences of the model at `modelIndex` are drawn in, for readers of raw shard bytes; null is the
 * model's own. By index, because a stored copy's `modelId` names one generation of the copy and not the model.
 */
export function instanceFrameAt(modelIndex: number): InstanceFrame | null {
  const models = peekViewerStore()?.getState().models;
  if (!models) return null;
  const indices = modelIndices(models);
  for (const [modelId, model] of models) if (indices.get(modelId) === modelIndex) return model.instanceAlignment?.frame ?? null;
  return null;
}

/**
 * Draw the occurrences of `model` in the frame it is aligned into.
 *
 * An Exploded lift is a height on screen, but it is kept with the source records, as the moves by hand are. A frame that
 * scales heights otherwise would change it, and taking the storey down again would then leave the difference behind. So
 * the lift is taken off in the old frame and put back in the new one.
 */
export function drawInstancesAligned(
  target: Partial<Pick<Renderer, 'setModelInstanceFrame'>>, scene: () => SceneContents, index: number, model: AlignedModel | undefined,
): void {
  const frame = model?.instanceAlignment?.frame ?? null, level = currentLevel();
  const before = level.size > 0 && model ? scene().getModelInstanceFrame?.(index) : undefined;
  const again = instancesHalfPlaced(index); // the scene may name this frame already, though not all shapes stand in it
  const draw = () => placeInstances(index, () => scene()?.getModelInstanceFrame?.(index), () => {
    if (again) target.setModelInstanceFrame?.(index, { map: frame?.map ?? ((x, y, z) => [x, y, z]) });
    target.setModelInstanceFrame?.(index, frame);
  });
  if (!model || before === undefined || (before === frame && !again)) draw();
  else withoutLifts(scene(), model, draw);
}

/** Run `apply` while the occurrences of `model` stand at their loaded heights. The lifts go back on along the axes that hold then. */
export function withoutLifts<T>(scene: SceneContents, model: AlignedModel, apply: () => T): T {
  const lifted = [...currentLevel()].filter(([id, y]) => y !== 0 && localIdInParseRange(model, id) !== null && scene.isInstancedEntity(id));
  const lift = (sign: 1 | -1) => {
    const moves = new Map(lifted.map(([id, y]) => [id, [0, sign * y, 0] as [number, number, number]]));
    if (moves.size > 0) moveShapes(scene, moves, () => {}, () => [...moves].filter(([id, move]) => scene.translateInstancedEntity?.(id, move)).length);
  };
  lift(-1);
  try { return apply(); } finally { lift(1); }
}

/** Hand every model's frame to the renderer. Unchanged ones cost nothing. */
export function syncInstanceFrames(
  renderer: Pick<Renderer, 'setModelInstanceFrame' | 'getScene'>, models: ReadonlyMap<string, AlignedModel>, indices: ReadonlyMap<string, number>,
): void {
  for (const [modelId, model] of models) {
    const index = indices.get(modelId);
    if (index !== undefined) drawInstancesAligned(renderer, () => renderer.getScene(), index, model);
  }
}
