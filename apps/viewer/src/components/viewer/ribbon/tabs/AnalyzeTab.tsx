/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon Analyze tab. Panel groups match `PANEL_GROUPS` 1:1, the checks first.
 * `BCF Topics` (Check) and `Lists` (Quantify) stay featured alongside their
 * right-rail pins, while the remaining curated right-rail pins (`hierarchy`,
 * `properties`, `review`, `measurements`) stay on the rail and in All panels.
 */
import { useViewerStore } from '@/store';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePanelControls } from '../../toolbar/useWorkspacePanelControls';
import { panelGroupDefinition, panelGroupFor, type PanelGroup, type WorkspacePanelId } from '@/lib/panels/registry';
import { PanelGroupBrowser } from '../PanelGroupBrowser';
import { isPanelAvailable } from '@/lib/panels/availability';
import type { SurfaceCommandContext, SurfaceCommandId } from '../../surface-commands';
import {
  RibbonGroup,
  RibbonGroupDivider,
  RibbonContentSmallButton,
  RibbonSmallStack,
} from '../primitives';
import { RibbonCommandLargeButton, RibbonCommandSmallButton } from '../command-button';

interface FeaturedPanel {
  id: WorkspacePanelId;
  commandId: SurfaceCommandId;
  tooltipKey?: TranslationKey;
  emphasis?: 'large' | 'small';
}

/** What people open this tab for comes first; a group missing here fails to compile. */
const GROUP_RANK: Record<PanelGroup, number> = {
  check: 0, quantify: 1, publish: 2, site: 3, author: 4, automate: 5, coordinate: 6,
};
const GROUP_ORDER = (Object.keys(GROUP_RANK) as PanelGroup[])
  .sort((a, b) => GROUP_RANK[a] - GROUP_RANK[b])
  .map(panelGroupDefinition);

/** Chunk dynamic extension entries into ribbon-height stacks of three. */
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function AnalyzeTab() {
  const { t } = useTranslation();
  const {
    activeWorkspacePanels,
    handleToggleBottomPanel,
    handleToggleRightPanel,
    handleToggleAnalysisExtension,
    rightAnalysisExtensions,
    bottomAnalysisExtensions,
  } = useWorkspacePanelControls('ribbon');

  // Groups come directly from `PANEL_GROUPS`. `Issues` (Check) and `Lists`
  // (Quantify) stay featured alongside their right-rail pins; the remaining
  // curated right-rail pins stay on the rail and in All panels. `Color by`
  // is on the Home tab.
  const featuredPanels: FeaturedPanel[] = [
    // Coordinate
    { id: 'semantic', commandId: 'panel:semantic', emphasis: 'small' },
    { id: 'layers', commandId: 'panel:layers', tooltipKey: 'ribbon.analyze.layersTooltip', emphasis: 'small' },
    // Check
    { id: 'validation', commandId: 'panel:ids', tooltipKey: 'ribbon.analyze.idsTooltip', emphasis: 'large' },
    { id: 'clash', commandId: 'panel:clash', tooltipKey: 'ribbon.analyze.clashTooltip', emphasis: 'large' },
    { id: 'compare', commandId: 'panel:compare', tooltipKey: 'ribbon.analyze.compareTooltip', emphasis: 'large' },
    { id: 'idsStudio', commandId: 'panel:idsStudio', tooltipKey: 'ribbon.analyze.idsStudioTooltip', emphasis: 'small' },
    { id: 'loadReport', commandId: 'panel:loadReport', tooltipKey: 'ribbon.analyze.loadReportTooltip', emphasis: 'small' },
    { id: 'bcf', commandId: 'panel:bcf', emphasis: 'small' },
    // Quantify
    { id: 'lists', commandId: 'panel:lists', tooltipKey: 'ribbon.analyze.listsTooltip', emphasis: 'large' },
    { id: 'solarAnalysis', commandId: 'panel:solarAnalysis', emphasis: 'small' },
    { id: 'cost', commandId: 'panel:cost', tooltipKey: 'ribbon.analyze.costTooltip', emphasis: 'large' },
    { id: 'lca', commandId: 'panel:lca', tooltipKey: 'ribbon.analyze.lcaTooltip', emphasis: 'small' },
    { id: 'gantt', commandId: 'panel:gantt', tooltipKey: 'ribbon.analyze.scheduleTooltip', emphasis: 'small' },
    { id: 'charts', commandId: 'panel:charts', tooltipKey: 'ribbon.analyze.chartsTooltip', emphasis: 'small' },
    { id: 'zones', commandId: 'panel:zones', tooltipKey: 'ribbon.analyze.zonesTooltip', emphasis: 'small' },
    // Publish
    { id: 'drawing', commandId: 'panel:drawing', tooltipKey: 'ribbon.analyze.drawingTooltip', emphasis: 'small' },
    { id: 'document', commandId: 'panel:document', tooltipKey: 'ribbon.analyze.documentTooltip', emphasis: 'small' },
    // Automate
    { id: 'script', commandId: 'panel:script', tooltipKey: 'ribbon.analyze.scriptTooltip', emphasis: 'small' },
    { id: 'flow', commandId: 'panel:flow', tooltipKey: 'ribbon.analyze.flowTooltip', emphasis: 'small' },
  ];
  const analysisExtensions = [...rightAnalysisExtensions, ...bottomAnalysisExtensions];
  const commandContext: Omit<SurfaceCommandContext, 'surface'> = {
    activateRightPanel: (panel) => {
      if (panel === 'bcf' || panel === 'validation' || panel === 'clash' || panel === 'compare') {
        handleToggleRightPanel(panel);
      } else {
        useViewerStore.getState().toggleWorkspacePanel(panel, 'ribbon');
      }
    },
    activateBottomPanel: handleToggleBottomPanel,
  };

  return (
    <>
      {GROUP_ORDER.map((group) => {
        const panels = featuredPanels.filter((panel) => panelGroupFor(panel.id) === group.id && isPanelAvailable(panel.id));
        if (panels.length === 0) return null;
        const largePanels = panels.filter((panel) => panel.emphasis === 'large');
        const smallPanels = panels.filter((panel) => panel.emphasis !== 'large');
        return (
          <div key={group.id} className="contents">
            <RibbonGroup label={t(group.labelKey)}>
              {largePanels.map((panel) => (
                <RibbonCommandLargeButton
                  key={panel.id}
                  commandId={panel.commandId}
                  tooltip={panel.tooltipKey ? t(panel.tooltipKey) : undefined}
                  active={activeWorkspacePanels.has(panel.id)}
                  commandContext={commandContext}
                />
              ))}
              {smallPanels.length > 0 && (
                <RibbonSmallStack>
                  {smallPanels.map((panel) => (
                    <RibbonCommandSmallButton
                      key={panel.id}
                      commandId={panel.commandId}
                      tooltip={panel.tooltipKey ? t(panel.tooltipKey) : undefined}
                      active={activeWorkspacePanels.has(panel.id)}
                      commandContext={commandContext}
                    />
                  ))}
                </RibbonSmallStack>
              )}
            </RibbonGroup>
            <RibbonGroupDivider />
          </div>
        );
      })}

      {/* Installed analysis extensions have no workspace-panel registry id. */}
      {analysisExtensions.length > 0 && (
        <>
          <RibbonGroup label={t('ribbon.analyze.appsGroup')}>
            {chunk(analysisExtensions, 3).map((column, i) => (
              <RibbonSmallStack key={i}>
                {column.map((extension) => (
                  <RibbonContentSmallButton
                    key={extension.id}
                    data-ribbon-extension={extension.id}
                    icon={extension.icon}
                    contentSource="extension"
                    contentId={extension.id}
                    contentLabel={extension.label}
                    active={activeWorkspacePanels.has(extension.id)}
                    onClick={() => handleToggleAnalysisExtension(extension.id)}
                  />
                ))}
              </RibbonSmallStack>
            ))}
          </RibbonGroup>
          <RibbonGroupDivider />
        </>
      )}
      <PanelGroupBrowser />
    </>
  );
}
