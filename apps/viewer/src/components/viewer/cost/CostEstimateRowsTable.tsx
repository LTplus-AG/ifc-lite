/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editable element-groups table for `CreateCostEstimateDialog`, displaying per
 * group: element count, quantity basis selector, real model quantity (or
 * explicit "Missing" badge), unit-rate input, and live subtotal.
 */

import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import {
  basisUnitSymbol,
  COST_QUANTITY_BASES,
  type CostGroupingMode,
  type CostQuantityBasis,
  type CostRowDraft,
  type CostRowPreview,
} from '@/lib/cost/cost-estimate-generator';

export interface CostEstimateRowsTableProps {
  rows: readonly CostRowPreview[];
  drafts: Readonly<Record<string, CostRowDraft>>;
  grouping: CostGroupingMode;
  currencyCode: string;
  onBasisChange: (groupKey: string, basis: CostQuantityBasis) => void;
  onRateChange: (groupKey: string, defaultBasis: CostQuantityBasis, rateText: string) => void;
}

export function formatDecimalAmount(locale: string, decimalText: string): string {
  const num = Number(decimalText);
  if (!Number.isFinite(num)) return decimalText;
  return formatLocaleNumber(locale, num, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatQuantityNumber(locale: string, value: number, basis: CostQuantityBasis): string {
  if (basis === 'count') return formatLocaleNumber(locale, value, { maximumFractionDigits: 0 });
  if (value > 0 && value < 0.01) {
    return formatLocaleNumber(locale, value, { maximumFractionDigits: 6 });
  }
  return formatLocaleNumber(locale, value, { maximumFractionDigits: 2 });
}

export function CostEstimateRowsTable({
  rows,
  drafts,
  grouping,
  currencyCode,
  onBasisChange,
  onRateChange,
}: CostEstimateRowsTableProps) {
  const { t, locale } = useTranslation();

  const basisLabel = (basis: CostQuantityBasis): string => {
    switch (basis) {
      case 'count': return t('costEstimate.dialog.basisCount');
      case 'area': return t('costEstimate.dialog.basisArea');
      case 'volume': return t('costEstimate.dialog.basisVolume');
      case 'length': return t('costEstimate.dialog.basisLength');
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border">
      {/* Stacked card list on narrow/phone viewports so quantity, basis, rate, and subtotal stay visible without horizontal scroll */}
      <div className="divide-y divide-border sm:hidden">
        {rows.map(row => {
          const groupLabel = row.group.storeyName
            ? `${row.group.storeyName} · ${row.group.ifcClass}`
            : row.group.ifcClass;
          const missingQty = row.quantity.value === null;
          const unitSym = basisUnitSymbol(row.basis);
          const rateValue = drafts[row.group.key]?.rateText ?? '';
          return (
            <div key={row.group.key} className="space-y-2 p-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  {grouping === 'storey-class' && (
                    <span className="block text-2xs text-muted-foreground">
                      {row.group.storeyName ?? t('costEstimate.dialog.unassignedStorey')}
                    </span>
                  )}
                  <span className="font-mono font-medium">{row.group.ifcClass}</span>
                  {row.group.decomposedParentCount > 0 && (
                    <span className="block text-2xs text-muted-foreground">
                      {t('costEstimate.dialog.decomposedPartsHint')}
                    </span>
                  )}
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  {missingQty ? (
                    <span
                      className="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-surface px-1.5 py-0.5 text-2xs font-medium text-warn"
                      title={t('costEstimate.dialog.quantityMissingHint')}
                    >
                      <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                      {t('costEstimate.dialog.quantityMissing')}
                    </span>
                  ) : (
                    <span>
                      {formatQuantityNumber(locale, row.quantity.value!, row.basis)}
                      {unitSym ? ` ${unitSym}` : ''}
                    </span>
                  )}
                  <div className="text-2xs text-muted-foreground">
                    {formatLocaleNumber(locale, row.group.elementCount)} {t('costEstimate.dialog.colElements').toLowerCase()}
                    {!missingQty && row.quantity.missingCount > 0 && (
                      <span className="ml-1 text-warn">
                        · {t('costEstimate.dialog.quantityPartial', {
                          measured: row.quantity.measuredCount,
                          total: row.group.elementCount,
                        })}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  value={row.basis}
                  onValueChange={v => onBasisChange(row.group.key, v as CostQuantityBasis)}
                >
                  <SelectTrigger
                    className="h-7 w-28 shrink-0 px-2 text-xs"
                    aria-label={t('costEstimate.dialog.basisSelectAria', { group: groupLabel })}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {COST_QUANTITY_BASES.map(b => (
                      <SelectItem key={b} value={b}>{basisLabel(b)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  type="text"
                  inputMode="decimal"
                  className="h-7 w-20 text-right tabular-nums text-xs"
                  value={rateValue}
                  disabled={missingQty}
                  placeholder="—"
                  aria-label={t('costEstimate.dialog.rateInputAria', { group: groupLabel })}
                  aria-invalid={row.rateInvalid}
                  title={missingQty ? t('costEstimate.dialog.quantityMissingHint') : undefined}
                  onChange={e => onRateChange(row.group.key, row.group.defaultBasis, e.target.value)}
                />
                <span className="ml-auto truncate font-mono tabular-nums text-xs">
                  {row.total !== null
                    ? `${formatDecimalAmount(locale, row.total)} ${currencyCode}`
                    : <span className="text-muted-foreground">—</span>}
                </span>
              </div>
              {row.rateInvalid && (
                <div className="text-2xs text-destructive">{t('costEstimate.dialog.invalidRateHint')}</div>
              )}
            </div>
          );
        })}
      </div>

      {/* Desktop / tablet table */}
      <table className="hidden w-full border-collapse text-xs sm:table">
        <thead className="sticky top-0 z-10 border-b border-border bg-muted/90 text-left text-2xs font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
          <tr>
            <th className="px-2.5 py-2">{t('costEstimate.dialog.colGroup')}</th>
            <th className="px-2 py-2 text-right">{t('costEstimate.dialog.colElements')}</th>
            <th className="px-2 py-2">{t('costEstimate.dialog.colBasis')}</th>
            <th className="px-2 py-2 text-right">{t('costEstimate.dialog.colQuantity')}</th>
            <th className="px-2 py-2 text-right">{t('costEstimate.dialog.colRate')}</th>
            <th className="px-2.5 py-2 text-right">{t('costEstimate.dialog.colTotal')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map(row => {
            const groupLabel = row.group.storeyName
              ? `${row.group.storeyName} · ${row.group.ifcClass}`
              : row.group.ifcClass;
            const missingQty = row.quantity.value === null;
            const unitSym = basisUnitSymbol(row.basis);
            const rateValue = drafts[row.group.key]?.rateText ?? '';
            return (
              <tr key={row.group.key} className="hover:bg-muted/20">
                <td className="px-2.5 py-1.5 font-medium">
                  {grouping === 'storey-class' && (
                    <span className="block text-2xs font-normal text-muted-foreground">
                      {row.group.storeyName ?? t('costEstimate.dialog.unassignedStorey')}
                    </span>
                  )}
                  <span className="font-mono">{row.group.ifcClass}</span>
                  {row.group.decomposedParentCount > 0 && (
                    <span className="block text-2xs font-normal text-muted-foreground">
                      {t('costEstimate.dialog.decomposedPartsHint')}
                    </span>
                  )}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                  {formatLocaleNumber(locale, row.group.elementCount)}
                </td>
                <td className="px-2 py-1.5">
                  <Select
                    value={row.basis}
                    onValueChange={v => onBasisChange(row.group.key, v as CostQuantityBasis)}
                  >
                    <SelectTrigger
                      className="h-7 w-28 px-2 text-xs"
                      aria-label={t('costEstimate.dialog.basisSelectAria', { group: groupLabel })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COST_QUANTITY_BASES.map(b => (
                        <SelectItem key={b} value={b}>{basisLabel(b)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">
                  {missingQty ? (
                    <span
                      className="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-surface px-1.5 py-0.5 text-2xs font-medium text-warn"
                      title={t('costEstimate.dialog.quantityMissingHint')}
                    >
                      <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                      {t('costEstimate.dialog.quantityMissing')}
                    </span>
                  ) : (
                    <div>
                      <span>
                        {formatQuantityNumber(locale, row.quantity.value!, row.basis)}
                        {unitSym ? ` ${unitSym}` : ''}
                      </span>
                      {row.quantity.missingCount > 0 && (
                        <div className="text-2xs text-warn">
                          {t('costEstimate.dialog.quantityPartial', {
                            measured: row.quantity.measuredCount,
                            total: row.group.elementCount,
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </td>
                <td className="px-2 py-1.5 text-right">
                  <Input
                    type="text"
                    inputMode="decimal"
                    className="ml-auto h-7 w-24 text-right tabular-nums text-xs"
                    value={rateValue}
                    disabled={missingQty}
                    placeholder="—"
                    aria-label={t('costEstimate.dialog.rateInputAria', { group: groupLabel })}
                    aria-invalid={row.rateInvalid}
                    title={missingQty ? t('costEstimate.dialog.quantityMissingHint') : undefined}
                    onChange={e => onRateChange(row.group.key, row.group.defaultBasis, e.target.value)}
                  />
                  {row.rateInvalid && (
                    <div className="mt-0.5 text-2xs text-destructive">{t('costEstimate.dialog.invalidRateHint')}</div>
                  )}
                </td>
                <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">
                  {row.total !== null
                    ? `${formatDecimalAmount(locale, row.total)} ${currencyCode}`
                    : <span className="text-muted-foreground">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export interface CostGroupChoiceProps {
  icon: ReactNode;
  label: string;
  description: string;
  active: boolean;
  disabled?: boolean;
  disabledTitle?: string;
  describedBy?: string;
  onSelect: () => void;
}

export function CostGroupChoice({ icon, label, description, active, disabled, disabledTitle, describedBy, onSelect }: CostGroupChoiceProps) {
  const base = 'h-auto w-full items-start justify-start gap-2 rounded-md border p-2 text-left font-normal whitespace-normal transition-colors';
  const state = active
    ? 'border-primary bg-primary/5 text-foreground hover:bg-primary/5'
    : disabled
    ? 'border-dashed border-input/60 bg-muted/20 text-muted-foreground hover:bg-muted/20 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-60'
    : 'border-input text-foreground hover:bg-muted/40';
  return (
    <Button
      variant="ghost"
      type="button"
      onClick={disabled ? undefined : onSelect}
      className={`${base} ${state}`}
      aria-pressed={active}
      disabled={disabled}
      title={disabled ? disabledTitle : undefined}
      aria-describedby={disabled ? describedBy : undefined}
    >
      <span className={'mt-0.5 shrink-0 ' + (active ? 'text-primary' : 'text-muted-foreground')}>{icon}</span>
      <span className="grid gap-0.5">
        <span className="text-xs font-medium">{label}</span>
        <span className="text-2xs text-muted-foreground">{description}</span>
      </span>
    </Button>
  );
}
