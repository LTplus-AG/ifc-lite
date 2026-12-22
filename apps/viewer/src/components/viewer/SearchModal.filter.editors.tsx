/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-rule chip editors for the filter builder. Split out of
 * `SearchModal.filter.builder.tsx` (which keeps the toolbar / preset /
 * run-state orchestration) to stay under the module size cap. `RuleRow`
 * dispatches to the right per-kind editor; the builder only imports
 * `RuleRow` and `RULE_KIND_LABEL`.
 */

import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  Rule,
  type FilterRule,
  type SetOp,
  type StringOp,
} from '@ifc-lite/rules';
import { ComboInput } from '@/components/ui/combo-input';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import type { FilterValueSchema } from '@/lib/search/filter-schema';
import { RULE_KIND_LABEL } from './filter-rule-labels';
import { GlobalIdEditor, AttributeEditor } from './SearchModal.filter.editors.identity';
import { ElevationEditor } from './SearchModal.filter.editors.elevation';
import { ClassificationEditor, GroupEditor, ModelFactEditor } from './SearchModal.filter.editors.membership';
import {
  PropertyEditor,
  QuantityEditor,
  type FilterPsetQtoOptions,
} from './SearchModal.filter.editors.psetQto';
import { ModelTagRuleEditor } from './ModelTagRuleEditor';
import { ListConditionEditor } from './lists/ListConditionEditor';
import { CustomGroupingRuleEditor } from './CustomGroupingRuleEditor';
import type { ModelTag } from '@ifc-lite/rules';
import {
  SET_OPS,
  STRING_OPS,
  OpDropdown,
  SetRuleEditor,
} from './SearchModal.filter.editors.shared';

const NO_OPTIONS: readonly string[] = [];

// ── Rule row dispatcher ───────────────────────────────────────────────

export interface RuleRowProps {
  rule: FilterRule;
  modelOptions: Array<{ label: string; value: string }>;
  /** Every model tag that exists, by id — what a `modelTag` chip renders names from (#4215). */
  tagOptions: ReadonlyMap<string, ModelTag>;
  ifcTypeOptions: string[];
  storeyOptions: ReadonlyArray<readonly [string, number | null]>;
  psetQto: FilterPsetQtoOptions | null;
  /** Distinct model values for value suggestions (materials, classifications, property values). */
  valueSchema: FilterValueSchema | null;
  onChange: (next: FilterRule) => void;
  onRemove: () => void;
}

export function RuleRow({ rule, modelOptions, tagOptions, ifcTypeOptions, storeyOptions, psetQto, valueSchema, onChange, onRemove }: RuleRowProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded border border-border bg-card px-2 py-1.5">
      <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {RULE_KIND_LABEL[rule.kind]}
      </span>

      {rule.kind === 'model' && (
        <SetRuleEditor
          values={rule.values}
          op={rule.op}
          options={modelOptions}
          onChange={(values, op) => onChange(Rule.model(values, op))}
        />
      )}

      {rule.kind === 'modelTag' && <ModelTagRuleEditor rule={rule} tags={tagOptions} onChange={onChange} />}

      {rule.kind === 'storey' && (
        <SetRuleEditor
          values={rule.values}
          op={rule.op}
          options={storeyOptions.map(([name, elev]) => ({
            label: elev != null ? `${name} (${elev.toFixed(2)} m)` : name,
            value: name,
          }))}
          onChange={(values, op) => onChange(Rule.storey(values, op))}
        />
      )}

      {rule.kind === 'ifcType' && (
        <SetRuleEditor
          values={rule.values}
          op={rule.op}
          options={ifcTypeOptions.map((t) => ({ label: t, value: t }))}
          onChange={(values, op) => onChange(Rule.ifcType(values, op))}
        />
      )}

      {rule.kind === 'predefinedType' && (
        <PredefinedTypeEditor
          values={rule.values}
          op={rule.op}
          options={valueSchema?.predefinedTypes ?? NO_OPTIONS}
          onChange={(values, op) => onChange(Rule.predefinedType(values, op))}
        />
      )}

      {rule.kind === 'name' && (
        <NameEditor
          label={t('searchModal.filterEditors.nameInputLabel')}
          op={rule.op}
          value={rule.value}
          onChange={(op, value) => onChange(Rule.name(op, value))}
        />
      )}

      {rule.kind === 'globalId' && (
        <GlobalIdEditor
          values={rule.values}
          op={rule.op}
          onChange={(values, op) => onChange(Rule.globalId(values, op))}
        />
      )}

      {rule.kind === 'attribute' && (
        <AttributeEditor rule={rule} onChange={onChange} />
      )}

      {rule.kind === 'property' && (
        <PropertyEditor rule={rule} psetQto={psetQto} valueSchema={valueSchema} onChange={onChange} />
      )}

      {rule.kind === 'quantity' && (
        <QuantityEditor rule={rule} psetQto={psetQto} onChange={onChange} />
      )}

      {rule.kind === 'material' && (
        <MaterialEditor
          op={rule.op}
          value={rule.value}
          options={valueSchema?.materials ?? NO_OPTIONS}
          onChange={(op, value) => onChange(Rule.material(op, value))}
        />
      )}

      {rule.kind === 'classification' && (
        <ClassificationEditor rule={rule} valueSchema={valueSchema} onChange={onChange} />
      )}

      {rule.kind === 'elevation' && (
        <ElevationEditor
          op={rule.op}
          value={rule.value}
          onChange={(op, value) => onChange(Rule.elevation(op, value))}
        />
      )}

      {rule.kind === 'type' && (
        <NameEditor
          label={t('searchModal.filterEditors.typeNameInputLabel')}
          op={rule.op}
          value={rule.value}
          onChange={(op, value) => onChange(Rule.typeName(op, value))}
        />
      )}

      {rule.kind === 'group' && <GroupEditor rule={rule} onChange={onChange} />}
      {rule.kind === 'modelFact' && <ModelFactEditor rule={rule} onChange={onChange} />}
      {rule.kind === 'listCondition' && <ListConditionEditor rule={rule} onChange={onChange} />}
      {rule.kind === 'customGrouping' && <CustomGroupingRuleEditor rule={rule} onChange={onChange} />}

      {rule.kind === 'parent' && (
        <NameEditor
          label={t('searchModal.filterEditors.parentNameInputLabel')}
          op={rule.op}
          value={rule.value}
          onChange={(op, value) => onChange(Rule.parent(op, value, rule.valueKind))}
        />
      )}

      <PlainButton
        onClick={onRemove}
        aria-label={t('searchModal.filterEditors.removeRuleAriaLabel')}
        className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Trash2 className="h-3 w-3" />
      </PlainButton>
    </div>
  );
}

// ── Per-kind editors ──────────────────────────────────────────────────

function PredefinedTypeEditor({
  values,
  op,
  options,
  onChange,
}: {
  values: string[];
  op: SetOp;
  options: ReadonlyArray<string>;
  onChange: (values: string[], op: SetOp) => void;
}) {
  const { t } = useTranslation();
  // Free-text comma input is always available so ANY token can be entered:
  // discovery only samples a bounded slice of entities, so a valid value may
  // not be in `options`. When values ARE discovered, an extra "Pick" dropdown
  // toggles them into the same comma list (both write `values`). (#1462)
  const text = values.join(', ');
  const setFromText = (raw: string) =>
    onChange(raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0), op);
  const toggle = (v: string) =>
    onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v], op);
  return (
    <>
      <OpDropdown ops={SET_OPS} value={op} onChange={(next) => onChange(values, next)} />
      <Input
        placeholder={t('searchModal.filterEditors.predefinedTypePlaceholder')} aria-label={t('searchModal.filterEditors.predefinedTypeInputLabel')}
        value={text}
        onChange={(e) => setFromText(e.target.value)}
        className="h-7 w-56 text-xs font-mono"
      />
      {options.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="h-7 gap-1 text-xs font-mono">
              {t('searchModal.filterEditors.pick')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
            {options.map((o) => (
              <DropdownMenuItem
                key={o}
                onSelect={(e) => {
                  // Keep the menu open for multi-pick.
                  e.preventDefault();
                  toggle(o);
                }}
                className="font-mono"
              >
                <span className="mr-2 inline-block w-3 text-center">
                  {values.includes(o) ? '✓' : ''}
                </span>
                {o}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

function NameEditor({
  label,
  op,
  value,
  onChange,
}: {
  label: string;
  op: StringOp;
  value: string;
  onChange: (op: StringOp, value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <OpDropdown ops={STRING_OPS} value={op} onChange={(next) => onChange(next, value)} />
      <Input
        placeholder={t('searchModal.filterEditors.textPlaceholder')} aria-label={label}
        value={value}
        onChange={(e) => onChange(op, e.target.value)}
        className="h-7 w-56 text-xs font-mono"
      />
    </>
  );
}

function MaterialEditor({
  op,
  value,
  options,
  onChange,
}: {
  op: StringOp;
  value: string;
  options: ReadonlyArray<string>;
  onChange: (op: StringOp, value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <OpDropdown ops={STRING_OPS} value={op} onChange={(next) => onChange(next, value)} />
      <ComboInput
        placeholder={t('searchModal.filterEditors.materialNamePlaceholder')} aria-label={t('searchModal.filterEditors.materialNameInputLabel')}
        value={value}
        options={options}
        className="h-7 w-56 text-xs font-mono"
        onChange={(v) => onChange(op, v)}
      />
    </>
  );
}
