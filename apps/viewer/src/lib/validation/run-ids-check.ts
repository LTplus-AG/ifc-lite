/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createTranslationService, validateIDS, type IDSDocument, type IDSValidationReport, type SupportedLocale, type ValidationProgress } from '@ifc-lite/ids';
import { assertParsedEntities, IfcInputError, type IfcDataStore } from '@ifc-lite/parser';
import { captureValidationRefusal } from '@/lib/capture-validation-refusals';
import { RefusalError } from '@/lib/refusal';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { scopedIdsAccessor } from '@/lib/ids/scoped-accessor';
import { createDataAccessor } from '@/hooks/ids/idsDataAccessor';
import { canUseIdsWorker } from '@/hooks/ids/canUseIdsWorker';
import { runValidationInWorker } from '@/hooks/ids/idsWorkerClient';
import { snapshotPropertyOverlay, snapshotEntityVisibility } from '@/lib/ids/property-overlay-snapshot';
import { getWholeSourceForWorker } from '@/lib/overlay-parse';
import { validationReportSnapshot, type ReportScopeModel } from './reports/history';

interface EvaluateIdsCheckOptions {
  document: IDSDocument;
  modelId: string;
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView | null;
  locale: SupportedLocale;
  signal?: AbortSignal;
  onProgress?: (progress: ValidationProgress) => void;
  includePassingEntities?: boolean;
  /** Model-local candidate IDs captured for a filtered run; undefined is the whole model. */
  entityIds?: readonly number[];
}

export interface RunIdsCheckOptions extends EvaluateIdsCheckOptions {
  models: ReadonlyMap<string, ReportScopeModel>;
  snapshotId?: string;
}

export function throwIfCheckAborted(signal?: AbortSignal, original?: IfcDataStore): void {
  if (signal?.aborted) throw new DOMException('Validation cancelled', 'AbortError');
  // A worker or an edited export will parse its own copy. Check the original before handing it off.
  if (!original) return;
  try {
    assertParsedEntities(original, 'check');
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    throw new RefusalError(captureValidationRefusal('validation.modelInput'));
  }
}

/** Execute one native IDS check without publishing UI state or recoloring.
 * Cancellation never starts a fallback. Main-thread validation checks the
 * signal when the validator reports progress. */
export async function runIdsCheck(options: RunIdsCheckOptions) {
  const { modelId, dataStore, signal } = options;
  throwIfCheckAborted(signal);
  const entityIds = options.entityIds?.slice();
  const reportModels = new Map([...options.models].map(([id, model]) => [id, { ...model }]));
  const evaluatedModel = reportModels.get(modelId);
  if (evaluatedModel) reportModels.set(modelId, { ...evaluatedModel, ifcDataStore: dataStore });
  const report = await evaluateIdsCheck({ ...options, entityIds });
  return { report, snapshot: validationReportSnapshot(report, reportModels, options.snapshotId ?? 'run') };
}

/** Run the same evaluator without creating a report-history snapshot. */
export async function evaluateIdsCheck(options: EvaluateIdsCheckOptions) {
  const { document, modelId, dataStore, mutationView, locale, signal, entityIds, includePassingEntities = true } = options;
  throwIfCheckAborted(signal);
  const schemaVersion = dataStore.schemaVersion || 'IFC4';
  const onProgress = (progress: ValidationProgress) => {
    if (!signal?.aborted) options.onProgress?.(progress);
  };
  let report: IDSValidationReport | undefined;
  if (canUseIdsWorker(dataStore)) {
    throwIfCheckAborted(signal, dataStore);
    try {
      const editedView = mutationView?.hasPendingChanges() ? mutationView : undefined;
      report = await runValidationInWorker({
        source: getWholeSourceForWorker(dataStore), document, schemaVersion, modelId, locale,
        includePassingEntities, entityIds,
        propertyOverlay: editedView ? snapshotPropertyOverlay(editedView) : undefined,
        entityVisibility: editedView ? snapshotEntityVisibility(editedView) : undefined,
        signal, onProgress,
      });
    } catch (error) {
      // The worker can signal cancellation independently of the caller's
      // controller. Both forms terminate rather than validate a second time.
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      console.warn('[IDS] Worker validation failed; falling back to main thread.', error);
    }
  }
  throwIfCheckAborted(signal);
  if (!report) {
    const accessor = scopedIdsAccessor(createDataAccessor(dataStore, modelId, mutationView), entityIds);
    report = await validateIDS(document, accessor, {
      modelId, schemaVersion, entityCount: entityIds === undefined ? dataStore.entityCount || accessor.getAllEntityIds().length : accessor.getAllEntityIds().length,
    }, {
      translator: createTranslationService(locale),
      onProgress: (progress) => {
        throwIfCheckAborted(signal);
        onProgress(progress);
      },
      includePassingEntities,
    }).catch((error: unknown) => {
      if (!(error instanceof IfcInputError)) throw error;
      throw new RefusalError(captureValidationRefusal('validation.modelInput'));
    });
  }
  throwIfCheckAborted(signal);
  if (entityIds !== undefined) report.targetScope = { kind: 'subset', entityCount: report.modelInfo.find(model => model.modelId === modelId)?.entityCount ?? 0 };
  return report;
}
