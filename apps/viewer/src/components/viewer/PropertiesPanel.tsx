/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hasUnboundedOmittedPredefinedSets, isUnboundedSetsTruncated, useUnboundedEntityHydration } from '@/lib/unbounded/use-unbounded-hydration';
import { effectiveTypeProperties, liveTypeOccurrences } from './properties/effectiveTypeProperties';
import { Suspense, useMemo, useState, useCallback, useEffect } from 'react';
import { usePendingPropertyFocus } from './properties/usePendingPropertyFocus';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useTranslation } from '@/i18n';
import { Building2, Layers, FileText, Calculator, Tag } from 'lucide-react';
import { EditToolbar } from './PropertyEditor';
import { GeometryEditCard } from './GeometryEditCard';
import { ModelBadge } from './ModelBadge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useViewerStore } from '@/store';
import { revealUnderStructuralMode } from '@/lib/visibility/structural-view';
import { mutationDenialKey } from '@/store/mutation-permission';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { effectiveQuantitySets } from './properties/effectiveSets';
import { readOccurrenceQuantityResult } from './properties/readOccurrenceQuantityResult';
import { useSelectAssembly } from './properties/useSelectAssembly';
import { toGlobalIdFromModels } from '@/store/globalId';
import { useIfc } from '@/hooks/useIfc';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { IfcQuery } from '@ifc-lite/query';
import { extractClassificationsOnDemand, extractTypeEntityOwnProperties, ProjectUnits, taskProductExpressIds, taskProductGlobalIds, type IfcDataStore, type MaterialPsetGroup } from '@ifc-lite/parser';
import { effectiveMaterials, effectiveMaterialProperties } from './properties/effectiveMaterials';
import { useInheritedTypeQuantities } from './properties/useInheritedTypeQuantities';
import { useCurrentProjectUnits } from './properties/useCurrentProjectUnits';
import { PropertySetCard } from './properties/PropertySetCard';
import { FloodExposureCard } from './properties/FloodExposureCard';
import { EditedQuantitiesSwitch, QuantitySetCard } from './properties/QuantitySetCard';
import { SweptDiskInspection } from './properties/SweptDiskInspection';
import { ExtrusionInspection } from './properties/ExtrusionInspection';
import { ModelMetadataPanel } from './properties/ModelMetadataPanel';
import { HideContextBuilding } from './site-context/ContextBuildingVisibility';
import { useInspectTiming } from './properties/useInspectTiming';
import { useLandXmlSourceInspector } from './properties/useLandXmlSourceInspector';
import { ClassificationCard } from './properties/ClassificationCard';
import { MaterialCard } from './properties/MaterialCard';
import { MaterialTotalsPanel } from './properties/MaterialTotalsPanel';
import { ScheduleCard } from './properties/ScheduleCard';
import { structuralCardSubject } from './properties/selectedStructuralMember';
import { DocumentCard } from './properties/DocumentCard';
import { effectiveDocuments } from './properties/effectiveDocuments';
import { RelationshipsCard } from './properties/RelationshipsCard';
import { SpatialLocationBadge } from './properties/SpatialLocationBadge';
import { PresentationLayersSection } from './properties/PresentationLayersSection';
import { AssemblyBadge } from './properties/AssemblyBadge';
import type { PropertySet, QuantitySet } from './properties/encodingUtils';
import { BsddCard } from './properties/BsddCard';
import { isFeatureEnabled } from '@/lib/features';
import { TriangleCountRow } from './properties/TriangleCountRow';
import { EntityHeader } from './properties/EntityHeader';
import { EntityPositionSection } from './properties/EntityPositionSection';
import { isMaterialDefinitionType } from '@/utils/materialDefinitionTypes';
import { attributesFromOverlayEntity, mergeAttributeMutations } from './properties/overlayAttributes';
import { createQueryAdapter } from '@/sdk/adapters/query-adapter';
import { groupMembersForRef, relationshipsForSelection } from './properties/merge-relationship-data';
import { relationshipPopulationUnavailable } from './properties/effective-relationship-availability';
import { effectiveSelectedClass } from './properties/effectiveSelectedClass';
import { effectiveStructuralData } from './properties/effectiveStructuralData';
import { selectedOverlayEntity } from './properties/selectedOverlayEntity';
import { mergePropertySetLists, type DisplayPropertySet } from './properties/mergePropertySetLists';
import { filterMaterialPropertyGroups, filterPropertySets, filterQuantitySets, matchesPropertySearch, searchTabForHits } from './properties/propertySearch';
import { PropertyFindBox } from './properties/PropertyFindBox';
import { AssociationAttributeSearchCard, findAssociationAttributes } from './properties/associationAttributeSearch';
import { associationDisclosureId } from './properties/associationDisclosureId';
import { InspectorGroupLabel } from './properties/inspector-ui';
import { SelectionSummaryPanel } from './properties/SelectionSummaryPanel';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { MultiEntityPanel } from './properties/MultiEntityPanel';
import { useEntitySpatialAndCoords } from './properties/useEntitySpatialAndCoords';
import { PropertiesEmptyOrModelView, PropertiesOverviewSections } from './properties/PropertiesOverviewSections';

// Loaded on the first structural selection: it is not entry-chunk weight (#9668).
const StructuralCard = lazyChunk(() => import('./properties/StructuralCard').then((m) => ({ default: m.StructuralCard })));
const TaskEditCard = lazyChunk(() => import('./properties/TaskEditCard').then((m) => ({ default: m.TaskEditCard })));
const RawStepCard = lazyChunk(() => import('./properties/RawStepCard').then((m) => ({ default: m.RawStepCard })));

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
  const { query, ifcDataStore, geometryResult, models } = useIfc();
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
  // The SDK adapter shares this view with scripts and context-menu actions.
  useEffect(() => {
    if (!model || !model.ifcDataStore || !selectedEntity || selectedEntity.modelId === 'legacy') return;
    getOrCreateMutationView(useViewerStore, selectedEntity.modelId);
  }, [model, selectedEntity]);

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

  // Get entity node - must be computed before early return to maintain hook order
  // IMPORTANT: Use selectedEntity.expressId (original ID) for IfcDataStore lookups
  const entityNode = useMemo(() => {
    const originalExpressId = selectedEntity?.expressId;
    if (!originalExpressId || !modelQuery) return null;
    return modelQuery.entity(originalExpressId);
    // Recompute when mutations or async unbounded hydration bump mutationVersion
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, modelQuery, mutationVersion]);

  // Issue #3620: the selected element gives no indication it is a member of
  // an IfcElementAssembly, nor a way to select that assembly. `decomposedBy`
  // walks the IfcRelAggregates edge to the parent; gate on the parent's type
  // so a plain spatial/aggregation parent that isn't an assembly stays quiet.
  const assemblyParent = useMemo(() => {
    const parent = entityNode?.decomposedBy();
    if (!parent || parent.type !== 'IfcElementAssembly') return null;
    return { expressId: parent.expressId, name: parent.name || undefined };
  }, [entityNode]);

  // Keep overlay-created entities out of the panel's `UNKNOWN / Unknown` display path.
  const overlayEntity = useMemo(() => {
    return selectedOverlayEntity(selectedEntity, mutationViews);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, mutationViews, mutationVersion]);

  /**
   * Read a positional attribute from the overlay entity record as a
   * display string. Returns null when the entity isn't overlay-only
   * or the slot is empty / not stringy.
   */
  const overlayAttr = useCallback((index: number): string | null => {
    if (!overlayEntity) return null;
    const value = overlayEntity.attributes[index];
    if (typeof value === 'string' && value.length > 0 && value !== '$') return value;
    return null;
  }, [overlayEntity]);

  // Selection can name an overlay-created or retyped class that the parsed
  // EntityTable and source index have never seen. Both type-owned properties
  // and the Materials route must use the same live answer.
  const selectedClass = useMemo(() => {
    if (!selectedEntity) return null;
    const modelId = selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId;
    return effectiveSelectedClass(activeDataStore as IfcDataStore | null, mutationViews.get(modelId), selectedEntity.expressId);
  }, [selectedEntity, activeDataStore, mutationViews, mutationVersion]);
  // IFC2X3 door and window styles are type objects too, and own predefined lining and panel sets.
  const isTypeEntity = (selectedClass?.endsWith('Type') || selectedClass === 'IfcDoorStyle' || selectedClass === 'IfcWindowStyle');
  const selectedMaterialId = selectedEntity && isMaterialDefinitionType(selectedClass)
    ? selectedEntity.expressId : null;

  // Unified property/quantity access - EntityNode handles on-demand extraction automatically
  // These hooks must be called before any early return to maintain hook order
  // Use MutablePropertyView as primary source when available (it handles base + mutations)
  const properties: PropertySet[] = useMemo(() => {
    let modelId = selectedEntity?.modelId;
    const expressId = selectedEntity?.expressId;

    // Normalize legacy model ID (selection uses 'legacy', mutation views use '__legacy__')
    if (modelId === 'legacy') {
      modelId = '__legacy__';
    }

    // Try to get properties from mutation view first (handles both base and mutations)
    const mutationView = modelId ? mutationViews.get(modelId) : null;

    if (mutationView && expressId) {
      // Get merged properties from mutation view (base + mutations applied)
      const mergedProps = mutationView.getForEntity(expressId);

      // Get list of actual mutations to track which properties changed
      const mutations = mutationView.getMutationsForEntity(expressId);

      // Build a set of mutated property keys for quick lookup
      const mutatedKeys = new Set<string>();
      const newPsetNames = new Set<string>();
      for (const m of mutations) {
        if (m.psetName && m.propName) {
          mutatedKeys.add(`${m.psetName}:${m.propName}`);
        }
        // Track property sets that were created (not in original model)
        if (m.type === 'CREATE_PROPERTY_SET' && m.psetName) {
          newPsetNames.add(m.psetName);
        }
        // Also mark as new pset if this is a CREATE_PROPERTY for a pset that doesn't exist in base
        if (m.type === 'CREATE_PROPERTY' && m.psetName) {
          // Check if we have base properties to compare
          const baseProps = entityNode?.properties() ?? [];
          const existsInBase = baseProps.some(p => p.name === m.psetName);
          if (!existsInBase) {
            newPsetNames.add(m.psetName);
          }
        }
      }

      // The mutation view's answer holds even when empty (a deleted last pset stays deleted).
      return mergedProps.map(pset => ({
        name: pset.name,
        properties: pset.properties.map(p => ({
          name: p.name,
          value: p.value,
          isMutated: !pset.predefined && mutatedKeys.has(`${pset.name}:${p.name}`),
          // Carry the value type so the editor can render the right control
          // even when the value is null/unset (e.g. a fresh bSDD Boolean).
          type: p.type,
          // Carry the raw IFC measure type so the card can look up its
          // declared display unit (issue #1573).
          dataType: p.dataType,
        })),
        isNewPset: !pset.predefined && newPsetNames.has(pset.name),
        ...(pset.predefined ? { predefined: true as const } : {}),
      }));
    }

    // Fallback to entity node properties (no mutations or mutation view not available)
    if (!entityNode) return [];

    const toDisplaySet = (pset: { name: string; globalId?: string; properties: ReadonlyArray<{ name: string; value: unknown; dataType?: string }>; predefined?: true }): DisplayPropertySet => ({
      name: pset.name,
      properties: pset.properties.map(p => ({ name: p.name, value: p.value, isMutated: false, dataType: p.dataType })),
      isNewPset: false,
      ...(pset.predefined ? { predefined: true as const, globalId: pset.globalId } : {}),
    });
    let result: DisplayPropertySet[] = entityNode.properties().map(toDisplaySet);

    // For type entities, also extract HasPropertySets (attribute[5]) since they
    // aren't linked via IfcRelDefinesByProperties and thus not in onDemandPropertyMap
    if (isTypeEntity && expressId) {
      const dataStore = (activeDataStore ?? ifcDataStore) as IfcDataStore | null;
      if (dataStore) {
        result = mergePropertySetLists(result, extractTypeEntityOwnProperties(dataStore, expressId).map(toDisplaySet));
      }
    }

    return result;
  }, [entityNode, selectedEntity, mutationViews, mutationVersion, isTypeEntity, activeDataStore, ifcDataStore]);

  const occurrenceQuantities = useMemo(() => readOccurrenceQuantityResult(() => {
    const modelId = selectedEntity?.modelId === 'legacy' ? '__legacy__' : selectedEntity?.modelId;
    const expressId = selectedEntity?.expressId;
    // The view's answer holds even when empty (a deleted last qset stays deleted).
    const mutationView = modelId ? mutationViews.get(modelId) : null;
    if (!expressId) return entityNode?.quantities() ?? [];
    return effectiveQuantitySets(mutationView, expressId, (baseId) => (baseId === expressId ? entityNode : modelQuery?.entity(baseId))?.quantities() ?? []);
  }), [entityNode, modelQuery, selectedEntity, mutationViews, mutationVersion]);
  const quantities = occurrenceQuantities.quantities;

  const inheritedTypeQuantities = useInheritedTypeQuantities(quantities,
    (model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null, selectedEntity?.expressId,
    mutationViews.get(selectedEntity?.modelId === 'legacy' ? '__legacy__' : selectedEntity?.modelId ?? '__legacy__'), occurrenceQuantities.status);

  // Build attributes array for display - must be before early return to maintain hook order
  // Uses schema-aware extraction to show ALL string/enum attributes for the entity type.
  // Merges mutated attributes (from bSDD) into the base attribute list.
  // Note: GlobalId is intentionally excluded since it's shown in the dedicated GUID field above
  const attributes = useMemo(() => {
    const base = entityNode
      ? entityNode.allAttributes()
      // Overlay-only entity (duplicate / scripted add) — synthesize the
      // attribute list from the NewEntity record using the schema's
      // positional names so the panel still shows Name/Description/etc.
      : overlayEntity
        ? attributesFromOverlayEntity(overlayEntity)
        : [];

    // Merge this session's attribute edits (bSDD, the attribute editor, numeric positional edits)
    let modelId = selectedEntity?.modelId;
    if (modelId === 'legacy') modelId = '__legacy__';
    return mergeAttributeMutations(base, modelId ? mutationViews.get(modelId) : null, selectedEntity?.expressId, entityNode?.type ?? overlayEntity?.type);
  }, [entityNode, overlayEntity, selectedEntity, mutationViews, mutationVersion]);

  // Resolve the entity id used for parsed-store lookups. For overlay
  // duplicates this is the source entity (via the view's alias) — so
  // materials / classifications / documents / structural rels appear
  // on the duplicate exactly as they do on the source. Without the
  // alias resolution the parsed maps would return empty for the
  // overlay-only id.
  const lookupExpressId = useMemo(() => {
    const expressId = selectedEntity?.expressId;
    if (!expressId) return null;
    let modelId = selectedEntity?.modelId;
    if (modelId === 'legacy') modelId = '__legacy__';
    const view = modelId ? mutationViews.get(modelId) : null;
    return view?.resolveBaseEntityId(expressId) ?? expressId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, mutationViews, mutationVersion]);

  // Extract classifications for the selected entity from the IFC data store
  const classifications = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return [];
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return [];
    const view = mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId);
    return extractClassificationsOnDemand(dataStore as IfcDataStore, selectedEntity.expressId, view);
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion]);

  // Extract materials for the selected entity from the IFC data store —
  // ALL associations, so an element carrying e.g. a layer set AND a fallback
  // IfcMaterial renders one card per association instead of hiding the rest.
  const materialInfos = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return [];
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return [];
    const view = mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId);
    return effectiveMaterials(dataStore as IfcDataStore, selectedEntity.expressId, view);
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion]);

  // Property sets attached to the selected entity's material(s) via
  // IfcMaterialProperties (e.g. Pset_MaterialConcrete). These live on the
  // IfcMaterial — not on the object — so they never surface through the
  // occurrence/type pset paths; resolve them through the material association.
  const materialProperties: MaterialPsetGroup[] = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return [];
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return [];
    const view = mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId);
    return effectiveMaterialProperties(dataStore as IfcDataStore, selectedEntity.expressId, view, mutationVersion);
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion]);

  // Extract documents for the selected entity from the IFC data store
  const documentData = useMemo(() => effectiveDocuments(model?.ifcDataStore ?? ifcDataStore, selectedEntity?.expressId,
    mutationViews.get(selectedEntity?.modelId === 'legacy' ? '__legacy__' : selectedEntity?.modelId ?? '')),
  [selectedEntity, model, ifcDataStore, mutationViews, mutationVersion]);
  const documents = documentData.rows;

  // Extract structural relationships (openings, fills, groups, connections)
  const entityRelationships = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    const rels = relationshipsForSelection(overlayAwareQuery.relationships, selectedEntity, lookupExpressId);
    const totalCount = rels.voids.length + rels.fills.length + rels.groups.length
      + rels.connections.length + (rels.relations?.length ?? 0);
    return totalCount > 0 || relationshipPopulationUnavailable(dataStore as IfcDataStore, mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId)) ? rels : null;
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationVersion, overlayAwareQuery]);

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

  // 4D schedule — both parsed-from-IFC and locally-generated schedules live in
  // the schedule slice. ScheduleCard renders nothing when no task in the
  // schedule lists this entity as a controlled product, so it's safe to call
  // unconditionally.
  const scheduleData = useViewerStore((s) => s.scheduleData);
  // Single-task selection from the Gantt triggers the Task edit card —
  // pull the set and its size so Properties can react to any change.
  const selectedTaskGlobalIds = useViewerStore((s) => s.selectedTaskGlobalIds);
  const singleSelectedTaskGlobalId = useMemo(() => {
    if (selectedTaskGlobalIds.size !== 1) return null;
    return selectedTaskGlobalIds.values().next().value ?? null;
  }, [selectedTaskGlobalIds]);
  // True when the schedule contains at least one task the user generated
  // locally (no expressId in the host STEP). Mixed schedules — parsed tail +
  // user-appended task — still surface the pending banner so the user sees
  // that something will be spliced on export.
  const scheduleIsGenerated = useMemo(() => {
    if (!scheduleData || scheduleData.tasks.length === 0) return false;
    return scheduleData.tasks.some(t => !t.expressId || t.expressId <= 0);
  }, [scheduleData]);
  const selectedEntityGlobalId = useMemo(() => {
    if (!selectedEntity) return null;
    if (entityNode?.globalId) return entityNode.globalId;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    return (dataStore as IfcDataStore | null)?.entities?.getGlobalId?.(selectedEntity.expressId) ?? null;
  }, [selectedEntity, entityNode, model, ifcDataStore]);
  /** True when at least one task in the current schedule controls this entity —
   *  used to keep the Properties empty-state from hiding a populated card.
   *  Federation-aware: matches globalId first (see `ScheduleCard`). */
  const hasScheduleForSelection = useMemo(() => {
    if (!selectedEntity || !scheduleData || scheduleData.tasks.length === 0) return false;
    const expressId = selectedEntity.expressId;
    const gid = selectedEntityGlobalId;
    for (const task of scheduleData.tasks) {
      const productGlobalIds = taskProductGlobalIds(task);
      if (gid && productGlobalIds.some(Boolean)) {
        if (productGlobalIds.includes(gid)) return true;
        continue;
      }
      if (expressId > 0 && taskProductExpressIds(task).includes(expressId)) return true;
    }
    return false;
  }, [selectedEntity, scheduleData, selectedEntityGlobalId]);

  // Structural analysis read model — extracted on demand per model, like
  // georef/typeProperties below, not selection-dependent, so it's memoized
  // on the model/dataStore alone and StructuralCard does the per-selection
  // filtering. `extractStructuralOnDemand` costs one `byType` sweep on a
  // model with no structural entity (see its own docblock) so this is safe
  // to compute unconditionally rather than gating on selection first.
  const structuralData = useMemo(() => {
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    const id = selectedEntity?.modelId === 'legacy' ? '__legacy__' : (model?.id ?? selectedEntity?.modelId);
    const mutationView = id ? mutationViews.get(id) : undefined;
    const out = effectiveStructuralData(dataStore as IfcDataStore, mutationView);
    return out.hasStructural ? out : null;
  }, [model, ifcDataStore, selectedEntity?.modelId, mutationViews, mutationVersion]);
  /** True when StructuralCard renders for the selection: asks the card's own
   *  question, like `hasScheduleForSelection`, so the separator above it never
   *  renders on its own. */
  const hasStructuralForSelection = useMemo(
    () => !!selectedEntity && !!structuralCardSubject(structuralData, selectedEntity.expressId, selectedEntityGlobalId),
    [selectedEntity, structuralData, selectedEntityGlobalId],
  );

  // Native edits to UnitsInContext and its dependencies determine current
  // quantity units. Preserve unavailable coverage rather than interpreting
  // an occurrence basis through obsolete source units (#7353).
  const quantityUnitContext = useCurrentProjectUnits((model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null,
    mutationViews.get(selectedEntity?.modelId === 'legacy' ? '__legacy__' : selectedEntity?.modelId ?? '__legacy__'));
  const projectUnits = quantityUnitContext.value ?? ProjectUnits.empty();

  // Extract type-level properties (e.g., from IfcWallType's HasPropertySets)
  const typeProperties = useMemo(() => {
    if (!selectedEntity) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    const modelId = selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId;
    return effectiveTypeProperties(dataStore as IfcDataStore, selectedEntity.expressId, mutationViews.get(modelId));
  }, [selectedEntity, model, ifcDataStore, mutationViews, mutationVersion]);

  // Separate occurrence (instance) and inherited type properties.
  // Occurrence properties are displayed first, type properties in a separate section.
  // All type property sets are always shown in the inherited section so users can see
  // what the type defines, even when the same pset exists at occurrence level.
  const { occurrenceProperties, inheritedTypeProperties } = useMemo(() => {
    const occ: PropertySet[] = properties.map(p => ({ ...p, source: 'instance' as const }));

    if (!typeProperties || typeProperties.psets.length === 0) {
      return { occurrenceProperties: occ, inheritedTypeProperties: [] as PropertySet[] };
    }

    const inherited: PropertySet[] = typeProperties.psets.map(typePset => ({
      ...typePset,
      source: 'type' as const,
    }));

    return { occurrenceProperties: occ, inheritedTypeProperties: inherited };
  }, [properties, typeProperties]);

  const typeEditImpact = useMemo(() => {
    if (!editMode || !selectedEntity) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore?.relationships) return null;

    const view = mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId);
    if (isTypeEntity) {
      const typeId = selectedEntity.expressId;
      return {
        mode: 'type' as const,
        typeId,
        typeName: dataStore.entities.getName(typeId),
        typeEntityName: view?.getNewEntity(typeId)?.type ?? dataStore.entities.getTypeName(typeId),
        affectedCount: liveTypeOccurrences(dataStore as IfcDataStore, view, typeId).length,
      };
    }

    if (typeProperties && inheritedTypeProperties.length > 0) {
      return {
        mode: 'inherited' as const,
        typeId: typeProperties.typeId,
        typeEntityName: typeProperties.typeEntityName,
        typeName: typeProperties.typeName,
        affectedCount: liveTypeOccurrences(dataStore as IfcDataStore, view, typeProperties.typeId).length,
        // The inherited value can also be overridden on the selected occurrence alone (#9296).
        occurrenceId: selectedEntity.expressId,
      };
    }

    return null;
  }, [editMode, selectedEntity, model, ifcDataStore, isTypeEntity, typeProperties, inheritedTypeProperties, mutationViews]);

  // Combined list of all properties for bSDD deduplication and edit toolbar
  const mergedProperties: PropertySet[] = useMemo(
    () => [...occurrenceProperties, ...inheritedTypeProperties],
    [occurrenceProperties, inheritedTypeProperties]
  );

  // Overlay (authored) entities — split halves, duplicates, scripted
  // adds — live only in the StoreEditor overlay, NOT the parsed store.
  // `modelQuery.entity()` always returns a node, and its getters fall
  // back to the 'Unknown'/'' sentinels for ids absent from the parsed
  // table (entity-table.ts#getTypeName). Those non-null sentinels would
  // shadow the overlay record in an `entityNode ?? overlay` chain, so
  // when an overlay record exists it MUST take precedence.
  const renderedEntityType = overlayEntity?.type ?? entityNode?.type ?? 'Unknown';
  const renderedEntityName = overlayAttr(2) ?? entityNode?.name ?? undefined;
  const renderedEntityGlobalId = overlayAttr(0) ?? entityNode?.globalId;
  const renderedSpatialInfo = spatialInfo;
  const renderedOccurrenceProperties = occurrenceProperties;
  const renderedInheritedTypeProperties = inheritedTypeProperties;
  const renderedMergedProperties = mergedProperties;
  const renderedQuantities = quantities;
  const renderedQuantitiesWithInheritedType = inheritedTypeQuantities.quantities;
  const renderedAttributes = attributes;
  const renderedClassifications = classifications;
  const renderedMaterialInfos = materialInfos;
  const renderedMaterialProperties = materialProperties;
  const renderedDocuments = documents;
  const renderedEntityRelationships = entityRelationships;
  const renderedGeoref = georef;
  const renderedSpatialContainment = spatialContainment;
  const renderedTypeProperties = typeProperties;
  const renderedTypeEditImpact = typeEditImpact;
  const findQuery = find.trim();
  const foundAttributes = renderedAttributes.filter((attr) => matchesPropertySearch(attr.name, findQuery) || matchesPropertySearch(attr.value, findQuery));
  const foundStructure = renderedSpatialContainment?.filter((item) => matchesPropertySearch(item.label, findQuery) || matchesPropertySearch(item.value, findQuery));
  const foundZones = zoneMembership?.filter((item) => matchesPropertySearch(item.label, findQuery) || matchesPropertySearch(item.value, findQuery));
  const foundOccurrence = filterPropertySets(renderedOccurrenceProperties, findQuery, projectUnits, unitDisplayOverrides, quantityUnitContext.status !== 'unavailable', locale);
  const foundInherited = filterPropertySets(renderedInheritedTypeProperties, findQuery, projectUnits, unitDisplayOverrides, quantityUnitContext.status !== 'unavailable', locale);
  const foundQuantities = filterQuantitySets(renderedQuantities, findQuery, projectUnits, unitDisplayOverrides, locale, quantityUnitContext.status !== 'unavailable');
  // Own sets remain the canonical prefix; identical names do not identify ownership (#7382).
  const foundInheritedQuantities = filterQuantitySets(renderedQuantitiesWithInheritedType.slice(renderedQuantities.length), findQuery, projectUnits, unitDisplayOverrides, locale, quantityUnitContext.status !== 'unavailable');
  const foundMaterialProperties = filterMaterialPropertyGroups(renderedMaterialProperties, findQuery, projectUnits, unitDisplayOverrides, quantityUnitContext.status !== 'unavailable', locale);
  const foundAssociations = findAssociationAttributes({
    classifications: renderedClassifications, materials: renderedMaterialInfos,
    documents: renderedDocuments, query: findQuery, t, locale,
  });
  const hasAssociationHits = foundAssociations.classifications.length + foundAssociations.materials.length + foundAssociations.documents.length > 0;
  const visibleClassificationCount = findQuery ? foundAssociations.classifications.length : renderedClassifications.length;
  const visibleMaterialCount = findQuery ? foundAssociations.materials.length : renderedMaterialInfos.length;
  const visibleDocumentCount = findQuery ? foundAssociations.documents.length : renderedDocuments.length;
  const hasPropertyHits = foundAttributes.length + (foundStructure?.length ?? 0) + (foundZones?.length ?? 0)
    + foundOccurrence.length + foundInherited.length + foundMaterialProperties.length > 0 || hasAssociationHits;
  // Switch tabs when the only search hits live on the other Properties tab.
  useEffect(() => {
    if (!findQuery) return;
    const next = searchTabForHits(propertiesActiveTab, foundQuantities.length + foundInheritedQuantities.length > 0, hasPropertyHits);
    if (next) setPropertiesActiveTab(next);
  }, [findQuery, propertiesActiveTab, foundQuantities.length, foundInheritedQuantities.length, hasPropertyHits, setPropertiesActiveTab]);
  // Sets the element only inherits: adding to one overrides it here, carrying the type's properties (#5966).
  const inheritedFrom = useMemo(() => renderedTypeProperties && !isTypeEntity ? {
    typeId: renderedTypeProperties.typeId, typeName: renderedTypeProperties.typeName,
    psetNames: renderedTypeProperties.psets.map((p) => p.name).filter((n) => !renderedOccurrenceProperties.some((o) => o.name === n)),
  } : null, [renderedTypeProperties, renderedOccurrenceProperties, isTypeEntity]);
  const renderedIsTypeEntity = isTypeEntity;
  const renderedProjectUnits = projectUnits;
  const renderedExistingProps = useMemo(() => {
    const keys = new Set<string>();
    for (const pset of renderedMergedProperties) {
      for (const prop of pset.properties) {
        keys.add(`${pset.name}:${prop.name}`);
      }
    }
    return keys;
  }, [renderedMergedProperties]);
  const renderedExistingQuants = useMemo(() => {
    const keys = new Set<string>();
    for (const qset of renderedQuantities) {
      for (const q of qset.quantities) {
        keys.add(`${qset.name}:${q.name}`);
      }
    }
    return keys;
  }, [renderedQuantities]);
  const renderedExistingAttributeNames = useMemo(() => {
    const names = new Set<string>();
    for (const attr of renderedAttributes) {
      if (attr.value) names.add(attr.name);
    }
    return names;
  }, [renderedAttributes]);
  // Model metadata display (when clicking top-level model in hierarchy)
  const landXmlInspector = useLandXmlSourceInspector(models);
  useInspectTiming(!landXmlInspector && !selectedModelId && selectedMaterialId === null && selectedEntities.length <= 1 && selectedEntityId !== null && modelQuery && (entityNode || overlayEntity) ? selectedEntityId : null); // #6961 ifc_inspect: the single-entity view only
  if (landXmlInspector) return landXmlInspector;

  if (selectedModelId) {
    const selectedModel = models.get(selectedModelId);
    if (selectedModel) {
      return <ModelMetadataPanel model={selectedModel} />;
    }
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
  const unboundedSetsTruncated = isUnboundedSetsTruncated(activeDataStore, selectedEntity?.expressId);
  const unboundedPredefinedOmitted = hasUnboundedOmittedPredefinedSets(activeDataStore, selectedEntity?.expressId);

  return (
    <div className="h-full flex flex-col bg-background">
      <EntityHeader
        name={entityName}
        entityType={entityType}
        typeLine={!renderedIsTypeEntity && renderedTypeProperties ? `${activeDataStore?.entities.getTypeName(renderedTypeProperties.typeId) || t('properties.panel.associatedTypeFallback')}: ${renderedTypeProperties.typeName}` : null}
        layersMerged={mergeLayersActive && entityType?.toLowerCase().startsWith('ifcwall')}
        globalId={entityGlobalId}
      >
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
      </EntityHeader>

      <PropertyFindBox value={find} onChange={setFind} hasMatches={hasPropertyHits || foundQuantities.length + foundInheritedQuantities.length > 0} />

      {unboundedSetsTruncated && (
        <output className="block px-3 py-2 text-xs text-muted-foreground border-b border-border bg-muted/40">
          {t('properties.panel.setsTruncatedNotice')}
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
        foundStructure={foundStructure}
        foundZones={foundZones}
        quantitiesWithInheritedType={renderedQuantitiesWithInheritedType}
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
      <Tabs
        value={propertiesActiveTab === 'bsdd' && !bsdd ? 'properties' : propertiesActiveTab}
        onValueChange={(v) => setPropertiesActiveTab(v as 'properties' | 'quantities' | 'bsdd' | 'raw-step')}
        className="flex-1 flex flex-col overflow-hidden"
      >
        <TabsList className="properties-tabs-list w-full shrink-0">
          <TabsTrigger
            value="properties"
            title={t('properties.panel.tab.properties')}
            className="properties-tab-trigger flex-1 min-w-0 text-xs"
          >
            <FileText className="h-3 w-3 shrink-0 panel-compact-icon" />
            <span className="panel-compact-text">{t('properties.panel.tab.properties')}</span>
          </TabsTrigger>
          <TabsTrigger
            value="quantities"
            title={t('properties.panel.tab.quantities')}
            className="properties-tab-trigger flex-1 min-w-0 text-xs"
          >
            <Calculator className="h-3 w-3 shrink-0 panel-compact-icon" />
            <span className="panel-compact-text">{t('properties.panel.tab.quantities')}</span>
          </TabsTrigger>
          {bsdd && <TabsTrigger
            value="bsdd"
            title={t('properties.panel.tab.bsdd')}
            className="properties-tab-trigger flex-1 min-w-0 text-xs"
          >
            <Tag className="h-3 w-3 shrink-0 panel-compact-icon" />
            <span className="panel-compact-text">{t('properties.panel.tab.bsdd')}</span>
          </TabsTrigger>}
          <TabsTrigger
            value="raw-step"
            title={t('properties.panel.tab.rawStepTitle')}
            className="properties-tab-trigger raw-step-tab-trigger shrink-0 grow-0 px-2 font-mono"
          >
            {/* Bracket glyphs read as "code" without an icon dependency,
                stay readable at 9px, and free up width for the three
                primary tabs to keep their text visible at the default
                panel size. */}
            <span aria-hidden className="text-2xs leading-none tracking-tight">&lt;/&gt;</span>
            <span className="sr-only">{t('properties.panel.tab.rawStepLabel')}</span>
          </TabsTrigger>
        </TabsList>

        <ScrollArea className="flex-1 bg-background">
          <TabsContent value="properties" className="m-0 p-0 overflow-hidden">
            {/* Task edit card — renders when exactly one Gantt task is selected. Shown above any
                entity properties because the user's attention shifted to editing the task, not the
                3D element. Other tabs (quantities / relationships / bSDD) still show entity content. */}
            {singleSelectedTaskGlobalId && (
              <div className="border-b border-border p-2">
                <ChunkErrorBoundary label="Task editor">
                  <Suspense fallback={null}>
                    <TaskEditCard taskGlobalId={singleSelectedTaskGlobalId} />
                  </Suspense>
                </ChunkErrorBoundary>
              </div>
            )}
            {/* Edit toolbar - only shown when edit mode is active */}
            {editMode && selectedEntity && (
              <div className="space-y-2 border-b border-border p-2">
                {geometryEditMode && <GeometryEditCard
                  modelId={selectedEntity.modelId}
                  entityId={selectedEntity.expressId}
                  entityLabel={entityType ? `${entityType} #${selectedEntity.expressId}` : `#${selectedEntity.expressId}`}
                />}
                <EditToolbar
                  modelId={selectedEntity.modelId}
                  entityId={selectedEntity.expressId}
                  entityType={entityType}
                  existingPsets={renderedMergedProperties.map(p => p.name)}
                  existingQtos={renderedQuantities.map(q => q.name)}
                  schemaVersion={activeDataStore?.schemaVersion}
                  inheritedFrom={inheritedFrom}
                />
              </div>
            )}
            {/* A flood-check verdict, when this element was checked (a screening result, not in the model). */}
            {selectedEntity && <FloodExposureCard modelId={selectedEntity.modelId} expressId={selectedEntity.expressId} projectUnits={renderedProjectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'} />}
            {foundOccurrence.length === 0 && foundInherited.length === 0 && foundMaterialProperties.length === 0
              && (findQuery ? !hasAssociationHits : (renderedClassifications.length === 0 && renderedMaterialInfos.length === 0
                && renderedMaterialProperties.length === 0 && renderedDocuments.length === 0 && !documentData.membershipUnavailable
                && !renderedEntityRelationships && !hasScheduleForSelection && !hasStructuralForSelection)) ? (
              findQuery ? null : <p className="text-sm text-muted-foreground text-center py-8 font-mono">{t('properties.panel.noPropertySets')}</p>
            ) : (
              <div className="flex w-full flex-col overflow-hidden">
                {/* Occurrence/Type Properties (based on whether entity itself is a type) */}
                {foundOccurrence.length > 0 && (
                  <>
                    {(renderedIsTypeEntity || (renderedTypeProperties && renderedTypeProperties.psets.length > 0)) && (
                      <InspectorGroupLabel icon={renderedIsTypeEntity ? <Building2 className="h-3 w-3 shrink-0" /> : undefined}>
                        {renderedIsTypeEntity ? t('properties.panel.typePropertiesHeading') : t('properties.panel.occurrencePropertiesHeading')}
                      </InspectorGroupLabel>
                    )}
                    {foundOccurrence.map((pset: PropertySet, index: number) => (
                      <PropertySetCard
                        key={`occ-${pset.name}-${index}`}
                        pset={pset}
                        modelId={selectedEntity?.modelId}
                        entityId={selectedEntity?.expressId}
                        enableEditing={editMode}
                        isTypeProperty={renderedIsTypeEntity}
                        typeEditScope={renderedIsTypeEntity ? renderedTypeEditImpact ?? undefined : undefined}
                        focusedPropKey={focusedPropKey}
                        searchQuery={findQuery} sectionScope="occurrence"
                        projectUnits={renderedProjectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'}
                        unitDisplayOverrides={unitDisplayOverrides}
                      />
                    ))}
                  </>
                )}

                {/* Inherited Type Properties */}
                {foundInherited.length > 0 && renderedTypeProperties && (
                  <>
                    <InspectorGroupLabel icon={<Building2 className="h-3 w-3 shrink-0" />} title={t('properties.panel.typePropertiesGroupHeading', { typeName: renderedTypeProperties.typeName })}>
                      {t('properties.panel.typePropertiesGroupHeading', { typeName: renderedTypeProperties.typeName })}
                    </InspectorGroupLabel>
                    {foundInherited.map((pset: PropertySet, index: number) => (
                      <PropertySetCard
                        key={`type-${pset.name}-${index}`}
                        pset={pset}
                        modelId={selectedEntity?.modelId}
                        entityId={renderedTypeProperties.typeId}
                        enableEditing={editMode}
                        isTypeProperty
                        typeEditScope={renderedTypeEditImpact?.mode === 'inherited' ? renderedTypeEditImpact : undefined}
                        focusedPropKey={focusedPropKey}
                        searchQuery={findQuery} sectionScope="inherited"
                        projectUnits={renderedProjectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'}
                        unitDisplayOverrides={unitDisplayOverrides}
                      />
                    ))}
                  </>
                )}

                {/* Classifications */}
                {visibleClassificationCount > 0 && (
                  <>
                    {findQuery ? foundAssociations.classifications.map((card, i) => <AssociationAttributeSearchCard key={`class-${i}`} card={card} query={findQuery} />)
                      : renderedClassifications.map((classification, i) => <ClassificationCard key={`class-${i}`} classification={classification} sectionId={associationDisclosureId('classification', classification, renderedClassifications, i)} />)}
                  </>
                )}

                {/* Materials — one card per IfcRelAssociatesMaterial */}
                {visibleMaterialCount > 0 && (
                  <>
                    {findQuery ? foundAssociations.materials.map((card, i) => <AssociationAttributeSearchCard key={`mat-${i}`} card={card} query={findQuery} />)
                      : renderedMaterialInfos.map((info, i) => <MaterialCard key={i} material={info} sectionId={associationDisclosureId('material', info, renderedMaterialInfos, i)} />)}
                  </>
                )}

                {/* Material Property Sets (Pset_Material* attached to the
                    IfcMaterial via IfcMaterialProperties). Grouped per material,
                    mirroring the Type Properties block. */}
                {foundMaterialProperties.length > 0 && (
                  <>
                    {foundMaterialProperties.map((group) => (
                      <div key={`matpset-${group.materialId}`}>
                        <InspectorGroupLabel icon={<Layers className="h-3 w-3 shrink-0" />}>
                          {t('properties.panel.materialPropertiesGroupHeading', { materialName: group.materialName })}
                        </InspectorGroupLabel>
                        {group.psets.map((pset, index) => (
                          <PropertySetCard
                            key={`matpset-${group.materialId}-${pset.name}-${index}`}
                            pset={pset}
                            searchQuery={findQuery} sectionScope={`material:${group.materialId}`}
                            projectUnits={renderedProjectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'}
                            unitDisplayOverrides={unitDisplayOverrides}
                          />
                        ))}
                      </div>
                    ))}
                  </>
                )}

                {/* Documents */}
                {(visibleDocumentCount > 0 || (!findQuery && documentData.membershipUnavailable)) && (
                  <>
                    {!findQuery && documentData.membershipUnavailable && <output className="block px-3 py-1.5 text-xs text-status-warn">{t('properties.document.membershipUnavailable')}</output>}
                    {findQuery ? foundAssociations.documents.map((card, i) => <AssociationAttributeSearchCard key={`doc-${i}`} card={card} query={findQuery} />)
                      : renderedDocuments.map((doc, i) => <DocumentCard key={`doc-${i}`} document={doc} sectionId={associationDisclosureId('document', doc, renderedDocuments, i)} />)}
                  </>
                )}

                {/* Relationships */}
                {!findQuery && renderedEntityRelationships && (
                  <>
                    <RelationshipsCard
                      relationships={renderedEntityRelationships}
                      populationUnavailable={relationshipPopulationUnavailable(activeDataStore as IfcDataStore | null, selectedEntity ? mutationViews.get(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId) : null)}
                      onSelectEntity={handleSelectRelatedEntity}
                      onIsolateGroupMembers={handleIsolateGroupMembers}
                    />
                  </>
                )}

                {/* 4D / Construction schedule — controlling tasks for this entity.
                    Gated on `hasScheduleForSelection` so the separator above
                    doesn't render on its own when ScheduleCard would return null. */}
                {!findQuery && selectedEntity && scheduleData && hasScheduleForSelection && (
                  <>
                    <ScheduleCard
                      scheduleData={scheduleData}
                      selectedExpressId={selectedEntity.expressId}
                      selectedGlobalId={selectedEntityGlobalId}
                      isGenerated={scheduleIsGenerated}
                    />
                  </>
                )}

                {/* Structural analysis: a structural record's attributes, loads
                    and conditions, a member's model, connections and loads, and the physical-to-analytical
                    counterparts of either end of the link (#9668). Gated on
                    `hasStructuralForSelection` for the same reason as the
                    schedule separator above. */}
                {!findQuery && selectedEntity && structuralData && hasStructuralForSelection && (
                  <ChunkErrorBoundary key={`${selectedEntity.modelId}:${selectedEntity.expressId}`} label="Structural Analysis card">
                    <Suspense fallback={null}>
                      <StructuralCard
                        structuralData={structuralData}
                        sourceUnavailable={!activeDataStore?.source?.length}
                        selectedExpressId={selectedEntity.expressId}
                        selectedGlobalId={selectedEntityGlobalId}
                        describeEntity={(expressId) => overlayAwareQuery.entityData({ modelId: selectedEntity.modelId, expressId })}
                        onSelectEntity={handleSelectRelatedEntity}
                        schemaVersion={activeDataStore?.schemaVersion} projectUnits={quantityUnitContext.value} unitDisplayOverrides={unitDisplayOverrides}
                      />
                    </Suspense>
                  </ChunkErrorBoundary>
                )}
              </div>
            )}
          </TabsContent>
          <TabsContent value="quantities" className="m-0 p-0 overflow-hidden">
            {occurrenceQuantities.status === 'unavailable' ? <output className="block px-3 py-2 text-xs text-muted-foreground">{t('properties.panel.occurrenceUnavailable', { reason: occurrenceQuantities.reason ?? '' })}</output> : null}
            <div className="p-2 empty:hidden"><SweptDiskInspection enabled={propertiesActiveTab === 'quantities'} /></div>
            <EditedQuantitiesSwitch entity={selectedEntity} />
            <div className="p-2 empty:hidden"><ExtrusionInspection enabled={propertiesActiveTab === 'quantities'} /></div>
            {quantityUnitContext.status === 'unavailable' ? (
              <output className="block px-3 py-2 text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.quantityUnitsUnavailable', { reason: quantityUnitContext.reason ?? 'unverified current data' })}</output>
            ) : null}
            {inheritedTypeQuantities.status === 'unavailable' ? (
              <output className="block px-3 py-2 text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.inheritedUnavailable', { reason: inheritedTypeQuantities.reason ?? 'unverified current data' })}</output>
            ) : null}
            {foundQuantities.length + foundInheritedQuantities.length === 0 ? (
              findQuery || occurrenceQuantities.status === 'unavailable' || inheritedTypeQuantities.status === 'unavailable' ? null : <p className="text-sm text-muted-foreground text-center py-8">{t('properties.panel.noQuantities')}</p>
            ) : (
              <div className="flex w-full flex-col overflow-hidden">
                {[{ scope: 'occurrence', sets: foundQuantities, heading: 'properties.panel.occurrenceQuantitiesHeading' as const },
                  { scope: 'type', sets: foundInheritedQuantities, heading: 'properties.panel.typeQuantitiesHeading' as const }].map(({ scope, sets, heading }) => sets.length > 0 ? (
                  <section key={scope} aria-label={t(heading)}>
                    <InspectorGroupLabel as="h3">{t(heading)}</InspectorGroupLabel>
                    {sets.map((qset: QuantitySet, index: number) => (
                      <QuantitySetCard key={`${scope}-${qset.name}-${index}`} qset={qset} projectUnits={renderedProjectUnits} projectUnitsAvailable={quantityUnitContext.status !== 'unavailable'} unitDisplayOverrides={unitDisplayOverrides} searchQuery={findQuery} entity={scope === 'occurrence' ? selectedEntity : null} />
                    ))}
                  </section>
                ) : null)}
              </div>
            )}
          </TabsContent>
          <TabsContent value="bsdd" className="m-0 p-3 overflow-hidden">
            {selectedEntity && (
              <BsddCard
                entityType={entityType}
                modelId={selectedEntity.modelId}
                entityId={selectedEntity.expressId}
                existingPsets={renderedMergedProperties.map(p => p.name)}
                existingProps={renderedExistingProps}
                existingQsets={renderedQuantities.map(q => q.name)}
                existingQuants={renderedExistingQuants}
                existingAttributes={renderedExistingAttributeNames}
                inheritedFrom={inheritedFrom}
              />
            )}
          </TabsContent>

          <TabsContent value="raw-step" className="m-0 p-3 overflow-hidden">
            {selectedEntity ? (
              <ChunkErrorBoundary label="Raw STEP inspector">
                <Suspense fallback={null}>
                  <RawStepCard
                    modelId={selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId}
                    entityId={selectedEntity.expressId}
                    entityType={entityType}
                    dataStore={activeDataStore ?? null}
                    enableEditing={editMode}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : (
              <p className="text-sm text-muted-foreground text-center py-8">
                {t('properties.panel.selectEntityForRawStep')}
              </p>
            )}
          </TabsContent>
        </ScrollArea>
      </Tabs>
    </div>
  );
}
