/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcTypeEnum } from '@ifc-lite/data';
import type { ListModelTagScope } from '@ifc-lite/lists';
import { useTranslation } from '@/i18n/useTranslation';
import { formatLocaleCount } from './formatLocaleCount';
import { Section, Chip } from './ListBuilder.parts';
import { ListModelTagScopeEditor } from './ListModelTagScopeEditor';

export interface ScopeTypeOption {
  type: IfcTypeEnum;
  label: string;
  count: number;
}

export interface ListScopeSectionProps {
  isSnapshot: boolean;
  snapshotCount: number;
  scopeTypes: readonly ScopeTypeOption[];
  selectedTypes: ReadonlySet<IfcTypeEnum>;
  totalSelectedEntities: number;
  onToggleType: (type: IfcTypeEnum) => void;
  modelTagScope: ListModelTagScope | undefined;
  onModelTagScopeChange: (value: ListModelTagScope | undefined) => void;
}

/** Scope section of `ListBuilder`: entity-type chips (or frozen snapshot summary) + model-tag scope. */
export function ListScopeSection({
  isSnapshot,
  snapshotCount,
  scopeTypes,
  selectedTypes,
  totalSelectedEntities,
  onToggleType,
  modelTagScope,
  onModelTagScopeChange,
}: ListScopeSectionProps) {
  const { t, locale } = useTranslation();

  return (
    <Section
      label={t('lists.builder.sectionScope')}
      hint={isSnapshot
        ? t('lists.builder.scopeSnapshotHint', { count: snapshotCount, countDisplay: formatLocaleCount(snapshotCount, locale) })
        : selectedTypes.size > 0
          ? t('lists.builder.scopeSelectedElementsHint', { count: totalSelectedEntities, countDisplay: formatLocaleCount(totalSelectedEntities, locale) })
          : t('lists.builder.scopeAllElementsHint')}
    >
      {isSnapshot ? (
        <p className="rounded-md border border-primary/30 bg-primary/5 px-2.5 py-2 text-2xs leading-relaxed text-muted-foreground">
          <strong className="font-medium text-foreground">{t('lists.builder.filterSnapshotLabel')}</strong>{' '}
          {t('lists.builder.filterSnapshotHint', { count: snapshotCount, countDisplay: formatLocaleCount(snapshotCount, locale) })}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {scopeTypes.map(({ type, label, count }) => (
              <Chip
                key={type}
                selected={selectedTypes.has(type)}
                onClick={() => onToggleType(type)}
                trailing={formatLocaleCount(count, locale)}
              >
                {label}
              </Chip>
            ))}
          </div>
          {selectedTypes.size === 0 && (
            <p className="mt-2 text-2xs leading-relaxed text-muted-foreground">
              {t('lists.builder.noTypeSelected')}
            </p>
          )}
        </>
      )}
      <ListModelTagScopeEditor value={modelTagScope} onChange={onModelTagScopeChange} />
    </Section>
  );
}
