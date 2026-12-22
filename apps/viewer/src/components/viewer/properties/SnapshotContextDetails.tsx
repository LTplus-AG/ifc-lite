/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useTranslation } from '@/i18n';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';

/** Source declarations are visible without claiming verified permissions or accuracy. */
export function SnapshotContextDetails({ snapshot }: { snapshot: NonNullable<SiteContextModelInfo['snapshot']> }) {
  const { t } = useTranslation();
  const unknown = t('siteContext.snapshot.unknown');
  return <div className="px-3 py-2 space-y-2 text-xs" data-testid="context-snapshot-details">
    <p className="font-mono">{snapshot.frame.crs ?? t('siteContext.snapshot.local')} / {snapshot.frame.verticalCrs ?? unknown}</p>
    <p>{t('siteContext.snapshot.coverage', { status: snapshot.coverage.status })}</p>
    {snapshot.coverage.reasons.map((reason, index) => <p key={index} className="text-muted-foreground">{reason}</p>)}
    <details>
      <summary className="cursor-pointer">{t('siteContext.snapshot.sources')}</summary>
      <p className="text-muted-foreground py-2">{t('siteContext.snapshot.declarations')}</p>
      {snapshot.sources.map((source) => <div key={source.id} className="border-t border-border py-2 space-y-1 break-words">
        <p className="font-medium">{source.providerId} · {source.datasetId}{source.release ? ` · ${source.release}` : ''}</p>
        <p>{source.frame.crs ?? unknown} / {source.frame.verticalCrs ?? unknown}</p>
        <p>{source.operation.kind}: {source.operation.description}</p>
        <p className="font-mono">{Object.entries(source.rights).map(([use, permission]) => `${use}: ${permission}`).join(' · ')}</p>
      </div>)}
    </details>
  </div>;
}
