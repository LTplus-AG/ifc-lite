/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import React, { useMemo, useState } from 'react';
import { Plus, ChevronDown, ChevronRight, ChevronUp, Check } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Button } from '@/components/ui/button';
import { ComboInput } from '@/components/ui/combo-input';
import { cn } from '@/lib/utils';
import type { ColumnDefinition, DiscoveredColumns } from '@ifc-lite/lists';
import { useViewerStore } from '@/store';
import type { ZoneSet } from '@/lib/zones';
import type { ColumnDraft } from '@/lib/lists/column-edit';
import { dynamicListColumns } from '@/lib/lists/dynamic-columns';
import { useTranslation } from '@/i18n/useTranslation';
import { createMaterialIdResolver } from './material-columns';
import { Chip } from './ListBuilder.parts';
import { PatternHint } from './PatternHint';
import { previewSetPattern } from './pattern-preview';
import { COMMON_COLUMNS } from './list-common-columns';

export interface ColumnPickerProps {
  layerColumns: ColumnDefinition[];
  discovered: DiscoveredColumns;
  /** Every currently-defined zone set (issue #1810) — one quick-add chip per set. */
  zoneSets: ZoneSet[];
  /** Classification systems in the loaded models (#14403) — one quick-add chip per system. */
  classificationSystems?: readonly string[];
  selectedIds: Set<string>;
  materialId: ReturnType<typeof createMaterialIdResolver>;
  onAdd: (col: ColumnDefinition) => void;
  onToggle: (col: ColumnDefinition) => void;
  isDuplicate: (draft: ColumnDraft, excludeId?: string) => boolean;
}

export function ColumnPicker({
  layerColumns,
  discovered,
  zoneSets,
  classificationSystems,
  selectedIds,
  materialId,
  onAdd,
  onToggle,
  isDuplicate,
}: ColumnPickerProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleSection = (id: string) =>
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const psetEntries = useMemo(
    () => Array.from(discovered.properties.entries()).sort(([a], [b]) => a.localeCompare(b)),
    [discovered.properties],
  );
  const qtoEntries = useMemo(
    () => Array.from(discovered.quantities.entries()).sort(([a], [b]) => a.localeCompare(b)),
    [discovered.quantities],
  );

  const lenses = useViewerStore((st) => st.savedLenses);
  const dynamicColumns = useMemo(
    () => dynamicListColumns(zoneSets, lenses, classificationSystems),
    [zoneSets, lenses, classificationSystems],
  );

  return (
    <div className="space-y-2">
      {/* Quick-add grid of the first-class columns */}
      <div className="flex flex-wrap gap-1.5">
        {[...COMMON_COLUMNS, ...layerColumns, ...dynamicColumns].map(({ id: defaultId, source, psetName, propertyName, label }) => {
          const id = source === 'material' ? materialId(defaultId, propertyName) : defaultId;
          const selected = selectedIds.has(id);
          return (
            <Chip
              key={defaultId}
              selected={selected}
              onClick={() => onToggle({ id, source, psetName, propertyName, label })}
            >
              {selected && <Check className="h-3 w-3" />}
              {label}
            </Chip>
          );
        })}
      </div>

      {(psetEntries.length > 0 || qtoEntries.length > 0) && (
        <div className="rounded-md border border-border/60">
          {psetEntries.map(([psetName, propNames]) => (
            <PickerGroup
              key={`pset-${psetName}`}
              title={psetName}
              badge="Pset"
              expanded={expanded.has(`pset-${psetName}`)}
              onToggle={() => toggleSection(`pset-${psetName}`)}
            >
              {propNames.map(propName => {
                const id = `prop-${psetName}-${propName}`.toLowerCase().replace(/\s+/g, '-');
                return (
                  <PickerItem
                    key={id}
                    label={propName}
                    selected={selectedIds.has(id)}
                    onAdd={() => onAdd({ id, source: 'property', psetName, propertyName: propName, label: propName })}
                  />
                );
              })}
            </PickerGroup>
          ))}
          {qtoEntries.map(([qsetName, quantNames]) => (
            <PickerGroup
              key={`qset-${qsetName}`}
              title={qsetName}
              badge="Qty"
              expanded={expanded.has(`qset-${qsetName}`)}
              onToggle={() => toggleSection(`qset-${qsetName}`)}
            >
              {quantNames.map(quantName => {
                const id = `quant-${qsetName}-${quantName}`.toLowerCase().replace(/\s+/g, '-');
                return (
                  <PickerItem
                    key={id}
                    label={quantName}
                    selected={selectedIds.has(id)}
                    onAdd={() => onAdd({ id, source: 'quantity', psetName: qsetName, propertyName: quantName, label: quantName })}
                  />
                );
              })}
            </PickerGroup>
          ))}
        </div>
      )}

      {/* Custom / pattern column with `/regex/` support (issue #1591 follow-up). */}
      <CustomColumnEntry discovered={discovered} onAdd={onAdd} isDuplicate={isDuplicate} />
    </div>
  );
}

function CustomColumnEntry({
  discovered,
  onAdd,
  isDuplicate,
}: {
  discovered: DiscoveredColumns;
  onAdd: (col: ColumnDefinition) => void;
  isDuplicate: (draft: ColumnDraft, excludeId?: string) => boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <PlainButton
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1.5 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground"
      >
        <Plus className="h-3.5 w-3.5" /> {t('lists.builder.customColumn')}
        <span className="ml-auto font-mono text-2xs opacity-70">{t('lists.builder.customColumnHint')}</span>
      </PlainButton>
    );
  }

  return (
    <ColumnEditorPanel
      mode="add"
      discovered={discovered}
      initial={{ source: 'property', setName: '', propName: '' }}
      isDuplicate={(draft) => isDuplicate(draft)}
      onSubmit={(draft) =>
        onAdd({
          id: customColumnId(draft),
          source: draft.source,
          psetName: draft.setName,
          propertyName: draft.propName,
          label: draft.propName,
        })
      }
      onClose={() => setOpen(false)}
    />
  );
}

/**
 * Id for a custom / pattern column. Slugified like discovered-column ids
 * (collapse whitespace) but case-preserving because regex patterns are case-sensitive.
 */
function customColumnId(draft: ColumnDraft): string {
  return `custom-${draft.source}-${draft.setName}-${draft.propName}`.replace(/\s+/g, '-');
}

/**
 * Shared property/quantity column editor used both for adding a custom column
 * and for editing an existing one in place (issue #1591 follow-up).
 */
export function ColumnEditorPanel({
  mode,
  discovered,
  initial,
  onSubmit,
  onClose,
  isDuplicate,
}: {
  mode: 'add' | 'edit';
  discovered: DiscoveredColumns;
  initial: ColumnDraft;
  onSubmit: (draft: ColumnDraft) => void;
  onClose: () => void;
  isDuplicate?: (draft: ColumnDraft) => boolean;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState<'property' | 'quantity'>(initial.source);
  const [setName, setSetName] = useState(initial.setName);
  const [propName, setPropName] = useState(initial.propName);

  const setOptions = useMemo<string[]>(
    () => Array.from((source === 'quantity' ? discovered.quantities : discovered.properties).keys()).sort(),
    [discovered, source],
  );
  // Suggest property names only when the typed set is an exact discovered set.
  const propOptions = useMemo<string[]>(
    () => [...((source === 'quantity' ? discovered.quantities : discovered.properties).get(setName.trim()) ?? [])],
    [discovered, source, setName],
  );

  const set = setName.trim();
  const prop = propName.trim();
  const preview = useMemo(() => previewSetPattern(set, setOptions), [set, setOptions]);
  const draft: ColumnDraft = { source, setName: set, propName: prop };
  const duplicate = isDuplicate?.(draft) ?? false;
  const canSubmit = set.length > 0 && prop.length > 0 && !preview.isInvalid && !duplicate;

  const submit = () => {
    if (!canSubmit) return;
    onSubmit(draft);
    // Adding keeps the set + source so several properties from the same set can be added in a row.
    if (mode === 'add') setPropName('');
  };

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-card p-2.5">
      <div className="flex items-center gap-1.5">
        <Chip selected={source === 'property'} onClick={() => setSource('property')}>{t('common.property')}</Chip>
        <Chip selected={source === 'quantity'} onClick={() => setSource('quantity')}>{t('common.quantity')}</Chip>
        {preview.isPattern && (
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-2xs font-medium uppercase tracking-wide text-primary">
            {t('lists.builder.regexBadge')}
          </span>
        )}
        <PlainButton
          onClick={onClose}
          aria-label={mode === 'add' ? t('lists.builder.closeCustomColumnAriaLabel') : t('lists.builder.closeEditorAriaLabel')}
          className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </PlainButton>
      </div>
      <div className="flex items-center gap-1.5">
        <ComboInput aria-label={t(source === 'quantity' ? 'lists.builder.quantitySetInputLabel' : 'lists.builder.propertySetInputLabel')}
          value={setName}
          options={setOptions}
          placeholder={source === 'quantity' ? t('lists.builder.quantitySetPlaceholder') : t('lists.builder.propertySetPlaceholder')}
          className="h-7 min-w-0 flex-1 text-xs"
          onChange={setSetName}
        />
        <ComboInput aria-label={t(source === 'quantity' ? 'lists.builder.quantityNameInputLabel' : 'lists.builder.propertyNameInputLabel')}
          value={propName}
          options={propOptions}
          placeholder={source === 'quantity' ? t('lists.builder.quantityNamePlaceholder') : t('lists.builder.propertyNamePlaceholder')}
          className="h-7 min-w-0 flex-1 text-xs"
          onChange={setPropName}
        />
        <Button
          size="sm"
          onClick={submit}
          disabled={!canSubmit}
          aria-label={mode === 'add' ? t('lists.builder.addCustomColumnAriaLabel') : t('lists.builder.saveColumnAriaLabel')}
          className="h-7 shrink-0 px-2"
        >
          {mode === 'add' ? <Plus className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
        </Button>
      </div>
      <PatternHint preview={preview} />
    </div>
  );
}

function PickerGroup({
  title,
  badge,
  expanded,
  onToggle,
  children,
}: {
  title: string;
  badge: string;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="border-b border-border/50 last:border-b-0">
      <PlainButton
        className="flex w-full items-center gap-1.5 px-2 py-1.5 text-xs hover:bg-muted/50"
        onClick={onToggle}
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
        <span className="truncate font-medium">{title}</span>
        <span className="ml-auto rounded bg-muted px-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          {badge}
        </span>
      </PlainButton>
      {expanded && <div className="px-1 pb-1">{children}</div>}
    </div>
  );
}

function PickerItem({
  label,
  selected,
  onAdd,
}: {
  label: string;
  selected: boolean;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  return (
    <PlainButton
      className={cn(
        'flex w-full items-center gap-1.5 rounded px-2 py-1 text-xs',
        selected ? 'cursor-default text-muted-foreground' : 'cursor-pointer hover:bg-muted/60',
      )}
      onClick={onAdd}
      disabled={selected}
    >
      {selected ? <Check className="h-3 w-3 text-primary" /> : <Plus className="h-3 w-3" />}
      <span className="truncate">{label}</span>
      {selected && <span className="ml-auto text-2xs">{t('lists.builder.added')}</span>}
    </PlainButton>
  );
}
