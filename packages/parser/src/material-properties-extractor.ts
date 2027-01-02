/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor } from './entity-extractor.js';
import { getReference } from './attribute-helpers.js';
import { iterateEffectiveEntities } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { copyParsedExtras, parsePropertyValue, parsePropertyValueWithComplex, type ExtractedProperty } from './property-value-parser.js';
import { resolvePropertyUnit } from './property-unit.js';
import { ComplexPropertyBudget } from './property-complex-value.js';
import { readMaterialDefinition, type MaterialDefinition } from './material-members.js';
import { collectMaterialLeaves, getMaterialDisplay } from './material-resolver.js';
import type { IfcEntity } from './types.js';
import { materialAssignmentState, materialRecordReader, type MaterialReadView } from './material-overlay.js';

export interface MaterialPsetGroup {
    materialId: number;
    materialName: string;
    psets: Array<{ name: string; properties: Array<ExtractedProperty> }>;
}

// ============================================================================
// Material Property Set Extraction (issue #978)
//
// Material psets are attached to an IfcMaterial via IfcMaterialProperties
// (the material's `Material` attribute points back to the material), NOT via
// IfcRelDefinesByProperties — so they never appear in `onDemandPropertyMap`.
// We build a reverse index (materialId -> material psets) by scanning every
// *MaterialProperties entity once, then resolve it for the selected element's
// underlying materials.
// ============================================================================

interface MaterialPsetEntry { name: string; properties: MaterialPsetGroup['psets'][number]['properties'] }

/** Structural overlay shape accepted by live on-demand parser reads. */
export interface MaterialPropertiesView extends MaterialReadView {}

const materialPropertyIndexCache = new WeakMap<IfcDataStore, Map<number, MaterialPsetEntry[]>>();
const materialPropertyOverlayCache = new WeakMap<IfcDataStore, WeakMap<object, { revision: number; index: Map<number, MaterialPsetEntry[]> }>>();

/** Resolve an entity ref from the primary index, falling back to deferred atoms. */
function refFromStore(store: IfcDataStore, id: number) {
    // @raw-entity-enumeration-ok resolve one caller-supplied express id to its source byte span
    return store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
}

/**
 * Resolve the (materialId, propsList, psetName) triple for a *MaterialProperties
 * entity, dispatching on its concrete class rather than guessing attribute
 * positions. The two generic forms that carry an IfcProperty list are handled:
 *   - IfcMaterialProperties      (IFC4+):  [Name, Description, Properties, Material]
 *   - IfcExtendedMaterialProperties (IFC2x3): [Material, ExtendedProperties, Description, Name]
 * The typed IFC2x3 subtypes (IfcMechanicalMaterialProperties, IfcThermalMaterialProperties,
 * …) expose domain-specific scalar fields instead of a generic property list and
 * are not surfaced (returns null) — they are not the Pset_Material* this targets.
 */
function readMaterialPropsEntity(
    typeKey: string,
    attrs: readonly unknown[],
    entityType: string,
): { materialId: number; propsList: unknown[]; psetName: string } | null {
    let materialId: unknown;
    let propsList: unknown;
    let name: unknown;

    if (typeKey === 'IFCMATERIALPROPERTIES') {
        name = attrs[0]; propsList = attrs[2]; materialId = attrs[3];
    } else if (typeKey === 'IFCEXTENDEDMATERIALPROPERTIES') {
        materialId = attrs[0]; propsList = attrs[1]; name = attrs[3];
    } else {
        return null; // typed IFC2x3 scalar subtype — no generic property list
    }

    const resolvedMaterialId = getReference(materialId);
    if (resolvedMaterialId === undefined || !Array.isArray(propsList)) return null;
    const psetName = typeof name === 'string' && name ? name : (entityType || 'Material Properties');
    return { materialId: resolvedMaterialId, propsList, psetName };
}

/**
 * Build (and memoise) the model-wide map of materialId -> property sets defined
 * via IfcMaterialProperties / IfcExtendedMaterialProperties. These reference the
 * material directly (not through IfcRelDefinesByProperties), so they are found by
 * scanning every *MaterialProperties entity once.
 */
function getMaterialPropertyIndex(store: IfcDataStore, view?: MaterialPropertiesView | null, revision?: number): Map<number, MaterialPsetEntry[]> {
    revision = view?.getMutationRevision?.() ?? revision;
    const overlayCache = view ? materialPropertyOverlayCache.get(store) : undefined;
    const cached = view
        ? revision === undefined ? undefined : overlayCache?.get(view)?.revision === revision
            ? overlayCache.get(view)?.index : undefined
        : materialPropertyIndexCache.get(store);
    if (cached) return cached;

    const index = new Map<number, MaterialPsetEntry[]>();
    // @raw-entity-enumeration-ok source-index presence selects the source-byte path; overlay-created rows are handled by the branch below
    if ((!store.source?.length && !view?.getNewEntities().length) || !store.entityIndex?.byType) {
        if (!view) materialPropertyIndexCache.set(store, index);
        return index;
    }

    const extractor = new EntityExtractor(store.source);
    // One complex-property budget for the whole index, sized to the model
    // (#7675), not one per property.
    const complexBudget = ComplexPropertyBudget.forInput(store.source?.length ?? 0);
    const wantedTypes = ['IFCMATERIALPROPERTIES', 'IFCEXTENDEDMATERIALPROPERTIES'];
    const sourceIds = new Set<number>();
    for (const type of wantedTypes) {
        // @raw-entity-enumeration-ok collect source candidate ids only; iterateEffectiveEntities below applies the live overlay
        for (const id of store.entityIndex.byType.get(type) ?? []) sourceIds.add(id);
    }
    for (const [id, mutation] of view?.getTypeMutations?.() ?? []) {
        if (wantedTypes.includes(mutation.newType.toUpperCase())) sourceIds.add(id);
    }
    const read = materialRecordReader(store, view);
    const readEffective = (id: number): IfcEntity | undefined => {
        const record = read(id);
        return record ? { expressId: id, type: record.type, attributes: record.attributes as IfcEntity['attributes'] } : undefined;
    };

    for (const row of iterateEffectiveEntities(store, view, wantedTypes, sourceIds)) {
            const matPropsId = row.expressId;
            const entity = readEffective(matPropsId);
            const attrs = entity?.attributes;
            if (!attrs) continue;

            const parsed = readMaterialPropsEntity(row.type, attrs, entity!.type);
            if (!parsed) continue;

            const properties: MaterialPsetEntry['properties'] = [];
            for (const member of parsed.propsList) {
                const propRef = getReference(member);
                if (propRef === undefined) continue;
                if (view?.isDeleted(propRef)) continue;
                const propRefEntity = refFromStore(store, propRef);
                const propType = view?.getTypeMutations?.().get(propRef)?.newType
                    ?? propRefEntity?.type
                    ?? view?.getNewEntity?.(propRef)?.type;
                if (!propType) continue;
                const propEntity = readEffective(propRef);
                if (!propEntity) continue;
                const propAttrs = propEntity.attributes || [];
                const propName = typeof propAttrs[0] === 'string' ? propAttrs[0] : '';
                if (!propName) continue;
                const pv = propRefEntity && store.source?.length
                    ? parsePropertyValueWithComplex(store, extractor, propEntity, complexBudget)
                    : parsePropertyValue(propEntity);
                const entry: MaterialPsetEntry['properties'][number] = {
                    name: propName,
                    type: pv.type,
                    value: pv.value,
                };
                copyParsedExtras(entry, pv);
                // Same own-Unit read as the element property reader (#12550).
                // The live overlay's unit edits count here too: the unit record is read through the same effective reader.
                // Exporters also encode MassDensity as a plain IFCREAL. Its
                // explicit unit must still describe mass per volume (#16154).
                const measure = parsed.psetName.trim().toLowerCase() === 'pset_materialcommon'
                    && propName.trim().toLowerCase() === 'massdensity' ? 'IFCMASSDENSITYMEASURE' : pv.dataType;
                const unit = resolvePropertyUnit(store, extractor, propEntity.type, propAttrs, measure, undefined, view ? id => read(id) : undefined);
                if (unit) entry.unit = unit.symbol;
                if (unit?.siScale !== undefined) entry.unitSiScale = unit.siScale;
                if (unit?.siOffset !== undefined) entry.unitSiOffset = unit.siOffset;
                properties.push(entry);
            }
            if (properties.length === 0) continue;

            let list = index.get(parsed.materialId);
            if (!list) { list = []; index.set(parsed.materialId, list); }
            list.push({ name: parsed.psetName, properties });
    }

    if (view && revision !== undefined) {
        let cache = materialPropertyOverlayCache.get(store);
        if (!cache) { cache = new WeakMap(); materialPropertyOverlayCache.set(store, cache); }
        cache.set(view, { revision, index });
    } else if (!view) materialPropertyIndexCache.set(store, index);
    return index;
}

/** Build pset groups for a set of candidate material ids using the reverse index. */
function buildMaterialPsetGroups(store: IfcDataStore, materialIds: number[], view?: MaterialPropertiesView | null, revision?: number,
    index = getMaterialPropertyIndex(store, view, revision),
): MaterialPsetGroup[] {
    if (index.size === 0) return [];

    const groups: MaterialPsetGroup[] = [];
    const seen = new Set<number>();
    for (const matId of materialIds) {
        if (seen.has(matId)) continue;
        seen.add(matId);
        const entries = index.get(matId);
        if (!entries || entries.length === 0) continue;
        const { name } = getMaterialDisplay(store, matId, view);
        groups.push({
            materialId: matId,
            materialName: name,
            psets: entries.map((e) => ({ name: e.name, properties: e.properties })),
        });
    }
    return groups;
}

// The property index already has exactly the lifetime of a store and edit revision.
// Decode a shared set once, without resolving lengths or reading occurrence quantities.
const definitionsByIndex = new WeakMap<Map<number, MaterialPsetEntry[]>, Map<number, MaterialDefinition>>();

interface DensityInputs {
    groups: MaterialPsetGroup[];
    members: MaterialDefinition['members'];
    complete: boolean;
    wholeSetId?: number;
    single?: boolean;
}

/**
 * @internal The viewer needs even the members with no properties. Keep the
 * definition cache on the same edit revision as the panel's property index.
 */
export function materialDensityInputs(store: IfcDataStore, entityId: number, view?: MaterialPropertiesView | null, revision?: number): DensityInputs {
    const state = materialAssignmentState(store, entityId, view);
    const { defIds } = state;
    const members: MaterialDefinition['members'][number][] = [];
    if (!defIds.length) return { groups: [], members, complete: false, wholeSetId: undefined };
    const index = getMaterialPropertyIndex(store, view, revision);
    let cache = definitionsByIndex.get(index);
    if (!cache) { cache = new Map(); definitionsByIndex.set(index, cache); }
    const read = materialRecordReader(store, view);
    const candidates = new Set(defIds);
    let complete = state.complete && !store.relationshipsPending;
    let wholeSetId: number | undefined;
    for (const id of defIds) {
        const definition = cache.get(id) ?? readMaterialDefinition(read, id, 'strict');
        cache.set(id, definition);
        if (definition.unresolved || !definition.members.length) complete = false;
        if (definition.members[0]?.kind === 'constituent') {
            // An explicitly incomplete set cannot stand for the whole volume,
            // even when every listed constituent has the same density.
            const sum = definition.members.reduce((n, part) => n + (part.fraction ?? 0), 0);
            if (sum > 1 + 1e-9 || (sum < 1 - 1e-9 && !definition.needsWidths)) complete = false;
        }
        if (definition.setId !== undefined) candidates.add(definition.setId);
        if (complete && defIds.length === 1 && definition.setId !== undefined) {
            wholeSetId = definition.setId;
        }
        for (const member of definition.members) {
            if (member.materialId === null) complete = false;
            else candidates.add(member.materialId);
            if (member.memberId !== undefined) candidates.add(member.memberId);
            members.push(member);
        }
    }
    const groups = buildMaterialPsetGroups(store, [...candidates], view, revision, index);
    return { groups, members, complete, wholeSetId, single: defIds.length === 1 };
}

/**
 * Material property sets associated with a selected element, resolved through
 * its material association. Fans out a layer/profile/constituent set to its
 * member IfcMaterials (where Pset_Material* typically lives) and also checks
 * the set definition itself. Returns one group per material that has psets.
 */
export function extractMaterialPropertiesOnDemand(store: IfcDataStore, entityId: number, view?: MaterialPropertiesView | null, revision?: number): MaterialPsetGroup[] {
    // Every association, not just the primary — psets on a second
    // IfcRelAssociatesMaterial's definition were previously invisible.
    const { defIds } = materialAssignmentState(store, entityId, view);
    if (defIds.length === 0) return [];
    const ids: number[] = [];
    for (const defId of defIds) {
        ids.push(defId, ...collectMaterialLeaves(store, defId, view).map((l) => l.id));
    }
    return buildMaterialPsetGroups(store, ids, view, revision);
}

/**
 * Material property sets for a directly-selected material entity (the Materials
 * hierarchy tab). Includes the material's own psets plus, when it is a set
 * definition, those of its member materials.
 */
export function extractMaterialPropertiesForMaterialId(store: IfcDataStore, materialId: number, view?: MaterialPropertiesView | null, revision?: number): MaterialPsetGroup[] {
    const leafIds = collectMaterialLeaves(store, materialId, view).map((l) => l.id);
    return buildMaterialPsetGroups(store, [materialId, ...leafIds], view, revision);
}
