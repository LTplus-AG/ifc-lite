/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useState, type ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useTranslation';
import { loadStructuralWrites } from '@/sdk/adapters/store-adapter-structural';
import type { ModelChangeReceipt } from '@/lib/actions/model-change-commit';
import { ReceiptSummary } from '../actions/ModelChangeReview';
import { useProposalReview } from './useProposalReview';

/**
 * The structural review step, shared by a supplied analytical graph and a
 * derived one: load the structural write path, prepare a review, mark it stale
 * when the model changes, apply it once after acknowledgement, keep a receipt.
 */
export function useStructuralReview<R extends { validate(): void }>(label: string, subject: unknown,
  /** Ask for the acknowledgement once a review is shown, and again for each review (a derivation). */
  acknowledgeEach = false) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [writes, setWrites] = useState<'loading' | 'ready' | 'failed'>('loading');
  const base = useProposalReview<R>(label, subject);
  // The structural builders load in their own chunk (#9668). Prepare stays disabled until it has
  // loaded, so the review is never refused for loading; a failed load turns Prepare into a retry.
  const fetchWrites = () => {
    loadStructuralWrites().then(() => { if (base.owner.current.mounted) { setWrites('ready'); base.setProblem(null); } }, (error: unknown) => {
      console.warn(`[${label}] structural write path failed to load`, error);
      if (base.owner.current.mounted) { setWrites('failed'); base.refuse(error); }
    });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the write path loads once per card; retrying is the Prepare button
  useEffect(fetchWrites, []);
  const loadWrites = () => { setWrites('loading'); fetchWrites(); };
  const prepare = (build: () => R) => {
    if (base.prepare(build) && acknowledgeEach) setAcknowledged(false);
  };
  const apply = (commit: (review: R) => ModelChangeReceipt) => base.apply(commit, acknowledged);
  return {
    acknowledgeEach, acknowledged, setAcknowledged,
    review: base.review, problem: base.problem, stale: base.stale,
    receipt: base.receipt, receiptProblem: base.receiptProblem,
    writes, loadWrites, prepare, apply,
  };
}

/**
 * Acknowledgement, Prepare, the prepared review's details, Apply, and the
 * outcome. `build` prepares a review (absent: nothing to prepare); `commit`
 * applies it and returns the receipt.
 */
export function StructuralReviewControls<R extends { validate(): void }>({ flow, acknowledgement, prepareLabel, build, details, applyCount, canApply, commit }: {
  flow: ReturnType<typeof useStructuralReview<R>>; acknowledgement: string; prepareLabel: string; build: (() => R) | undefined;
  details: ReactNode; applyCount: number; canApply: boolean; commit: (review: R) => ModelChangeReceipt;
}) {
  const { t } = useTranslation();
  const { acknowledgeEach, acknowledged, setAcknowledged, review, problem, stale, receipt, receiptProblem, writes, loadWrites } = flow;
  const acknowledge = !receipt && <label className="flex items-center gap-2"><Checkbox checked={acknowledged} onCheckedChange={setAcknowledged} />{acknowledgement}</label>;
  return <>
    {!acknowledgeEach && acknowledge}
    {!receipt && <Button size="sm" variant="outline" disabled={!build || writes === 'loading'} onClick={() => writes === 'ready' ? build && flow.prepare(build) : loadWrites()}>{prepareLabel}</Button>}
    {review && <>
      {details}
      {acknowledgeEach && acknowledge}
      {!receipt && <Button size="sm" disabled={stale || !canApply || !acknowledged} onClick={() => flow.apply(commit)}>{t('modelChanges.apply', { count: applyCount })}</Button>}
    </>}
    {stale && !receipt && <p role="alert">{t('modelChanges.refused.stale')}</p>}
    {problem && <p role="alert">{problem}</p>}
    {receipt && <ReceiptSummary receipt={receipt} />}
    {receiptProblem && <p role="alert">{t('structuralReview.receiptProblem')}</p>}
  </>;
}
