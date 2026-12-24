/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CsvConnector, DataMapping, ImportProgress, ImportStats } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { featureRefusal } from '@/lib/feature-refusals';
import { refusalFrom, type Refusal } from '@/lib/refusal';
import { recordRun } from '@/lib/model-placement/history';
import { csvImportRefusal } from './csv-import-refusal';

interface CsvImportDraft {
  connector: CsvConnector | null;
  content: string;
  canEdit: boolean;
  modelId: string;
  isCurrent: () => boolean;
  mapping: () => DataMapping | null;
  processing: (value: boolean) => void;
  stats: (value: ImportStats | null) => void;
  progress: (value: ImportProgress | null) => void;
  error: (value: Refusal | null) => void;
  dirty: (value: boolean) => void;
}

/** Retired completions cannot disable a retry or replace a newer draft's UI. */
export async function importCsvDraft(p: CsvImportDraft): Promise<void> {
  if (!p.connector || !p.content || !p.canEdit || !p.isCurrent()) return;
  p.processing(true); p.stats(null); p.progress(null); p.error(null);
  try {
    const mapping = p.mapping();
    if (!mapping) { p.error(featureRefusal('csv.mapping')); return; }
    const result = await p.connector.importAsync(p.content, mapping, progress => {
      if (p.isCurrent()) p.progress(progress);
    }, {
      // Always record writes already applied, including partial batches before cancellation.
      onApplied: recordRun(useViewerStore.getState, p.modelId),
    });
    if (!p.isCurrent()) return;
    p.stats(result); p.progress(null); p.dirty(result.errors.length > 0);
    const refused = csvImportRefusal(result);
    if (refused) p.error(refused);
  } catch (error) {
    console.error('Import failed:', error);
    if (p.isCurrent()) p.error(featureRefusal('csv.importFailed', { reason: refusalFrom(error) }));
  } finally {
    if (p.isCurrent()) p.processing(false);
  }
}
