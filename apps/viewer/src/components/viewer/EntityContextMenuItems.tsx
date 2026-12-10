/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, type ElementType } from 'react';
import { Blend, ChevronRight, CopyPlus } from 'lucide-react';
import type { DuplicateDirection } from '@/store/slices/mutationSlice';
import { surfaceCommand, type SurfaceCommandId, type SurfaceCommandState } from './surface-command-registry';
import { runSurfaceCommand } from './surface-command-run';
import { isSurfaceCommandAvailable } from './surface-command-features';
import { DUPLICATE_CONTEXT_DIRECTIONS } from './surface-commands-context';
import {
  ELEMENT_OPACITY_PERCENTS, resetElementOpacityFromStore, setElementOpacityFromStore, toggleElementTransparencyFromStore,
} from '@/store/elementOpacity';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import {
  ContextMenuItem, ContextMenuSeparator, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import { useSlotContributions } from '@/hooks/useSlotContributions';
import { useOptionalExtensionHost } from '@/sdk/extension-host-context';
import { evaluateWhen, parseWhen, type CommandContribution, type ResolvedContextMenuContribution } from '@ifc-lite/extensions';
import { resolveExtensionIcon } from '@/components/extensions/icon-registry';
import { describeRunCommandError } from '@/services/extensions/runtime-errors';
import { useTranslation } from '@/i18n';
import { primaryShortcutLabel, shortcutLabel, type KeyCommandId } from '@/lib/commands/shortcut-label';

type MenuItemTone = 'default' | 'destructive';

interface MenuItemViewProps {
  icon: ElementType<{ className?: string }>;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  shortcut?: KeyCommandId;
  primaryShortcut?: boolean;
  title?: string;
  tone?: MenuItemTone;
}

type MenuItemProps = MenuItemViewProps & (
  | { commandId: SurfaceCommandId; extensionCommandId?: never }
  | { commandId?: never; extensionCommandId: string }
);

function MenuItem({ icon: Icon, label, onClick, disabled, shortcut, primaryShortcut, title, tone = 'default', commandId, extensionCommandId }: MenuItemProps) {
  const descriptionId = useId();
  const iconClass = tone === 'destructive'
    ? 'h-4 w-4 text-danger'
    : 'h-4 w-4 text-muted-foreground';
  const focusClass = tone === 'destructive'
    ? 'focus:bg-danger-surface focus:text-danger'
    : 'focus:bg-muted';
  return (
    <ContextMenuItem asChild disabled={disabled} className={focusClass}>
      <button
        type="button"
        data-command-id={commandId}
        data-extension-command-id={extensionCommandId}
        aria-label={label}
        aria-describedby={disabled && title ? descriptionId : undefined}
        title={title}
        disabled={disabled}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm outline-none"
        onClick={onClick}
      >
        <Icon className={iconClass} />
        <span className="min-w-0 flex-1">{label}</span>
        {shortcut && <span className="shrink-0 font-mono text-2xs text-muted-foreground">{primaryShortcut ? primaryShortcutLabel(shortcut) : shortcutLabel(shortcut)}</span>}
        {disabled && title && <span id={descriptionId} className="sr-only">{title}</span>}
      </button>
    </ContextMenuItem>
  );
}

/** Built-in context rows get all command presentation from the shared registry. */
export type CommandMenuItemProps = Omit<MenuItemViewProps, 'icon' | 'label' | 'shortcut'> & {
  commandId: SurfaceCommandId;
  commandState: SurfaceCommandState;
};

export function CommandMenuItem({ commandId, commandState, ...props }: CommandMenuItemProps) {
  const { t } = useTranslation();
  const command = surfaceCommand(commandId, 'context');
  if (!isSurfaceCommandAvailable(command)) return null;
  return <MenuItem {...props} commandId={command.id}
    icon={command.contextIcon ?? command.icon}
    label={t(command.contextLabelKey ?? command.labelKey, command.contextLabelParams?.(commandState))}
    shortcut={command.contextShortcut ?? command.shortcut} />;
}

/** Default duplicate remains one action; directional copies are keyboard-reachable submenu items. */
export function DuplicateItems({ onDuplicate, canEdit, reason }: {
  onDuplicate: (dir: DuplicateDirection) => void;
  canEdit: boolean;
  reason?: string;
}) {
  const { t } = useTranslation();
  const duplicate = surfaceCommand('context:duplicate', 'context');
  if (!isSurfaceCommandAvailable(duplicate)) return null;
  const commandState = { canEditInSession: canEdit };
  const disabled = !duplicate.enabled(commandState);
  return (
    <>
      <CommandMenuItem
        title={disabled ? reason : t('entityContextMenu.duplicateDefaultTitle')}
        disabled={disabled}
        primaryShortcut
        commandId={duplicate.id}
        commandState={commandState}
        onClick={() => runSurfaceCommand(duplicate, { surface: 'context', contextAction: () => onDuplicate('+X') })}
      />
      <ContextMenuSub>
        <ContextMenuSubTrigger data-command-disclosure="context:duplicate-direction"
          disabled={disabled} title={reason} aria-description={reason}>
          <CopyPlus className="mr-2 h-4 w-4 text-muted-foreground" />
          <span className="flex-1">{t('entityContextMenu.duplicateDirectionLabel')}</span>
          <ChevronRight className="h-4 w-4" />
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {DUPLICATE_CONTEXT_DIRECTIONS.map(({ id, direction }) => {
            const command = surfaceCommand(id, 'context');
            return (
              <CommandMenuItem key={id} commandId={id} commandState={commandState}
                disabled={!command.enabled(commandState)} title={reason}
                onClick={() => runSurfaceCommand(command, { surface: 'context', contextAction: () => onDuplicate(direction) })} />
            );
          })}
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  );
}

/**
 * Transparency for the right-clicked entity (#13179): the quick toggle, then an
 * Opacity submenu of presets and a reset. Inside the selection it applies to the
 * whole selection, outside it to this entity alone (`store/elementOpacity.ts`).
 */
export function TransparencyItems({ entityId, onDone }: { entityId: number; onDone: () => void }) {
  const { t } = useTranslation();
  const commandState = { canEditInSession: true };
  const run = (id: SurfaceCommandId, action: () => void) => runSurfaceCommand(surfaceCommand(id, 'context'), {
    surface: 'context', contextAction: () => { action(); onDone(); },
  });
  const hasTransparency = useViewerStore((s) => s.elementOpacity.size > 0);
  return (
    <>
      <CommandMenuItem commandId="vis:transparent" commandState={commandState}
        onClick={() => run('vis:transparent', () => { toggleElementTransparencyFromStore(entityId); })} />
      <ContextMenuSub>
        <ContextMenuSubTrigger data-command-disclosure="vis:opacity">
          <Blend className="mr-2 h-4 w-4 text-muted-foreground" />
          <span className="flex-1">{t('entityContextMenu.opacity')}</span>
          <ChevronRight className="h-4 w-4" />
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {ELEMENT_OPACITY_PERCENTS.map((percent) => (
            <CommandMenuItem key={percent} commandId={`vis:opacity-${percent}`} commandState={commandState}
              onClick={() => run(`vis:opacity-${percent}`, () => { setElementOpacityFromStore(percent / 100, entityId); })} />
          ))}
          <ContextMenuSeparator />
          <CommandMenuItem commandId="vis:reset-transparency" commandState={commandState} disabled={!hasTransparency}
            onClick={() => run('vis:reset-transparency', resetElementOpacityFromStore)} />
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  );
}

/** Extension commands use the same menu roles and keyboard navigation as built-in actions. */
export function ExtensionContextItems({
  slot,
  hasEntity,
}: {
  slot: 'contextMenu.entity' | 'contextMenu.canvas';
  hasEntity: boolean;
}) {
  const contributions = useSlotContributions<ResolvedContextMenuContribution>(slot);
  const commandPalette = useSlotContributions<CommandContribution>('commandPalette');
  const host = useOptionalExtensionHost();
  const closeContextMenu = useViewerStore((s) => s.closeContextMenu);
  if (contributions.length === 0) return null;
  const whenContext = { 'selection.count': hasEntity ? 1 : 0, 'model.loaded': true };
  const visible = contributions.filter((c) => {
    if (!c.payload.when) return true;
    const parsed = parseWhen(c.payload.when);
    return parsed.ok && evaluateWhen(parsed.value, whenContext);
  });
  if (visible.length === 0) return null;
  return (
    <>
      <ContextMenuSeparator />
      {visible.map((c) => {
        const Icon = resolveExtensionIcon(c.payload.icon);
        const label = c.payload.title
          ?? commandPalette.find((entry) => entry.payload.id === c.payload.command)?.payload.title
          ?? c.payload.command;
        return (
          <MenuItem
            key={`${c.extensionId}:${c.payload.command}`}
            extensionCommandId={`${c.extensionId}:${c.payload.command}`}
            icon={Icon}
            label={label}
            onClick={() => {
              closeContextMenu();
              host?.runCommand(c.payload.command, c.extensionId).catch((err) => {
                toast.error(describeRunCommandError(c.payload.command, err));
              });
            }}
          />
        );
      })}
    </>
  );
}
