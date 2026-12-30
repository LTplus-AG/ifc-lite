/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileMeta, UnboundedTilePayload } from './tile-codec.js';
import { DEFAULT_MIN_DEMAND_SSE, pictureWeight, type DemandLens } from './unbounded-demand-scheduler.js';

type Point = readonly [number, number, number];
export interface DemandView { eye: Point; height: number; forward?: Point; lens?: DemandLens }

/** The tiles in the picture that are large enough there to be worth loading. */
function tilesInPicture(tiles: readonly UnboundedTileMeta[], { eye, height, forward, lens }: DemandView): UnboundedTileMeta[] {
  const length = forward ? Math.hypot(...forward) : 0;
  const ahead = forward && length > 1e-6 ? forward.map(v => v / length) as [number, number, number] : undefined;
  const weight = ahead && pictureWeight(ahead, lens);
  return tiles.filter(({ min, max }) => {
    const [x, y, z] = [0, 1, 2].map(i => (min[i]! + max[i]!) / 2 - eye[i]!) as [number, number, number];
    const radius = Math.max(2, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2), distance = Math.max(1, Math.hypot(x, y, z));
    if (radius / distance * height < DEFAULT_MIN_DEMAND_SSE) return false;
    if (weight) return weight(x, y, z, distance, radius) === 1;
    // Without a picture only the direction tells.
    return !ahead || x * ahead[0] + y * ahead[1] + z * ahead[2] > -radius;
  });
}

/** Tells whether parts of the picture stay out because there is no room for them (#14618). */
export class MissingTiles {
  private inPicture?: readonly UnboundedTileMeta[];
  private missing?: boolean;
  private readonly refused = new Map<number, UnboundedTileMeta>();
  private refusedInPicture?: readonly UnboundedTileMeta[];

  constructor(private readonly onChange?: (missing: boolean) => void) {}

  /** The view moved, or a tile got its place. */
  viewChanged(): void { this.inPicture = this.refusedInPicture = undefined; }

  /** A suppressed tile can have a tiny placement box even when its mesh spans a city.
   * Keep the refused mesh's extent separately so it never changes demand or joins
   * the two boxes across an empty gap. Do not retain the mesh or its buffers. */
  noRoom(tile: UnboundedTileMeta, { boundsMin, boundsMax }: UnboundedTilePayload): void {
    if (!this.onChange || !tile.suppressHlod) return;
    if (!boundsMin.every((v, i) => Number.isFinite(v) && Number.isFinite(boundsMax[i]) && v <= boundsMax[i]!)) return;
    this.refused.set(tile.tileId, { ...tile, min: [...boundsMin], max: [...boundsMax] });
    this.refusedInPicture = undefined;
  }

  /** An upload, a different failure, or a split supersedes this refusal. */
  forget(id: number): void {
    if (this.refused.delete(id)) this.refusedInPicture = undefined;
  }

  /** `atRest`: nothing is being loaded any more. Until then parts are only on their way, so the answer can change to no, but not to yes. */
  judge(view: DemandView | undefined, tiles: readonly UnboundedTileMeta[], atRest: boolean, hasNoRoom: (tile: UnboundedTileMeta) => boolean): void {
    if (!this.onChange || !view || (!atRest && !this.missing)) return;
    this.inPicture ??= tilesInPicture(tiles, view);
    this.refusedInPicture ??= tilesInPicture([...this.refused.values()], view);
    const missing = this.inPicture.some(hasNoRoom) || this.refusedInPicture.some(hasNoRoom);
    if (missing === this.missing || (missing && !atRest)) return;
    this.missing = missing;
    this.onChange(missing);
  }
}
