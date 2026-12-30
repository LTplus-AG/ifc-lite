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
  private readonly measured = new Map<number, UnboundedTileMeta>();
  private measuredInPicture?: readonly UnboundedTileMeta[];

  constructor(private readonly onChange?: (missing: boolean) => void) {}

  /** The view moved, or a tile got its place. */
  viewChanged(): void { this.inPicture = this.measuredInPicture = undefined; }

  /** A successful upload can be evicted after its tiny scan box has left demand.
   * Keep only its measured extent, separate from the scan box and camera ranking.
   * Explicit room refusals use the same picture test. */
  remember(tile: UnboundedTileMeta, { boundsMin, boundsMax }: UnboundedTilePayload): void {
    if (!tile.suppressHlod) return;
    this.forget(tile.tileId);
    if (!boundsMin.every((v, i) => Number.isFinite(v) && Number.isFinite(boundsMax[i]) && v <= boundsMax[i]!)) return;
    this.measured.set(tile.tileId, { ...tile, min: [...boundsMin], max: [...boundsMax] });
    this.measuredInPicture = undefined;
  }

  /** A split, unreadable tile or loss unrelated to room invalidates the evidence. */
  forget(id: number): void {
    if (this.measured.delete(id)) this.measuredInPicture = undefined;
  }

  visibleMeshes(view?: DemandView): readonly UnboundedTileMeta[] {
    if (!view) return [];
    return this.measuredInPicture ??= tilesInPicture([...this.measured.values()], view);
  }

  /** `atRest`: nothing is being loaded any more. Until then parts are only on their way, so the answer can change to no, but not to yes. */
  judge(
    view: DemandView | undefined, tiles: readonly UnboundedTileMeta[], atRest: boolean,
    missingRoot: (tile: UnboundedTileMeta) => boolean, missingPart: (tile: UnboundedTileMeta) => boolean,
  ): void {
    if (!this.onChange || !view || (!atRest && !this.missing)) return;
    this.inPicture ??= tilesInPicture(tiles, view);
    // A measured leaf can share its id with the root. Its bounds say nothing about missing siblings.
    const missing = this.inPicture.some(missingRoot) || this.visibleMeshes(view).some(missingPart);
    if (missing === this.missing || (missing && !atRest)) return;
    this.missing = missing;
    this.onChange(missing);
  }
}
