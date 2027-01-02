/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated toolbar button for exporting IFC with pending changes applied.
 * Shows when any loaded model has pending changes and exports ALL of them in
 * one click: a single `.ifc` (or `.ifcx`) when one model changed, or a single
 * zip bundling every changed model's file when several did (issue #1534 — this
 * used to look at only the first federated model for both the badge and the
 * export).
 */

import type { ExportSurface } from '@/lib/analytics-export-events';
import { trackExportCompleted } from '@/lib/analytics';
import { useState, useCallback, useMemo, cloneElement, isValidElement, type MouseEvent, type ReactNode } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Download, Check, AlertCircle } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { zipArtifacts } from '@/lib/export/artifact-bundle';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { useChangedModels } from '@/hooks/useUnexportedChanges';
import { useReplaceableTimeout } from '@/hooks/useReplaceableTimeout';
import { useTranslation } from '@/i18n';
import { toast } from '@/components/ui/toast';
import { buildExportFilename, downloadFile } from '@/lib/export/download';
import { hasChangesToReview } from '@/lib/export/model-changes';
import { buildChangedArtifacts, collectExportableModels, exportableChangeCount, exportedEdits, georefReviewNotes, withGeorefNotes, type ExportableModelsResult } from '@/lib/export/changed-artifacts';
import { defaultBuildArtifactsDeps, leftOutNote, skipReason } from '@/lib/export/changed-model-export';
import { drawingEdits } from '@/lib/export/viewer-drawing-annotations';
import { askBeforeExport } from './ask-before-export';
import { reportChangesExport } from './ExportChangesWarnings';
import {
  ExportChangesReviewDialog,
  buildReviewGroups,
  type ModelReviewGroup,
} from './ExportChangesReviewDialog';

interface ExportChangesButtonProps {
  surface: ExportSurface;
  /** Optional custom class name */
  className?: string;
  /**
   * The export registry's dialog contract (`ExportDialogComponent`, #5838):
   * a menu row, ribbon button or palette auto-trigger that opens the review.
   * Without it this renders the standing amber toolbar button, shown only
   * while there are unexported edits.
   */
  trigger?: ReactNode;
}

/** YYYY-MM-DD for filenames. */
function formatDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const sameEdits = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((edit, index) => edit === b[index]);

/**
 * Structural equality for two `buildReviewGroups()` outputs (issue: review
 * dialog can diverge from what actually gets exported — every mutating
 * action mutates its `MutablePropertyView` instance in place rather than
 * bumping `mutationVersion` through the store's tracked `set()`, so a
 * mutation made while the review is open can leave the on-screen list stale
 * without React re-rendering it).
 *
 * Deliberately NOT `JSON.stringify(a) === JSON.stringify(b)`: that would be
 * order-sensitive, and while `collectEffectiveChanges` sorts deterministically
 * (entityId, then kind, then name, then setName — see
 * `packages/mutations/src/effective-changes.ts`), a field-by-field walk
 * doesn't lean on that invariant holding forever. Both inputs come from the
 * same `buildReviewGroups()` call site (open-time vs. click-time, or
 * click-time vs. post-export in `handleExport` below), so position-based
 * comparison across the two arrays is valid either way.
 */
function reviewGroupsEqual(a: ModelReviewGroup[], b: ModelReviewGroup[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ga = a[i];
    const gb = b[i];
    if (ga.modelId !== gb.modelId || ga.modelName !== gb.modelName || ga.unitemizedCount !== gb.unitemizedCount
      || ga.exportableCount !== gb.exportableCount || ga.omittedGeorefRecords !== gb.omittedGeorefRecords
      || ga.georefLeftOut !== gb.georefLeftOut || ga.scheduleLeftOut !== gb.scheduleLeftOut) {
      return false;
    }
    if (ga.entities.length !== gb.entities.length) return false;
    for (let j = 0; j < ga.entities.length; j++) {
      const ea = ga.entities[j];
      const eb = gb.entities[j];
      if (ea.entityId !== eb.entityId || ea.label !== eb.label) return false;
      if (ea.changes.length !== eb.changes.length) return false;
      for (let k = 0; k < ea.changes.length; k++) {
        const ca = ea.changes[k];
        const cb = eb.changes[k];
        if (
          ca.entityId !== cb.entityId ||
          ca.kind !== cb.kind ||
          ca.name !== cb.name ||
          ca.setName !== cb.setName ||
          ca.previousValue !== cb.previousValue ||
          ca.newValue !== cb.newValue ||
          !!ca.deleted !== !!cb.deleted
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * The `groups` state backing the review dialog, plus its setter for the
 * refused-confirm refresh path (`handleConfirm` / `handleExport` below call
 * `setGroups` directly on a mismatch).
 *
 * Extracted from `ExportChangesButton` as its own hook (rather than inlined
 * `useState`/`useLayoutEffect` calls) specifically so it's unit-testable on
 * its own, real-DOM, `<div>`-only harness — mounted under
 * `ExportChangesReviewDialog`'s real Radix `Dialog`, the same commit-timing
 * bug this hook exists to avoid is invisible to a `MutationObserver`-based
 * test: Radix's own `FocusScope` / `DismissableLayer` / `Presence` layout
 * effects trigger additional synchronous re-renders while the dialog opens,
 * and each one forces React to flush any already-pending passive effect
 * first (`flushPassiveEffects()`, called by React internally whenever a new
 * synchronous update is scheduled while one is outstanding) — so Radix's own
 * churn incidentally flushes this hook's passive effect before any of it
 * ever reaches the DOM, masking a plain `useEffect` regression completely
 * when observed through the full dialog. See
 * `useReviewGroups.test.tsx` for the isolated reproduction.
 */
export function useReviewGroups(
  reviewOpen: boolean,
  changed: ExportableModelsResult,
): [ModelReviewGroup[], (groups: ModelReviewGroup[]) => void] {
  // This is `useState`, not `useMemo`, because a refused confirm must be able
  // to force a refresh: a bypass mutation (by definition) never bumps
  // `mutationVersion`, so `changed` never changes either — a memo keyed on
  // `[reviewOpen, changed]` would never re-derive, and every subsequent
  // confirm click would keep comparing against the SAME stale snapshot,
  // refusing forever ("check the updated list" would have been a lie — the
  // list never updated). `handleConfirm` / `handleExport` below call
  // `setGroups` directly on a mismatch so the screen actually reflects what
  // was just detected (maintainer finding on #1967).
  //
  // Adjusted during render via `useChanged` rather than in an effect (#1967,
  // #12305): a passive effect commits AFTER the browser paints, so opening the
  // review would render one frame with `groups` still at its initial `[]` —
  // `isEmpty` in `ExportChangesReviewDialog` treats an empty `groups` array as
  // "nothing to export" (`[].every(...)` is vacuously `true`), flashing the
  // empty-state copy and a disabled Export button before the real list appears.
  // Render-time adjustment commits the populated list on the very first commit,
  // while leaving `setGroups` available to the refused-confirm event handler.
  // `revision` (#4918 review finding, macroscope on this PR): `describeEntity`
  // resolves its labels through the module-level `resolve` at BUILD time, so
  // a locale switch while the review is open needs this effect to rebuild
  // `groups` too, or the entity labels stay in the old locale while the
  // dialog's own `t()`-driven chrome and `describeChangeKind(c, t)` (which
  // both re-read the CURRENT locale on every render) retranslate around
  // them — `revision` (not just `locale`) so an active-catalogue swap
  // (`registerLocale` overwriting the locale currently in use, not only a
  // `setLocale` call) also triggers a rebuild, matching what `useTranslation`
  // itself documents as its own re-render trigger.
  const { revision } = useTranslation();
  const [groups, setGroups] = useState<ModelReviewGroup[]>(() =>
    reviewOpen ? buildReviewGroups(useViewerStore.getState().mutationViews, changed) : []);
  if (useChanged([reviewOpen, changed, revision])) {
    setGroups(reviewOpen ? buildReviewGroups(useViewerStore.getState().mutationViews, changed) : []);
  }
  return [groups, setGroups];
}

export function ExportChangesButton({ surface, className, trigger }: ExportChangesButtonProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const [isExporting, setIsExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<'idle' | 'success' | 'error'>('idle');
  // The success/error tick reverts to idle on a timer owned by the latest export.
  const statusReset = useReplaceableTimeout();
  const flashStatus = useCallback((status: 'success' | 'error', ms: number) => {
    setExportStatus(status);
    statusReset.schedule(() => setExportStatus('idle'), ms);
  }, [statusReset]);
  // Two-step export (issue #1915): the toolbar button opens a review dialog
  // listing the pending changes; the dialog's own Export button is the
  // confirm step that actually runs `handleExport` below.
  const [reviewOpen, setReviewOpen] = useState(false);

  // The same live change set the unexported-edits guards read (#5604).
  const pending = useChangedModels();
  const changed = useMemo(() => withGeorefNotes(pending, useViewerStore.getState()), [pending]);

  const exportable = changed.models.map(exportableChangeCount).filter(count => count > 0);
  const totalCount = exportable.reduce((n, count) => n + count, 0);
  const modelCount = exportable.length;

  // Built only while the dialog is open, from the live overlay — this is what
  // the user sees on screen. `handleConfirm` below re-derives this same shape
  // synchronously at click time and compares, to catch a mutation that landed
  // while the review was open without bumping `mutationVersion` (a direct
  // mutation of the same `MutablePropertyView` instance, bypassing the
  // store's tracked `set()`). See `useReviewGroups` above for why this uses
  // `useState` + render-time adjustment rather than `useMemo` or a passive effect.
  const [groups, setGroups] = useReviewGroups(reviewOpen, changed);

  const handleExport = useCallback(async (reviewedGroups: ModelReviewGroup[]) => {
    setIsExporting(true);
    statusReset.cancel();
    setExportStatus('idle');

    try {
      const exported = useViewerStore.getState();
      const modelIds = reviewedGroups.map(({ modelId }) => modelId);
      const editsOf = (state: typeof exported) => [...exportedEdits(state, modelIds), ...drawingEdits(state, modelIds)];
      const edits = editsOf(exported);
      const { files, skipped, scheduleRefused } = await buildChangedArtifacts(exported, defaultBuildArtifactsDeps);
      // `buildChangedArtifacts` is async and yields to the event loop while it
      // runs (`StepExporter.exportAsync` pauses with `setTimeout(0)` between
      // its progress phases before it reads the overlay) — `handleConfirm`'s
      // `reviewGroupsEqual` check only covers the instant right before this
      // call starts, not the window while it's in flight. A normal, tracked
      // mutation landing in that window (no bypass needed, just an edit made
      // elsewhere while the export runs) would previously ship silently in
      // the produced file with no error and no re-review. Re-derive once more
      // against what was actually reviewed and refuse the same way
      // `handleConfirm` does, rather than hand out a file that may no longer
      // match it.
      const refusedSinceReview = (): boolean => {
        const postState = useViewerStore.getState();
        if (hasUnboundedStreamingModel(postState.models)) {
          flashStatus('error', 3000);
          toast.error(t(UNBOUNDED_READ_ONLY_REASON));
          return true;
        }
        const postGroups = buildReviewGroups(postState.mutationViews, collectExportableModels(postState));
        if (reviewGroupsEqual(reviewedGroups, postGroups) && sameEdits(edits, editsOf(postState))) return false;
        flashStatus('error', 3000);
        toast.error(t('notices.export.changedMeanwhile'));
        setGroups(postGroups);
        setReviewOpen(true);
        return true;
      };
      // Before the question too: an edit in the file that is reversed while it is open would not be seen after it (#16106).
      if (refusedSinceReview()) return;
      const told = await askBeforeExport(files.map(({ base, modelId, warnings }) => ({ name: base, models: modelId, warnings })), exported.georefMutations, t, confirmDialog);
      if (!told || refusedSinceReview()) return;

      if (files.length === 0) {
        if (skipped.length > 0) {
          flashStatus('error', 3000);
          toast.error(t('lists.resultsTable.exportFailed', { message: skipReason(skipped) }) + leftOutNote(files, skipped, scheduleRefused));
        } else {
          toast.info(t('notices.export.noChanges'));
        }
        return;
      }

      const date = formatDate();
      if (files.length === 1) {
        const f = files[0];
        downloadFile(f.content, buildExportFilename(`${f.base}_${date}`, f.ext), f.mime);
      } else {
        const zipped = await zipArtifacts(files);
        if (hasUnboundedStreamingModel(useViewerStore.getState().models)) {
          flashStatus('error', 3000);
          toast.error(t(UNBOUNDED_READ_ONLY_REASON));
          return;
        }
        downloadFile(zipped, `ifc-lite-changes_${date}.zip`, 'application/zip');
      }

      flashStatus('success', 2000);

      const exportedChanges = files.reduce((n, f) => n + f.changeCount, 0);
      trackExportCompleted({
        format: files.length === 1 ? files[0].ext : 'zip',
        surface,
        model_count: files.length,
        change_count: exportedChanges,
      });
      reportChangesExport(files.map((file, index) => ({ ...file, warnings: told[index] })), skipped, exportedChanges, t, scheduleRefused);
    } catch (error) {
      console.error('[ExportChangesButton] Export failed:', error);
      flashStatus('error', 3000);
      toast.error(t('lists.resultsTable.exportFailed', { message: error instanceof Error ? error.message : t('bulkPropertyEditor.unknownError') }));
    } finally {
      setIsExporting(false);
    }
  }, [surface, statusReset, flashStatus, setGroups, t, confirmDialog]);

  const handleConfirm = useCallback(() => {
    // Re-derive fresh, synchronously, at click time — comparing against
    // `groups` (what's on screen) so a mutation applied in place while the
    // review was open (not routed through the store's tracked `set()`, so it
    // never bumped `mutationVersion` or re-rendered the dialog) is caught
    // instead of silently exporting a file that no longer matches what the
    // user reviewed.
    const state = useViewerStore.getState();
    const freshChanged = collectExportableModels(state);
    const freshGroups = buildReviewGroups(state.mutationViews, freshChanged);

    if (!reviewGroupsEqual(groups, freshGroups)) {
      // Actually refresh what's on screen — not just claim to. Without this,
      // a bypass mutation (which by definition never bumps `mutationVersion`)
      // left `groups` frozen at its stale snapshot forever, so every
      // subsequent confirm click re-compared against the SAME stale value and
      // refused again (maintainer finding on #1967).
      setGroups(freshGroups);
      toast.error(t('notices.export.changedSinceReview'));
      return;
    }

    setReviewOpen(false);
    void handleExport(freshGroups);
  }, [groups, handleExport, setGroups, t]);

  const review = (
    <ExportChangesReviewDialog
      open={reviewOpen}
      onOpenChange={setReviewOpen}
      groups={groups}
      totalCount={totalCount}
      isExporting={isExporting}
      onConfirm={handleConfirm}
    />
  );

  // A registry surface's own trigger; it composes with (not replaces) the
  // trigger's click handler, and the surface gates it on pending changes.
  if (isValidElement<{ onClick?: (event: MouseEvent) => void }>(trigger)) {
    const own = trigger.props.onClick;
    return (
      <>
        {cloneElement(trigger, { onClick: (event: MouseEvent) => { own?.(event); setReviewOpen(true); } })}
        {review}
      </>
    );
  }

  // No pending edits. Keep rendering during an export: a mid-export clear must not drop the button's state.
  if (!hasChangesToReview(pending, useViewerStore.getState()) && !isExporting) {
    return null;
  }

  const onlyLeftOut = totalCount === 0
    ? [...new Set(changed.models.flatMap(model => [...georefReviewNotes(model), model.scheduleLeftOut].filter((key): key is NonNullable<typeof key> => key !== null)))].map(key => t(key)).join(' ')
    : '';
  const tooltip = onlyLeftOut || (modelCount > 1
    ? t('exportChangesButton.tooltipMulti', { models: modelCount, count: totalCount })
    : t('exportChangesButton.tooltipSingle', { count: totalCount }));

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setReviewOpen(true)}
            disabled={isExporting}
            aria-busy={isExporting}
            // Amber = unsaved-changes affordance (matches the app convention used
            // by the Cesium placement editor / ExportDialog dirty marker). The
            // button only renders while changes exist, so it should read as a
            // standing "you have unexported edits" prompt (issue #1107, item 5).
            className={`border-foreground bg-muted text-foreground hover:bg-accent hover:text-foreground ${className ?? ''}`}
          >
            {isExporting ? (
              <Spinner size="md" className="mr-2" />
            ) : exportStatus === 'success' ? (
              <Check className="h-4 w-4 mr-2 text-ok" />
            ) : exportStatus === 'error' ? (
              <AlertCircle className="h-4 w-4 mr-2 text-danger" />
            ) : (
              <Download className="h-4 w-4 mr-2" />
            )}
            {/* Below 1536 px the strip keeps its room for the search box: one word to see, the full name to read out. */}
            <span className="max-2xl:sr-only">{t('exportChangesButton.buttonLabel')}</span>
            <span aria-hidden className="2xl:hidden">{t('exportChangesReviewDialog.exportButton')}</span>
            {totalCount > 0 && (
              <Badge className="ml-2 text-xs bg-warn-solid text-solid-foreground border-transparent hover:bg-warn-solid">{totalCount}</Badge>
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
      {review}
    </>
  );
}
