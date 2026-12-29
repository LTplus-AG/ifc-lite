/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextLayer } from '@ifc-lite/site-context';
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
