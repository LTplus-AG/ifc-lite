/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect } from 'react';
import type { Clash, ClashResult, ClashReviewStatus } from '@ifc-lite/clash';
import type { ClashFocusMode, useClash } from '@/hooks/useClash';
import type { AsyncRun } from '@/hooks/useAsyncRun';
import type { SaveResult } from '@/lib/clash/persistence';
import { shownSaveFailure } from '@/lib/storage/save-result';
import { createNativeClashTopic } from '@/lib/clash/clash-native-topic';
import { rerunClashRequest, runRequestOf } from '@/lib/clash/run-request';
import { releaseOwnedClashVisibility } from '@/lib/clash/visibility-ownership';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import type { TranslationKey, TranslationParameters } from '@/i18n';

export interface UseClashPanelActionsArgs {
  result: ClashResult | null;
  selectedId: string | null;
  total: number;
  focusMode: ClashFocusMode;
  setFocusMode: (mode: ClashFocusMode) => void;
  focusClash: ReturnType<typeof useClash>['focusClash'];
  focusClashes: ReturnType<typeof useClash>['focusClashes'];
  setReview: (clash: Clash, patch: { status?: ClashReviewStatus; comment?: string; disposition?: 'ignored' | null }) => SaveResult;
  runAll: () => Promise<void>;
  runMatrix: () => Promise<void>;
  runHostRules: () => Promise<void>;
  runPreset: (presetId: string) => Promise<void>;
  runDuplicates: () => Promise<void>;
  invalidateSolidCompute: () => void;
  runTopic: AsyncRun['start'];
  setBcfPanelVisible: (visible: boolean) => void;
  t: (key: TranslationKey, params?: TranslationParameters) => string;
}

/** ClashPanel unmount cleanup and user action callbacks (BCF topic, focus mode, review/exclusion persistence, rerun). */
export function useClashPanelActions({
  result,
  selectedId,
  total,
  focusMode,
  setFocusMode,
  focusClash,
  focusClashes,
  setReview,
  runAll,
  runMatrix,
  runHostRules,
  runPreset,
  runDuplicates,
  invalidateSolidCompute,
  runTopic,
  setBcfPanelVisible,
  t,
}: UseClashPanelActionsArgs) {
  // Clear clash colours + overlap box when the panel closes/unmounts so they
  // don't linger on the model after the user leaves clash mode (#1277, #5828, #5829).
  useEffect(() => () => {
    const s = useViewerStore.getState();
    if (s.clashPanelVisible || s.sidebarSecondaryPanel === 'clash' ||
      s.floatingPanels.some((panel) => panel.id === 'clash') || s.poppedOutIds.includes('clash')) return;
    s.clearEntitySelection();
    releaseOwnedClashVisibility(s);
    s.clearClashFocus();
    s.setPendingColorUpdates(s.lensAppliedColors ?? new Map());
    invalidateSolidCompute();
  }, [invalidateSolidCompute]);

  /** Create a BCF topic from the selected clash (or the whole result) directly in the in-app issue tracker (#1279). */
  const createBcfTopic = useCallback(async (): Promise<void> => {
    if (!result) return;
    const clash = selectedId ? result.clashes.find((c) => c.id === selectedId) : undefined;
    await runTopic(async ({ isCurrent }) => {
      try {
        const created = await createNativeClashTopic({ clashes: clash ? [clash] : [], total, mode: focusMode, focusClash, focusClashes, isCurrent });
        if (created) toast.success(t('clashTools.bcfTopic.created'), { label: t('clashTools.bcfTopic.open'), onClick: () => setBcfPanelVisible(true) });
      } catch (error) {
        console.error('[clash] BCF topic creation failed', error);
        if (isCurrent()) toast.error(error instanceof Error ? error.message : t('notices.bcf.clashTopicFailed'));
      }
    });
  }, [result, selectedId, runTopic, total, focusMode, focusClash, focusClashes, t, setBcfPanelVisible]);

  /** Switch the focus mode and immediately re-apply it to the selected clash (#1275). */
  const changeFocusMode = useCallback(
    (mode: ClashFocusMode): void => {
      setFocusMode(mode);
      const current = selectedId ? result?.clashes.find((c) => c.id === selectedId) : undefined;
      if (current) focusClash(current, mode);
    },
    [setFocusMode, selectedId, result, focusClash],
  );

  /** Set a review and surface a quota/serialize failure instead of dropping it (#1468). */
  const applyReview = useCallback(
    (clash: Clash, patch: { status?: ClashReviewStatus; comment?: string; disposition?: 'ignored' | null }): void => {
      const res = setReview(clash, patch);
      if (!res.ok) toast.error(shownSaveFailure(res));
    },
    [setReview],
  );

  /** Add an exclusion, surfacing a refused write instead of dropping it. */
  const applyExclusion = useCallback((add: () => SaveResult): void => {
    const res = add();
    if (!res.ok) toast.error(shownSaveFailure(res));
  }, []);

  /** How many clashes of the current result share a type pair. */
  const typePairCount = useCallback(
    (clash: Clash): number => result?.summary.byTypePair[[clash.a.tag, clash.b.tag].sort().join(' vs ')] ?? 0,
    [result],
  );

  const lastRun = runRequestOf(result);
  const rerunLast = (): void => {
    void rerunClashRequest(lastRun, { runAll, runMatrix, runHostRules, runPreset, runDuplicates });
  };

  return {
    createBcfTopic,
    changeFocusMode,
    applyReview,
    applyExclusion,
    typePairCount,
    lastRun,
    rerunLast,
  };
}
