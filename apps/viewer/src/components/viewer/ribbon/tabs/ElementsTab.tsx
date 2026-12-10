/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · Elements tab — selection actions and class visibility.
 */

import { useCallback, useContext } from 'react';
import { ClassVisibility, CopyGuid, ElementTooltips, EntityActions, FocusSelected, HideSelected, IsolateSelected, Search, Select, DisplayAll, Spatial, Class, Type, Material, Group, Layer } from '@/icons';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ELEMENT_OPACITY_PERCENTS } from '@/store/elementOpacity';
import { runSurfaceCommand } from '../../surface-command-run';
import { openSelectedEntityActions, selectedEntityActionTarget } from '../../selected-entity-actions';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { useCopyGlobalId } from '../../properties/useCopyValue';
import { BimReactContext } from '@/sdk/bim-context';
import { ViewerRuntimeActivationContext } from '@/sdk/extension-host-context';
import { toast } from '@/components/ui/toast';
import { surfaceCommand } from '../../surface-command-registry';
import { ClassVisibilityMenuContent, useVisibleClassCount } from '../../toolbar/ClassVisibilityMenu';
import {
  RibbonGroup,
  RibbonGroupDivider,
  RibbonSmallStack,
} from '../primitives';
import { RibbonCommandLargeButton, RibbonCommandSmallButton } from '../command-button';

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
  const hoverTooltipsEnabled = useViewerStore((state) => state.hoverTooltipsEnabled);
  const hoverHighlightEnabled = useViewerStore((state) => state.hoverHighlightEnabled);
  const mergeLayers = useViewerStore((state) => state.mergeLayers);
  const hierarchyMode = useViewerStore((state) => state.hierarchyMode);
  const { visible: visibleClassCount } = useVisibleClassCount();

  // Selection size uses the multi-select set when present; falls back to
  // the single legacy `selectedEntityId` so the count still reads "1"
  // for the click-to-pick flow that hasn't migrated.
  const selectionCount = selectedEntityIds.size > 0
    ? selectedEntityIds.size
    : (selectedEntityId !== null ? 1 : 0);
  const hasSelection = selectionCount > 0;
  const hasEntityActionTarget = useViewerStore((state) => selectedEntityActionTarget(state) !== null);
  const hasTransparency = useViewerStore((state) => state.elementOpacity.size > 0);

  const handleCopyGuid = useCallback(() => {
    if (selectedEntityId === null) return;

    copyGlobalId(selectedEntityId);
  }, [selectedEntityId, copyGlobalId]);

  return (
    <>
      {/* Selection actions stay put (no appearing/disappearing chrome —
          the ribbon's fixed geography is the point) and read their
          availability from the disabled state. The group label carries
          the live count so scene state is visible at a glance. */}
      <RibbonGroup label={t('ribbon.elements.elementsGroup')}>
        <RibbonCommandLargeButton
          commandId="elements:search"
          icon={Search}
        />
        <RibbonCommandLargeButton
          commandId="vis:show"
          icon={DisplayAll}
        />
        <RibbonCommandLargeButton
          commandId="pref:tooltips"
          icon={ElementTooltips}
          active={hoverTooltipsEnabled}
        />
        <RibbonCommandLargeButton
          commandId="pref:hover-outline"
          icon={Select}
          active={hoverHighlightEnabled}
        />
      </RibbonGroup>

      <RibbonGroupDivider />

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
          commandId="vis:transparent"
          disabled={!hasSelection}
        />
        <RibbonSmallStack>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <RibbonCommandSmallButton commandId="vis:opacity-menu" triggerOnly hasMenu disabled={!hasSelection} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {ELEMENT_OPACITY_PERCENTS.map((percent) => (
                <DropdownMenuItem key={percent} data-command-id={`vis:opacity-${percent}`}
                  onSelect={() => runSurfaceCommand(surfaceCommand(`vis:opacity-${percent}`, 'ribbon'), { surface: 'ribbon' })}>
                  {t('entityContextMenu.opacityLevel', { percent })}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <RibbonCommandSmallButton commandId="vis:reset-transparency" disabled={!hasTransparency} />
        </RibbonSmallStack>
        <RibbonSmallStack>
          <RibbonCommandSmallButton
            commandId="view:frame"
            icon={FocusSelected}
            disabled={!hasSelection}
          />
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

      <RibbonGroup label={t('ribbon.elements.hierarchyGroup')}>
        <RibbonCommandLargeButton
          commandId="elements:spatial"
          icon={Spatial}
          active={hierarchyMode === 'spatial'}
        />
        <RibbonCommandLargeButton
          commandId="elements:class"
          icon={Class}
          active={hierarchyMode === 'type'}
        />
        <RibbonCommandLargeButton
          commandId="elements:type"
          icon={Type}
          active={hierarchyMode === 'ifc-type'}
        />
        <RibbonCommandLargeButton
          commandId="elements:materials"
          icon={Material}
          active={hierarchyMode === 'material'}
        />
        <RibbonCommandLargeButton
          commandId="elements:groups"
          icon={Group}
          active={hierarchyMode === 'groups'}
        />
        <RibbonCommandLargeButton
          commandId="elements:presentation-layers"
          icon={Layer}
          active={hierarchyMode === 'presentation-layers'}
        />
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
                // Tiny accent dot announcing that a non-default load
                // setting is active. Decorative — semantics live on the
                // button's tooltip.
                <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-background" />
              ) : undefined}
            />
          </DropdownMenuTrigger>
          <ClassVisibilityMenuContent align="start" />
        </DropdownMenu>
        <RibbonSmallStack>
          {[toggleCollection, resetColors].map((command) => (
            <RibbonCommandSmallButton
              key={command.id}
              commandId={command.id}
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
