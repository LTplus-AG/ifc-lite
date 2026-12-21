/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The read options of a `property` / `quantity` chip (`SubjectReadOptions`
 * in `@ifc-lite/rules`): whether its number is in SI units (#5225), and
 * where a missing value may be inherited from (#5433), and for a property
 * the complex-property member it reads (#5475). Shared
 * by both editors, and kept out of `SearchModal.filter.editors.tsx` for size.
 */

import { useTranslation } from '@/i18n';
import type { FilterRule } from '@ifc-lite/rules';
import { cn } from '@/lib/utils';
import { ACTIVE_BORDERED_STATE_CLASS } from '@/components/ui/active-state';
import { PlainButton } from '@/components/ui/plain-button';
import { InheritSelect } from './InheritSelect';
import { MemberPathInput } from './MemberPathInput';

type MeasureRule = Extract<FilterRule, { kind: 'property' | 'quantity' }>;

export function ReadOptionControls({ rule, onChange }: { rule: MeasureRule; onChange: (next: FilterRule) => void }) {
  const { t } = useTranslation();
  const si = rule.valueUnit === 'si';
  return (
    <>
      {rule.kind === 'property' && (
        <MemberPathInput value={rule.memberPath} onChange={(memberPath) => onChange({ ...rule, memberPath })} />
      )}
      <InheritSelect
        value={rule.inherit}
        offered={rule.kind === 'quantity' ? ['type', 'aggregation'] : ['aggregation']}
        onChange={(inherit) => onChange({ ...rule, inherit })}
      />
      <PlainButton
        aria-pressed={si}
        title={t('searchModal.filterEditors.siUnitsTitle')}
        onClick={() => onChange({ ...rule, valueUnit: si ? undefined : 'si' })}
        className={cn(
          'h-7 rounded border px-1.5 text-2xs font-medium',
          si ? ACTIVE_BORDERED_STATE_CLASS : 'border-border text-muted-foreground',
        )}
      >
        {t('searchModal.filterEditors.siUnits')}
      </PlainButton>
    </>
  );
}
