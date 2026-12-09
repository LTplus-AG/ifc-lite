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

export interface PhotorealMaterialInput {
  color: readonly [number, number, number, number];
  metallic?: number;
  roughness?: number;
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
function effectivePreset(input: PhotorealMaterialInput): PhotorealPresetId | undefined {
  if (!input.preset) return undefined;
  const conflicts = PHOTOREAL_PRESETS[input.preset].transmissive
    ? (input.metallic ?? 0) > 0
    : clamp01(input.color[3]) < PHOTOREAL_GLASS_ALPHA;
  return conflicts ? undefined : input.preset;
}

export function photorealMaterialParams(input: PhotorealMaterialInput): PhotorealMaterialParams {
  const [r, g, b, a] = input.color;
  const linear: [number, number, number] = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  const authoredGlass = clamp01(a) < PHOTOREAL_GLASS_ALPHA;
  const presetId = effectivePreset(input);
  const preset = presetId ? PHOTOREAL_PRESETS[presetId] : undefined;
  const shared = {
    baseColor: linear,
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
      transmissionColor: tint,
      geometryThinWalled: true,
    };
  }
  return {
    ...shared,
    baseMetalness: clamp01(input.metallic ?? preset?.metalness ?? 0),
    specularRoughness: clamp01(input.roughness ?? preset?.roughness ?? PHOTOREAL_DEFAULT_ROUGHNESS),
    transmissionWeight: 0,
    transmissionColor: [1, 1, 1],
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
  return `${q(r)},${q(g)},${q(b)},${q(a)},${clamp01(a) < PHOTOREAL_GLASS_ALPHA}|${q(input.metallic)},${q(input.roughness)}|${effectivePreset(input) ?? ''}`;
}
