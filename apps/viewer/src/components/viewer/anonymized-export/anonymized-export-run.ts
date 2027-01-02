/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Non-React glue between `exportAnonymizedSubset` (`@ifc-lite/export`) and
 * the viewer's ONE download path (`lib/export/download.ts`, per
 * `apps/viewer/AGENTS.md` "Save files through lib/export/download.ts").
 * Kept out of the dialog component so the download/filename logic is
 * testable without mounting React.
 */

import { requireStepExportBytes } from '@/lib/export/step-records-reason';
import type { AnonymizeOptions, AnonymizeResult } from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ConfirmOptions } from '@/components/ui/confirm-dialog';
import type { UseTranslationResult } from '@/i18n';
import { downloadFile, sanitizeFilename, stripExtension } from '@/lib/export/download';
import type { ExportWarning } from '@/lib/export/shown-warning';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { resolve as t } from '@/i18n/registry';
import { askBeforeExport } from '../ask-before-export';

export interface AnonymizedExportConfirmation {
  modelId: string;
  georefMutations: ReturnType<typeof useViewerStore.getState>['georefMutations'];
  t: UseTranslationResult['t'];
  confirmDialog: (options: ConfirmOptions) => Promise<boolean>;
}

export interface RunAnonymizedExportArgs {
  store: IfcDataStore;
  /**
   * User-chosen download stem (sanitized here). Deliberately NOT the model
   * name: a file called `<project>_anonymized.ifc` leaks what the content
   * was scrubbed of. The dialog prompts for it, defaulting to `anonymized`.
   */
  fileStem: string;
  includedIds: ReadonlySet<number>;
  options?: AnonymizeOptions;
  /** When supplied by the dialog, asks before downloading if relative positions are lost. */
  confirm?: AnonymizedExportConfirmation;
}

/** Filename stem shared by the `.ifc` export and the GUID-map download, so
 *  the two files a user downloads from one export are recognizably paired. */
export function anonymizedStem(fileStem: string): string {
  return sanitizeFilename(stripExtension(fileStem.trim()), { fallback: 'anonymized' });
}

/**
 * Run `exportAnonymizedSubset` and download the resulting STEP file as `<stem>.ifc`,
 * asking first when `confirm` is given and relative positions were lost (#16117).
 * Returns `null` if cancelled, otherwise the result and any remaining warnings.
 * The old->new GlobalId map is deliberately NOT offered for download here
 * (the CLI has `--guid-map` for local correlation).
 */
export async function runAnonymizedExport(
  args: RunAnonymizedExportArgs,
): Promise<{ result: AnonymizeResult; warnings: ExportWarning[] } | null> {
  const { result, filename } = await produceAnonymizedExport(args);
  // Loaded with the export, as its texts are not part of the startup code.
  const { exportWarnings } = await import('@/lib/export/export-warnings');
  let warnings = exportWarnings(result.stats);
  if (args.confirm) {
    const { modelId, georefMutations, t: translate, confirmDialog } = args.confirm;
    const remaining = await askBeforeExport(
      [{ name: filename, models: modelId, warnings }],
      georefMutations, translate, confirmDialog,
    );
    if (!remaining) return null;
    warnings = remaining[0];
    const live = useViewerStore.getState().models;
    if (live.size > 0) {
      const current = live.get(modelId);
      if (!current || current.ifcDataStore !== args.store) return null;
    }
  }
  if (hasUnboundedStreamingModel(useViewerStore.getState().models)) {
    throw new Error(t(UNBOUNDED_READ_ONLY_REASON));
  }
  downloadFile(result.content, filename, 'text/plain');
  return { result, warnings };
}

/** Same native anonymizer without a browser download side effect. */
export async function produceAnonymizedExport(args: RunAnonymizedExportArgs) {
  requireStepExportBytes(args.store);
  const { exportAnonymizedSubset } = await import('@/lib/export/step-export-runtime');
  return { result: exportAnonymizedSubset(args.store, args.includedIds, args.options), filename: `${anonymizedStem(args.fileStem)}.ifc` };
}
