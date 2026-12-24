/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Copy, GripVertical, X } from 'lucide-react';
import type { LensRule } from '@ifc-lite/lens';
import { emptyFilterGroup } from '@ifc-lite/rules';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { ColorInput } from '@/components/ui/color-input';
import { useViewerStore } from '@/store';
import { cn } from '@/lib/utils';
import { UNREADABLE_FILTER_GROUPS } from '@/lib/lens/migrate-saved-lens-rule';
import { useTranslation } from '@/i18n';
import { FilterGroupEditor, type FilterGroupEditorState } from './FilterGroupEditor';

const ruleIcon = 'h-6 w-6 shrink-0 rounded-sm [&_svg]:size-3.5';

export interface LensRuleEditorProps {
  rule: LensRule;
  index: number;
  onChange: (patch: Partial<LensRule>) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  isDragging?: boolean;
  isDragOver?: boolean;
  dropEdge?: 'top' | 'bottom';
  onDragStart?: (index: number) => void;
  onDragEnter?: (index: number) => void;
  onDragEnd?: () => void;
  onDrop?: (index: number) => void;
  onMove?: (from: number, to: number) => void;
}

export function LensRuleEditor({
  rule, index, onChange, onRemove, onDuplicate, isDragging, isDragOver,
  dropEdge, onDragStart, onDragEnter, onDragEnd, onDrop, onMove,
}: LensRuleEditorProps) {
  const { t } = useTranslation();
  const models = useViewerStore((state) => state.models);
  const modelOptions = useMemo(() => [...models.values()].map((model) => ({
    id: model.id, name: model.name, sourceFingerprint: model.sourceFingerprint,
  })), [models]);
  const [activeGroup, setActiveGroup] = useState(0);
  const groupStateRef = useRef<FilterGroupEditorState>({ groups: rule.groups ?? [], activeGroup });
  useLayoutEffect(() => {
    groupStateRef.current.groups = rule.groups ?? [];
  }, [rule.groups]);

  const changeGroups = (updater: (prev: FilterGroupEditorState) => FilterGroupEditorState) => {
    const next = updater(groupStateRef.current);
    groupStateRef.current = next;
    setActiveGroup(next.activeGroup);
    onChange({ groups: next.groups, unreadableLegacy: undefined });
  };

  return (
    // The fieldset is a pointer drop target; keyboard reordering stays on its native handle button.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <fieldset
      className={cn(
        'px-2 py-1.5 space-y-2 border-y-2 border-transparent transition',
        isDragOver && (dropEdge === 'bottom' ? 'border-b-primary' : 'border-t-primary'),
        isDragging && 'opacity-40',
      )}
      onDragOver={onDrop ? (event) => { event.preventDefault(); onDragEnter?.(index); } : undefined}
      onDrop={onDrop ? (event) => { event.preventDefault(); onDrop(index); } : undefined}
    >
      <legend className="sr-only">{rule.name}</legend>
      <div className="flex items-center gap-1">
        <IconButton
          size="icon-xs"
          disabled={!onMove}
          draggable={!!onMove}
          onDragStart={onMove ? (event) => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', String(index));
            onDragStart?.(index);
          } : undefined}
          onDragEnd={onMove ? () => onDragEnd?.() : undefined}
          onKeyDown={onMove ? (event) => {
            if (event.key === 'ArrowUp') { event.preventDefault(); onMove(index, index - 1); }
            else if (event.key === 'ArrowDown') { event.preventDefault(); onMove(index, index + 1); }
          } : undefined}
          label={t('lensPanel.ruleEditor.reorderAriaLabel')}
          tooltip={onMove ? t('lensPanel.ruleEditor.reorderTooltip') : undefined}
          className={cn(ruleIcon, '-ml-1', onMove
            ? 'cursor-grab active:cursor-grabbing text-muted-foreground focus-visible:ring-1 focus-visible:ring-primary'
            : 'invisible')}
        >
          <GripVertical aria-hidden />
        </IconButton>
        <ColorInput
          value={rule.color}
          onChange={(event) => onChange({ color: event.target.value })}
          aria-label={t('lensPanel.ruleEditor.colorAriaLabel')} className="size-6 border-0"
        />
        <Input
          type="text"
          value={rule.name}
          onChange={(event) => onChange({ name: event.target.value })}
          aria-label={t('lensPanel.ruleEditor.nameAriaLabel')}
          className="h-7 flex-1 min-w-0 text-xs px-1.5 bg-background rounded-sm shadow-none"
        />
        <select
          value={rule.action}
          onChange={(event) => onChange({ action: event.target.value as LensRule['action'] })}
          aria-label={t('lensPanel.ruleEditor.actionAriaLabel')}
          className="text-xs px-1.5 py-1 bg-background border border-input rounded-sm"
        >
          <option value="colorize">{t('lensPanel.action.colorize')}</option>
          <option value="transparent">{t('lensPanel.action.transparent')}</option>
          <option value="hide">{t('common.hide')}</option>
        </select>
        <IconButton size="icon-xs" className={ruleIcon} onClick={onDuplicate} label={t('lensPanel.ruleEditor.duplicateTooltip')}>
          <Copy aria-hidden />
        </IconButton>
        <IconButton size="icon-xs" className={ruleIcon} onClick={onRemove} label={t('lensPanel.ruleEditor.removeTooltip')}>
          <X aria-hidden />
        </IconButton>
      </div>
      {rule.unreadableLegacy ? (
        <div role="alert" className="pl-7 text-xs text-warn">
          <p>{t('lensPanel.ruleEditor.unreadableCondition', {
            reason: rule.unreadableLegacy.reason === UNREADABLE_FILTER_GROUPS ? t('lensPanel.ruleEditor.unreadableGroups') : rule.unreadableLegacy.reason,
          })}</p>
          <Button type="button" variant="link" size="sm" className="h-auto min-h-6 whitespace-normal px-0 text-warn underline" onClick={() => changeGroups(() => ({ groups: [emptyFilterGroup()], activeGroup: 0 }))}>
            {t('lensPanel.ruleEditor.replaceCondition')}
          </Button>
        </div>
      ) : (
        <div className="pl-7">
          <FilterGroupEditor
            groups={rule.groups ?? []}
            activeGroup={activeGroup}
            onChange={changeGroups}
            models={modelOptions}
          />
        </div>
      )}
    </fieldset>
  );
}
