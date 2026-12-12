/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · File tab — everything that moves model bytes in or out:
 * Model sources, Federation setup & alignment (Reposition), structured Export,
 * link-based Share, and Help (Shortcuts & About, Guided Tours).
 */

import { isFeatureEnabled } from '@/lib/features';
import React from 'react';
import { AddFile, CloudSources, Help, Learn, Loading, ModelTags, OpenFederationSetup, OpenFile, SaveFederationSetup, Refresh, Share, CollabsRoom, Reposition } from '@/icons';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, UNBOUNDED_FEDERATION_REASON } from '@/store/unboundedStreaming';
import { useIfc } from '@/hooks/useIfc';
import { isCollabEnabled } from '@/lib/collab/config';
import { useTranslation } from '@/i18n';
import type { FileCommands } from '../../toolbar/useFileCommands';
import { useWorkspacePanelControls } from '../../toolbar/useWorkspacePanelControls';
import { surfaceCommand } from '../../surface-command-registry';
import { RibbonExportGroup } from './RibbonExportGroup';
import { RIBBON_EXPORT_ICONS } from './ribbon-export-icons';
import {
  RibbonGroup,
  RibbonGroupDivider,
  RibbonSmallStack,
  RibbonContentSmallButton,
} from '../primitives';
import { RibbonCommandLargeButton, RibbonCommandSmallButton } from '../command-button';

/** Renders model input/output, federation alignment, export, share, and help commands. */
export function FileTab({
  fileCommands,
  onShowShortcuts,
}: {
  fileCommands: FileCommands;
  onShowShortcuts?: () => void;
}) {
  const { t } = useTranslation();
  const { handleOpenClick, handleAddModelClick, handleRefresh, canRefresh, hasModelsLoaded, openShareDialog } = fileCommands;
  const { loading, models } = useIfc();
  const unboundedStreaming = hasUnboundedStreamingModel(models);
  const saveSetup = surfaceCommand('file:save-federation-setup', 'ribbon');
  const shareCommand = surfaceCommand('file:share', 'ribbon');
  const openSetup = surfaceCommand('file:open-federation-setup', 'ribbon');
  const modelTags = surfaceCommand('file:model-tags', 'ribbon');
  const collabRole = useViewerStore((s) => s.collabRole);
  const canEditInSession = collabRole === null || collabRole === 'editor' || collabRole === 'admin';

  const collabEnabled = React.useMemo(() => isCollabEnabled(), []);
  const collabPeerCount = useViewerStore((s) => s.collabPeers.length);
  const collabRoomId = useViewerStore((s) => s.collabRoomId);
  const collabPanelVisible = useViewerStore((s) => s.collabPanelVisible);

  const { activeWorkspacePanels, handleToggleRightPanel } = useWorkspacePanelControls('ribbon');

  return (
    <>
      <RibbonGroup label={t('common.model')}>
        <RibbonCommandLargeButton
          commandId="file:open"
          icon={loading ? Loading : OpenFile}
          disabled={loading}
          className={loading ? '[&_svg]:animate-spin' : undefined}
          commandContext={{ openFiles: () => { void handleOpenClick(); } }}
        />
        <RibbonCommandLargeButton
          commandId="panel:sources"
          icon={CloudSources}
          tooltip={t('ribbon.file.cloudSourcesTooltip')}
          active={activeWorkspacePanels.has('sources')}
          commandContext={{ activateRightPanel: () => handleToggleRightPanel('sources') }}
        />
        <RibbonSmallStack>
          <RibbonCommandSmallButton
            commandId="file:add-model"
            icon={AddFile}
            disabled={loading || !hasModelsLoaded}
            aria-disabled={unboundedStreaming || undefined}
            tooltip={unboundedStreaming ? t(UNBOUNDED_FEDERATION_REASON) : undefined}
            commandContext={{ addModel: () => { void handleAddModelClick(); } }}
          />
          <RibbonCommandSmallButton
            commandId="file:refresh"
            icon={Refresh}
            tooltip={models.size > 1 ? t('ribbon.file.refreshModelsTooltip') : t('ribbon.file.refreshModelTooltip')}
            disabled={loading || !canRefresh}
            commandContext={{ refreshModels: handleRefresh }}
          />
        </RibbonSmallStack>
      </RibbonGroup>

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.file.federationGroup')}>
        <RibbonSmallStack>
          <RibbonCommandSmallButton commandId="model:reposition" icon={Reposition} />
          <RibbonCommandSmallButton
            commandId={modelTags.id}
            icon={ModelTags}
            tooltip={t(modelTags.labelKey)}
            disabled={!modelTags.enabled({ canEditInSession })}
          />
        </RibbonSmallStack>
        <RibbonSmallStack>
          {[saveSetup, openSetup].map((command) => (
            <RibbonCommandSmallButton
              key={command.id}
              commandId={command.id}
              icon={command.id === saveSetup.id ? SaveFederationSetup : OpenFederationSetup}
              tooltip={t(command.labelKey)}
              disabled={!command.enabled({ canEditInSession })}
            />
          ))}
        </RibbonSmallStack>
      </RibbonGroup>

      {isFeatureEnabled('export.files') && (
        <>
          <RibbonGroupDivider />

          <RibbonExportGroup icons={RIBBON_EXPORT_ICONS} />
        </>
      )}

      {collabEnabled && (
        <>
          <RibbonGroupDivider />
          <RibbonGroup label={t('ribbon.file.shareGroup')}>
            <RibbonCommandLargeButton
              commandId={shareCommand.id}
              icon={Share}
              disabled={!hasModelsLoaded}
              commandContext={{ openShareDialog }}
              badge={collabPeerCount > 0 ? (
                <span className="absolute right-1 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-2xs font-medium text-primary-foreground">
                  {collabPeerCount + 1}
                </span>
              ) : undefined}
            />
            <RibbonCommandLargeButton
              commandId="panel:collab"
              icon={CollabsRoom}
              tooltip={collabRoomId ? t('ribbon.file.roomTooltip') : t('ribbon.file.roomNotJoinedTooltip')}
              active={collabPanelVisible}
              commandContext={{ activateRightPanel: () => useViewerStore.getState().toggleWorkspacePanel('collab', 'ribbon') }}
              badge={collabPeerCount > 0 ? (
                <span className="absolute right-1 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-ok-solid px-1 text-2xs font-medium text-solid-foreground">
                  {collabPeerCount + 1}
                </span>
              ) : undefined}
            />
          </RibbonGroup>
        </>
      )}

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.file.helpGroup')}>
        <RibbonSmallStack>
          <RibbonContentSmallButton
            icon={Help}
            contentLabel={t('ribbon.file.shortcutsAbout')}
            contentSource="registered"
            contentId="help:shortcuts"
            aria-label={t('ribbon.file.shortcutsAbout')}
            tooltip={t('ribbon.infoTooltip')}
            onClick={() => onShowShortcuts?.()}
          />
          <RibbonCommandSmallButton commandId="learn:hub" icon={Learn} />
        </RibbonSmallStack>
      </RibbonGroup>
    </>
  );
}
