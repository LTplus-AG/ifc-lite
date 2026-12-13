/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure saved-validation-report envelope helpers (#6500). Kept separate from
 * `history.ts` so `validationReportsSlice` never pulls `ids-report.ts` and
 * `@ifc-lite/ids` into the viewer's cold-boot closure.
 */

import type { AutomationReportProvenance } from '../../flow/report-provenance';
import type { SavedValidationReport, ValidationReportSnapshot } from '@ifc-lite/sdk/review';

export { validateSavedReport, type SavedValidationReport, type ValidationReportSnapshot } from '@ifc-lite/sdk/review';

/** Names, scope and timestamp distinguish repeated runs of one check. */
export function savedReportLabel(entry: SavedValidationReport): string {
  return [entry.name, entry.snapshot.reportModels?.map((model) => model.name).join(', '), entry.snapshot.generatedAt].filter(Boolean).join(' · ');
}

/** Copy the evidence into a document. Later runs, history edits and deletion
 * cannot change an already inserted block; its own id always wins. */
export function savedReportBlock(entry: SavedValidationReport, blockId: string): ValidationReportSnapshot {
  return {
    ...structuredClone(entry.snapshot),
    id: blockId,
    savedReportId: entry.id,
    ...(entry.automation ? { automation: structuredClone(entry.automation) } : {}),
  };
}

/** Normalize earlier envelope-only provenance without changing original evidence dates. */
export function savedReportWithProvenance(entry: SavedValidationReport): SavedValidationReport {
  const automation = entry.automation ?? entry.snapshot.automation;
  return {
    ...structuredClone(entry),
    ...(automation ? {
      automation: structuredClone(automation),
      snapshot: { ...structuredClone(entry.snapshot), automation: structuredClone(automation) },
    } : {}),
  };
}

export function newSavedReport(snapshot: ValidationReportSnapshot, name?: string, automation?: AutomationReportProvenance): SavedValidationReport {
  const id = `validation-report-${crypto.randomUUID()}`;
  const source = snapshot.kind === 'manual-report' ? snapshot.checklistName : snapshot.sourceName;
  const metadata = automation ?? snapshot.automation;
  return {
    id,
    name: name?.trim() || source.trim() || 'Validation report',
    ...(metadata ? { automation: structuredClone(metadata) } : {}),
    snapshot: { ...structuredClone(snapshot), id, savedReportId: id, ...(metadata ? { automation: structuredClone(metadata) } : {}) },
  };
}
