/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The outcome of Export modified IFC (#14871): the notice after the download, and the
 * exporter's warnings per written file, as the export dialog lists them under its result.
 */

import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { localeCount, useTranslation, type UseTranslationResult } from '@/i18n';
import { unrepresentedPsetsNote } from '@/lib/export/changed-model-export';
import type { ArtifactFile, SkippedModel } from '@/lib/export/model-changes';
import { useExportChangesWarnings } from './export-changes-warnings-store';
import { ExportWarningDetails } from './ExportWarningDetails';

/** Announce a finished export and open the list of its warnings. Only an export without any loss is a success. */
export function reportChangesExport(
  files: readonly ArtifactFile[], skipped: readonly SkippedModel[], changes: number, t: UseTranslationResult['t'],
): void {
  const unrepresented = files.reduce((n, file) => n + file.skippedCount, 0);
  const warned = files.filter((file) => file.warnings.length > 0)
    .map((file) => ({ modelId: file.modelId, filename: `${file.base}.${file.ext}`, warnings: file.warnings }));
  // The empty-pset note rides along: a skipped model must not hide it (#5201).
  const message = (skipped.length > 0
    ? t('notices.export.someSkipped', {
      exported: files.length, total: files.length + skipped.length, skipped: skipped.length, reason: skipped[0].reason,
    })
    : files.length === 1
      ? t('notices.export.file', { file: `${files[0].base}.${files[0].ext}`, count: changes })
      : t('notices.export.models', { models: files.length, count: changes })) + unrepresentedPsetsNote(unrepresented);
  // The dialog lists the warnings, so the notice stays the plain summary.
  if (skipped.length > 0 || unrepresented > 0 || warned.length > 0) toast.info(message);
  else toast.success(message);
  useExportChangesWarnings.setState({ files: warned });
}

/** Lists the warnings of the last export, under the file they belong to. */
export function ExportChangesWarnings() {
  const files = useExportChangesWarnings((s) => s.files);
  const onClose = () => useExportChangesWarnings.setState({ files: [] });
  const { t, locale } = useTranslation();
  const total = files.reduce((n, file) => n + file.warnings.length, 0);
  return (
    <Dialog open={files.length > 0} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-warn" aria-hidden="true" />
            {t('exportChangesButton.warningsTitle')}
          </DialogTitle>
          <DialogDescription>{t('exportChangesButton.warningsDescription', localeCount(locale, total))}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto">
          {files.map((file) => (
            <section key={file.modelId} aria-label={file.filename} className="space-y-1">
              <h3 className="truncate text-xs font-semibold" title={file.filename}>{file.filename}</h3>
              <ExportWarningDetails warnings={file.warnings} limit={5} open />
            </section>
          ))}
        </div>
        <DialogFooter><Button onClick={onClose}>{t('common.close')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
