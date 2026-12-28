/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import {
  canHideContextBuilding, hiddenContextBuildingCount, hideContextBuilding, restoreContextBuildings,
} from '@/lib/site-context/building-visibility';
import { useViewerStore } from '@/store';

export function HideContextBuilding({ modelId, expressId }: { modelId: string; expressId: number }) {
  const { t } = useTranslation();
  const canHide = useViewerStore(state => canHideContextBuilding(state, modelId, expressId));
  if (!canHide) return null;
  return (
    <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs"
      onClick={() => hideContextBuilding(modelId, expressId)}>
      <EyeOff className="h-3 w-3" />{t('siteContext.worldwide.hideContextBuilding')}
    </Button>
  );
}

export function RestoreContextBuildings({ modelId, className = '' }: { modelId: string; className?: string }) {
  const { t } = useTranslation();
  const hidden = useViewerStore(state => hiddenContextBuildingCount(state, modelId));
  if (!hidden) return null;
  return (
    <Button type="button" size="sm" variant="outline" className={`h-6 px-2 text-xs ${className}`}
      onClick={() => restoreContextBuildings(modelId)}>
      <Eye className="h-3 w-3" />{t('siteContext.worldwide.restoreContextBuildings', { count: hidden })}
    </Button>
  );
}
