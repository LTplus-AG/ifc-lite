/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · View tab — camera controls & preset views, display overlays
 * (Environment, Render, Presentation, Centreline, World), Site context,
 * Structural view menu, and viewport Interface preferences.
 */

import { useSyncExternalStore } from 'react';
import {
  Orthographic,
  Viewpoint,
  TopView,
  Lighting,
  SunStudy,
  World,
  Move,
  FollowWork,
  Spatial,
  SiteContext,
  FloodCheck,
  Render,
  ElementTooltips,
  Select,
} from '@/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useViewerStore } from '@/store';
import { useEffectiveSkyEnabled } from '@/hooks/useEffectiveSkyEnabled';
import { TOUR_ANCHORS, tourAnchor } from '@/lib/tours/anchors';
import { useTranslation } from '@/i18n';
import { shortcutLabel } from '@/lib/commands/shortcut-label';
import { surfaceCommand } from '../../surface-command-registry';
import { runSurfaceCommand } from '../../surface-command-run';
import { anyRibbonCommandAvailable, isSurfaceCommandAvailable } from '../../surface-command-features';
import { useCameraCommands } from '../../toolbar/CameraCommands';
import { useWorkspacePanelControls } from '../../toolbar/useWorkspacePanelControls';
import { CAMERA_RIBBON_COMMAND_IDS } from '../../surface-commands-view-ribbon';
import {
  RibbonGroup,
  RibbonGroupDivider,
  RibbonSmallStack,
  RibbonContentLargeButton,
} from '../primitives';
import { RibbonCommandLargeButton, RibbonCommandSmallButton } from '../command-button';
import { StructuralRibbonGroup } from './StructuralRibbonGroup';
import { hostViewSaveAvailable, subscribeHostViewSave } from '@/lib/host-view/host-view-bridge';
import { photorealRequested, subscribePhotoreal } from '@/lib/photoreal/photoreal-state';

const COMPACT_CAMERA_IDS = new Set(['zoomIn', 'zoomOut', 'rotateLeft', 'rotateRight']);
const SITE_GROUP = ['view:site', 'view:site-context', 'view:flood-check'] as const;
const STRUCTURAL_GROUP = [
  'model:derive-structural',
  'vis:structural-both',
  'vis:structural-analytical',
  'vis:structural-physical',
  'vis:structuralGlyphs',
] as const;

export function ViewTab() {
  const { t } = useTranslation();
  const cameraCommands = useCameraCommands();
  const canSaveHostView = useSyncExternalStore(subscribeHostViewSave, hostViewSaveAvailable, hostViewSaveAvailable);
  const renderActive = useSyncExternalStore(subscribePhotoreal, photorealRequested, photorealRequested);
  const projectionMode = useViewerStore((state) => state.projectionMode);
  const ribbonContextualTabs = useViewerStore((state) => state.ribbonContextualTabs);
  const centrelineOverlayEnabled = useViewerStore((state) => state.centrelineOverlayEnabled);
  const hoverTooltipsEnabled = useViewerStore((state) => state.hoverTooltipsEnabled);
  const hoverHighlightEnabled = useViewerStore((state) => state.hoverHighlightEnabled);

  const cesiumAvailable = useViewerStore((state) => state.cesiumAvailable);
  const cesiumEnabled = useViewerStore((state) => state.cesiumEnabled);
  const cesiumPlacementEditMode = useViewerStore((state) => state.cesiumPlacementEditMode);
  const { activeWorkspacePanels, handleToggleBottomPanel } = useWorkspacePanelControls('ribbon');

  const solarEnabled = useViewerStore((state) => state.solarEnabled);
  const envSkyEnabled = useEffectiveSkyEnabled();
  const envPreset = useViewerStore((state) => state.envPreset);

  const pinboardEntities = useViewerStore((state) => state.pinboardEntities);
  const basketViewCount = useViewerStore((state) => state.basketViews.length);
  const hasModels = useViewerStore((state) => state.models.size > 0 || (state.geometryResult?.meshes.length ?? 0) > 0);

  const presetViews = cameraCommands
    .filter((command) => command.group === 'preset')
    .map((command) => {
      const commandId = CAMERA_RIBBON_COMMAND_IDS[command.id];
      return { command, commandId, registered: surfaceCommand(commandId, 'ribbon') };
    })
    .filter(({ registered }) => isSurfaceCommandAvailable(registered));
  const stepCameraCommands = cameraCommands.filter((command) => COMPACT_CAMERA_IDS.has(command.id));

  return (
    <>
      <RibbonGroup label={t('ribbon.view.cameraGroup')}>
        <RibbonCommandLargeButton
          commandId="view:projection"
          icon={Orthographic}
          active={projectionMode === 'orthographic'}
        />
        {presetViews.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <RibbonContentLargeButton
                icon={TopView}
                contentLabel={t('ribbon.view.presetViews')}
                contentSource="registered"
                contentId="view:presets-menu"
                aria-label={t('ribbon.view.presetViews')}
                tooltip={t('ribbon.view.presetViewsTooltip')}
                hasMenu
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-44">
              {presetViews.map(({ command, commandId, registered }) => {
                const Icon = command.icon;
                return (
                  <DropdownMenuItem
                    key={command.id}
                    data-command-id={commandId}
                    onSelect={() => runSurfaceCommand(registered, { surface: 'ribbon' })}
                    className="gap-2 text-xs"
                  >
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="flex-1">{t(registered.ribbonLabelKey ?? registered.labelKey)}</span>
                    {registered.shortcut && (
                      <kbd aria-hidden="true" className="font-mono text-2xs text-muted-foreground">
                        {shortcutLabel(registered.shortcut)}
                      </kbd>
                    )}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <RibbonSmallStack>
          {stepCameraCommands.map((command) => (
            <RibbonCommandSmallButton
              key={command.id}
              commandId={CAMERA_RIBBON_COMMAND_IDS[command.id]}
              icon={command.icon}
              tooltip={t(command.tooltipKey)}
            />
          ))}
        </RibbonSmallStack>
        {canSaveHostView && (
          <RibbonCommandLargeButton commandId="view:save-host-view" icon={Viewpoint} disabled={!hasModels} />
        )}
      </RibbonGroup>

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.view.displayGroup')}>
        <RibbonCommandLargeButton
          commandId="view:lighting"
          icon={Lighting}
          active={activeWorkspacePanels.has('environment') || envSkyEnabled || envPreset !== 'default'}
        />
        <RibbonCommandLargeButton commandId="view:sun-study" icon={SunStudy} active={solarEnabled} />
        <RibbonCommandLargeButton
          commandId="view:render"
          icon={Render}
          active={renderActive || activeWorkspacePanels.has('render')}
        />
        <RibbonCommandLargeButton
          commandId="vis:toggle-presentation"
          icon={Viewpoint}
          tooltip={t('ribbon.view.presentTooltip', { views: basketViewCount, entities: pinboardEntities.size })}
          active={activeWorkspacePanels.has('presentation')}
          disabled={!hasModels}
          commandContext={{ activateBottomPanel: handleToggleBottomPanel }}
          badge={(basketViewCount > 0 || pinboardEntities.size > 0) ? (
            <span className="absolute -top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full border border-background bg-primary px-0.5 text-2xs font-bold text-primary-foreground">
              {basketViewCount > 0 ? `${basketViewCount}/${pinboardEntities.size}` : pinboardEntities.size}
            </span>
          ) : undefined}
        />
        <RibbonSmallStack>
          <RibbonCommandSmallButton
            commandId="view:centreline"
            icon={Spatial}
            active={centrelineOverlayEnabled}
          />
          {cesiumAvailable && (
            <RibbonCommandSmallButton
              commandId="view:world"
              icon={World}
              tooltip={cesiumEnabled ? t('ribbon.view.worldHideTooltip') : t('ribbon.view.worldShowTooltip')}
              active={cesiumEnabled}
            />
          )}
          {cesiumAvailable && cesiumEnabled && (
            <RibbonCommandSmallButton
              commandId="view:move-georef"
              icon={Move}
              tooltip={cesiumPlacementEditMode ? t('ribbon.view.moveGeorefStopTooltip') : t('ribbon.view.moveGeorefStartTooltip')}
              active={cesiumPlacementEditMode}
            />
          )}
        </RibbonSmallStack>
      </RibbonGroup>

      {anyRibbonCommandAvailable(SITE_GROUP) && (
        <>
          <RibbonGroupDivider />

          <RibbonGroup label={t('ribbon.view.siteGroup')}>
            <RibbonSmallStack>
              <RibbonCommandSmallButton commandId="view:site" icon={World} />
              <RibbonCommandSmallButton commandId="view:site-context" icon={SiteContext} disabled={!hasModels} />
              <RibbonCommandSmallButton commandId="view:flood-check" icon={FloodCheck} disabled={!hasModels} />
            </RibbonSmallStack>
          </RibbonGroup>
        </>
      )}

      {anyRibbonCommandAvailable(STRUCTURAL_GROUP) && (
        <>
          <RibbonGroupDivider />

          <StructuralRibbonGroup />
        </>
      )}

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.view.interfaceGroup')}>
        <RibbonSmallStack>
          <RibbonCommandSmallButton
            commandId="view:follow-work"
            icon={FollowWork}
            active={ribbonContextualTabs}
            {...tourAnchor(TOUR_ANCHORS.ribbonFollowWork)}
          />
          <RibbonCommandSmallButton
            commandId="pref:tooltips"
            icon={ElementTooltips}
            active={hoverTooltipsEnabled}
          />
          <RibbonCommandSmallButton
            commandId="pref:hover-outline"
            icon={Select}
            active={hoverHighlightEnabled}
          />
        </RibbonSmallStack>
      </RibbonGroup>
    </>
  );
}
