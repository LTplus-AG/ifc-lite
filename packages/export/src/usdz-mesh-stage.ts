/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Direct Y-up `.usda` stage builder from `MeshData[]` with full
 * `UsdPreviewSurface` + `UsdPrimvarReader_float2` + `UsdUVTexture` networks,
 * RGBA-to-PNG encoding, `.ifcZIP` image embedding, and OpenUSD V-flipped UVs.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { totalYupOffset, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import type { IfcDataStore } from '@ifc-lite/parser';
import { emitUsdMaterials, srgbToLinear, type UsdMaterialSpec } from './usdz-materials.js';
import {
  computeCrc32,
  computeFnv1a64Hex,
  detectImageExtension,
  encodeRgbaToPng,
  pngHasAlphaChannel,
} from './usdz-png.js';
import {
  escapeUsdString,
  fmtUsdNum,
  sanitizeUsdIdent,
  type ResolvedUsdzStageConfig,
} from './usdz-stage.js';
import { UsdzExportError, type UsdzArchiveEntry } from './usdz-types.js';

const GUIDE_TYPES = new Set(['IFCOPENINGELEMENT', 'IFCVOIDINGFEATURE', 'IFCSPACE']);

/** Normalize backslashes and strip leading `./` segments for consistent archive-path lookups. */
export function cleanArchivePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

function resolveResourceBytes(
  url: string,
  resources?: ReadonlyMap<string, Uint8Array>,
): Uint8Array | undefined {
  if (!resources || resources.size === 0) return undefined;
  const trimmed = url.trim();
  if (
    !trimmed || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed) || trimmed.split(/[\\/]/).includes('..')
  ) {
    throw new UsdzExportError('UNSAFE_TEXTURE_PATH', `Refusing unsafe IFC texture URLReference: "${url}"`);
  }
  const normalized = cleanArchivePath(trimmed);
  const byNorm = resources.get(normalized);
  if (byNorm) return byNorm;
  if (trimmed !== normalized) {
    const direct = resources.get(trimmed);
    if (direct) return direct;
  }
  const rawBase = normalized.split('/').pop();
  if (rawBase) {
    const byRawBase = resources.get(rawBase);
    if (byRawBase) return byRawBase;
    const lowerBase = rawBase.toLowerCase();
    if (lowerBase !== rawBase) return resources.get(lowerBase);
  }
  return undefined;
}

function rgbaHasTransparency(rgba: Uint8Array): boolean {
  for (let i = 3; i < rgba.byteLength; i += 4) {
    if (rgba[i] < 250) return true;
  }
  return false;
}

/**
 * Build a complete Y-up (or Z-up) `.usda` stage + texture entries directly from
 * `MeshData[]` (viewer Y-up metres) and optional external `.ifcZIP` resources.
 */
export function buildTexturedUsdaFromMeshes(
  meshes: readonly MeshData[],
  config: ResolvedUsdzStageConfig,
  resources?: ReadonlyMap<string, Uint8Array>,
  store?: IfcDataStore,
  coordinateInfo?: RenderFrameInfo | null,
): { usda: string; textures: UsdzArchiveEntry[]; meshCount: number; texturedMeshCount: number; warnings: string[] } {
  const placed = meshes.filter(
    (m) => m.geometryClass === undefined || m.geometryClass === 0 || m.geometryClass === 3,
  );
  const active = placed.length > 0 ? placed : [...meshes];
  const warnings: string[] = [];

  const isGuideMesh = (m: MeshData): boolean => {
    const ifcType = m.ifcType || (store ? store.entities.getTypeName(m.expressId) : '');
    return GUIDE_TYPES.has(ifcType.toUpperCase());
  };

  interface ValidatedMesh {
    mesh: MeshData;
    index: number;
    vCount: number;
    extMin: [number, number, number];
    extMax: [number, number, number];
    validIndices: number[];
    guide: boolean;
  }

  const validated: ValidatedMesh[] = [];
  let skippedInvalidMeshes = 0;
  let skippedInvalidTriangles = 0;

  for (let mIdx = 0; mIdx < active.length; mIdx++) {
    const m = active[mIdx];
    const vCount = Math.floor(m.positions.length / 3);
    if (vCount < 3 || m.indices.length < 3) { skippedInvalidMeshes++; continue; }
    if (m.origin && (!Number.isFinite(m.origin[0]) || !Number.isFinite(m.origin[1]) || !Number.isFinite(m.origin[2]))) {
      warnings.push(`Skipped mesh #${m.expressId} containing non-finite origin.`); continue;
    }

    const extMin: [number, number, number] = [Infinity, Infinity, Infinity];
    const extMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let badVert = false;
    for (let i = 0; i < vCount; i++) {
      const px = m.positions[i * 3], py = m.positions[i * 3 + 1], pz = m.positions[i * 3 + 2];
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) { badVert = true; break; }
      if (px < extMin[0]) extMin[0] = px; if (px > extMax[0]) extMax[0] = px;
      if (py < extMin[1]) extMin[1] = py; if (py > extMax[1]) extMax[1] = py;
      if (pz < extMin[2]) extMin[2] = pz; if (pz > extMax[2]) extMax[2] = pz;
    }
    if (badVert) { warnings.push(`Skipped mesh #${m.expressId} containing non-finite vertices.`); continue; }

    const validIndices: number[] = [];
    for (let i = 0; i + 2 < m.indices.length; i += 3) {
      const a = m.indices[i], b = m.indices[i + 1], c = m.indices[i + 2];
      if (a < vCount && b < vCount && c < vCount) validIndices.push(a, b, c);
      else skippedInvalidTriangles++;
    }
    if (validIndices.length === 0) { skippedInvalidMeshes++; continue; }

    validated.push({ mesh: m, index: mIdx, vCount, extMin, extMax, validIndices, guide: isGuideMesh(m) });
  }

  const computeBounds = (includeGuides: boolean) => {
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    let count = 0;
    for (const item of validated) {
      if (!includeGuides && item.guide) continue;
      count++;
      const ox = item.mesh.origin ? item.mesh.origin[0] : 0;
      const oy = item.mesh.origin ? item.mesh.origin[1] : 0;
      const oz = item.mesh.origin ? item.mesh.origin[2] : 0;
      if (item.extMin[0] + ox < minX) minX = item.extMin[0] + ox;
      if (item.extMax[0] + ox > maxX) maxX = item.extMax[0] + ox;
      if (item.extMin[1] + oy < minY) minY = item.extMin[1] + oy;
      if (item.extMax[1] + oy > maxY) maxY = item.extMax[1] + oy;
      if (item.extMin[2] + oz < minZ) minZ = item.extMin[2] + oz;
      if (item.extMax[2] + oz > maxZ) maxZ = item.extMax[2] + oz;
    }
    return count > 0 && [minX, maxX, minY, maxY, minZ, maxZ].every(Number.isFinite) ? { minX, maxX, minY, maxY, minZ, maxZ } : null;
  };
  const bounds = computeBounds(false) ?? computeBounds(true);
  if (!bounds) {
    throw new UsdzExportError('NO_RENDER_GEOMETRY', 'USDZ export produced 0 valid meshes.');
  }
  const { minX, maxX, minY, minZ, maxZ } = bounds;

  // When centerAtOrigin is false, restore any RTC/originShift offset using the shared world-frame helper.
  const worldYup = config.centerAtOrigin ? { x: 0, y: 0, z: 0 } : totalYupOffset(coordinateInfo);
  const centerOffset: [number, number, number] = config.centerAtOrigin
    ? [(minX + maxX) * 0.5, minY, (minZ + maxZ) * 0.5]
    : [-worldYup.x, -worldYup.y, -worldYup.z];

  const materials = new Map<string, UsdMaterialSpec>();
  const textures: UsdzArchiveEntry[] = [];
  const texturePathByKey = new Map<string, { path: string; hasAlpha: boolean }>();

  let strippedTexturesNoUv = 0;

  const registerTexture = (mesh: MeshData) => {
    if (!config.includeTextures) return null;
    if (!mesh.uvs) {
      if (mesh.texture || mesh.textureRef) strippedTexturesNoUv++;
      return null;
    }
    const vCount = Math.floor(mesh.positions.length / 3);
    if (mesh.uvs.length !== vCount * 2) {
      throw new UsdzExportError(
        'INVALID_TEXTURE',
        `Mesh #${mesh.expressId} has ${mesh.uvs.length} UV floats for ${vCount} vertices.`,
      );
    }
    if (mesh.texture) {
      const contentHash = `${computeCrc32(mesh.texture.rgba).toString(16)}_${computeFnv1a64Hex(mesh.texture.rgba)}`;
      const key = `rgba_${mesh.texture.width}_${mesh.texture.height}_${mesh.texture.rgba.byteLength}_${contentHash}`;
      let entry = texturePathByKey.get(key);
      if (!entry) {
        const png = encodeRgbaToPng(mesh.texture.rgba, mesh.texture.width, mesh.texture.height);
        const path = `textures/tex_${textures.length}.png`;
        textures.push({ name: path, data: png });
        entry = { path, hasAlpha: rgbaHasTransparency(mesh.texture.rgba) };
        texturePathByKey.set(key, entry);
      }
      return {
        path: entry.path,
        wrapS: (mesh.texture.repeatS ? 'repeat' : 'clamp') as 'repeat' | 'clamp',
        wrapT: (mesh.texture.repeatT ? 'repeat' : 'clamp') as 'repeat' | 'clamp',
        hasAlpha: entry.hasAlpha,
      };
    }
    if (mesh.textureRef) {
      const key = `ref_${mesh.textureRef.textureId}`;
      let entry = texturePathByKey.get(key);
      if (!entry) {
        const imgBytes = resolveResourceBytes(mesh.textureRef.url, resources);
        if (!imgBytes) throw new UsdzExportError('INVALID_TEXTURE', `External texture "${mesh.textureRef.url}" referenced by mesh #${mesh.expressId} was not provided in resources.`);
        const ext = detectImageExtension(imgBytes);
        if (!ext) throw new UsdzExportError('INVALID_TEXTURE', `Texture "${mesh.textureRef.url}" is neither a valid PNG nor JPEG image.`);
        const stem = sanitizeUsdIdent(mesh.textureRef.url.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''), `tex_${textures.length}`).slice(0, 32);
        const path = `textures/${stem}_${textures.length}.${ext}`;
        textures.push({ name: path, data: imgBytes });
        entry = { path, hasAlpha: ext === 'png' && pngHasAlphaChannel(imgBytes) };
        texturePathByKey.set(key, entry);
      }
      return {
        path: entry.path,
        wrapS: (mesh.textureRef.repeatS ? 'repeat' : 'clamp') as 'repeat' | 'clamp',
        wrapT: (mesh.textureRef.repeatT ? 'repeat' : 'clamp') as 'repeat' | 'clamp',
        hasAlpha: entry.hasAlpha,
      };
    }
    return null;
  };

  const resolveMaterial = (mesh: MeshData): { spec: UsdMaterialSpec; hasUvs: boolean } => {
    const tex = registerTexture(mesh);
    const r = srgbToLinear(mesh.color[0] ?? 0.8);
    const g = srgbToLinear(mesh.color[1] ?? 0.8);
    const b = srgbToLinear(mesh.color[2] ?? 0.8);
    const clamp01 = (v: number | undefined, fallback: number) =>
      v !== undefined && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;
    const a = clamp01(mesh.color[3], 1);
    const metallic = clamp01(mesh.material?.metallic, 0);
    const roughness = clamp01(mesh.material?.roughness, a < 0.99 ? 0.08 : 0.5);
    const q = (v: number) => Math.round(v * 1000);
    const key = tex
      ? `tex_${tex.path}_${tex.wrapS}_${tex.wrapT}_${q(r)}_${q(g)}_${q(b)}_${q(a)}_${q(metallic)}_${q(roughness)}`
      : `solid_${q(r)}_${q(g)}_${q(b)}_${q(a)}_${q(metallic)}_${q(roughness)}`;
    let spec = materials.get(key);
    if (!spec) {
      spec = {
        name: `Mat_${materials.size}`,
        diffuseLinear: [r, g, b],
        opacity: a,
        metallic,
        roughness,
        ...(tex ? { texturePath: tex.path, wrapS: tex.wrapS, wrapT: tex.wrapT, textureHasAlpha: tex.hasAlpha } : {}),
      };
      materials.set(key, spec);
    }
    return { spec, hasUvs: tex !== null };
  };

  const meshLines: string[] = [];
  let emittedMeshes = 0;
  let texturedMeshes = 0;

  for (const item of validated) {
    const { mesh: m, index: mIdx, vCount, extMin, extMax, validIndices } = item;

    const { spec, hasUvs } = resolveMaterial(m);
    const ox = (m.origin ? m.origin[0] : 0) - centerOffset[0];
    const oy = (m.origin ? m.origin[1] : 0) - centerOffset[1];
    const oz = (m.origin ? m.origin[2] : 0) - centerOffset[2];
    const pts: string[] = new Array<string>(vCount);
    for (let i = 0; i < vCount; i++) {
      pts[i] = `(${fmtUsdNum(m.positions[i * 3])}, ${fmtUsdNum(m.positions[i * 3 + 1])}, ${fmtUsdNum(m.positions[i * 3 + 2])})`;
    }

    const faceCounts = new Array<string>(validIndices.length / 3).fill('3').join(', ');
    const ifcType = m.ifcType || (store ? store.entities.getTypeName(m.expressId) : 'IfcProduct');
    const entityName = store ? store.entities.getName(m.expressId) : '';
    const globalId = store ? store.entities.getGlobalId(m.expressId) : '';
    const primName = sanitizeUsdIdent(`${ifcType}_${m.expressId}_${mIdx}`, `Mesh_${mIdx}`);

    meshLines.push(
      `    def Mesh "${primName}" (`,
      '        prepend apiSchemas = ["MaterialBindingAPI"]',
      '    )',
      '    {',
      `        custom string ifc:class = "${escapeUsdString(ifcType)}"`,
    );
    if (globalId) meshLines.push(`        custom string ifc:GlobalId = "${escapeUsdString(globalId)}"`);
    if (entityName) meshLines.push(`        custom string ifc:Name = "${escapeUsdString(entityName)}"`);
    meshLines.push(
      '        uniform bool doubleSided = 1',
      '        uniform token subdivisionScheme = "none"',
      `        float3[] extent = [(${fmtUsdNum(extMin[0])}, ${fmtUsdNum(extMin[1])}, ${fmtUsdNum(extMin[2])}), (${fmtUsdNum(extMax[0])}, ${fmtUsdNum(extMax[1])}, ${fmtUsdNum(extMax[2])})]`,
      `        int[] faceVertexCounts = [${faceCounts}]`,
      `        int[] faceVertexIndices = [${validIndices.join(', ')}]`,
      `        point3f[] points = [${pts.join(', ')}]`,
    );

    if (m.normals.length === vCount * 3) {
      const nrms: string[] = [];
      for (let i = 0; i < vCount; i++) {
        const nx = Number.isFinite(m.normals[i * 3]) ? m.normals[i * 3] : 0;
        const ny = Number.isFinite(m.normals[i * 3 + 1]) ? m.normals[i * 3 + 1] : 1;
        const nz = Number.isFinite(m.normals[i * 3 + 2]) ? m.normals[i * 3 + 2] : 0;
        nrms.push(`(${fmtUsdNum(nx)}, ${fmtUsdNum(ny)}, ${fmtUsdNum(nz)})`);
      }
      meshLines.push(`        normal3f[] normals = [${nrms.join(', ')}] (`, '            interpolation = "vertex"', '        )');
    }

    if (hasUvs && m.uvs) {
      const uvs: string[] = [];
      for (let i = 0; i < vCount; i++) {
        const u = Number.isFinite(m.uvs[i * 2]) ? m.uvs[i * 2] : 0;
        const v = Number.isFinite(m.uvs[i * 2 + 1]) ? 1 - m.uvs[i * 2 + 1] : 0;
        uvs.push(`(${fmtUsdNum(u)}, ${fmtUsdNum(v)})`);
      }
      meshLines.push(`        texCoord2f[] primvars:st = [${uvs.join(', ')}] (`, '            interpolation = "vertex"', '        )');
    }

    if (GUIDE_TYPES.has(ifcType.toUpperCase())) meshLines.push('        uniform token purpose = "guide"');
    meshLines.push(
      `        color3f[] primvars:displayColor = [(${fmtUsdNum(spec.diffuseLinear[0])}, ${fmtUsdNum(spec.diffuseLinear[1])}, ${fmtUsdNum(spec.diffuseLinear[2])})]`,
      `        float[] primvars:displayOpacity = [${fmtUsdNum(spec.opacity)}]`,
      `        rel material:binding = </World/Looks/${spec.name}>`,
    );
    if (Math.abs(ox) > 1e-9 || Math.abs(oy) > 1e-9 || Math.abs(oz) > 1e-9) {
      meshLines.push(
        `        double3 xformOp:translate = (${fmtUsdNum(ox)}, ${fmtUsdNum(oy)}, ${fmtUsdNum(oz)})`,
        '        uniform token[] xformOpOrder = ["xformOp:translate"]',
      );
    }
    meshLines.push('    }', '');
    emittedMeshes++;
    if (hasUvs) texturedMeshes++;
  }

  if (emittedMeshes === 0) {
    throw new UsdzExportError('NO_RENDER_GEOMETRY', 'USDZ export produced 0 emittable meshes.');
  }
  if (skippedInvalidMeshes > 0 || skippedInvalidTriangles > 0) {
    const parts: string[] = [];
    if (skippedInvalidMeshes > 0) parts.push(`${skippedInvalidMeshes} mesh(es) with fewer than 3 vertices or no valid triangles`);
    if (skippedInvalidTriangles > 0) parts.push(`${skippedInvalidTriangles} triangle(s) with out-of-range vertex indices`);
    warnings.push(`Skipped invalid USDZ geometry: ${parts.join(' and ')}.`);
  }
  if (strippedTexturesNoUv > 0) {
    warnings.push(`Omitted textures on ${strippedTexturesNoUv} mesh(es) without UV coordinates (exported with solid diffuse color).`);
  }

  const worldOps: string[] = [];
  const worldTransformLines: string[] = [];
  if (config.upAxis === 'Z') { worldTransformLines.push('    float xformOp:rotateX = 90'); worldOps.push('"xformOp:rotateX"'); }
  if (config.unitScale !== 1) {
    worldTransformLines.push(`    double3 xformOp:scale = (${config.unitScale}, ${config.unitScale}, ${config.unitScale})`);
    worldOps.push('"xformOp:scale"');
  }
  if (worldOps.length > 0) worldTransformLines.push(`    uniform token[] xformOpOrder = [${worldOps.join(', ')}]`);

  const usda = [
    '#usda 1.0', '(',
    '    defaultPrim = "World"',
    '    doc = "Generated by ifc-lite"',
    `    metersPerUnit = ${config.metersPerUnit}`,
    `    upAxis = "${config.upAxis}"`,
    '    customLayerData = {',
    `        string author = "${escapeUsdString(config.author)}"`,
    '        string generator = "ifc-lite"',
    '    }', ')', '',
    'def Xform "World"', '{',
    ...worldTransformLines, '',
    '    def Scope "Looks"', '    {',
    ...emitUsdMaterials(materials.values()),
    '    }', '',
    ...meshLines,
    '}', '',
  ].join('\n');

  return { usda, textures, meshCount: emittedMeshes, texturedMeshCount: texturedMeshes, warnings };
}
