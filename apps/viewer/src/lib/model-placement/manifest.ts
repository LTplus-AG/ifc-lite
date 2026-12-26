/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';
import { addTranslation, equalTranslation, finiteTranslation, assertRenderableTranslation, subtractTranslation, type Translation } from './translation.js';
import { finiteRotation, normalizeAngle, ZERO_ROTATION, type ModelRotation } from './rotation.js';
import type { ModelPlacement } from './state.js';

export const MAX_MANIFEST_LENGTH = 2_000_000;

export interface PlacementManifestEntry {
  instanceId: string;
  sourceContentHash: string | null;
  translation: Translation;
  /** Absent in every record written before model rotation existed, and in every
   * record for an unrotated model. Absent reads as "no rotation" — such a
   * record must load, not be rejected and not be discarded. */
  rotation?: ModelRotation;
  /**
   * Where the pivot is measured from: the offset of the render frame the model stood in ({@link pivotFrameOffset}).
   * The same source can stand in another frame the next time it is opened, by the order of opening and by what it holds
   * (#14889). Written with a rotation only, and not when it is not known (`ModelPlacement.frameUnknown`). Absent in every
   * record of an earlier viewer, and such a viewer ignores it.
   */
  pivotOffset?: Translation;
  locked: boolean;
}
/** What is read of a loaded model to save its placement or to find it again. */
export interface PlacementSource {
  sourceContentHash?: string;
  geometryResult?: { coordinateInfo?: CoordinateInfo } | null;
}
export interface PlacementManifest {
  version: 1;
  units: 'm';
  axes: 'engineering-z-up';
  frameKey: string;
  models: PlacementManifestEntry[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function shortString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096;
}

/** The offset of the render frame `model` stands in, in workspace axes and metres; `undefined` while it has no geometry. */
export function pivotFrameOffset(model: PlacementSource | undefined): Translation | undefined {
  if (!model?.geometryResult) return undefined;
  const { x, y, z } = renderFrameWorldOffset(model.geometryResult.coordinateInfo);
  return [x, y, z];
}

/**
 * Validate the entire document before applying any member of an imported group. `stored` reads what a viewer saved for
 * itself: two entries may have the same id there, when a model was refreshed from a changed file (#14889). They are told
 * apart by their contents. In a file the id says which model is meant.
 */
export function parsePlacementManifest(text: string, stored = false, onInvalidStoredEntry?: () => void): PlacementManifest {
  if (text.length > MAX_MANIFEST_LENGTH) throw new Error('Placement manifest exceeds 2 MB.');
  const value: unknown = JSON.parse(text);
  if (!record(value) || value.version !== 1 || value.units !== 'm' || value.axes !== 'engineering-z-up' ||
    !shortString(value.frameKey) || !Array.isArray(value.models) || value.models.length > 1000) {
    throw new Error('Unsupported placement manifest. Expected version 1, metres, and engineering Z-up axes.');
  }
  const seen = new Set<string>();
  const models: PlacementManifestEntry[] = [];
  for (const entry of value.models) {
    try { models.push(readEntry(entry, seen, stored)); }
    catch (error) {
      // Only browser storage can be recovered in part. A file import remains all or nothing.
      if (!stored || !onInvalidStoredEntry) throw error;
      onInvalidStoredEntry();
    }
  }
  return { version: 1, units: 'm', axes: 'engineering-z-up', frameKey: value.frameKey, models };
}

function readEntry(entry: unknown, seen: Set<string>, stored: boolean): PlacementManifestEntry {
  if (!record(entry) || !shortString(entry.instanceId) ||
    !(entry.sourceContentHash === null || shortString(entry.sourceContentHash)) ||
    !finiteTranslation(entry.translation) || typeof entry.locked !== 'boolean' || (!stored && seen.has(entry.instanceId))) {
    throw new Error('Invalid or duplicate model placement entry.');
  }
  // Absent is the pre-rotation shape and reads as no rotation. PRESENT and
  // malformed is still rejected: a record that claims a heading it cannot
  // express must not be silently downgraded to zero.
  if (entry.rotation !== undefined && !finiteRotation(entry.rotation)) {
    throw new Error('Invalid model rotation entry.');
  }
  if (entry.pivotOffset !== undefined && !finiteTranslation(entry.pivotOffset)) {
    throw new Error('Invalid model rotation pivot offset.');
  }
  assertRenderableTranslation(entry.translation);
  const rotation: ModelRotation = entry.rotation
    ? { angle: normalizeAngle(entry.rotation.angle), pivot: [...entry.rotation.pivot] } : ZERO_ROTATION;
  assertRenderableTranslation(rotation.pivot);
  seen.add(entry.instanceId);
  return { instanceId: entry.instanceId, sourceContentHash: entry.sourceContentHash,
    translation: [...entry.translation], rotation, locked: entry.locked,
    ...(entry.pivotOffset ? { pivotOffset: [...entry.pivotOffset] as const } : {}) };
}

export function makePlacementManifest(
  models: ReadonlyMap<string, PlacementSource>, placements: ReadonlyMap<string, ModelPlacement>, frameKey: string,
): PlacementManifest {
  return { version: 1, units: 'm', axes: 'engineering-z-up', frameKey,
    models: [...models].map(([instanceId, model]) => ({ instanceId, sourceContentHash: model.sourceContentHash ?? null,
      translation: placements.get(instanceId)?.translation ?? [0, 0, 0],
      // Written only when there is a heading to write, so an unrotated
      // workspace produces byte-identical manifests to before this existed.
      rotation: placements.get(instanceId)?.rotation?.angle ? placements.get(instanceId)?.rotation : undefined,
      pivotOffset: placements.get(instanceId)?.rotation?.angle && !placements.get(instanceId)?.frameUnknown ? pivotFrameOffset(model) : undefined,
      locked: placements.get(instanceId)?.locked ?? false })) };
}

/** The point `entry` turns about, measured from where `model` stands now. Throws when it could not be drawn. */
export function pivotFrom(entry: PlacementManifestEntry, model: PlacementSource | undefined): Translation {
  const { angle, pivot } = entry.rotation ?? ZERO_ROTATION, now = pivotFrameOffset(model), saved = entry.pivotOffset;
  if (angle === 0 || !now || !saved || equalTranslation(saved, now)) return pivot;
  const moved = addTranslation(pivot, subtractTranslation(saved, now));
  assertRenderableTranslation(moved);
  return moved;
}

/** Unambiguous fingerprint matching only. Duplicate sources need explicit instance
 * bindings, never a filename match or an ordinal that can shift after removal. */
export class PlacementManifestTargetError extends Error {
  constructor(readonly reason: 'unknown-target' | 'wrong-target' | 'conflict' | 'rotation', message: string) { super(message); }
}
export function resolvePlacementManifest(
  manifest: PlacementManifest, loaded: ReadonlyMap<string, PlacementSource>, frameKey: string,
  bindings: ReadonlyMap<string, string> = new Map(),
): Map<string, ModelPlacement> {
  if (manifest.frameKey !== frameKey) throw new PlacementManifestTargetError('wrong-target', 'The placement coordinate frame differs from this workspace.');
  const result = new Map<string, ModelPlacement>();
  for (const entry of manifest.models) {
    const explicit = bindings.get(entry.instanceId);
    const candidates = explicit ? [[explicit, loaded.get(explicit)] as const].filter(([, model]) => model !== undefined)
      : [...loaded].filter(([id, model]) => entry.sourceContentHash
        ? model.sourceContentHash === entry.sourceContentHash : id === entry.instanceId);
    const savedCopies = manifest.models.filter((item) => item.sourceContentHash === entry.sourceContentHash).length;
    if (candidates.length !== 1 || (!explicit && entry.sourceContentHash !== null && savedCopies > 1)) {
      throw new PlacementManifestTargetError(candidates.length === 0 ? 'unknown-target' : 'conflict', 'A source is missing or ambiguous. Bind each saved model instance to a loaded model.');
    }
    const [id, model] = candidates[0];
    if (entry.sourceContentHash !== null && model?.sourceContentHash !== entry.sourceContentHash) {
      throw new PlacementManifestTargetError('wrong-target', 'A bound model has different source contents.');
    }
    if (result.has(id)) throw new PlacementManifestTargetError('conflict', 'Two saved placements cannot target the same model instance.');
    const rotation = entry.rotation ?? ZERO_ROTATION;
    const pivot = pivotFrom(entry, model);
    result.set(id, { translation: [...entry.translation],
      rotation: { angle: rotation.angle, pivot: [...pivot] }, locked: entry.locked });
  }
  return result;
}
