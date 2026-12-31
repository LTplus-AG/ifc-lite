/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visibility state slice
 *
 * Entity ids are global ids (`FederationRegistry.toGlobalId`), so one set
 * covers every loaded model; a single model uses `globalId === expressId`.
 */

import type { StateCreator } from 'zustand';
import type { ViewerState } from '../index.js';
import { resetVisibilityReasons } from '../../lib/visibility/visibility-reasons.js';
import type { TypeVisibility, StructuralViewMode } from '../types.js';
import { safeStorageSet } from '../../utils/safeStorage.js';
import {
  getPersistedTypeVisibility,
  TYPE_VISIBILITY_STORAGE_KEYS,
  TYPE_VISIBILITY_SEMANTIC_DEFAULTS,
  getPersistedTypeViewMode,
  TYPE_VIEW_MODE_STORAGE_KEY,
  type TypeViewMode,
} from '../constants.js';

/**
 * ## These two channels are shared, and every write of them is invalidating
 *
 * `isolatedEntities` / `ghostExceptEntities` are shared by clash, IDS,
 * "Isolate in 3D", assembly isolation, `LayerDiffView`, BCF, the
 * basket and `syncSourceModel`. Features record what they installed so they
 * can release only that, and a record left behind after ANOTHER owner replaced
 * the channel starts matching again the moment a third owner installs equal
 * content — at which point the stale owner's next release destroys that
 * owner's presentation (#2654 fourth review).
 *
 * The actions below therefore do NOT each carry that invalidation, and must
 * not start to: it is performed once for the whole store, by the wrapped `set`
 * every slice and every `useViewerStore.setState` goes through
 * (`store/visibility-invalidation.ts`). Review of #2867 did answer it here, in
 * a helper each channel-writing action called — and the list was incomplete on
 * the day it was written (`showAllInAllModels` below, and ten actions in
 * `pinboardSlice`). A list of writers is not an invariant.
 */

export interface VisibilitySlice {
  // State
  structuralViewMode: StructuralViewMode;
  setStructuralViewMode: (mode: 'both' | 'physical' | 'analytical') => void;
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
  /** X-Ray context: when non-null, every entity NOT in this set renders ghosted
   *  (translucent) so a focused subset (e.g. a clash pair) stands out while the
   *  rest stays visible for context. `null` = no ghosting. Drives the renderer's
   *  `ghostExceptIds`. */
  ghostExceptEntities: Set<number> | null;
  /** Viewer-only per-element opacity (#13179): global id -> alpha in (0, 1).
   *  Drives the renderer's `transparencyOverrides`; never written to IFC. */
  elementOpacity: Map<number, number>;
  visibilityRevision: number;
  /** Class-level filter (from Class tab type-group clicks) — independent of isolatedEntities */
  classFilter: { ids: Set<number>; label: string } | null;
  typeVisibility: TypeVisibility;
  /** IFC class names the EMBEDDING HOST hid (the embed's `hideTypes`), folded
   *  by `lib/host-hidden-ifc-types.ts`; `null` in the full viewer, which has no
   *  host. Distinct from the user's own `typeVisibility` toggles; both apply.
   *  Unlike a mesh filter this also reaches the symbolic 2D overlay, which is
   *  not a mesh (#2934). */
  hostHiddenIfcTypes: ReadonlySet<string> | null;
  /** 3D view mode for the Model/Types switch (#957 follow-up). 'model' shows
   *  placed occurrences (default); 'types' shows the type-library shapes. */
  typeViewMode: TypeViewMode;
  /** True when the rendered geometry contains any type-library geometry
   *  (geometryClass 1 = orphan type, 2 = instanced type) — i.e. the Model/Types
   *  switch has something to reveal in "Types" mode. Derived from the merged
   *  mesh set by ViewportContainer; most models carry only occurrence geometry
   *  (class 0), so the switch stays hidden for them. */
  hasTypeGeometry: boolean;


  // Actions
  hideEntity: (id: number) => void;
  hideEntities: (ids: number[]) => void;
  showEntity: (id: number) => void;
  showEntities: (ids: number[]) => void;
  toggleEntityVisibility: (id: number) => void;
  isolateEntity: (id: number) => void;
  isolateEntities: (ids: number[]) => void;
  clearIsolation: () => void;
  /** Set class-level filter (IFC class isolation from Class tab) */
  setClassFilter: (ids: number[], label: string) => void;
  clearClassFilter: () => void;
  /** Clear all isolation and class filters */
  clearAllFilters: () => void;
  showAll: () => void;
  isEntityVisible: (id: number) => boolean;
  toggleTypeVisibility: (type: keyof TypeVisibility) => void;
  /** Restore every type-visibility toggle to its semantic default (and persist). */
  resetTypeVisibility: () => void;
  /** Set the Model/Types 3D view mode (and persist). */
  setTypeViewMode: (mode: TypeViewMode) => void;
  /** Set whether the current geometry contains type-library geometry — drives
   *  whether the Model/Types switch renders at all. Runtime-only (not persisted);
   *  re-derived from geometry on every load. */
  setHasTypeGeometry: (value: boolean) => void;
  /** Set all hidden entities at once (for BCF viewpoint application) */
  setHiddenEntities: (ids: Set<number>) => void;
  /** Set all isolated entities at once (for BCF viewpoint with defaultVisibility=false) */
  setIsolatedEntities: (ids: Set<number> | null) => void;
  /** Ghost everything except these entities (X-Ray context). `null` clears it. */
  setGhostExceptEntities: (ids: Set<number> | null) => void;
  /** Set these entities' opacity; `null` clears theirs. `clearElementOpacity` clears all. */
  setElementOpacity: (ids: readonly number[], opacity: number | null) => void;
  clearElementOpacity: () => void;
  /**
   * Put a previously CAPTURED view back, all three fields at once.
   *
   * Restoring through the individual setters cannot express this: each of them
   * clears the others (isolation and ghosting are mutually exclusive, and
   * isolation supersedes per-entity hiding), so a three-call replay passes
   * through intermediate states the user never had. That used to be invisible;
   * it stopped being invisible once a channel write started invalidating the
   * ownership records it makes stale (review of #2867) — restoring a captured
   * clash GHOST went `setIsolatedEntities(null)` (which nulls the ghost
   * channel, killing the record) and only then `setGhostExceptEntities(...)`,
   * so the presentation came back with its claim laundered off. That is #2662
   * P2 by another route, and `useClash.run-preserves-isolation.test.tsx` catches
   * it.
   *
   * One `set()`, one final state, one invalidation pass against it: a record
   * that still content-matches what the restore put back survives.
   *
   * It is NOT otherwise equivalent to the replay, and both divergences are
   * deliberate (measured in `store/visibility-channel-invalidation.test.ts`):
   *
   *  - `classFilter` is left alone. The replay reached `setHiddenEntities`
   *    whenever anything was hidden, and that setter nulls the class filter, so
   *    closing a view-snapshot tool used to drop a Class-tab filter it never
   *    touched.
   *  - a captured ISOLATION now survives a non-empty captured hidden set. The
   *    replay restored the isolation and then `setHiddenEntities` nulled it
   *    again one call later, so that combination came back without its
   *    isolation. This is the fix, not a side effect — but it is a behaviour
   *    change, not a no-op refactor.
   *
   * Both channels are written exactly as captured, including a both-non-null
   * pair — see the body for why that pair is legal.
   */
  restoreVisibilityState: (prior: {
    isolated: Set<number> | null;
    ghostExcept: Set<number> | null;
    hidden: Set<number>;
  }) => void;
  /** Clear X-Ray context ghosting. */
  clearGhost: () => void;

  /** Show all entities across all models */
  showAllInAllModels: () => void;
  /** Set the embedding host's class hide list. Embed only. */
  setHostHiddenIfcTypes: (hidden: ReadonlySet<string> | null) => void;
}

function setsEqual(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const id of b) if (!a.has(id)) return false;
  return true;
}

function addAllToSet(existing: Set<number>, ids: readonly number[]): Set<number> | null {
  let cloned: Set<number> | null = null;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (!(cloned ?? existing).has(id)) (cloned ??= new Set(existing)).add(id);
  }
  return cloned;
}

function removeAllFromSet(existing: Set<number>, ids: Iterable<number>): Set<number> | null {
  if (existing.size === 0) return null;
  let cloned: Set<number> | null = null;
  for (const id of ids) {
    if ((cloned ?? existing).has(id)) (cloned ??= new Set(existing)).delete(id);
  }
  return cloned;
}

export const createVisibilitySlice: StateCreator<ViewerState, [], [], VisibilitySlice> = (set, get) => ({
  // Initial state
  structuralViewMode: 'both',
  setStructuralViewMode: (structuralViewMode) => set({ structuralViewMode }),
  hiddenEntities: new Set(),
  isolatedEntities: null,
  ghostExceptEntities: null, visibilityRevision: 0,
  elementOpacity: new Map(),
  classFilter: null,
  // Read persisted toggles fresh so the user's choices survive reloads.
  typeVisibility: getPersistedTypeVisibility(),
  typeViewMode: getPersistedTypeViewMode(),
  // Host config, not user or model state: only an embedding page sets it.
  hostHiddenIfcTypes: null,
  // Derived from geometry at load time — no model is open yet, so default false.
  hasTypeGeometry: false,

  // Actions
  hideEntity: (id) => set((state) => {
    if (state.hiddenEntities.has(id)) return state;
    const newHidden = new Set(state.hiddenEntities);
    newHidden.add(id);
    return { hiddenEntities: newHidden };
  }),

  hideEntities: (ids) => set((state) => {
    const next = ids.length > 0 ? addAllToSet(state.hiddenEntities, ids) : null;
    return next ? { hiddenEntities: next } : state;
  }),

  showEntity: (id) => set((state) => {
    if (!state.hiddenEntities.has(id)) return state;
    const newHidden = new Set(state.hiddenEntities);
    newHidden.delete(id);
    return { hiddenEntities: newHidden };
  }),

  showEntities: (ids) => set((state) => {
    const next = ids.length > 0 ? removeAllFromSet(state.hiddenEntities, ids) : null;
    return next ? { hiddenEntities: next } : state;
  }),

  toggleEntityVisibility: (id) => set((state) => {
    const newHidden = new Set(state.hiddenEntities);
    if (newHidden.has(id)) newHidden.delete(id);
    else newHidden.add(id);
    return { hiddenEntities: newHidden };
  }),

  isolateEntity: (id) => set((state) => {
    // Toggle isolate: if this entity is already the only isolated one, clear isolation
    if (state.isolatedEntities !== null && state.isolatedEntities.size === 1 && state.isolatedEntities.has(id)) {
      return { isolatedEntities: null, ghostExceptEntities: state.ghostExceptEntities };
    }
    let hiddenEntities = state.hiddenEntities;
    if (hiddenEntities.has(id)) {
      hiddenEntities = new Set(hiddenEntities);
      hiddenEntities.delete(id);
    }
    return { isolatedEntities: new Set([id]), ghostExceptEntities: state.ghostExceptEntities, hiddenEntities };
  }),

  isolateEntities: (ids) => set((state) => {
    // Toggle isolate: if these exact entities are already isolated, clear isolation
    const idsSet = new Set(ids);
    if (state.isolatedEntities !== null && setsEqual(state.isolatedEntities, idsSet)) {
      return { isolatedEntities: null, ghostExceptEntities: state.ghostExceptEntities };
    }
    const hiddenEntities = removeAllFromSet(state.hiddenEntities, idsSet) ?? state.hiddenEntities;
    return { isolatedEntities: idsSet, ghostExceptEntities: state.ghostExceptEntities, hiddenEntities };
  }),

  clearIsolation: () => set((state) => ({
    isolatedEntities: null,
    ghostExceptEntities: state.ghostExceptEntities,
  })),

  setClassFilter: (ids, label) => set((state) => {
    const idsSet = new Set(ids);
    // Toggle: if same class already filtered, clear it
    if (state.classFilter !== null && setsEqual(state.classFilter.ids, idsSet)) {
      return { classFilter: null };
    }
    return { classFilter: { ids: idsSet, label } };
  }),

  clearClassFilter: () => set({ classFilter: null }),

  clearAllFilters: () => set({
    isolatedEntities: null,
    ghostExceptEntities: null,
    classFilter: null,
  }),

  showAll: () => resetVisibilityReasons({ getState: get, setState: (patch) => set(patch) }),

  setHiddenEntities: (ids) => set({
    isolatedEntities: null,
    ghostExceptEntities: null,
    hiddenEntities: new Set(ids),
    classFilter: null,
  }),

  setIsolatedEntities: (ids) => set({
    isolatedEntities: ids ? new Set(ids) : null,
    ghostExceptEntities: null, // Isolation (hide) and ghosting are mutually exclusive
    hiddenEntities: new Set<number>(), // Clear hidden when setting isolation
  }),

  setGhostExceptEntities: (ids) => set({
    ghostExceptEntities: ids ? new Set(ids) : null,
    // Ghosting shows the rest translucent — clear isolation (which hides it).
    isolatedEntities: null,
  }),

  restoreVisibilityState: ({ isolated, ghostExcept, hidden }) => set({
    // Verbatim, both channels together — including the both-non-null pair,
    // which IS reachable and is therefore restored rather than normalised. The
    // individual setters each clear the other channel, but the actions that
    // deliberately PRESERVE it (`isolateEntity` / `isolateEntities` /
    // `clearIsolation` / `clearGhost`) do not, so
    // `setGhostExceptEntities([9]); isolateEntity(5)` leaves isolated={5} and
    // ghost={9} — and `showPinboard` reaches the same shape from the basket
    // side. The pair is coherent downstream — isolation filters, ghosting then
    // fades what survived it (`lib/geo/cesium-model-glb.ts`, which restates the
    // render pass's order for the world view) — and a capture that observed it
    // is a view the user actually had; normalising one channel away here would
    // restore a view they never saw.
    isolatedEntities: isolated ? new Set(isolated) : null,
    ghostExceptEntities: ghostExcept ? new Set(ghostExcept) : null,
    hiddenEntities: new Set(hidden),
  }),

  setElementOpacity: (ids, opacity) => set((state) => {
    if (ids.length === 0) return state;
    // At or above the renderer's opaque cutoff an entry is a no-op that still keeps X-Ray machinery on.
    // NaN is never stored: it means solid (#13179).
    const alpha = opacity === null || Number.isNaN(opacity) || opacity >= 0.99 ? null : Math.max(0.05, opacity);
    let elementOpacity: Map<number, number> | null = null;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const current = (elementOpacity ?? state.elementOpacity).get(id);
      if (alpha === null) {
        if (current !== undefined) (elementOpacity ??= new Map(state.elementOpacity)).delete(id);
      } else if (current !== alpha) {
        (elementOpacity ??= new Map(state.elementOpacity)).set(id, alpha);
      }
    }
    return elementOpacity ? { elementOpacity } : state;
  }),
  clearElementOpacity: () => set((state) => (state.elementOpacity.size === 0 ? {} : { elementOpacity: new Map() })),
  clearGhost: () => set((state) => ({
    ghostExceptEntities: null,
    isolatedEntities: state.isolatedEntities,
  })),

  isEntityVisible: (id) => {
    const state = get();
    if (state.hiddenEntities.has(id)) return false;
    if (state.isolatedEntities !== null && !state.isolatedEntities.has(id)) return false;
    if (state.classFilter !== null && !state.classFilter.ids.has(id)) return false;
    return true;
  },

  toggleTypeVisibility: (type) => set((state) => {
    const next = !state.typeVisibility[type];
    // Persist every type-visibility toggle so user choice survives
    // reloads. Keyed by type so clearing one preference (e.g. for
    // testing or to reset to defaults) doesn't nuke the others.
    if (typeof window !== 'undefined') {
      safeStorageSet(TYPE_VISIBILITY_STORAGE_KEYS[type], String(next));
    }
    return {
      typeVisibility: { ...state.typeVisibility, [type]: next },
    };
  }),

  resetTypeVisibility: () => set(() => {
    // Restore semantic defaults and persist them per-key (same storage
    // pattern as toggleTypeVisibility) so the reset survives reloads.
    if (typeof window !== 'undefined') {
      (Object.keys(TYPE_VISIBILITY_STORAGE_KEYS) as (keyof typeof TYPE_VISIBILITY_STORAGE_KEYS)[])
        .forEach((key) => {
          safeStorageSet(TYPE_VISIBILITY_STORAGE_KEYS[key], String(TYPE_VISIBILITY_SEMANTIC_DEFAULTS[key]));
        });
    }
    return { typeVisibility: { ...TYPE_VISIBILITY_SEMANTIC_DEFAULTS } };
  }),

  setHostHiddenIfcTypes: (hidden) => set(() => ({ hostHiddenIfcTypes: hidden })),

  setTypeViewMode: (mode) => set(() => {
    if (typeof window !== 'undefined') {
      safeStorageSet(TYPE_VIEW_MODE_STORAGE_KEY, mode);
    }
    return { typeViewMode: mode };
  }),

  setHasTypeGeometry: (value) => set((state) => (
    // Return the SAME state reference when unchanged — a fresh `{}` would still
    // merge into a new state object and notify every subscriber (incl. the
    // whole-state useSyncExternalStore in ViewportContainer). Same ref → Zustand
    // skips the notification entirely.
    state.hasTypeGeometry === value ? state : { hasTypeGeometry: value }
  )),

  showAllInAllModels: () => resetVisibilityReasons({ getState: get, setState: (patch) => set(patch) }),
});
