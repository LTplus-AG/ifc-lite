/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Grouped, checkable list of the "RESULT" section of `AnonymizedExportDialog`
 * — one section per seed group / `RelatedEntityGroup`, a tri-state header
 * checkbox per section, and shared `<Checkbox>` rows (which own the
 * imperative `indeterminate` property). Virtualizes with `@tanstack/react-virtual`
 * once the flattened row count passes ~200, matching `HierarchyPanel.tsx`.
 */

import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { RelatedEntities } from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import { Checkbox } from '@/components/ui/checkbox';
import { useTranslation } from '@/i18n';

interface RelatedEntityListProps {
  dataStore: IfcDataStore | null;
  seeds: readonly number[];
  related: RelatedEntities | null;
  excludedIds: ReadonlySet<number>;
  lockedIds: ReadonlySet<number>;
  onSetExcluded: (id: number, excluded: boolean) => void;
}

type Section =
  | { key: 'seeds'; kind: 'seeds'; ids: number[] }
  | { key: string; kind: 'group'; relationship: string; role: string; ids: number[] };

type FlatRow =
  | { kind: 'header'; section: Section }
  | { kind: 'item'; id: number };

const VIRTUALIZE_THRESHOLD = 200;
const ROW_HEIGHT = 28;

function buildSections(
  seeds: readonly number[],
  related: RelatedEntities | null,
): Section[] {
  const sections: Section[] = [{ key: 'seeds', kind: 'seeds', ids: [...seeds] }];
  if (!related) return sections;
  for (const group of related.groups) {
    if (group.expressIds.length === 0) continue;
    sections.push({
      key: `${group.relationship}|${group.role}`,
      kind: 'group',
      relationship: group.relationship,
      role: group.role,
      ids: group.expressIds,
    });
  }
  return sections;
}

function flatten(sections: Section[]): FlatRow[] {
  const rows: FlatRow[] = [];
  for (const section of sections) {
    rows.push({ kind: 'header', section });
    for (const id of section.ids) rows.push({ kind: 'item', id });
  }
  return rows;
}

function entityLabel(dataStore: IfcDataStore | null, id: number, fallbackType: string): string {
  const type = dataStore?.entities.getTypeName(id) ?? fallbackType;
  const name = dataStore?.entities.getName(id);
  return name ? `${type} ${name}` : `${type} #${id}`;
}

export function RelatedEntityList({
  dataStore,
  seeds,
  related,
  excludedIds,
  lockedIds,
  onSetExcluded,
}: RelatedEntityListProps) {
  const { t } = useTranslation();
  const sections = useMemo(() => buildSections(seeds, related), [seeds, related]);
  const flatRows = useMemo(() => flatten(sections), [sections]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const shouldVirtualize = flatRows.length > VIRTUALIZE_THRESHOLD;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? flatRows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const renderHeader = (section: Section) => {
    const label = section.kind === 'seeds'
      ? t('anonymizedExport.relatedList.seedsLabel')
      : t('anonymizedExport.relatedList.groupLabel', { relationship: section.relationship, role: section.role });
    const selectableIds = section.ids.filter((id) => !lockedIds.has(id));
    const includedCount = selectableIds.filter((id) => !excludedIds.has(id)).length;
    const allIncluded = selectableIds.length === 0 || includedCount === selectableIds.length;
    const noneIncluded = selectableIds.length > 0 && includedCount === 0;
    const locked = selectableIds.length === 0 && section.ids.length > 0;
    return (
      <div className="flex items-center gap-2 py-1 text-xs font-medium text-muted-foreground">
        <Checkbox
          checked={allIncluded}
          indeterminate={!allIncluded && !noneIncluded}
          disabled={locked}
          aria-label={t('anonymizedExport.relatedList.toggleAllAriaLabel', { label })}
          onCheckedChange={(next) => {
            for (const id of selectableIds) onSetExcluded(id, !next);
          }}
        />
        <span className="truncate">{label}</span>
        <span className="ml-auto tabular-nums">{section.ids.length}</span>
        {locked && (
          <span className="text-2xs uppercase tracking-wide">
            {t('anonymizedExport.relatedList.lockedBadge')}
          </span>
        )}
      </div>
    );
  };

  const renderItem = (id: number) => {
    const locked = lockedIds.has(id);
    const checked = locked || !excludedIds.has(id);
    return (
      <label className="flex items-center gap-2 py-0.5 pl-5 text-sm min-w-0">
        <Checkbox
          checked={checked}
          disabled={locked}
          onCheckedChange={(next) => onSetExcluded(id, !next)}
        />
        <span className="truncate">
          {entityLabel(dataStore, id, t('anonymizedExport.relatedList.entityFallbackType'))}
        </span>
      </label>
    );
  };

  if (flatRows.length <= 1) {
    return (
      <div className="text-sm text-muted-foreground py-2">
        {t('anonymizedExport.relatedList.emptyState')}
      </div>
    );
  }

  if (!shouldVirtualize) {
    return (
      <div ref={scrollRef} data-related-entity-list className="max-h-64 overflow-y-auto pr-1">
        {sections.map((section) => (
          <div key={section.key}>
            {renderHeader(section)}
            {section.ids.map((id) => (
              <div key={`${section.key}:${id}`}>{renderItem(id)}</div>
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div ref={scrollRef} data-related-entity-list className="max-h-64 overflow-y-auto pr-1">
      <div style={{ height: virtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = flatRows[virtualRow.index];
          return (
            <div
              key={virtualRow.key}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: virtualRow.size,
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              {row.kind === 'header' ? renderHeader(row.section) : renderItem(row.id)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
