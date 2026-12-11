/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · Elements tab — selection-first workflow (Isolate, Hide, Frame,
 * Show all, Transparent, Opacity, Reset transparency, Copy GlobalId, Entity
 * actions) plus Visibility & Tree view (Class filter, Tree view ▾ 6-mode menu,
 * Search & filter, Reset colors).
 */

import { useCallback, useContext } from 'react';
import {
  ClassVisibility,
  CollectionVisibility,
  CopyGuid,
  EntityActions,
  FocusSelected,
  HideSelected,
  IsolateSelected,
  Opacity,
  ResetColors,
  ResetTransparency,
  Search,
  Transparent,
  DisplayAll,
  Spatial,
  Class,
  Type,
  Material,
  Group,
  Layer,
} from '@/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ELEMENT_OPACITY_PERCENTS } from '@/store/elementOpacity';
import { openSelectedEntityActions, selectedEntityActionTarget } from '../../selected-entity-actions';
import { useViewerStore, type HierarchyMode } from '@/store';
import { useTranslation } from '@/i18n';
import { useCopyGlobalId } from '../../properties/useCopyValue';
import { BimReactContext } from '@/sdk/bim-context';
import { ViewerRuntimeActivationContext } from '@/sdk/extension-host-context';
import { toast } from '@/components/ui/toast';
import { surfaceCommand, type SurfaceCommandId } from '../../surface-command-registry';
import { runSurfaceCommand } from '../../surface-command-run';
import { isSurfaceCommandAvailable } from '../../surface-command-features';
import { ClassVisibilityMenuContent, useVisibleClassCount } from '../../toolbar/ClassVisibilityMenu';
import {
  RibbonGroup,
  RibbonGroupDivider,
  RibbonSmallStack,
  RibbonContentLargeButton,
} from '../primitives';
import { RibbonCommandLargeButton, RibbonCommandSmallButton } from '../command-button';

const TREE_VIEW_COMMANDS: ReadonlyArray<{
  mode: HierarchyMode;
  commandId: Extract<SurfaceCommandId,
    'elements:spatial' | 'elements:class' | 'elements:type' | 'elements:materials' | 'elements:groups' | 'elements:presentation-layers'>;
  Icon: React.ElementType;
}> = [
  { mode: 'spatial', commandId: 'elements:spatial', Icon: Spatial },
  { mode: 'type', commandId: 'elements:class', Icon: Class },
  { mode: 'ifc-type', commandId: 'elements:type', Icon: Type },
  { mode: 'material', commandId: 'elements:materials', Icon: Material },
  { mode: 'groups', commandId: 'elements:groups', Icon: Group },
  { mode: 'presentation-layers', commandId: 'elements:presentation-layers', Icon: Layer },
];

export function ElementsTab() {
  const { t } = useTranslation();
  const copyGlobalId = useCopyGlobalId();
  const bim = useContext(BimReactContext);
  const activateRuntime = useContext(ViewerRuntimeActivationContext);
  const toggleCollection = surfaceCommand('vis:toggle-iso', 'ribbon');
  const resetColors = surfaceCommand('vis:reset-colors', 'ribbon');
  const collabRole = useViewerStore((s) => s.collabRole);
  const canEditInSession = collabRole === null || collabRole === 'editor' || collabRole === 'admin';
  const selectedEntityId = useViewerStore((state) => state.selectedEntityId);
  const selectedEntityIds = useViewerStore((state) => state.selectedEntityIds);
  const mergeLayers = useViewerStore((state) => state.mergeLayers);
  const hierarchyMode = useViewerStore((state) => state.hierarchyMode);
  const { visible: visibleClassCount } = useVisibleClassCount();

  const selectionCount = selectedEntityIds.size > 0
    ? selectedEntityIds.size
    : (selectedEntityId !== null ? 1 : 0);
  const hasSelection = selectionCount > 0;
  const hasEntityActionTarget = useViewerStore((state) => selectedEntityActionTarget(state) !== null);
  const hasTransparency = useViewerStore((state) => state.elementOpacity.size > 0);
  const visibleTreeCommands = TREE_VIEW_COMMANDS
    .map((item) => ({ ...item, command: surfaceCommand(item.commandId, 'ribbon') }))
    .filter(({ command }) => isSurfaceCommandAvailable(command));
  const activeTreeItem = visibleTreeCommands.find((item) => item.mode === hierarchyMode) ?? visibleTreeCommands[0];
  const visibleOpacityCommands = ELEMENT_OPACITY_PERCENTS
    .map((percent) => ({ percent, command: surfaceCommand(`vis:opacity-${percent}`, 'ribbon') }))
    .filter(({ command }) => isSurfaceCommandAvailable(command));

  const handleCopyGuid = useCallback(() => {
    if (selectedEntityId === null) return;
    copyGlobalId(selectedEntityId);
  }, [selectedEntityId, copyGlobalId]);

  return (
    <>
      <RibbonGroup label={hasSelection ? t('ribbon.elements.selectionGroupCount', { count: selectionCount }) : t('ribbon.elements.selectionGroup')}>
        <RibbonCommandLargeButton
          commandId="vis:isolate"
          icon={IsolateSelected}
          disabled={!hasSelection}
        />
        <RibbonCommandLargeButton
          commandId="vis:hide"
          icon={HideSelected}
          disabled={!hasSelection}
        />
        <RibbonCommandLargeButton
          commandId="view:frame"
          icon={FocusSelected}
          disabled={!hasSelection}
        />
        <RibbonCommandLargeButton
          commandId="vis:show"
          icon={DisplayAll}
        />
        <RibbonCommandLargeButton
          commandId="vis:transparent"
          icon={Transparent}
          disabled={!hasSelection}
        />
        <RibbonSmallStack>
          {visibleOpacityCommands.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <RibbonCommandSmallButton commandId="vis:opacity-menu" icon={Opacity} triggerOnly hasMenu disabled={!hasSelection} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {visibleOpacityCommands.map(({ percent, command }) => (
                  <DropdownMenuItem
                    key={percent}
                    data-command-id={command.id}
                    onSelect={() => runSurfaceCommand(command, { surface: 'ribbon' })}
                  >
                    {t('entityContextMenu.opacityLevel', { percent })}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <RibbonCommandSmallButton commandId="vis:reset-transparency" icon={ResetTransparency} disabled={!hasTransparency} />
        </RibbonSmallStack>
        <RibbonSmallStack>
          <RibbonCommandSmallButton
            commandId="context:copy-global-id"
            icon={CopyGuid}
            disabled={selectedEntityId === null}
            commandContext={{ contextAction: handleCopyGuid }}
          />
          <RibbonCommandSmallButton
            commandId="elements:entity-actions"
            icon={EntityActions}
            disabled={!hasEntityActionTarget}
            commandContext={(event) => ({
              contextAction: () => {
                const rect = event.currentTarget.getBoundingClientRect();
                openSelectedEntityActions({ x: Math.max(1, rect.left + rect.width / 2), y: Math.max(1, rect.bottom) }, event.currentTarget);
              },
            })}
          />
        </RibbonSmallStack>
      </RibbonGroup>

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.elements.visibilityGroup')}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <RibbonCommandLargeButton
              commandId="elements:class-filter"
              triggerOnly
              icon={ClassVisibility}
              hasMenu
              tooltip={mergeLayers
                ? t('ribbon.elements.filterMergedTooltip', { count: visibleClassCount })
                : t('ribbon.elements.filterTooltip', { count: visibleClassCount })}
              badge={mergeLayers ? (
                <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-background" />
              ) : undefined}
            />
          </DropdownMenuTrigger>
          <ClassVisibilityMenuContent align="start" />
        </DropdownMenu>

        {visibleTreeCommands.length > 0 && activeTreeItem && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <RibbonContentLargeButton
                icon={activeTreeItem.Icon}
                contentLabel={t('ribbon.elements.treeView')}
                contentSource="registered"
                contentId="elements:tree-view"
                aria-label={t('ribbon.elements.treeView')}
                tooltip={t('ribbon.elements.treeViewTooltip')}
                hasMenu
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuRadioGroup value={hierarchyMode}>
                {visibleTreeCommands.map(({ mode, commandId, Icon, command }) => (
                  <DropdownMenuRadioItem
                    key={commandId}
                    value={mode}
                    data-command-id={commandId}
                    onSelect={() => runSurfaceCommand(command, { surface: 'ribbon' })}
                    className="gap-2 text-xs"
                  >
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>{t(command.ribbonLabelKey ?? command.labelKey)}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <RibbonSmallStack>
          <RibbonCommandSmallButton
            commandId="elements:search"
            icon={Search}
          />
          {[toggleCollection, resetColors].map((command) => (
            <RibbonCommandSmallButton
              key={command.id}
              commandId={command.id}
              icon={command.id === toggleCollection.id ? CollectionVisibility : ResetColors}
              tooltip={t(command.labelKey)}
              disabled={!command.enabled({ canEditInSession })}
              commandContext={{
                resetColors: () => {
                  if (bim) return bim.viewer.resetColors();
                  if (!activateRuntime) throw new Error('Reset Colors requires a BimProvider');
                  void activateRuntime().then((runtime) => {
                    if (!runtime) throw new Error('Reset Colors requires a BimProvider');
                    runtime.viewer.resetColors();
                  }).catch((error: unknown) => {
                    console.warn('[ElementsTab] Reset Colors failed:', error);
                    toast.error(t('viewerShell.chunkError.loadFailed', { label: t(command.labelKey) }));
                  });
                },
              }}
            />
          ))}
        </RibbonSmallStack>
      </RibbonGroup>
    </>
  );
}
