/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where the stored shapes of a model stand now (#14895). `BackingReader` applies this to everything it gives out, so no
 * reader has to know at which storey lift a shape was stored or how far the scene moved it since.
 *
 * Released flat shapes have two heights after Exploded was switched. The scene cannot move them any more, so they stay
 * drawn where they are until the model is uploaded again. A shape in memory would have moved:
 * - `'current'`: as a shape in memory would stand now. For exports, drawings and clash detection.
 * - `'drawn'`: as the shape is on screen. For picking and measuring, which start from a point on screen.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { bringToLevel, copyLiftedPositions, missingLift } from '@/lib/held-lift';
import { sceneLevelY } from '@/lib/level-arrival';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { peekViewerStore } from '@/store/viewerStoreHandle';
import type { Move } from './moved-shapes';

export type LevelY = ReadonlyMap<number, number>;
export type StoredHeight = 'current' | 'drawn';

/** One record per model, shared by all its stored generations. */
export interface StoredPlacement {
  /** How far instances stand from where they were stored. Change it only through {@link trackShapeMoves}. */
  readonly instanceMoves: Map<number, Move>;
  /** Elements whose stored instances the scene dropped. Change it only through {@link trackShapeMoves}. */
  readonly removedInstances: Set<number>;
  /** Raised with every change of `instanceMoves` or `removedInstances`. */
  revision: number;
  /** The lifts at which the released flat shapes were last uploaded. Null while nothing is released. Change it only below. */
  readonly uploaded: { level: LevelY | null };
  /** The model's flat meshes. The scene still moves those that are in memory. */
  readonly members: () => readonly MeshData[];
}

export const newPlacement = (members: () => readonly MeshData[]): StoredPlacement =>
  ({ instanceMoves: new Map(), removedInstances: new Set(), revision: 0, uploaded: { level: null }, members });

const NO_LEVEL: LevelY = new Map();
const sameLevel = (a: LevelY, b: LevelY) => a.size === b.size && [...a].every(([id, y]) => b.get(id) === y);

/** The answer for these three objects. They lead to the parsed files, so they are held weakly: closed models must go. */
let known: { of: readonly (WeakRef<object> | null)[]; level: LevelY } | undefined;
/** Raised whenever `currentLevel` gives another map: after a switch there and back it gives the first one again. */
let levelChanges = 0;
/**
 * The lifts the scene holds now. The same map as long as no lift changes, so it can be compared by identity. That needs
 * offsets that are never changed in place: only `useLevelDisplayEffect` makes them, and it installs a new map each time.
 */
export function currentLevel(): LevelY {
  const state = peekViewerStore()?.getState();
  if (!state) return NO_LEVEL;
  const { models, appliedEntityLevelOffsets, levelOffsetsBeforePending } = state;
  const from = [models, appliedEntityLevelOffsets, levelOffsetsBeforePending];
  if (known?.of.every((ref, i) => (ref ? ref.deref() : null) === from[i])) return known.level;
  const level = appliedEntityLevelOffsets.size === 0 && !levelOffsetsBeforePending?.size ? NO_LEVEL : sceneLevelY(state);
  const same = known && sameLevel(known.level, level);
  if (!same) levelChanges++;
  known = { of: from.map((value) => value && new WeakRef<object>(value)), level: same ? known!.level : level };
  return known.level;
}

const drawn = new WeakMap<StoredPlacement, { from: unknown[]; level: LevelY }>();
/** The lifts on screen: released flat shapes where they were last uploaded, the others where the scene has moved them. */
function drawnLevelOf(placement: StoredPlacement): LevelY {
  const now = currentLevel(), drawnLevel = placement.uploaded.level;
  if (!drawnLevel || drawnLevel === now) return now;
  const members = placement.members(), from = [now, drawnLevel, members, members.length], made = drawn.get(placement);
  if (made?.from.every((value, i) => value === from[i])) return made.level;
  const level = new Map(drawnLevel);
  for (const mesh of members) if (!isReleasedMesh(mesh)) level.set(mesh.expressId, now.get(mesh.expressId) ?? 0);
  drawn.set(placement, { from, level });
  return level;
}

export const levelAt = (placement: StoredPlacement, height: StoredHeight): LevelY =>
  (height === 'drawn' ? drawnLevelOf(placement) : currentLevel());

/** All flat shapes of the model are released: from now on they stay on screen where they are. */
export function noteReleased(placement: StoredPlacement): void {
  placement.uploaded.level = currentLevel();
}

/** The released `meshes` were uploaded again, at `level`. */
export function noteUploaded(placement: StoredPlacement, meshes: Iterable<MeshData>, level: LevelY): void {
  const uploaded = new Map(placement.uploaded.level);
  for (const { expressId } of meshes) {
    const y = level.get(expressId);
    if (y) uploaded.set(expressId, y); else uploaded.delete(expressId);
  }
  placement.uploaded.level = uploaded;
}

/** Asks whether the shapes of these models still stand where they stood when this was called. */
export function stillInPlace(placements: Iterable<StoredPlacement | undefined>, height: StoredHeight): () => boolean {
  const before = [...placements].filter((placement) => placement !== undefined)
    .map((placement) => ({ placement, revision: placement.revision, level: levelAt(placement, height), changes: levelChanges }));
  return () => before.every(({ placement, revision, level, changes }) =>
    placement.revision === revision && levelAt(placement, height) === level && levelChanges === changes);
}

/** `meshes` at `level`. The ones that stand elsewhere are copied, as others may be reading them. */
export function atLevel(meshes: MeshData[], level: LevelY): MeshData[] {
  if (meshes.every((mesh) => missingLift(mesh, level) === 0)) return meshes;
  return meshes.map((mesh) => {
    if (missingLift(mesh, level) === 0) return mesh;
    const placed = { ...mesh, positions: copyLiftedPositions(mesh.positions) };
    bringToLevel([placed], level);
    return placed;
  });
}
