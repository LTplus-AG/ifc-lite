/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-box currency picker for cost dialogs: shows common ISO presets by
 * default and reveals a 3-letter ISO text input only when "Other…" is chosen.
 */

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from '@/i18n';
import { COMMON_CURRENCIES } from '@/lib/cost/cost-estimate-generator';

const OTHER_VALUE = '__other__';

export interface CostCurrencyFieldProps {
  id: string;
  currency: string;
  customMode: boolean;
  valid: boolean;
  onSelectPreset: (code: string) => void;
  onSelectOther: () => void;
  onCustomChange: (value: string) => void;
}

export function CostCurrencyField({
  id,
  currency,
  customMode,
  valid,
  onSelectPreset,
  onSelectOther,
  onCustomChange,
}: CostCurrencyFieldProps) {
  const { t } = useTranslation();
  const normalized = currency.trim().toUpperCase();
  const selectValue = customMode || !COMMON_CURRENCIES.includes(normalized) ? OTHER_VALUE : normalized;

  return (
    <div className="grid gap-1">
      <Label htmlFor={customMode ? `${id}-custom` : id}>{t('costEstimate.dialog.currencyLabel')}</Label>
      <div className="flex gap-1.5">
        <Select
          value={selectValue}
          onValueChange={(value) => {
            if (value === OTHER_VALUE) onSelectOther();
            else onSelectPreset(value);
          }}
        >
          <SelectTrigger
            id={id}
            className={customMode ? 'h-8 w-28 shrink-0 text-xs' : 'h-8 w-full text-xs'}
            aria-label={t('costEstimate.dialog.currencyLabel')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {COMMON_CURRENCIES.map(code => (
              <SelectItem key={code} value={code}>{code}</SelectItem>
            ))}
            <SelectItem value={OTHER_VALUE}>{t('costEstimate.dialog.currencyOther')}</SelectItem>
          </SelectContent>
        </Select>
        {customMode && (
          <Input
            id={`${id}-custom`}
            className="h-8 min-w-0 flex-1 font-mono text-xs uppercase"
            maxLength={3}
            placeholder={t('costEstimate.dialog.currencyPlaceholder')}
            value={currency}
            onChange={e => onCustomChange(e.target.value.toUpperCase())}
            aria-label={t('costEstimate.dialog.currencyCustomAria')}
            aria-invalid={!valid}
          />
        )}
      </div>
      {customMode && !valid && (
        <p role="alert" className="text-2xs text-destructive">{t('costEstimate.dialog.currencyInvalid')}</p>
      )}
    </div>
  );
}
