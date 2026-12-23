/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { TEXT_LINK_CLASS } from '@/components/ui/text-link';
import { useTranslation } from '@/i18n';
import type { GroundHeight } from '@/lib/geo/ground-height';

const CREDIT = '© Mapterhorn';
const REASON = {
  'no-data': 'properties.georef.groundNoData',
  unavailable: 'properties.georef.groundUnavailable',
  disabled: 'properties.georef.groundDisabled',
} as const;

/** Where a suggested ground height comes from and which heights it uses, or why there is none. */
export function GroundHeightNote({ ground }: { ground: GroundHeight }) {
  const { t } = useTranslation();
  if (!ground.ok) return <output className="block text-xs text-muted-foreground">{t(REASON[ground.reason])}</output>;
  return (
    <p className="text-xs text-muted-foreground">
      {t(ground.detailed ? 'properties.georef.groundDetailed' : 'properties.georef.groundWorldwide')}{' '}
      <a href={ground.attribution.termsUrl} title={ground.attribution.text} target="_blank" rel="noreferrer noopener" className={TEXT_LINK_CLASS}>{CREDIT}</a>
    </p>
  );
}
