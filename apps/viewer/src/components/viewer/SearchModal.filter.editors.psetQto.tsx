/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `property` and `quantity` chip editors, which share pset/qto schema
 * lookup and `ReadOptionControls`. Split out of
 * `SearchModal.filter.editors.tsx` for size.
 */

import { useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { ComboInput } from '@/components/ui/combo-input';
import { useTranslation } from '@/i18n';
import type { FilterRule } from '@ifc-lite/rules';
import { propValueKey, type FilterValueSchema } from '@/lib/search/filter-schema';
import { ReadOptionControls } from './SearchModal.filter.editors.readOptions';
import { NUMERIC_OPS, OpDropdown, VALUE_OPS } from './SearchModal.filter.editors.shared';

const NO_OPTIONS: readonly string[] = [];

export interface FilterPsetQtoOptions {
  psets: ReadonlyArray<readonly [string, ReadonlyArray<string>]>;
  qtos: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]>;
}

interface PropertyEditorProps {
  rule: Extract<FilterRule, { kind: 'property' }>;
  psetQto: FilterPsetQtoOptions | null;
  valueSchema: FilterValueSchema | null;
  onChange: (next: FilterRule) => void;
}

export function PropertyEditor({ rule, psetQto, valueSchema, onChange }: PropertyEditorProps) {
  const { t } = useTranslation();
  const psetNames = useMemo(() => (psetQto ? psetQto.psets.map(([n]) => n) : []), [psetQto]);
  const propNames = useMemo(() => {
    if (!psetQto) return [];
    const entry = psetQto.psets.find(([n]) => n === rule.setName);
    return entry ? Array.from(entry[1]) : [];
  }, [psetQto, rule.setName]);
  const valueOptions = useMemo(
    () => valueSchema?.propertyValues.get(propValueKey(rule.setName, rule.propertyName)) ?? NO_OPTIONS,
    [valueSchema, rule.setName, rule.propertyName],
  );

  const valueless = rule.op === 'isSet' || rule.op === 'isNotSet';

  return (
    <>
      <ComboInput
        placeholder={t('searchModal.filterEditors.psetNamePlaceholder')}
        aria-label={t('searchModal.filterEditors.psetNameInputLabel')}
        value={rule.setName}
        options={psetNames}
        className="h-7 w-52 text-xs font-mono"
        onChange={(next) => onChange({ ...rule, setName: next, setNameKind: undefined, propertyName: '', propertyNameKind: undefined })}
      />
      <span className="text-muted-foreground">.</span>
      <ComboInput
        placeholder={t('searchModal.filterEditors.propertyNamePlaceholder')}
        aria-label={t('searchModal.filterEditors.propertyNameInputLabel')}
        value={rule.propertyName}
        options={propNames}
        className="h-7 w-44 text-xs font-mono"
        onChange={(next) => onChange({ ...rule, propertyName: next, propertyNameKind: undefined })}
      />
      <OpDropdown ops={VALUE_OPS} value={rule.op} onChange={(next) => onChange({ ...rule, op: next })} />
      {!valueless && (
        <ComboInput
          placeholder={t('searchModal.filterEditors.valuePlaceholder')}
          aria-label={t('searchModal.filterEditors.propertyValueInputLabel')}
          value={rule.value}
          options={valueOptions}
          className="h-7 w-44 text-xs font-mono"
          onChange={(value) => onChange({ ...rule, value, valueKind: undefined })}
        />
      )}
      <ReadOptionControls rule={rule} onChange={onChange} />
    </>
  );
}

interface QuantityEditorProps {
  rule: Extract<FilterRule, { kind: 'quantity' }>;
  psetQto: FilterPsetQtoOptions | null;
  onChange: (next: FilterRule) => void;
}

export function QuantityEditor({ rule, psetQto, onChange }: QuantityEditorProps) {
  const { t } = useTranslation();
  const qsetNames = useMemo(() => (psetQto ? psetQto.qtos.map(([n]) => n) : []), [psetQto]);
  const qtyNames = useMemo(() => {
    if (!psetQto) return [];
    const entry = psetQto.qtos.find(([n]) => n === rule.setName);
    return entry ? entry[1].map(([n]) => n) : [];
  }, [psetQto, rule.setName]);

  return (
    <>
      <ComboInput
        placeholder={t('searchModal.filterEditors.qsetNamePlaceholder')}
        aria-label={t('searchModal.filterEditors.qsetNameInputLabel')}
        value={rule.setName}
        options={qsetNames}
        className="h-7 w-56 text-xs font-mono"
        onChange={(next) => onChange({ ...rule, setName: next, setNameKind: undefined, quantityName: '', quantityNameKind: undefined })}
      />
      <span className="text-muted-foreground">.</span>
      <ComboInput
        placeholder={t('searchModal.filterEditors.quantityNamePlaceholder')}
        aria-label={t('searchModal.filterEditors.quantityNameInputLabel')}
        value={rule.quantityName}
        options={qtyNames}
        className="h-7 w-44 text-xs font-mono"
        onChange={(next) => onChange({ ...rule, quantityName: next, quantityNameKind: undefined })}
      />
      <OpDropdown ops={NUMERIC_OPS} value={rule.op} onChange={(next) => onChange({ ...rule, op: next })} />
      <Input
        type="number"
        placeholder={t('searchModal.filterEditors.valuePlaceholder')}
        aria-label={t('searchModal.filterEditors.quantityValueInputLabel')}
        value={rule.value}
        onChange={(e) => onChange({ ...rule, value: Number.parseFloat(e.target.value) || 0 })}
        className="h-7 w-32 text-xs font-mono"
      />
      <ReadOptionControls rule={rule} onChange={onChange} />
    </>
  );
}
