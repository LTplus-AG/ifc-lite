/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ExportProgress, StepExportProgress } from '@ifc-lite/export';

/** Shared shape consumed by the export dialog's progress display. */
export function stepExportProgress(progress: StepExportProgress) {
  return {
    phase: progress.phase === 'preparing' ? 'Preparing export...'
      : progress.phase === 'entities' ? 'Processing entities...' : 'Assembling file...',
    percent: progress.percent,
    entitiesProcessed: progress.entitiesProcessed,
    entitiesTotal: progress.entitiesTotal,
  };
}

/** Format merged STEP exporter progress ticks for the dialog progress bar. */
export function formatMergedExportProgress(p: ExportProgress) {
  return {
    phase: p.phase === 'preparing' ? 'Preparing models...'
      : p.phase === 'entities' ? `Processing entities${p.currentModel ? ` (${p.currentModel})` : ''}...`
      : 'Assembling file...',
    percent: p.percent, entitiesProcessed: p.entitiesProcessed, entitiesTotal: p.entitiesTotal, currentModel: p.currentModel,
  };
}
