/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TaskEditCard — Properties card that renders when a single Gantt task is
 * selected, exposing the edit fields from P1 of the schedule-editing plan.
 *
 * Scope (P1):
 *   • Identity: Name, Identification, Description, PredefinedType, Milestone
 *   • Time: Start / Finish / Duration (any-two-of-three → third is derived)
 *   • Products: count + add-from-3D-selection / remove-from-3D-selection
 *   • Delete task (cascades sequences + descendants in the slice)
 *
 * Not in P1: dependency editing, inline rename, bar-drag (those are P2/P4).
 *
 * The card is controlled: every field reads from `scheduleData` via the
 * store and writes through the slice's edit actions. Those actions push
 * snapshots onto the undo stack so every field change is reversible.
 */

import { memo, useState } from 'react';
import { PlainButton } from '@/components/ui/plain-button';
import { CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ClipboardList, ChevronDown, Diamond, Trash2, Info } from 'lucide-react';
import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { useShallow } from 'zustand/react/shallow';
import { collectTaskDeletionPlan } from '@/store/slices/schedule-selectors';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { EXPRESS_GLOBAL_ID_ATTRIBUTE, EXPRESS_IDENTIFICATION_ATTRIBUTE, EXPRESS_NAME_ATTRIBUTE, EXPRESS_PREDEFINED_TYPE_ATTRIBUTE } from './express-labels';
import { PersistentCollapsible } from './PersistentCollapsible';
import { TaskProductsSection } from './TaskProductsSection';
import { useTaskDrafts } from './useTaskDrafts';

const EMPTY_TASKS: readonly ScheduleTaskInfo[] = [];

/** IfcTaskTypeEnum values — same list as the Generate dialog. */
const TASK_TYPES: readonly string[] = [
  'CONSTRUCTION', 'INSTALLATION', 'DEMOLITION', 'DISMANTLE', 'DISPOSAL',
  'MAINTENANCE', 'LOGISTIC', 'MOVE', 'OPERATION', 'REMOVAL', 'RENOVATION',
  'ATTENDANCE', 'USERDEFINED', 'NOTDEFINED',
];

interface TaskEditCardProps {
  /** Global ID of the task being edited. */
  taskGlobalId: string;
}

export const TaskEditCard = memo(function TaskEditCard({ taskGlobalId }: TaskEditCardProps) {
  const { t, locale } = useTranslation();
  // Pull the current task + sibling store actions in a single selector so
  // re-renders stay predictable.
  const {
    task,
    tasks,
    updateTask,
    deleteTask,
    scheduleIsEdited,
  } = useViewerStore(useShallow((s) => ({
    task: s.scheduleData?.tasks.find((t) => t.globalId === taskGlobalId) ?? null,
    tasks: s.scheduleData?.tasks ?? EMPTY_TASKS,
    updateTask: s.updateTask,
    deleteTask: s.deleteTask,
    scheduleIsEdited: s.scheduleIsEdited,
  })));
  // Text inputs commit on blur / Enter; time inputs after a short debounce and on blur.
  const { values: drafts, edit, endEdit } = useTaskDrafts(taskGlobalId, task);

  const [showDetails, setShowDetails] = useState(false);
  const [confirmDeleteTaskId, setConfirmDeleteTaskId] = useState<string | null>(null);
  if (confirmDeleteTaskId !== null && confirmDeleteTaskId !== taskGlobalId) {
    setConfirmDeleteTaskId(null);
  }
  const confirmDelete = confirmDeleteTaskId === taskGlobalId;

  if (!task) return null;
  const descendantCount = confirmDelete ? collectTaskDeletionPlan(tasks, taskGlobalId).descendantCount : 0;

  return (
    <PersistentCollapsible id="task-edit" className="border-2 border-primary/40 bg-primary/5 w-full max-w-full overflow-hidden">
      <CollapsibleTrigger className="group/disclosure flex items-center gap-2 w-full p-2.5 hover:bg-primary/10 text-left transition-colors overflow-hidden">
        <ClipboardList className="h-3.5 w-3.5 text-primary shrink-0" />
        <span className="font-bold text-xs text-primary truncate flex-1 min-w-0">
          {t('properties.taskEdit.heading')}
        </span>
        {scheduleIsEdited && (
          <span className="text-2xs font-medium bg-warn-surface px-1.5 py-0.5 border border-warn-border text-warn shrink-0">
            {t('properties.taskEdit.pendingBadge')}
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform group-data-[state=closed]/disclosure:-rotate-90" aria-hidden="true" />
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="border-t-2 border-primary/40 p-3 grid gap-3">
          {/* Identity */}
          <div className="grid gap-1.5">
            <Label htmlFor="task-name" className="text-2xs">{EXPRESS_NAME_ATTRIBUTE}</Label>
            <Input
              id="task-name"
              value={drafts.name}
              onChange={(e) => edit('name', e.target.value)}
              onBlur={() => endEdit('name')}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
              placeholder={t('properties.taskEdit.namePlaceholder')}
              className="h-8 text-sm"
            />
          </div>

          <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
            <div className="grid gap-1.5">
              <Label htmlFor="task-type" className="text-2xs">{EXPRESS_PREDEFINED_TYPE_ATTRIBUTE}</Label>
              <Select
                value={task.predefinedType || 'NOTDEFINED'}
                onValueChange={(v) => updateTask(taskGlobalId, { predefinedType: v })}
              >
                <SelectTrigger id="task-type" className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <ToggleRow
              label={t('properties.taskEdit.milestoneLabel')}
              icon={<Diamond className="h-3 w-3" />}
              checked={task.isMilestone}
              onChange={(v) => updateTask(taskGlobalId, { isMilestone: v })}
            />
          </div>

          {/* Time — stacked layout. Two datetime-local inputs side-by-side
              overflow the narrow default Properties width (22 % of viewport);
              stacking reads cleaner even at wide widths and gives every
              input enough room to render the browser's picker UI. */}
          <div className="grid gap-2 rounded border border-border/60 p-2">
            <div className="grid gap-1">
              <Label htmlFor="task-start" className="text-2xs">{t('properties.taskEdit.startLabel')}</Label>
              <Input
                id="task-start"
                type="datetime-local"
                value={drafts.start}
                onChange={(e) => edit('start', e.target.value)}
                onBlur={() => endEdit('start')}
                className="h-7 w-full text-xs font-mono"
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="task-finish" className="text-2xs">{t('properties.taskEdit.finishLabel')}</Label>
              <Input
                id="task-finish"
                type="datetime-local"
                value={drafts.finish}
                disabled={task.isMilestone}
                onChange={(e) => edit('finish', e.target.value)}
                onBlur={() => endEdit('finish')}
                className="h-7 w-full text-xs font-mono"
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="task-dur" className="text-2xs">{t('properties.taskEdit.durationLabel')}</Label>
              <Input
                id="task-dur"
                type="number"
                min={0}
                step={0.5}
                value={drafts.duration}
                disabled={task.isMilestone}
                onChange={(e) => edit('duration', e.target.value)}
                onBlur={() => endEdit('duration')}
                className="h-7 w-full text-xs font-mono"
              />
              <p className="text-2xs text-muted-foreground flex items-start gap-1">
                <Info className="h-3 w-3 shrink-0 mt-px" />
                {t('properties.taskEdit.timeConsistencyHelp')}
              </p>
            </div>
          </div>

          <TaskProductsSection task={task} />

          {/* Details (identification + description) behind disclosure */}
          <PlainButton
            onClick={() => setShowDetails((s) => !s)}
            className="flex items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
            aria-expanded={showDetails}
          >
            <ChevronDown className={`h-3 w-3 transition-transform ${showDetails ? '' : '-rotate-90'}`} />
            {t('properties.taskEdit.detailsToggle')}
          </PlainButton>
          {showDetails && (
            <div className="grid gap-2">
              <div className="grid gap-1.5">
                <Label htmlFor="task-ident" className="text-2xs">{EXPRESS_IDENTIFICATION_ATTRIBUTE}</Label>
                <Input
                  id="task-ident"
                  value={drafts.identification}
                  onChange={(e) => edit('identification', e.target.value)}
                  onBlur={() => endEdit('identification')}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                  placeholder="—"
                  className="h-7 text-xs font-mono"
                />
              </div>
              <div className="grid gap-1.5">
                <Label className="text-2xs">{EXPRESS_GLOBAL_ID_ATTRIBUTE}</Label>
                <div className="text-2xs font-mono text-muted-foreground truncate" title={task.globalId}>
                  {task.globalId}
                </div>
              </div>
            </div>
          )}

          {/* Delete */}
          <div className="flex items-center justify-end gap-2 pt-1 border-t border-border/40">
            {!confirmDelete ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfirmDeleteTaskId(taskGlobalId)}
                className="gap-1 h-7 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="h-3 w-3" />
                {t('properties.taskEdit.deleteTaskButton')}
              </Button>
            ) : (
              <>
                <span className="text-2xs text-muted-foreground">
                  {descendantCount > 0 ? t('properties.taskEdit.confirmDeleteWithDescendants', { count: descendantCount, countDisplay: formatLocaleNumber(locale, descendantCount) }) : t('properties.taskEdit.confirmDelete')}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmDeleteTaskId(null)}
                  className="h-7 text-xs"
                >
                  {t('properties.taskEdit.cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    if (confirmDeleteTaskId !== taskGlobalId) return;
                    deleteTask(taskGlobalId);
                    setConfirmDeleteTaskId(null);
                  }}
                  className="h-7 text-xs"
                >
                  {t('properties.taskEdit.delete')}
                </Button>
              </>
            )}
          </div>
        </div>
      </CollapsibleContent>
    </PersistentCollapsible>
  );
});

// ═══════════════════════════════════════════════════════════════════════
// ToggleRow — tiny labelled switch. Kept local to avoid leaking into the
// shared ui/ toolkit until we need it elsewhere.
// ═══════════════════════════════════════════════════════════════════════

interface ToggleRowProps {
  label: string;
  icon?: React.ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
}

function ToggleRow({ label, icon, checked, onChange }: ToggleRowProps) {
  return (
    <label className="flex items-center gap-1.5 cursor-pointer select-none">
      {icon && <span className="text-muted-foreground">{icon}</span>}
      <span className="text-2xs font-medium">{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}
