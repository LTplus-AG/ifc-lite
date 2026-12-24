/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the grounding gate refused, as data: code, message and its ranked
 * candidates. Picking a candidate resubmits the batch with it (through the
 * gate again); an undeclared custom set can be declared deliberately.
 */

import { ShieldAlert, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { shownRefusal } from '@/lib/refusal';
import { withCandidate, withCustomDeclaration } from '@/lib/ids-studio/rejection';

export function RejectionBanner() {
  const { t } = useTranslation();
  const rejection = useViewerStore((s) => s.idsStudioRejection);
  const dispatch = useViewerStore((s) => s.idsStudioDispatch);
  const dismiss = useViewerStore((s) => s.idsStudioDismissRejection);
  if (!rejection) return null;
  const info = rejection.label ? { label: rejection.label } : undefined;
  return <div role="alert" className="space-y-1 rounded border border-destructive/40 bg-destructive/5 p-2 text-xs">
    <div className="flex items-center gap-1.5">
      <ShieldAlert className="h-3.5 w-3.5 text-destructive" aria-hidden />
      <p className="flex-1 font-medium">{t('idsStudio.gate.refused')}</p>
      <IconButton label={t('idsStudio.gate.dismiss')} size="icon-2xs" className="-my-1" onClick={dismiss}><X aria-hidden /></IconButton>
    </div>
    <ul className="space-y-1">
      {rejection.issues.map((issue, index) => {
        const declare = withCustomDeclaration(rejection.ops, issue);
        return <li key={index} className="space-y-0.5">
          <p className="break-words"><span className="font-mono text-2xs text-muted-foreground">{issue.code}</span> {issue.refusal ? shownRefusal(issue.refusal, t) : issue.message}</p>
          {(issue.candidates.length > 0 || declare) && <div className="flex flex-wrap items-center gap-1">
            {issue.candidates.length > 0 && <span className="text-2xs text-muted-foreground">{t('idsStudio.gate.didYouMean')}</span>}
            {issue.candidates.map((candidate) => {
              const ops = withCandidate(rejection.ops, issue, candidate.value);
              return <Button key={candidate.value} type="button" variant="outline" size="segment" disabled={!ops} title={candidate.reason}
                className="font-mono disabled:pointer-events-auto"
                onClick={() => { if (ops) dispatch(ops, info); }}>{candidate.value}</Button>;
            })}
            {declare && <Button type="button" variant="outline" size="segment" className="whitespace-normal text-left"
              onClick={() => dispatch(declare, info)}>{t('idsStudio.gate.declareCustom', { name: issue.value ?? '' })}</Button>}
          </div>}
        </li>;
      })}
    </ul>
  </div>;
}
