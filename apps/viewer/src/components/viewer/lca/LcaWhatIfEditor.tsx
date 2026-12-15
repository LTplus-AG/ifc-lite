/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One material's what-if: the KBOB entry to use instead and a quantity
 * factor. Applying records it in the panel's undo history.
 */

import { useMemo, useState } from 'react';
import type { LcaDataset, Override } from '@ifc-lite/lca';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from '@/i18n/useTranslation';
import { parseLocaleNumber } from '@/i18n/intlFormat';
import { entryName, factorText } from '@/lib/lca/labels';

interface Props {
  materialName: string;
  dataset: LcaDataset;
  current: Override | undefined;
  initialCode: string | null;
  onApply: (override: Override) => void;
  onRemove: (materialName: string) => void;
  onDone: () => void;
}

export function LcaWhatIfEditor({ materialName, dataset, current, initialCode, onApply, onRemove, onDone }: Props) {
  const { t, locale } = useTranslation();
  // No preselected entry for an unmatched material: Apply waits for a deliberate choice.
  const [code, setCode] = useState(current?.code ?? initialCode ?? '');
  const [factor, setFactor] = useState(() => factorText(locale, current?.quantityFactor ?? 1));
  const value = parseLocaleNumber(locale, factor);
  const valid = value !== null && Number.isFinite(value) && value >= 0;
  // Hundreds of entries: build them once, not on every keystroke in the factor.
  const entries = useMemo(
    () => dataset.materials.map((m) => <SelectItem key={m.code} value={m.code} className="text-xs">{`${m.code} ${entryName(m, locale)} (${m.unit})`}</SelectItem>),
    [dataset, locale],
  );
  return (
    <form
      className="space-y-2 rounded border border-border p-2"
      aria-label={t('lcaPanel.whatIf.edit', { material: materialName })}
      onSubmit={(event) => {
        event.preventDefault();
        if (value === null || !valid || !code) return;
        // The slice drops a factor of 1.
        onApply({ materialName, code, quantityFactor: value });
        onDone();
      }}
    >
      <Field label={t('lcaPanel.whatIf.entry')} labelClassName="text-xs font-normal">
        <Select value={code} onValueChange={setCode}>
          <SelectTrigger className="h-7 text-xs"><SelectValue placeholder={t('lcaPanel.unmatched')} /></SelectTrigger>
          <SelectContent>{entries}</SelectContent>
        </Select>
      </Field>
      <Field label={t('lcaPanel.whatIf.factor')} labelClassName="text-xs font-normal" error={valid ? undefined : t('lcaPanel.whatIf.factorInvalid')}>
        <Input className="h-7 text-xs" inputMode="decimal" value={factor} onChange={(e) => setFactor(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!valid || !code}>{t('lcaPanel.whatIf.apply')}</Button>
        {current && <Button type="button" size="sm" variant="outline" onClick={() => { onRemove(materialName); onDone(); }}>{t('lcaPanel.whatIf.remove')}</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>{t('lcaPanel.whatIf.cancel')}</Button>
      </div>
    </form>
  );
}
