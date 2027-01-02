/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Says that the opened model has no location, and leads to Site → Location. A line above the model
 * rather than over it, so it hides neither the model nor the data credits. Once dismissed or followed
 * it stays away for the rest of the browser session.
 */

import { useMemo, useState, useSyncExternalStore } from 'react';
import { MapPin, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { openGeorefSection } from '@/lib/site-context/site-context-command';
import { unlocatedModel } from '@/lib/site-context/unlocated-model';
import { isSiteWorkspaceOpen } from '@/lib/site-workspace/navigation';
import { useViewerStore } from '@/store';
import { safeStorageGet, safeStorageSet } from '@/utils/safeStorage';

const DISMISSED_KEY = 'ifc-lite:missing-location-dismissed';
/** Holds where the browser denies its storage. */
let dismissedInMemory = false;

export function MissingLocationNotice() {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(() => dismissedInMemory || safeStorageGet(DISMISSED_KEY, 'sessionStorage') !== null);
  const models = useViewerStore(s => s.models);
  const siteContextModels = useViewerStore(s => s.siteContextModels);
  const georefMutations = useViewerStore(s => s.georefMutations);
  const loading = useViewerStore(s => s.loading);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const selectedModelId = useViewerStore(s => s.selectedModelId);
  const busyElsewhere = useViewerStore(s => s.workspaceMode !== 'view' || isSiteWorkspaceOpen(s));
  const canPlace = useSyncExternalStore(subscribeFeatureSelection, () => isFeatureEnabled('edit.placement') && isFeatureEnabled('edit.model'));
  const modelId = useMemo(() => {
    if (dismissed) return null;
    const candidate = unlocatedModel({ models, siteContextModels, georefMutations, loading });
    if (!candidate) return null;
    const preferred = [activeModelId, selectedModelId].find(
      id => id !== null && models.has(id) && !siteContextModels.has(id),
    );
    return preferred && models.get(preferred)?.ifcDataStore ? preferred : candidate;
  }, [dismissed, models, siteContextModels, georefMutations, loading, activeModelId, selectedModelId]);
  if (!modelId || busyElsewhere || !canPlace) return null;

  const dismiss = () => {
    dismissedInMemory = !safeStorageSet(DISMISSED_KEY, '1', 'sessionStorage');
    setDismissed(true);
  };
  return (
    <section
      aria-label={t('siteContext.noLocation.title')} data-testid="missing-location-notice"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1 text-xs text-muted-foreground"
    >
      <MapPin className="h-3.5 w-3.5 shrink-0" />
      <output className="min-w-0 flex-1">{t('siteContext.noLocation.text')}</output>
      <Button type="button" size="sm" variant="outline" className="h-6 shrink-0 px-2 text-2xs" onClick={() => {
        dismiss();
        openGeorefSection(modelId, 'addGeoref');
      }}>
        {t('siteContext.noLocation.add')}
      </Button>
      <IconButton label={t('siteContext.noLocation.dismiss')} className="h-6 w-6 shrink-0" onClick={dismiss}>
        <X className="h-3.5 w-3.5" />
      </IconButton>
    </section>
  );
}
