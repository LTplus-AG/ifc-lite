/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { Trash2, ChevronDown, ChevronUp, GripVertical, Pencil } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { cn } from '@/lib/utils';
import type { ColumnDefinition, DiscoveredColumns } from '@ifc-lite/lists';
import {
  isEditableColumn,
  draftFromColumn,
  columnFromDraft,
  type ColumnDraft,
} from '@/lib/lists/column-edit';
import { useTranslation } from '@/i18n/useTranslation';
import { ColumnEditorPanel } from './ListColumnPicker';

const SOURCE_TAG: Record<ColumnDefinition['source'], string> = {
  attribute: 'attr',
  property: 'pset',
  quantity: 'qty',
  material: 'mat',
  classification: 'cls',
  spatial: 'storey',
  model: 'model',
  zone: 'zone',
  geometry: 'world',
  customGrouping: 'group',
};

/** `spatial`/`zone` tags reflect level/mode; everything else uses the flat per-source tag. */
function colSourceTag(col: ColumnDefinition): string {
  if (col.source === 'spatial') return (col.propertyName || 'Storey').toLowerCase();
  if (col.source === 'zone') return (col.propertyName || 'Zone').toLowerCase();
  return SOURCE_TAG[col.source];
}

function ColSourceTag({ col }: { col: ColumnDefinition }) {
  return (
    <span className="shrink-0 rounded bg-muted px-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
      {colSourceTag(col)}
    </span>
  );
}

/** Ordered, reorderable list of selected columns with optional inline editor. */
export function SelectedColumns({
  columns,
  discovered,
  onMove,
  onRemove,
  onUpdate,
  isDuplicate,
}: {
  columns: ColumnDefinition[];
  discovered: DiscoveredColumns;
  onMove: (idx: number, dir: -1 | 1) => void;
  onRemove: (id: string) => void;
  onUpdate: (id: string, next: ColumnDefinition) => void;
  isDuplicate: (draft: ColumnDraft, excludeId?: string) => boolean;
}) {
  const { t } = useTranslation();
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <div className="mb-3 space-y-1">
      {columns.map((col, idx) => {
        const editing = editingId === col.id;
        const editable = isEditableColumn(col);
        return (
          <div key={col.id} className="space-y-1">
            <div className="group flex items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 py-1 text-xs">
              <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
              <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{idx + 1}</span>
              <span className="flex-1 truncate font-medium">
                {col.label ?? col.propertyName}
                {col.psetName && <span className="ml-1 font-normal text-muted-foreground">· {col.psetName}</span>}
              </span>
              <ColSourceTag col={col} />
              {editable && (
                <PlainButton
                  onClick={() => setEditingId(editing ? null : col.id)}
                  aria-label={editing ? t('lists.builder.closeEditorAriaLabel') : t('lists.builder.editColumnAriaLabel')}
                  aria-pressed={editing}
                  className={cn(
                    'shrink-0 hover:text-foreground',
                    editing ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </PlainButton>
              )}
              <PlainButton
                onClick={() => onMove(idx, -1)}
                disabled={idx === 0}
                aria-label={t('lists.builder.moveUpAriaLabel')}
                className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-25"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </PlainButton>
              <PlainButton
                onClick={() => onMove(idx, 1)}
                disabled={idx === columns.length - 1}
                aria-label={t('lists.builder.moveDownAriaLabel')}
                className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-25"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </PlainButton>
              <PlainButton
                onClick={() => { if (editing) setEditingId(null); onRemove(col.id); }}
                aria-label={t('lists.builder.removeColumnAriaLabel')}
                className="shrink-0 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </PlainButton>
            </div>
            {editing && editable && (
              <ColumnEditorPanel
                mode="edit"
                discovered={discovered}
                initial={draftFromColumn(col)}
                isDuplicate={(draft) => isDuplicate(draft, col.id)}
                onSubmit={(draft) => { onUpdate(col.id, columnFromDraft(draft, col.id, col)); setEditingId(null); }}
                onClose={() => setEditingId(null)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
