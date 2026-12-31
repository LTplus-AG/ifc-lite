/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCFPanel - BIM Collaboration Format topic management panel
 *
 * Provides:
 * - Topic list with filtering
 * - Topic detail view with comments
 * - Viewpoint thumbnails with activation
 * - Create/edit topics and comments
 * - Import/export BCF files
 */

import { useCallback, useState } from 'react';
import {
  Download,
  MessageSquare,
  Upload,
  User,
  MapPin,
  FolderX,
} from 'lucide-react';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { Badge } from '@/components/ui/badge';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { useBCF } from '@/hooks/useBCF';
import { useSectionViewpointCapture } from '@/hooks/bcf/useSectionViewpointCapture';
import { BCFAuthorDialog } from './bcf/BCFAuthorDialog';
import { BcfAutosaveNotice } from './bcf/BcfAutosaveNotice';
import { BCFTopicList } from './bcf/BCFTopicList';
import { TopicSyncMark } from './bcf/BCFTopicSync';
import { useBcfPanelSync } from './bcf/useBcfPanelSync';
import { BCFTopicDetail } from './bcf/BCFTopicDetail';
import { BCFCreateTopicForm } from './bcf/BCFCreateTopicForm';
import { useBcfServerActions } from './bcf/BCFServerControl';
import { useAssistantAction } from './assistant/AssistantAction';
import { AnalysisPanel } from './analysis/AnalysisPanel';
import { registerIssueNumberBinding } from '@/lib/bcf-publication/issue-number-binding';
import { useBcfArchiveActions } from './bcf/useBcfArchiveActions';
import { useTopicViewpointCapture } from './bcf/useTopicViewpointCapture';
import { countSelectedEntities, useBcfTopicLifecycle } from './bcf/useBcfTopicLifecycle';

registerIssueNumberBinding();

interface BCFPanelProps {
  onClose: () => void;
}

export function BCFPanel({ onClose }: BCFPanelProps) {
  const assistant = useAssistantAction();
  const { t } = useTranslation();
  const source = useViewerStore(s => s.bcfServerSource);
  const sync = useBcfPanelSync();
  const bcfOverlayVisible = useViewerStore((s) => s.bcfOverlayVisible);
  const toggleBcfOverlay = useViewerStore((s) => s.toggleBcfOverlay);
  const bcfServer = useBcfServerActions();

  // Viewer state for capture feedback
  const selectedEntityId = useViewerStore((s) => s.selectedEntityId);
  const selectedEntityIds = useViewerStore((s) => s.selectedEntityIds);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const isolatedEntities = useViewerStore((s) => s.isolatedEntities);
  const setBcfError = useViewerStore((s) => s.setBcfError);
  const bcfError = useViewerStore((s) => s.bcfError);

  const selectionCount = countSelectedEntities(selectedEntityId, selectedEntityIds);
  // `isolatedEntities` is meaningfully nullable (`Set<number> | null`):
  // `null` means no isolation channel is active, while a non-null Set --
  // EMPTY included -- means one is and currently matches nothing (#4509).
  const hasIsolation = isolatedEntities !== null;
  const hasHiddenEntities = hiddenEntities.size > 0;

  const { createViewpointFromState, headerFilesForViewpoints, applyViewpoint, zoomToTopic, canZoomToTopic } = useBCF({ restoreSectionOnUnmount: true });
  const sectionCapture = useSectionViewpointCapture(createViewpointFromState);
  const {
    bcfProject,
    activeTopicId,
    setActiveTopic,
    bcfAuthor,
    setBcfAuthor,
    bcfLoading,
    topics,
    activeTopic,
    getDefaultProjectName,
    showCreateForm,
    setShowCreateForm,
    showEditForm,
    setShowEditForm,
    createViewpoint,
    captureCreateViewpoint,
    canCaptureSnapshot,
    capturingCreateSnapshot,
    creatingTopic,
    handleCreateTopic,
    handleEditTopic,
    handleAddComment,
    handleActivateViewpoint,
    handleZoomToTopic,
    handleDeleteViewpoint,
    handleUpdateStatus,
    handleDeleteTopic,
    closeProject,
  } = useBcfTopicLifecycle({
    createViewpointFromState,
    headerFilesForViewpoints,
    applyViewpoint,
    zoomToTopic,
  });

  const [statusFilter, setStatusFilter] = useState('all');
  // Held here, like the status filter, so it survives opening a topic and going back.
  const [topicSearch, setTopicSearch] = useState('');
  const [showAuthorDialog, setShowAuthorDialog] = useState(false);
  const [tempAuthor, setTempAuthor] = useState(bcfAuthor);

  // Import / export the BCF archive (C-2: import latest-wins, export single-flight).
  const { fileInputRef, handleImport, handleImportClick, handleExport, exporting } = useBcfArchiveActions(bcfProject, getDefaultProjectName);
  // Add Viewpoint (3D) and Capture 2D append to the active topic, one capture at a time.
  const topicCapture = useTopicViewpointCapture(activeTopicId, createViewpointFromState);

  const handleSaveAuthor = useCallback(() => {
    if (tempAuthor.trim()) {
      setBcfAuthor(tempAuthor.trim());
    }
    setShowAuthorDialog(false);
  }, [tempAuthor, setBcfAuthor]);

  return (
    <AnalysisPanel
      assistant={assistant}
      icon={<MessageSquare />}
      title={t('bcf.panel.title')}
      badge={topics.length > 0 && (
        <Badge variant="secondary" className="text-xs">
          {topics.length}
        </Badge>
      )}
      onClose={onClose}
      error={bcfError}
      onDismissError={() => setBcfError(null)}
      progress={bcfLoading ? { label: t('bcf.panel.busy') } : null}
      actions={[
        { id: 'bcf-import', label: t('bcf.panel.importTitle'), icon: <Upload className="h-4 w-4" />, onSelect: handleImportClick },
        {
          id: 'bcf-export', label: t('bcf.panel.exportTitle'), icon: <Download className="h-4 w-4" />,
          disabled: !bcfProject || topics.length === 0 || exporting, onSelect: () => { void handleExport(); }, data: tourAnchor(TOUR_ANCHORS.bcfExport),
        },
        bcfProject && { id: 'bcf-close-project', label: t('bcf.autosave.close'), icon: <FolderX className="h-4 w-4" />,
          disabled: bcfLoading, onSelect: () => void closeProject() },
        bcfServer.server,
        bcfServer.drafts,
        {
          // One constant name; `pressed` alone says whether markers are shown (#8802).
          id: 'bcf-markers', label: t('bcf.panel.showMarkers'),
          icon: <MapPin className="h-4 w-4" />, pressed: bcfOverlayVisible, onSelect: toggleBcfOverlay,
        },
        {
          id: 'bcf-author', label: t('bcf.panel.setAuthorTitle'), icon: <User className="h-4 w-4" />,
          onSelect: () => { setTempAuthor(bcfAuthor); setShowAuthorDialog(true); },
        },
      ]}
      dialogs={(
        <>
          <HiddenFileInput
            ref={fileInputRef}
            accept=".bcf,.bcfzip"
            onChange={handleImport}
          />
          {bcfServer.dialogs}
        </>
      )}
    >
      <BcfAutosaveNotice />
      <div className="flex-1 overflow-hidden relative">
        {showCreateForm ? (
          // Scroll the form — the full field set + snapshot can exceed the panel.
          <div className="h-full overflow-auto">
            <BCFCreateTopicForm
              extensions={source ? bcfProject?.extensions ?? {} : undefined}
              onSubmit={handleCreateTopic}
              onCancel={() => setShowCreateForm(false)}
              author={bcfAuthor}
              snapshot={createViewpoint?.snapshot ?? null}
              onCaptureSnapshot={canCaptureSnapshot ? () => void captureCreateViewpoint() : undefined}
              capturingSnapshot={capturingCreateSnapshot}
              submitting={creatingTopic}
            />
          </div>
        ) : showEditForm && activeTopic ? (
          // Edit the active topic's fields in place. No snapshot capture here -
          // viewpoints are managed from the detail view. (#1461)
          <div className="h-full overflow-auto">
            <BCFCreateTopicForm
              extensions={source ? bcfProject?.extensions ?? {} : undefined}
              key={activeTopic.guid}
              onSubmit={handleEditTopic}
              onCancel={() => setShowEditForm(false)}
              author={bcfAuthor}
              initialTopic={activeTopic}
              heading={t('bcf.createForm.editTopicHeading')}
              submitLabel={t('bcf.createForm.saveChangesSubmitLabel')}
            />
          </div>
        ) : activeTopic ? (
          // Remounts per topic: an open delete question or a typed comment belongs to the topic it was started on.
          <BCFTopicDetail
            serverStatuses={source ? bcfProject?.extensions?.topicStatuses : undefined}
            key={activeTopic.guid}
            topic={activeTopic}
            syncMark={<TopicSyncMark status={sync?.statuses.get(activeTopic.guid)} />}
            onBack={() => setActiveTopic(null)}
            onEditTopic={() => setShowEditForm(true)}
            onAddComment={handleAddComment}
            onAddViewpoint={topicCapture.addViewpoint}
            onAddSectionViewpoint={() => topicCapture.addSectionViewpoint(sectionCapture.capture)}
            capturingViewpoint={topicCapture.capturing}
            sectionViewpointBlockReason={sectionCapture.disabledReason}
            onActivateViewpoint={handleActivateViewpoint}
            onDeleteViewpoint={handleDeleteViewpoint}
            onUpdateStatus={handleUpdateStatus}
            onZoomToTopic={handleZoomToTopic}
            canZoomToTopic={activeTopic ? canZoomToTopic(activeTopic) : false}
            onDeleteTopic={handleDeleteTopic}
            selectionCount={selectionCount}
            hasIsolation={hasIsolation}
            hasHiddenEntities={hasHiddenEntities}
          />
        ) : (
          <BCFTopicList
            sync={sync}
            projectName={bcfProject?.name}
            topics={topics}
            onSelectTopic={setActiveTopic}
            onCreateTopic={() => setShowCreateForm(true)}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            search={topicSearch}
            onSearchChange={setTopicSearch}
            author={bcfAuthor}
            onSetAuthor={setBcfAuthor}
          />
        )}

        {showAuthorDialog && <BCFAuthorDialog value={tempAuthor} onChange={setTempAuthor}
          onCancel={() => setShowAuthorDialog(false)} onSave={handleSaveAuthor} />}
      </div>
    </AnalysisPanel>
  );
}
