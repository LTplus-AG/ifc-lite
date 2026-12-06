/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sameReportEvidence } from '@/lib/flow/report-provenance';
import type { StateCreator } from 'zustand';
import { initialContentStatus, type ContentCommitReceipt, type ContentStatus } from '@/lib/storage/content-library';
import { createLazyContentLibrary } from '@/lib/storage/content-library-lazy';
import type { SavedValidationReport, ValidationReportSnapshot } from '@/lib/validation/reports/history';

export interface ValidationReportsSlice {
  savedValidationReports: SavedValidationReport[];
  validationReportsStorage: ContentStatus;
  initializeValidationReports: () => Promise<boolean>;
  refreshValidationReports: (committed?: readonly ContentCommitReceipt[]) => Promise<boolean>;
  restoreValidationReports: () => Promise<boolean>;
  retryValidationReportsSave: () => Promise<boolean>;
  saveValidationReport: (snapshot: ValidationReportSnapshot, name?: string) => Promise<string | null>;
  saveValidationReportEntry: (entry: SavedValidationReport) => Promise<string | null>;
  stageValidationReport: (entry: SavedValidationReport) => void;
  renameValidationReport: (id: string, name: string) => Promise<boolean>;
  removeValidationReport: (id: string) => Promise<boolean>;
}

export const createValidationReportsSlice: StateCreator<ValidationReportsSlice, [], [], ValidationReportsSlice> = (set, get) => {
  let normalizeReport: ((entry: SavedValidationReport) => SavedValidationReport | null) | null = null;
  const library = createLazyContentLibrary<SavedValidationReport>(
    'validation',
    'ifc-lite-validation-reports-v1',
    () => Promise.all([
      import('@/lib/validation/reports/persistence'),
      import('@/lib/validation/reports/history'),
    ]).then(([persistence, history]) => {
      normalizeReport = (entry) => (history.validateSavedReport(entry) ? history.savedReportWithProvenance(entry) : null);
      return persistence.validationContent;
    }),
    () => get().savedValidationReports,
    (entries, status) => set({ savedValidationReports: entries, validationReportsStorage: status }),
    { normalizeStaged: (def, entry) => (normalizeReport ? normalizeReport(entry) : def.decode(entry)) },
  );
  return {
    savedValidationReports: [], validationReportsStorage: initialContentStatus(),
    initializeValidationReports: library.initialize, refreshValidationReports: library.refresh,
    restoreValidationReports: library.restore,
    retryValidationReportsSave: library.retry,
    stageValidationReport: entry => { library.stage(entry.id, entry); },
    saveValidationReport: async (snapshot, name) => {
      const { newSavedReport } = await import('@/lib/validation/reports/history');
      return get().saveValidationReportEntry(newSavedReport(snapshot, name));
    },
    saveValidationReportEntry: async (raw) => {
      const { validateSavedReport, savedReportWithProvenance } = await import('@/lib/validation/reports/history');
      if (!validateSavedReport(raw)) { console.warn('[Validation reports] Refusing invalid report'); return null; }
      const entry = savedReportWithProvenance(raw);
      const existing = get().savedValidationReports.find(report => report.id === entry.id);
      if (existing && !sameReportEvidence({ ...existing, name: entry.name }, entry)) {
        console.warn('[Validation reports] Refusing conflicting evidence ID', entry.id); return null;
      }
      const saved = await library.put(entry.id, entry);
      if (!saved && get().validationReportsStorage.items[entry.id] === 'invalid') return null;
      // The ID also identifies memory-only evidence, so a retry cannot duplicate it.
      return entry.id;
    },
    renameValidationReport: (id, name) => {
      const entry = get().savedValidationReports.find(report => report.id === id);
      return entry && name.trim() ? library.put(id, { ...entry, name: name.trim() }) : Promise.resolve(false);
    },
    removeValidationReport: id => library.put(id, null),
  };
};
