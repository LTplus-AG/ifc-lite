/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CreateCostEstimateDialog — group a model's elements by IFC class (optionally
 * nested under each storey), inspect real model quantities with explicit
 * missing-quantity indicators, enter unit rates or fill clearly labelled
 * example rates, preview the live total, and write real IFC4/IFC4X3 cost data.
 */

import { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, Boxes, Calculator, Layers, Sparkles } from 'lucide-react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { useViewerStore } from '@/store';
import { getAllModelEntries } from '@/sdk/adapters/model-compat';
import { normalizeMutationModelId } from '@/sdk/adapters/mutation-view';
import {
  collectCostElementGroups,
  COMMON_CURRENCIES,
  computeEstimatePreview,
  exampleRateForClass,
  type CostGroupingMode,
  type CostQuantityBasis,
  type CostRowDraft,
} from '@/lib/cost/cost-estimate-generator';
import { CostEstimateRowsTable, CostGroupChoice, formatDecimalAmount } from './CostEstimateRowsTable';
import {
  checkCostAuthoringEligibility,
  commitCostEstimate,
  isValidCurrencyCode,
  type CostEstimateWriteItem,
} from '@/lib/cost/cost-estimate-writer';
import { costAuthoringBlockMessage } from './cost-authoring-ui';

export interface CreateCostEstimateDialogProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  defaultModelId?: string;
  onCreated?: (modelId: string, firstItemExpressId?: number) => void;
}

export function CreateCostEstimateDialog({
  open,
  onOpenChange,
  defaultModelId,
  onCreated,
}: CreateCostEstimateDialogProps) {
  const { t, locale } = useTranslation();
  const models = useViewerStore(s => s.models);
  const ifcDataStore = useViewerStore(s => s.ifcDataStore);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const mutationViews = useViewerStore(s => s.mutationViews);
  const mutationVersion = useViewerStore(s => s.mutationVersion);
  const editEnabled = useViewerStore(s => s.editEnabled);
  const canCollabEdit = useViewerStore(s => s.canCollabEdit);
  const serverPropertiesRuns = useViewerStore(s => s.serverPropertiesRuns);

  const modelEntries = useMemo(
    () => getAllModelEntries({ models, ifcDataStore }).map(([, model]) => model),
    [models, ifcDataStore],
  );
  const fallbackModelId = defaultModelId ?? activeModelId ?? modelEntries[0]?.id ?? '';

  const [selectedModelId, setSelectedModelId] = useState(fallbackModelId);
  const [grouping, setGrouping] = useState<CostGroupingMode>('class');
  const [currency, setCurrency] = useState('EUR');
  const [scheduleName, setScheduleName] = useState('');
  const [drafts, setDrafts] = useState<Record<string, CostRowDraft>>({});
  const [usedExampleRates, setUsedExampleRates] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (useChanged([open]) && open) {
    setSelectedModelId(fallbackModelId);
    setGrouping('class');
    setCurrency('EUR');
    setScheduleName('');
    setDrafts({});
    setUsedExampleRates(false);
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

  const { groups, hasStoreys, hasAnyPhysicalQuantity } = useMemo(() => {
    if (!open || !targetModel?.ifcDataStore) {
      return { groups: [], hasStoreys: false, hasAnyPhysicalQuantity: false };
    }
    return collectCostElementGroups(targetModel.ifcDataStore, mutationView, grouping);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutationVersion invalidates in-place edits inside mutationView
  }, [open, targetModel?.ifcDataStore, mutationView, grouping, mutationVersion]);

  const preview = useMemo(() => computeEstimatePreview(groups, drafts), [groups, drafts]);
  const currencyCode = currency.trim().toUpperCase();
  const currencyValid = isValidCurrencyCode(currencyCode);

  const hasAnyRate = useMemo(
    () => Object.values(drafts).some(d => d.rateText.trim() !== ''),
    [drafts],
  );

  const handleBasisChange = useCallback((groupKey: string, basis: CostQuantityBasis) => {
    setDrafts(prev => ({
      ...prev,
      [groupKey]: { basis, rateText: prev[groupKey]?.rateText ?? '' },
    }));
  }, []);

  const handleRateChange = useCallback((groupKey: string, defaultBasis: CostQuantityBasis, rateText: string) => {
    setDrafts(prev => ({
      ...prev,
      [groupKey]: { basis: prev[groupKey]?.basis ?? defaultBasis, rateText },
    }));
  }, []);

  const handleFillExampleRates = useCallback(() => {
    const next: Record<string, CostRowDraft> = {};
    for (const group of groups) {
      const currentBasis = drafts[group.key]?.basis ?? group.defaultBasis;
      const hasQty = group.quantities[currentBasis].value !== null;
      next[group.key] = {
        basis: currentBasis,
        rateText: hasQty ? String(exampleRateForClass(group.ifcClass, currentBasis)) : '',
      };
    }
    setDrafts(next);
    setUsedExampleRates(true);
    setSubmitError(null);
  }, [groups, drafts]);

  const handleClearRates = useCallback(() => {
    setDrafts(prev => {
      const next: Record<string, CostRowDraft> = {};
      for (const [k, v] of Object.entries(prev)) next[k] = { basis: v.basis, rateText: '' };
      return next;
    });
    setUsedExampleRates(false);
    setSubmitError(null);
  }, []);

  const handleGroupingChange = useCallback((nextGrouping: CostGroupingMode) => {
    setGrouping(nextGrouping);
    setDrafts({});
    setUsedExampleRates(false);
  }, []);

  const blockedMessage = useMemo(
    () => costAuthoringBlockMessage(eligibility, t) ?? null,
    [eligibility, t],
  );

  const defaultName = usedExampleRates
    ? t('costEstimate.dialog.scheduleNameExampleDefault')
    : t('costEstimate.dialog.scheduleNameDefault');

  const canSubmit = eligibility.eligible && currencyValid && preview.pricedRowCount > 0;

  const handleSubmit = useCallback(() => {
    if (!canSubmit || !effectiveModelId) return;
    const items: CostEstimateWriteItem[] = [];
    for (const row of preview.rows) {
      if (!row.priced || row.rate === null) continue;
      items.push({
        name: row.group.ifcClass,
        ...(grouping === 'storey-class'
          ? {
            storeyKey: row.group.storeyId !== undefined ? `storey:${row.group.storeyId}` : 'storey:unassigned',
            storeyName: row.group.storeyName ?? t('costEstimate.dialog.unassignedStorey'),
          }
          : {}),
        basis: row.basis,
        quantity: row.quantity.value,
        rate: row.rate,
        currency: currencyCode,
        elementIds: row.group.elementIds,
      });
    }
    try {
      const result = commitCostEstimate(useViewerStore, effectiveModelId, {
        scheduleName: scheduleName.trim() || defaultName,
        ...(usedExampleRates ? { scheduleDescription: t('costEstimate.dialog.scheduleDescriptionExample') } : {}),
        items,
      });
      toast.success(t('costEstimate.dialog.createdToast', { count: items.length }));
      onCreated?.(result.modelId, result.itemExpressIds[0]);
      onOpenChange(false);
    } catch (err) {
      setSubmitError(t('costEstimate.dialog.writeFailed', { reason: err instanceof Error ? err.message : String(err) }));
    }
  }, [canSubmit, effectiveModelId, preview.rows, grouping, currencyCode, scheduleName, defaultName, usedExampleRates, t, onCreated, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-5/6 max-w-3xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Calculator className="h-5 w-5 text-primary" aria-hidden="true" />
            {t('costEstimate.dialog.title')}
          </DialogTitle>
          <DialogDescription>{t('costEstimate.dialog.description')}</DialogDescription>
        </DialogHeader>

        {blockedMessage ? (
          <div role="alert" className="flex items-start gap-2.5 rounded-md border border-warn-border bg-warn-surface p-3 text-xs">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
            <span>{blockedMessage}</span>
          </div>
        ) : groups.length === 0 ? (
          <div className="flex items-start gap-2.5 rounded-md border border-warn-border bg-warn-surface p-3 text-xs">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
            <span>{t('costEstimate.empty.blockedNoElements')}</span>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
            {/* Top controls: optional model picker, schedule name, currency */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              {modelEntries.length > 1 && (
                <div className="grid gap-1 sm:col-span-4">
                  <Label htmlFor="cost-est-model">{t('costEstimate.dialog.modelLabel')}</Label>
                  <Select value={effectiveModelId} onValueChange={setSelectedModelId}>
                    <SelectTrigger id="cost-est-model" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {modelEntries.map(m => (
                        <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className={modelEntries.length > 1 ? 'grid gap-1 sm:col-span-5' : 'grid gap-1 sm:col-span-8'}>
                <Label htmlFor="cost-est-name">{t('costEstimate.dialog.scheduleNameLabel')}</Label>
                <Input
                  id="cost-est-name"
                  className="h-8 text-xs"
                  placeholder={defaultName}
                  value={scheduleName}
                  onChange={e => setScheduleName(e.target.value)}
                />
              </div>
              <div className={modelEntries.length > 1 ? 'grid gap-1 sm:col-span-3' : 'grid gap-1 sm:col-span-4'}>
                <Label htmlFor="cost-est-currency">{t('costEstimate.dialog.currencyLabel')}</Label>
                <div className="flex gap-1.5">
                  <Select
                    value={COMMON_CURRENCIES.includes(currencyCode) ? currencyCode : 'custom'}
                    onValueChange={v => { if (v !== 'custom') setCurrency(v); }}
                  >
                    <SelectTrigger className="h-8 w-24 text-xs" aria-label={t('costEstimate.dialog.currencyLabel')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COMMON_CURRENCIES.map(code => (
                        <SelectItem key={code} value={code}>{code}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    id="cost-est-currency"
                    className="h-8 flex-1 font-mono text-xs uppercase"
                    maxLength={3}
                    placeholder={t('costEstimate.dialog.currencyPlaceholder')}
                    value={currency}
                    onChange={e => setCurrency(e.target.value.toUpperCase())}
                    aria-invalid={!currencyValid}
                  />
                </div>
                {!currencyValid && (
                  <p role="alert" className="text-2xs text-destructive">{t('costEstimate.dialog.currencyInvalid')}</p>
                )}
              </div>
            </div>

            {/* Grouping strategy tiles + Fill in example rates action */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div className="grid flex-1 gap-1.5">
                <Label>{t('costEstimate.dialog.groupByLabel')}</Label>
                <div className="grid grid-cols-2 gap-2">
                  <CostGroupChoice
                    icon={<Boxes className="h-4 w-4" aria-hidden="true" />}
                    label={t('costEstimate.dialog.groupByClass')}
                    description={t('costEstimate.dialog.groupByClassDesc')}
                    active={grouping === 'class'}
                    onSelect={() => handleGroupingChange('class')}
                  />
                  <CostGroupChoice
                    icon={<Layers className="h-4 w-4" aria-hidden="true" />}
                    label={t('costEstimate.dialog.groupByStorey')}
                    description={t('costEstimate.dialog.groupByStoreyDesc')}
                    active={grouping === 'storey-class'}
                    disabled={!hasStoreys}
                    disabledTitle={t('costEstimate.dialog.noStoreysHint')}
                    onSelect={() => handleGroupingChange('storey-class')}
                  />
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" onClick={handleFillExampleRates} className="gap-1.5 text-xs">
                  <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  {t('costEstimate.dialog.fillExampleRates')}
                </Button>
                {hasAnyRate && (
                  <Button type="button" size="sm" variant="ghost" onClick={handleClearRates} className="text-xs">
                    {t('costEstimate.dialog.clearRates')}
                  </Button>
                )}
              </div>
            </div>

            {usedExampleRates && (
              <output className="flex items-start gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-xs text-foreground">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
                <span>{t('costEstimate.dialog.exampleBanner')}</span>
              </output>
            )}

            {!hasAnyPhysicalQuantity && (
              <p className="text-2xs text-muted-foreground">{t('costEstimate.dialog.noPhysicalQuantitiesHint')}</p>
            )}

            <CostEstimateRowsTable
              rows={preview.rows}
              drafts={drafts}
              grouping={grouping}
              currencyCode={currencyCode}
              onBasisChange={handleBasisChange}
              onRateChange={handleRateChange}
            />

            {/* Live summary */}
            <output className="flex flex-wrap items-baseline justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs">
              <div>
                <span className="font-medium text-foreground">{t('costEstimate.dialog.summaryTotalLabel')}</span>
                <p className="text-2xs text-muted-foreground">
                  {preview.pricedRowCount > 0
                    ? t('costEstimate.dialog.summaryCounts', {
                      count: preview.pricedRowCount,
                      elements: formatLocaleNumber(locale, preview.pricedElementCount),
                    })
                    : t('costEstimate.dialog.summaryEnterRateHint')}
                </p>
              </div>
              <div className="font-mono text-sm font-semibold tabular-nums text-foreground">
                {preview.grandTotal !== null
                  ? `${formatDecimalAmount(locale, preview.grandTotal)} ${currencyCode}`
                  : '—'}
              </div>
            </output>

            {submitError && (
              <div role="alert" className="text-xs text-destructive">{submitError}</div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            <Calculator className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {t('costEstimate.dialog.submitButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
