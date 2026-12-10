/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { useLatestRef } from '@/hooks/useLatestRef';
import { toast } from '@/components/ui/toast';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import {
  previewMergeInto,
  requiredCheckStatus,
  type MergeTarget,
  type RequiredCheckStatus,
  type ViewerMergeResult,
} from '@/lib/layers/merge';

interface MergePreviewOptions {
  candidateId: string;
  targetKey: string;
  target: MergeTarget | null;
  /** Called when a new preview starts, before its request. */
  onStart: () => void;
  setResult: (result: ViewerMergeResult) => void;
  setRequiredChecks: (checks: RequiredCheckStatus[]) => void;
}

/**
 * A merge preview is a plan for one (candidate, target) pair. The run is keyed
 * by that pair, so an answer still in flight when the pair changes is
 * abandoned: its plan, its required checks and its error toast never reach
 * the new pair, and it cannot clear a newer preview's `busy`.
 */
export function useMergePreview({ candidateId, targetKey, target, onStart, setResult, setRequiredChecks }: MergePreviewOptions) {
  const pairKey = `${candidateId}\0${targetKey}`;
  const pairRef = useLatestRef(pairKey);
  const run = useAsyncRun({ key: pairKey, label: 'layer merge preview' });
  const { start } = run;
  const preview = useCallback(async () => {
    if (!target || !candidateId) return;
    onStart();
    const pair = pairKey;
    const outcome = await start(async ({ isCurrent }) => {
      const store = await getBrowserLayerStore();
      const plan = await previewMergeInto(target, store, candidateId);
      if (!isCurrent() || pairRef.current !== pair) return;
      setResult(plan);
      const checks = await requiredCheckStatus(target, store, candidateId);
      if (isCurrent() && pairRef.current === pair) setRequiredChecks(checks);
    });
    if (outcome.kind === 'failed' && pairRef.current === pair) {
      toast.error(outcome.error instanceof Error ? outcome.error.message : String(outcome.error));
    }
  }, [target, candidateId, pairKey, pairRef, onStart, start, setResult, setRequiredChecks]);
  return { preview, busy: run.busy, pairKey, pairRef };
}
