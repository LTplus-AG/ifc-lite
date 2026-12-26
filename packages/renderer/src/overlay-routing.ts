/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Routing predicates for the opaque/transparent pipeline split.
 *
 * Lens / Pset colour overrides are painted in the base pass from the
 * per-entity colour table (#6076, entity-color-table.ts), and only on
 * depth-writing opaque draws — the rule the retired equal-depth overlay pass
 * imposed, kept so the composite is unchanged. A colour override on an
 * entity whose base draw is transparent (IfcSpace, IfcOpeningElement,
 * glass, …) would therefore never show.
 *
 * To fix that, the renderer promotes the base draw of overridden entities
 * to the opaque pipeline, where the table paints it. To avoid turning
 * non-overridden batchmates opaque, batches
 * with mixed override membership are split into a "promoted" sub-batch
 * (all overridden) and a "remaining" sub-batch (all not), each routed
 * through its appropriate pipeline.
 *
 * An entity the user faded (`transparencyOverrides`, #13179) is never
 * promoted: it stays transparent and its draw paints the colour with the fade kept.
 *
 * These helpers express the routing decision as pure functions so they
 * can be unit-tested without a GPU device. See issue #677.
 */

import { OVERRIDE_PROMOTION_MIN_ALPHA } from './entity-color-table.js';
import type { XRayAlpha } from './xray-alpha.js';

export type RGBAOverrideMap = ReadonlyMap<number, readonly [number, number, number, number]>;

export const OPAQUE_ALPHA_CUTOFF = 0.99;

/**
 * Whether a colour override is deliberate: alpha at or above the ghost tier
 * (`OVERRIDE_PROMOTION_MIN_ALPHA`). Its entity draws solid in the override
 * colour, under X-Ray too, on flat and instanced geometry alike (#13209); only
 * a user fade (`transparencyOverrides`) makes it translucent.
 */
export function isDeliberateOverride(override: readonly [number, number, number, number] | null | undefined): boolean {
  return override != null && override[3] >= OVERRIDE_PROMOTION_MIN_ALPHA;
}

/**
 * Alpha applied to everything outside an X-Ray context set (`ghostExceptIds`).
 *
 * Exported because the Cesium world view has to reach the SAME verdict this
 * renderer does: it draws the model through its own glTF pipeline, so it bakes
 * the ghost alpha into the exported material rather than inheriting this
 * pass (#2591). A second literal in the viewer would be a second definition of
 * "how ghosted looks", and the two would drift the way the hide/isolate rule
 * did (#2578).
 */
export const DEFAULT_GHOST_ALPHA = 0.12;

/**
 * Decide whether a mesh should render through the transparent pipeline.
 *
 * @param alpha          Resolved alpha for the mesh (post `transparencyOverrides`).
 * @param transparency   Optional PBR transparency (IfcSurfaceStyleRendering).
 * @param expressId      The mesh's expressId, used to consult `colorOverrides`.
 * @param colorOverrides Active lens / Pset override map, or null when none.
 *
 * @returns `true` if the mesh should route to the transparent pipeline.
 *          `false` means route to the opaque pipeline (writes depth).
 */
export function shouldRouteMeshTransparent(
  alpha: number,
  transparency: number,
  expressId: number,
  colorOverrides: RGBAOverrideMap | null,
  userFaded?: (expressId: number) => boolean,
): boolean {
  const nativelyTransparent = alpha < OPAQUE_ALPHA_CUTOFF || transparency > 0.01;
  if (!nativelyTransparent) return false;
  // The user asked to see through it (#13179): never promote it back to opaque.
  if (userFaded?.(expressId)) return true;
  // Lens / Pset override above the ghost threshold → promote to opaque,
  // where the colour table paints it (#6076).
  return !isDeliberateOverride(colorOverrides?.get(expressId));
}

/**
 * Decide whether a batch (or sub-batch) should render through the transparent
 * pipeline. A batch is promoted to opaque **only when every id in it** carries
 * a deliberate override — i.e. when promotion can't make any unrelated
 * batchmate opaque. Mixed batches must be split upstream via
 * {@link mixedPromotion}; the renderer calls this helper on each draw.
 *
 * @param alpha          Resolved batch alpha (post `transparencyOverrides`).
 * @param expressIds     The (sub-)batch's expressIds.
 * @param colorOverrides Active lens / Pset override map, or null when none.
 * @param userFaded      Whether the user faded an id (#13179). A batch holding
 *                       one stays transparent; its draw paints with the fade kept.
 * @param known          Promotion already computed for these exact ids this epoch.
 */
export function shouldRouteBatchTransparent(
  alpha: number,
  expressIds: ReadonlyArray<number>,
  colorOverrides: RGBAOverrideMap | null,
  userFaded?: (expressId: number) => boolean,
  known?: Promotion,
): boolean {
  if (alpha >= OPAQUE_ALPHA_CUTOFF) return false;
  if (colorOverrides == null || colorOverrides.size === 0 || expressIds.length === 0) {
    return true;
  }
  if (known !== undefined) return known !== 'all';
  // Promote ONLY when every id carries a deliberate override. Mixed batches
  // must be split upstream — promoting them whole would turn non-overridden
  // batchmates opaque (regression flagged on PR #682).
  for (const eid of expressIds) {
    if (userFaded?.(eid) || !isDeliberateOverride(colorOverrides.get(eid))) return true;
  }
  return false;
}

type PromotionSplit = { promoted: Set<number>; remaining: Set<number> };
type Promotion = 'none' | 'all' | PromotionSplit;
type BatchIds = readonly number[] | Set<number>;

/**
 * Until the first change of membership, the entire prefix belongs to one
 * side. Replay just those ids into that side on a split, without repeating
 * the override or fade lookups. Arbitrary iterators may be single-use, so
 * the standalone helper still collects those eagerly.
 */
function partition(
  ids: Iterable<number>,
  overrides: RGBAOverrideMap,
  userFaded?: (id: number) => boolean,
): Promotion {
  let split: PromotionSplit | undefined;
  if (!Array.isArray(ids) && !(ids instanceof Set)) {
    split = { promoted: new Set(), remaining: new Set() };
  }
  let first = false;
  let count = 0;
  for (const id of ids) {
    const promote = isDeliberateOverride(overrides.get(id)) && !userFaded?.(id);
    if (count === 0) first = promote;
    if (!split && promote !== first) {
      split = { promoted: new Set(), remaining: new Set() };
      const prefix = first ? split.promoted : split.remaining;
      let i = 0;
      for (const previous of ids) {
        if (i++ === count) break;
        prefix.add(previous);
      }
    }
    if (split) (promote ? split.promoted : split.remaining).add(id);
    count++;
  }
  if (split) return split.promoted.size === 0 ? 'none' : split;
  return first ? 'all' : 'none';
}

/**
 * The frame loop owns immutable override and fade snapshots. Its XRayAlpha
 * instance changes with the partial-batch epoch (renderer-frame-visibility.ts).
 * Never infer immutability from a ReadonlyMap passed to the standalone helpers.
 * Visible and alpha-group sets are snapshots too. Primary arrays can grow
 * or change at constant length on compact pages, hence the entry revision.
 */
export class PromotionCache {
  private static readonly epochs = new WeakMap<XRayAlpha, PromotionCache>();
  private readonly entries = new WeakMap<BatchIds, { size: number; revision?: number; result: Promotion }>();

  private constructor(private readonly overrides: RGBAOverrideMap) {}

  static forFrame(xray: XRayAlpha, overrides: RGBAOverrideMap | null): PromotionCache | undefined {
    if (!overrides?.size) return undefined;
    let cache = this.epochs.get(xray);
    if (cache?.overrides !== overrides) {
      cache = new PromotionCache(overrides);
      this.epochs.set(xray, cache);
    }
    return cache;
  }

  get(ids: BatchIds, revision?: number): Promotion | undefined {
    const entry = this.entries.get(ids);
    const size = ids instanceof Set ? ids.size : ids.length;
    return entry && entry.size === size && entry.revision === revision ? entry.result : undefined;
  }

  set(ids: BatchIds, result: Promotion, revision?: number): void {
    const size = ids instanceof Set ? ids.size : ids.length;
    this.entries.set(ids, { size, revision, result });
  }
}

/** Only a mixed batch needs new draw slots. Cached sets are borrowed read-only. */
export function mixedPromotion(
  ids: BatchIds,
  overrides: RGBAOverrideMap | null,
  isTransparent: boolean,
  userFaded?: (id: number) => boolean,
  cache?: PromotionCache,
  revision?: number,
): PromotionSplit | null {
  if (!isTransparent || !overrides?.size) return null;
  let result = cache?.get(ids, revision);
  if (result === undefined) {
    result = partition(ids, overrides, userFaded);
    cache?.set(ids, result, revision);
  }
  return typeof result === 'string' ? null : result;
}

/**
 * Partition a visible-id set into the subset that needs opaque-pipeline
 * promotion (deliberate colour overrides, alpha ≥ 0.2) and the rest.
 *
 * Unlike the frame loop, callers here want the sets even for full promotion.
 * Returns null when no id is promoted.
 */
export function splitVisibleIdsByPromotion(
  visibleIds: Iterable<number>,
  colorOverrides: RGBAOverrideMap | null,
  userFaded?: (expressId: number) => boolean,
): PromotionSplit | null {
  if (colorOverrides == null || colorOverrides.size === 0) return null;
  const result = partition(visibleIds, colorOverrides, userFaded);
  if (result === 'none') return null;
  if (result === 'all') return { promoted: new Set(visibleIds), remaining: new Set() };
  return result;
}
