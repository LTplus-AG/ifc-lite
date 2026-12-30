/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hasUnboundedOmittedPredefinedSets, unboundedGapNotice, useUnboundedEntityHydration } from '@/lib/unbounded/use-unbounded-hydration';
import { useMemo, useState, useCallback, useEffect } from 'react';
import { usePendingPropertyFocus } from './properties/usePendingPropertyFocus';
import { useTranslation } from '@/i18n';
import { ModelBadge } from './ModelBadge';
import { useViewerStore } from '@/store';
import { revealUnderStructuralMode } from '@/lib/visibility/structural-view';
import { mutationDenialKey } from '@/store/mutation-permission';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { useSelectAssembly } from './properties/useSelectAssembly';
import { toGlobalIdFromModels } from '@/store/globalId';
import { useIfc } from '@/hooks/useIfc';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { IfcQuery } from '@ifc-lite/query';
import { useInspectTiming } from './properties/useInspectTiming';
import { useLandXmlSourceInspector } from './properties/useLandXmlSourceInspector';
import { MaterialTotalsPanel } from './properties/MaterialTotalsPanel';
import { SpatialLocationBadge } from './properties/SpatialLocationBadge';
import { PresentationLayersSection } from './properties/PresentationLayersSection';
import { HideContextBuilding } from './site-context/ContextBuildingVisibility';
import { AssemblyBadge } from './properties/AssemblyBadge';
import { isFeatureEnabled } from '@/lib/features';
import { TriangleCountRow } from './properties/TriangleCountRow';
import { EntityHeader, EntityHeaderDetails } from './properties/EntityHeader';
import { EntityPositionSection } from './properties/EntityPositionSection';
import { createQueryAdapter } from '@/sdk/adapters/query-adapter';
import { groupMembersForRef } from './properties/merge-relationship-data';
import { filterMaterialPropertyGroups, filterPropertySets, filterQuantitySets, matchesPropertySearch, searchTabForHits } from './properties/propertySearch';
import { PropertyFindBox } from './properties/PropertyFindBox';
import { findAssociationAttributes } from './properties/associationAttributeSearch';
import { SelectionSummaryPanel } from './properties/SelectionSummaryPanel';
import { MultiEntityPanel } from './properties/MultiEntityPanel';
import { useEntitySpatialAndCoords } from './properties/useEntitySpatialAndCoords';
import { PropertiesEmptyOrModelView, PropertiesOverviewSections } from './properties/PropertiesOverviewSections';
import { useSelectedEntityData } from './properties/useSelectedEntityData';
import { filterPostalAddress, isAddressReference } from './properties/postalAddress';
import { PropertiesScrollLayout } from './properties/PropertiesScrollLayout';
import { PropertiesTabsContent } from './properties/PropertiesTabsContent';

export function PropertiesPanel() {
  const { t, locale } = useTranslation();
  // Display-unit converter overrides (issue #1573 proposal 2) — read once
  // here and threaded to every PropertySetCard/QuantitySetCard render site
  // below, plus the secondary EntityDataSection component.
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const selectedEntityId = useViewerStore((s) => s.selectedEntityId);
  const selectedEntity = useViewerStore((s) => s.selectedEntity);
  const selectedEntities = useViewerStore((s) => s.selectedEntities);
  const selectedModelId = useViewerStore((s) => s.selectedModelId);
  const cameraCallbacks = useViewerStore((s) => s.cameraCallbacks);
  // Relationship navigation: select a related entity (e.g. an IfcZone) to show
  // its attributes, or isolate a group's members in 3D (#1075).
  const setSelectedEntity = useViewerStore((s) => s.setSelectedEntity);
  const setSelectedEntityIds = useViewerStore((s) => s.setSelectedEntityIds);
  const isolateEntities = useViewerStore((s) => s.isolateEntities);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const toggleTypeVisibility = useViewerStore((s) => s.toggleTypeVisibility);
  // Issue #540: surface a small "Layers merged" badge on walls when
  // the user has the merge-layers load setting active so they
  // understand the displayed solid is the aggregated representation.
  const mergeLayersActive = useViewerStore((s) => s.mergeLayers);
  const { ifcDataStore, geometryResult, models } = useIfc();
  const query = useMemo(() => (ifcDataStore ? new IfcQuery(ifcDataStore) : null), [ifcDataStore]);
  const overlayAwareQuery = useMemo(() => createQueryAdapter(useViewerStore), []);

  // Get model-aware query based on selectedEntity
  const { modelQuery, model } = useMemo(() => {
    // If we have a selectedEntity with modelId, use that model's query
    if (selectedEntity && selectedEntity.modelId !== 'legacy') {
      const m = models.get(selectedEntity.modelId);
      if (m) {
        return {
          modelQuery: m.ifcDataStore ? new IfcQuery(m.ifcDataStore) : null,
          model: m,
        };
      }
    }
    // Fallback to legacy query
    return { modelQuery: query, model: null };
  }, [selectedEntity, models, query]);

  // Use model-aware data store
  const activeDataStore = model?.ifcDataStore ?? ifcDataStore;

  // Subscribe to mutation views and version to trigger re-render when mutations or async hydration change
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion)
    + useUnboundedEntityHydration(activeDataStore, selectedEntity?.expressId);
  const isSelectedSiteContext = useViewerStore((s) =>
    selectedEntity ? s.siteContextModels.has(selectedEntity.modelId) : false);
  // The SDK adapter shares this view with scripts and context-menu actions.
  // Site-context layers are read-only, so inspecting them must not allocate a mutation view.
  useEffect(() => {
    if (!model || !model.ifcDataStore || !selectedEntity || selectedEntity.modelId === 'legacy' || isSelectedSiteContext) return;
    getOrCreateMutationView(useViewerStore, selectedEntity.modelId);
  }, [model, selectedEntity, isSelectedSiteContext]);

  const multiSelectionCount = useViewerStore((s) => s.selectedEntitiesSet.size);
  const [find, setFind] = useState('');
  // The bSDD tab queries buildingSMART's service, a third party (`lib/features`).
  const bsdd = isFeatureEnabled('privacy.third-party');

  // Data editing is available in place, independent of the Model workspace (#9296).
  // Read reactively: a transient gate (a layer publish, #12340) clears without another change to the model.
  const editDenial = useMutationDenialReason(selectedEntity?.modelId, 'data');
  const editMode = editDenial === null;
  // Geometry and georeference placement stay in the Model workspace.
  const geometryEditMode = useViewerStore((s) => s.workspaceMode === 'model' && s.editEnabled) && editMode;
  const propertiesActiveTab = useViewerStore((s) => s.propertiesActiveTab);
  const setPropertiesActiveTab = useViewerStore((s) => s.setPropertiesActiveTab);
  const focusedPropKey = usePendingPropertyFocus(selectedEntity, propertiesActiveTab, find, setFind);

  const {
    spatialInfo,
    entityCoordinates,
    georef,
    lengthUnitScale,
    spatialContainment,
    zoneMembership,
  } = useEntitySpatialAndCoords({
    selectedEntity,
    selectedEntityId,
    activeDataStore,
    model,
    ifcDataStore,
    geometryResult,
    models,
    mutationVersion,
  });

  const data = useSelectedEntityData({
    selectedEntity, modelQuery, activeDataStore, model, ifcDataStore, mutationViews, mutationVersion, overlayAwareQuery, editMode,
  });
  const {
    entityNode, assemblyParent, overlayEntity, overlayAttr, isTypeEntity, selectedMaterialId,
    quantities, inheritedTypeQuantities, attributes, classifications, materialInfos, materialProperties,
    documents, quantityUnitContext, projectUnits, typeProperties, occurrenceProperties, inheritedTypeProperties,
  } = data;

  // Select a related entity by express id (e.g. click an IfcZone in the
  // Relationships card to inspect its Name/attributes). Resolves in the same
  // model as the currently-selected entity. Frames geometric targets; a no-op
  // frame for non-geometric ones like IfcZone (#1075). A target the structural view mode hides shows both (#10604).
  const handleSelectRelatedEntity = useCallback((expressId: number) => {
    if (!selectedEntity) return;
    const globalId = toGlobalIdFromModels(models, selectedEntity.modelId, expressId);
    setSelectedEntityIds([globalId]);
    setSelectedEntity({ modelId: selectedEntity.modelId, expressId });
    revealUnderStructuralMode(useViewerStore.getState(), selectedEntity.modelId, expressId);
    if (useViewerStore.getState().selectedEntitiesSet.size > 0) {
      useViewerStore.setState({ selectedEntitiesSet: new Set<string>() });
    }
    if (cameraCallbacks.frameSelection) window.setTimeout(() => cameraCallbacks.frameSelection?.(), 50);
  }, [selectedEntity, models, setSelectedEntity, setSelectedEntityIds, cameraCallbacks]);

  const handleSelectAssembly = useSelectAssembly();

  // Isolate + select all member objects of a group/zone (the IfcSpace /
  // IfcSpatialZone in an IfcZone — e.g. one dwelling, house number or fire
  // compartment). Members are hidden-by-default spatial elements, so flip their
  // visibility toggles on first or the isolated set would render nothing (#1075).
  //
  // A member can also be geometry-LESS: an IfcElementAssembly (or an IfcStair /
  // IfcRoof used as a container) carries no mesh of its own, its geometry hangs
  // off the IfcRelAggregates parts. The renderer matches `isolatedEntities`
  // against mesh ids directly, so isolating such a member's bare id contributes
  // nothing renderable and a group made of assemblies blanked the view -- the
  // same class #2531 fixed for framing and the class trees, and #2660 fixed for
  // the advanced filter's "Isolate in 3D". Resolve through the same Viewport
  // channel those use (`cameraCallbacks.resolveHighlightIds`, backed by
  // `expandToGeometryBearingIds`).
  const handleIsolateGroupMembers = useCallback((groupId: number) => {
    if (!selectedEntity) return;
    const members = groupMembersForRef(overlayAwareQuery.relationships,
      { modelId: selectedEntity.modelId, expressId: groupId });
    if (members.length === 0) return;
    const globalIds = members.map((m) => toGlobalIdFromModels(models, selectedEntity.modelId, m.id));
    // The members' own ids are ADDED to what the resolver returns, never
    // REPLACED by it -- the one place this departs from #2660, which isolates
    // the resolved set alone. The resolver skips the ids type visibility
    // hides (Viewport's `typeHidden`), and
    // this handler exists for zones of hidden-by-default IfcSpaces (#1075):
    // those members resolve to nothing until the toggles below flip, so
    // replacing would drop exactly the ids the feature is about. Keeping them
    // costs nothing -- `isolatedEntities` is a whitelist the renderer matches
    // mesh ids against, and an id with no mesh simply never matches.
    //
    // Both store setters take the Set of this array, so the resolver handing
    // back a member id it passed through is a harmless duplicate rather than a
    // second entry. Members ride LAST because `selectedEntityId` is the
    // ARRAY's final element (selectionSlice.ts): the primary selection stays a
    // member of the group the user clicked instead of an arbitrary aggregated
    // part -- the #1133 convention SearchModal.text's commit and
    // HierarchyPanel's group isolate already follow.
    //
    // Residual gap, documented rather than pretended closed: an assembly
    // member whose parts are THEMSELVES hidden types resolves to nothing and
    // still contributes no geometry, because the toggles below only flip for
    // the classes present among the DIRECT members. Closing it properly wants
    // a resolver that sees UNFILTERED geometry, which is Viewport plumbing
    // shared with frameSelection and the Search tab.
    const isolationIds = [
      ...(cameraCallbacks.resolveHighlightIds?.(globalIds) ?? []),
      ...globalIds,
    ];
    // Only turn a hidden class toggle on when the zone actually contains members
    // of that class — otherwise clearing isolation later would surface unrelated
    // spaces/zones the user had deliberately hidden (PR #1094 review).
    if (!typeVisibility.spaces && members.some((m) => m.type === 'IfcSpace')) {
      toggleTypeVisibility('spaces');
    }
    if (!typeVisibility.spatialZones && members.some((m) => m.type === 'IfcSpatialZone')) {
      toggleTypeVisibility('spatialZones');
    }
    isolateEntities(isolationIds);
    setSelectedEntityIds(isolationIds);
    if (cameraCallbacks.frameSelection) {
      window.setTimeout(() => cameraCallbacks.frameSelection?.(), 50);
    }
  }, [selectedEntity, overlayAwareQuery, models, typeVisibility, toggleTypeVisibility, isolateEntities, setSelectedEntityIds, cameraCallbacks]);

  // Overlay (authored) entities take precedence over parsed entityNode sentinels.
  const renderedEntityType = overlayEntity?.type ?? entityNode?.type ?? 'Unknown';
  const renderedEntityName = overlayAttr(2) ?? entityNode?.name ?? undefined;
  const renderedEntityGlobalId = overlayAttr(0) ?? entityNode?.globalId;
  const renderedSpatialInfo = spatialInfo;
  const renderedQuantitiesWithInheritedType = inheritedTypeQuantities.quantities;
  const renderedGeoref = georef;
  const renderedTypeProperties = typeProperties;
  const findQuery = find.trim();
  const foundAttributes = attributes.filter((attr) => !isAddressReference(attr) && (matchesPropertySearch(attr.name, findQuery) || matchesPropertySearch(attr.value, findQuery)));
  const foundAddress = filterPostalAddress(data.postalAddress, findQuery, t);
  const foundStructure = spatialContainment?.filter((item) => matchesPropertySearch(item.label, findQuery) || matchesPropertySearch(item.value, findQuery));
  const foundZones = zoneMembership?.filter((item) => matchesPropertySearch(item.label, findQuery) || matchesPropertySearch(item.value, findQuery));
  const foundOccurrence = filterPropertySets(occurrenceProperties, findQuery, projectUnits, unitDisplayOverrides, quantityUnitContext.status !== 'unavailable', locale);
  const foundInherited = filterPropertySets(inheritedTypeProperties, findQuery, projectUnits, unitDisplayOverrides, quantityUnitContext.status !== 'unavailable', locale);
  const foundQuantities = filterQuantitySets(quantities, findQuery, projectUnits, unitDisplayOverrides, locale, quantityUnitContext.status !== 'unavailable');
  // Own sets remain the canonical prefix; identical names do not identify ownership (#7382).
  const foundInheritedQuantities = filterQuantitySets(renderedQuantitiesWithInheritedType.slice(quantities.length), findQuery, projectUnits, unitDisplayOverrides, locale, quantityUnitContext.status !== 'unavailable');
  const foundMaterialProperties = filterMaterialPropertyGroups(materialProperties, findQuery, projectUnits, unitDisplayOverrides, quantityUnitContext.status !== 'unavailable', locale);
  const foundAssociations = findAssociationAttributes({
    classifications, materials: materialInfos, documents, query: findQuery, t, locale,
  });
  const hasAssociationHits = foundAssociations.classifications.length + foundAssociations.materials.length + foundAssociations.documents.length > 0;
  const visibleClassificationCount = findQuery ? foundAssociations.classifications.length : classifications.length;
  const visibleMaterialCount = findQuery ? foundAssociations.materials.length : materialInfos.length;
  const visibleDocumentCount = findQuery ? foundAssociations.documents.length : documents.length;
  const hasPropertyHits = foundAttributes.length + foundAddress.length + (foundStructure?.length ?? 0) + (foundZones?.length ?? 0)
    + foundOccurrence.length + foundInherited.length + foundMaterialProperties.length > 0 || hasAssociationHits;
  // Switch tabs when the only search hits live on the other Properties tab.
  useEffect(() => {
    if (!findQuery) return;
    const next = searchTabForHits(propertiesActiveTab, foundQuantities.length + foundInheritedQuantities.length > 0, hasPropertyHits);
    if (next) setPropertiesActiveTab(next);
  }, [findQuery, propertiesActiveTab, foundQuantities.length, foundInheritedQuantities.length, hasPropertyHits, setPropertiesActiveTab]);
  const renderedIsTypeEntity = isTypeEntity;
  const renderedProjectUnits = projectUnits;
  // Model metadata display (when clicking top-level model in hierarchy)
  const landXmlInspector = useLandXmlSourceInspector(models);
  useInspectTiming(!landXmlInspector && !selectedModelId && selectedMaterialId === null && selectedEntities.length <= 1 && selectedEntityId !== null && modelQuery && (entityNode || overlayEntity) ? selectedEntityId : null); // #6961 ifc_inspect: the single-entity view only
  if (landXmlInspector) return landXmlInspector;

  if (selectedModelId && models.has(selectedModelId)) {
    return <PropertiesEmptyOrModelView models={models} selectedModelId={selectedModelId} ifcDataStore={ifcDataStore} geometryResult={geometryResult} />;
  }

  // Material selected from the "Materials" hierarchy tab — show the material's
  // own property sets plus quantities aggregated across all using elements.
  if (selectedMaterialId !== null && selectedEntity) {
    return <MaterialTotalsPanel materialId={selectedMaterialId} modelId={selectedEntity.modelId} />;
  }

  // Multi-entity selection (unified storeys) - render combined view
  if (selectedEntities.length > 1) {
    return (
      <MultiEntityPanel
        entities={selectedEntities}
        models={models}
        ifcDataStore={ifcDataStore}
      />
    );
  }
  // A multi-selection is summarised, never shown as its primary element alone (#5900).
  if (multiSelectionCount > 1) return <SelectionSummaryPanel models={models} ifcDataStore={ifcDataStore} />;

  // Newly-created/duplicated entities live only in the mutation overlay,
  // so the synthesized attributes + Raw STEP tab fall back to
  // `overlayEntity` when `entityNode` is empty. Without including
  // `overlayEntity` here the panel collapses to the model-metadata
  // view the moment a fresh add lands.
  if (!selectedEntityId || !modelQuery || (!entityNode && !overlayEntity)) {
    return (
      <PropertiesEmptyOrModelView
        models={models}
        ifcDataStore={ifcDataStore}
        geometryResult={geometryResult}
      />
    );
  }

  // These are safe to access after the early return check (entityNode is confirmed non-null above)
  const entityType = renderedEntityType;
  const entityName = renderedEntityName;
  const entityGlobalId = renderedEntityGlobalId;
  const unboundedGap = unboundedGapNotice(activeDataStore, selectedEntity?.expressId);
  const unboundedPredefinedOmitted = hasUnboundedOmittedPredefinedSets(activeDataStore, selectedEntity?.expressId);

  return (
    <PropertiesScrollLayout header={
      <EntityHeader
        name={entityName}
        entityType={entityType}
        typeLine={!renderedIsTypeEntity && renderedTypeProperties ? `${activeDataStore?.entities.getTypeName(renderedTypeProperties.typeId) || t('properties.panel.associatedTypeFallback')}: ${renderedTypeProperties.typeName}` : null}
        layersMerged={mergeLayersActive && entityType?.toLowerCase().startsWith('ifcwall')} />}>
      <EntityHeaderDetails globalId={entityGlobalId}>
        <SpatialLocationBadge spatialInfo={renderedSpatialInfo} />
        {selectedEntityId !== null && <TriangleCountRow modelId={model?.id ?? selectedEntity?.modelId ?? 'legacy'} globalId={selectedEntityId} />}
        {selectedEntity && <PresentationLayersSection entityRef={selectedEntity} />}
        {selectedEntity && <HideContextBuilding modelId={selectedEntity.modelId} expressId={selectedEntity.expressId} />}
        {/* Part of Assembly (#3620) */}
        <AssemblyBadge assembly={assemblyParent} onSelect={handleSelectAssembly} />
        {/* World coordinates + Georeferencing: one Position row with a disclosure */}
        {(entityCoordinates || renderedGeoref || geometryEditMode) && (
          <EntityPositionSection
            coordinates={entityCoordinates}
            crsName={renderedGeoref?.projectedCRS?.name}
            georefPanel={{
              georef: renderedGeoref,
              modelId: selectedEntity?.modelId === 'legacy' ? '__legacy__' : (model?.id ?? selectedEntity?.modelId),
              enableEditing: geometryEditMode && isFeatureEnabled('edit.placement'),
              schemaVersion: activeDataStore?.schemaVersion,
              coordinateInfo: (model?.geometryResult ?? geometryResult)?.coordinateInfo,
              geometryResult: model?.geometryResult ?? geometryResult,
              lengthUnitScale,
              storeyElevations: activeDataStore?.spatialHierarchy?.storeyElevations,
            }}
          />
        )}
        {/* Model Source (when multiple models loaded) */}
        {models.size > 1 && model && (
          <div className="px-3 py-1">
            <ModelBadge modelId={model.id} className="gap-2 text-2xs max-w-full" />
          </div>
        )}
      </EntityHeaderDetails>

      <PropertyFindBox value={find} onChange={setFind} hasMatches={hasPropertyHits || foundQuantities.length + foundInheritedQuantities.length > 0} />

      {unboundedGap && (
        <output className="block px-3 py-2 text-xs text-muted-foreground border-b border-border bg-muted/40">
          {t(unboundedGap)}
        </output>
      )}
      {unboundedPredefinedOmitted && (
        <output className="block px-3 py-2 text-xs text-muted-foreground border-b border-border bg-muted/40">
          {t('properties.panel.predefinedSetsOmittedNotice')}
        </output>
      )}

      <PropertiesOverviewSections
        findQuery={findQuery}
        editMode={editMode}
        selectedEntity={selectedEntity}
        selectedEntityId={selectedEntityId}
        foundAttributes={foundAttributes}
        foundAddress={foundAddress}
        foundStructure={foundStructure}
        foundZones={foundZones}
        inheritedTypeQuantities={inheritedTypeQuantities}
        quantityUnitContext={quantityUnitContext}
        projectUnits={renderedProjectUnits}
        unitDisplayOverrides={unitDisplayOverrides}
      />

      {/* Tabs */}
      {editDenial !== null && editDenial !== 'switched-off' && selectedEntity && (
        <output className="block border-b px-3 py-2 text-xs text-muted-foreground">
          {t(mutationDenialKey(editDenial))}
        </output>
      )}
      <PropertiesTabsContent
        bsdd={bsdd} propertiesActiveTab={propertiesActiveTab} setPropertiesActiveTab={setPropertiesActiveTab}
        selectedEntity={selectedEntity} entityType={entityType} activeDataStore={activeDataStore} models={models}
        mutationViews={mutationViews} overlayAwareQuery={overlayAwareQuery} editMode={editMode}
        geometryEditMode={geometryEditMode} focusedPropKey={focusedPropKey} findQuery={findQuery}
        unitDisplayOverrides={unitDisplayOverrides} data={data} foundOccurrence={foundOccurrence}
        foundInherited={foundInherited} foundQuantities={foundQuantities}
        foundInheritedQuantities={foundInheritedQuantities} foundMaterialProperties={foundMaterialProperties}
        foundAssociations={foundAssociations} hasAssociationHits={hasAssociationHits}
        visibleClassificationCount={visibleClassificationCount} visibleMaterialCount={visibleMaterialCount}
        visibleDocumentCount={visibleDocumentCount} onSelectRelatedEntity={handleSelectRelatedEntity}
        onIsolateGroupMembers={handleIsolateGroupMembers}
      />
    </PropertiesScrollLayout>
  );
}
