/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FoldedGroupEditor` — the same chip editing `FilterGroupEditor` provides,
 * with an adjacent `gte`+`lte` pair on one subject displayed as a single
 * "between" range chip (#5138 plan §6's operator table; fold/unfold lives
 * in `@ifc-lite/rules's between-chip.ts`, its own pure-function test). Used
 * only by `RuleBlockEditor` for an `element` requirement's block —
 * applicability and `groupBy.universe` blocks render through
 * `FilterGroupEditor` directly, where two independent bounds on the same
 * subject are not a "between" the operator table offers.
 */

import { Trash2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { foldBetweenPairs, unfoldBetweenChips, isBetweenChip, type FilterGroup, type FilterRule, type FoldedRule } from '@ifc-lite/rules';
import { FilterGroupEditor, type FilterGroupEditorModel, type FilterGroupEditorState } from '../FilterGroupEditor';
import { RuleRow } from '../SearchModal.filter.editors';
import { useTranslation } from '@/i18n';

export interface FoldedGroupEditorProps {
  groups: FilterGroup[];
  activeGroup: number;
  onChange: (updater: (prev: FilterGroupEditorState) => FilterGroupEditorState) => void;
  allowedKinds?: ReadonlySet<FilterRule['kind']>;
  models: ReadonlyArray<FilterGroupEditorModel>;
}

export function FoldedGroupEditor(props: FoldedGroupEditorProps) {
  return (
    <FilterGroupEditor
      {...props}
      renderRules={({ activeRules, ruleOptions, modelOptions, setActiveRules }) => {
        const folded = foldBetweenPairs(activeRules);
        const replaceFolded = (next: FoldedRule[]) => setActiveRules(unfoldBetweenChips(next));
        return folded.map((row, i) =>
          isBetweenChip(row) ? (
            <BetweenChipRow
              key={i}
              chip={row}
              onChange={(next) => replaceFolded(folded.map((r, j) => (j === i ? next : r)))}
              onRemove={() => replaceFolded(folded.filter((_, j) => j !== i))}
            />
          ) : (
            <RuleRow
              key={i}
              rule={row}
              {...ruleOptions}
              modelOptions={modelOptions}
              onChange={(next) => replaceFolded(folded.map((r, j) => (j === i ? next : r)))}
              onRemove={() => replaceFolded(folded.filter((_, j) => j !== i))}
            />
          ),
        );
      }}
    />
  );
}

/** A folded `gte`+`lte` pair: one subject label, a min and a max number
 *  input, one remove button for the pair. */
function BetweenChipRow({
  chip,
  onChange,
  onRemove,
}: {
  chip: Extract<FoldedRule, { kind: 'between' }>;
  onChange: (next: FoldedRule) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const label = subjectLabel(chip.min);
  const setMin = (raw: string) => {
    const min = chip.min.kind === 'quantity' ? { ...chip.min, value: Number.parseFloat(raw) || 0 } : { ...chip.min, value: raw };
    onChange({ ...chip, min });
  };
  const setMax = (raw: string) => {
    const max = chip.max.kind === 'quantity' ? { ...chip.max, value: Number.parseFloat(raw) || 0 } : { ...chip.max, value: raw };
    onChange({ ...chip, max });
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded border border-border bg-card px-2 py-1.5">
      <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('validationEditor.betweenChip.label')}
      </span>
      <span className="font-mono text-xs">{label}</span>
      <Input
        type="number"
        aria-label={t('validationEditor.betweenChip.minAriaLabel')}
        value={String(chip.min.value)}
        onChange={(e) => setMin(e.target.value)}
        className="h-7 w-24 text-xs font-mono"
      />
      <span className="text-muted-foreground">{t('validationEditor.betweenChip.and')}</span>
      <Input
        type="number"
        aria-label={t('validationEditor.betweenChip.maxAriaLabel')}
        value={String(chip.max.value)}
        onChange={(e) => setMax(e.target.value)}
        className="h-7 w-24 text-xs font-mono"
      />
      <button
        type="button"
        onClick={onRemove}
        aria-label={t('searchModal.filterEditors.removeRuleAriaLabel')}
        className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </div>
  );
}

function subjectLabel(rule: Extract<FoldedRule, { kind: 'between' }>['min']): string {
  if (rule.kind === 'quantity') return `${rule.setName}.${rule.quantityName}`;
  if (rule.kind === 'property') return `${rule.setName}.${rule.propertyName}${(rule.memberPath ?? []).map((m) => ` › ${m}`).join('')}`;
  return rule.name;
}
