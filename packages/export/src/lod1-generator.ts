/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
import { collectExportMeshes, ExportGeometryError } from './export-geometry.js';
import { EntityExtractor, resolveLengthUnit, scanIfcEntities, type EntityRef } from '@ifc-lite/parser';
import { ifcToViewerAxes, renderFrameWorldMatrix } from '@ifc-lite/geometry/world-frame';
import { extractGlbMapping } from './glb.js';
import { generateLod0 } from './lod0-generator.js';
import type { GenerateLod1Result, Lod1MetaJson, Lod0Json, LodInput, Vec3 } from './lod-geometry-types.js';
import { toIfcArrayBuffer } from './lod-geometry-utils.js';

export type GenerateLod1Options = {
  /**
   * Test-only hook to simulate meshing failure and force fallback.
   * Not intended for production use.
   */
  __forceMeshingErrorForTest?: boolean;
};

function buildBoxMeshFromAabb(min: Vec3, max: Vec3, expressId: number): MeshData {
  // LOD0 bounds are in IFC Z-up world metres; exportGlbFromMeshes expects viewer Y-up (#15580).
  const cornerA = ifcToViewerAxes({ x: min[0], y: min[1], z: min[2] });
  const cornerB = ifcToViewerAxes({ x: max[0], y: max[1], z: max[2] });
  const minX = Math.min(cornerA.x, cornerB.x);
  const maxX = Math.max(cornerA.x, cornerB.x);
  const minY = Math.min(cornerA.y, cornerB.y);
  const maxY = Math.max(cornerA.y, cornerB.y);
  const minZ = Math.min(cornerA.z, cornerB.z) + 0;
  const maxZ = Math.max(cornerA.z, cornerB.z) + 0;
  if (
    !Number.isFinite(minX) || !Number.isFinite(maxX) ||
    !Number.isFinite(minY) || !Number.isFinite(maxY) ||
    !Number.isFinite(minZ) || !Number.isFinite(maxZ)
  ) {
    throw new Error(`LOD0 element ${expressId} has non-finite bounds`);
  }

  // Keep the box centre in double-precision `MeshData.origin` so georeferenced
  // fallback boxes retain full precision in the f32 vertex buffer.
  const cx = 0.5 * (minX + maxX) + 0;
  const cy = 0.5 * (minY + maxY) + 0;
  const cz = 0.5 * (minZ + maxZ) + 0;
  const x0 = minX - cx, y0 = minY - cy, z0 = minZ - cz;
  const x1 = maxX - cx, y1 = maxY - cy, z1 = maxZ - cz;

  // 24 vertices (4 per face) with outward per-face normals in viewer Y-up
  // prettier-ignore
  const positions = new Float32Array([
    // back (-Z) - normal [0,0,-1]
    x0,y0,z0,  x1,y0,z0,  x1,y1,z0,  x0,y1,z0,
    // front (+Z) - normal [0,0,1]
    x0,y0,z1,  x1,y0,z1,  x1,y1,z1,  x0,y1,z1,
    // bottom (-Y) - normal [0,-1,0]
    x0,y0,z0,  x1,y0,z0,  x1,y0,z1,  x0,y0,z1,
    // top (+Y) - normal [0,1,0]
    x0,y1,z0,  x1,y1,z0,  x1,y1,z1,  x0,y1,z1,
    // left (-X) - normal [-1,0,0]
    x0,y0,z0,  x0,y1,z0,  x0,y1,z1,  x0,y0,z1,
    // right (+X) - normal [1,0,0]
    x1,y0,z0,  x1,y1,z0,  x1,y1,z1,  x1,y0,z1,
  ]);

  // prettier-ignore
  const normals = new Float32Array([
    0,0,-1, 0,0,-1, 0,0,-1, 0,0,-1,   // back (-Z)
    0,0, 1, 0,0, 1, 0,0, 1, 0,0, 1,   // front (+Z)
    0,-1,0, 0,-1,0, 0,-1,0, 0,-1,0,   // bottom (-Y)
    0, 1,0, 0, 1,0, 0, 1,0, 0, 1,0,   // top (+Y)
    -1,0,0, -1,0,0, -1,0,0, -1,0,0,   // left (-X)
     1,0,0,  1,0,0,  1,0,0,  1,0,0,   // right (+X)
  ]);

  // 12 triangles (two per face), referencing 24 vertices
  // Winding order follows right-hand rule so cross(e1,e2) matches the declared normal.
  // prettier-ignore
  const indices = new Uint32Array([
    0,2,1, 0,3,2,       // back   (normal  0, 0,-1)
    4,5,6, 4,6,7,       // front  (normal  0, 0, 1)
    8,9,10, 8,10,11,    // bottom (normal  0,-1, 0)
    12,14,13, 12,15,14, // top    (normal  0, 1, 0)
    16,18,17, 16,19,18, // left   (normal -1, 0, 0)
    20,21,22, 20,22,23, // right  (normal  1, 0, 0)
  ]);

  const origin: [number, number, number] | undefined =
    cx !== 0 || cy !== 0 || cz !== 0 ? [cx, cy, cz] : undefined;

  return {
    expressId,
    positions,
    normals,
    indices,
    color: [0.8, 0.8, 0.8, 1],
    ifcType: 'IfcBuildingElementProxy',
    ...(origin ? { origin } : {}),
  };
}

function buildFallbackGeometryFromLod0(lod0: Lod0Json): { meshes: MeshData[]; failed: number[] } {
  const meshes: MeshData[] = [];
  const failed: number[] = [];
  for (const el of lod0.elements) {
    try {
      meshes.push(buildBoxMeshFromAabb(el.bbox.min, el.bbox.max, el.expressID));
    } catch {
      // Legitimately silent: `buildBoxMeshFromAabb` is pure arithmetic over
      // `el.bbox`, which `generateLod0` always populates, so this is
      // defence-in-depth against a malformed LOD0 rather than a runtime path.
      // The caller's `meta.failedElements` already lists every element on the
      // fallback path, so a dropped box is not additionally hidden.
      failed.push(el.expressID);
    }
  }
  return { meshes, failed };
}

function hasValidLengthSiNames(extractor: EntityExtractor, byId: Map<number, EntityRef>, projectId: number): boolean {
  const refAt = (ref: EntityRef, i: number, v: unknown) =>
    typeof v === 'number' && extractor.isReference(ref, i) ? byId.get(v) : undefined;
  const enumAt = (v: unknown, ok?: boolean) => (ok && typeof v === 'string' ? v.replace(/\./g, '').toUpperCase() : undefined);
  const projectRef = byId.get(projectId);
  const assignRef = projectRef ? refAt(projectRef, 8, extractor.extractEntity(projectRef)?.attributes[8]) : undefined;
  if (!assignRef) return false;
  for (const unitId of extractor.referencesInList(assignRef, 0)) {
    const rootRef = byId.get(unitId);
    const root = rootRef ? extractor.extractEntity(rootRef) : null;
    if (!root) continue;
    if (root.type === 'IFCSIUNIT') {
      if (enumAt(root.attributes[1], root.enumAttrIndices?.includes(1)) === 'LENGTHUNIT'
        && enumAt(root.attributes[3], root.enumAttrIndices?.includes(3)) !== 'METRE') return false;
      continue;
    }
    if ((root.type !== 'IFCCONVERSIONBASEDUNIT' && root.type !== 'IFCCONVERSIONBASEDUNITWITHOFFSET')
      || enumAt(root.attributes[1], root.enumAttrIndices?.includes(1)) !== 'LENGTHUNIT') continue;
    const visited = new Set<number>();
    for (let ref: EntityRef | undefined = rootRef; ; ) {
      if (!ref || visited.has(ref.expressId)) return false;
      visited.add(ref.expressId);
      const e = extractor.extractEntity(ref);
      if (!e || enumAt(e.attributes[1], e.enumAttrIndices?.includes(1)) !== 'LENGTHUNIT') return false;
      if (e.type === 'IFCSIUNIT') {
        if (enumAt(e.attributes[3], e.enumAttrIndices?.includes(3)) !== 'METRE') return false;
        break;
      }
      if (e.type !== 'IFCCONVERSIONBASEDUNIT' && e.type !== 'IFCCONVERSIONBASEDUNITWITHOFFSET') return false;
      const factorRef = refAt(ref, 3, e.attributes[3]);
      const factor = factorRef ? extractor.extractEntity(factorRef) : null;
      if (!factorRef || factor?.type !== 'IFCMEASUREWITHUNIT') return false;
      ref = refAt(factorRef, 1, factor.attributes[1]);
    }
  }
  return true;
}

/** Fail closed unless the parser confirms a usable length unit for every project. */
async function everyProjectHasConfirmedLengthUnit(buffer: ArrayBuffer): Promise<boolean> {
  try {
    const source = new Uint8Array(buffer);
    const { entityRefs } = await scanIfcEntities(buffer);
    const byId = new Map<number, EntityRef>();
    const projectIds: number[] = [];
    for (const ref of entityRefs) {
      const type = String(ref.type || '').toUpperCase();
      byId.set(ref.expressId, { ...ref, type });
      if (type === 'IFCPROJECT') projectIds.push(ref.expressId);
    }
    if (projectIds.length === 0) return false;
    const index = { byId, byType: new Map([['IFCPROJECT', projectIds]]) };
    const extractor = new EntityExtractor(source);
    return projectIds.every((projectId) => {
      const unit = resolveLengthUnit(source, index, projectId, undefined, () => {});
      return unit.source === 'declared' && !unit.unusableFactor && Number.isFinite(unit.scale) && unit.scale > 0
        && hasValidLengthSiNames(extractor, byId, projectId);
    });
  } catch {
    // swallow-ok: fail closed — any unit-read error leaves length units unconfirmed.
    return false;
  }
}

export async function generateLod1(input: LodInput, options: GenerateLod1Options = {}): Promise<GenerateLod1Result> {
  // LOD0 is mandatory and used for degraded detection + fallback.
  const lod0 = await generateLod0(input);
  const allExpress = new Set<number>(lod0.elements.map((e) => e.expressID));

  const notes: string[] = [];
  let unitRefused = false;
  const buffer = toIfcArrayBuffer(input);

  try {
    if (options.__forceMeshingErrorForTest) {
      throw new Error('Forced meshing failure for test');
    }

    const gp = new GeometryProcessor({ enableInstancing: false });
    let glb: Uint8Array;
    let mapping: ReturnType<typeof extractGlbMapping>;
    try {
      await gp.init();
      await gp.ensureExtras();
      const geom = await collectExportMeshes(gp, new Uint8Array(buffer));
      unitRefused = geom.unitRefused;
      if (unitRefused) notes.push('A project has an unusable length unit.');

      // Assemble the GLB in Rust over the meshes (no re-meshing); extractGlbMapping
      // reads node `extras.expressId`, which the from-meshes path emits.
      // The meshes are in the shifted render frame; the GLB root restores the
      // IFC world position from the frame they were meshed in (#7734).
      const result = gp.exportGlbFromMeshes(
        // An early type-only batch does not imply a pure catalogue.
        selectModelMeshes(geom.meshes),
        true,
        true,
        false,
        renderFrameWorldMatrix(geom.coordinateInfo),
      );
      if (!result) throw new Error('GLB assembly returned no data');
      glb = result;
      mapping = extractGlbMapping(glb);
    } finally {
      gp.dispose();
    }

    const mappedIds = new Set<number>(Object.keys(mapping).map((k) => Number(k)).filter((n) => Number.isFinite(n)));
    const failedElements: number[] = [];
    for (const id of allExpress) {
      if (!mappedIds.has(id)) failedElements.push(id);
    }

    const status: Lod1MetaJson['status'] = unitRefused || failedElements.length > 0 ? 'degraded' : 'ok';
    if (failedElements.length > 0) {
      notes.push('Some elements did not produce mesh output; GLB contains partial geometry.');
    }

    const meta: Lod1MetaJson = {
      schema: 'ifc-lite-geometry',
      lod: 1,
      status,
      failedElements,
      notes,
      mapping,
    };

    return { glb, meta };
  } catch (e: unknown) {
    if (e instanceof ExportGeometryError) throw e;
    if (unitRefused) {
      throw new ExportGeometryError('Meshing failed on a file with an unusable IFC length unit.', { cause: e });
    }
    if (!(await everyProjectHasConfirmedLengthUnit(buffer))) {
      throw new ExportGeometryError('Meshing failed without a confirmed usable IFC length unit.', { cause: e });
    }
    // Full failure => mandatory fallback GLB from LOD0 bboxes
    const errMsg = e instanceof Error ? e.message : String(e);
    notes.push(`Meshing failed; using fallback boxes from LOD0. (${errMsg})`);

    const { meshes } = buildFallbackGeometryFromLod0(lod0);

    const gp = new GeometryProcessor({ enableInstancing: false });
    let glb: Uint8Array | null;
    try {
      await gp.init();
      await gp.ensureExtras();
      glb = gp.exportGlbFromMeshes(meshes, true);
    } finally {
      gp.dispose();
    }
    if (!glb) throw e;
    const mapping = extractGlbMapping(glb);

    const meta: Lod1MetaJson = {
      schema: 'ifc-lite-geometry',
      lod: 1,
      status: 'degraded',
      fallback: 'boxes_from_lod0',
      failedElements: lod0.elements.map((x) => x.expressID),
      notes,
      mapping,
    };

    return { glb, meta };
  }
}
