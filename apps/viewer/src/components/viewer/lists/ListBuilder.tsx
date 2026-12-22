/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ListBuilder — configure a list: scope (entity types + filters), the
 * columns to show, and optional grouping / totals.
 *
 * UI is organised as labelled sections with a consistent header treatment.
 * The most-used columns (attributes + Material / Classification / Storey)
 * are surfaced as a flat chip grid; property/quantity sets — which can be
 * numerous — stay in collapsible groups below.
 */

import { useCallback, useMemo, useState } from 'react';
import { Play, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { IfcTypeEnum } from '@ifc-lite/data';
import type { FilterRule } from '@ifc-lite/rules';
import type { IfcDataStore } from '@ifc-lite/parser';
import type {
  ListDataProvider,
  ListDefinition,
  ListModelTagScope,
  ColumnDefinition,
  DiscoveredColumns,
  UnreadableListCondition,
} from '@ifc-lite/lists';
import { discoverColumns, groupingColumnIds } from '@ifc-lite/lists';

import { useViewerStore } from '@/store';
import { collectScopeTypes } from '@/lib/lists/scope-types';
import { rebuildGrouping } from './list-table-utils';
import { GroupingBody } from './ListGroupingBody';
import { CapturedScopeControl } from '../result/CapturedScopeControl';
import { canSumMaterialColumn, createMaterialIdResolver, isLayerModeField, materialColumns } from './material-columns';
import { Section, Chip } from './ListBuilder.parts';
import { FilterGroupEditor, type FilterGroupEditorState } from '../FilterGroupEditor';
import { UnreadableListFilters } from './ListBuilder.unreadableFilters';
import { ListValueOptionsContext, groupsNeedListValues, useListValueOptions } from './use-list-value-options';
import { RULE_KIND_LABEL } from '../filter-rule-labels';
import { formatLocaleCount } from './formatLocaleCount';
import {
  columnDefKey,
  draftDefKey,
  updateColumnInPlace,
  type ColumnDraft,
} from '@/lib/lists/column-edit';
import { useTranslation } from '@/i18n/useTranslation';
import { mergeDiscoveredColumns, storesWithMutationViews } from './list-builder-discovery';
import { ColumnPicker } from './ListColumnPicker';
import { SelectedColumns } from './ListSelectedColumns';
import { ListScopeSection } from './ListScopeSection';

/** Every rule kind, including the List-value rule only a list can evaluate (#6190). */
const LIST_FILTER_KINDS = new Set(Object.keys(RULE_KIND_LABEL) as FilterRule['kind'][]);

interface ListBuilderProps {
  providers: ListDataProvider[];
  /** Backing stores for value discovery (condition value suggestions). */
  stores: IfcDataStore[];
  /** Model IDs aligned with stores; keeps duplicate-store federation isolated. */
  modelIds?: readonly string[];
  initial: ListDefinition | null;
  onSave: (definition: ListDefinition) => void;
  onCancel: () => void;
  onExecute: (definition: ListDefinition) => void;
}

export function ListBuilder({ providers, stores, modelIds, initial, onSave, onCancel, onExecute }: ListBuilderProps) {
  const { t, locale } = useTranslation(); const [name, setName] = useState(initial?.name ?? '');
  const models = useViewerStore((s) => s.models);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const storeViews = useMemo(
    () => storesWithMutationViews(stores, models, mutationViews, modelIds),
    // In-place edits must invalidate the scope types memoized from these views.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stores, models, mutationViews, mutationVersion, modelIds],
  );
  const [description, setDescription] = useState(initial?.description ?? '');
  const [selectedTypes, setSelectedTypes] = useState<Set<IfcTypeEnum>>(
    new Set(initial?.entityTypes ?? [])
  );
  const [materialLayers, setMaterialLayers] = useState(initial?.materialLayers ?? false);
  const [columns, setColumns] = useState<ColumnDefinition[]>(initial?.columns ?? []);
  const [filterState, setFilterState] = useState<FilterGroupEditorState>(() => ({
    groups: initial?.groups?.length ? initial.groups
      : [{ rules: [], combinator: 'AND' }],
    activeGroup: 0,
  }));
  const [unreadableConditions, setUnreadableConditions] = useState<UnreadableListCondition[]>(
    initial?.unreadableConditions ?? [],
  );
  // Which federated models the list runs over, by model tag (#4215).
  const [capturedScope, setCapturedScope] = useState(initial?.capturedScope);
  const [modelTagScope, setModelTagScope] = useState<ListModelTagScope | undefined>(initial?.modelTagScope);
  // Location zones remain available for quick-add columns.
  const zoneSets = useViewerStore((s) => s.zoneSets);
  const filterModels = useMemo(() => [...models.values()].map(({ id, name, sourceFingerprint }) => ({ id, name, sourceFingerprint })), [models]);
  // Ordered group-by columns, outermost first (multi-criteria grouping #1790).
  const [groupByColumnIds, setGroupByColumnIds] = useState<string[]>(
    () => groupingColumnIds(initial?.grouping)
  );
  const [sumColumnIds, setSumColumnIds] = useState<Set<string>>(
    new Set(initial?.grouping?.sumColumnIds ?? [])
  );

  // Scope classes offered as chips: every element class actually present in
  // the loaded model(s), with instance counts. Derived from the models rather
  // than a curated allowlist, so a present class the curator never listed —
  // e.g. IfcDuctSegment / IfcPipeSegment — is still selectable (#1662).
  const scopeTypes = useMemo(() => collectScopeTypes(storeViews), [storeViews]);
  const typeCounts = useMemo(() => {
    const counts = new Map<IfcTypeEnum, number>();
    for (const { type, count } of scopeTypes) counts.set(type, count);
    return counts;
  }, [scopeTypes]);

  // Available columns. Prefer COMPLETE, type-independent discovery (every
  // property set / quantity set in the model) so all properties/quantities
  // are addable even with no entity type selected. Fall back to the
  // type-sampled discovery for providers that can't enumerate completely.
  const discovered = useMemo<DiscoveredColumns>(() => {
    const complete = providers.filter((p) => typeof p.discoverAllColumns === 'function');
    if (providers.length > 0 && complete.length === providers.length) {
      return mergeDiscoveredColumns(complete.map((p) => p.discoverAllColumns!()));
    }
    return discoverColumns(providers, Array.from(selectedTypes));
  }, [providers, selectedTypes]);
  const valueOptions = useListValueOptions(groupsNeedListValues(filterState.groups), stores, storeViews, providers, mutationVersion);
  const listValueOptions = useMemo(() => ({ ...valueOptions, discovered, zoneSets }), [valueOptions, discovered, zoneSets]);

  const toggleType = useCallback((type: IfcTypeEnum) => {
    setSelectedTypes(prev => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }, []);

  const addColumn = useCallback((col: ColumnDefinition) => {
    setColumns(prev => (prev.some(c => c.id === col.id) ? prev : [...prev, col]));
  }, []);

  const removeColumn = useCallback((id: string) => {
    setColumns(prev => prev.filter(c => c.id !== id));
    // Keep grouping consistent when its column is removed.
    setGroupByColumnIds(prev => (prev.includes(id) ? prev.filter(g => g !== id) : prev));
    setSumColumnIds(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const selectedColumnIds = useMemo(() => new Set(columns.map(c => c.id)), [columns]);
  const materialId = createMaterialIdResolver(columns, selectedColumnIds);
  const layerColumns = materialColumns(materialLayers === 'components', t);
  const toggleLayers = (mode: true | 'components') => {
    const next = materialLayers === mode ? false : mode;
    const fields = next ? materialColumns(next === 'components', t) : [];
    for (const col of columns) {
      if (col.source !== 'material' || !isLayerModeField(col.propertyName)) continue;
      const replacement = fields.find(field => field.propertyName === col.propertyName);
      if (!replacement) removeColumn(col.id);
      else setColumns(prev => prev.map(c => c.id === col.id ? { ...c, label: replacement.label } : c));
    }
    if (next && !columns.some(col => col.source === 'material' && col.propertyName === 'Material')) {
      addColumn({ id: materialId('col-material', 'Material'), source: 'material', propertyName: 'Material', label: t('lists.builder.layerMaterial') });
    }
    for (const field of fields) {
      addColumn({ ...field, id: materialId(field.id, field.propertyName) });
    }
    setMaterialLayers(next);
  };

  // Edit a column's definition IN PLACE — same array position, same id, so the column order and
  // the results table's width, sort and colour-by survive (issue #1591 follow-up). Ids are unique
  // once a list is loaded (#13776). The list is re-run from the existing Run action.
  const updateColumn = useCallback((id: string, next: ColumnDefinition) => {
    setColumns(prev => updateColumnInPlace(prev, id, next));
  }, []);

  const toggleColumn = useCallback((col: ColumnDefinition) => {
    // Delegate to add/removeColumn so the removal path shares removeColumn's
    // grouping + sum cleanup — otherwise toggling off a grouped/summed column
    // would strand a stale level in the config until buildDefinition prunes it.
    if (columns.some(c => c.id === col.id)) removeColumn(col.id);
    else addColumn(col);
  }, [columns, addColumn, removeColumn]);

  // Would `draft` duplicate an EXISTING column's definition? Keyed by content
  // (source + set + property), not by column id, so the guard still fires after
  // an in-place edit drifted a column's definition away from its (stable) id.
  // `excludeId` skips the slot being edited, so re-saving a column unchanged
  // isn't flagged as a self-duplicate.
  const isDuplicateColumn = useCallback(
    (draft: ColumnDraft, excludeId?: string): boolean => {
      const key = draftDefKey(draft);
      return columns.some((c) => c.id !== excludeId && columnDefKey(c) === key);
    },
    [columns],
  );

  const moveColumn = useCallback((idx: number, direction: -1 | 1) => {
    setColumns(prev => {
      const target = idx + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  }, []);

  const toggleSumColumn = useCallback((id: string) => {
    setSumColumnIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Set / clear one grouping level. An empty id removes the level; setting the
  // slot one past the end appends a new level (multi-criteria grouping #1790).
  const setGroupLevel = useCallback((level: number, id: string) => {
    setGroupByColumnIds(prev => {
      const next = [...prev];
      if (id === '') {
        if (level < next.length) next.splice(level, 1);
      } else if (level < next.length) {
        next[level] = id;
      } else {
        next.push(id);
      }
      // Safety de-dup (the selects already hide ids used at other levels).
      return next.filter((v, i) => next.indexOf(v) === i);
    });
  }, []);

  const buildDefinition = useCallback((): ListDefinition => {
    const validGroupIds = groupByColumnIds.filter(id => columns.some(c => c.id === id));
    // Parent measures are blank on expanded rows, but retain their saved settings.
    const sumCols = columns.filter(c => sumColumnIds.has(c.id)).map(c => c.id);
    // Keep grouping when there's a valid group column OR any sum column — sums
    // alone still produce grand totals, and may have been set from the table.
    // The Builder form has no `view` control of its own (that toggle lives on
    // the results table, issue #1790 round 2) — `rebuildGrouping` spreads
    // `initial?.grouping` first, so `view` (and any future field) survives
    // instead of being silently reset when other settings are edited here.
    const grouping = rebuildGrouping(initial?.grouping, validGroupIds, sumCols);
    return {
      id: initial?.id ?? crypto.randomUUID(),
      name: name || 'Untitled List',
      description: description || undefined,
      createdAt: initial?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      entityTypes: Array.from(selectedTypes),
      // Preserve a filter-snapshot scope (set at creation; not edited here).
      expressIdsByModel: initial?.expressIdsByModel,
      modelTagScope, capturedScope,
      groups: filterState.groups,
      unreadableConditions,
      columns,
      materialLayers: materialLayers || undefined,
      grouping,
    };
  }, [initial, name, description, selectedTypes, modelTagScope, capturedScope, filterState.groups, unreadableConditions, columns, materialLayers, groupByColumnIds, sumColumnIds]);

  const handleSave = useCallback(() => onSave(buildDefinition()), [buildDefinition, onSave]);
  const handleRun = useCallback(() => onExecute(buildDefinition()), [buildDefinition, onExecute]);

  const totalSelectedEntities = useMemo(() => {
    let count = 0;
    for (const type of selectedTypes) count += typeCounts.get(type) ?? 0;
    return count;
  }, [selectedTypes, typeCounts]);

  // A snapshot list (from "Create list" in the search filter) is frozen to an
  // explicit element set; the entity-type scope doesn't apply.
  const snapshotCount = initial?.expressIdsByModel
    ? Object.values(initial.expressIdsByModel).reduce((n, ids) => n + ids.length, 0)
    : 0;
  const isSnapshot = snapshotCount > 0;

  const canRun = columns.length > 0;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <CapturedScopeControl scope={capturedScope} onChange={setCapturedScope} />
      <ScrollArea className="flex-1">
        <div className="px-3 py-3 space-y-5">
          {/* Identity */}
          <div className="space-y-2">
            <Input aria-label={t('lists.builder.nameInputLabel')}
              placeholder={t('lists.builder.namePlaceholder')}
              value={name}
              onChange={e => setName(e.target.value)}
              className="h-9 text-sm font-medium"
            />
            <Input aria-label={t('lists.builder.descriptionInputLabel')}
              placeholder={t('lists.builder.descriptionPlaceholder')}
              value={description}
              onChange={e => setDescription(e.target.value)}
              className="h-7 text-xs"
            />
          </div>

          {/* Scope: entity types — or a frozen filter snapshot */}
          <ListScopeSection
            isSnapshot={isSnapshot}
            snapshotCount={snapshotCount}
            scopeTypes={scopeTypes}
            selectedTypes={selectedTypes}
            totalSelectedEntities={totalSelectedEntities}
            onToggleType={toggleType}
            modelTagScope={modelTagScope}
            onModelTagScopeChange={setModelTagScope}
          />

          {/* Filters */}
          <Section label={t('lists.builder.sectionFilters')} hint={filterState.groups.some((group) => group.rules.length > 0) || unreadableConditions.length > 0
            ? formatLocaleCount(filterState.groups.reduce((count, group) => count + group.rules.length, unreadableConditions.length), locale)
            : undefined}>
            <ListValueOptionsContext.Provider value={listValueOptions}>
              <FilterGroupEditor groups={filterState.groups} activeGroup={filterState.activeGroup}
                onChange={setFilterState} allowedKinds={LIST_FILTER_KINDS} models={filterModels} />
            </ListValueOptionsContext.Provider>
            <UnreadableListFilters rows={unreadableConditions} onChange={setUnreadableConditions} />
          </Section>

          {/* Columns */}
          <Section label={t('lists.builder.sectionColumns')} hint={columns.length > 0 ? formatLocaleCount(columns.length, locale) : undefined}>
            <div className="space-y-1">
              <div className="flex flex-wrap gap-1.5">
                <Chip selected={materialLayers === true} onClick={() => toggleLayers(true)}>{t('lists.builder.layerRows')}</Chip>
                <Chip selected={materialLayers === 'components'} onClick={() => toggleLayers('components')}>{t('lists.builder.componentRows')}</Chip>
              </div>
              {materialLayers && <p className="text-xs text-muted-foreground">{t(materialLayers === 'components' ? 'lists.builder.componentHint' : 'lists.builder.layerHint')}</p>}
            </div>
            {columns.length > 0 && (
              <SelectedColumns
                columns={columns}
                discovered={discovered}
                onMove={moveColumn}
                onRemove={removeColumn}
                onUpdate={updateColumn}
                isDuplicate={isDuplicateColumn}
              />
            )}
            <ColumnPicker
              discovered={discovered}
              zoneSets={zoneSets} classificationSystems={valueOptions.classificationSystems}
              layerColumns={materialLayers ? layerColumns : []}
              selectedIds={selectedColumnIds}
              materialId={materialId}
              onAdd={addColumn}
              onToggle={toggleColumn}
              isDuplicate={isDuplicateColumn}
            />
          </Section>

          {/* Grouping & totals */}
          {columns.length > 0 && (
            <Section label={t('lists.builder.sectionGroupingTotals')}>
              <GroupingBody
                columns={columns}
                sumColumns={materialLayers ? columns.filter(canSumMaterialColumn) : columns}
                groupByColumnIds={groupByColumnIds}
                sumColumnIds={sumColumnIds}
                onGroupLevelChange={setGroupLevel}
                onToggleSum={toggleSumColumn}
              />
            </Section>
          )}
        </div>
      </ScrollArea>

      {/* Bottom actions */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-t bg-muted/30">
        <Button size="sm" onClick={handleRun} disabled={!canRun} className="h-8 gap-1.5 text-xs font-medium">
          <Play className="h-3.5 w-3.5" /> {t('common.run')}
        </Button>
        <Button variant="outline" size="sm" onClick={handleSave} disabled={!canRun} className="h-8 gap-1.5 text-xs">
          <Save className="h-3.5 w-3.5" /> {t('common.save')}
        </Button>
        <div className="flex-1" />
        <Button variant="ghost" size="sm" onClick={onCancel} className="h-8 text-xs">
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}
