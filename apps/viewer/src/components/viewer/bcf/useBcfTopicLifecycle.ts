/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Topic/project lifecycle state and handlers for `BCFPanel`.
 * Extracted from `BCFPanel.tsx` to keep the panel component focused on layout
 * and stay under the 400-line module budget.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createBCFComment,
  createBCFProject,
  createBCFTopic,
  type BCFTopic,
  type BCFViewpoint,
} from '@ifc-lite/bcf';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { captureViewpointForCreate } from '@/hooks/bcf/capture-viewpoint-for-create';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { getGlobalRenderer, type useBCF } from '@/hooks/useBCF';
import { useChanged } from '@/hooks/useChanged';
import { useTranslation } from '@/i18n';
import { posthog } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { finishCreatedTopic } from './created-topic-followups';

/** Count unique selected entities across primary selection and multi-selection set. */
export function countSelectedEntities(
  selectedEntityId: number | null,
  selectedEntityIds: ReadonlySet<number>,
): number {
  let count = selectedEntityId !== null ? 1 : 0;
  count += selectedEntityIds.size;
  if (selectedEntityId !== null && selectedEntityIds.has(selectedEntityId)) {
    count--;
  }
  return count;
}

/** Derive a default BCF project name from the first loaded model or today's date. */
export function defaultBcfProjectName(
  models: ReadonlyMap<string, { name?: string }>,
  now = new Date(),
): string {
  if (models.size === 0) {
    const date = now.toISOString().split('T')[0];
    return `BCF_Topics_${date}`;
  }
  // Use first model's name (without extension) + "_Topics"
  const firstModel = models.values().next().value;
  if (firstModel?.name) {
    const baseName = firstModel.name.replace(/\.(ifc|ifczip)$/i, '');
    return `${baseName}_Topics`;
  }
  return `BCF_Topics_${now.toISOString().split('T')[0]}`;
}

export interface UseBcfTopicLifecycleOptions {
  createViewpointFromState: ReturnType<typeof useBCF>['createViewpointFromState'];
  headerFilesForViewpoints: ReturnType<typeof useBCF>['headerFilesForViewpoints'];
  applyViewpoint: ReturnType<typeof useBCF>['applyViewpoint'];
  zoomToTopic: ReturnType<typeof useBCF>['zoomToTopic'];
}

export function useBcfTopicLifecycle({
  createViewpointFromState,
  headerFilesForViewpoints,
  applyViewpoint,
  zoomToTopic,
}: UseBcfTopicLifecycleOptions) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();

  const bcfProject = useViewerStore((s) => s.bcfProject);
  const setBcfProject = useViewerStore((s) => s.setBcfProject);
  const activeTopicId = useViewerStore((s) => s.activeTopicId);
  const setActiveTopic = useViewerStore((s) => s.setActiveTopic);
  const addTopic = useViewerStore((s) => s.addTopic);
  const updateTopic = useViewerStore((s) => s.updateTopic);
  const deleteTopic = useViewerStore((s) => s.deleteTopic);
  const addComment = useViewerStore((s) => s.addComment);
  const addViewpoint = useViewerStore((s) => s.addViewpoint);
  const deleteViewpoint = useViewerStore((s) => s.deleteViewpoint);
  const bcfAuthor = useViewerStore((s) => s.bcfAuthor);
  const setBcfAuthor = useViewerStore((s) => s.setBcfAuthor);
  const bcfLoading = useViewerStore((s) => s.bcfLoading);
  const models = useViewerStore((s) => s.models);

  const [showCreateForm, setShowCreateForm] = useState(false);
  // "Issue" on a selected element asks for the form from outside the panel.
  const formRequested = useViewerStore((s) => s.bcfTopicFormRequested);
  // Editing the active topic's fields in place (reuses the create form). (#1461)
  const [showEditForm, setShowEditForm] = useState(false);
  if (formRequested && !showCreateForm && !showEditForm) setShowCreateForm(true);
  // Viewpoint previewed in the create form and attached to the new topic.
  const [createViewpoint, setCreateViewpoint] = useState<BCFViewpoint | null>(null);
  // C-2: each opening of the create form owns its capture and its submit; a
  // second submit is refused and an earlier opening's capture is discarded.
  const captureFlight = useAsyncRun();
  const createFlight = useAsyncRun();

  const topics = useMemo(() => {
    if (!bcfProject) return [];
    return Array.from(bcfProject.topics.values());
  }, [bcfProject]);

  const activeTopic = useMemo(() => {
    if (!bcfProject || !activeTopicId) return null;
    return bcfProject.topics.get(activeTopicId) || null;
  }, [bcfProject, activeTopicId]);

  const getDefaultProjectName = useCallback(
    () => defaultBcfProjectName(models),
    [models],
  );

  const ensureProject = useCallback(() => {
    if (!bcfProject) {
      setBcfProject(createBCFProject({ name: getDefaultProjectName() }));
    }
  }, [bcfProject, setBcfProject, getDefaultProjectName]);

  // Capture the current view (camera + snapshot + selection) for the create
  // form's preview and the new topic's attached viewpoint.
  const runCapture = captureFlight.start;
  const captureCreateViewpoint = useCallback(() => runCapture(async ({ isCurrent }) => {
    try {
      const vp = await createViewpointFromState({
        includeSnapshot: true,
        includeSelection: true,
        includeHidden: true,
      });
      if (isCurrent()) setCreateViewpoint(vp);
    } catch (err) {
      console.error('[BCFPanel] failed to capture viewpoint for new topic', err);
    }
  }), [runCapture, createViewpointFromState]);

  // A snapshot is offered only while a viewport can capture one: with no model
  // loaded the viewport is not mounted, and a topic is created without one.
  const canCaptureSnapshot = getGlobalRenderer() !== null;
  // A request on an open form is for another element: what was captured, or is
  // being captured, shows the wrong one, so it goes and is captured again.
  const retargeted = formRequested && !showEditForm;
  if ((!showCreateForm || retargeted) && createViewpoint !== null) setCreateViewpoint(null);

  // Grab a viewpoint when the form opens and cancel pending work on close or
  // for another element; the run after the request captures anew. A topic being
  // edited keeps its form, and its unsaved text.
  useEffect(() => {
    if (formRequested) {
      useViewerStore.setState({ bcfTopicFormRequested: false });
      if (showEditForm) { toast.info(t('bcf.panel.finishEditingFirst')); return; }
      captureFlight.reset();
    } else if (showCreateForm) {
      void captureCreateViewpoint();
    } else {
      captureFlight.reset();
      createFlight.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCreateForm, formRequested]);

  // Close the edit form whenever the active topic changes (back, delete, or
  // selecting another topic) so it never reopens onto a different topic. (#1461)
  if (useChanged([activeTopicId])) setShowEditForm(false);

  const runCreate = createFlight.start;
  const handleCreateTopic = useCallback(
    (data: Partial<BCFTopic>, options?: { includeSnapshot: boolean }) => runCreate(async ({ isCurrent }) => {
      try {
        // Resolve the viewpoint first so the topic's source-file Header can be
        // derived from the models its selection references before it is stored.
        let viewpoint = options?.includeSnapshot === false ? null : createViewpoint;
        if (options?.includeSnapshot !== false && !viewpoint) {
          const captured = await captureViewpointForCreate(
            () => createViewpointFromState({ includeSnapshot: true, includeSelection: true, includeHidden: true }),
            isCurrent, t('bcf.panel.captureViewpointFailed'), 'BCFPanel');
          if (!captured.ok) return;
          viewpoint = captured.viewpoint;
        }
        // The form was closed while the viewpoint was resolving: create nothing,
        // not even the empty project.
        if (!isCurrent()) return;
        ensureProject();
        const topic = createBCFTopic({
          title: data.title || t('bcf.panel.untitledTopic'),
          description: data.description,
          author: bcfAuthor,
          topicType: data.topicType,
          topicStatus: data.topicStatus ?? 'Open',
          priority: data.priority,
          assignedTo: data.assignedTo,
          dueDate: data.dueDate,
          labels: data.labels,
        });
        // Record the distinct source model(s) this topic touches (#1591 federation).
        const header = headerFilesForViewpoints(viewpoint ? [viewpoint] : [], topic.creationDate);
        if (header.length > 0) topic.header = header;
        addTopic(topic);
        // The topic exists now: the create is done, and the form closes so a
        // second press cannot create it again, whatever follows.
        setShowCreateForm(false);
        finishCreatedTopic(topic, viewpoint, { addViewpoint, isCurrent, viewpointFailed: message => t('bcf.panel.addViewpointFailed', { message }) });
      } catch (error) {
        // useAsyncRun does not rethrow: without this the failure would only reach the console.
        console.error('[BCFPanel] Creating the topic failed', error);
        if (isCurrent()) toast.error(t('bcf.panel.createTopicFailed', { message: error instanceof Error ? error.message : String(error) }));
      }
    }),
    [runCreate, ensureProject, bcfAuthor, addTopic, addViewpoint, createViewpoint, createViewpointFromState, headerFilesForViewpoints, t],
  );

  const handleAddComment = useCallback(
    (text: string, viewpointGuid?: string) => {
      if (!activeTopicId) return;
      const comment = createBCFComment({
        author: bcfAuthor,
        comment: text,
        viewpointGuid,
      });
      addComment(activeTopicId, comment);
    },
    [activeTopicId, bcfAuthor, addComment],
  );

  const handleActivateViewpoint = useCallback((viewpoint: BCFViewpoint) => {
    applyViewpoint(viewpoint, true);
  }, [applyViewpoint]);

  const handleZoomToTopic = useCallback(() => {
    if (!activeTopic) return;
    zoomToTopic(activeTopic);
  }, [activeTopic, zoomToTopic]);

  const handleDeleteViewpoint = useCallback(
    (viewpointGuid: string) => {
      if (!activeTopicId) return;
      deleteViewpoint(activeTopicId, viewpointGuid);
    },
    [activeTopicId, deleteViewpoint],
  );

  const handleUpdateStatus = useCallback(
    (status: string) => {
      if (!activeTopicId) return;
      updateTopic(activeTopicId, { topicStatus: status, modifiedAuthor: bcfAuthor });
    },
    [activeTopicId, updateTopic, bcfAuthor],
  );

  // Edit the active topic's fields in place. Empty optional fields come back as
  // `undefined` from the form, which clears them on merge. (#1461)
  const handleEditTopic = useCallback(
    (data: Partial<BCFTopic>) => {
      if (!activeTopicId) return;
      updateTopic(activeTopicId, {
        // The form trims an edited title; one left alone keeps its spaces.
        title: (data.title?.trim() && data.title) || activeTopic?.title || t('bcf.panel.untitledTopic'),
        description: data.description,
        topicType: data.topicType,
        topicStatus: data.topicStatus,
        priority: data.priority,
        assignedTo: data.assignedTo,
        dueDate: data.dueDate,
        labels: data.labels,
        modifiedAuthor: bcfAuthor,
      });
      setShowEditForm(false);
      posthog.capture('bcf_topic_edited', { topic_type: data.topicType });
    },
    [activeTopicId, activeTopic, updateTopic, bcfAuthor, t],
  );

  const handleDeleteTopic = useCallback(() => {
    if (!activeTopicId) return;
    deleteTopic(activeTopicId);
    setActiveTopic(null);
  }, [activeTopicId, deleteTopic, setActiveTopic]);

  const closeProject = async () => {
    if (!await confirmDialog({
      description: t('bcf.autosave.closeConfirm'), confirmLabel: t('bcf.autosave.close'), destructive: true,
    })) return;
    const state = useViewerStore.getState();
    if (state.bcfProject !== bcfProject || state.bcfLoading) return;
    if (!await state.clearBcfProject() || useViewerStore.getState().bcfProject) return;
    captureFlight.reset();
    createFlight.reset();
    setShowCreateForm(false);
  };

  return {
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
    capturingCreateSnapshot: captureFlight.busy,
    creatingTopic: createFlight.busy,
    handleCreateTopic,
    handleEditTopic,
    handleAddComment,
    handleActivateViewpoint,
    handleZoomToTopic,
    handleDeleteViewpoint,
    handleUpdateStatus,
    handleDeleteTopic,
    closeProject,
  };
}
