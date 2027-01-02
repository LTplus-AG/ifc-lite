/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Selection state slice
 *
 * Supports both single-model (legacy) and multi-model selection.
 * Multi-model selection uses compound EntityRef identifiers.
 */

import type { StateCreator } from 'zustand';
import type { EntityRef } from '../types.js';
import type { LandXmlSourceRef } from '../../hooks/ingest/landXmlSemantics.js';
import { entityRefToString, stringToEntityRef } from '../types.js';

/** Read the last entry in insertion order without copying the whole Set into an Array. */
function lastSetValue<T>(set: ReadonlySet<T>): T | undefined {
  let last: T | undefined;
  for (const value of set) last = value;
  return last;
}

export interface SelectionSlice {
  // State (legacy - single model)
  selectedEntityId: number | null;
  selectedEntityIds: Set<number>;
  /** Monotonic provenance for renderer selection writes (the primary and Set channels). */
  selectionRevision: number;
  selectedStoreys: Set<number>;
  /**
   * The single storey the user is currently focused on, model-aware so
   * federated scenes with overlapping express-ids resolve the right one.
   * This is the shared "active storey" source of truth: the hierarchy sets
   * it when a storey row is clicked, and the Room tool, the Solo level-display
   * mode, and the floorplan all read it — so picking a storey once makes
   * every storey-aware surface respect it (instead of each defaulting to its
   * own storey). Independent of `selectedStoreys` (which is the multi-select
   * renderer filter); a single-storey click sets both.
   */
  activeStorey: EntityRef | null;

  // State (multi-model)
  /** Primary selected entity with model context */
  selectedEntity: EntityRef | null;
  /** Multi-selection across models: serialized EntityRef strings */
  selectedEntitiesSet: Set<string>;
  /** Array of selected entities for property panel display (e.g., unified storeys) */
  selectedEntities: EntityRef[];
  /** Selected model ID for metadata display (when clicking top-level model in hierarchy) */
  selectedModelId: string | null;
  /** Selected non-IFC LandXML source record; never enters IFC entity selection. */
  selectedLandXmlSource: LandXmlSourceRef | null;

  // Actions (legacy - single model, maintained for backward compatibility)
  setSelectedEntityId: (id: number | null) => void;
  toggleStoreySelection: (id: number) => void;
  setStoreySelection: (id: number) => void;
  setStoreysSelection: (ids: number[]) => void;
  clearStoreySelection: () => void;
  /** Set the shared active storey (or null to clear). */
  setActiveStorey: (ref: EntityRef | null) => void;
  addToSelection: (id: number) => void;
  removeFromSelection: (id: number) => void;
  toggleSelection: (id: number) => void;
  setSelectedEntityIds: (ids: number[]) => void;
  clearSelection: () => void;

  // Actions (multi-model)
  /** Set primary selection with model context */
  setSelectedEntity: (ref: EntityRef | null) => void;
  /** Add entity to multi-selection */
  addEntityToSelection: (ref: EntityRef) => void;
  /**
   * Batch-add multiple entities to multi-selection in a single Zustand
   * `set`. Use for bulk paths like "Select all visible results" — the
   * naïve loop over `addEntityToSelection` re-renders every subscriber
   * O(N) times for an N-row select. Empty input is a no-op.
   */
  addEntitiesToSelection: (refs: ReadonlyArray<EntityRef>) => void;
  /** Remove entity from multi-selection */
  removeEntityFromSelection: (ref: EntityRef) => void;
  /** Toggle entity in multi-selection */
  toggleEntitySelection: (ref: EntityRef) => void;
  /** Clear all entity selection (both single and multi) */
  clearEntitySelection: () => void;
  /** Check if entity is selected */
  isEntitySelected: (ref: EntityRef) => boolean;
  /** Get all selected entities for a specific model */
  getSelectedEntitiesForModel: (modelId: string) => number[];
  /** Set multiple entities for property panel display (e.g., unified storeys) */
  setSelectedEntities: (refs: EntityRef[]) => void;
  /** Set selected model for metadata display */
  setSelectedModelId: (modelId: string | null) => void;
  setSelectedLandXmlSource: (ref: LandXmlSourceRef | null) => void;
}

export const createSelectionSlice: StateCreator<SelectionSlice, [], [], SelectionSlice> = (set, get) => ({
  // Initial state (legacy)
  selectedEntityId: null,
  selectedEntityIds: new Set(),
  selectionRevision: 0,
  selectedStoreys: new Set(),
  activeStorey: null,

  // Initial state (multi-model)
  selectedEntity: null,
  selectedEntitiesSet: new Set(),
  selectedEntities: [],
  selectedModelId: null,
  selectedLandXmlSource: null,

  // Actions (legacy - maintained for backward compatibility)
  setSelectedEntityId: (selectedEntityId) => set((state) => ({
    selectedEntityId,
    selectionRevision: state.selectionRevision + 1,
    // Clear model selection when an entity is selected (but not when clearing selection)
    selectedModelId: selectedEntityId !== null ? null : state.selectedModelId,
    selectedLandXmlSource: null,
  })),

  toggleStoreySelection: (id) => set((state) => {
    const newSelection = new Set(state.selectedStoreys);
    if (newSelection.has(id)) {
      newSelection.delete(id);
    } else {
      newSelection.add(id);
    }
    return { selectedStoreys: newSelection };
  }),

  setStoreySelection: (id) => set((state) => {
    // If already the only selected storey, deselect it (toggle behavior)
    if (state.selectedStoreys.size === 1 && state.selectedStoreys.has(id)) {
      return { selectedStoreys: new Set() };
    }
    // Otherwise, select only this storey
    return { selectedStoreys: new Set([id]) };
  }),

  setStoreysSelection: (ids) => set({ selectedStoreys: new Set(ids) }),

  clearStoreySelection: () => set({ selectedStoreys: new Set() }),

  setActiveStorey: (activeStorey) => set({ activeStorey }),

  addToSelection: (id) => set((state) => {
    const newSelection = new Set(state.selectedEntityIds);
    newSelection.add(id);
    return { selectedEntityIds: newSelection, selectedEntityId: id, selectionRevision: state.selectionRevision + 1 };
  }),

  removeFromSelection: (id) => set((state) => {
    const newSelection = new Set(state.selectedEntityIds);
    newSelection.delete(id);
    const lastId = lastSetValue(newSelection);
    return {
      selectedEntityIds: newSelection,
      selectedEntityId: lastId !== undefined ? lastId : null,
      selectionRevision: state.selectionRevision + 1,
    };
  }),

  toggleSelection: (id) => set((state) => {
    const newSelection = new Set(state.selectedEntityIds);
    let nextPrimary: number | null;
    if (newSelection.has(id)) {
      newSelection.delete(id);
      const lastId = lastSetValue(newSelection);
      nextPrimary = lastId !== undefined ? lastId : null;
    } else {
      newSelection.add(id);
      nextPrimary = id;
    }
    return {
      selectedEntityIds: newSelection,
      selectedEntityId: nextPrimary,
      selectionRevision: state.selectionRevision + 1,
    };
  }),

  setSelectedEntityIds: (ids) => set((state) => ({
    selectedEntityIds: new Set(ids),
    selectedEntityId: ids.length > 0 ? ids[ids.length - 1] : null,
    selectionRevision: state.selectionRevision + 1,
  })),

  clearSelection: () => set((state) => ({
    selectedEntityIds: new Set(),
    selectedEntityId: null,
    selectionRevision: state.selectionRevision + 1,
  })),

  // Actions (multi-model)
  // NOTE: This ONLY sets selectedEntity, NOT selectedEntityId.
  // In multi-model mode, selectedEntityId is the GLOBAL ID (for renderer highlighting)
  // and selectedEntity.expressId is the ORIGINAL express ID (for property lookup).
  // The caller should use setSelectedEntityId(globalId) separately for highlighting.
  setSelectedEntity: (ref) => set({
    selectedEntity: ref,
    selectedEntities: [], // Clear multi-entity selection when setting single entity
    // NOTE: Don't clear selectedModelId here - it's cleared by setSelectedEntityId
    // when an entity is actually selected. This prevents race conditions with
    // useModelSelection which calls setSelectedEntity when selectedEntityId changes.
    // DO NOT update selectedEntityId here - it would overwrite the globalId with expressId!
    // The renderer needs the globalId in selectedEntityId for highlighting.
  }),

  addEntityToSelection: (ref) => set((state) => {
    const key = entityRefToString(ref);
    const newSet = new Set(state.selectedEntitiesSet);
    newSet.add(key);
    return {
      selectedEntitiesSet: newSet,
      selectedEntity: ref,
      // NOTE: Don't update selectedEntityId here - caller should use setSelectedEntityId(globalId)
    };
  }),

  addEntitiesToSelection: (refs) => set((state) => {
    if (refs.length === 0) return {};
    const newSet = new Set(state.selectedEntitiesSet);
    for (const ref of refs) newSet.add(entityRefToString(ref));
    // Primary selection becomes the LAST ref in the input — matches the
    // existing addEntityToSelection convention where the most recent
    // add is treated as primary.
    return {
      selectedEntitiesSet: newSet,
      selectedEntity: refs[refs.length - 1],
    };
  }),

  removeEntityFromSelection: (ref) => set((state) => {
    const key = entityRefToString(ref);
    const newSet = new Set(state.selectedEntitiesSet);
    const removed = newSet.delete(key);

    // Update primary selection if needed
    let newPrimary: EntityRef | null = state.selectedEntity;
    const removedPrimary = state.selectedEntity?.modelId === ref.modelId && state.selectedEntity?.expressId === ref.expressId;
    if (removedPrimary) {
      // Primary was removed, pick another if available without copying the Set.
      const lastKey = lastSetValue(newSet);
      newPrimary = lastKey !== undefined ? stringToEntityRef(lastKey) : null;
    }

    return {
      selectedEntitiesSet: newSet,
      selectedEntity: newPrimary,
      selectionRevision: removed || removedPrimary ? state.selectionRevision + 1 : state.selectionRevision,
      // NOTE: Don't update selectedEntityId here - caller should manage it separately
      // Clear it only if nothing is selected
      selectedEntityId: newPrimary ? state.selectedEntityId : null,
    };
  }),

  toggleEntitySelection: (ref) => set((state) => {
    const key = entityRefToString(ref);
    const newSet = new Set(state.selectedEntitiesSet);

    if (newSet.has(key)) {
      newSet.delete(key);
      // Update primary if this was it
      let newPrimary: EntityRef | null = state.selectedEntity;
      if (state.selectedEntity?.modelId === ref.modelId && state.selectedEntity?.expressId === ref.expressId) {
        const lastKey = lastSetValue(newSet);
        newPrimary = lastKey !== undefined ? stringToEntityRef(lastKey) : null;
      }
      return {
        selectedEntitiesSet: newSet,
        selectedEntity: newPrimary,
        selectionRevision: newPrimary ? state.selectionRevision : state.selectionRevision + 1,
        // NOTE: Don't update selectedEntityId here - caller should manage it separately
        selectedEntityId: newPrimary ? state.selectedEntityId : null,
      };
    } else {
      newSet.add(key);
      return {
        selectedEntitiesSet: newSet,
        selectedEntity: ref,
        // NOTE: Don't update selectedEntityId here - caller should use setSelectedEntityId(globalId)
      };
    }
  }),

  clearEntitySelection: () => set((state) => ({
    selectedEntity: null,
    selectedEntitiesSet: new Set(),
    selectedEntities: [],
    selectedEntityId: null,
    selectedEntityIds: new Set(),
    selectedModelId: null,
    selectedLandXmlSource: null,
    selectionRevision: state.selectionRevision + 1,
  })),

  isEntitySelected: (ref) => {
    const key = entityRefToString(ref);
    return get().selectedEntitiesSet.has(key);
  },

  getSelectedEntitiesForModel: (modelId) => {
    const selectedSet = get().selectedEntitiesSet;
    if (selectedSet.size === 0 || modelId.includes(':')) return [];
    const result: number[] = [];
    if (modelId === '') {
      for (const key of selectedSet) {
        const ref = stringToEntityRef(key);
        if (ref.modelId === '') result.push(ref.expressId);
      }
      return result;
    }
    const prefix = `${modelId}:`;
    const prefixLen = prefix.length;
    for (const key of selectedSet) {
      if (key.startsWith(prefix)) {
        const expressId = parseInt(key.substring(prefixLen), 10);
        result.push(Number.isNaN(expressId) ? -1 : expressId);
      }
    }
    return result;
  },

  setSelectedEntities: (refs) => set({
    selectedEntities: refs,
    // Also set the primary selected entity to the first one
    selectedEntity: refs.length > 0 ? refs[0] : null,
    selectedModelId: null, // Clear model selection when selecting entities
  }),

  setSelectedModelId: (modelId) => set((state) => ({
    selectedModelId: modelId,
    // Clear other selection when selecting a model
    selectedEntity: null,
    selectedEntities: [],
    selectedEntityId: null,
    selectedEntityIds: new Set(),
    selectedLandXmlSource: null,
    selectionRevision: state.selectionRevision + 1,
  })),

  setSelectedLandXmlSource: (ref) => set((state) => ({
    selectedLandXmlSource: ref,
    selectedModelId: ref?.modelId ?? state.selectedModelId,
    selectedEntity: null,
    selectedEntitiesSet: new Set(),
    selectedEntities: [],
    selectedEntityId: null,
    selectedEntityIds: new Set(),
    selectionRevision: state.selectionRevision + 1,
  })),
});
