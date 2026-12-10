/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RuleSetFile } from '@ifc-lite/rules';
import type { StateCreator } from 'zustand';
import { defineSliceTeardown, notApplicable } from '../teardown.js';
import { sameReportEvidence } from '@/lib/flow/report-provenance';
import type { IDSSlice } from './idsSlice.js';
import {
  activeDefinition, checkDefinitionLibrary, ensureDefinitionLibraryRuntime,
  hasStoredDefinitionLibrary, isDefinitionLibraryRuntimeLoaded, loadDefinitionLibrary, saveDefinitionLibrary,
  type DefinitionKind, type DefinitionLibrary, type ValidationDefinition,
} from '@/lib/validation/definition-library.entry';

/** The unsaved Information validation editor survives sidebar unmounts. */
export interface ValidationDraftSlice {
  validationDefinitions: DefinitionLibrary;
  validationDefinitionsError: string | null;
  validationDefinitionsWritable: boolean;
  validationDefinitionsHydrating: boolean;
  validationDefinitionRevision: number;
  refreshValidationDefinitions: () => void;
  /**
   * Adds (or replaces `existingId`) and makes it the active definition, which
   * clears the shown report. `activate: false` only stores a NEW entry: the
   * active definitions, the shown report and the rule editor are untouched.
   * Replacing `existingId` always re-projects it.
   */
  addValidationDefinition: (definition: Omit<Extract<ValidationDefinition, { kind: 'rules' }>, 'id'> | Omit<Extract<ValidationDefinition, { kind: 'ids' }>, 'id'>,
    existingId?: string, options?: { activate?: boolean }) => boolean;
  selectValidationDefinition: (id: string) => void;
  removeValidationDefinition: (id: string) => void;
  deactivateValidationDefinition: (kind: DefinitionKind) => void;
  validationRuleSetDraft: RuleSetFile | null;
  validationRuleSetEditing: boolean;
  setValidationRuleSetDraft: (file: RuleSetFile) => void;
  setValidationRuleSetEditing: (editing: boolean) => void;
  clearValidationRuleSetDraft: () => void;
}

export const createValidationDraftSlice: StateCreator<ValidationDraftSlice & IDSSlice, [], [], ValidationDraftSlice> = (set, get) => {
  const loaded = loadDefinitionLibrary();
  const first = activeDefinition(loaded.library, 'rules');
  const needsInitialHydration = loaded.hydrating === true;
  let initialHydrationPending = needsInitialHydration;
  const touchedActive: Record<DefinitionKind, boolean> = { rules: false, ids: false };
  let deferredPersistScheduled = false;

  if (needsInitialHydration) {
    void ensureDefinitionLibraryRuntime().then(
      () => {
        const s = get();
        const hydrated = loadDefinitionLibrary();
        initialHydrationPending = false;
        if (s.validationDefinitionRevision === 0 && s.validationDefinitions.entries.length === 0 && !touchedActive.rules && !touchedActive.ids) {
          const rules = activeDefinition(hydrated.library, 'rules');
          set({
            validationDefinitions: hydrated.library,
            validationDefinitionsError: hydrated.error,
            validationDefinitionsWritable: hydrated.writable,
            validationDefinitionsHydrating: false,
            validationRuleSetDraft: rules?.kind === 'rules' ? rules.file : null,
          });
          return;
        }
        const existingIds = new Set(s.validationDefinitions.entries.map((entry) => entry.id));
        const merged: DefinitionLibrary = {
          version: hydrated.library.version,
          entries: [
            ...hydrated.library.entries.filter((entry) => !existingIds.has(entry.id)),
            ...s.validationDefinitions.entries,
          ],
          active: {
            rules: touchedActive.rules ? s.validationDefinitions.active.rules : hydrated.library.active.rules,
            ids: touchedActive.ids ? s.validationDefinitions.active.ids : hydrated.library.active.ids,
          },
        };
        // Each provisional write fits by itself. Check the combined library
        // before it can replace the saved entries or their active selections.
        const mergeError = checkDefinitionLibrary(merged);
        const library = mergeError ? hydrated.library : merged;
        const rules = activeDefinition(library, 'rules');
        if (mergeError && (touchedActive.rules || touchedActive.ids)) {
          s.clearIdsValidationReport();
          if (touchedActive.ids) {
            const ids = activeDefinition(library, 'ids');
            s.setIdsDocument(ids?.kind === 'ids' ? ids.document : null);
          }
        }
        set({
          validationDefinitions: library,
          validationDefinitionsWritable: hydrated.writable,
          validationDefinitionsHydrating: false,
          validationRuleSetDraft: !mergeError && touchedActive.rules
            ? s.validationRuleSetDraft
            : (rules?.kind === 'rules' ? rules.file : null),
          ...(mergeError && {
            validationDefinitionRevision: s.validationDefinitionRevision + 1,
            ...(touchedActive.rules && { validationRuleSetEditing: false }),
            ...(touchedActive.ids && { idsAuditing: false }),
          }),
          validationDefinitionsError: mergeError ?? (hydrated.writable
            ? saveDefinitionLibrary(library, true) ?? hydrated.error
            : (hydrated.error ?? 'Saved checks could not be read or backed up. Existing storage has been preserved.')),
        });
      },
      (error: unknown) => {
        initialHydrationPending = false;
        console.warn('[validation] Failed to hydrate saved definitions:', error);
        set({
          validationDefinitionsHydrating: false,
          validationDefinitionsWritable: false,
          validationDefinitionsError: 'Saved checks could not be loaded. Existing storage has been preserved.',
        });
      },
    );
  }
  function commit(library: DefinitionLibrary): boolean {
    const error = checkDefinitionLibrary(library);
    if (error) { set({ validationDefinitionsError: error }); return false; }
    // Codec registration can finish before the saved definitions are merged.
    const saveError = initialHydrationPending ? null : saveDefinitionLibrary(library, get().validationDefinitionsWritable);
    set({ validationDefinitions: library, validationDefinitionsError: saveError });
    if (saveError && !isDefinitionLibraryRuntimeLoaded() && !needsInitialHydration && !deferredPersistScheduled) {
      deferredPersistScheduled = true;
      void ensureDefinitionLibraryRuntime().then(
        () => {
          deferredPersistScheduled = false;
          const live = get();
          set({ validationDefinitionsError: saveDefinitionLibrary(live.validationDefinitions, live.validationDefinitionsWritable) });
        },
        (err: unknown) => {
          deferredPersistScheduled = false;
          console.warn('[validation] Deferred save failed to load codec:', err);
        },
      );
    }
    return true;
  }
  function project(kind: DefinitionKind): void {
    const entry = activeDefinition(get().validationDefinitions, kind);
    get().clearIdsValidationReport();
    set({ validationDefinitionRevision: get().validationDefinitionRevision + 1, idsLoading: false, idsProgress: null });
    if (kind === 'rules') set({ validationRuleSetDraft: entry?.kind === 'rules' ? entry.file : null, validationRuleSetEditing: true });
    else {
      get().setIdsDocument(entry?.kind === 'ids' ? entry.document : null);
      set({ idsAuditing: false });
    }
  }
  return {
  validationDefinitions: loaded.library,
  validationDefinitionsError: loaded.error,
  validationDefinitionsWritable: loaded.writable,
  validationDefinitionsHydrating: needsInitialHydration,
  validationDefinitionRevision: 0,
  refreshValidationDefinitions: () => {
    if (initialHydrationPending) return; // The pending read will merge the latest stored definitions.
    if (!isDefinitionLibraryRuntimeLoaded() && hasStoredDefinitionLibrary()) {
      set({ validationDefinitionsHydrating: true });
      void ensureDefinitionLibraryRuntime().then(
        () => get().refreshValidationDefinitions(),
        (error: unknown) => {
          console.warn('[validation] Failed to hydrate saved definitions:', error);
          set({
            validationDefinitionsHydrating: false,
            validationDefinitionsWritable: false,
            validationDefinitionsError: 'Saved checks could not be loaded. Existing storage has been preserved.',
          });
        },
      );
      return;
    }
    const previous = get().validationDefinitions;
    const loaded = loadDefinitionLibrary();
    set({
      validationDefinitions: loaded.library,
      validationDefinitionsError: loaded.error,
      validationDefinitionsWritable: loaded.writable,
      validationDefinitionsHydrating: false,
    });
    for (const kind of ['rules', 'ids'] as const) {
      if (!sameReportEvidence(activeDefinition(previous, kind), activeDefinition(loaded.library, kind))) project(kind);
    }
  },
  addValidationDefinition: (definition, existingId, options) => {
    const library = get().validationDefinitions;
    const existing = existingId ? library.entries.find(entry => entry.id === existingId && entry.kind === definition.kind) : undefined;
    if (existingId && !existing) return false;
    // Replacing an entry in place always re-projects it; only a new entry may stay inactive.
    const activate = existing !== undefined || (options?.activate ?? true);
    const entry: ValidationDefinition = { ...definition, id: existingId ?? crypto.randomUUID() };
    const next = { ...library, entries: existing ? library.entries.map(candidate => candidate.id === existing.id ? entry : candidate) : [...library.entries, entry],
      active: activate ? { ...library.active, [entry.kind]: entry.id } : library.active };
    if (!commit(next)) return false;
    if (activate) {
      touchedActive[entry.kind] = true;
      project(entry.kind);
    }
    return true;
  },
  selectValidationDefinition: (id) => {
    const library = get().validationDefinitions;
    const entry = library.entries.find(candidate => candidate.id === id);
    if (!entry) return;
    if (commit({ ...library, active: { ...library.active, [entry.kind]: id } })) {
      touchedActive[entry.kind] = true;
      project(entry.kind);
    }
  },
  removeValidationDefinition: (id) => {
    const library = get().validationDefinitions;
    const entry = library.entries.find(candidate => candidate.id === id);
    if (!entry) return;
    const entries = library.entries.filter(candidate => candidate.id !== id);
    const replacing = library.active[entry.kind] === id;
    const active = replacing ? { ...library.active, [entry.kind]: entries.find(candidate => candidate.kind === entry.kind)?.id ?? null } : library.active;
    if (commit({ ...library, entries, active }) && replacing) {
      touchedActive[entry.kind] = true;
      project(entry.kind);
    }
  },
  deactivateValidationDefinition: (kind) => {
    const library = get().validationDefinitions;
    if (commit({ ...library, active: { ...library.active, [kind]: null } })) {
      touchedActive[kind] = true;
      project(kind);
    }
  },
  validationRuleSetDraft: first?.kind === 'rules' ? first.file : null,
  validationRuleSetEditing: false,
  setValidationRuleSetDraft: (file) => {
    const library = get().validationDefinitions;
    const active = activeDefinition(library, 'rules');
    if (!active) { get().addValidationDefinition({ kind: 'rules', file }); return; }
    const entries = library.entries.map(entry => entry.id === active.id ? { id: entry.id, kind: 'rules' as const, file } : entry);
    if (commit({ ...library, entries })) {
      touchedActive.rules = true;
      set({ validationRuleSetDraft: file, validationDefinitionRevision: get().validationDefinitionRevision + 1 });
    }
  },
  setValidationRuleSetEditing: (editing) => set({ validationRuleSetEditing: editing }),
  clearValidationRuleSetDraft: () => {
    const library = get().validationDefinitions;
    // Closing the editor deactivates its draft, not an IDS report that may
    // be displayed in the same panel. The saved definitions remain reusable.
    if (commit({ ...library, active: { ...library.active, rules: null } })) {
      touchedActive.rules = true;
      set({
        validationRuleSetDraft: null, validationRuleSetEditing: false,
        validationDefinitionRevision: get().validationDefinitionRevision + 1,
      });
    }
  },
}; };

export const validationDraftTeardown = defineSliceTeardown(
  'validationDraftSlice',
  // The persisted definition library and its monotonic completion owner
  // survive model/session changes, like the manual checklist library.
  ['validationRuleSetDraft', 'validationRuleSetEditing'],
  {
    'session-reset': notApplicable,
    'model-removed': notApplicable,
    'all-models-cleared': () => ({ validationRuleSetDraft: null, validationRuleSetEditing: false }),
  },
);
