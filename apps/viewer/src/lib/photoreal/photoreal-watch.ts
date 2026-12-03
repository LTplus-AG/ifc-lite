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
 *     yet (a section plane or box, a shifted lens). Rendering it anyway would
 *     put a different picture on screen than the one the user set up.
 */

import type { RenderOptions } from '@ifc-lite/renderer';

/**
 * `empty`: nothing visible to trace (every model unloaded, or everything hidden).
 * `world`: the model is composited into the Cesium globe, which Render cannot trace.
 */
export type PhotorealBlocker = 'section' | 'lens-shift' | 'world' | 'empty';

type WatchedOptions = Pick<RenderOptions, 'hiddenIds' | 'isolatedIds' | 'sectionPlane' | 'extraSectionPlanes' | 'clipBox' | 'terrainClipY'>;

const tokens = new WeakMap<object, number>();
let nextToken = 1;

/** A stable small id per object, so a key can name a Set without hashing it. */
function token(value: object | null | undefined): string {
  if (!value) return '-';
  let id = tokens.get(value);
  if (id === undefined) { id = nextToken++; tokens.set(value, id); }
  return String(id);
}

/**
 * Changes whenever the traced geometry might. Visibility sets are compared
 * by identity and size: the store replaces them on change, and the size
 * catches an in-place edit that adds or removes ids. `geometryRevision`
 * counts scene geometry events, some of which (GPU paging) change nothing
 * visible: the collector's signature filters those out before a rebuild.
 */
export function photorealContentKey(frame: WatchedOptions, geometryRevision: number): string {
  const hidden = frame.hiddenIds;
  const isolated = frame.isolatedIds;
  return `${geometryRevision}|h${token(hidden)}:${hidden?.size ?? 0}|i${isolated === null ? 'null' : `${token(isolated)}:${isolated?.size ?? 0}`}`;
}

/** Compare a small visibility edit against the scene's indexed owner IDs. */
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
      if (!to?.has(id) && hasEntity(id)) return true;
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
  private hiddenSize = 0;
  private isolatedSize = 0;

  /** Record a content change and return whether the old image can still be shown. */
  update(frame: WatchedOptions, revision: number, hasEntity: (id: number) => boolean): boolean {
    const previous = this.previous;
    const fresh = previous !== undefined && revision === this.revision
      // A reused Set whose size changed has already lost its old contents.
      && (previous.hiddenIds !== frame.hiddenIds || this.hiddenSize === (frame.hiddenIds?.size ?? 0))
      && (previous.isolatedIds !== frame.isolatedIds || this.isolatedSize === (frame.isolatedIds?.size ?? 0))
      && !visibilityMayChange(previous, frame, hasEntity);
    this.key = photorealContentKey(frame, revision);
    this.previous = { hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds };
    this.revision = revision;
    this.hiddenSize = frame.hiddenIds?.size ?? 0;
    this.isolatedSize = frame.isolatedIds?.size ?? 0;
    return fresh;
  }
}

/** Why the current view cannot be rendered yet, or null when it can. */
export function photorealBlocker(
  frame: WatchedOptions,
  activeLensShift: { x: number; y: number },
  worldContext = false,
): PhotorealBlocker | null {
  if (worldContext) return 'world';
  if (frame.sectionPlane?.enabled) return 'section';
  if (frame.extraSectionPlanes?.some((plane) => plane.enabled)) return 'section';
  if (frame.clipBox?.enabled) return 'section';
  if (frame.terrainClipY != null) return 'section';
  if (Math.abs(activeLensShift.x) > 1e-6 || Math.abs(activeLensShift.y) > 1e-6) return 'lens-shift';
  return null;
}

/** Thrown by `start()` when the current view cannot be rendered yet. */
export class PhotorealBlockedError extends Error {
  constructor(readonly blocker: PhotorealBlocker) {
    super(`Render mode does not support this view yet (${blocker})`);
    this.name = 'PhotorealBlockedError';
  }
}
