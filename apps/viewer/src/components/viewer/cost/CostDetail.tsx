/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CostDetail — the Cost panel's detail view for one selected `IfcCostItem`
 * (#4858): resolved value + currency, inline unit-rate editor for simple
 * single-rate items, quantities, owning schedule(s), diagnostics, and assigned
 * products/tasks with a 3D-select action.
 *
 * "Unresolved" is never inferred from an absent field: it is exactly
 * `evaluation.Amount === undefined` (`isUnresolved`, `lib/cost/cost-tree`),
 * with the evaluator's own diagnostics shown to explain why.
 */

import { AlertTriangle, Crosshair } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PlainButton } from '@/components/ui/plain-button';
import { toast } from '@/components/ui/toast';
import { useChanged } from '@/hooks/useChanged';
import { useTranslation } from '@/i18n/useTranslation';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import type { CostBackendMethods, CostGraphData } from '@ifc-lite/sdk';
import { useViewerStore, type ViewerState } from '@/store';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { normalizeMutationModelId } from '@/sdk/adapters/mutation-view';
import {
  getAssignedTargets,
  getOwningSchedules,
  isUnresolved,
  type EntityRefLike,
} from '@/lib/cost/cost-tree';
import { parseRateInput } from '@/lib/cost/cost-estimate-generator';
import {
  checkCostAuthoringEligibility,
  inspectEditableCostRate,
  updateCostItemRate,
} from '@/lib/cost/cost-estimate-writer';

export interface CostDetailProps {
  graph: CostGraphData;
  itemRef: EntityRefLike;
  backend: CostBackendMethods;
  onSelectTargets: (refs: EntityRefLike[]) => void;
}

function DiagnosticList({ diagnostics }: { diagnostics: CostGraphData['Diagnostics'] }) {
  if (diagnostics.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {diagnostics.map((d, i) => (
        <li key={i} className="flex items-start gap-1 text-2xs text-warn">
          <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0" />
          <span>{d.Message}</span>
        </li>
      ))}
    </ul>
  );
}

function resolveTargetElementName(
  state: Pick<ViewerState, 'models' | 'ifcDataStore' | 'mutationViews'>,
  target: EntityRefLike,
): string | null {
  const dataStore = getModelForRef(state, target.modelId)?.ifcDataStore;
  if (!dataStore) return null;
  const normalizedId = normalizeMutationModelId(state, target.modelId);
  const view = state.mutationViews.get(normalizedId);
  if (view?.hasPendingChanges()) {
    const edited = view.getAttributeMutationsForEntity(target.expressId);
    for (let i = edited.length - 1; i >= 0; i -= 1) {
      if (edited[i].name === 'Name') {
        const val = edited[i].value;
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
      }
    }
    const created = view.getNewEntity(target.expressId);
    if (created) {
      const raw = created.attributes[2];
      return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
    }
  }
  const name = dataStore.entities?.getName?.(target.expressId);
  if (typeof name === 'string' && name.trim().length > 0) return name.trim();
  const typeName = dataStore.entities?.getTypeName?.(target.expressId);
  return typeof typeName === 'string' && typeName.trim().length > 0 ? typeName.trim() : null;
}

export function CostDetail({ graph, itemRef, backend, onSelectTargets }: CostDetailProps) {
  const { t, locale } = useTranslation();
  const editEnabled = useViewerStore(s => s.editEnabled);
  const canCollabEdit = useViewerStore(s => s.canCollabEdit);
  const models = useViewerStore(s => s.models);
  const ifcDataStore = useViewerStore(s => s.ifcDataStore);
  const serverPropertiesRuns = useViewerStore(s => s.serverPropertiesRuns);
  const mutationViews = useViewerStore(s => s.mutationViews);

  const item = useMemo(
    () => graph.CostItems.find((i) => i.ref.expressId === itemRef.expressId),
    [graph, itemRef],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a refreshed graph means the store under the backend changed, so the evaluation must run again
  const evaluation = useMemo(() => backend.evaluateItem(itemRef), [backend, itemRef, graph]);
  const quantities = useMemo(() => {
    const qIds = new Set(item?.CostQuantities?.map((r) => r.expressId) ?? []);
    return graph.CostQuantities.filter((q) => qIds.has(q.ref.expressId));
  }, [graph, item]);
  const owningSchedules = useMemo(() => getOwningSchedules(graph, itemRef), [graph, itemRef]);
  const targets = useMemo(() => getAssignedTargets(graph, itemRef), [graph, itemRef]);

  const editableRate = useMemo(() => inspectEditableCostRate(graph, itemRef), [graph, itemRef]);
  const canEditRate = useMemo(
    () => Boolean(
      editableRate && checkCostAuthoringEligibility(
        { editEnabled, canCollabEdit, models, ifcDataStore, serverPropertiesRuns, mutationViews },
        itemRef.modelId,
      ).eligible,
    ),
    [editableRate, editEnabled, canCollabEdit, models, ifcDataStore, serverPropertiesRuns, mutationViews, itemRef.modelId],
  );

  const [rateDraft, setRateDraft] = useState(editableRate ? String(editableRate.rate) : '');
  const [rateError, setRateError] = useState<string | null>(null);

  if (useChanged([itemRef.modelId, itemRef.expressId, editableRate?.rate])) {
    setRateDraft(editableRate ? String(editableRate.rate) : '');
    setRateError(null);
  }

  const handleSaveRate = useCallback(() => {
    if (!editableRate) return;
    const { value, invalid } = parseRateInput(rateDraft);
    if (invalid || value === null) {
      setRateError(t('costEstimate.detail.rateInvalid'));
      return;
    }
    if (value === editableRate.rate) {
      setRateError(null);
      return;
    }
    try {
      updateCostItemRate(useViewerStore, itemRef.modelId, itemRef.expressId, value);
      setRateError(null);
      toast.success(t('costEstimate.detail.rateUpdated'));
    } catch (err) {
      setRateError(t('costEstimate.detail.rateUpdateFailed', { reason: err instanceof Error ? err.message : String(err) }));
    }
  }, [editableRate, rateDraft, itemRef.modelId, itemRef.expressId, t]);

  if (!item) {
    return <div className="p-3 text-xs text-muted-foreground">{t('costPanel.itemUnavailable')}</div>;
  }

  const unresolved = isUnresolved(evaluation);
  const itemLabel = item.Name || t('costPanel.itemFallbackName', { id: item.ref.expressId });
  const parsedDraft = parseRateInput(rateDraft);
  const rateDirty = editableRate !== null && !parsedDraft.invalid && parsedDraft.value !== null && parsedDraft.value !== editableRate.rate;
  const formattedAmount = (() => {
    if (evaluation.Amount === undefined) return '';
    const num = Number(evaluation.Amount);
    return Number.isFinite(num)
      ? formatLocaleNumber(locale, num, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : evaluation.Amount;
  })();

  return (
    <div className="flex h-full flex-col overflow-y-auto p-3 text-xs">
      <div className="mb-2">
        <div className="text-sm font-semibold">{itemLabel}</div>
        {item.Description && <div className="text-muted-foreground">{item.Description}</div>}
        <div className="mt-0.5 flex flex-wrap gap-2 text-2xs text-muted-foreground">
          {item.Identification && <span>{t('costPanel.identification', { value: item.Identification })}</span>}
          {item.PredefinedType && <span>{item.PredefinedType}</span>}
          {item.GlobalId && <span className="truncate">{item.GlobalId}</span>}
        </div>
      </div>

      <div className="mb-3 rounded border p-2">
        <div className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">{t('costPanel.resolvedValue')}</div>
        {unresolved ? (
          <div className="mt-1 flex items-center gap-1 text-warn">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>{t('costPanel.unresolvedValue')}</span>
          </div>
        ) : (
          <div className="mt-1 font-mono text-sm font-medium tabular-nums">
            {formattedAmount}
            {evaluation.Currency ? ` ${evaluation.Currency}` : ''}
          </div>
        )}
        <DiagnosticList diagnostics={evaluation.Diagnostics} />
      </div>

      {canEditRate && editableRate && (
        <div className="mb-3 rounded border p-2">
          <div className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('costEstimate.detail.unitRateHeading')}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Input
              type="text"
              inputMode="decimal"
              className="h-7 w-24 text-right font-mono text-xs tabular-nums"
              value={rateDraft}
              aria-label={t('costEstimate.detail.unitRateAria', { item: itemLabel })}
              aria-invalid={rateError !== null}
              onChange={e => {
                setRateDraft(e.target.value);
                if (rateError) setRateError(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveRate();
                }
              }}
            />
            <span className="text-2xs text-muted-foreground">
              {editableRate.currency ? `${editableRate.currency} ` : ''}
              {editableRate.unitBasisSymbol
                ? t('costEstimate.detail.perUnit', { unit: editableRate.unitBasisSymbol })
                : editableRate.isPerItem
                  ? t('costEstimate.detail.perItem')
                  : ''}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto h-7 px-2 text-2xs"
              disabled={!rateDirty}
              onClick={handleSaveRate}
            >
              {t('costEstimate.detail.saveRate')}
            </Button>
          </div>
          {rateError && <div role="alert" className="mt-1 text-2xs text-destructive">{rateError}</div>}
        </div>
      )}

      {owningSchedules.length > 0 && (
        <div className="mb-3">
          <div className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">{t('costPanel.schedule')}</div>
          {owningSchedules.map((s) => (
            <div key={s.ref.expressId} className="mt-0.5">
              <div>{s.Name || t('costPanel.scheduleFallbackName', { id: s.ref.expressId })}</div>
              {s.Description && <div className="text-2xs text-muted-foreground">{s.Description}</div>}
            </div>
          ))}
        </div>
      )}

      {quantities.length > 0 && (
        <div className="mb-3">
          <div className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">{t('costPanel.quantities')}</div>
          {quantities.map((q) => {
            const value = q.LengthValue ?? q.AreaValue ?? q.VolumeValue ?? q.WeightValue ?? q.CountValue ?? q.TimeValue ?? q.NumberValue;
            return (
              <div key={q.ref.expressId} className="mt-0.5 flex justify-between gap-2">
                <span className="truncate text-muted-foreground">{q.Name || q.Type}</span>
                <span className="font-mono tabular-nums">{value ?? '—'}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="mb-3">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('costPanel.assignedTargets')}
          </span>
          {targets.length > 0 && (
            <Button variant="ghost" size="sm" className="h-5 gap-1 px-1.5 text-2xs" onClick={() => onSelectTargets(targets)}>
              <Crosshair className="h-2.5 w-2.5" /> {t('costPanel.selectInViewport')}
            </Button>
          )}
        </div>
        {targets.length === 0 ? (
          <div className="text-muted-foreground">{t('costPanel.noAssignedTargets')}</div>
        ) : (
          targets.map((target) => {
            const elementName = resolveTargetElementName({ models, ifcDataStore, mutationViews }, target);
            return (
              <PlainButton
                row
                key={`${target.modelId}:${target.expressId}`}
                className="mt-0.5 flex w-full items-baseline gap-1.5 rounded px-1 py-0.5 text-left hover:bg-accent"
                title={elementName ? `${elementName} #${target.expressId}` : `#${target.expressId}`}
                onClick={() => onSelectTargets([target])}
              >
                {elementName ? (
                  <>
                    <span className="min-w-0 truncate text-foreground">{elementName}</span>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground">#{target.expressId}</span>
                  </>
                ) : (
                  <span className="font-mono text-foreground">#{target.expressId}</span>
                )}
              </PlainButton>
            );
          })
        )}
      </div>
    </div>
  );
}
