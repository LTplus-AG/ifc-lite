/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { coverageReason } from './quantity-coverage';
import { Suspense } from 'react';
import { Building2, Calculator, FileText, Layers, Tag } from 'lucide-react';
import { projectUnitSiScale, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useTranslation } from '@/i18n';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { selectedParametricScene } from '@/lib/param-panel/selected-scene.js';
import type { EntityRef, FederatedModel } from '@/store/types';
import type { createQueryAdapter } from '@/sdk/adapters/query-adapter';
import { EditToolbar } from '../PropertyEditor';
import { GeometryEditCard } from '../GeometryEditCard';
import { PropertySetCard } from './PropertySetCard';
import { FloodExposureCard } from './FloodExposureCard';
import { EditedQuantitiesSwitch, QuantitySetCard } from './QuantitySetCard';
import { SweptDiskInspection } from './SweptDiskInspection';
import { ExtrusionInspection } from './ExtrusionInspection';
import { ClassificationCard } from './ClassificationCard';
import { MaterialCard } from './MaterialCard';
import { ScheduleCard } from './ScheduleCard';
import { DocumentCard } from './DocumentCard';
import { RelationshipsCard } from './RelationshipsCard';
import { BsddCard } from './BsddCard';
import { relationshipPopulationUnavailable } from './effective-relationship-availability';
import { AssociationAttributeSearchCard, type findAssociationAttributes } from './associationAttributeSearch';
import { associationDisclosureId } from './associationDisclosureId';
import type { filterMaterialPropertyGroups } from './propertySearch';
import { InspectorGroupLabel } from './inspector-ui';
import type { PropertySet, QuantitySet } from './encodingUtils';
import type { useSelectedEntityData } from './useSelectedEntityData';

// Loaded on demand so heavy cards stay out of the entry chunk (#9668).
const StructuralCard = lazyChunk(() => import('./StructuralCard').then((m) => ({ default: m.StructuralCard })));
const TaskEditCard = lazyChunk(() => import('./TaskEditCard').then((m) => ({ default: m.TaskEditCard })));
const ParamPanel = lazyChunk(() => import('../param-panel/ParamPanel').then((m) => ({ default: m.ParamPanel })));
const RawStepCard = lazyChunk(() => import('./RawStepCard').then((m) => ({ default: m.RawStepCard })));

export interface PropertiesTabsContentProps {
  bsdd: boolean;
  propertiesActiveTab: 'properties' | 'quantities' | 'bsdd' | 'raw-step';
  setPropertiesActiveTab: (tab: 'properties' | 'quantities' | 'bsdd' | 'raw-step') => void;
  selectedEntity: EntityRef | null;
  models: ReadonlyMap<string, FederatedModel>;
  entityType: string;
  activeDataStore: IfcDataStore | null | undefined;
  mutationViews: Map<string, MutablePropertyView>;
  overlayAwareQuery: ReturnType<typeof createQueryAdapter>;
  editMode: boolean;
  geometryEditMode: boolean;
  focusedPropKey: string | null;
  findQuery: string;
  unitDisplayOverrides: Parameters<typeof PropertySetCard>[0]['unitDisplayOverrides'];
  data: ReturnType<typeof useSelectedEntityData>;
  foundOccurrence: PropertySet[];
  foundInherited: PropertySet[];
  foundQuantities: QuantitySet[];
  foundInheritedQuantities: QuantitySet[];
  foundMaterialProperties: ReturnType<typeof filterMaterialPropertyGroups>;
  foundAssociations: ReturnType<typeof findAssociationAttributes>;
  hasAssociationHits: boolean;
  visibleClassificationCount: number;
  visibleMaterialCount: number;
  visibleDocumentCount: number;
  onSelectRelatedEntity: (expressId: number) => void;
  onIsolateGroupMembers: (groupId: number) => void;
}

/** Tabbed inspector body (Properties, Quantities, bSDD, Raw STEP) for a selected entity. */
export function PropertiesTabsContent(props: PropertiesTabsContentProps) {
  const {
    bsdd, propertiesActiveTab, setPropertiesActiveTab, selectedEntity, entityType, activeDataStore,
    mutationViews, overlayAwareQuery, editMode, geometryEditMode, focusedPropKey, findQuery,
    unitDisplayOverrides, data, foundOccurrence, foundInherited, foundQuantities, foundInheritedQuantities,
    foundMaterialProperties, foundAssociations, hasAssociationHits, visibleClassificationCount,
    visibleMaterialCount, visibleDocumentCount, onSelectRelatedEntity, onIsolateGroupMembers,
  } = props;
  const { t } = useTranslation();
  const parametric = selectedParametricScene(selectedEntity, props.models, activeDataStore);
  const unitsAvailable = data.quantityUnitContext.status !== 'unavailable';
  // Quantities in such a unit are shown without one, and the app writes none in it (#14926).
  const unitUnresolved = unitsAvailable && ['LENGTHUNIT', 'AREAUNIT', 'VOLUMEUNIT'].some((type) => Number.isNaN(projectUnitSiScale(data.projectUnits, type)));

  return (
    <Tabs
      value={propertiesActiveTab === 'bsdd' && !bsdd ? 'properties' : propertiesActiveTab}
      onValueChange={(v) => setPropertiesActiveTab(v as 'properties' | 'quantities' | 'bsdd' | 'raw-step')}
      className="flex-1 flex flex-col overflow-hidden"
    >
      <TabsList className="properties-tabs-list w-full shrink-0">
        <TabsTrigger value="properties" title={t('properties.panel.tab.properties')} className="properties-tab-trigger flex-1 min-w-0 text-xs">
          <FileText className="h-3 w-3 shrink-0 panel-compact-icon" />
          <span className="panel-compact-text">{t('properties.panel.tab.properties')}</span>
        </TabsTrigger>
        <TabsTrigger value="quantities" title={t('properties.panel.tab.quantities')} className="properties-tab-trigger flex-1 min-w-0 text-xs">
          <Calculator className="h-3 w-3 shrink-0 panel-compact-icon" />
          <span className="panel-compact-text">{t('properties.panel.tab.quantities')}</span>
        </TabsTrigger>
        {bsdd && (
          <TabsTrigger value="bsdd" title={t('properties.panel.tab.bsdd')} className="properties-tab-trigger flex-1 min-w-0 text-xs">
            <Tag className="h-3 w-3 shrink-0 panel-compact-icon" />
            <span className="panel-compact-text">{t('properties.panel.tab.bsdd')}</span>
          </TabsTrigger>
        )}
        <TabsTrigger value="raw-step" title={t('properties.panel.tab.rawStepTitle')} className="properties-tab-trigger raw-step-tab-trigger shrink-0 grow-0 px-2 font-mono">
          <span aria-hidden className="text-2xs leading-none tracking-tight">&lt;/&gt;</span>
          <span className="sr-only">{t('properties.panel.tab.rawStepLabel')}</span>
        </TabsTrigger>
      </TabsList>

      <ScrollArea className="flex-1 bg-background">
        <TabsContent value="properties" className="m-0 p-0 overflow-hidden">
          {data.singleSelectedTaskGlobalId && (
            <div className="border-b border-border p-2">
              <ChunkErrorBoundary label="Task editor">
                <Suspense fallback={null}><TaskEditCard key={data.singleSelectedTaskGlobalId} taskGlobalId={data.singleSelectedTaskGlobalId} /></Suspense>
              </ChunkErrorBoundary>
            </div>
          )}
          {editMode && selectedEntity && (
            <div className="space-y-2 border-b border-border p-2">
              {geometryEditMode && (
                <GeometryEditCard modelId={selectedEntity.modelId} entityId={selectedEntity.expressId} entityLabel={entityType ? `${entityType} #${selectedEntity.expressId}` : `#${selectedEntity.expressId}`} />
              )}
              <EditToolbar modelId={selectedEntity.modelId} entityId={selectedEntity.expressId} entityType={entityType} existingPsets={data.mergedProperties.map((p) => p.name)} existingQtos={data.quantities.map((q) => q.name)} schemaVersion={activeDataStore?.schemaVersion} inheritedFrom={data.inheritedFrom} />
            </div>
          )}
          {!findQuery && selectedEntity && parametric && (
            <ChunkErrorBoundary label="Parameter panel">
              <Suspense fallback={null}><ParamPanel modelId={selectedEntity.modelId} expressId={selectedEntity.expressId} scene={parametric} /></Suspense>
            </ChunkErrorBoundary>
          )}
          {selectedEntity && <FloodExposureCard modelId={selectedEntity.modelId} expressId={selectedEntity.expressId} projectUnits={data.projectUnits} projectUnitsAvailable={unitsAvailable} />}
          {foundOccurrence.length === 0 && foundInherited.length === 0 && foundMaterialProperties.length === 0
            && (findQuery ? !hasAssociationHits : (data.classifications.length === 0 && data.materialInfos.length === 0
              && data.materialProperties.length === 0 && data.documents.length === 0 && !data.documentData.membershipUnavailable
              && !data.entityRelationships && !data.hasScheduleForSelection && !data.hasStructuralForSelection)) ? (
            findQuery ? null : <p className="text-sm text-muted-foreground text-center py-8 font-mono">{t('properties.panel.noPropertySets')}</p>
          ) : (
            <div className="flex w-full flex-col overflow-hidden">
              {foundOccurrence.length > 0 && (
                <>
                  {(data.isTypeEntity || (data.typeProperties && data.typeProperties.psets.length > 0)) && (
                    <InspectorGroupLabel icon={data.isTypeEntity ? <Building2 className="h-3 w-3 shrink-0" /> : undefined}>
                      {data.isTypeEntity ? t('properties.panel.typePropertiesHeading') : t('properties.panel.occurrencePropertiesHeading')}
                    </InspectorGroupLabel>
                  )}
                  {foundOccurrence.map((pset: PropertySet, index: number) => (
                    <PropertySetCard key={`occ-${pset.name}-${index}`} pset={pset} modelId={selectedEntity?.modelId} entityId={selectedEntity?.expressId} enableEditing={editMode} isTypeProperty={data.isTypeEntity} typeEditScope={data.isTypeEntity ? data.typeEditImpact ?? undefined : undefined} focusedPropKey={focusedPropKey} searchQuery={findQuery} sectionScope="occurrence" projectUnits={data.projectUnits} projectUnitsAvailable={unitsAvailable} unitDisplayOverrides={unitDisplayOverrides} />
                  ))}
                </>
              )}
              {foundInherited.length > 0 && data.typeProperties && (
                <>
                  <InspectorGroupLabel icon={<Building2 className="h-3 w-3 shrink-0" />} title={t('properties.panel.typePropertiesGroupHeading', { typeName: data.typeProperties.typeName })}>
                    {t('properties.panel.typePropertiesGroupHeading', { typeName: data.typeProperties.typeName })}
                  </InspectorGroupLabel>
                  {foundInherited.map((pset: PropertySet, index: number) => (
                    <PropertySetCard key={`type-${pset.name}-${index}`} pset={pset} modelId={selectedEntity?.modelId} entityId={data.typeProperties!.typeId} enableEditing={editMode} isTypeProperty typeEditScope={data.typeEditImpact?.mode === 'inherited' ? data.typeEditImpact : undefined} focusedPropKey={focusedPropKey} searchQuery={findQuery} sectionScope="inherited" projectUnits={data.projectUnits} projectUnitsAvailable={unitsAvailable} unitDisplayOverrides={unitDisplayOverrides} />
                  ))}
                </>
              )}
              {visibleClassificationCount > 0 && (findQuery
                ? foundAssociations.classifications.map((card, i) => <AssociationAttributeSearchCard key={`class-${i}`} card={card} query={findQuery} />)
                : data.classifications.map((classification, i) => <ClassificationCard key={`class-${i}`} classification={classification} sectionId={associationDisclosureId('classification', classification, data.classifications, i)} />))}
              {visibleMaterialCount > 0 && (findQuery
                ? foundAssociations.materials.map((card, i) => <AssociationAttributeSearchCard key={`mat-${i}`} card={card} query={findQuery} />)
                : data.materialInfos.map((info, i) => <MaterialCard key={i} material={info} sectionId={associationDisclosureId('material', info, data.materialInfos, i)} />))}
              {foundMaterialProperties.length > 0 && foundMaterialProperties.map((group) => (
                <div key={`matpset-${group.materialId}`}>
                  <InspectorGroupLabel icon={<Layers className="h-3 w-3 shrink-0" />}>
                    {t('properties.panel.materialPropertiesGroupHeading', { materialName: group.materialName })}
                  </InspectorGroupLabel>
                  {group.psets.map((pset, index) => (
                    <PropertySetCard key={`matpset-${group.materialId}-${pset.name}-${index}`} pset={pset} searchQuery={findQuery} sectionScope={`material:${group.materialId}`} projectUnits={data.projectUnits} projectUnitsAvailable={unitsAvailable} unitDisplayOverrides={unitDisplayOverrides} />
                  ))}
                </div>
              ))}
              {(visibleDocumentCount > 0 || (!findQuery && data.documentData.membershipUnavailable)) && (
                <>
                  {!findQuery && data.documentData.membershipUnavailable && <output className="block px-3 py-1.5 text-xs text-status-warn">{t('properties.document.membershipUnavailable')}</output>}
                  {findQuery
                    ? foundAssociations.documents.map((card, i) => <AssociationAttributeSearchCard key={`doc-${i}`} card={card} query={findQuery} />)
                    : data.documents.map((doc, i) => <DocumentCard key={`doc-${i}`} document={doc} sectionId={associationDisclosureId('document', doc, data.documents, i)} />)}
                </>
              )}
              {!findQuery && data.entityRelationships && (
                <RelationshipsCard relationships={data.entityRelationships} populationUnavailable={relationshipPopulationUnavailable(activeDataStore as IfcDataStore | null, selectedEntity ? mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId) : null)} onSelectEntity={onSelectRelatedEntity} onIsolateGroupMembers={onIsolateGroupMembers} />
              )}
              {!findQuery && selectedEntity && data.scheduleData && data.hasScheduleForSelection && (
                <ScheduleCard scheduleData={data.scheduleData} selectedExpressId={selectedEntity.expressId} selectedGlobalId={data.selectedEntityGlobalId} isGenerated={data.scheduleIsGenerated} />
              )}
              {!findQuery && selectedEntity && data.structuralData && data.hasStructuralForSelection && (
                <ChunkErrorBoundary key={`${selectedEntity.modelId}:${selectedEntity.expressId}`} label="Structural Analysis card">
                  <Suspense fallback={null}>
                    <StructuralCard structuralData={data.structuralData} sourceUnavailable={!activeDataStore?.source?.length} selectedExpressId={selectedEntity.expressId} selectedGlobalId={data.selectedEntityGlobalId} describeEntity={(expressId) => overlayAwareQuery.entityData({ modelId: selectedEntity.modelId, expressId })} onSelectEntity={onSelectRelatedEntity} schemaVersion={activeDataStore?.schemaVersion} projectUnits={data.quantityUnitContext.value} unitDisplayOverrides={unitDisplayOverrides} />
                  </Suspense>
                </ChunkErrorBoundary>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="quantities" className="m-0 p-0 overflow-hidden">
          {data.occurrenceQuantities.status === 'unavailable' ? <output className="block px-3 py-2 text-xs text-muted-foreground">{t('properties.panel.occurrenceUnavailable', { reason: data.occurrenceQuantities.reason ?? '' })}</output> : null}
          <div className="p-2 empty:hidden"><SweptDiskInspection enabled={propertiesActiveTab === 'quantities'} /></div>
          <EditedQuantitiesSwitch entity={selectedEntity} />
          <div className="p-2 empty:hidden"><ExtrusionInspection enabled={propertiesActiveTab === 'quantities'} /></div>
          {!unitsAvailable || unitUnresolved ? <output className="block px-3 py-2 text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.quantityUnitsUnavailable', { reason: unitUnresolved ? t('zonesPanel.volumeBreakdown.reason.projectUnitUnresolved') : coverageReason(t, data.quantityUnitContext) })}</output> : null}
          {data.inheritedTypeQuantities.status === 'unavailable' ? <output className="block px-3 py-2 text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.inheritedUnavailable', { reason: coverageReason(t, data.inheritedTypeQuantities) })}</output> : null}
          {foundQuantities.length + foundInheritedQuantities.length === 0 ? (
            findQuery || data.occurrenceQuantities.status === 'unavailable' || data.inheritedTypeQuantities.status === 'unavailable' ? null : <p className="text-sm text-muted-foreground text-center py-8">{t('properties.panel.noQuantities')}</p>
          ) : (
            <div className="flex w-full flex-col overflow-hidden">
              {[
                { scope: 'occurrence', sets: foundQuantities, heading: 'properties.panel.occurrenceQuantitiesHeading' as const },
                { scope: 'type', sets: foundInheritedQuantities, heading: 'properties.panel.typeQuantitiesHeading' as const },
              ].map(({ scope, sets, heading }) => (sets.length > 0 ? (
                <section key={scope} aria-label={t(heading)}>
                  <InspectorGroupLabel as="h3">{t(heading)}</InspectorGroupLabel>
                  {sets.map((qset: QuantitySet, index: number) => (
                    <QuantitySetCard key={`${scope}-${qset.name}-${index}`} qset={qset} projectUnits={data.projectUnits} projectUnitsAvailable={unitsAvailable} unitDisplayOverrides={unitDisplayOverrides} searchQuery={findQuery} entity={scope === 'occurrence' ? selectedEntity : null} />
                  ))}
                </section>
              ) : null))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="bsdd" className="m-0 p-3 overflow-hidden">
          {selectedEntity && (
            <BsddCard entityType={entityType} modelId={selectedEntity.modelId} entityId={selectedEntity.expressId} existingPsets={data.mergedProperties.map((p) => p.name)} existingProps={data.existingProps} existingQsets={data.quantities.map((q) => q.name)} existingQuants={data.existingQuants} existingAttributes={data.existingAttributeNames} inheritedFrom={data.inheritedFrom} />
          )}
        </TabsContent>

        <TabsContent value="raw-step" className="m-0 p-3 overflow-hidden">
          {selectedEntity ? (
            <ChunkErrorBoundary label="Raw STEP inspector">
              <Suspense fallback={null}>
                <RawStepCard modelId={selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId} entityId={selectedEntity.expressId} entityType={entityType} dataStore={activeDataStore ?? null} enableEditing={editMode} />
              </Suspense>
            </ChunkErrorBoundary>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-8">{t('properties.panel.selectEntityForRawStep')}</p>
          )}
        </TabsContent>
      </ScrollArea>
    </Tabs>
  );
}
