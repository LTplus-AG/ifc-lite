/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC appearance → OpenPBR inputs for the path-traced Render mode (#12386).
 *
 * Kept free of MuTracer imports so it stays a cheap, testable mapping; the
 * session turns these plain records into `OpenPBRMaterial` instances.
 *
 * Inputs are what reaches the raster renderer today: the apparent colour
 * (sRGB, alpha = 1 − Transparency) and the IFC-derived metallic/roughness
 * (#5582). Raster defaults are mirrored so both modes agree on an unstyled
 * element: matte dielectric at roughness 0.9, glass at 0.05.
 *
 * A name-based preset (#12436, `photoreal-material-presets.ts`) fills the
 * finish the file did not author. Precedence, per field: authored value,
 * then preset, then the raster default. Authored transparency always means
 * glazing, whatever the material is called.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { SceneInstancedPiece } from '@ifc-lite/renderer';
import { mixNumber, mixSurfaceOptics } from './photoreal-signature.js';
import { PHOTOREAL_PRESETS, type PhotorealPresetId } from './photoreal-material-presets.js';

/** Mirrors `DEFAULT_MATERIAL_ROUGHNESS` in `@ifc-lite/renderer` mesh-material.ts. */
export const PHOTOREAL_DEFAULT_ROUGHNESS = 0.9;
/** Mirrors `GLASS_ROUGHNESS` in `@ifc-lite/renderer` mesh-material.ts. */
export const PHOTOREAL_GLASS_ROUGHNESS = 0.05;
/** Below this alpha an element is glazing, not a slightly see-through solid. */
export const PHOTOREAL_GLASS_ALPHA = 0.95;
/** OpenPBR `emissionLuminance` of an emissive preset: a lit panel, not a light source that floods the room. */
export const PHOTOREAL_EMISSION_LUMINANCE = 4;
/** MuTracer's OpenPBR default `specularIor`. */
const DEFAULT_IOR = 1.5;

export interface PhotorealMaterialParams {
  baseColor: [number, number, number];
  baseMetalness: number;
  baseDiffuseRoughness: number;
  specularRoughness: number;
  specularIor: number;
  specularColor?: [number, number, number];
  specularWeight?: number;
  transmissionWeight: number;
  transmissionColor: [number, number, number];
  /** IFC glazing is modelled as thin panes or slabs with unreliable winding;
   *  thin-walled transmission does not depend on a consistent inside. */
  geometryThinWalled: boolean;
  emissionColor: [number, number, number];
  emissionLuminance: number;
  /** IFC winding is unreliable (see `MeshData.indices`), so every surface is two-sided. */
  doubleSided: true;
}

type OpticalRgb = readonly [number, number, number];
export interface SurfaceOptics {
  SurfaceColour: OpticalRgb;
  TransmissionColour?: number | OpticalRgb;
  ReflectionColour?: number | OpticalRgb;
  /** Retained with the authored style for scene identity. MuTracer does not scatter light in thin-walled panes. */
  DiffuseTransmissionColour?: number | OpticalRgb;
}

export interface PhotorealMaterialInput {
  color: readonly [number, number, number, number];
  metallic?: number;
  roughness?: number;
  surfaceOptics?: SurfaceOptics;
  /** Finish implied by the element's material name, applied where the file authored none. */
  preset?: PhotorealPresetId;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/** sRGB transfer → linear (IEC 61966-2-1). */
export function srgbToLinear(c: number): number {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * The preset that applies after authored evidence has its say: translucency
 * is glazing (an opaque preset cannot make it solid again) and an authored
 * metal is not glass.
 */
function authoredGlazing(input: PhotorealMaterialInput): boolean {
  return clamp01(input.color[3]) < PHOTOREAL_GLASS_ALPHA;
}

function effectivePreset(input: PhotorealMaterialInput): PhotorealPresetId | undefined {
  if (!input.preset) return undefined;
  const conflicts = PHOTOREAL_PRESETS[input.preset].transmissive
    ? (input.metallic ?? 0) > 0
    : authoredGlazing(input);
  return conflicts ? undefined : input.preset;
}

function linearRgb([r, g, b]: readonly [number, number, number]): [number, number, number] {
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

function transmissionTint(optics: SurfaceOptics | undefined): [number, number, number] | undefined {
  const value = optics?.TransmissionColour;
  if (value === undefined || !optics) return undefined;
  if (typeof value !== 'number') return linearRgb(value);
  const factor = clamp01(value);
  const [r, g, b] = optics.SurfaceColour;
  return linearRgb([r * factor, g * factor, b * factor]);
}

function authoredReflection(optics: SurfaceOptics | undefined): Pick<PhotorealMaterialParams, 'specularColor' | 'specularWeight'> {
  const value = optics?.ReflectionColour;
  if (value === undefined || !optics) return {};
  return typeof value === 'number'
    ? { specularColor: linearRgb(optics.SurfaceColour), specularWeight: clamp01(value) }
    : { specularColor: linearRgb(value) };
}

export function photorealMaterialParams(input: PhotorealMaterialInput): PhotorealMaterialParams {
  const [r, g, b] = input.color;
  const linear: [number, number, number] = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  const transmission = transmissionTint(input.surfaceOptics);
  const authoredGlass = authoredGlazing(input);
  const presetId = effectivePreset(input);
  const preset = presetId ? PHOTOREAL_PRESETS[presetId] : undefined;
  const shared = {
    baseColor: linear,
    ...authoredReflection(input.surfaceOptics),
    baseDiffuseRoughness: preset?.diffuseRoughness ?? 0,
    specularIor: preset?.ior ?? DEFAULT_IOR,
    emissionColor: linear,
    emissionLuminance: preset?.emissive ? PHOTOREAL_EMISSION_LUMINANCE : 0,
    doubleSided: true as const,
  };
  if (authoredGlass || preset?.transmissive) {
    // Tint glazing by its colour, but keep it mostly clear: IFC glass colours
    // are usually a mid blue/grey picked for a raster viewer, which taken
    // literally as transmittance makes windows near-opaque.
    const tint = linear.map((c) => 0.6 + 0.4 * c) as [number, number, number];
    return {
      ...shared,
      baseMetalness: 0,
      specularRoughness: clamp01(input.roughness ?? preset?.roughness ?? PHOTOREAL_GLASS_ROUGHNESS),
      transmissionWeight: 1,
      transmissionColor: transmission ?? tint,
      geometryThinWalled: true,
    };
  }
  return {
    ...shared,
    baseMetalness: clamp01(input.metallic ?? preset?.metalness ?? 0),
    specularRoughness: clamp01(input.roughness ?? preset?.roughness ?? PHOTOREAL_DEFAULT_ROUGHNESS),
    transmissionWeight: 0,
    transmissionColor: transmission ?? [1, 1, 1],
    geometryThinWalled: false,
  };
}

/**
 * Key that groups meshes sharing one material, so the scene adapter can merge
 * them into one geometry. Quantised to 1/255 like the raster colour batches.
 */
export function photorealMaterialKey(input: PhotorealMaterialInput): string {
  const q = (v: number | undefined): number => (v === undefined ? -1 : Math.round(clamp01(v) * 255));
  const [r, g, b, a] = input.color;
  const optics = input.surfaceOptics;
  const opticalKey = optics === undefined ? '' : `|${JSON.stringify([optics.SurfaceColour, optics.TransmissionColour, optics.ReflectionColour, optics.DiffuseTransmissionColour])}`;
  return `${q(r)},${q(g)},${q(b)},${q(a)},${authoredGlazing(input)}|${q(input.metallic)},${q(input.roughness)}|${effectivePreset(input) ?? ''}${opticalKey}`;
}

function sameOpticalValue(a: number | OpticalRgb | undefined, b: number | OpticalRgb | undefined): boolean {
  return a === b || (typeof a === 'object' && typeof b === 'object' &&
    a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
}

function sameOptics(a: SurfaceOptics | undefined, b: SurfaceOptics | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined &&
    sameOpticalValue(a.SurfaceColour, b.SurfaceColour) &&
    sameOpticalValue(a.TransmissionColour, b.TransmissionColour) &&
    sameOpticalValue(a.ReflectionColour, b.ReflectionColour) &&
    sameOpticalValue(a.DiffuseTransmissionColour, b.DiffuseTransmissionColour));
}

interface MaterialEntry {
  r: number; g: number; b: number; a: number;
  metallic: number | undefined;
  roughness: number | undefined;
  preset: PhotorealPresetId | undefined;
  material: PhotorealMaterialInput;
  key: string;
}

/**
 * One collect's Render materials by appearance. A key string per piece per
 * walk was GC pressure, and a memo kept per piece across walks held heap for
 * as long as the geometry lived (#12593): this allocates per distinct
 * material and is dropped with the collect.
 */
export class MaterialTable {
  private readonly entries = new Map<number, MaterialEntry[]>();

  get(md: MeshData | SceneInstancedPiece, preset?: PhotorealPresetId, optics?: SurfaceOptics): MaterialEntry {
    const color = md.color;
    const r = color[0], g = color[1], b = color[2], a = color[3];
    const metallic = 'linear' in md ? undefined : md.material?.metallic;
    const roughness = 'linear' in md ? undefined : md.material?.roughness;
    const finishHash = mixNumber(mixNumber(mixNumber(mixNumber(mixNumber(mixNumber(0, r), g), b), a), metallic ?? -1), roughness ?? -1);
    const hash = mixSurfaceOptics(finishHash, optics);
    let bucket = this.entries.get(hash);
    if (bucket) for (const e of bucket) {
      if (e.r === r && e.g === g && e.b === b && e.a === a && e.metallic === metallic && e.roughness === roughness
        && e.preset === preset && sameOptics(e.material.surfaceOptics, optics)) return e;
    }
    const material: PhotorealMaterialInput = {
      color, metallic, roughness, preset,
      ...(optics && { surfaceOptics: optics }),
    };
    const entry = { r, g, b, a, metallic, roughness, preset, material, key: photorealMaterialKey(material) };
    if (!bucket) { bucket = []; this.entries.set(hash, bucket); }
    bucket.push(entry);
    return entry;
  }
}
