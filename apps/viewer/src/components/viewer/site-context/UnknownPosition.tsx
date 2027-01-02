/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The project's position could not be worked out: a lost connection, or a coordinate system that does not exist. */

import { useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { isUnknownMapCrs, useEpsgIndex } from '@/hooks/useEpsgIndex';
import { restartCrsNetwork } from '@/lib/geo/crs-network';
import { modelFrameCrs } from '@/lib/site-context/site-context-anchor';
import { openGeorefSection } from '@/lib/site-context/site-context-command';
import { useViewerStore } from '@/store';
import { DatumNotice, isRefusedDatumCode, useDatumNoticeCode } from '../properties/DatumNotice';

/** The model that declares the system `modelId` is placed in: the one it was aligned to, else itself. */
function declaringModel(modelId: string): string {
  const { models } = useViewerStore.getState();
  return models.get(modelId)?.alignmentReference ? findReferenceSpatialModel()?.modelId ?? modelId : modelId;
}

export function UnknownPosition({ modelId, crs }: { modelId: string; crs: string }) {
  const { t } = useTranslation();
  const epsg = useEpsgIndex();
  const storeCrsName = useViewerStore((s) => modelFrameCrs(s, modelId).name);
  const storeCrsWkt = useViewerStore((s) => modelFrameCrs(s, modelId).wkt);
  const effectiveCrs = useMemo(
    () => (storeCrsName || storeCrsWkt
      ? { name: storeCrsName ?? '', ...(storeCrsWkt ? { wellKnownText: storeCrsWkt } : {}) }
      : { name: crs }),
    [storeCrsName, storeCrsWkt, crs],
  );
  const datumNoticeCode = useDatumNoticeCode(effectiveCrs);
  if (isRefusedDatumCode(datumNoticeCode)) {
    return (
      <div className="space-y-1" data-testid="site-context-refusal" data-reason="position-unknown">
        <DatumNotice crs={effectiveCrs} className="" />
      </div>
    );
  }
  // Trying again only helps where the definition may still arrive, so a code nobody lists leads to its correction.
  const unknown = isUnknownMapCrs(epsg, crs);
  return (
    <div className="space-y-1" data-testid="site-context-refusal" data-reason="position-unknown">
      <p role="alert" className="text-xs text-error">
        {unknown ? t('siteContext.worldwide.unknownCrs', { crs }) : t('siteContext.worldwide.locationFailed')}
      </p>
      <div className="flex flex-wrap gap-1">
        {unknown && (
          <Button type="button" size="sm" className="h-6 px-2 text-2xs" onClick={() => openGeorefSection(declaringModel(modelId), 'addGeoref')}>
            {t('siteContext.worldwide.openLocation')}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-2xs" onClick={restartCrsNetwork}>
          {t('siteContext.worldwide.retry')}
        </Button>
      </div>
    </div>
  );
}
