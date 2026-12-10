/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useTranslation';
import { useViewerStore } from '@/store';
import type { GroupProposal } from '@/lib/actions/group-lifecycle-proposal';
import { prepareGroupReview, type GroupReview } from '@/lib/actions/group-lifecycle-review';
import { commitReviewedGroup } from '@/lib/actions/group-lifecycle-receipt';
import { ReceiptSummary } from '../actions/ModelChangeReview';
import { useProposalReview } from './useProposalReview';

/** Group graph edits require a prepared native preview and explicit selected approval. */
export function GroupLifecycleReview({ proposal, origin }: { proposal: GroupProposal; origin: string }) {
  const { t } = useTranslation();
  const [approved, setApproved] = useState(() => new Set(proposal.operations.map((_, index) => index)));
  const [acknowledged, setAcknowledged] = useState(false);
  const flow = useProposalReview<GroupReview>('Assistant Group', proposal);
  const { review, problem, stale, receipt, receiptProblem } = flow;
  const prepare = (selection = approved) => {
    setAcknowledged(false);
    flow.prepare(() => prepareGroupReview(useViewerStore, proposal, selection));
  };
  const apply = () => flow.apply((current) => commitReviewedGroup(useViewerStore, current, origin), acknowledged);
  const delta = review?.delta ?? [];
  return <section aria-label={t('groupReview.title')} className="mx-3 my-2 rounded border border-border p-3 text-xs space-y-2">
    <h3 className="font-medium">{proposal.title}</h3><p>{t('groupReview.hint')}</p>
    <ul className="space-y-2 max-h-64 overflow-auto">{proposal.operations.map((operation, index) => <li key={index}>
      <label className="flex items-center gap-2"><input type="checkbox" checked={approved.has(index)} disabled={!!receipt}
        onChange={event => {
          const next = new Set(approved);
          if (event.target.checked) next.add(index); else next.delete(index);
          setApproved(next); if (review) prepare(next);
        }} />{t(`groupReview.op.${operation.op}`)}</label>
      <pre className="whitespace-pre-wrap break-words">{JSON.stringify(operation, null, 2)}</pre>
    </li>)}</ul>
    {!receipt && <label className="flex items-center gap-2"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />{t('groupReview.acknowledgement')}</label>}
    {!receipt && <Button size="sm" variant="outline" disabled={!approved.size} onClick={() => prepare()}>{t('groupReview.prepare')}</Button>}
    {review && <>
      <output className="block">{t('groupReview.population', { created: delta.filter(row => !row.before).length,
        modified: delta.filter(row => row.before && row.after).length, deleted: delta.filter(row => !row.after).length })}</output>
      <details><summary>{t('groupReview.nativeChanges')}</summary>
        <pre className="whitespace-pre-wrap break-words">{JSON.stringify({ before: review.snapshot, changes: delta }, null, 2)}</pre>
      </details>
      {!receipt && <Button size="sm" disabled={stale || !approved.size || !acknowledged} onClick={apply}>{t('modelChanges.apply', { count: approved.size })}</Button>}
    </>}
    {stale && !receipt && <p role="alert">{t('modelChanges.refused.stale')}</p>}
    {problem && <p role="alert">{problem}</p>}
    {receiptProblem && <p role="alert">{t('groupReview.receiptProblem')}</p>}
    {receipt && <ReceiptSummary receipt={receipt} />}
  </section>;
}
