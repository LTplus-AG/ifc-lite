/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { Button } from '@/components/ui/button';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n/useTranslation';
import type { ZoneEmissionProposal } from '@/lib/actions/zone-emission-proposal';
import { prepareZoneEmission, type ZoneEmissionReview as NativeReview } from '@/lib/actions/zone-emission-review';
import { ReceiptSummary } from '../actions/ModelChangeReview';
import { useProposalReview } from './useProposalReview';

export function ZoneEmissionReview({ proposal, origin }: { proposal: ZoneEmissionProposal; origin: string }) {
  const { t } = useTranslation();
  const flow = useProposalReview<NativeReview>('Assistant ZoneEmission', proposal);
  const { review, problem, stale, receipt, receiptProblem } = flow;
  const prepare = () => flow.prepare(() => prepareZoneEmission(useViewerStore, proposal));
  const apply = () => flow.apply((current) => current.commit(origin));
  return <section aria-label={t('zoneEmission.title')} className="mx-3 my-2 border border-border rounded p-3 text-xs space-y-2">
    <h3 className="font-medium">{proposal.title}</h3><p>{t('zoneEmission.hint')}</p><p>{t('zoneEmission.limit')}</p>
    {!receipt && <Button size="sm" variant="outline" onClick={prepare}>{t('zoneEmission.prepare')}</Button>}
    {review && <><output className="block">{t('zoneEmission.population', { zones: review.dry.outcome.zonesEmitted, members: review.snapshot.members.length, replaced: review.dry.outcome.zonesReplaced, imported: review.snapshot.importedSourceZonesRetained })}</output>
      <details><summary>{t('zoneEmission.records')}</summary><pre className="whitespace-pre-wrap">{JSON.stringify(review.dry.created, null, 2)}</pre></details>
      <details><summary>{t('zoneEmission.frame')}</summary><pre className="whitespace-pre-wrap">{JSON.stringify({ modelId: proposal.modelId, zoneSet: review.snapshot.set.name, storey: proposal.storey.Name, lengthUnitScale: review.snapshot.lengthUnitScale, frame: review.snapshot.frame })}</pre></details>
      {!receipt && <Button size="sm" disabled={stale} onClick={apply}>{t('zoneEmission.apply')}</Button>}</>}
    {problem && <p role="alert">{problem}</p>}{stale && !receipt && <p role="alert">{t('modelChanges.refused.stale')}</p>}
    {receipt && <ReceiptSummary receipt={receipt} />}{receiptProblem && <p role="alert">{t('zoneEmission.receiptProblem')}</p>}
  </section>;
}
