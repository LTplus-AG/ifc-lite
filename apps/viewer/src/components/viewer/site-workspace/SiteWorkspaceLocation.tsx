/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { isFeatureEnabled } from '@/lib/features';
import { getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import { GeoreferencingPanel } from '@/components/viewer/properties/GeoreferencingPanel';
import { useTranslation } from '@/i18n';

export function SiteWorkspaceLocation({ modelId }: { modelId: string | null }) {
  const { t } = useTranslation();
  const model = useViewerStore((state) => modelId ? state.models.get(modelId) : undefined);
  const dataStore = model?.ifcDataStore;
  const georef = useMemo(() => {
    if (!dataStore) return null;
    const info = extractGeoreferencingOnDemand(dataStore as IfcDataStore);
    return info?.hasGeoreference ? info : null;
  }, [dataStore]);
  const lengthUnitScale = useMemo(() => (dataStore ? getIfcLengthUnitScale(dataStore) : undefined), [dataStore]);
  const editable = isFeatureEnabled('edit.placement') && isFeatureEnabled('edit.model');

  if (!model) return <p className="p-3 text-xs text-muted-foreground">{t('siteContext.command.noModel')}</p>;

  return (
    <div className="p-1">
      {/* A place picked but not yet applied belongs to this model alone. */}
      <GeoreferencingPanel
        key={model.id}
        georef={georef}
        modelId={modelId ?? undefined}
        enableEditing={editable}
        schemaVersion={model?.schemaVersion}
        coordinateInfo={model?.geometryResult?.coordinateInfo}
        geometryResult={model?.geometryResult}
        lengthUnitScale={lengthUnitScale}
        storeyElevations={dataStore?.spatialHierarchy?.storeyElevations}
        showSurroundings={false}
      />
    </div>
  );
}
