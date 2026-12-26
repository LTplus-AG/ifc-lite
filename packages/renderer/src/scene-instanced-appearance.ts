/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Instanced occurrence appearance and visibility operations extracted from
 * `Scene` (selection highlight bits, hide/isolate flags, lens/IDS colour
 * overrides, X-Ray ghosting composition, and lockstep GPU/CPU lane writes).
 */

import { isEntityVisible } from './entity-visibility.js';
import { writeInstanceLane } from './instance-lane-write.js';
import { planInstancedGhosting } from './instanced-ghost-plan.js';
import { originalColorWithAlpha, writeOccurrenceColor, type OccurrenceColorWriter } from './instanced-override-color.js';
import {
  INSTANCE_COLOR_OFFSET,
  INSTANCE_FLAG_HIDDEN,
  INSTANCE_FLAG_SELECTED,
  INSTANCE_FLAGS_OFFSET,
} from './instanced-render.js';
import { OPAQUE_ALPHA_CUTOFF } from './overlay-routing.js';
import type { SceneInstancePool } from './scene-gpu-instancing.js';
import type { InstanceSuppression } from './scene-instance-suppression.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import { entityIdSetsEqual, type VisibilityEpochTracker } from './visibility-epoch.js';

export interface SceneInstancedAppearanceState {
  readonly instancedTemplates: readonly (InstancedTemplateGPU | undefined)[];
  readonly instancedTemplateCpu: readonly (InstancedTemplateCpu | undefined)[];
  readonly instancedEntityMap: ReadonlyMap<number, InstancedOccurrence[]>;
  readonly instancedEntityRevision: number;
  /** Last plain X-Ray plan. No caller sets or occurrence buffers retained. */
  uniformGhost: { revision: number; alpha: number } | null;
  readonly instancedDevice: GPUDevice | undefined;
  readonly instancePool: SceneInstancePool;
  readonly instanceSuppression: InstanceSuppression;
  readonly tombstonedTemplates: ReadonlySet<number>;
  readonly instancedVisibilityEpochs: VisibilityEpochTracker;
  directHiddenModelIndices(): ReadonlySet<number> | null;
  instancedSelected: Set<number>;
  instancedSelectedItemExpressId: number | undefined;
  instancedSelectedItemId: number | undefined;
  instancedHidden: Set<number>;
  instancedOverridden: Set<number>;
  instancedGhosted: Map<number, number>;
  instancedOverrideColors: ReadonlyMap<number, readonly [number, number, number, number]> | null;
  instancedGhostDirty: boolean;
  instancedHasTransparent: boolean;
  instancedGhostTransparent: boolean;
  lastInstancedVisibilityVersion: number;
  instancedVisibilityDirty: boolean;
}

function createOccurrenceWriter(state: SceneInstancedAppearanceState): OccurrenceColorWriter {
  return {
    writeInstanceColor: (device, eid, rgba) => writeInstanceColor(state, device, eid, rgba),
    writeOriginalInstanceColors: (device, eid, alpha) => writeOriginalInstanceColors(state, device, eid, alpha),
  };
}

/**
 * Keep each template's selectedCount in sync with selection flips so the
 * render loop can exempt templates with selected occurrences from contribution culling.
 */
export function bumpTemplateSelectedCount(
  state: SceneInstancedAppearanceState,
  eid: number,
  delta: number,
): void {
  const occurrences = state.instancedEntityMap.get(eid);
  if (!occurrences) return;
  for (const occ of occurrences) {
    const t = state.instancedTemplates[occ.templateIndex];
    if (t) t.selectedCount = Math.max(0, t.selectedCount + delta);
  }
}

/** GPU and CPU record together, so a whole-buffer re-upload keeps the state (#10767). */
function writeInstanceSlot(
  state: SceneInstancedAppearanceState,
  device: GPUDevice,
  loc: InstancedOccurrence,
  lane: number,
  data: Uint32Array | Float32Array,
): void {
  const pool = state.instancePool.pool;
  if (pool && loc.poolIndex !== undefined && loc.poolIndex >= 0) {
    pool.writeLane(loc.poolIndex, lane, data, loc.originalColor);
    return;
  }
  const t = state.instancedTemplates[loc.templateIndex];
  // Pooled templates awaiting async fallback confirmation still hold the 16 B stand-in: update CPU only until committed.
  const gpuBuffer = t?.poolGroup === undefined ? t?.instanceBuffer : undefined;
  writeInstanceLane(
    device,
    gpuBuffer,
    state.instancedTemplateCpu[loc.templateIndex]?.instanceData,
    loc.byteOffset + lane,
    data,
  );
}

/**
 * Write the combined flag lane (selected | hidden) for every occurrence of `eid`.
 * #4382: for the item-filtered eid, selected narrows per-occurrence to `loc.itemId === instancedSelectedItemId`.
 */
export function writeInstanceFlags(
  state: SceneInstancedAppearanceState,
  device: GPUDevice,
  eid: number,
  directOnly = false,
  tombstone = false,
): void {
  const locs = state.instancedEntityMap.get(eid);
  if (!locs) return;
  const suppressed = tombstone || state.instanceSuppression.has(eid);
  const eidSelected = state.instancedSelected.has(eid);
  const itemRestricted = eidSelected && eid === state.instancedSelectedItemExpressId;
  for (const loc of locs) {
    const hiddenBit = suppressed
      || (!(state.instancePool.pool && (loc.poolIndex ?? -1) >= 0) && state.instancedHidden.has(eid))
      ? INSTANCE_FLAG_HIDDEN
      : 0;
    if (directOnly && (loc.poolIndex ?? -1) >= 0) continue;
    const selectedBit = itemRestricted
      ? (loc.itemId === state.instancedSelectedItemId ? INSTANCE_FLAG_SELECTED : 0)
      : (eidSelected ? INSTANCE_FLAG_SELECTED : 0);
    writeInstanceSlot(
      state,
      device,
      loc,
      INSTANCE_FLAGS_OFFSET,
      new Uint32Array([(selectedBit | hiddenBit | (loc.finishBits ?? 0)) >>> 0]),
    );
  }
}

export function writeInstanceColor(
  state: SceneInstancedAppearanceState,
  device: GPUDevice,
  eid: number,
  rgba: readonly [number, number, number, number],
): void {
  const locs = state.instancedEntityMap.get(eid);
  if (!locs) return;
  const data = new Float32Array([rgba[0], rgba[1], rgba[2], rgba[3]]);
  for (const loc of locs) writeInstanceSlot(state, device, loc, INSTANCE_COLOR_OFFSET, data);
}

function restoreInstanceColor(
  state: SceneInstancedAppearanceState,
  device: GPUDevice,
  eid: number,
): void {
  const locs = state.instancedEntityMap.get(eid);
  if (!locs) return;
  for (const loc of locs) {
    writeInstanceSlot(state, device, loc, INSTANCE_COLOR_OFFSET, originalColorWithAlpha(loc.originalColor, loc.originalColor[3]));
  }
}

export function writeOriginalInstanceColors(
  state: SceneInstancedAppearanceState,
  device: GPUDevice,
  eid: number,
  alpha: number,
): void {
  for (const loc of state.instancedEntityMap.get(eid) ?? []) {
    writeInstanceSlot(state, device, loc, INSTANCE_COLOR_OFFSET, originalColorWithAlpha(loc.originalColor, alpha));
  }
}

/** Paint ids whose colour override predated their instanced occurrences (#3890). */
export function applyInstancedOccurrenceOverride(
  state: SceneInstancedAppearanceState,
  device: GPUDevice,
  eid: number,
): void {
  const rgba = state.instancedOverrideColors?.get(eid);
  if (rgba) {
    writeOccurrenceColor(createOccurrenceWriter(state), device, eid, rgba, state.instancedGhosted.get(eid));
  }
}

export function setInstancedSelection(
  state: SceneInstancedAppearanceState,
  expressIds: ReadonlySet<number>,
  itemFilterExpressId?: number,
  itemFilterItemId?: number,
): void {
  const device = state.instancedDevice;
  if (!device || state.instancedTemplates.length === 0) return;
  const itemFilterChanged = itemFilterExpressId !== state.instancedSelectedItemExpressId
    || itemFilterItemId !== state.instancedSelectedItemId;
  if (!itemFilterChanged && entityIdSetsEqual(expressIds, state.instancedSelected)) return;
  const prev = state.instancedSelected;
  state.instancedSelected = new Set(expressIds);
  const prevItemFilterExpressId = state.instancedSelectedItemExpressId;
  state.instancedSelectedItemExpressId = itemFilterExpressId;
  state.instancedSelectedItemId = itemFilterItemId;
  for (const eid of prev) {
    if (!expressIds.has(eid)) {
      writeInstanceFlags(state, device, eid);
      bumpTemplateSelectedCount(state, eid, -1);
    }
  }
  for (const eid of expressIds) {
    if (!prev.has(eid)) {
      writeInstanceFlags(state, device, eid);
      bumpTemplateSelectedCount(state, eid, +1);
    }
  }
  if (itemFilterChanged) {
    const affected = [prevItemFilterExpressId, itemFilterExpressId].filter((e): e is number => e !== undefined);
    for (const eid of new Set(affected)) {
      if (prev.has(eid) === expressIds.has(eid) && expressIds.has(eid)) writeInstanceFlags(state, device, eid);
    }
  }
}

export function setInstancedVisibility(
  state: SceneInstancedAppearanceState,
  hiddenIds: ReadonlySet<number> | null | undefined,
  isolatedIds: ReadonlySet<number> | null | undefined,
): void {
  const device = state.instancedDevice;
  if (!device || state.instancedTemplates.length === 0) return;
  const visibilityVersion = state.instancedVisibilityEpochs.update(hiddenIds, isolatedIds);
  if (!state.instancedVisibilityDirty && visibilityVersion === state.lastInstancedVisibilityVersion) {
    return;
  }
  const refresh = state.instancedVisibilityDirty;
  state.instancedVisibilityDirty = false;
  state.lastInstancedVisibilityVersion = visibilityVersion;
  const pooled = state.instancePool.pool !== null;
  if (pooled) {
    state.instancePool.applyVisibility(
      state.instancedEntityMap,
      hiddenIds,
      isolatedIds,
      state.instancedTemplates,
      state.directHiddenModelIndices(),
    );
  }
  const next = new Set<number>();
  for (const eid of state.instancedEntityMap.keys()) {
    if (!isEntityVisible(eid, hiddenIds, isolatedIds)) next.add(eid);
  }
  if (!refresh && entityIdSetsEqual(next, state.instancedHidden)) return;
  const prev = state.instancedHidden;
  state.instancedHidden = next;
  for (const eid of prev) {
    if (!next.has(eid)) writeInstanceFlags(state, device, eid, pooled);
  }
  for (const eid of next) {
    if (refresh || !prev.has(eid)) writeInstanceFlags(state, device, eid, pooled);
  }
}

export function setInstancedColorOverrides(
  state: SceneInstancedAppearanceState,
  overrides: ReadonlyMap<number, readonly [number, number, number, number]> | null,
): void {
  const next = overrides ?? new Map<number, readonly [number, number, number, number]>();
  const device = state.instancedTemplates.length > 0 ? state.instancedDevice : null;
  if (device) {
    for (const eid of state.instancedOverridden) {
      if (!next.has(eid)) restoreInstanceColor(state, device, eid);
    }
    const writer = createOccurrenceWriter(state);
    for (const [eid, rgba] of next) {
      writeOccurrenceColor(writer, device, eid, rgba, state.instancedGhosted.get(eid));
    }
  }
  const hasTransparent = [...next.values()].some((rgba) => rgba[3] < OPAQUE_ALPHA_CUTOFF);
  state.instancedOverridden = new Set(next.keys());
  state.instancedOverrideColors = next.size > 0 ? next : null;
  state.instancedHasTransparent = hasTransparent;
  state.instancedGhostDirty = true;
}

/**
 * A plain X-Ray pass fades exactly the instanced ids outside the union of
 * the two exemptions. At the same entity revision every previously faded
 * id is still instanced. If none is now exempt and the counts match, the
 * two faded sets are equal. Read the live sets even when mutated in place.
 */
function sameGhostComplement(
  state: SceneInstancedAppearanceState,
  except: ReadonlySet<number>,
  selected: ReadonlySet<number> | null | undefined,
): boolean {
  const entities = state.instancedEntityMap;
  const faded = state.instancedGhosted;
  // A large flat selection can dwarf the instanced part of the scene.
  if (except.size + (selected?.size ?? 0) > entities.size) return false;
  let solid = 0;
  for (const id of except) {
    if (faded.has(id)) return false;
    if (entities.has(id)) solid++;
  }
  if (selected) {
    for (const id of selected) {
      if (except.has(id)) continue;
      if (faded.has(id)) return false;
      if (entities.has(id)) solid++;
    }
  }
  return faded.size === entities.size - solid;
}

export function setInstancedGhosting(
  state: SceneInstancedAppearanceState,
  ghostExceptIds: ReadonlySet<number> | null | undefined,
  selectedIds: ReadonlySet<number> | null | undefined,
  ghostAlpha: number,
  overrides?: ReadonlyMap<number, number> | null,
): void {
  const device = state.instancedDevice;
  if (!device || state.instancedTemplates.length === 0) return;

  // New occurrences of an existing id leave the revision unchanged but
  // dirty the colour bytes. They must still take the full re-apply path.
  const plain = ghostExceptIds != null && ghostAlpha < OPAQUE_ALPHA_CUTOFF
    && !overrides?.size && !state.instancedOverrideColors?.size;
  const last = state.uniformGhost;
  if (plain && !state.instancedGhostDirty && last && last.revision === state.instancedEntityRevision
    && last.alpha === ghostAlpha && sameGhostComplement(state, ghostExceptIds, selectedIds)) return;

  const { next, toFade, toRestore, changed } = planInstancedGhosting({
    ghostExceptIds,
    overrides,
    selectedIds,
    colorOverrides: state.instancedOverrideColors,
    instancedIds: state.instancedEntityMap,
    current: state.instancedGhosted,
    ghostAlpha,
    dirty: state.instancedGhostDirty,
  });
  const uniform = plain ? { revision: state.instancedEntityRevision, alpha: ghostAlpha } : null;
  if (!changed) {
    state.uniformGhost = uniform;
    return;
  }

  state.uniformGhost = null;
  const writer = createOccurrenceWriter(state);
  for (const eid of toRestore) {
    const override = state.instancedOverrideColors?.get(eid);
    if (override) {
      writeOccurrenceColor(writer, device, eid, override, undefined);
    } else {
      restoreInstanceColor(state, device, eid);
    }
  }

  for (const eid of toFade) {
    writeOccurrenceColor(writer, device, eid, state.instancedOverrideColors?.get(eid), next.get(eid) ?? ghostAlpha);
  }

  state.instancedGhosted = next;
  state.instancedGhostDirty = false;
  state.instancedGhostTransparent = next.size > 0;
  state.uniformGhost = uniform;
}
