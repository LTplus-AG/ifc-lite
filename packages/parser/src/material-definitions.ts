/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The existing native material shape decoder, fed by canonical effective records (#7119). */
import { getBoolean, getNumber, getReference } from './attribute-helpers.js';
import { isDecodedTyped } from './decoded-step-kind.js';
import { resolveEntityLengthUnitScale } from './unit-extractor.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { MaterialRecordReader } from './material-overlay.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';
import type { MaterialInfo, MaterialLayerInfo, MaterialProfileInfo, MaterialConstituentInfo } from './material-resolver.js';

/**
 * True when a set member's record is the expected entity or one of its schema
 * subtypes. `IfcMaterialLayerWithOffsets` and `IfcMaterialProfileWithOffsets`
 * (IFC4) are instances of `IfcMaterialLayer` / `IfcMaterialProfile`, so an
 * exact-name test dropped every member a tapered or offset layer set carried.
 */
export function isMaterialMemberOf(typeUpper: string, expectedUpper: string): boolean {
    return typeUpper === expectedUpper
        || getInheritanceChain(typeUpper).some((ancestor) => ancestor.toUpperCase() === expectedUpper);
}

/** Decode an IfcNormalisedRatioMeasure (bare or typed wrapper), rejecting values outside [0, 1]. */
export function decodeConstituentFraction(value: unknown): number | undefined {
    const raw = isDecodedTyped(value)
        && value[0].toUpperCase() === 'IFCNORMALISEDRATIOMEASURE' ? value[1] : value;
    const fraction = getNumber(raw);
    return fraction !== undefined && fraction >= 0 && fraction <= 1 ? fraction : undefined;
}

const TAPERING_PROFILE_SET_ENDPOINTS = [[0, 'Start'], [3, 'End']] as const;

/**
 * Read the legal `IfcMaterialProfileSet` endpoints (`ForProfileSet`, `ForProfileEndSet`)
 * of an `IfcMaterialProfileSetUsageTapering`. Only a profile set is legal at either
 * endpoint; invalid or self-referential targets mark `unresolved` instead of recursing.
 */
export function readTaperingProfileSetEndpoints(
    read: MaterialRecordReader,
    attrs: readonly unknown[],
): { endpoints: Array<{ position: 'Start' | 'End'; setId: number }>; unresolved: boolean } {
    const endpoints: Array<{ position: 'Start' | 'End'; setId: number }> = [];
    let unresolved = false;
    for (const [slot, position] of TAPERING_PROFILE_SET_ENDPOINTS) {
        const id = getReference(attrs[slot]);
        if (!id || read(id)?.type.toUpperCase() !== 'IFCMATERIALPROFILESET') {
            unresolved = true;
            continue;
        }
        endpoints.push({ position, setId: id });
    }
    return { endpoints, unresolved };
}

/**
 * Resolve a material entity by ID, handling all IFC material types. `visited`
 * guards cyclic *Usage references; `originEntityId` (the calling element/type)
 * lets a layer's thickness resolve its own project's unit scale below.
 */
export function resolveMaterial(
    store: IfcDataStore,
    read: MaterialRecordReader,
    materialId: number,
    visited: Set<number> = new Set(), originEntityId?: number
): MaterialInfo | null {
    // Filtering references before decoding would silently renumber the
    // readable members of an incomplete aggregate.
    let unresolved = false;
    function* memberIds(slots: unknown, optional = false) {
        // A missing required aggregate is unreadable. An empty one, or an authored `$` for
        // an optional one, is a readable empty set, so the assignment stays visible (#3515).
        if (!Array.isArray(slots)) {
            if (!(optional && slots === null)) unresolved = true;
            return;
        }
        for (const [index, slot] of slots.entries()) {
            const id = getReference(slot);
            if (id === undefined) unresolved = true;
            else yield [index, id] as const;
        }
    }

    while (true) {
    if (visited.has(materialId)) return null;
    visited.add(materialId);

    const entity = read(materialId);
    if (!entity) return null;

    const typeUpper = entity.type.toUpperCase();
    const attrs = entity.attributes || [];

    if (typeUpper === 'IFCMATERIALLAYERSETUSAGE' || typeUpper === 'IFCMATERIALPROFILESETUSAGE') {
        const next = getReference(attrs[0]);
        if (next === undefined) return null;
        materialId = next; continue;
    }
    if (typeUpper === 'IFCMATERIALPROFILESETUSAGETAPERING') {
        // Only a set is legal at either endpoint. Never recurse into another
        // usage, even if a malformed file points back at this relationship.
        const { endpoints, unresolved: endpointUnresolved } = readTaperingProfileSetEndpoints(read, attrs);
        if (endpointUnresolved) unresolved = true;
        const profiles: MaterialProfileInfo[] = [];
        for (const { position, setId } of endpoints) {
            const set = resolveMaterial(store, read, setId, new Set(), originEntityId);
            // An endpoint without profiles is a gap, as the server counts it.
            if (!set?.profiles?.length || set.unresolved) unresolved = true;
            for (const profile of set?.profiles ?? []) profiles.push({ ...profile, position, setName: set?.name });
        }
        return { type: 'MaterialProfileSet', profiles, ...(unresolved ? { unresolved: true } : {}) };
    }

    // A material definition may be associated directly, without its usual
    // containing set. Reuse the set member decoder without inventing a name.
    switch (typeUpper) {
        case 'IFCMATERIAL': {
            // IfcMaterial: [Name, Description, Category]
            const tabular = attrs.length === 0 && store.sourceKind === 'tabular';
            return {
                type: 'Material',
                name: typeof attrs[0] === 'string' ? attrs[0] : (tabular ? store.entities?.getName(materialId) || undefined : undefined),
                description: typeof attrs[1] === 'string' ? attrs[1] : (tabular ? store.entities?.getDescription(materialId) || undefined : undefined),
                category: typeof attrs[2] === 'string' ? attrs[2] : undefined,
            };
        }

        case 'IFCMATERIALLAYERWITHOFFSETS':
        case 'IFCMATERIALLAYER':
        case 'IFCMATERIALLAYERSET': {
            const direct = typeUpper !== 'IFCMATERIALLAYERSET';
            // IfcMaterialLayerSet: [MaterialLayers, LayerSetName, Description]
            const layers: MaterialLayerInfo[] = [];

            for (const [index, layerId] of memberIds(direct ? [materialId] : attrs[0])) {
                // @raw-entity-enumeration-ok decode this material set's referenced layer record
                const layerRef = read(layerId);
                if (!layerRef || !isMaterialMemberOf(layerRef.type.toUpperCase(), 'IFCMATERIALLAYER')) { unresolved = true; continue; }
                const la = layerRef.attributes || [];
                // IfcMaterialLayer: [Material, LayerThickness, IsVentilated, Name, Description, Category, Priority]
                const matId = getReference(la[0]);
                let materialName: string | undefined;
                let materialCategory: string | undefined;
                if (matId && read(matId)?.type.toUpperCase() !== 'IFCMATERIAL') unresolved = true;
                if (matId) {
                    // @raw-entity-enumeration-ok decode the layer's referenced material record
                    const matRef = read(matId);
                    if (matRef?.type.toUpperCase() === 'IFCMATERIAL') {
                        const matEntity = matRef;
                        if (matEntity) {
                            materialName = typeof matEntity.attributes?.[0] === 'string' ? matEntity.attributes[0] : undefined;
                            materialCategory = typeof matEntity.attributes?.[2] === 'string' ? matEntity.attributes[2] : undefined;
                        }
                    }
                }

                // Convert raw IFC value to metres (a 60 mm slab must not read
                // "60.0 m"). `store.lengthUnitScale` answers for the file's
                // FIRST IfcProject only, wrong for a MergedExporter federated
                // layer in a LATER project — resolve per `originEntityId`.
                const rawThickness = getNumber(la[1]);
                const scale = originEntityId !== undefined ? resolveEntityLengthUnitScale(store.source, store.entityIndex, store.relationships, originEntityId) : (store.lengthUnitScale ?? 1);
                const thickness = rawThickness !== undefined ? rawThickness * scale : undefined;
                layers.push({
                    ...(index !== layers.length && { sourceIndex: index + 1 }),
                    materialName,
                    thickness,
                    isVentilated: getBoolean(la[2]),
                    name: typeof la[3] === 'string' ? la[3] : undefined,
                    category: typeof la[5] === 'string' ? la[5] : undefined,
                    materialCategory,
                });
            }

            return {
                type: 'MaterialLayerSet',
                name: !direct && typeof attrs[1] === 'string' ? attrs[1] : undefined,
                description: !direct && typeof attrs[2] === 'string' ? attrs[2] : undefined,
                layers, ...(unresolved ? { unresolved: true } : {}),
            };
        }

        case 'IFCMATERIALPROFILEWITHOFFSETS':
        case 'IFCMATERIALPROFILE':
        case 'IFCMATERIALPROFILESET': {
            const direct = typeUpper !== 'IFCMATERIALPROFILESET';
            // IfcMaterialProfileSet: [Name, Description, MaterialProfiles, CompositeProfile]
            const profiles: MaterialProfileInfo[] = [];

            for (const [index, profId] of memberIds(direct ? [materialId] : attrs[2])) {
                // @raw-entity-enumeration-ok decode this profile set's referenced profile record
                const profRef = read(profId);
                if (!profRef || !isMaterialMemberOf(profRef.type.toUpperCase(), 'IFCMATERIALPROFILE')) { unresolved = true; continue; }
                const pa = profRef.attributes || [];
                // IfcMaterialProfile: [Name, Description, Material, Profile, Priority, Category]
                const matId = getReference(pa[2]);
                let materialName: string | undefined;
                let materialCategory: string | undefined;
                if (matId && read(matId)?.type.toUpperCase() !== 'IFCMATERIAL') unresolved = true;
                if (matId) {
                    // @raw-entity-enumeration-ok decode the profile's referenced material record
                    const matRef = read(matId);
                    if (matRef?.type.toUpperCase() === 'IFCMATERIAL') {
                        const matEntity = matRef;
                        if (matEntity) {
                            materialName = typeof matEntity.attributes?.[0] === 'string' ? matEntity.attributes[0] : undefined;
                            materialCategory = typeof matEntity.attributes?.[2] === 'string' ? matEntity.attributes[2] : undefined;
                        }
                    }
                }

                const profileId = getReference(pa[3]);
                const shape = profileId ? read(profileId) : null;
                const isProfile = shape && isMaterialMemberOf(shape.type.toUpperCase(), 'IFCPROFILEDEF');
                profiles.push({
                    ...(index !== profiles.length && { sourceIndex: index + 1 }),
                    ...(isProfile ? {
                        profileId,
                        profileType: normalizeIfcTypeName(shape.type),
                        profileName: typeof shape.attributes[1] === 'string' ? shape.attributes[1] : undefined,
                    } : {}),
                    materialName,
                    name: typeof pa[0] === 'string' ? pa[0] : undefined,
                    category: typeof pa[5] === 'string' ? pa[5] : undefined,
                    materialCategory,
                });
            }

            return {
                type: 'MaterialProfileSet',
                name: !direct && typeof attrs[0] === 'string' ? attrs[0] : undefined,
                description: !direct && typeof attrs[1] === 'string' ? attrs[1] : undefined,
                profiles, ...(unresolved ? { unresolved: true } : {}),
            };
        }

        case 'IFCMATERIALCONSTITUENT':
        case 'IFCMATERIALCONSTITUENTSET': {
            const direct = typeUpper !== 'IFCMATERIALCONSTITUENTSET';
            // IfcMaterialConstituentSet: [Name, Description, MaterialConstituents]
            const constituents: MaterialConstituentInfo[] = [];

            for (const [index, constId] of memberIds(direct ? [materialId] : attrs[2], true)) {
                // @raw-entity-enumeration-ok decode this constituent set's referenced constituent record
                const constRef = read(constId);
                if (!constRef || !isMaterialMemberOf(constRef.type.toUpperCase(), 'IFCMATERIALCONSTITUENT')) { unresolved = true; continue; }
                const ca = constRef.attributes || [];
                // IfcMaterialConstituent: [Name, Description, Material, Fraction, Category]
                const matId = getReference(ca[2]);
                let materialName: string | undefined;
                let materialCategory: string | undefined;
                if (matId && read(matId)?.type.toUpperCase() !== 'IFCMATERIAL') unresolved = true;
                if (matId) {
                    // @raw-entity-enumeration-ok decode the constituent's referenced material record
                    const matRef = read(matId);
                    if (matRef?.type.toUpperCase() === 'IFCMATERIAL') {
                        const matEntity = matRef;
                        if (matEntity) {
                            materialName = typeof matEntity.attributes?.[0] === 'string' ? matEntity.attributes[0] : undefined;
                            // IfcMaterial: [Name, Description, Category] — IDS material
                            // checks consider both the constituent's own category AND
                            // the underlying IfcMaterial.Category as candidates for
                            // a value match.
                            materialCategory = typeof matEntity.attributes?.[2] === 'string' ? matEntity.attributes[2] : undefined;
                        }
                    }
                }

                constituents.push({
                    ...(index !== constituents.length && { sourceIndex: index + 1 }),
                    materialName,
                    name: typeof ca[0] === 'string' ? ca[0] : undefined,
                    fraction: decodeConstituentFraction(ca[3]),
                    category: typeof ca[4] === 'string' ? ca[4] : undefined,
                    materialCategory,
                });
            }

            return {
                type: 'MaterialConstituentSet',
                name: !direct && typeof attrs[0] === 'string' ? attrs[0] : undefined,
                description: !direct && typeof attrs[1] === 'string' ? attrs[1] : undefined,
                constituents, ...(unresolved ? { unresolved: true } : {}),
            };
        }

        case 'IFCMATERIALLIST': {
            // IfcMaterialList: [Materials]
            const materials: NonNullable<MaterialInfo['materials']> = [];

            for (const [index, matId] of memberIds(attrs[0])) {
                // @raw-entity-enumeration-ok decode this material list's referenced material record
                const matRef = read(matId);
                if (!matRef || matRef.type.toUpperCase() !== 'IFCMATERIAL') { unresolved = true; continue; }
                const matEntity = matRef;
                if (matEntity) {
                    // STEP null is a fully read unset Name, not missing material data (#7211).
                    if (matEntity.attributes?.[0] !== null && typeof matEntity.attributes?.[0] !== 'string') unresolved = true;
                    const name = typeof matEntity.attributes?.[0] === 'string'
                        ? matEntity.attributes[0] : `Material #${matId}`;
                    const category = typeof matEntity.attributes?.[2] === 'string' ? matEntity.attributes[2] : undefined;
                    materials.push({ name, ...(category ? { category } : {}),
                        ...(index !== materials.length && { sourceIndex: index + 1 }) });
                }
            }

            return {
                type: 'MaterialList',
                materials, ...(unresolved ? { unresolved: true } : {}),
            };
        }

        default:
            return null;
    }
    }
}

