/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Review comments as BCF topics (08-review.md §8.6) for a (candidate,
 * registry ref) pair: open the PR object, comment on the selected entity
 * with an optional captured viewpoint, read the thread, and export it as
 * plain BCF for foreign tools. Topics are entity-bound by composition
 * path (the IFC GUID) via the layerStackPathToId bridge — expressIds are
 * synthetic per parse and never persisted.
 */

import { claimLayerAutomationReview, subscribeLayerAutomationReview } from '@/lib/layers/automation-review';
import { trackExportCompleted } from '@/lib/analytics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, MessageSquarePlus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { PlainButton } from '@/components/ui/plain-button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useViewerStore, type ViewerState } from '@/store';
import { useTranslation } from '@/i18n';
import { useBCF } from '@/hooks/useBCF';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { captureViewpointForCreate } from '@/hooks/bcf/capture-viewpoint-for-create';
import { layerReviewArtifact } from '@/lib/layers/review-artifact';
import type { BCFViewpoint } from '@ifc-lite/bcf';
import { downloadBlob } from '@/lib/export/download';
import type { LayerRegistryClient, RegistryReviewSummary, RegistryReviewTopic } from '@/lib/layers/registry-client';
import { ensureCandidateOnRegistry } from '@/lib/layers/merge';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { layerEntityId, layerEntityPath, pathTail } from '@/lib/layers/stack';

// The active selection wins, with the set as a fallback for single-select.
type SelectedLayerState = Pick<ViewerState, 'models' | 'layerStackModelId' | 'layerStackPathToId'>;

function selectedLayerPath(activeId: number | null, selectedIds: ReadonlySet<number>, state: SelectedLayerState): string | null {
  const target = activeId ?? selectedIds.values().next().value;
  return target == null ? null : layerEntityPath(state, target);
}

function TopicRow({ topic, onSelect }: { topic: RegistryReviewTopic; onSelect: (entity: string) => void }) {
  const { t } = useTranslation();
  const tail = pathTail(topic.entity);
  const author = topic.author ?? t('layersPanel.review.anonymousAuthor');
  const date = topic.createdAt.slice(0, 10);
  const metaKey = topic.componentKey
    ? topic.viewpoint
      ? 'layersPanel.review.topicMetaComponentViewpoint'
      : 'layersPanel.review.topicMetaComponent'
    : topic.viewpoint
      ? 'layersPanel.review.topicMetaViewpoint'
      : 'layersPanel.review.topicMeta';
  return (
    <PlainButton
      onClick={() => onSelect(topic.entity)}
      className="rounded border bg-card/40 px-1.5 py-1 text-left hover:bg-muted/60"
      title={t('layersPanel.review.selectEntityTitle')}
    >
      <span className="block truncate text-2xs font-medium">{topic.title}</span>
      {topic.description && (
        <span className="block truncate text-2xs text-muted-foreground">{topic.description}</span>
      )}
      <span className="block text-2xs text-muted-foreground">
        {t(metaKey, { tail, author, date, ...(topic.componentKey ? { componentKey: topic.componentKey } : {}) })}
      </span>
    </PlainButton>
  );
}

export function LayerReviewSection(props: { client: LayerRegistryClient; candidateId: string; refName: string }) {
  const collabToken = useViewerStore(s => s.collabSelfToken);
  return <CandidateReview key={JSON.stringify([props.candidateId, props.refName, collabToken])} {...props} />;
}

function CandidateReview({
  client,
  candidateId,
  refName,
}: {
  client: LayerRegistryClient;
  candidateId: string;
  refName: string;
}) {
  const { t } = useTranslation();
  const { createViewpointFromState } = useBCF();
  const selectedEntityIds = useViewerStore((s) => s.selectedEntityIds);
  const activeEntityId = useViewerStore((s) => s.selectedEntityId);
  const layerStackPathToId = useViewerStore((s) => s.layerStackPathToId);
  const layerStackModelId = useViewerStore((s) => s.layerStackModelId);
  const models = useViewerStore((s) => s.models);

  const [review, setReview] = useState<RegistryReviewSummary | null>(null);
  const [stagedEntity, setStagedEntity] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [withViewpoint, setWithViewpoint] = useState(true);
  const withdrawnBy = useRef<string | null>(null);
  // Bumped whenever automation replaces or withdraws the staged draft, so a post in flight knows its draft is gone.
  const withdrawals = useRef(0);
  // Bumped on every user edit, so a finished post knows whether the form still holds what it sent.
  const edits = useRef(0);
  // Taking over a staged draft by editing it also retires the post that was capturing for it.
  const editDraft = () => { edits.current += 1; if (stagedEntity !== null) withdrawals.current += 1; setStagedEntity(null); };
  useEffect(() => subscribeLayerAutomationReview(automationReview => {
    // Only an action aimed at this candidate and ref changes what this section has staged.
    if (!automationReview || automationReview.candidateId !== candidateId || automationReview.refName !== refName) return;
    if (automationReview.action !== 'comment') {
      // A newer action withdraws a staged comment the user has not edited. Record it only
      // once it clears one: a comment staged in the same turn is not visible yet, and
      // marking the action handled would leave that comment in place.
      if (stagedEntity === null || withdrawnBy.current === automationReview.id) return;
      withdrawnBy.current = automationReview.id;
      withdrawals.current += 1;
      setStagedEntity(null); setTitle(''); setDescription('');
      return;
    }
    if (!claimLayerAutomationReview(automationReview, 'review')) return;
    withdrawals.current += 1;
    setStagedEntity(automationReview.entity);
    setTitle(automationReview.title); setDescription(automationReview.description); setWithViewpoint(automationReview.withViewpoint);
  }), [candidateId, refName, stagedEntity]);
  // One registry action at a time (C-2): a same-tick double press is refused
  // before React re-renders the buttons disabled.
  const flight = useAsyncRun();
  const busy = flight.busy;
  const runAction = flight.start;

  const selectedPath = useMemo(() => selectedLayerPath(activeEntityId, selectedEntityIds, { models, layerStackModelId, layerStackPathToId }),
    [activeEntityId, selectedEntityIds, models, layerStackModelId, layerStackPathToId]);

  const commentEntity = stagedEntity ?? selectedPath;
  // A staged comment can keep its entity after selection changes. A viewpoint
  // still captures the live selection, so require that entity for capture.
  const canPost = !!commentEntity && (!withViewpoint || commentEntity === selectedPath) && title.trim().length > 0;

  const refreshTicket = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++refreshTicket.current;
    return client.listReviews().then(listed => {
      try {
        const latest = listed.reviews
          .filter((r) => r.layerId === candidateId && r.into === refName)
          .reduce<RegistryReviewSummary | null>(
            (acc, r) => (acc === null || r.openedAt >= acc.openedAt ? r : acc),
            null,
          );
        if (ticket === refreshTicket.current) setReview(latest);
      } catch (error) {
        if (ticket !== refreshTicket.current) return;
        console.warn('[layer review] Refresh failed', error);
        setReview(null);
      }
    }, error => {
      if (ticket !== refreshTicket.current) return;
      console.warn('[layer review] Refresh failed', error);
      setReview(null);
    });
  }, [client, candidateId, refName]);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the newest ticket is wanted here: bumping it drops every request still in flight
    return () => { refreshTicket.current++; };
  }, [refresh]);

  const openReview = useCallback(() => runAction(async ({ isCurrent }) => {
    try {
      // A freshly published local candidate is not on the registry yet;
      // the reviews route 404s unknown layer ids. Same push-first step
      // the preview/merge paths take (idempotent re-push).
      await ensureCandidateOnRegistry(client, await getBrowserLayerStore(), candidateId);
      if (!isCurrent()) return;
      await client.openReview({ layer_id: candidateId, into: refName });
      if (isCurrent()) await refresh();
    } catch (err) {
      if (isCurrent()) toast.error(err instanceof Error ? err.message : String(err));
    }
  }), [runAction, client, candidateId, refName, refresh]);

  const postComment = useCallback(async () => {
    if (!review || !canPost) return;
    const staging = withdrawals.current;
    const edited = edits.current;
    await runAction(async ({ isCurrent }) => {
      try {
        let viewpoint: Record<string, unknown> | undefined;
        if (withViewpoint) {
          // A capture that fails or resolves null posts nothing (C-2, shared with the BCF creates).
          const captured = await captureViewpointForCreate(
            () => createViewpointFromState({ includeSnapshot: true, includeSelection: true, includeHidden: false }),
            isCurrent, t('bcf.panel.captureViewpointFailed'), 'layer review');
          if (!captured.ok || !isCurrent()) return;
          const live = useViewerStore.getState();
          if (selectedLayerPath(live.selectedEntityId, live.selectedEntityIds, live) !== commentEntity) {
            toast.error(t('bcf.panel.captureViewpointFailed'));
            return;
          }
          const vp = captured.viewpoint;
          // snapshotData is a Uint8Array (not JSON); the data-URL `snapshot`
          // field carries the image across the wire instead.
          const { snapshotData: _drop, ...serializable } = vp as BCFViewpoint & { snapshotData?: Uint8Array };
          viewpoint = serializable;
        }
        // The section unmounted, or a newer action withdrew this staged comment, while the viewpoint was captured.
        if (!isCurrent() || withdrawals.current !== staging) return;
        await client.postTopic(review.id, {
          title: title.trim(),
          ...(description.trim().length > 0 ? { description: description.trim() } : {}),
          entity: commentEntity,
          ...(viewpoint !== undefined ? { viewpoint } : {}),
        });
        if (!isCurrent()) return;
        // A newer staged draft or an edit made during the post still belongs in the form.
        if (withdrawals.current === staging && edits.current === edited) { setStagedEntity(null); setTitle(''); setDescription(''); }
        await refresh();
        if (isCurrent()) toast.success(t('layersPanel.review.postedToast'));
      } catch (err) {
        console.warn('[layer review] Posting the comment failed', err);
        // A section that unmounted mid-post has nowhere to report it.
        if (isCurrent()) toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }, [runAction, review, commentEntity, canPost, title, description, withViewpoint, createViewpointFromState, client, refresh, t]);

  const selectEntity = useCallback(
    (entity: string) => {
      const state = useViewerStore.getState(), id = layerEntityId(state, entity);
      if (id !== undefined) state.setSelectedEntityIds([id]);
    },
    [],
  );

  const exportBcf = useCallback(async () => {
    if (!review?.topics?.length) return;
    await runAction(async () => {
      try {
        const artifact = await layerReviewArtifact(review); downloadBlob(artifact.data, artifact.filename);
        trackExportCompleted({ format: 'bcfzip', surface: 'layer_review' });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }, [runAction, review]);

  return (
    <div className="flex flex-col gap-1 rounded border bg-card/40 px-1.5 py-1">
      <div className="flex items-center gap-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>{t('layersPanel.review.title')}</span>
        {review && <span className="normal-case">({review.status})</span>}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-5 px-1"
          onClick={() => void refresh()}
          aria-label={t('layersPanel.review.refreshAriaLabel')}
        >
          <RefreshCw className="size-3" aria-hidden />
        </Button>
        {review && (review.topics?.length ?? 0) > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 gap-0.5 px-1 text-2xs"
            onClick={() => void exportBcf()}
            disabled={busy}
            aria-label={t('layersPanel.review.exportAriaLabel')}
          >
            <Download className="size-3" aria-hidden />
            {t('layersPanel.review.exportButtonLabel')}
          </Button>
        )}
      </div>
      {!review && (
        <Button size="sm" variant="outline" className="h-6 self-start px-2 text-2xs" disabled={busy} onClick={() => void openReview()}>
          {t('layersPanel.review.openReviewButton')}
        </Button>
      )}
      {review && (
        <>
          {(review.topics ?? []).map((topic) => (
            <TopicRow key={topic.guid} topic={topic} onSelect={selectEntity} />
          ))}
          <Input
            value={title}
            onChange={(e) => { editDraft(); setTitle(e.target.value); }}
            placeholder={
              commentEntity
                ? t('layersPanel.review.commentPlaceholderWithEntity', { tail: pathTail(commentEntity) })
                : t('layersPanel.review.commentPlaceholderNoEntity')
            }
            aria-label={t('layersPanel.review.commentTitleAriaLabel')}
            className="h-6 rounded bg-background px-1.5 text-2xs shadow-none"
          />
          <Textarea
            value={description}
            onChange={(e) => { editDraft(); setDescription(e.target.value); }}
            rows={2}
            placeholder={t('layersPanel.review.descriptionPlaceholder')}
            aria-label={t('layersPanel.review.descriptionAriaLabel')}
            className="min-h-0 resize-y rounded bg-background px-1.5 py-1 text-2xs shadow-none"
          />
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-1 text-2xs text-muted-foreground">
              <Checkbox
                checked={withViewpoint}
                onCheckedChange={setWithViewpoint}
              />
              {t('layersPanel.review.viewpointLabel')}
            </label>
            <Button
              size="sm"
              className="ml-auto h-6 gap-1 px-2 text-2xs"
              disabled={busy || !canPost}
              onClick={() => void postComment()}
            >
              <MessageSquarePlus className="size-3" aria-hidden />
              {t('layersPanel.review.commentButton')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
