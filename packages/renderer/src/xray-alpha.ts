/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * X-Ray alpha resolution: per ENTITY, and the batch partition that makes a
 * per-entity alpha reachable on the batched draw path.
 *
 * `RenderOptions.transparencyOverrides` is a `Map<expressId, alpha>` and
 * `ghostExceptIds` is a `Set<expressId>` — both name entities. Flat geometry,
 * though, is drawn as merged colour batches with ONE uniform alpha per draw,
 * and an opacity decides the pipeline, not just the shading. Fading one
 * entity therefore used to fade every batchmate that happened to share its
 * colour (#4129): the caller's X-Ray set held one id and the screen showed a
 * group, so everything keyed on that set (picking, counts, exports) disagreed
 * with what the user saw.
 *
 * The fix reuses the machinery that already draws a SUBSET of a batch — the
 * cached partial sub-batches built for hide/isolate and for colour-override
 * promotion. A batch whose entities resolve to more than one alpha is
 * partitioned into one sub-batch per distinct alpha, each drawn with its own
 * uniform.
 *
 * A batch that cannot be partitioned (a model reopened from its stored copy or
 * with its CPU geometry released, a colour-merged piece: see
 * `Scene.canPartitionBatch`) is drawn whole once per group instead, and the GPU
 * keeps the group's entities (`entity-layers.ts`, #14772). Only past
 * {@link MAX_ALPHA_GROUPS_PER_BATCH}, or while the GPU table for that is not
 * ready, is a mixed batch drawn once at {@link XRayAlpha.forBatch}, the minimum
 * alpha across its non-selected ids: a fade that is too wide, never geometry
 * that goes missing.
 */

import type { RenderOptions } from './types.js';
import { DEFAULT_GHOST_ALPHA, OPAQUE_ALPHA_CUTOFF } from './overlay-routing.js';
import { batchEntities, batchEntryStamp } from './batch-entities.js';

/** The part of a batch (or sub-batch) alpha resolution reads. */
export interface AlphaBatchLike {
  expressIds: readonly number[];
  laneIds?: readonly number[];
  entryRevision?: number;
  color: readonly [number, number, number, number];
}

/** One sub-batch's worth of entities: every id here resolves to `alpha`. */
export interface AlphaGroup {
  alpha: number;
  ids: Set<number>;
}

/**
 * Cap on the number of distinct alphas one batch is split into. Each group
 * costs a cached GPU sub-batch (its own vertex + index buffers), so a caller
 * that hands out many distinct alphas across one colour batch would multiply
 * that batch's VRAM. Past the cap the batch falls back to the whole-batch
 * minimum alpha — wider than asked for, but bounded.
 *
 * Two is the shape every real X-Ray state produces (the faded ids, and the
 * rest), so the cap is generous headroom rather than a routine limit.
 */
export const MAX_ALPHA_GROUPS_PER_BATCH = 8;

/** Alphas within 1/1000 of each other share a group (the batch colour key uses
 *  the same quantization, so this is the finest distinction a batch can carry). */
const ALPHA_KEY_SCALE = 1000;

/**
 * Cache-key suffix marking a partial sub-batch slot owned by the alpha split.
 *
 * Single-sourced because two sides have to agree on it and they live in
 * different files: the render loop MINTS these keys, and `Scene` matches them
 * to retire the slots an X-Ray edit orphaned. A literal in each place would let
 * the retire sweep silently stop recognising the slots it exists to free.
 */
export function alphaSlotSuffix(groupIndex: number): string {
  return `:x${groupIndex}`;
}

/** Matches a `sourceBatchKey` that carries an {@link alphaSlotSuffix}. The
 *  suffix is not always final — the promotion split appends `:promoted` /
 *  `:remaining` after it — so this looks for the segment, not the tail. */
export const ALPHA_SLOT_KEY = /:x\d+(?::|$)/;

/**
 * X-Ray state: a snapshot of the caller's `transparencyOverrides` /
 * `ghostExceptIds` plus the resolution rules that read them. The renderer keeps
 * one across frames until `XRayEpochTracker` reports a change, so the per-batch
 * results below are paid once per X-Ray edit, not once per frame.
 *
 * Snapshotting matters: the renderer classifies a batch (opaque vs transparent
 * pipeline) and writes its uniform at two different points in the frame, and a
 * caller mutating its map in between would desync the two. The sets are copied
 * too, because a kept resolution outlives the frame whose sets it was given,
 * and `XRayEpochTracker` only watches the sets passed since.
 */
export class XRayAlpha {
  /** False when no override and no ghost set is active — every resolver is then
   *  an identity on the fallback and the caller can skip the machinery. */
  readonly active: boolean;
  private readonly overrides: Map<number, number> | null;
  private readonly ghostExcept: ReadonlySet<number> | null;
  private readonly ghostAlpha: number;
  private readonly selected: ReadonlySet<number>;
  /** Whether a `transparencyOverrides` entry fades this unselected entity (#13179);
   *  undefined when there are no overrides, so callers skip the per-id test. */
  readonly fades: ((expressId: number) => boolean) | undefined;
  // Resolved-per-batch results. Classification and the uniform write both need
  // them each frame, and recomputing would walk every id twice per batch.
  // Each answer carries the id count it was computed for: a compact page (compact-store.ts) is one
  // batch object that gains ids while a model streams, and a later id may resolve differently.
  private readonly batchCache = new WeakMap<object, { alpha: number; groups: AlphaGroup[] | null; count: number }>();
  private readonly ghostCache = new WeakMap<object, { ghost: boolean; count: number }>();
  private readonly fadeCache = new WeakMap<object, { fade: boolean; count: number }>();

  constructor(options: RenderOptions, selectedExpressIds: ReadonlySet<number>) {
    const src = options.transparencyOverrides;
    this.overrides = src != null && src.size > 0 ? new Map(src) : null;
    this.ghostExcept = options.ghostExceptIds != null ? new Set(options.ghostExceptIds) : null;
    this.ghostAlpha = options.ghostAlpha ?? DEFAULT_GHOST_ALPHA;
    this.selected = new Set(selectedExpressIds);
    this.active = this.overrides != null || this.ghostExcept != null;
    const overrides = this.overrides;
    const selected = this.selected;
    this.fades = overrides == null ? undefined : (id) => {
      const a = overrides.get(id);
      return a !== undefined && a < OPAQUE_ALPHA_CUTOFF && !selected.has(id);
    };
  }

  /**
   * Resolved alpha for one entity. Selected entities are exempt at every site:
   * the highlight pass repaints them last, and exempting here keeps
   * classification and the uniform write from disagreeing about them.
   */
  forEntity(expressId: number, fallback: number): number {
    if (!this.active) return fallback;
    if (this.selected.has(expressId)) return fallback;
    const a = this.overrides?.get(expressId);
    if (a !== undefined) return a;
    if (this.ghostExcept != null && !this.ghostExcept.has(expressId)) return this.ghostAlpha;
    return fallback;
  }

  /**
   * Alpha for a batch drawn WHOLE: the minimum override alpha across its
   * non-selected ids, or `fallback` when no id in it carries one. Correct on
   * its own for a homogeneous (sub-)batch, and the last resort for a mixed one.
   */
  forBatch(batch: AlphaBatchLike, fallback: number): number {
    if (!this.active) return fallback;
    return this.resolve(batch, fallback).alpha;
  }

  /**
   * Whether every id in the batch is an X-Ray context ghost: outside
   * `ghostExceptIds`, not selected and not overridden. Such a batch draws with
   * the ghost fragment stage (ghost.wgsl.ts). Independent of the fallback
   * alpha, so it caches apart from {@link resolve}.
   */
  isGhostBatch(batch: AlphaBatchLike): boolean {
    if (this.ghostExcept == null) return false;
    const cached = this.ghostCache.get(batch);
    if (cached !== undefined && cached.count === batchEntryStamp(batch)) return cached.ghost;
    let ghost = batch.expressIds.length > 0;
    {
      for (const eid of batchEntities(batch)) {
        if (this.ghostExcept.has(eid) || this.selected.has(eid) || this.overrides?.has(eid)) {
          ghost = false;
          break;
        }
      }
    }
    this.ghostCache.set(batch, { ghost, count: batchEntryStamp(batch) });
    return ghost;
  }

  /** Whether any id in the batch is user-faded ({@link fades}). Cached per X-Ray epoch like {@link isGhostBatch}. */
  holdsFade(batch: AlphaBatchLike): boolean {
    const fades = this.fades;
    if (fades === undefined) return false;
    const cached = this.fadeCache.get(batch);
    if (cached !== undefined && cached.count === batchEntryStamp(batch)) return cached.fade;
    const fade = batchEntities(batch).some(fades);
    this.fadeCache.set(batch, { fade, count: batchEntryStamp(batch) });
    return fade;
  }

  /**
   * The per-alpha partition of a batch, or `null` when it needs none — every
   * id resolves to the same alpha, or the distinct count exceeded
   * {@link MAX_ALPHA_GROUPS_PER_BATCH}. Groups come back in a deterministic
   * order (ascending alpha) so a group keeps the same sub-batch cache slot
   * across frames while its content is unchanged.
   */
  groupsForBatch(batch: AlphaBatchLike, fallback: number): AlphaGroup[] | null {
    if (!this.active) return null;
    return this.resolve(batch, fallback).groups;
  }

  /**
   * Same partition over an arbitrary id subset — the visible subset of a
   * partially hidden batch, which is not the batch's own id list.
   */
  groupsForIds(ids: Iterable<number>, fallback: number): AlphaGroup[] | null {
    if (!this.active) return null;
    return partitionByAlpha(ids, (id) => this.forEntity(id, fallback));
  }

  private resolve(batch: AlphaBatchLike, fallback: number): { alpha: number; groups: AlphaGroup[] | null } {
    const cached = this.batchCache.get(batch);
    if (cached !== undefined && cached.count === batchEntryStamp(batch)) return cached;
    // ONE walk for both answers, and no allocation at all for the common case
    // (a batch that resolves to a single alpha — e.g. every fully-ghosted batch
    // on the model, every frame X-Ray is on). The group Sets are built by a
    // second walk below, paid only by the batches that are genuinely mixed.
    //
    // The minimum is taken over ids that actually carry an override: an id with
    // no entry contributes nothing, so a batch of untouched entities keeps its
    // native (possibly translucent) colour alpha rather than being clamped.
    // That is `forEntity`'s rule with the "was it overridden" bit kept, which is
    // why the resolution is spelled out again here instead of calling it.
    let min = Infinity;
    let firstKey = 0;
    let haveFirstKey = false;
    let extraKeys: number[] | null = null;
    for (const eid of batchEntities(batch)) { // secondary lane ids fade too (#10653)
      let alpha = fallback;
      if (!this.selected.has(eid)) {
        const o = this.overrides?.get(eid);
        if (o !== undefined) {
          alpha = o;
          if (o < min) min = o;
        } else if (this.ghostExcept != null && !this.ghostExcept.has(eid)) {
          alpha = this.ghostAlpha;
          if (this.ghostAlpha < min) min = this.ghostAlpha;
        }
      }
      const key = Math.round(alpha * ALPHA_KEY_SCALE);
      if (!haveFirstKey) {
        firstKey = key;
        haveFirstKey = true;
      } else if (key !== firstKey) {
        // Stop collecting past the cap: we already know the batch is over it,
        // and an unbounded array here would make the linear scan quadratic.
        if (extraKeys === null) extraKeys = [key];
        else if (extraKeys.length < MAX_ALPHA_GROUPS_PER_BATCH && !extraKeys.includes(key)) extraKeys.push(key);
      }
    }
    const mixed = extraKeys !== null && extraKeys.length < MAX_ALPHA_GROUPS_PER_BATCH;
    const resolved = {
      alpha: min === Infinity ? fallback : min,
      groups: mixed ? partitionByAlpha(batch.expressIds, (id) => this.forEntity(id, fallback)) : null,
      count: batchEntryStamp(batch),
    };
    this.batchCache.set(batch, resolved);
    return resolved;
  }
}

/**
 * Group ids by resolved alpha. Returns `null` when there is nothing to gain —
 * fewer than two distinct alphas — or when the distinct count would exceed
 * {@link MAX_ALPHA_GROUPS_PER_BATCH}.
 */
function partitionByAlpha(
  ids: Iterable<number>,
  alphaOf: (expressId: number) => number,
): AlphaGroup[] | null {
  const byKey = new Map<number, AlphaGroup>();
  for (const id of ids) {
    const alpha = alphaOf(id);
    const key = Math.round(alpha * ALPHA_KEY_SCALE);
    const group = byKey.get(key);
    if (group) {
      group.ids.add(id);
      // Quantization can put two alphas a hair apart in one group; draw the
      // more transparent of them so an X-Ray request is never under-applied.
      if (alpha < group.alpha) group.alpha = alpha;
    } else {
      if (byKey.size >= MAX_ALPHA_GROUPS_PER_BATCH) return null;
      byKey.set(key, { alpha, ids: new Set([id]) });
    }
  }
  if (byKey.size < 2) return null;
  return [...byKey.values()].sort((a, b) => a.alpha - b.alpha);
}

/**
 * Content-based change tracking for the X-Ray sets, mirroring
 * `VisibilityEpochTracker`: the partial sub-batch cache keys on an epoch, so
 * the epoch has to bump EXACTLY when the effective X-Ray state changes.
 * Callers pass a fresh `Map`/`Set` every frame (zustand rebuilds them) or
 * mutate one in place, so only a content comparison gets both right.
 */
export class XRayEpochTracker {
  private version = 0;
  private overrides: Map<number, number> | null = null;
  private ghostExcept: Set<number> | null = null;
  private ghostAlpha = DEFAULT_GHOST_ALPHA;
  private selected: Set<number> = new Set();
  private selectionVersion: number | undefined;
  /** Selected ids that carry an override: the only part of the selection an
   *  override-only state (no ghost set) depends on. */
  private selectedOverridden: Set<number> | null = null;

  /**
   * @param selectedExpressIds Selection exempts an entity from fading, so it
   * decides group MEMBERSHIP and belongs in this epoch. It only counts while
   * X-Ray is active: outside that it changes no subset, and bumping on every
   * click would rebuild the hide/isolate sub-batches for nothing. The snapshot
   * is still refreshed, so activating X-Ray later compares against the truth.
   * With overrides but no ghost set, only selected ids that carry an override
   * matter, so a click elsewhere bumps nothing (#13179: an override can stay on
   * for a whole session).
   * @param selectionVersion A number that changes exactly when the content of
   * `selectedExpressIds` does (`SelectionSnapshot.getVersion`). Given, it stands
   * in for the content comparison, which costs a lookup per selected id on
   * every frame (#9835). A caller passes it on every call or on none.
   */
  update(options: RenderOptions, selectedExpressIds: ReadonlySet<number> = EMPTY_SELECTION, selectionVersion?: number): number {
    const src = options.transparencyOverrides;
    const live = src != null && src.size > 0 ? src : null;
    const ghost = options.ghostExceptIds ?? null;
    const alpha = options.ghostAlpha ?? DEFAULT_GHOST_ALPHA;
    const selectionChanged = selectionVersion !== undefined
      ? selectionVersion !== this.selectionVersion
      : !setContentEquals(selectedExpressIds, this.selected);
    let selectedOverridden: Set<number> | null = null;
    if (live != null) {
      for (const id of live.keys()) {
        if (selectedExpressIds.has(id)) (selectedOverridden ??= new Set()).add(id);
      }
    }
    const changed =
      !alphaMapEquals(live, this.overrides) ||
      !setContentEquals(ghost, this.ghostExcept) ||
      alpha !== this.ghostAlpha ||
      (ghost != null && selectionChanged) ||
      !setContentEquals(selectedOverridden, this.selectedOverridden);
    if (selectionVersion !== undefined) this.selectionVersion = selectionVersion;
    else if (selectionChanged) this.selected = new Set(selectedExpressIds);
    this.selectedOverridden = selectedOverridden;
    if (changed) {
      this.version++;
      this.overrides = live ? new Map(live) : null;
      this.ghostExcept = ghost ? new Set(ghost) : null;
      this.ghostAlpha = alpha;
    }
    return this.version;
  }

  getVersion(): number {
    return this.version;
  }

  /** Clear cached X-Ray overrides/ghost sets and advance the epoch. */
  reset(): void {
    this.overrides = null;
    this.ghostExcept = null;
    this.ghostAlpha = DEFAULT_GHOST_ALPHA;
    this.selected = new Set();
    this.selectionVersion = undefined;
    this.selectedOverridden = null;
    this.version++;
  }
}

const EMPTY_SELECTION: ReadonlySet<number> = new Set<number>();

function alphaMapEquals(
  live: ReadonlyMap<number, number> | null,
  snapshot: ReadonlyMap<number, number> | null,
): boolean {
  if (live === snapshot) return true; // covers null === null
  if (live === null || snapshot === null) return false;
  if (live.size !== snapshot.size) return false;
  for (const [id, alpha] of live) {
    if (snapshot.get(id) !== alpha) return false;
  }
  return true;
}

function setContentEquals(
  live: ReadonlySet<number> | null,
  snapshot: ReadonlySet<number> | null,
): boolean {
  if (live === snapshot) return true;
  if (live === null || snapshot === null) return false;
  if (live.size !== snapshot.size) return false;
  for (const id of live) {
    if (!snapshot.has(id)) return false;
  }
  return true;
}
