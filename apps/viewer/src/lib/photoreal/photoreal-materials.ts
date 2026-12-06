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
 */

/** Mirrors `DEFAULT_MATERIAL_ROUGHNESS` in `@ifc-lite/renderer` mesh-material.ts. */
export const PHOTOREAL_DEFAULT_ROUGHNESS = 0.9;
/** Mirrors `GLASS_ROUGHNESS` in `@ifc-lite/renderer` mesh-material.ts. */
export const PHOTOREAL_GLASS_ROUGHNESS = 0.05;
/** Below this alpha an element is glazing, not a slightly see-through solid. */
export const PHOTOREAL_GLASS_ALPHA = 0.95;

export interface PhotorealMaterialParams {
  baseColor: [number, number, number];
  baseMetalness: number;
  specularRoughness: number;
  transmissionWeight: number;
  transmissionColor: [number, number, number];
  /** IFC glazing is modelled as thin panes or slabs with unreliable winding;
   *  thin-walled transmission does not depend on a consistent inside. */
  geometryThinWalled: boolean;
  /** IFC winding is unreliable (see `MeshData.indices`), so every surface is two-sided. */
  doubleSided: true;
}

export interface PhotorealMaterialInput {
  color: readonly [number, number, number, number];
  metallic?: number;
  roughness?: number;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/** sRGB transfer → linear (IEC 61966-2-1). */
export function srgbToLinear(c: number): number {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function photorealMaterialParams(input: PhotorealMaterialInput): PhotorealMaterialParams {
  const [r, g, b, a] = input.color;
  const linear: [number, number, number] = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  const glass = clamp01(a) < PHOTOREAL_GLASS_ALPHA;
  if (glass) {
    // Tint glazing by its colour, but keep it mostly clear: IFC glass colours
    // are usually a mid blue/grey picked for a raster viewer, which taken
    // literally as transmittance makes windows near-opaque.
    const tint = linear.map((c) => 0.6 + 0.4 * c) as [number, number, number];
    return {
      baseColor: linear,
      baseMetalness: 0,
      specularRoughness: clamp01(input.roughness ?? PHOTOREAL_GLASS_ROUGHNESS),
      transmissionWeight: 1,
      transmissionColor: tint,
      geometryThinWalled: true,
      doubleSided: true,
    };
  }
  return {
    baseColor: linear,
    baseMetalness: clamp01(input.metallic ?? 0),
    specularRoughness: clamp01(input.roughness ?? PHOTOREAL_DEFAULT_ROUGHNESS),
    transmissionWeight: 0,
    transmissionColor: [1, 1, 1],
    geometryThinWalled: false,
    doubleSided: true,
  };
}

/**
 * Key that groups meshes sharing one material, so the scene adapter can merge
 * them into one geometry. Quantised to 1/255 like the raster colour batches.
 */
export function photorealMaterialKey(input: PhotorealMaterialInput): string {
  const q = (v: number | undefined): number => (v === undefined ? -1 : Math.round(clamp01(v) * 255));
  const [r, g, b, a] = input.color;
  return `${q(r)},${q(g)},${q(b)},${q(a)},${clamp01(a) < PHOTOREAL_GLASS_ALPHA}|${q(input.metallic)},${q(input.roughness)}`;
}
