/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useMemo } from 'react';
import type { IfcQuery } from '@ifc-lite/query';
import { PARAMETER_VALUES_SET } from '@ifc-lite/mutations';
import { extractClassificationsOnDemand, extractTypeEntityOwnProperties, ProjectUnits, taskProductExpressIds, taskProductGlobalIds, type IfcDataStore, type MaterialPsetGroup } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { EntityRef, FederatedModel } from '@/store/types';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { createQueryAdapter } from '@/sdk/adapters/query-adapter';
import { isMaterialDefinitionType } from '@/utils/materialDefinitionTypes';
import { authoredText } from '@/utils/authoredText';
import type { PropertySet } from './encodingUtils';
import { effectiveTypeProperties, liveTypeOccurrences } from './effectiveTypeProperties';
import { effectiveQuantitySets } from './effectiveSets';
import { readOccurrenceQuantityResult } from './readOccurrenceQuantityResult';
import { effectiveMaterials, effectiveMaterialProperties } from './effectiveMaterials';
import { useInheritedTypeQuantities } from './useInheritedTypeQuantities';
import { useCurrentProjectUnits } from './useCurrentProjectUnits';
import { structuralCardSubject } from './selectedStructuralMember';
import { effectiveDocuments } from './effectiveDocuments';
import { attributesFromOverlayEntity, mergeAttributeMutations } from './overlayAttributes';
import { readPostalAddress } from './postalAddress';
import { relationshipsForSelection } from './merge-relationship-data';
import { relationshipPopulationUnavailable } from './effective-relationship-availability';
import { effectiveSelectedClass } from './effectiveSelectedClass';
import { effectiveStructuralData } from './effectiveStructuralData';
import { selectedOverlayEntity } from './selectedOverlayEntity';
import { memberKey } from './memberKey';
import { mergePropertySetLists, type DisplayPropertySet } from './mergePropertySetLists';

export interface UseSelectedEntityDataParams {
  selectedEntity: EntityRef | null;
  modelQuery: IfcQuery | null;
  activeDataStore: IfcDataStore | null | undefined;
  model: FederatedModel | null;
  ifcDataStore: IfcDataStore | null;
  mutationViews: Map<string, MutablePropertyView>;
  mutationVersion: number;
  overlayAwareQuery: ReturnType<typeof createQueryAdapter>;
  editMode: boolean;
}

const normModelId = (modelId?: string) => (modelId === 'legacy' ? '__legacy__' : modelId);

/** Selected-entity properties, quantities, attributes, associations, schedule, and structural data. */
export function useSelectedEntityData({
  selectedEntity, modelQuery, activeDataStore, model, ifcDataStore, mutationViews, mutationVersion, overlayAwareQuery, editMode,
}: UseSelectedEntityDataParams) {
  const entityNode = useMemo(() => {
    const originalExpressId = selectedEntity?.expressId;
    if (!originalExpressId || !modelQuery) return null;
    return modelQuery.entity(originalExpressId);
    // Recompute when mutations or async unbounded hydration bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, modelQuery, mutationVersion]);

  const assemblyParent = useMemo(() => {
    const parent = entityNode?.decomposedBy();
    if (!parent || parent.type !== 'IfcElementAssembly') return null;
    return { expressId: parent.expressId, name: parent.name || undefined };
  }, [entityNode]);

  const overlayEntity = useMemo(() => {
    return selectedOverlayEntity(selectedEntity, mutationViews);
    // Recompute when overlay mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, mutationViews, mutationVersion]);

  const overlayAttr = useCallback((index: number): string | null => {
    if (!overlayEntity) return null;
    const modelId = normModelId(selectedEntity?.modelId);
    const positional = modelId ? mutationViews.get(modelId)?.getPositionalMutationsForEntity(overlayEntity.expressId) : undefined;
    const raw = positional?.has(index) ? positional.get(index) : overlayEntity.attributes[index];
    const value = authoredText(raw);
    return typeof value === 'string' && value.length > 0 && (raw !== value || value !== '$') ? value : null;
    // Recompute when positional mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlayEntity, selectedEntity?.modelId, mutationViews, mutationVersion]);

  const selectedClass = useMemo(() => {
    if (!selectedEntity) return null;
    const mid = normModelId(selectedEntity.modelId);
    return effectiveSelectedClass(activeDataStore as IfcDataStore | null, mid ? mutationViews.get(mid) : undefined, selectedEntity.expressId);
    // Recompute when retype/overlay mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, activeDataStore, mutationViews, mutationVersion]);

  const isTypeEntity = !!(selectedClass?.endsWith('Type') || selectedClass === 'IfcDoorStyle' || selectedClass === 'IfcWindowStyle');
  const selectedMaterialId = selectedEntity && isMaterialDefinitionType(selectedClass) ? selectedEntity.expressId : null;

  const properties: PropertySet[] = useMemo(() => {
    const modelId = normModelId(selectedEntity?.modelId);
    const expressId = selectedEntity?.expressId;
    const mutationView = modelId ? mutationViews.get(modelId) : null;

    if (mutationView && expressId) {
      const mergedProps = mutationView.getForEntity(expressId);
      const mutations = mutationView.getMutationsForEntity(expressId);
      const mutatedKeys = new Set<string>();
      const newPsetNames = new Set<string>();
      for (const m of mutations) {
        if (m.psetName && m.propName) mutatedKeys.add(memberKey(m.psetName, m.propName));
        if (m.type === 'CREATE_PROPERTY_SET' && m.psetName) newPsetNames.add(m.psetName);
        if (m.type === 'CREATE_PROPERTY' && m.psetName) {
          const baseProps = entityNode?.properties() ?? [];
          if (!baseProps.some((p) => p.name === m.psetName)) newPsetNames.add(m.psetName);
        }
      }
      return mergedProps.map((pset) => ({
        name: pset.name,
        ...(pset.globalId === PARAMETER_VALUES_SET ? { globalId: pset.globalId } : {}),
        properties: pset.properties.map((p) => ({
          name: p.name, value: p.value, isMutated: !pset.predefined && mutatedKeys.has(memberKey(pset.name, p.name)), type: p.type, dataType: p.dataType, unit: p.unit,
        })),
        isNewPset: !pset.predefined && newPsetNames.has(pset.name),
        ...(pset.predefined ? { predefined: true as const } : {}),
      }));
    }

    if (!entityNode) return [];
    const toDisplaySet = (pset: { name: string; globalId?: string; properties: ReadonlyArray<{ name: string; value: unknown; dataType?: string; unit?: string }>; predefined?: true }): DisplayPropertySet => ({
      name: pset.name,
      ...((pset.predefined || pset.globalId === PARAMETER_VALUES_SET) ? { globalId: pset.globalId } : {}),
      properties: pset.properties.map((p) => ({ name: p.name, value: p.value, isMutated: false, dataType: p.dataType, unit: p.unit })),
      isNewPset: false,
      ...(pset.predefined ? { predefined: true as const } : {}),
    });
    let result: DisplayPropertySet[] = entityNode.properties().map(toDisplaySet);
    if (isTypeEntity && expressId) {
      const dataStore = (activeDataStore ?? ifcDataStore) as IfcDataStore | null;
      if (dataStore) result = mergePropertySetLists(result, extractTypeEntityOwnProperties(dataStore, expressId).map(toDisplaySet));
    }
    return result;
    // Recompute when property mutations or async hydration bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityNode, selectedEntity, mutationViews, mutationVersion, isTypeEntity, activeDataStore, ifcDataStore]);

  const occurrenceQuantities = useMemo(() => readOccurrenceQuantityResult(() => {
    const modelId = normModelId(selectedEntity?.modelId);
    const expressId = selectedEntity?.expressId;
    const mutationView = modelId ? mutationViews.get(modelId) : null;
    if (!expressId) return entityNode?.quantities() ?? [];
    return effectiveQuantitySets(mutationView, expressId, (baseId) => (baseId === expressId ? entityNode : modelQuery?.entity(baseId))?.quantities() ?? []);
    // Recompute when quantity mutations or async hydration bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [entityNode, modelQuery, selectedEntity, mutationViews, mutationVersion]);
  const quantities = occurrenceQuantities.quantities;

  const inheritedTypeQuantities = useInheritedTypeQuantities(
    quantities, (model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null, selectedEntity?.expressId,
    mutationViews.get(normModelId(selectedEntity?.modelId) ?? '__legacy__'), occurrenceQuantities.status,
  );

  const attributes = useMemo(() => {
    const base = overlayEntity ? attributesFromOverlayEntity(overlayEntity) : entityNode ? entityNode.allAttributes() : [];
    const modelId = normModelId(selectedEntity?.modelId);
    return mergeAttributeMutations(base, modelId ? mutationViews.get(modelId) : null, selectedEntity?.expressId, overlayEntity?.type ?? entityNode?.type, (model?.ifcDataStore ?? ifcDataStore)?.schemaVersion);
    // Recompute when attribute mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityNode, overlayEntity, selectedEntity, mutationViews, mutationVersion, model?.ifcDataStore, ifcDataStore]);

  const postalAddress = useMemo(
    () => readPostalAddress((model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null, selectedEntity?.expressId, mutationViews.get(normModelId(selectedEntity?.modelId) ?? '')),
    // Recompute when edits or async hydration bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedEntity, model, ifcDataStore, mutationViews, mutationVersion],
  );

  const lookupExpressId = useMemo(() => {
    const expressId = selectedEntity?.expressId;
    if (!expressId) return null;
    const modelId = normModelId(selectedEntity?.modelId);
    return (modelId ? mutationViews.get(modelId) : null)?.resolveBaseEntityId(expressId) ?? expressId;
    // Recompute when overlay alias mappings change with mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, mutationViews, mutationVersion]);

  const classifications = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return [];
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return [];
    return extractClassificationsOnDemand(dataStore as IfcDataStore, selectedEntity.expressId, mutationViews.get(normModelId(selectedEntity.modelId) ?? ''));
    // Recompute when classification mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion]);

  const materialInfos = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return [];
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return [];
    return effectiveMaterials(dataStore as IfcDataStore, selectedEntity.expressId, mutationViews.get(normModelId(selectedEntity.modelId) ?? ''));
    // Recompute when material association mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion]);

  const materialProperties: MaterialPsetGroup[] = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return [];
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return [];
    return effectiveMaterialProperties(dataStore as IfcDataStore, selectedEntity.expressId, mutationViews.get(normModelId(selectedEntity.modelId) ?? ''), mutationVersion);
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion]);

  const documentData = useMemo(
    () => effectiveDocuments(model?.ifcDataStore ?? ifcDataStore, selectedEntity?.expressId, mutationViews.get(normModelId(selectedEntity?.modelId) ?? '')),
    // Recompute when document association mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedEntity, model, ifcDataStore, mutationViews, mutationVersion],
  );
  const documents = documentData.rows;

  const entityRelationships = useMemo(() => {
    if (!selectedEntity || lookupExpressId === null) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    const rels = relationshipsForSelection(overlayAwareQuery.relationships, selectedEntity, lookupExpressId);
    const totalCount = rels.voids.length + rels.fills.length + rels.groups.length + rels.connections.length + (rels.relations?.length ?? 0);
    return totalCount > 0 || relationshipPopulationUnavailable(dataStore as IfcDataStore, mutationViews.get(normModelId(selectedEntity.modelId) ?? '')) ? rels : null;
    // Recompute when relationship mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, lookupExpressId, model, ifcDataStore, mutationViews, mutationVersion, overlayAwareQuery]);

  const scheduleData = useViewerStore((s) => s.scheduleData);
  const selectedTaskGlobalIds = useViewerStore((s) => s.selectedTaskGlobalIds);
  const singleSelectedTaskGlobalId = useMemo(
    () => (selectedTaskGlobalIds.size !== 1 ? null : selectedTaskGlobalIds.values().next().value ?? null),
    [selectedTaskGlobalIds],
  );
  const scheduleIsGenerated = useMemo(
    () => !!scheduleData && scheduleData.tasks.length > 0 && scheduleData.tasks.some((task) => !task.expressId || task.expressId <= 0),
    [scheduleData],
  );
  const selectedEntityGlobalId = useMemo(() => {
    if (!selectedEntity) return null;
    if (entityNode?.globalId) return entityNode.globalId;
    return ((model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null)?.entities?.getGlobalId?.(selectedEntity.expressId) ?? null;
  }, [selectedEntity, entityNode, model, ifcDataStore]);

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

  const structuralData = useMemo(() => {
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    const id = selectedEntity?.modelId === 'legacy' ? '__legacy__' : (model?.id ?? selectedEntity?.modelId);
    const out = effectiveStructuralData(dataStore as IfcDataStore, id ? mutationViews.get(id) : undefined);
    return out.hasStructural ? out : null;
    // Recompute when structural overlay mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, ifcDataStore, selectedEntity?.modelId, mutationViews, mutationVersion]);

  const hasStructuralForSelection = useMemo(
    () => !!selectedEntity && !!structuralCardSubject(structuralData, selectedEntity.expressId, selectedEntityGlobalId),
    [selectedEntity, structuralData, selectedEntityGlobalId],
  );

  const quantityUnitContext = useCurrentProjectUnits(
    (model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null,
    mutationViews.get(normModelId(selectedEntity?.modelId) ?? '__legacy__'),
    selectedEntity?.expressId,
  );
  const projectUnits = quantityUnitContext.value ?? ProjectUnits.empty();

  const typeProperties = useMemo(() => {
    if (!selectedEntity) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    return effectiveTypeProperties(dataStore as IfcDataStore, selectedEntity.expressId, mutationViews.get(normModelId(selectedEntity.modelId) ?? ''));
    // Recompute when type property mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, model, ifcDataStore, mutationViews, mutationVersion]);

  const { occurrenceProperties, inheritedTypeProperties } = useMemo(() => {
    const occ: PropertySet[] = properties.map((p) => ({ ...p, source: 'instance' as const }));
    if (!typeProperties || typeProperties.psets.length === 0) return { occurrenceProperties: occ, inheritedTypeProperties: [] as PropertySet[] };
    return { occurrenceProperties: occ, inheritedTypeProperties: typeProperties.psets.map((tp) => ({ ...tp, source: 'type' as const })) };
  }, [properties, typeProperties]);

  const typeEditImpact = useMemo(() => {
    if (!editMode || !selectedEntity) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore?.relationships) return null;
    const view = mutationViews.get(normModelId(selectedEntity.modelId) ?? '');
    if (isTypeEntity) {
      const typeId = selectedEntity.expressId;
      return {
        mode: 'type' as const, typeId, typeName: dataStore.entities.getName(typeId),
        typeEntityName: view?.getNewEntity(typeId)?.type ?? dataStore.entities.getTypeName(typeId),
        affectedCount: liveTypeOccurrences(dataStore as IfcDataStore, view, typeId).length,
      };
    }
    if (typeProperties && inheritedTypeProperties.length > 0) {
      return {
        mode: 'inherited' as const, typeId: typeProperties.typeId, typeEntityName: typeProperties.typeEntityName, typeName: typeProperties.typeName,
        affectedCount: liveTypeOccurrences(dataStore as IfcDataStore, view, typeProperties.typeId).length,
        occurrenceId: selectedEntity.expressId,
      };
    }
    return null;
  }, [editMode, selectedEntity, model, ifcDataStore, isTypeEntity, typeProperties, inheritedTypeProperties, mutationViews]);

  const mergedProperties: PropertySet[] = useMemo(() => [...occurrenceProperties, ...inheritedTypeProperties], [occurrenceProperties, inheritedTypeProperties]);
  const inheritedFrom = useMemo(() => (typeProperties && !isTypeEntity ? {
    typeId: typeProperties.typeId, typeName: typeProperties.typeName,
    psetNames: typeProperties.psets.map((p) => p.name).filter((n) => !occurrenceProperties.some((o) => o.name === n)),
  } : null), [typeProperties, occurrenceProperties, isTypeEntity]);

  const existingProps = useMemo(() => {
    const keys = new Set<string>();
    for (const pset of mergedProperties) for (const prop of pset.properties) keys.add(memberKey(pset.name, prop.name));
    return keys;
  }, [mergedProperties]);
  const existingQuants = useMemo(() => {
    const keys = new Set<string>();
    for (const qset of quantities) for (const q of qset.quantities) keys.add(memberKey(qset.name, q.name));
    return keys;
  }, [quantities]);
  const existingAttributeNames = useMemo(() => {
    const names = new Set<string>();
    for (const attr of attributes) if (attr.value) names.add(attr.name);
    return names;
  }, [attributes]);

  return {
    entityNode, assemblyParent, overlayEntity, overlayAttr, isTypeEntity, selectedMaterialId,
    occurrenceQuantities, quantities, inheritedTypeQuantities, attributes, postalAddress, classifications,
    materialInfos, materialProperties, documentData, documents, entityRelationships,
    scheduleData, singleSelectedTaskGlobalId, scheduleIsGenerated, selectedEntityGlobalId,
    hasScheduleForSelection, structuralData, hasStructuralForSelection, quantityUnitContext,
    projectUnits, typeProperties, occurrenceProperties, inheritedTypeProperties, typeEditImpact,
    mergedProperties, inheritedFrom, existingProps, existingQuants, existingAttributeNames,
  };
}
