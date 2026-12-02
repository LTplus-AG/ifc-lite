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
import type { MeshData } from '@ifc-lite/geometry';
import { isPhotorealVisible, type PhotorealVisibility } from './photoreal-scene.js';

/**
 * `empty`: nothing visible to trace (every model unloaded, or everything hidden).
 * `world`: the model is composited into the Cesium globe, which Render cannot trace.
 */
export type PhotorealBlocker = 'section' | 'lens-shift' | 'world' | 'empty';

type WatchedOptions = Pick<RenderOptions, 'hiddenIds' | 'isolatedIds' | 'sectionPlane' | 'extraSectionPlanes' | 'clipBox'>;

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
 * visible: {@link photorealSceneSignature} filters those out before a rebuild.
 */
export function photorealContentKey(frame: WatchedOptions, geometryRevision: number): string {
  const hidden = frame.hiddenIds;
  const isolated = frame.isolatedIds;
  return `${geometryRevision}|h${token(hidden)}:${hidden?.size ?? 0}|i${isolated === null ? 'null' : `${token(isolated)}:${isolated?.size ?? 0}`}`;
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

interface SignatureSource {
  forEachMeshData(visit: (md: MeshData) => void): void;
}

/**
 * A cheap fingerprint of what Render would trace: which pieces, how big and
 * where. Equal fingerprints mean a rebuild would produce the same scene, so
 * the session skips it (a single pass, no copies, no BVH).
 */
export function photorealSceneSignature(source: SignatureSource, visibility: PhotorealVisibility): string {
  let pieces = 0, vertices = 0, indices = 0, hash = 0;
  const mix = (n: number) => { hash = (Math.imul(hash, 31) + (Math.round(n * 1000) | 0)) | 0; };
  source.forEachMeshData((md) => {
    if (!isPhotorealVisible(md, visibility)) return;
    pieces++;
    vertices += md.positions.length;
    indices += md.indices.length;
    mix(md.expressId);
    mix(md.origin?.[0] ?? 0); mix(md.origin?.[1] ?? 0); mix(md.origin?.[2] ?? 0);
    mix(md.positions[0] ?? 0); mix(md.positions[1] ?? 0); mix(md.positions[2] ?? 0);
    mix(md.color[0]); mix(md.color[1]); mix(md.color[2]); mix(md.color[3]);
  });
  return `${pieces}:${vertices}:${indices}:${hash}`;
}
