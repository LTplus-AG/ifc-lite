/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Architectural context look-dev presets for terrain, neighbouring buildings,
 * earth skirts, and cadastral parcels.
 *
 * `architectural-clay` preserves the viewer's exact default neutral massing
 * palette; alternative presets tune contrast for aerial draping, hypsometric
 * elevation inspection, or high-albedo solar/shadow studies.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { SiteContextFeature, SiteContextLayer } from '@ifc-lite/site-context';

export type ContextVisualStyle =
  | 'architectural-clay'
  | 'satellite-natural'
  | 'topographic-elevation'
  | 'shadow-study';

export const CONTEXT_VISUAL_STYLES: readonly ContextVisualStyle[] = [
  'architectural-clay',
  'satellite-natural',
  'topographic-elevation',
  'shadow-study',
];

export type RgbaTuple = readonly [number, number, number, number];

export interface ContextVisualPalette {
  readonly id: ContextVisualStyle;
  readonly terrain: RgbaTuple;
  readonly skirt: RgbaTuple;
  readonly parcel: RgbaTuple;
  readonly parcelCasing: RgbaTuple;
  readonly buildings: RgbaTuple;
  readonly vegetation: RgbaTuple;
  readonly buildingRoof: RgbaTuple;
}

const VEGETATION_COLOUR: RgbaTuple = [0.33, 0.52, 0.27, 1];

const PALETTES: Record<ContextVisualStyle, ContextVisualPalette> = {
  'architectural-clay': {
    id: 'architectural-clay',
    terrain: [0.80, 0.78, 0.72, 1],
    skirt: [0.47, 0.44, 0.40, 1],
    parcel: [1.0, 0.36, 0.05, 1],
    parcelCasing: [0.10, 0.08, 0.07, 1],
    buildings: [0.74, 0.74, 0.73, 1],
    vegetation: VEGETATION_COLOUR,
    buildingRoof: [0.56, 0.56, 0.55, 1],
  },
  'satellite-natural': {
    id: 'satellite-natural',
    terrain: [0.72, 0.74, 0.66, 1],
    skirt: [0.36, 0.34, 0.30, 1],
    parcel: [0.98, 0.45, 0.09, 1],
    parcelCasing: [0.09, 0.09, 0.09, 1],
    buildings: [0.78, 0.76, 0.72, 1],
    vegetation: VEGETATION_COLOUR,
    buildingRoof: [0.46, 0.48, 0.52, 1],
  },
  'topographic-elevation': {
    id: 'topographic-elevation',
    terrain: [0.68, 0.78, 0.68, 1],
    skirt: [0.34, 0.38, 0.36, 1],
    parcel: [0.88, 0.22, 0.22, 1],
    parcelCasing: [0.12, 0.12, 0.14, 1],
    buildings: [0.82, 0.83, 0.84, 1],
    vegetation: VEGETATION_COLOUR,
    buildingRoof: [0.58, 0.61, 0.66, 1],
  },
  'shadow-study': {
    id: 'shadow-study',
    terrain: [0.90, 0.90, 0.89, 1],
    skirt: [0.55, 0.55, 0.54, 1],
    parcel: [0.95, 0.30, 0.15, 1],
    parcelCasing: [0.15, 0.15, 0.15, 1],
    buildings: [0.86, 0.86, 0.85, 1],
    vegetation: VEGETATION_COLOUR,
    buildingRoof: [0.74, 0.74, 0.73, 1],
  },
};

export function resolveContextPalette(style: ContextVisualStyle = 'architectural-clay'): ContextVisualPalette {
  return PALETTES[style];
}

/** Default neighbouring-building clay tones, single-sourced from the clay palette. */
export const NEIGHBOUR_TONES = {
  wall: PALETTES['architectural-clay'].buildings,
  roof: PALETTES['architectural-clay'].buildingRoof,
} as const satisfies Record<'wall' | 'roof', RgbaTuple>;

/** PBR finish metadata for site-context meshes (`smoothNormals` opts terrain into smooth vertex shading). */
export interface SiteContextMeshMaterial {
  readonly metallic?: number;
  readonly roughness: number;
  readonly smoothNormals?: boolean;
}

export const SITE_CONTEXT_MATERIALS = {
  terrain: { roughness: 0.94, smoothNormals: true },
  skirt: { roughness: 0.97 },
  buildings: { roughness: 0.84 },
  buildingRoof: { roughness: 0.72 },
} as const satisfies Record<'terrain' | 'skirt' | 'buildings' | 'buildingRoof', SiteContextMeshMaterial>;

/** Deterministic ±4% luminance scale per building so adjacent volumes read distinctly. */
export function buildingLuminanceScale(featureId: string, index: number): number {
  let hash = Math.imul(index + 1, 2654435761);
  for (let i = 0; i < featureId.length; i += 1) {
    hash = Math.imul(hash ^ featureId.charCodeAt(i), 16777619);
  }
  const unit = ((hash >>> 0) % 1001) / 500 - 1;
  return 1 + unit * 0.04;
}

/** Scale RGB luminance channels while preserving alpha and clamping to [0, 1]. */
export function scaleRgbaLuminance(
  rgba: RgbaTuple,
  scale: number,
): [number, number, number, number] {
  return [
    Math.min(1, Math.max(0, rgba[0] * scale)),
    Math.min(1, Math.max(0, rgba[1] * scale)),
    Math.min(1, Math.max(0, rgba[2] * scale)),
    rgba[3],
  ];
}

const HYPSOMETRIC_STOPS: readonly (readonly [number, readonly [number, number, number]])[] = [
  [0.0, [0.42, 0.62, 0.48]], // valley green
  [0.35, [0.68, 0.76, 0.56]], // lowland sage
  [0.65, [0.82, 0.74, 0.56]], // upland ochre
  [0.85, [0.68, 0.58, 0.50]], // rocky slope
  [1.0, [0.88, 0.89, 0.91]], // alpine ridge
];

/** Continuous hypsometric elevation tint for `topographic-elevation` terrain inspection. */
export function hypsometricTerrainColor(
  elevationM: number,
  minElevationM: number,
  maxElevationM: number,
): [number, number, number, number] {
  const span = maxElevationM - minElevationM;
  const t = !Number.isFinite(span) || span <= 1e-6
    ? 0.5
    : Math.max(0, Math.min(1, (elevationM - minElevationM) / span));
  for (let i = 0; i + 1 < HYPSOMETRIC_STOPS.length; i += 1) {
    const [t0, c0] = HYPSOMETRIC_STOPS[i]!;
    const [t1, c1] = HYPSOMETRIC_STOPS[i + 1]!;
    if (t <= t1 || i + 2 === HYPSOMETRIC_STOPS.length) {
      const f = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0;
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
        1,
      ];
    }
  }
  return [0.68, 0.78, 0.68, 1];
}

const HYPSOMETRIC_BANDS = 6;

export function terrainElevationRange(
  layer: SiteContextLayer,
  isSkirt: (feature: SiteContextFeature) => boolean,
): { minH: number; maxH: number; nonSkirtCount: number } {
  let minH = Infinity, maxH = -Infinity, nonSkirtCount = 0;
  for (const feature of layer.features) {
    if (!feature.mesh || feature.mesh.indices.length === 0 || isSkirt(feature)) continue;
    nonSkirtCount += 1;
    const h0 = feature.origin[2];
    const p = feature.mesh.positions;
    for (let i = 2; i < p.length; i += 3) {
      const h = h0 + p[i]!;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  return Number.isFinite(minH) ? { minH, maxH, nonSkirtCount } : { minH: 0, maxH: 0, nonSkirtCount: 0 };
}

export function meanFeatureElevation(feature: SiteContextFeature): number {
  const p = feature.mesh?.positions;
  if (!p || p.length < 3) return feature.origin[2];
  let sum = 0;
  const count = Math.floor(p.length / 3);
  for (let i = 2; i < p.length; i += 3) sum += p[i]!;
  return feature.origin[2] + sum / count;
}

function partitionElevationBands(
  indices: Uint32Array,
  positions: Float32Array,
  axisOffset: 1 | 2,
  originHeight: number,
  minH: number,
  maxH: number,
  emit: (bandIndices: Uint32Array, color: [number, number, number, number]) => MeshData,
): MeshData[] {
  const span = maxH - minH;
  if (!Number.isFinite(span) || span <= 1e-6) return [];
  const buckets: number[][] = Array.from({ length: HYPSOMETRIC_BANDS }, () => []);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    const triH = originHeight + (positions[a * 3 + axisOffset]! + positions[b * 3 + axisOffset]! + positions[c * 3 + axisOffset]!) / 3;
    const band = Math.min(HYPSOMETRIC_BANDS - 1, Math.max(0, Math.floor(((triH - minH) / span) * HYPSOMETRIC_BANDS)));
    buckets[band]!.push(a, b, c);
  }
  const out: MeshData[] = [];
  for (let band = 0; band < HYPSOMETRIC_BANDS; band += 1) {
    if (buckets[band]!.length === 0) continue;
    const bandMidH = minH + ((band + 0.5) / HYPSOMETRIC_BANDS) * span;
    out.push(emit(new Uint32Array(buckets[band]!), hypsometricTerrainColor(bandMidH, minH, maxH)));
  }
  return out;
}

export function hypsometricBandMeshes(
  feature: SiteContextFeature,
  expressId: number,
  origin: [number, number, number],
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  minH: number,
  maxH: number,
  material: MeshData['material'],
): MeshData[] {
  const uvs = feature.mesh?.uvs;
  return partitionElevationBands(indices, feature.mesh!.positions, 2, feature.origin[2], minH, maxH, (bandIndices, color) => ({
    expressId,
    ifcType: feature.ifcType,
    positions,
    normals,
    indices: bandIndices,
    origin,
    color,
    ...(material ? { material } : {}),
    ...(uvs ? { uvs } : {}),
  }));
}

/** Partition an already-converted Y-up viewer terrain mesh into hypsometric elevation bands. */
export function hypsometricBandViewerMesh(
  mesh: MeshData,
  minY: number,
  maxY: number,
): MeshData[] {
  const oy = mesh.origin ? mesh.origin[1] : 0;
  return partitionElevationBands(mesh.indices, mesh.positions, 1, oy, minY, maxY, (bandIndices, color) => ({
    ...mesh,
    indices: bandIndices,
    color,
  }));
}
