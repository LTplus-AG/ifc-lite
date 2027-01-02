/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { streetscapeCredits, type SiteContextLayer, type StreetscapeCreditProvider } from '@ifc-lite/site-context';
import type { StreetscapeArea } from '@/lib/site-context/streetscape-plan';
import { useTranslation } from '@/i18n';

/** A data owner's credit with the link its licence asks for. */
export function StreetscapeCredit({ credit }: { credit: Pick<SiteContextLayer['attribution'][number], 'text' | 'licence' | 'termsUrl'> }) {
  return <>{credit.text} · <a href={credit.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">{credit.licence}</a></>;
}

/** How far a source reaches where that is less than the selected radius. */
export function StreetscapeReach({ radius }: { radius: number }) {
  const { t } = useTranslation();
  return <span>· {t('siteContext.section.radius')} {t('siteContext.section.radiusValue', { radius })}</span>;
}

/** The same source records are used for disclosure before loading and credits afterwards. */
export function StreetscapeSources({ sources, open }: { sources: (StreetscapeArea & { provider: StreetscapeCreditProvider })[]; open?: boolean }) {
  const { t } = useTranslation();
  return (
    <details open={open}>
      <summary>{t('siteContext.card.attribution')}</summary>
      <p>{t('siteContext.plan.sources')}</p>
      <ul className="ml-4 list-disc">
        {sources.flatMap(({ provider, bounds, limitedRadius }) => streetscapeCredits(provider, bounds).map(credit => (
          <li key={credit.datasetId}>
            <StreetscapeCredit credit={credit} />{limitedRadius !== undefined && <> <StreetscapeReach radius={limitedRadius} /></>}
          </li>
        )))}
      </ul>
    </details>
  );
}

export function StreetscapeError({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <div className="text-2xs">
      <p role="alert" className="text-xs text-error">{t('siteContext.plan.loadFailed')}</p>
      <details className="text-muted-foreground break-words">
        <summary>{t('siteContext.card.issues')}</summary>
        <p>{message}</p>
      </details>
    </div>
  );
}
