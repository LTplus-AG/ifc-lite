/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { Layers, FileText, Calculator, Tag, ChevronDown } from 'lucide-react';
import { IfcQuery } from '@ifc-lite/query';
import { ProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useViewerStore } from '@/store';
import type { EntityRef, FederatedModel } from '@/store/types';
import { useTranslation } from '@/i18n';
import { getEffectiveGeoreference } from '@/lib/geo/effective-georef';
import { displayStoreyElevationMeters } from '@/lib/geo/storey-elevation';
import { ModelBadge } from '../ModelBadge';
import { AssistantAction } from '../assistant/AssistantAction';
import { PropertySetCard } from './PropertySetCard';
import { QuantitySetCard } from './QuantitySetCard';
import { UnitDisplayControl } from './UnitDisplayControl';
import { ContentsTriangleCountRow } from './TriangleCountRow';
import { PersistentCollapsible } from './PersistentCollapsible';
import { CopyValueButton } from './CopyValueButton';
import { useCurrentProjectUnits } from './useCurrentProjectUnits';
import type { PropertySet, QuantitySet } from './encodingUtils';
import { DISCLOSURE_CHEVRON_CLASSES, MULTI_SELECTION_SECTION_CLASSES, MULTI_SELECTION_TRIGGER_CLASSES } from './inspector-ui';

/** Multi-entity panel for unified storeys — shows data from multiple entities stacked. */
export function MultiEntityPanel({
  entities,
  models,
  ifcDataStore,
}: {
  entities: EntityRef[];
  models: Map<string, FederatedModel>;
  ifcDataStore: IfcDataStore | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col bg-background">
      <div className="px-3 py-1.5 border-b border-border">
        <div className="flex items-center gap-2">
          <Layers className="h-3.5 w-3.5 text-muted-foreground" />
          <h2 className="text-row font-semibold text-foreground">
            {t('properties.panel.multiEntity.heading')}
          </h2>
          <span className="text-2xs tabular-nums text-muted-foreground">
            {t('properties.panel.multiEntity.modelCount', { count: entities.length })}
          </span>
          <div className="ml-auto flex items-center gap-1"><AssistantAction /><UnitDisplayControl /></div>
        </div>
      </div>
      {/* One total for the whole selection: a unified storey spans models (#14563). */}
      <div className="border-b border-border"><ContentsTriangleCountRow refs={entities} /></div>

      <ScrollArea className="flex-1">
        <div className="divide-y divide-border">
          {entities.map((entityRef) => (
            <EntityDataSection
              key={`${entityRef.modelId}-${entityRef.expressId}`}
              entityRef={entityRef}
              models={models}
              ifcDataStore={ifcDataStore}
              showModelName={true}
            />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

function EntityDataSection({
  entityRef,
  models,
  ifcDataStore,
  showModelName,
}: {
  entityRef: EntityRef;
  models: Map<string, FederatedModel>;
  ifcDataStore: IfcDataStore | null;
  showModelName: boolean;
}) {
  const { t } = useTranslation();
  const { dataStore, model } = useMemo(() => {
    if (entityRef.modelId !== 'legacy') {
      const m = models.get(entityRef.modelId);
      if (m) return { dataStore: m.ifcDataStore, model: m };
    }
    return { dataStore: ifcDataStore, model: null };
  }, [entityRef.modelId, models, ifcDataStore]);

  const query = useMemo(() => (dataStore ? new IfcQuery(dataStore) : null), [dataStore]);
  const entityNode = useMemo(() => (query ? query.entity(entityRef.expressId) : null), [query, entityRef.expressId]);

  const headerMutationViews = useViewerStore((s) => s.mutationViews);
  const headerMutationVersion = useViewerStore((s) => s.mutationVersion);
  const displayType = useMemo(() => {
    const mid = entityRef.modelId === 'legacy' ? '__legacy__' : entityRef.modelId;
    const pending = headerMutationViews.get(mid)?.getEntityTypeMutation?.(entityRef.expressId)?.newType;
    return pending ?? entityNode?.type ?? '';
    // Re-evaluate overlay retype mutations when mutationVersion bumps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headerMutationViews, headerMutationVersion, entityRef.modelId, entityRef.expressId, entityNode]);

  const properties: PropertySet[] = useMemo(() => {
    if (!entityNode) return [];
    return entityNode.properties().map((pset) => ({
      name: pset.name,
      properties: pset.properties.map((p) => ({ name: p.name, value: p.value, dataType: p.dataType })),
    }));
  }, [entityNode]);

  const quantities: QuantitySet[] = useMemo(() => (entityNode ? entityNode.quantities() : []), [entityNode]);

  const quantityUnitContext = useCurrentProjectUnits(dataStore as IfcDataStore | null, headerMutationViews.get(entityRef.modelId === 'legacy' ? '__legacy__' : entityRef.modelId), entityRef.expressId);
  const projectUnits = quantityUnitContext.value ?? ProjectUnits.empty();
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const attributes = useMemo(() => (entityNode ? entityNode.allAttributes() : []), [entityNode]);

  const elevationInfo = useMemo(() => {
    if (!dataStore?.spatialHierarchy) return null;
    const elevation = dataStore.spatialHierarchy.storeyElevations.get(entityRef.expressId);
    if (elevation === undefined) return null;
    const modelId = entityRef.modelId === 'legacy' ? '__legacy__' : entityRef.modelId;
    const effectiveGeoref = getEffectiveGeoreference(dataStore, model?.geometryResult?.coordinateInfo, georefMutations.get(modelId));
    return displayStoreyElevationMeters(elevation, effectiveGeoref, dataStore, entityRef.expressId);
    // Recompute display elevation when georeference mutations update mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataStore, entityRef.modelId, entityRef.expressId, model, georefMutations, mutationVersion]);

  if (!entityNode) return <div className="p-4 text-center text-muted-foreground text-sm">{t('properties.panel.multiEntity.loadFailed')}</div>;

  return (
    <div className="bg-card">
      <div className="p-3 bg-muted space-y-2">
        {showModelName && model && <ModelBadge modelId={model.id} className="gap-2 text-2xs max-w-full" />}
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-muted-foreground" />
          <div className="flex-1 min-w-0">
            <h3 className="font-bold text-sm truncate text-foreground">{entityNode.name || `${displayType} #${entityRef.expressId}`}</h3>
            <p className="text-xs font-mono text-muted-foreground">{displayType}</p>
          </div>
          {elevationInfo !== null && (
            <span className="text-2xs font-mono bg-muted px-1.5 py-0.5 border border-border text-foreground">
              {t('properties.panel.multiEntity.elevationMeters', { sign: elevationInfo >= 0 ? '+' : '', value: elevationInfo.toFixed(2) })}
            </span>
          )}
        </div>
      </div>

      {attributes.length > 0 && (
        <PersistentCollapsible id="multi-attributes" className={MULTI_SELECTION_SECTION_CLASSES}>
          <CollapsibleTrigger className={MULTI_SELECTION_TRIGGER_CLASSES}>
            <Tag className="h-3 w-3 text-muted-foreground" />
            <span className="font-medium">{t('properties.panel.multiEntity.attributesHeading')}</span>
            <span className="text-2xs text-muted-foreground ml-auto">{attributes.length}</span>
            <ChevronDown className={DISCLOSURE_CHEVRON_CLASSES} aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="divide-y divide-border border-t border-border">
              {attributes.map((attr) => (
                <div key={attr.name} className="group/copyrow grid grid-cols-[minmax(60px,1fr)_minmax(0,2fr)] gap-2 px-3 py-1.5 text-xs">
                  <span className="text-muted-foreground truncate" title={attr.name}>{attr.name}</span>
                  <div className="flex items-center gap-1 min-w-0">
                    <div className="flex-1 overflow-x-auto scrollbar-thin min-w-0">
                      <span className="font-medium whitespace-nowrap">{attr.value}</span>
                    </div>
                    <CopyValueButton name={attr.name} value={String(attr.value)} />
                  </div>
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </PersistentCollapsible>
      )}

      {properties.length > 0 && (
        <PersistentCollapsible id="multi-properties" className={MULTI_SELECTION_SECTION_CLASSES}>
          <CollapsibleTrigger className={MULTI_SELECTION_TRIGGER_CLASSES}>
            <FileText className="h-3 w-3 text-muted-foreground" />
            <span className="font-medium">{t('properties.panel.multiEntity.propertiesHeading')}</span>
            <span className="text-2xs text-muted-foreground ml-auto">{t('properties.panel.multiEntity.propertySetsCount', { count: properties.length })}</span>
            <ChevronDown className={DISCLOSURE_CHEVRON_CLASSES} aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="p-2 pt-0 space-y-2">
              {properties.map((pset, index) => (
                <PropertySetCard key={`${pset.name}-${index}`} pset={pset} projectUnits={projectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'} unitDisplayOverrides={unitDisplayOverrides} />
              ))}
            </div>
          </CollapsibleContent>
        </PersistentCollapsible>
      )}

      {quantities.length > 0 && (
        <PersistentCollapsible id="multi-quantities" className={MULTI_SELECTION_SECTION_CLASSES}>
          <CollapsibleTrigger className={MULTI_SELECTION_TRIGGER_CLASSES}>
            <Calculator className="h-3 w-3 text-muted-foreground" />
            <span className="font-medium">{t('properties.panel.multiEntity.quantitiesHeading')}</span>
            <span className="text-2xs text-muted-foreground ml-auto">{t('properties.panel.multiEntity.quantitySetsCount', { count: quantities.length })}</span>
            <ChevronDown className={DISCLOSURE_CHEVRON_CLASSES} aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="p-2 pt-0 space-y-2">
              {quantityUnitContext.status === 'unavailable' ? (
                <output className="block text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.quantityUnitsUnavailable', { reason: quantityUnitContext.reason ?? 'unverified current data' })}</output>
              ) : null}
              {quantities.map((qset, index) => (
                <QuantitySetCard key={`${qset.name}-${index}`} qset={qset} projectUnits={projectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'} unitDisplayOverrides={unitDisplayOverrides} />
              ))}
            </div>
          </CollapsibleContent>
        </PersistentCollapsible>
      )}
    </div>
  );
}
