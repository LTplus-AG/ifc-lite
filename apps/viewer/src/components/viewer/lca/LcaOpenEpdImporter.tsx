/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-file openEPD JSON importer for the LCA panel: file picker + drag-and-drop,
 * imported file chips, loaded EPD list with publisher and validity date (flagging
 * expired EPDs), and clear structured diagnostics for missing units, modules, or
 * indicators. Files stay strictly in memory in the user's browser session.
 */

import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { AlertTriangle, FileJson2, Trash2, Upload, X } from 'lucide-react';
import {
  isValidityExpired,
  type OpenEpdDiagnosticCode,
  type OpenEpdFileInput,
  type OpenEpdImportResult,
} from '@ifc-lite/lca';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n';

const DIAG_KEYS: Record<OpenEpdDiagnosticCode, TranslationKey> = {
  'invalid-json': 'lcaPanel.openepd.diag.invalidJson',
  'not-openepd': 'lcaPanel.openepd.diag.notOpenEpd',
  'missing-unit': 'lcaPanel.openepd.diag.missingUnit',
  'unsupported-unit': 'lcaPanel.openepd.diag.unsupportedUnit',
  'missing-indicator': 'lcaPanel.openepd.diag.missingIndicator',
  'missing-modules': 'lcaPanel.openepd.diag.missingModules',
  expired: 'lcaPanel.openepd.diag.expired',
  'duplicate-id': 'lcaPanel.openepd.diag.duplicateId',
};

interface Props {
  files: readonly OpenEpdFileInput[];
  importResult: OpenEpdImportResult | null;
  onAddFiles: (files: readonly OpenEpdFileInput[]) => void;
  onRemoveFile: (fileName: string) => void;
  onClearFiles: () => void;
}

async function readBrowserFiles(fileList: FileList | readonly File[]): Promise<OpenEpdFileInput[]> {
  const list = Array.from(fileList);
  const results: OpenEpdFileInput[] = [];
  for (const file of list) {
    const content = await file.text();
    results.push({ fileName: file.name, content });
  }
  return results;
}

export function LcaOpenEpdImporter({ files, importResult, onAddFiles, onRemoveFile, onClearFiles }: Props) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = async (selected: FileList | null) => {
    if (!selected || selected.length === 0) return;
    const loaded = await readBrowserFiles(selected);
    onAddFiles(loaded);
  };

  const onInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    void handleFiles(e.target.files);
    e.target.value = '';
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    void handleFiles(e.dataTransfer.files);
  };

  const errors = importResult?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = importResult?.diagnostics.filter((d) => d.severity === 'warning') ?? [];
  const materials = importResult?.dataset?.materials ?? [];

  return (
    <div className="space-y-2 text-xs" data-testid="lca-openepd-importer">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`rounded border border-dashed p-2.5 transition-colors ${
          dragging ? 'border-primary bg-primary/5' : 'border-border bg-muted/20'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".json,application/json"
          multiple
          onChange={onInputChange}
          aria-label={t('lcaPanel.openepd.chooseFiles')}
          className="sr-only"
          data-testid="lca-openepd-file-input"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium text-foreground">{t('lcaPanel.openepd.dropTitle')}</p>
            <p className="text-[11px] text-muted-foreground">{t('lcaPanel.openepd.dropHint')}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 gap-1"
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
            {t('lcaPanel.openepd.chooseFiles')}
          </Button>
        </div>
      </div>

      {files.length > 0 && (
        <div className="space-y-1.5 rounded border border-border/70 bg-muted/20 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-muted-foreground">
              {t('lcaPanel.openepd.filesSummary', {
                files: files.length,
                epds: importResult?.loadedEntries ?? 0,
              })}
            </span>
            <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-[11px]" onClick={onClearFiles}>
              <Trash2 className="h-3 w-3" />
              {t('lcaPanel.openepd.clearAll')}
            </Button>
          </div>
          <ul className="flex flex-wrap gap-1" data-testid="lca-openepd-files">
            {files.map((file) => (
              <li
                key={file.fileName}
                className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
              >
                <FileJson2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{file.fileName}</span>
                <IconButton
                  label={t('lcaPanel.openepd.removeFile', { file: file.fileName })}
                  size="icon-sm"
                  variant="ghost"
                  className="h-4 w-4"
                  onClick={() => onRemoveFile(file.fileName)}
                >
                  <X className="h-3 w-3" />
                </IconButton>
              </li>
            ))}
          </ul>
        </div>
      )}

      {materials.length > 0 && (
        <ul className="max-h-36 space-y-1 overflow-auto rounded border border-border/70 p-2" data-testid="lca-openepd-list">
          {materials.map((m) => {
            const expired = isValidityExpired(m.validUntil);
            return (
              <li key={m.code} className="space-y-0.5 border-b border-border/50 pb-1 last:border-b-0 last:pb-0">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-medium text-foreground">{m.name.en ?? m.name.de}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{m.unit}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                  <span>{m.publisher ?? t('lcaPanel.openepd.unknownPublisher')}</span>
                  <span>
                    {m.validUntil
                      ? t('lcaPanel.openepd.validUntil', { date: m.validUntil })
                      : t('lcaPanel.openepd.noValidity')}
                  </span>
                  {expired && (
                    <Badge variant="outline" className="border-warn text-[10px] text-warn" data-testid="lca-openepd-expired">
                      {t('lcaPanel.openepd.expiredBadge')}
                    </Badge>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {(errors.length > 0 || warnings.length > 0) && (
        <div
          role={errors.length > 0 ? 'alert' : 'status'}
          className="space-y-1 rounded border border-border/70 bg-muted/20 p-2"
          data-testid="lca-openepd-diagnostics"
        >
          <div className="flex items-center gap-1 font-medium text-foreground">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" />
            <span>{t('lcaPanel.openepd.diagnosticsTitle')}</span>
          </div>
          <ul className="space-y-0.5 text-[11px]">
            {[...errors, ...warnings].map((diag, i) => (
              <li
                key={`${diag.fileName}:${diag.code}:${i}`}
                className={diag.severity === 'error' ? 'text-destructive' : 'text-warn'}
              >
                <span className="font-medium">
                  {diag.entryName ? `${diag.fileName} (${diag.entryName})` : diag.fileName}:
                </span>{' '}
                {t(DIAG_KEYS[diag.code])}
                {diag.code === 'unsupported-unit' || diag.code === 'expired' ? ` (${diag.message})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
