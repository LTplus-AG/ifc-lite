/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CostCsvImportDialog — documented CSV import for IFC 5D cost schedules,
 * showing valid rows, model-resolved quantities, and clear per-row line errors
 * before writing via the same atomic IFC cost writer.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { useChanged } from '@/hooks/useChanged';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { useViewerStore } from '@/store';
import { getAllModelEntries } from '@/sdk/adapters/model-compat';
import { normalizeMutationModelId } from '@/sdk/adapters/mutation-view';
import { downloadFile, sanitizeFilename } from '@/lib/export/download';
import { decodeScheduleFileBytes } from '@/components/viewer/schedule/import/decode-text';
import { basisUnitSymbol } from '@/lib/cost/cost-estimate-generator';
import {
  COST_CSV_SAMPLE,
  csvRowsToWriteItems,
  parseCostCsv,
  type CostCsvRowIssue,
  type ParsedCostCsvResult,
  type ParsedCostCsvRow,
} from '@/lib/cost/cost-csv-import';
import {
  checkCostAuthoringEligibility,
  commitCostEstimate,
  isValidCurrencyCode,
} from '@/lib/cost/cost-estimate-writer';
import { CostCurrencyField } from './CostCurrencyField';
import { costAuthoringBlockMessage, formatPartialCoverageDescription } from './cost-authoring-ui';

export interface CostCsvImportDialogProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  defaultModelId?: string;
  onImported?: (modelId: string, firstItemExpressId?: number) => void;
}

export function CostCsvImportDialog({
  open,
  onOpenChange,
  defaultModelId,
  onImported,
}: CostCsvImportDialogProps) {
  const { t, locale } = useTranslation();
  const models = useViewerStore(s => s.models);
  const ifcDataStore = useViewerStore(s => s.ifcDataStore);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const mutationViews = useViewerStore(s => s.mutationViews);
  const editEnabled = useViewerStore(s => s.editEnabled);
  const canCollabEdit = useViewerStore(s => s.canCollabEdit);
  const serverPropertiesRuns = useViewerStore(s => s.serverPropertiesRuns);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelEntries = useMemo(
    () => getAllModelEntries({ models, ifcDataStore }).map(([, model]) => model),
    [models, ifcDataStore],
  );
  const fallbackModelId = defaultModelId ?? activeModelId ?? modelEntries[0]?.id ?? '';

  const [selectedModelId, setSelectedModelId] = useState(fallbackModelId);
  const [currency, setCurrency] = useState('EUR');
  const [currencyCustomMode, setCurrencyCustomMode] = useState(false);
  const [scheduleName, setScheduleName] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (useChanged([open]) && open) {
    setSelectedModelId(fallbackModelId);
    setCurrency('EUR');
    setCurrencyCustomMode(false);
    setScheduleName('');
    setFileName(null);
    setCsvText(null);
    setSubmitError(null);
  }

  const effectiveModelId = modelEntries.some(m => m.id === selectedModelId) ? selectedModelId : fallbackModelId;
  const targetModel = modelEntries.find(m => m.id === effectiveModelId);
  const normalizedId = effectiveModelId ? normalizeMutationModelId({ models }, effectiveModelId) : '';
  const mutationView = normalizedId ? mutationViews.get(normalizedId) : undefined;

  const eligibility = useMemo(
    () => checkCostAuthoringEligibility(
      { editEnabled, canCollabEdit, models, ifcDataStore, serverPropertiesRuns, mutationViews },
      effectiveModelId || null,
    ),
    [editEnabled, canCollabEdit, models, ifcDataStore, serverPropertiesRuns, mutationViews, effectiveModelId],
  );

  const currencyCode = currency.trim().toUpperCase();
  const currencyValid = isValidCurrencyCode(currencyCode);

  const parsed: ParsedCostCsvResult | null = useMemo(() => {
    if (csvText === null) return null;
    return parseCostCsv(csvText, {
      defaultCurrency: currencyValid ? currencyCode : 'EUR',
      store: targetModel?.ifcDataStore,
      view: mutationView,
    });
  }, [csvText, currencyCode, currencyValid, targetModel?.ifcDataStore, mutationView]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSubmitError(null);
    const safeName = sanitizeFilename(file.name, { fallback: 'cost.csv', maxLength: 120 });
    const reader = new FileReader();
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer)) return;
      setFileName(safeName);
      setCsvText(decodeScheduleFileBytes(reader.result));
      if (!scheduleName.trim()) {
        setScheduleName(safeName.replace(/\.[^.]+$/, ''));
      }
    };
    reader.readAsArrayBuffer(file);
  }, [scheduleName]);

  const handleDownloadSample = useCallback(() => {
    downloadFile(COST_CSV_SAMPLE, 'cost-estimate-sample.csv', 'text/csv;charset=utf-8');
  }, []);

  const formatIssue = (issue: CostCsvRowIssue): string => {
    switch (issue.code) {
      case 'missing-name-and-class': return t('costEstimate.csv.errMissingNameAndClass', { line: issue.line });
      case 'invalid-unit': return t('costEstimate.csv.errInvalidUnit', { line: issue.line, value: issue.value ?? '' });
      case 'invalid-quantity': return t('costEstimate.csv.errInvalidQuantity', { line: issue.line, value: issue.value ?? '' });
      case 'invalid-rate': return t('costEstimate.csv.errInvalidRate', { line: issue.line, value: issue.value ?? '' });
      case 'invalid-currency': return t('costEstimate.csv.errInvalidCurrency', { line: issue.line, value: issue.value ?? '' });
      case 'missing-model-quantity': return t('costEstimate.csv.warnMissingModelQuantity', { line: issue.line, value: issue.value ?? '' });
    }
  };

  const blockedMessage = useMemo(
    () => costAuthoringBlockMessage(eligibility, t) ?? null,
    [eligibility, t],
  );

  const canSubmit = Boolean(eligibility.eligible && currencyValid && parsed && parsed.rows.length > 0);

  const formatPartialCsvDescription = useCallback((row: ParsedCostCsvRow): string | undefined => {
    if (!row.partialCoverage || row.basis === 'count') return undefined;
    return formatPartialCoverageDescription(
      row.partialCoverage.measuredCount,
      row.partialCoverage.totalCount,
      row.partialCoverage.missingCount,
      row.basis,
      locale,
      t,
    );
  }, [t, locale]);

  const handleImport = useCallback(() => {
    if (!canSubmit || !parsed || !effectiveModelId) return;
    try {
      const items = csvRowsToWriteItems(parsed.rows, formatPartialCsvDescription);
      const result = commitCostEstimate(useViewerStore, effectiveModelId, {
        scheduleName: scheduleName.trim() || t('costEstimate.csv.scheduleNameDefault'),
        items,
      });
      toast.success(t('costEstimate.csv.importedToast', { count: items.length }));
      onImported?.(result.modelId, result.itemExpressIds[0]);
      onOpenChange(false);
    } catch (err) {
      setSubmitError(t('costEstimate.csv.importFailed', { reason: err instanceof Error ? err.message : String(err) }));
    }
  }, [canSubmit, parsed, effectiveModelId, formatPartialCsvDescription, scheduleName, t, onImported, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-5/6 max-w-2xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-primary" aria-hidden="true" />
            {t('costEstimate.csv.title')}
          </DialogTitle>
          <DialogDescription>{t('costEstimate.csv.description')}</DialogDescription>
        </DialogHeader>

        <HiddenFileInput ref={fileInputRef} accept=".csv,.txt" onChange={handleFileChange} />

        {blockedMessage ? (
          <div role="alert" className="flex items-start gap-2.5 rounded-md border border-warn-border bg-warn-surface p-3 text-xs">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
            <span>{blockedMessage}</span>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{t('costEstimate.csv.formatHeading')}</span>
                <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-2 text-2xs" onClick={handleDownloadSample}>
                  <Download className="h-3 w-3" aria-hidden="true" />
                  {t('costEstimate.csv.downloadSample')}
                </Button>
              </div>
              <p className="text-muted-foreground">{t('costEstimate.csv.formatHint')}</p>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              {modelEntries.length > 1 && (
                <div className="grid gap-1 sm:col-span-4">
                  <Label htmlFor="cost-csv-model">{t('costEstimate.dialog.modelLabel')}</Label>
                  <Select value={effectiveModelId} onValueChange={setSelectedModelId}>
                    <SelectTrigger id="cost-csv-model" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {modelEntries.map(m => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className={modelEntries.length > 1 ? 'grid gap-1 sm:col-span-5' : 'grid gap-1 sm:col-span-8'}>
                <Label htmlFor="cost-csv-name">{t('costEstimate.dialog.scheduleNameLabel')}</Label>
                <Input
                  id="cost-csv-name"
                  className="h-8 text-xs"
                  placeholder={t('costEstimate.csv.scheduleNameDefault')}
                  value={scheduleName}
                  onChange={e => setScheduleName(e.target.value)}
                />
              </div>
              <div className={modelEntries.length > 1 ? 'sm:col-span-3' : 'sm:col-span-4'}>
                <CostCurrencyField
                  id="cost-csv-currency"
                  currency={currency}
                  customMode={currencyCustomMode}
                  valid={currencyValid}
                  onSelectPreset={(code) => {
                    setCurrencyCustomMode(false);
                    setCurrency(code);
                  }}
                  onSelectOther={() => {
                    setCurrencyCustomMode(true);
                    setCurrency('');
                  }}
                  onCustomChange={setCurrency}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => fileInputRef.current?.click()} className="gap-1.5">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                {t('costEstimate.csv.chooseFile')}
              </Button>
              {fileName && (
                <span className="text-xs text-muted-foreground">{t('costEstimate.csv.fileSelected', { name: fileName })}</span>
              )}
            </div>

            {parsed && (
              <div className="grid gap-2 text-xs">
                {parsed.fatalError === 'empty-file' && (
                  <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-destructive">
                    {t('costEstimate.csv.fatalEmpty')}
                  </div>
                )}
                {parsed.fatalError === 'missing-required-columns' && (
                  <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-destructive">
                    {t('costEstimate.csv.fatalColumns')}
                  </div>
                )}

                {!parsed.fatalError && (
                  <div className="flex flex-wrap gap-3">
                    <span className="font-medium text-foreground">
                      {t('costEstimate.csv.validSummary', { count: parsed.rows.length })}
                    </span>
                    {parsed.errors.length > 0 && (
                      <span className="text-destructive">
                        {t('costEstimate.csv.errorSummary', { count: parsed.errors.length })}
                      </span>
                    )}
                    {parsed.warnings.length > 0 && (
                      <span className="text-warn">
                        {t('costEstimate.csv.warningSummary', { count: parsed.warnings.length })}
                      </span>
                    )}
                  </div>
                )}

                {parsed.errors.length > 0 && (
                  <ul role="alert" className="max-h-28 space-y-1 overflow-y-auto rounded-md border border-destructive/40 bg-destructive/5 p-2 text-2xs text-destructive">
                    {parsed.errors.map((issue, idx) => (
                      <li key={`${issue.line}-${issue.code}-${idx}`}>{formatIssue(issue)}</li>
                    ))}
                  </ul>
                )}

                {parsed.warnings.length > 0 && (
                  <ul className="max-h-24 space-y-1 overflow-y-auto rounded-md border border-warn-border bg-warn-surface p-2 text-2xs text-warn">
                    {parsed.warnings.map((issue, idx) => (
                      <li key={`${issue.line}-${issue.code}-${idx}`}>{formatIssue(issue)}</li>
                    ))}
                  </ul>
                )}

                {parsed.rows.length > 0 && (
                  <div className="max-h-48 overflow-auto rounded-md border border-border">
                    <table className="w-full border-collapse text-xs">
                      <thead className="sticky top-0 border-b border-border bg-muted/90 text-left text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-2 py-1.5">{t('costEstimate.dialog.colGroup')}</th>
                          <th className="px-2 py-1.5 text-right">{t('costEstimate.dialog.colQuantity')}</th>
                          <th className="px-2 py-1.5 text-right">{t('costEstimate.dialog.colRate')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {parsed.rows.map(row => {
                          const sym = basisUnitSymbol(row.basis);
                          return (
                            <tr key={row.line}>
                              <td className="px-2 py-1">
                                <span className="font-medium">{row.name}</span>
                                {row.ifcClass && row.ifcClass !== row.name && (
                                  <span className="ml-1.5 font-mono text-2xs text-muted-foreground">{row.ifcClass}</span>
                                )}
                              </td>
                              <td className="px-2 py-1 text-right tabular-nums">
                                {row.quantity !== null ? (
                                  <>
                                    {formatLocaleNumber(locale, row.quantity, { maximumFractionDigits: 2 })}
                                    {sym ? ` ${sym}` : ''}
                                    {row.quantitySource === 'model' && (
                                      <span className="ml-1 text-2xs text-muted-foreground">
                                        ({t('costEstimate.csv.quantityFromModel')})
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="text-warn">{t('costEstimate.dialog.quantityMissing')}</span>
                                )}
                              </td>
                              <td className="px-2 py-1 text-right font-mono tabular-nums">
                                {formatLocaleNumber(locale, row.rate, { maximumFractionDigits: 2 })} {row.currency}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {submitError && <div role="alert" className="text-xs text-destructive">{submitError}</div>}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button onClick={handleImport} disabled={!canSubmit}>
            <Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {t('costEstimate.csv.submitButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
