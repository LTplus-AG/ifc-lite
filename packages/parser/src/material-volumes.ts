/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edgeSurvives, QuantityType, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { REL_TYPE_MAP } from './columnar-parser-indexes.js';
import { hasCurrentType, quantitySetInventoryDiffers, readCurrentTypeQuantitiesVisiting } from './current-type-quantities.js';
import { readCurrentEntityQuantities } from './current-occurrence-quantities.js';
import { liveProjectIds, MAX_PROJECTS, readCurrentProjectUnits } from './current-project-units.js';
import { SOURCE_ONLY_VIEW, type MetadataReadView } from './effective-metadata-record.js';
import {
    constituentMemberKey, createConstituentWidthCollector,
    selectSingleConstituentWidth, type ConstituentWidthEntry,
} from './material-constituent-widths.js';
import { readMaterialDefinition, weightMaterialMembers, type MaterialDefinition, type MaterialMember } from './material-members.js';
import { materialAssignmentState, materialRecordReader, type MaterialReadView, type MaterialRecordReader } from './material-overlay.js';
import { selectionRelationshipEditIds } from './selection-relationship-edits.js';
import { selectionRelationshipOverlay } from './selection-relationship-overlay.js';
import { resolveOwningIfcProjectId, type RelatedLookup } from './owning-project.js';
import { firstIdByByteOffset } from './file-order.js';
import { ProjectUnits } from './project-units.js';
import { missingMeasurements, projectUnitSiScale, quantitySiScale, type CollectedQuantity, type CollectedQuantitySet, type ComplexVisitor } from './quantity-collect.js';

export interface MaterialVolumeShare extends MaterialMember {
    /** Cubic metres, or null if the element has no convertible volume. */
    volume: number | null;
}

export interface MaterialVolumeAssociation {
    definitionId: number;
    shares: readonly MaterialVolumeShare[];
    unresolved: boolean;
}

export interface ElementMaterialVolumes {
    entityId: number;
    /** Cubic metres. A measured zero is distinct from a missing volume. */
    elementVolume: number | null;
    volumeSource: 'NetVolume' | 'GrossVolume' | null;
    associations: readonly MaterialVolumeAssociation[];
    /** False for unresolved materials, a refused quantity read, pending relationships, a material-only view, or a source-less
     * server store. Server quantities retain raw values without the unit
     * references needed to convert them, so their volumes are null. */
    complete: boolean;
}

// Material-only facades lack the mutation readers required by the metadata APIs.
function hasMetadata(view: MaterialReadView): view is MetadataReadView {
    return !!(view.getNewEntity && view.getPositionalMutationsForEntity &&
        view.getAttributeMutationsForEntity && view.getMutationRevision);
}

interface ResolvedMaterialUnits {
    volumeUnits: ProjectUnits | null;
    volumeRefused: boolean;
    lengthUnits: ProjectUnits | null;
    lengthRefused: boolean;
}

interface VolumeCache {
    source: IfcDataStore['source'];
    revision: number | undefined;
    units: Map<number | undefined, ResolvedMaterialUnits>;
    ownership?: RelatedLookup;
    projects?: Map<string, number[]>;
    definitions: Map<number, MaterialDefinition>;
    read?: MaterialRecordReader;
}

const caches = new WeakMap<IfcDataStore, WeakMap<MaterialReadView | IfcDataStore, VolumeCache>>();

function volumeCache(store: IfcDataStore, view?: MaterialReadView | null): VolumeCache {
    let views = caches.get(store);
    if (!views) { views = new WeakMap(); caches.set(store, views); }
    const revision = view?.getMutationRevision?.();
    const key = view ?? store;
    const cached = views.get(key);
    if (cached && cached.revision === revision && cached.source === store.source) return cached;
    const fresh: VolumeCache = { source: store.source, revision, units: new Map(), definitions: new Map() };
    // A mutable view without a revision cannot reliably invalidate its entries.
    if (!view || revision !== undefined) views.set(key, fresh);
    return fresh;
}

// Built lazily on the first ownership hop, only for multi-project stores.
function currentOwnership(store: IfcDataStore, view: MetadataReadView): RelatedLookup {
    const isDeleted = (id: number) => view.isDeleted(id);
    const overlay = selectionRelationshipOverlay(store, view, {
        createdEntities: () => view.getNewEntities(),
        mutatedEntityIds: () => {
            const edits = selectionRelationshipEditIds(store, view);
            if (view.getAttributeOverrideEntityIds || view.getEffectiveChanges) return edits;
            // Partial views cannot list edits. Resolve all possible ownership rows once per revision.
            const types = ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELAGGREGATES', 'IFCRELNESTS', 'IFCRELDEFINESBYTYPE'];
            // @raw-entity-enumeration-ok source relationship candidates are resolved through the effective overlay
            return [...edits, ...types.flatMap(type => store.entityIndex.byType.get(type) ?? [])];
        },
        namedAttributes: id => view.getAttributeMutationsForEntity(id).map(row => [row.name, row.value] as const),
        positionalAttributes: id => view.getPositionalMutationsForEntity(id) ?? [],
        entityType: id => view.getTypeMutations?.().get(id)?.newType,
        isDeleted,
    });
    const superseded = (id: number) => isDeleted(id) || overlay.supersededSourceIds.has(id);
    // Index edited edges by endpoint once, so each ownership hop is a lookup, not a scan.
    const edited = new Map<string, number[]>();
    const add = (key: string, target: number) => {
        const targets = edited.get(key);
        if (targets) targets.push(target); else edited.set(key, [target]);
    };
    for (const relation of overlay.relationships) {
        // Key by the parser's own mapping, which files IfcRelNests under Aggregates.
        const type = REL_TYPE_MAP[relation.relationshipType.toUpperCase()];
        if (type === undefined) continue;
        for (const relating of relation.relating) for (const related of relation.related) {
            add(`${relating}|${type}|forward`, related);
            add(`${related}|${type}|inverse`, relating);
        }
    }
    return { getRelated(id, type, direction) {
        const saved = store.relationships[direction].getEdges(id, type)
            .filter(edge => !isDeleted(edge.target) && edgeSurvives(edge, superseded)).map(edge => edge.target);
        const current = edited.get(`${id}|${type}|${direction}`) ?? [];
        return saved.concat(current.filter(target => !isDeleted(target)));
    } };
}

const volumeUnitTypes = new Set(['VOLUMEUNIT']);
const lengthUnitTypes = new Set(['LENGTHUNIT']);

function projectUnits(store: IfcDataStore, id: number, baseId: number, cache: VolumeCache, view?: MetadataReadView): ResolvedMaterialUnits {
    if (view && !cache.projects) {
        const ids = liveProjectIds(store, view, MAX_PROJECTS);
        cache.projects = new Map([['IFCPROJECT', ids]]);
    }
    // @raw-entity-enumeration-ok byId serves point lookups of ids the live graph selected; byType is replaced by the live project list above
    const index = cache.projects ? { byId: store.entityIndex.byId, byType: cache.projects } : store.entityIndex;
    let project: number | undefined;
    if ((index.byType.get('IFCPROJECT')?.length ?? 0) > 1) {
        const graph = view ? (cache.ownership ??= currentOwnership(store, view)) : store.relationships;
        project = resolveOwningIfcProjectId(index, graph, id);
        // Only an unplaced alias inherits its base's project. An orphaned
        // containment or decomposition chain leaves the project unknown.
        if (project === undefined && id !== baseId
            && !graph?.getRelated(id, RelationshipType.ContainsElements, 'inverse').length
            && !graph?.getRelated(id, RelationshipType.Aggregates, 'inverse').length) {
            project = resolveOwningIfcProjectId(index, graph, baseId);
        }
        if (project === undefined) return { volumeUnits: null, volumeRefused: true, lengthUnits: null, lengthRefused: true };
    }
    const cached = cache.units.get(project);
    if (cached) return cached;
    let result = readMaterialUnits(store, project, view);
    // @raw-entity-enumeration-ok source byteOffset of IfcProject ids already selected for this volume read; overlay membership is not inferred here
    const own = project ?? firstIdByByteOffset(index.byType.get('IFCPROJECT'), store.entityIndex.byId);
    // @raw-entity-enumeration-ok the first project of the file as loaded; when it is deleted now, its units are refused
    const first = firstIdByByteOffset(store.entityIndex.byType.get('IFCPROJECT'), store.entityIndex.byId) ?? own;
    if (own !== first && result.lengthUnits?.isOmitted('LENGTHUNIT')) {
        // A project without a length unit is read in the units of the file, as in `ProjectUnits.withFileUnits`.
        const file = readMaterialUnits(store, first, view);
        const ownVolume = result.volumeRefused || result.volumeUnits?.resolvedForUnitType('VOLUMEUNIT') !== undefined;
        result = ownVolume ? { ...file, volumeUnits: result.volumeUnits, volumeRefused: result.volumeRefused } : file;
    }
    cache.units.set(project, result);
    return result;
}

function readMaterialUnits(store: IfcDataStore, project: number | undefined, view?: MetadataReadView): ResolvedMaterialUnits {
    const volumeCurrent = readCurrentProjectUnits(store, view, project, volumeUnitTypes);
    const hasExplicitVolume = volumeCurrent.status === 'available'
        && volumeCurrent.value?.resolvedForUnitType('VOLUMEUNIT') !== undefined;
    const lengthCurrent = readCurrentProjectUnits(store, view, project, lengthUnitTypes);
    const volumeUnits = volumeCurrent.status === 'unavailable' ? null
        : hasExplicitVolume ? volumeCurrent.value
        : lengthCurrent.status === 'available' ? lengthCurrent.value : null;
    const volumeRefused = volumeCurrent.status === 'unavailable'
        || (!hasExplicitVolume && lengthCurrent.status === 'unavailable');
    const lengthUnits = lengthCurrent.status === 'available' ? lengthCurrent.value : null;
    const lengthRefused = lengthCurrent.status === 'unavailable'
        || (lengthUnits !== null && Number.isNaN(projectUnitSiScale(lengthUnits, 'LENGTHUNIT')));
    return { volumeUnits, volumeRefused, lengthUnits, lengthRefused };
}

const emptyUnits = ProjectUnits.empty();

function siValue(quantity: CollectedQuantity, units: ProjectUnits | null): number | undefined {
    if (missingMeasurements.has(quantity)) return undefined;
    if (!units && quantity.explicitUnitSiScale === undefined) return undefined;
    const scale = quantitySiScale(quantity, units ?? emptyUnits);
    const value = quantity.value * scale;
    return scale > 0 && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function volumeFrom(sets: CollectedQuantitySet[], units: ProjectUnits | null, refuse: () => void) {
    for (const volumeSource of ['NetVolume', 'GrossVolume'] as const) {
        for (const set of sets) {
            for (const quantity of set.quantities) {
                if (quantity.type !== QuantityType.Volume || quantity.name !== volumeSource) continue;
                const elementVolume = siValue(quantity, units);
                if (elementVolume !== undefined) return { elementVolume, volumeSource };
                // Neither is a volume whose unit, its own or the project's, cannot be read.
                if (Number.isNaN(quantitySiScale(quantity, units ?? emptyUnits))) refuse();
            }
        }
    }
    return null;
}


function widthCollector(units: ProjectUnits | null, allowedKeys: ReadonlySet<string>) {
    const collector = createConstituentWidthCollector(allowedKeys);
    const visit: ComplexVisitor = (name, children, _source, discrimination, groupId) => {
        collector.visitGroup(name, discrimination, () => selectSingleConstituentWidth(
            children,
            q => q.type === QuantityType.Length,
            q => q.name,
            q => siValue(q, units),
        ), groupId);
    };
    return { widths: collector.entries, visit };
}

const hasDeclaredWidth = (entry?: ConstituentWidthEntry) => entry !== undefined && entry !== 'no-width';

/** Each association independently apportions the full element volume.
 * IfcMaterialProfileSetUsageTapering reads both ForProfileSet and ForProfileEndSet and
 * marks the association unresolved (complete: false) rather than guessing taper proportions. */
export function extractMaterialVolumes(
    store: IfcDataStore, entityId: number, view?: MaterialReadView | null,
): ElementMaterialVolumes {
    const baseId = view?.resolveBaseEntityId?.(entityId) ?? entityId;
    const metadata = view && hasMetadata(view) ? view : undefined;
    const effectiveView = metadata ?? SOURCE_ONLY_VIEW;
    const cache = volumeCache(store, view);
    const hasSource = Boolean(store.source?.length);
    const { volumeUnits, volumeRefused, lengthUnits, lengthRefused } = hasSource
        ? projectUnits(store, entityId, baseId, cache, metadata)
        : { volumeUnits: null, volumeRefused: false, lengthUnits: null, lengthRefused: false };
    const state = materialAssignmentState(store, entityId, view ?? SOURCE_ONLY_VIEW);
    const definitions = state.defIds.map(id => {
        const cached = cache.definitions.get(id);
        if (cached) return cached;
        cache.read ??= materialRecordReader(store, view);
        const definition = readMaterialDefinition(cache.read, id, 'strict');
        cache.definitions.set(id, definition);
        return definition;
    });
    const eligibleWidthKeys = new Set<string>();
    for (const def of definitions) {
        for (const key of def.uniqueConstituentKeys) eligibleWidthKeys.add(key);
    }
    const collector = hasSource && definitions.some(def => def.needsWidths)
        ? widthCollector(lengthUnits, eligibleWidthKeys) : undefined;
    const occurrence = hasSource ? readCurrentEntityQuantities(store, entityId, baseId, effectiveView, collector?.visit) : null;
    const hasLayers = definitions.some(def => def.members.some(member => member.kind === 'layer'));
    // Occurrence reads use the saved inventory. Report both attached and detached sets.
    let refused = volumeRefused || (hasLayers && lengthRefused) || (occurrence?.refused ?? false)
        || (hasSource && quantitySetInventoryDiffers(store, [entityId, baseId], effectiveView, occurrence?.ids ?? []));
    const refuse = () => { refused = true; };
    let volume = occurrence ? volumeFrom(occurrence.sets, volumeUnits, refuse) : null;
    // Width precedence is per constituent name: a name with any declared
    // occurrence width (usable or refused) stays on the occurrence, and
    // the type supplies only unique constituent names the occurrence lacks.
    const missingWidths = collector && definitions.some(def => def.needsWidths && def.members.some(member => {
        if (member.kind !== 'constituent' || member.fraction !== undefined) return false;
        const key = constituentMemberKey(member.memberName, member.materialName);
        return def.uniqueConstituentKeys.has(key) && !hasDeclaredWidth(collector.widths.get(key));
    }));
    if (hasSource && (!volume || missingWidths)) {
        const inherited = missingWidths ? widthCollector(lengthUnits, eligibleWidthKeys) : undefined;
        // Admit complex members on flat type reads (the public flat API refuses them, #7353),
        // and visit complex groups only when constituent widths are needed.
        // An edited occurrence can carry its own type relationship; fall back to its saved base.
        let type = readCurrentTypeQuantitiesVisiting(store, metadata ? entityId : baseId, effectiveView, inherited?.visit);
        // Only an alias with no type of its own; a current type with no quantities is an answer.
        if (metadata && baseId !== entityId && !type.value && type.status === 'available' && !hasCurrentType(store, entityId, metadata)) {
            type = readCurrentTypeQuantitiesVisiting(store, baseId, metadata, inherited?.visit);
        }
        refused ||= type.status !== 'available';
        volume ??= volumeFrom(type.value?.quantities ?? [], volumeUnits, refuse);
        if (collector && inherited) for (const [key, entry] of inherited.widths) {
            if (hasDeclaredWidth(collector.widths.get(key))) continue;
            collector.widths.set(key, entry);
        }
    }
    const elementVolume = volume?.elementVolume ?? null;
    const lengthScale = lengthUnits && !lengthRefused ? projectUnitSiScale(lengthUnits, 'LENGTHUNIT') : undefined;
    const associations = definitions.map((definition, index): MaterialVolumeAssociation => {
        const { members, unresolved, widthRefused } = weightMaterialMembers(definition, lengthScale, collector?.widths);
        refused ||= widthRefused;
        const shares = members.map(member => ({
            ...member, volume: elementVolume === null ? null : elementVolume * member.fraction,
        }));
        return { definitionId: state.defIds[index], shares, unresolved };
    });
    return {
        entityId, elementVolume, volumeSource: volume?.volumeSource ?? null, associations,
        complete: hasSource && !store.relationshipsPending && (!view || !!metadata) && !refused
            && state.complete && associations.every(association => !association.unresolved),
    };
}
