/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useTransientMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { mutationDenialKey } from '@/store/mutation-permission';
import { hasWorkspaceHistory } from '@/lib/model-placement/history';

/**
 * Ribbon · Author tab — the authoring surface: the global edit-mode
 * switch, undo/redo, element creation tools, and bulk property flows.
 * Everything here honors the same collab role gate as the classic
 * toolbar (viewer/commenter roles cannot unlock authoring).
 */

import { Extension, Profiles, EditProperty, ImportData, Undo, Redo, Appearance, Layer, Changes, Script } from '@/icons';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel } from '@/store/unboundedStreaming';
import { useTranslation } from '@/i18n';
import { usePersistentToolHosts } from '../../PersistentToolHosts';
import { useWorkspacePanelControls } from '../../toolbar/useWorkspacePanelControls';
import {
  RibbonGroup,
  RibbonGroupDivider,
  RibbonSmallStack,
} from '../primitives';
import { RibbonCommandLargeButton, RibbonCommandSmallButton } from '../command-button';
import { anyRibbonCommandAvailable } from '../../surface-command-features';
import { AUTHOR_GROUPS } from '../ribbon-tabs';


export function AuthorTab() {
  const { t } = useTranslation();
  const toolHosts = usePersistentToolHosts();
  const hasData = useViewerStore(s => s.ifcDataStore !== null || [...s.models.values()].some(m => m.ifcDataStore != null));
  // Edit mode is the Model workspace (#6232): this button enters and leaves it.
  // Collab role: editing is reserved for editor/admin. Derive from the
  // reactive role so the Edit switch enables/disables live when the role
  // changes. null role = single-user, always editable.
  const collabEditRole = useViewerStore((state) => state.collabRole);
  const loading = useViewerStore(state => state.loading);
  const unboundedStreaming = useViewerStore((state) => hasUnboundedStreamingModel(state.models));
  const unboundedTooltip = unboundedStreaming ? t(mutationDenialKey('unbounded-read-only')) : undefined;
  const canEditInSession =
    collabEditRole === null || collabEditRole === 'editor' || collabEditRole === 'admin';

  // Undo/redo replay authoring mutations, so they honour the same collab
  // role gate as edit mode.
  const hasUndo = useViewerStore(state => hasWorkspaceHistory(state, 'undo'));
  const denial = useTransientMutationDenialReason();
  const historyTooltip = denial ? t(mutationDenialKey(denial)) : undefined;
  const canUndo = canEditInSession && hasUndo;
  const hasRedo = useViewerStore(state => hasWorkspaceHistory(state, 'redo'));
  const canRedo = canEditInSession && hasRedo;

  const { activeWorkspacePanels, handleToggleRightPanel } = useWorkspacePanelControls('ribbon');

  // Decided at render time from the same tables as the buttons: a group whose
  // commands a host switched off (`lib/features`) is left out with its divider.
  // Unlike the other tabs even the leading group can go (edit.model off), so
  // the divider is drawn before every shown group but the first.
  const shown = {
    edit: anyRibbonCommandAvailable(AUTHOR_GROUPS.edit),
    create: anyRibbonCommandAvailable(AUTHOR_GROUPS.create),
    definitions: anyRibbonCommandAvailable(AUTHOR_GROUPS.definitions),
    properties: anyRibbonCommandAvailable(AUTHOR_GROUPS.properties),
    customize: anyRibbonCommandAvailable(AUTHOR_GROUPS.customize),
  };
  const firstShown = (['edit', 'create', 'definitions', 'properties', 'customize'] as const).find((group) => shown[group]);
  const divider = (group: keyof typeof shown) => (group === firstShown ? null : <RibbonGroupDivider />);

  return (
    <>
      {shown.edit && (
        <RibbonGroup label={t('ribbon.author.editGroup')}>
          <RibbonSmallStack>
            <RibbonCommandSmallButton
              commandId="author:undo"
              icon={Undo}
              disabled={!canUndo}
              aria-disabled={denial ? true : undefined}
              tooltip={historyTooltip}
            />
            <RibbonCommandSmallButton
              commandId="author:redo"
              icon={Redo}
              disabled={!canRedo}
              aria-disabled={denial ? true : undefined}
              tooltip={historyTooltip}
            />
            {/* Change sets (#6232 D4): which named set new edits land in. */}
            <RibbonCommandSmallButton
              commandId="panel:changeSets"
              icon={Layer}
              active={activeWorkspacePanels.has('changeSets')}
              commandContext={{ activateRightPanel: () => useViewerStore.getState().toggleWorkspacePanel('changeSets', 'ribbon') }}
            />
            <RibbonCommandSmallButton
              commandId="panel:changes"
              icon={Changes}
              active={activeWorkspacePanels.has('changes')}
              commandContext={{ activateRightPanel: () => useViewerStore.getState().toggleWorkspacePanel('changes', 'ribbon') }}
            />
          </RibbonSmallStack>
        </RibbonGroup>
      )}

      {shown.create && (
        <>
          {divider('create')}

          <RibbonGroup label={t('ribbon.author.surfaceGroup')}>
            <RibbonCommandLargeButton
              commandId="panel:appearance"
              icon={Appearance}
              tooltip={t('ribbon.author.appearanceTooltip')}
              active={activeWorkspacePanels.has('appearance')}
              commandContext={{ activateRightPanel: () => handleToggleRightPanel('appearance') }}
            />
          </RibbonGroup>
        </>
      )}

      {shown.definitions && (
        <>
          {divider('definitions')}
          <RibbonGroup label={t('ribbon.author.definitionsGroup')}>
            <RibbonCommandLargeButton commandId="panel:parametric" icon={Script} />
          </RibbonGroup>
        </>
      )}

      {shown.properties && (
        <>
          {divider('properties')}

          <RibbonGroup label={t('common.properties')}>
            <RibbonSmallStack>
              <RibbonCommandSmallButton commandId="author:bulk-properties" icon={EditProperty}
                disabled={loading || !hasData || !canEditInSession || !toolHosts.openBulkProperties}
                aria-disabled={unboundedStreaming || undefined}
                tooltip={unboundedTooltip}
                commandContext={event => {
                  const launcher = event.currentTarget;
                  return { ...toolHosts, openBulkProperties: () => toolHosts.openBulkProperties?.(launcher) };
                }} />
              <RibbonCommandSmallButton commandId="author:import-data" icon={ImportData}
                disabled={loading || !hasData || !canEditInSession || !toolHosts.openImportData}
                aria-disabled={unboundedStreaming || undefined}
                tooltip={unboundedTooltip}
                commandContext={event => {
                  const launcher = event.currentTarget;
                  return { ...toolHosts, openImportData: () => toolHosts.openImportData?.(launcher) };
                }} />
            </RibbonSmallStack>
          </RibbonGroup>
        </>
      )}

      {/* Extensions & flavors manage the workspace itself — installed
          extensions, personal flavors, permissions. */}
      {shown.customize && (
        <>
          {divider('customize')}

          <RibbonGroup label={t('ribbon.author.customizeGroup')}>
            <RibbonCommandLargeButton
              commandId="panel:extensions"
              icon={Extension}
              tooltip={t('ribbon.author.extensionsTooltip')}
              active={activeWorkspacePanels.has('extensions')}
              commandContext={{ activateRightPanel: () => handleToggleRightPanel('extensions') }}
            />
            <RibbonCommandLargeButton
              commandId="extensions:flavors"
              icon={Profiles}
              tooltip={t('ribbon.author.profilesTooltip')}
            />
          </RibbonGroup>
        </>
      )}
    </>
  );
}
