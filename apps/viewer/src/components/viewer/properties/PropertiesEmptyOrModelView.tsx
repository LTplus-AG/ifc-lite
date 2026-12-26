/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MousePointer2 } from 'lucide-react';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { EmptyState } from '@/components/ui/empty-state';
import type { FederatedModel } from '@/store/types';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { ModelMetadataPanel } from './ModelMetadataPanel';

/** Fallback panel when a model or no single entity is selected: model metadata or empty state. */
export function PropertiesEmptyOrModelView({
  models,
  selectedModelId,
  ifcDataStore,
  geometryResult,
}: {
  models: Map<string, FederatedModel>;
  selectedModelId?: string | null;
  ifcDataStore: IfcDataStore | null | undefined;
  geometryResult: GeometryResult | null | undefined;
}) {
  const { t } = useTranslation();
  const context = useViewerStore(s => s.siteContextModels);
  const projects = [...models.values()].filter(model => models.size === 1 || !context.has(model.id));
  const metadataModel = (selectedModelId ? models.get(selectedModelId) : undefined)
    ?? (projects.length === 1 ? projects[0] : undefined);
  if (metadataModel) {
    return <ModelMetadataPanel key={metadataModel.id} model={metadataModel} />;
  }
  if (ifcDataStore && models.size === 0 && geometryResult) {
    const legacyModel: FederatedModel = {
      id: '__legacy__',
      name: 'Model',
      ifcDataStore: ifcDataStore as IfcDataStore,
      geometryResult,
      visible: true,
      collapsed: false,
      schemaVersion: ((ifcDataStore as IfcDataStore).schemaVersion ?? 'IFC4') as FederatedModel['schemaVersion'],
      loadedAt: Date.now(),
      fileSize: (ifcDataStore as IfcDataStore).fileSize ?? 0,
      idOffset: 0,
      maxExpressId: (ifcDataStore as IfcDataStore).entityCount ?? 0,
    };
    return <ModelMetadataPanel key={legacyModel.id} model={legacyModel} />;
  }
  return (
    <div className="h-full flex flex-col border-l-2 border-border bg-muted">
      <div className="p-3 border-b-2 border-border bg-card">
        <h2 className="font-bold uppercase tracking-wider text-xs text-foreground">{t('properties.panel.title')}</h2>
      </div>
      <EmptyState
        className="flex-1 bg-card"
        icon={<MousePointer2 className="size-8" />}
        title={t('properties.panel.emptyTitle')}
        description={models.size > 1 ? t('properties.panel.emptyHintMultiModel') : t('properties.panel.emptyHintSingleModel')}
      />
    </div>
  );
}
