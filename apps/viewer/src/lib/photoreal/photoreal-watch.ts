/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a running Render mode session must react to (#12386), as cheap
 * per-frame checks:
 *
 *   • content — the geometry or the visible set changed (a model loaded or
 *     unloaded, an element hidden, isolated or edited). The traced scene is
 *     stale and has to be collected again.
 *   • blocker — the viewer shows something the path tracer cannot reproduce
 *     yet (a section plane or box). Rendering it anyway would
 *     put a different picture on screen than the one the user set up.
 */

import { isEntityVisible, type Renderer, type RenderOptions } from '@ifc-lite/renderer/core';
import { isPhotorealExcludedType } from './photoreal-merged-mesh.js';
import type { PhotorealVisibility } from './photoreal-scene.js';
import { photorealClipKey } from './photoreal-clip.js';

/**
 * `empty`: nothing visible to trace (every model unloaded, or everything hidden).
 * `world`: the model is composited into the Cesium globe, which Render cannot trace.
 */
export type PhotorealBlocker = 'section' | 'world' | 'empty';

type WatchedOptions = Pick<RenderOptions, 'hiddenIds' | 'isolatedIds' | 'sectionPlane' | 'extraSectionPlanes' | 'clipBox' | 'terrainClipY' | 'buildingRotation' | 'sectionExcludedIds'>;
type ColorOverrides = ReadonlyMap<number, readonly [number, number, number, number]> | null | undefined;

const SMALL_VISIBILITY_LIMIT = 32;
type OverrideSnapshot = Map<number, readonly [number, number, number, number]>;
const versions = new WeakMap<ReadonlySet<number>, { token: number; size: number; snapshot?: ReadonlySet<number> }>();
type OverrideVersion = { token: number; snapshot: OverrideSnapshot };
const overrideVersions = new WeakMap<ReadonlyMap<number, readonly [number, number, number, number]>, OverrideVersion>();
let latestOverrideVersion: OverrideVersion | undefined;
let nextToken = 1;

function sameMembers(ids: ReadonlySet<number>, snapshot: ReadonlySet<number>): boolean {
  for (const id of ids) {
    if (!snapshot.has(id)) return false;
  }
  return true;
}

/** Version a visibility set with bounded work on stable frames. */
function visibilityKey(ids: ReadonlySet<number> | null | undefined): number {
  if (!ids) return 0;
  const previous = versions.get(ids);
  if (previous?.size === ids.size && (!previous.snapshot || sameMembers(ids, previous.snapshot))) {
    return previous.token;
  }

  // Store visibility actions and derived viewport filters publish replacements
  // (store/slices/visibilitySlice.ts:174, hooks/useViewerSelectors.ts:58,
  // lib/visibility/effective-empty.ts:53). Large sets rely on that contract. For small
  // sets, also detect an in-place membership change, irrespective of order.
  const token = nextToken++;
  versions.set(ids, {
    token,
    size: ids.size,
    snapshot: ids.size <= SMALL_VISIBILITY_LIMIT ? new Set(ids) : undefined,
  });
  return token;
}

function sameOverrides(overrides: ReadonlyMap<number, readonly [number, number, number, number]>, snapshot: OverrideSnapshot): boolean {
  for (const [id, c] of overrides) {
    const prev = snapshot.get(id);
    if (!prev || prev[0] !== c[0] || prev[1] !== c[1] || prev[2] !== c[2] || prev[3] !== c[3]) return false;
  }
  return true;
}

function overrideKey(overrides: ColorOverrides): number {
  if (!overrides || overrides.size === 0) return 0;
  const previous = overrideVersions.get(overrides);
  for (const version of [previous, latestOverrideVersion]) {
    if (version?.snapshot.size !== overrides.size || !sameOverrides(overrides, version.snapshot)) continue;
    overrideVersions.set(overrides, version);
    latestOverrideVersion = version;
    return version.token;
  }
  const token = nextToken++;
  const snapshot: OverrideSnapshot = new Map();
  for (const [id, c] of overrides) snapshot.set(id, [c[0], c[1], c[2], c[3]]);
  latestOverrideVersion = { token, snapshot };
  overrideVersions.set(overrides, latestOverrideVersion);
  return token;
}

/** Geometry revisions include paging events that the collector may filter out. */
export function photorealContentKey(frame: WatchedOptions, geometryRevision: number, colorOverrides?: ColorOverrides, sectionRangeKey = ''): string {
  return `${geometryRevision}|h${visibilityKey(frame.hiddenIds)}|i${frame.isolatedIds === null ? 'null' : visibilityKey(frame.isolatedIds)}|c${photorealClipKey(frame)}${sectionRangeKey}|o${overrideKey(colorOverrides)}`;
}

/** Check indexed geometry without expanding instances or extracting merged batches. */
export function hasPhotorealEntity(
  scene: Pick<ReturnType<Renderer['getScene']>, 'hasMeshData' | 'isInstancedEntity' | 'getMeshDataPieceList' | 'getMeshDataPieces'>,
  id: number,
  ownerType: NonNullable<PhotorealVisibility['ownerType']>,
): boolean {
  if (!scene.hasMeshData(id) && !scene.isInstancedEntity(id)) return false;
  if (!isPhotorealExcludedType(ownerType(id))) return true;
  // A typed flat piece takes precedence over its owner type. A merged batch
  // carries only a representative type, so it says nothing about this owner.
  // An adapter without the stored list falls back to extracted pieces, which
  // carry no IFC type for a merged batch.
  const pieces = scene.getMeshDataPieceList ? scene.getMeshDataPieceList(id) : scene.getMeshDataPieces(id);
  return pieces?.some(
    (piece) => !piece.entityIds?.length && !!piece.ifcType && !isPhotorealExcludedType(piece.ifcType) && piece.geometryClass !== 2,
  ) ?? false;
}

/** Compare a small visibility edit by effective visibility against the scene's indexed owner IDs. */
function visibilityMayChange(
  previous: WatchedOptions,
  next: WatchedOptions,
  hasEntity: (id: number) => boolean,
): boolean {
  const previousIsolation = previous.isolatedIds;
  const nextIsolation = next.isolatedIds;
  if ((previousIsolation == null) !== (nextIsolation == null)) return true;

  // A larger edit may be a whole-model selection. Give the raster the frame
  // immediately and leave the full comparison to the asynchronous collector.
  // Count only entries actually visited. The large IFC qualification model
  // already hides 627 IDs before a user makes their first visibility edit.
  let remainingVisits = 4096;
  const changed = (from?: ReadonlySet<number> | null, to?: ReadonlySet<number> | null) => {
    if (from === to) return false;
    for (const id of from ?? []) {
      if (remainingVisits-- === 0) return true;
      // Hiding an element outside the isolation set changes nothing on screen.
      if (!to?.has(id) && isEntityVisible(id, previous.hiddenIds, previous.isolatedIds) !== isEntityVisible(id, next.hiddenIds, next.isolatedIds) && hasEntity(id)) return true;
    }
    return false;
  };
  return changed(previous.hiddenIds, next.hiddenIds) || changed(next.hiddenIds, previous.hiddenIds)
    || changed(previousIsolation, nextIsolation) || changed(nextIsolation, previousIsolation);
}

export class PhotorealContentWatch {
  key = '';
  private previous?: WatchedOptions;
  private revision = -1;
  private hiddenKey = 0;
  private isolatedKey = 0;
  private clipKey = '';
  private colorOverrideKey = 0;

  /** Record a content change and return whether the old image can still be shown. */
  update(frame: WatchedOptions, revision: number, hasEntity: (id: number) => boolean, colorOverrides?: ColorOverrides, sectionRangeKey = ''): boolean {
    const previous = this.previous;
    const hiddenKey = visibilityKey(frame.hiddenIds);
    const isolatedKey = visibilityKey(frame.isolatedIds);
    const clipKey = photorealClipKey(frame) + sectionRangeKey;
    const colorOverrideKey = overrideKey(colorOverrides);
    const fresh = previous !== undefined && revision === this.revision
      && clipKey === this.clipKey && colorOverrideKey === this.colorOverrideKey
      // A mutated Set has already lost its old contents.
      && (previous.hiddenIds !== frame.hiddenIds || this.hiddenKey === hiddenKey)
      && (previous.isolatedIds !== frame.isolatedIds || this.isolatedKey === isolatedKey)
      && !visibilityMayChange(previous, frame, hasEntity);
    this.key = photorealContentKey(frame, revision, colorOverrides, sectionRangeKey);
    this.previous = { hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds };
    this.revision = revision;
    this.hiddenKey = hiddenKey;
    this.isolatedKey = isolatedKey;
    this.clipKey = clipKey;
    this.colorOverrideKey = colorOverrideKey;
    return fresh;
  }
}

/** Why the current view cannot be rendered yet, or null when it can. */
export function photorealBlocker(
  _frame: WatchedOptions,
  worldContext = false,
): PhotorealBlocker | null {
  if (worldContext) return 'world';
  return null;
}

/** Thrown by `start()` when the current view cannot be rendered yet. */
export class PhotorealBlockedError extends Error {
  constructor(readonly blocker: PhotorealBlocker) {
    super(`Render mode does not support this view yet (${blocker})`);
    this.name = 'PhotorealBlockedError';
  }
}
