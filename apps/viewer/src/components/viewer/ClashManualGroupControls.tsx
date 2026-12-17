/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FilePlus, Focus, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { Clash } from '@ifc-lite/clash';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';

function GroupAction({ label, disabled, onClick, children, destructive, stretch }: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  destructive?: boolean;
  stretch?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'shrink-0 text-muted-foreground',
        destructive ? 'hover:text-destructive' : 'hover:text-foreground',
        stretch && 'h-auto min-h-7',
      )}
    >
      {children}
    </Button>
  );
}

interface ClashGroupHeaderProps {
  sectionKey: string;
  label: string;
  color?: string;
  count: number;
  collapsed: boolean;
  manualGroupId?: string;
  creatingTopic: boolean;
  onToggle: (key: string) => void;
  onFocus: (groupId: string) => void;
  onCreateBcf: (groupId: string) => void;
  onAddToGroup: (groupId: string) => void;
  onRename: (groupId: string, label: string) => void;
  onRemove: (groupId: string) => void;
}

export function ClashGroupHeader({
  sectionKey,
  label,
  color,
  count,
  collapsed,
  manualGroupId,
  creatingTopic,
  onToggle,
  onFocus,
  onCreateBcf,
  onAddToGroup,
  onRename,
  onRemove,
}: ClashGroupHeaderProps) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-center border-b border-border/60 text-xs font-medium">
      <Button type="button" variant="ghost" size="sm"
        onClick={() => onToggle(sectionKey)}
        aria-expanded={!collapsed}
        aria-label={t(collapsed ? 'clashGroups.expand' : 'clashGroups.collapse', { name: label })}
        className="h-7 min-w-0 flex-1 justify-start gap-1.5 rounded-none px-2 hover:bg-muted/50"
      >
        {collapsed ? <ChevronRight /> : <ChevronDown />}
        {color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />}
        <span className="truncate">{label}</span>
        <span className="ml-auto tabular-nums text-muted-foreground">{count}</span>
      </Button>
      {manualGroupId && (
        <div className="flex shrink-0 items-center pr-1">
          <GroupAction label={t('clashGroups.focus')} onClick={() => onFocus(manualGroupId)}>
            <Focus />
          </GroupAction>
          <GroupAction label={t('clashGroups.addToGroup')} onClick={() => onAddToGroup(manualGroupId)}>
            <Plus />
          </GroupAction>
          <GroupAction label={t('clashGroups.createBcf')} disabled={creatingTopic} onClick={() => onCreateBcf(manualGroupId)}>
            <FilePlus />
          </GroupAction>
          <GroupAction label={t('clashGroups.rename')} onClick={() => onRename(manualGroupId, label)}>
            <Pencil />
          </GroupAction>
          <GroupAction destructive label={t('clashGroups.ungroup')} onClick={() => onRemove(manualGroupId)}>
            <Trash2 />
          </GroupAction>
        </div>
      )}
    </div>
  );
}

export function ClashGroupingCheckbox({
  clash,
  checked,
  onChange,
}: {
  clash: Clash;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <label htmlFor={id} className="flex items-center pl-2" title={t('clashGroups.selectForGrouping')}>
      <Checkbox
        id={id}
        aria-label={t('clashGroups.select', { first: clash.a.name ?? clash.a.key, second: clash.b.name ?? clash.b.key })}
        checked={checked}
        onCheckedChange={onChange}
      />
    </label>
  );
}

export function RemoveFromClashGroupButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <GroupAction destructive stretch label={t('clashGroups.removeMember')} onClick={onClick}>
      <X />
    </GroupAction>
  );
}
