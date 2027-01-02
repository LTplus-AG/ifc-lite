/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  EntityExtractor,
  getAttributeNamesAcrossSchemas,
  scanIfcEntities,
  getSchemaRegistryForVersion,
} from '@ifc-lite/parser';
import { isProperSubtypeOfAny, type HierarchyRegistry } from '@ifc-lite/codegen/schema-hierarchy';

import type { EntityRef } from '@ifc-lite/parser';
import { firstProjAxis, walkPlacementChain } from '@ifc-lite/data';
import { elementLengthScales } from './element-length-scales.js';
import type { Lod0Json, Lod0Element, LodInput, Vec3 } from './lod-geometry-types.js';
import {
  aabbFromPoints,
  finiteVec3,
  mat4FromBasisTranslation,
  mat4Identity,
  mat4Mul,
  mat4TransformPoint,
  normalizeIfcTypeName,
  vec3,
  vec3Cross,
  vec3Normalize,
  toIfcArrayBuffer,
} from './lod-geometry-utils.js';

type Index = { byId: Map<number, EntityRef>; byType: Map<string, number[]> };

function buildEntityIndex(entityRefs: EntityRef[]): Index {
  const byId = new Map<number, EntityRef>();
  const byType = new Map<string, number[]>();
  for (const ref of entityRefs) {
    const t = String(ref.type || '').toUpperCase();
    const er: EntityRef = {
      expressId: ref.expressId,
      type: t,
      byteOffset: ref.byteOffset,
      byteLength: ref.byteLength,
      lineNumber: ref.lineNumber,
    };
    byId.set(er.expressId, er);
    const arr = byType.get(t);
    if (arr) arr.push(er.expressId);
    else byType.set(t, [er.expressId]);
  }
  return { byId, byType };
}

function findAttrIndex(typeName: string, attrName: string): number | null {
  // Cross-schema union, not the parser's IFC4-pinned registry. With the
  // pinned lookup an IFC4X3-only leaf (IfcSignal, IfcPavement, IfcCourse, …)
  // resolves zero attributes, so `ObjectPlacement` comes back null and the
  // element is dropped from the LOD0 export entirely by the `continue` at the
  // top of the walk — silently, with no skip reason recorded. Same defect as
  // #2032 in demesh-writer.ts, which shared this helper verbatim.
  const names = getAttributeNamesAcrossSchemas(typeName);
  if (!names || names.length === 0) return null;
  const idx = names.indexOf(attrName);
  return idx >= 0 ? idx : null;
}

/**
 * The schema registries `isMaterialDefinition` checks against — IFC4 and
 * IFC4X3, unioned for the same reason as `isNonRootedClassifiableResourceType`
 * in `@ifc-lite/ids` (ifc-lite #3999): a server-parsed store's `EntityRef.type`
 * names an entity, not a schema version, so a type introduced in only one
 * schema must still be recognised when the other is in play.
 */
//
// The parser's registries, not `@ifc-lite/codegen/ifc4` / `/ifc4x3`: they are
// byte-identical copies of the same generation (`scripts/check-codegen-sync.mjs`),
// and reading the codegen copies put a second decode of each into every
// bundle that loads this module, at load time. Built on first use.
let hierarchyRegistries: readonly HierarchyRegistry[] | undefined;
function getHierarchyRegistries(): readonly HierarchyRegistry[] {
  if (hierarchyRegistries === undefined) {
    hierarchyRegistries = [getSchemaRegistryForVersion('IFC4'), getSchemaRegistryForVersion('IFC4X3')];
  }
  return hierarchyRegistries;
}

/**
 * Is `typeUpper` a concrete `IfcMaterialDefinition` subtype (`IfcMaterial`,
 * `IfcMaterialConstituent(Set)`, `IfcMaterialLayer(Set)`,
 * `IfcMaterialProfile(Set)`, …)? Answered from the schema hierarchy rather
 * than `startsWith('IFCMATERIAL')`, which also matched `IfcMaterialList`,
 * `IfcMaterialLayerSetUsage`, `IfcMaterialDefinitionRepresentation` and
 * `IfcMaterialRelationship` — none an `IfcMaterialDefinition` — the same
 * over-broad-prefix bug fixed for `@ifc-lite/ids`'s
 * `isNonRootedClassifiableResourceType` (ifc-lite #3999). Those excluded
 * non-element types were never going to reach `elements` regardless — the
 * `ObjectPlacement`-declared check just below independently drops any
 * non-`IfcProduct` type, materials included — so narrowing this filter is a
 * precision fix, not a behavior change: see
 * `lod0-generator.material-membership.test.ts` for the equivalence proof.
 */
export function isMaterialDefinition(typeUpper: string): boolean {
  return isProperSubtypeOfAny(getHierarchyRegistries(), typeUpper, 'IfcMaterialDefinition');
}

function isCandidateElementType(typeUpper: string): boolean {
  // Fast prefilter: skip common non-placeable types.
  if (!typeUpper || !typeUpper.startsWith('IFC')) return false;
  if (typeUpper.startsWith('IFCREL')) return false;
  if (typeUpper.startsWith('IFCPROPERTY')) return false;
  if (typeUpper.startsWith('IFCQUANTITY')) return false;
  if (isMaterialDefinition(typeUpper)) return false;
  if (typeUpper.startsWith('IFCPRESENTATION')) return false;
  if (typeUpper.startsWith('IFCREPRESENTATION')) return false;
  if (typeUpper.startsWith('IFCSTYLE')) return false;
  if (typeUpper === 'IFCCARTESIANPOINT') return false;
  if (typeUpper === 'IFCDIRECTION') return false;
  if (typeUpper.startsWith('IFCAXIS2PLACEMENT')) return false;
  if (typeUpper === 'IFCLOCALPLACEMENT') return false;
  return true;
}

export async function generateLod0(input: LodInput): Promise<Lod0Json> {
  const buffer = toIfcArrayBuffer(input);
  const source = new Uint8Array(buffer);
  const { entityRefs } = await scanIfcEntities(buffer);
  const entityIndex = buildEntityIndex(entityRefs);
  const lengthScaleOf = await elementLengthScales(source, entityIndex);
  const extractor = new EntityExtractor(source);

  const entityCache = new Map<number, ReturnType<EntityExtractor['extractEntity']>>();
  // Points and placements are kept in metres, so projects with different length units each keep their own.
  const cachesByScale = new Map<number, [Map<number, Float64Array>, Map<number, Float64Array>, Map<number, Vec3 | null>]>();
  let unitScale = NaN;
  let [placementCache, axisCache, pointCache] = [new Map<number, Float64Array>(), new Map<number, Float64Array>(), new Map<number, Vec3 | null>()];
  const enterScale = (scale: number): void => {
    if (scale === unitScale) return;
    unitScale = scale;
    const caches = cachesByScale.get(scale) ?? [new Map(), new Map(), new Map()];
    cachesByScale.set(scale, caches);
    [placementCache, axisCache, pointCache] = caches;
  };
  const dirCache = new Map<number, Vec3 | null>();

  const getEntity = (id: number): ReturnType<EntityExtractor['extractEntity']> => {
    if (entityCache.has(id)) return entityCache.get(id) ?? null;
    // @raw-entity-enumeration-ok LOD0 receives only input bytes and scans its own immutable source index
    const ref = entityIndex.byId.get(id);
    const ent = ref ? extractor.extractEntity(ref) : null;
    entityCache.set(id, ent);
    return ent;
  };

  const getPoint = (id: number): Vec3 | null => {
    if (pointCache.has(id)) return pointCache.get(id) ?? null;
    const ent = getEntity(id);
    if (!ent || String(ent.type || '').toUpperCase() !== 'IFCCARTESIANPOINT') {
      pointCache.set(id, null);
      return null;
    }
    const coords = ent.attributes?.[0];
    let x = 0, y = 0, z = 0;
    if (Array.isArray(coords)) {
      x = Number(coords[0] ?? 0);
      y = Number(coords[1] ?? 0);
      z = Number(coords[2] ?? 0);
    }
    const v = finiteVec3(x * unitScale, y * unitScale, z * unitScale);
    pointCache.set(id, v);
    return v;
  };

  const getDirection = (id: number): Vec3 | null => {
    if (dirCache.has(id)) return dirCache.get(id) ?? null;
    const ent = getEntity(id);
    if (!ent || String(ent.type || '').toUpperCase() !== 'IFCDIRECTION') return null;
    const ratios = ent.attributes?.[0];
    let x = 1, y = 0, z = 0;
    if (Array.isArray(ratios)) {
      x = Number(ratios[0] ?? 1);
      y = Number(ratios[1] ?? 0);
      z = Number(ratios[2] ?? 0);
    }
    const v = finiteVec3(x, y, z);
    dirCache.set(id, v);
    return v;
  };

  const getAxisPlacementMatrix = (id: number): Float64Array => {
    const cached = axisCache.get(id);
    if (cached) return cached;
    const ent = getEntity(id);
    if (!ent) return mat4Identity();
    const t = String(ent.type || '').toUpperCase();
    let m = mat4Identity();

    if (t === 'IFCAXIS2PLACEMENT3D') {
      const locRef = ent.attributes?.[0];
      const axisRef = ent.attributes?.[1];
      const refDirRef = ent.attributes?.[2];
      const tVec = typeof locRef === 'number' ? (getPoint(locRef) ?? [0, 0, 0]) : [0, 0, 0];

      const zAxis = typeof axisRef === 'number' ? (getDirection(axisRef) ?? [0, 0, 1]) : [0, 0, 1];
      // A `$` (or unreadable) RefDirection takes the renderer's fill (#5922).
      const xAxis0 = (typeof refDirRef === 'number' ? getDirection(refDirRef) : null)
        ?? firstProjAxis(zAxis as Vec3);
      const zN = vec3Normalize(zAxis as Vec3, [0, 0, 1]);
      const xN0 = vec3Normalize(xAxis0 as Vec3, [1, 0, 0]);
      const yN = vec3Normalize(vec3Cross(zN, xN0), [0, 1, 0]);
      const xN = vec3Normalize(vec3Cross(yN, zN), [1, 0, 0]);
      m = mat4FromBasisTranslation(xN, yN, zN, tVec as Vec3);
    } else if (t === 'IFCAXIS2PLACEMENT2D') {
      const locRef = ent.attributes?.[0];
      const refDirRef = ent.attributes?.[1];
      const t2 = typeof locRef === 'number' ? (getPoint(locRef) ?? [0, 0, 0]) : [0, 0, 0];
      const xAxis0 = typeof refDirRef === 'number' ? (getDirection(refDirRef) ?? [1, 0, 0]) : [1, 0, 0];
      const xN = vec3Normalize(xAxis0 as Vec3, [1, 0, 0]);
      const zN: Vec3 = [0, 0, 1];
      const yN = vec3Normalize(vec3Cross(zN, xN), [0, 1, 0]);
      m = mat4FromBasisTranslation(xN, yN, zN, t2 as Vec3);
    }

    axisCache.set(id, m);
    return m;
  };

  // Placements on a `PlacementRelTo` cycle (or leading into one) have no world
  // matrix: refused, and reported through `skipped` (#7790; D3/D27).
  const cyclicPlacements = new Set<number>();
  /**
   * World matrix of an IfcLocalPlacement, or null when its `PlacementRelTo`
   * chain revisits a placement. Iterative with a visited set: a placement that
   * references itself (or any cycle) must not overflow the stack.
   */
  const getPlacementMatrix = (startId: number): Float64Array | null => {
    const isLocalPlacement = (id: number): boolean => {
      const ent = getEntity(id);
      return !!ent && String(ent.type || '').toUpperCase() === 'IFCLOCALPLACEMENT';
    };
    // Walk up to the first cached link, root, non-placement or revisit — the
    // shared `walkPlacementChain` (#7791): a visited set, no depth cap.
    const walked = walkPlacementChain(
      startId,
      (id) => {
        if (!isLocalPlacement(id)) return null;
        // IfcLocalPlacement: (PlacementRelTo, RelativePlacement)
        const relTo: unknown = getEntity(id)?.attributes?.[0];
        return typeof relTo === 'number' ? relTo : null;
      },
      { stopAt: (id) => cyclicPlacements.has(id) || placementCache.has(id) },
    );
    const last = walked.ids[walked.ids.length - 1]!;
    if (walked.end === 'cycle' || (walked.end === 'stopped' && cyclicPlacements.has(last))) {
      for (const member of walked.ids) cyclicPlacements.add(member);
      return null;
    }
    let base: Float64Array = mat4Identity();
    let chain = walked.ids;
    if (walked.end === 'stopped') {
      base = placementCache.get(last)!;
      chain = walked.ids.slice(0, -1);
    } else if (!isLocalPlacement(last)) {
      placementCache.set(last, base);
      chain = walked.ids.slice(0, -1);
    }
    // Compose from the top of the chain down.
    for (let i = chain.length - 1; i >= 0; i--) {
      const relPlacement = getEntity(chain[i])?.attributes?.[1];
      const local = typeof relPlacement === 'number' ? getAxisPlacementMatrix(relPlacement) : mat4Identity();
      base = mat4Mul(base, local);
      placementCache.set(chain[i], base);
    }
    return base;
  };

  const computeWorldAabbFromLocalAabb = (m: Float64Array, minL: Vec3, maxL: Vec3): { min: Vec3; max: Vec3 } => {
    const corners: Vec3[] = [
      [minL[0], minL[1], minL[2]],
      [maxL[0], minL[1], minL[2]],
      [minL[0], maxL[1], minL[2]],
      [minL[0], minL[1], maxL[2]],
      [maxL[0], maxL[1], minL[2]],
      [maxL[0], minL[1], maxL[2]],
      [minL[0], maxL[1], maxL[2]],
      [maxL[0], maxL[1], maxL[2]],
    ];
    const pts = corners.map((c) => mat4TransformPoint(m, c));
    return aabbFromPoints(pts);
  };

  const findBoundingBoxForRepresentation = (repRef: unknown): { min: Vec3; max: Vec3 } | null => {
    if (typeof repRef !== 'number') return null;
    const visited = new Set<number>();
    const stack: unknown[] = [repRef];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (typeof cur !== 'number' || visited.has(cur)) continue;
      visited.add(cur);
      const repEnt = getEntity(cur);
      if (!repEnt) continue;
      const repType = String(repEnt.type || '').toUpperCase();
      if (repType === 'IFCPRODUCTDEFINITIONSHAPE' || repType === 'IFCSHAPEREPRESENTATION') {
        const list = repEnt.attributes?.[repType === 'IFCPRODUCTDEFINITIONSHAPE' ? 2 : 3];
        if (Array.isArray(list)) for (let i = list.length - 1; i >= 0; i--) stack.push(list[i]);
      } else if (repType === 'IFCBOUNDINGBOX') {
        const cornerRef = repEnt.attributes?.[0];
        const xDim = Number(repEnt.attributes?.[1] ?? 0) * unitScale;
        const yDim = Number(repEnt.attributes?.[2] ?? 0) * unitScale;
        const zDim = Number(repEnt.attributes?.[3] ?? 0) * unitScale;
        if (!Number.isFinite(xDim) || !Number.isFinite(yDim) || !Number.isFinite(zDim)) continue;
        const corner = typeof cornerRef === 'number' ? getPoint(cornerRef) : ([0, 0, 0] as Vec3);
        if (!corner) continue;
        const maxL = finiteVec3(corner[0] + xDim, corner[1] + yDim, corner[2] + zDim);
        if (maxL) return { min: [corner[0], corner[1], corner[2]], max: maxL };
      }
    }
    return null;
  };

  const elements: Lod0Element[] = [];
  const skipped: NonNullable<Lod0Json['skipped']> = [];

  // @raw-entity-enumeration-ok this index was built from the input bytes above; no live mutation view is accepted by generateLod0
  for (const [id, ref] of entityIndex.byId) {
    const typeUpper = ref.type;
    if (!isCandidateElementType(typeUpper)) continue;

    // Only include entities that declare ObjectPlacement in schema metadata
    const objPlacementIdx = findAttrIndex(typeUpper, 'ObjectPlacement');
    if (objPlacementIdx === null) continue;

    const ent = getEntity(id);
    if (!ent) continue;

    enterScale(lengthScaleOf(id));

    const attrs = ent.attributes || [];

    const globalIdIdx = findAttrIndex(typeUpper, 'GlobalId');
    const nameIdx = findAttrIndex(typeUpper, 'Name');
    const reprIdx = findAttrIndex(typeUpper, 'Representation');

    const globalId = globalIdIdx !== null && typeof attrs[globalIdIdx] === 'string' ? (attrs[globalIdIdx] as string) : null;
    const name = nameIdx !== null && typeof attrs[nameIdx] === 'string' ? (attrs[nameIdx] as string) : null;

    const placementRef = attrs[objPlacementIdx];
    const worldM = typeof placementRef === 'number' ? getPlacementMatrix(placementRef) : mat4Identity();
    if (worldM === null) {
      skipped.push({ expressID: id, reason: `PlacementRelTo cycle through #${placementRef as number}; element not placed.` });
      continue;
    }
    if (!worldM.every(Number.isFinite)) {
      skipped.push({ expressID: id, reason: `Non-finite placement transform through #${placementRef as number}; element not placed.` });
      continue;
    }

    let bboxSource: 'shape' | 'fallback' = 'fallback';
    let localAabb: { min: Vec3; max: Vec3 } | null = null;

    if (reprIdx !== null) {
      localAabb = findBoundingBoxForRepresentation(attrs[reprIdx]);
      if (localAabb) bboxSource = 'shape';
    }

    if (!localAabb) {
      // Default 0.2m cube centered at origin (local space)
      localAabb = { min: vec3(-0.1, -0.1, -0.1), max: vec3(0.1, 0.1, 0.1) };
      bboxSource = 'fallback';
    }

    const worldAabb = computeWorldAabbFromLocalAabb(worldM, localAabb.min, localAabb.max);
    const centroid: Vec3 = [
      worldAabb.min[0] * 0.5 + worldAabb.max[0] * 0.5,
      worldAabb.min[1] * 0.5 + worldAabb.max[1] * 0.5,
      worldAabb.min[2] * 0.5 + worldAabb.max[2] * 0.5,
    ];

    const ifcClass = normalizeIfcTypeName(typeUpper);

    const transform = Array.from(worldM) as Lod0Element['transform'];

    elements.push({
      expressID: id,
      globalId,
      ifcClass,
      name,
      transform,
      bbox: worldAabb,
      centroid,
      bbox_source: bboxSource,
    });
  }

  return {
    schema: 'ifc-lite-geometry',
    lod: 0,
    units: 'm',
    elements,
    ...(skipped.length > 0 ? { skipped } : {}),
  };
}
