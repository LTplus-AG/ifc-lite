/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { TriangleAlert } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { DISCLOSURE_GROUP, DisclosureSummary } from '@/components/ui/disclosure';
import type { GoogleError } from '@/lib/ifcrender/google-errors';
import { ProjectLimits } from './Controls';

// Round up so the displayed wait never undercuts Google's minimum.
function waitTime(seconds: number, locale: string) {
  const format = (value: number, unit: string) =>
    new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short' }).format(value);
  if (seconds < 60) return format(seconds, 'second');
  const minutes = Math.ceil(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [hours && format(hours, 'hour'), minutes % 60 && format(minutes % 60, 'minute')].filter(Boolean).join(' ');
}

export function GenerationNotice({ notice, changeKey }: { notice: GoogleError; changeKey?: () => void }) {
  const { t, locale } = useTranslation();
  return <>
    <div className="flex items-start gap-2 leading-relaxed">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0">
        <p className="font-medium">{t(notice.reason)}</p>
        {notice.seconds && <p className="text-muted-foreground">{t('ifcrender.waitTime', { time: waitTime(notice.seconds, locale) })}</p>}
      </div>
    </div>
    {notice.diagnostics && <details className={DISCLOSURE_GROUP}>
      <DisclosureSummary>{t('ifcrender.limitDetails')}</DisclosureSummary>
      <p className="mt-1 max-h-24 overflow-auto font-mono text-muted-foreground">{notice.diagnostics}</p>
    </details>}
    {(notice.diagnostics || ['ifcrender.googleErrorKey', 'ifcrender.googleErrorAccess', 'ifcrender.googleErrorBilling'].includes(notice.reason)) &&
      <div className="flex flex-wrap items-center gap-2">
        {changeKey && <Button variant="outline" size="sm" onClick={changeKey}>{t('ifcrender.changeKey')}</Button>}
        <ProjectLimits />
      </div>}
  </>;
}
