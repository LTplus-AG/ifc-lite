/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · Home tab — the everyday 80% BIM loop:
 * Select & Walk (with Walk-from-point in its split menu), Measure / Section /
 * Floor plan / Annotate, and the everyday Scene controls (Home, Fit all, Show all, Color by).
 */

import { Select, Walk, Annotate, Measure, Section, Home, FitAll, DisplayAll, Coloring } from '@/icons';
import { ChevronDown } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useViewerStore } from '@/store';
import { walkStartStore } from '../../walk/walkStart';
import { tourAnchor, toolAnchor } from '@/lib/tours/anchors';
import { useTranslation } from '@/i18n';
import { hasRetainedShapeOnlyModel, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { surfaceCommand } from '../../surface-command-registry';
import { runSurfaceCommand } from '../../surface-command-run';
import { anyRibbonCommandAvailable, isSurfaceCommandAvailable } from '../../surface-command-features';
import {
  RIBBON_ACTIVE_CLASS,
  RibbonGroup,
  RibbonGroupDivider,
} from '../primitives';
import { RibbonCommandLargeButton } from '../command-button';
import { FloorPlanButton } from '../FloorPlanButton';
import { useWorkspacePanelControls } from '../../toolbar/useWorkspacePanelControls';

/** The Measure & Mark group's commands; the group goes when a host switched all of them off. */
const MEASURE_GROUP = ['tool:measure', 'tool:section', 'tool:annotate'] as const;

/** Its own component, so the panel flags it reads do not re-render the whole tab. */
function ColorByButton() {
  const { t } = useTranslation();
  const { activeWorkspacePanels, handleToggleRightPanel } = useWorkspacePanelControls('ribbon');
  return (
    <RibbonCommandLargeButton
      commandId="panel:lens"
      icon={Coloring}
      tooltip={t('ribbon.home.colorByTooltip')}
      active={activeWorkspacePanels.has('lens')}
      commandContext={{ activateRightPanel: () => handleToggleRightPanel('lens') }}
    />
  );
}

export function HomeTab() {
  const { t } = useTranslation();
  const activeTool = useViewerStore((state) => state.activeTool);
  const shapeOnly = useViewerStore((state) => hasRetainedShapeOnlyModel(state.models));
  const unboundedStreaming = useViewerStore((state) => hasUnboundedStreamingModel(state.models));
  const measureDisabled = shapeOnly || unboundedStreaming;
  const measureDisabledTooltip = unboundedStreaming
    ? t(UNBOUNDED_READ_ONLY_REASON)
    : shapeOnly
      ? t(RETAINED_SHAPE_ONLY_REASON)
      : undefined;
  const pickingWalkStart = useSyncExternalStore(walkStartStore.subscribe, walkStartStore.isArmed);
  const walkAvailable = isSurfaceCommandAvailable(surfaceCommand('tool:walk', 'ribbon'));
  const walkFromPointCommand = surfaceCommand('tool:walkFromPoint', 'ribbon');
  const walkFromPointAvailable = isSurfaceCommandAvailable(walkFromPointCommand);
  const WalkFromPointIcon = walkFromPointCommand.icon;

  return (
    <>
      <RibbonGroup label={t('ribbon.home.toolsGroup')}>
        <RibbonCommandLargeButton
          commandId="tool:select"
          icon={Select}
          active={activeTool === 'select'}
          {...tourAnchor(toolAnchor('select'))}
        />
        {(walkAvailable || walkFromPointAvailable) && (
          <div className="inline-flex h-11 items-center rounded-md">
            <RibbonCommandLargeButton
              commandId="tool:walk"
              icon={Walk}
              active={activeTool === 'walk' || pickingWalkStart}
              className={walkFromPointAvailable ? 'min-w-10 rounded-r-none pr-1' : undefined}
              {...tourAnchor(toolAnchor('walk'))}
            />
            {walkFromPointAvailable && (
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('ribbon.home.walkOptionsAriaLabel')}
                        data-ribbon-content-source="registered"
                        data-ribbon-content-id="tool:walk-menu"
                        className={cn(
                          walkAvailable
                            ? 'h-11 w-6 shrink-0 rounded-l-none rounded-r-md border-l border-divider/60 px-0 text-muted-foreground hover:text-foreground'
                            : 'h-11 w-6 shrink-0 rounded-md px-0 text-muted-foreground hover:text-foreground',
                          pickingWalkStart && RIBBON_ACTIVE_CLASS,
                        )}
                      >
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="pointer-events-none">
                    {t('ribbon.home.walkOptionsAriaLabel')}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem
                    data-command-id={walkFromPointCommand.id}
                    onSelect={() => runSurfaceCommand(walkFromPointCommand, { surface: 'ribbon' })}
                    className="gap-2 text-xs"
                  >
                    <WalkFromPointIcon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <span>{t(walkFromPointCommand.ribbonLabelKey ?? walkFromPointCommand.labelKey)}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </RibbonGroup>

      {anyRibbonCommandAvailable(MEASURE_GROUP) && (
        <>
          <RibbonGroupDivider />

          <RibbonGroup label={t('ribbon.home.measureGroup')}>
            <RibbonCommandLargeButton
              commandId="tool:measure"
              icon={Measure}
              active={activeTool === 'measure'}
              aria-disabled={measureDisabled || undefined}
              tooltip={measureDisabledTooltip}
              {...tourAnchor(toolAnchor('measure'))}
            />
            <RibbonCommandLargeButton
              commandId="tool:section"
              icon={Section}
              active={activeTool === 'section'}
              {...tourAnchor(toolAnchor('section'))}
            />
            {isSurfaceCommandAvailable(surfaceCommand('panel:drawing', 'ribbon')) && <FloorPlanButton />}
            <RibbonCommandLargeButton
              commandId="tool:annotate"
              icon={Annotate}
              active={activeTool === 'annotate'}
              {...tourAnchor(toolAnchor('annotate'))}
            />
          </RibbonGroup>
        </>
      )}

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.home.sceneGroup')}>
        <RibbonCommandLargeButton commandId="view:home" icon={Home} />
        <RibbonCommandLargeButton commandId="view:fit" icon={FitAll} />
        <RibbonCommandLargeButton commandId="vis:show" icon={DisplayAll} />
        <ColorByButton />
      </RibbonGroup>
    </>
  );
}
