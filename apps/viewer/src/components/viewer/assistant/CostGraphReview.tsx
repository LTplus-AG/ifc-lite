/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useTranslation';
import { useViewerStore } from '@/store';
import type { CostProposal } from '@/lib/actions/cost-graph-proposal';
import { prepareCostReview, type CostReview } from '@/lib/actions/cost-graph-review';
import { commitReviewedCost } from '@/lib/actions/cost-graph-receipt';
import { ReceiptSummary } from '../actions/ModelChangeReview';
import { useProposalReview } from './useProposalReview';

/** Explicit review and selective approval; monetary data never enters a geometry workplane or ghost. */
export function CostGraphReview({ proposal, origin }: { proposal: CostProposal; origin: string }) {
  const { t } = useTranslation();
  const [approved, setApproved] = useState(() => new Set(proposal.operations.map((_, index) => index)));
  const flow = useProposalReview<CostReview>('Assistant Cost', proposal);
  const { review, problem, stale, receipt, receiptProblem } = flow;
  const prepare = (selection = approved) => flow.prepare(() => prepareCostReview(useViewerStore, proposal, selection));
  const apply = () => flow.apply((current) => commitReviewedCost(useViewerStore, current, origin));
  const delta = review?.delta ?? [];
  return <section aria-label={t('costReview.title')} className="mx-3 my-2 rounded border border-border p-3 text-xs space-y-2">
    <h3 className="font-medium">{proposal.title}</h3>
    <p>{t('costReview.hint')}</p>
    <ul className="space-y-2 max-h-64 overflow-auto">
      {proposal.operations.map((operation, index) => <li key={index}>
        <label className="flex items-center gap-2"><Checkbox checked={approved.has(index)} disabled={!!receipt}
          onCheckedChange={checked => {
            const next = new Set(approved);
            if (checked) next.add(index); else next.delete(index);
            setApproved(next); if (review) prepare(next);
          }} />{t(`costReview.op.${operation.op}`)}</label>
        {operation.params && <pre className="whitespace-pre-wrap break-words text-muted-foreground">{JSON.stringify(operation.params, null, 2)}</pre>}
        {operation.target !== undefined && <p className="text-muted-foreground">{t('costReview.references', { target: JSON.stringify(operation.target), related: JSON.stringify(operation.related ?? []) })}</p>}
        {operation.detach && <p>{t('costReview.detach')}</p>}
      </li>)}
    </ul>
    {!receipt && <Button size="sm" variant="outline" disabled={!approved.size} onClick={() => prepare()}>{t('costReview.prepare')}</Button>}
    {review && <>
      <output className="block">{t('costReview.population', { records: review.snapshot.records.length,
        created: delta.filter(row => !row.before).length, modified: delta.filter(row => row.before && row.after).length, deleted: delta.filter(row => !row.after).length })}</output>
      <details><summary>{t('costReview.nativeChanges')}</summary><ul className="space-y-2 max-h-64 overflow-auto">
        {delta.map(row => <li key={row.expressId}><p>{row.after?.type ?? row.before?.type} #{row.expressId}</p>
          <pre className="whitespace-pre-wrap break-words">{JSON.stringify(row.before?.attributes ?? null)}{' → '}{JSON.stringify(row.after?.attributes ?? null)}</pre></li>)}
      </ul></details>
      {!receipt && <Button size="sm" disabled={stale || !approved.size} onClick={apply}>{t('modelChanges.apply', { count: approved.size })}</Button>}
    </>}
    {stale && !receipt && <p role="alert">{t('modelChanges.refused.stale')}</p>}
    {problem && <p role="alert">{problem}</p>}
    {receipt && <ReceiptSummary receipt={receipt} />}
    {receiptProblem && <p role="alert">{t('costReview.receiptProblem')}</p>}
  </section>;
}
