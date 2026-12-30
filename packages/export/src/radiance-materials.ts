/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Radiance material extraction from IFC surface styles and element properties.
 *
 * Maps IFC sRGB colours, transparency, metallic/roughness finishes, and glazing
 * semantics onto physically valid Radiance primitives:
 *   - `plastic` for opaque dielectric surfaces
 *   - `metal` for metallic surfaces
 *   - `glass` for glazing (converting visual transmittance T -> transmissivity tn)
 *   - `trans` for non-glazing translucent materials preserving reflectance + transmittance
 */

import { extractPropertiesOnDemand, extractTypePropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import {
  RADIANCE_DEFAULTS,
  RadianceExportError,
  type RadianceMaterialInfo,
  type RadianceMaterialPrimitive,
} from './radiance-types.js';

const GLAZING_TYPES = new Set(['IFCWINDOW', 'IFCWINDOWSTANDARDCASE', 'IFCCURTAINWALL']);
const GLAZING_PLATE_TYPES = new Set(['IFCPLATE', 'IFCPLATESTANDARDCASE']);
const GLAZING_DOOR_TYPES = new Set(['IFCDOOR', 'IFCDOORSTANDARDCASE']);
const VLT_PROPERTY_NAMES = new Set([
  'visiblelighttransmittance', 'visuallighttransmittance', 'lighttransmittance',
  'visualtransmittance', 'glazingtransmittance', 'vlt',
]);

function clamp(v: number, lo: number, hi: number, fallback: number = lo): number {
  if (!Number.isFinite(v)) return fallback;
  return v < lo ? lo : v > hi ? hi : v;
}

/** Exact IEC 61966-2-1 sRGB -> linear-light reflectance conversion. */
export function srgbToLinear(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/**
 * Photopic luminance / reflectance using the standard Radiance RGB weights
 * (0.265*R + 0.670*G + 0.065*B).
 */
export function radiancePhotopicValue(rgb: readonly [number, number, number]): number {
  return 0.265 * rgb[0] + 0.670 * rgb[1] + 0.065 * rgb[2];
}

/**
 * Convert visual transmittance T in [0, 1] to Radiance `glass` transmissivity `tn`
 * for standard architectural soda-lime glass (index of refraction n = 1.52).
 */
export function transmittanceToTransmissivity(transmittance: number): number {
  const t = clamp(transmittance, 0, 0.999);
  if (t <= 1e-6) return 0;
  const tn =
    (Math.sqrt(0.8402528435 + 0.0072522239 * t * t) - 0.9166530661) /
    (0.0036261119 * t);
  return clamp(tn, 0, 1);
}

/** Inverse of `transmittanceToTransmissivity` for roundtrip verification. */
export function transmissivityToTransmittance(tn: number): number {
  const x = clamp(tn, 0, 1);
  if (x <= 1e-6) return 0;
  const r = 0.04258; // normal-incidence Fresnel reflectance for n = 1.52: ((n-1)/(n+1))^2
  return ((1 - r) * (1 - r) * x) / (1 - r * r * x * x);
}

function fmt(n: number): string {
  const v = Math.abs(n) < 1e-7 ? 0 : n;
  return v.toFixed(5).replace(/\.?0+$/, (m) => (m.startsWith('.') ? '' : m));
}

function findVltInPropertySets(
  psets: ReadonlyArray<{ properties: ReadonlyArray<{ name: string; value: unknown }> }> | undefined,
): number | undefined {
  if (!psets) return undefined;
  for (const pset of psets) {
    for (const prop of pset.properties) {
      const normalized = prop.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!VLT_PROPERTY_NAMES.has(normalized)) continue;
      const numeric = typeof prop.value === 'number' ? prop.value : Number(prop.value);
      if (!Number.isFinite(numeric)) continue;
      // Accept percentage (e.g. 65) or ratio (0.65).
      const ratio = numeric > 1 && numeric <= 100 ? numeric / 100 : numeric;
      if (ratio > 0 && ratio < 1) return clamp(ratio, 0.05, 0.96);
    }
  }
  return undefined;
}

function readElementTransmittanceOverride(
  expressId: number,
  store?: IfcDataStore,
): number | undefined {
  if (!store) return undefined;
  try {
    const occPsets = store.onDemandPropertyMap && store.onDemandPropertyMap.size > 0
      ? extractPropertiesOnDemand(store, expressId)
      : store.properties.getForEntity(expressId);
    const occVlt = findVltInPropertySets(occPsets);
    if (occVlt !== undefined) return occVlt;
    const typePsets = extractTypePropertiesOnDemand(store, expressId)?.properties;
    return findVltInPropertySets(typePsets);
  } catch {
    // swallow-ok: property sets are optional optical overrides; fall back to surface style alpha
    return undefined;
  }
}

export class RadianceMaterialLibrary {
  private readonly byKey = new Map<string, RadianceMaterialInfo>();
  private readonly ordered: RadianceMaterialInfo[] = [];
  private readonly vltCache = new Map<number, number | null>();
  private readonly opaqueFallbackWindowIds = new Set<number>();
  private readonly opaqueVltDoorIds = new Set<number>();
  private readonly extraWarnings = new Set<string>();
  private readonly defaultGlazingTransmittance: number;

  constructor(defaultGlazingTransmittance: number = RADIANCE_DEFAULTS.defaultGlazingTransmittance) {
    if (
      !Number.isFinite(defaultGlazingTransmittance) ||
      defaultGlazingTransmittance <= 0 ||
      defaultGlazingTransmittance >= 1
    ) {
      throw new RadianceExportError(
        'INVALID_OPTION',
        `defaultGlazingTransmittance must be in (0, 1), got ${defaultGlazingTransmittance}`,
      );
    }
    this.defaultGlazingTransmittance = defaultGlazingTransmittance;
  }

  private lookupVlt(expressId: number, store?: IfcDataStore): number | undefined {
    if (!store) return undefined;
    const cached = this.vltCache.get(expressId);
    if (cached !== undefined) return cached ?? undefined;
    const found = readElementTransmittanceOverride(expressId, store);
    this.vltCache.set(expressId, found ?? null);
    return found;
  }

  /**
   * Resolve or create the Radiance material modifier for one mesh submesh.
   * Pass `hasTransparentSibling: true` when another submesh of the same element
   * is transparent so opaque window frames stay opaque even with a VLT override.
   */
  resolveForMesh(
    mesh: MeshData,
    store?: IfcDataStore,
    options?: { readonly hasTransparentSibling?: boolean },
  ): RadianceMaterialInfo {
    const typeUpper = (mesh.ifcType || 'IfcBuildingElement').toUpperCase();
    const srgbR = clamp(mesh.color[0] ?? 0.7, 0, 1, 0.7);
    const srgbG = clamp(mesh.color[1] ?? 0.7, 0, 1, 0.7);
    const srgbB = clamp(mesh.color[2] ?? 0.7, 0, 1, 0.7);
    const alpha = clamp(mesh.color[3] ?? 1, 0, 1, 1);
    const linR = srgbToLinear(srgbR);
    const linG = srgbToLinear(srgbG);
    const linB = srgbToLinear(srgbB);

    const metallic = clamp(mesh.material?.metallic ?? 0, 0, 1, 0);
    const defaultRoughness = metallic >= 0.5 ? 0.1 : 0.15;
    const roughness = clamp(mesh.material?.roughness ?? defaultRoughness, 0, 1, defaultRoughness);

    const styleTransparency = clamp(1 - alpha, 0, 1);
    const vltOverride = this.lookupVlt(mesh.expressId, store);

    // Glazing classification:
    //  1. Transparent submeshes of IfcWindow / IfcCurtainWall (transparency > 0.05)
    //     or IfcPlate / IfcDoor (transparency >= 0.35) become `glass` (with VLT override if present).
    //  2. Opaque submeshes of an element that ALSO has a transparent sibling stay opaque.
    //  3. Opaque-only IfcPlate with an explicit VLT property (common for curtain-wall glazing panels)
    //     uses that VLT as `glass`. Opaque-only IfcDoor with VLT stays opaque and warns.
    //  4. Opaque-only IfcWindow / IfcCurtainWall falls back to VLT or default glazing transmittance
    //     and records a warning noting total transmission is approximate.
    const isWindowLike = GLAZING_TYPES.has(typeUpper);
    const isPlate = GLAZING_PLATE_TYPES.has(typeUpper);
    const isDoor = GLAZING_DOOR_TYPES.has(typeUpper);
    const hasTransparentSibling = options?.hasTransparentSibling ?? false;
    const isOpaqueWindowFallback = isWindowLike && styleTransparency <= 0.05 && !hasTransparentSibling;
    const isOpaquePlateWithVlt = isPlate && vltOverride !== undefined && styleTransparency <= 0.05 && !hasTransparentSibling;
    if (isDoor && vltOverride !== undefined && styleTransparency <= 0.05 && !hasTransparentSibling) {
      this.opaqueVltDoorIds.add(mesh.expressId);
    }
    const isGlazing =
      (isWindowLike && styleTransparency > 0.05) ||
      ((isPlate || isDoor) && styleTransparency >= 0.35) ||
      isOpaqueWindowFallback ||
      isOpaquePlateWithVlt;

    let primitive: RadianceMaterialPrimitive;
    let rgb: [number, number, number];
    let reflectance: number;
    let transmittance: number;
    let transmissivity: number | undefined;
    let specularity: number;

    if (isGlazing) {
      if (isOpaqueWindowFallback) this.opaqueFallbackWindowIds.add(mesh.expressId);
      primitive = 'glass';
      const requestedT = clamp(
        vltOverride ?? (styleTransparency > 0.05 ? styleTransparency : this.defaultGlazingTransmittance),
        0.05,
        0.96,
      );
      // Preserve gentle colour tint from the IFC surface style while anchoring luminance to requestedT.
      const tintLuma = radiancePhotopicValue([linR, linG, linB]);
      const tnR = transmittanceToTransmissivity(tintLuma > 0.05 ? clamp((linR / tintLuma) * requestedT, 0.02, 0.96) : requestedT);
      const tnG = transmittanceToTransmissivity(tintLuma > 0.05 ? clamp((linG / tintLuma) * requestedT, 0.02, 0.96) : requestedT);
      const tnB = transmittanceToTransmissivity(tintLuma > 0.05 ? clamp((linB / tintLuma) * requestedT, 0.02, 0.96) : requestedT);
      rgb = [tnR, tnG, tnB];
      transmittance = radiancePhotopicValue([
        transmissivityToTransmittance(tnR),
        transmissivityToTransmittance(tnG),
        transmissivityToTransmittance(tnB),
      ]);
      transmissivity = transmittanceToTransmissivity(transmittance);
      if (Math.abs(transmittance - requestedT) > 0.02) {
        this.extraWarnings.add(
          `Glazing colour/Fresnel limit on ${mesh.ifcType || 'IfcBuildingElement'} capped Radiance glass transmittance to ${transmittance.toFixed(2)} instead of requested ${requestedT.toFixed(2)}.`,
        );
      }
      reflectance = 0.08;
      specularity = 0.08;
    } else if (styleTransparency > 0.05) {
      // Translucent non-glazing dielectric (e.g. skylight diffuser, frosted panel):
      // Radiance `trans` scales RGB so `(1 - spec) * photopic(RGB) = reflectance + transmittance` (`B3`).
      primitive = 'trans';
      specularity = 0.04;
      const requestedTrans = clamp(vltOverride ?? styleTransparency, 0.05, 0.92);
      const rawLuma = radiancePhotopicValue([linR, linG, linB]);
      const maxDiffuseTotal = 1 - specularity;
      const baseRefl = Math.min(rawLuma, Math.max(0, maxDiffuseTotal - requestedTrans));
      const targetTotal = baseRefl + requestedTrans;
      const targetLuma = targetTotal / maxDiffuseTotal;
      const maxLin = Math.max(linR, linG, linB);
      if (rawLuma > 1e-5 && maxLin > 1e-5) {
        const scale = Math.min(targetLuma / rawLuma, 0.98 / maxLin);
        rgb = [
          clamp(linR * scale, 0.01, 0.98),
          clamp(linG * scale, 0.01, 0.98),
          clamp(linB * scale, 0.01, 0.98),
        ];
      } else {
        const c = clamp(targetLuma, 0.01, 0.98);
        rgb = [c, c, c];
      }
      const actualTotal = radiancePhotopicValue(rgb) * maxDiffuseTotal;
      const tFrac = targetTotal > 1e-5 ? clamp(requestedTrans / targetTotal, 0, 1) : 0.5;
      transmittance = clamp(actualTotal * tFrac, 0, 1);
      reflectance = clamp(actualTotal * (1 - tFrac), 0, 1);
      if (Math.abs(transmittance - requestedTrans) > 0.02) {
        this.extraWarnings.add(
          `Saturated colour on translucent ${mesh.ifcType || 'IfcBuildingElement'} capped Radiance trans transmittance to ${transmittance.toFixed(2)} instead of requested ${requestedTrans.toFixed(2)}.`,
        );
      }
    } else if (metallic >= 0.5) {
      primitive = 'metal';
      rgb = [clamp(linR, 0.02, 0.96), clamp(linG, 0.02, 0.96), clamp(linB, 0.02, 0.96)];
      reflectance = radiancePhotopicValue(rgb);
      transmittance = 0;
      specularity = clamp(metallic, 0.5, 0.95);
    } else {
      primitive = 'plastic';
      rgb = [clamp(linR, 0.02, 0.95), clamp(linG, 0.02, 0.95), clamp(linB, 0.02, 0.95)];
      reflectance = radiancePhotopicValue(rgb);
      transmittance = 0;
      specularity = clamp(0.02 + (1 - roughness) * 0.05, 0.01, 0.1);
    }

    const q = (v: number) => Math.round(v * 1000);
    const key = [primitive, q(rgb[0]), q(rgb[1]), q(rgb[2]), q(specularity), q(roughness), q(transmittance)].join('_');

    const existing = this.byKey.get(key);
    if (existing) return existing;

    const index = this.ordered.length;
    const prefix = isGlazing ? 'glazing' : primitive;
    const id = `mat_${prefix}_${index}`;
    const info: RadianceMaterialInfo = {
      id,
      primitive,
      rgb,
      reflectance,
      transmittance,
      ...(transmissivity !== undefined ? { transmissivity } : {}),
      specularity,
      roughness,
      isGlazing,
      sourceLabel: mesh.ifcType || 'IfcBuildingElement',
    };
    this.byKey.set(key, info);
    this.ordered.push(info);
    return info;
  }

  /** Derive a per-face `glass` material for a closed non-planar solid crossed `layers` times. */
  resolveSplitTransmittance(base: RadianceMaterialInfo, layers: number): RadianceMaterialInfo {
    const nLayers = Math.max(1, layers);
    const splitRgb: [number, number, number] = [0, 1, 2].map((i) => {
      const chT = transmissivityToTransmittance(base.rgb[i]);
      return transmittanceToTransmissivity(clamp(Math.pow(chT, 1 / nLayers), 0.02, 0.96));
    }) as [number, number, number];
    const faceChT: [number, number, number] = [
      transmissivityToTransmittance(splitRgb[0]),
      transmissivityToTransmittance(splitRgb[1]),
      transmissivityToTransmittance(splitRgb[2]),
    ];
    const faceT = radiancePhotopicValue(faceChT);
    const tn = transmittanceToTransmissivity(faceT);
    const realized = radiancePhotopicValue([
      Math.pow(faceChT[0], nLayers),
      Math.pow(faceChT[1], nLayers),
      Math.pow(faceChT[2], nLayers),
    ]);
    if (Math.abs(realized - base.transmittance) > 0.02) {
      this.extraWarnings.add(
        `Closed non-planar glazing (${base.sourceLabel}) capped effective transmittance to ${realized.toFixed(2)} instead of ${base.transmittance.toFixed(2)}.`,
      );
    }
    const q = (v: number) => Math.round(v * 1000);
    const key = ['glass', q(splitRgb[0]), q(splitRgb[1]), q(splitRgb[2]), q(base.specularity), q(base.roughness), q(faceT)].join('_');
    const existing = this.byKey.get(key);
    if (existing) return existing;
    const info: RadianceMaterialInfo = {
      ...base,
      id: `mat_glazing_${this.ordered.length}`,
      rgb: splitRgb,
      transmittance: faceT,
      transmissivity: tn,
    };
    this.byKey.set(key, info);
    this.ordered.push(info);
    return info;
  }

  /** Collect summary warnings produced during material classification. */
  collectWarnings(): string[] {
    const out: string[] = [];
    if (this.opaqueFallbackWindowIds.size > 0) {
      out.push(
        `${this.opaqueFallbackWindowIds.size} window/curtain-wall element(s) had no transparent submesh; applied glazing transmittance (VLT or default ${this.defaultGlazingTransmittance}) to their entire geometry because frames could not be separated, so total light transmission through these openings is approximate.`,
      );
    }
    if (this.opaqueVltDoorIds.size > 0) {
      out.push(
        `${this.opaqueVltDoorIds.size} opaque IfcDoor element(s) carried a glazing transmittance (VLT) property but had no transparent submesh; exported as opaque because the glazing panel could not be separated.`,
      );
    }
    for (const w of this.extraWarnings) out.push(w);
    return out;
  }

  list(): RadianceMaterialInfo[] {
    return [...this.ordered];
  }

  /** Serialize all collected materials into a Radiance `materials.rad` document. */
  serializeRad(): string {
    const lines: string[] = [
      '# Radiance materials generated by ifc-lite',
      `# Material count: ${this.ordered.length}`,
      '',
    ];

    for (const m of this.ordered) {
      const safeLabel = m.sourceLabel.replace(/[\r\n]+/g, ' ');
      lines.push(`# ${m.id} (${safeLabel}) reflectance=${m.reflectance.toFixed(3)} transmittance=${m.transmittance.toFixed(3)}`);
      if (m.primitive === 'glass') {
        lines.push(`void glass ${m.id}`, '0', '0', `3 ${fmt(m.rgb[0])} ${fmt(m.rgb[1])} ${fmt(m.rgb[2])}`, '');
      } else if (m.primitive === 'trans') {
        const total = m.reflectance + m.transmittance;
        const tFrac = total > 1e-5 ? clamp(m.transmittance / total, 0, 1) : 0.5;
        const tSpec = clamp(1 - m.roughness, 0, 1);
        lines.push(`void trans ${m.id}`, '0', '0', `7 ${fmt(m.rgb[0])} ${fmt(m.rgb[1])} ${fmt(m.rgb[2])} ${fmt(m.specularity)} ${fmt(m.roughness)} ${fmt(tFrac)} ${fmt(tSpec)}`, '');
      } else {
        lines.push(`void ${m.primitive} ${m.id}`, '0', '0', `5 ${fmt(m.rgb[0])} ${fmt(m.rgb[1])} ${fmt(m.rgb[2])} ${fmt(m.specularity)} ${fmt(m.roughness)}`, '');
      }
    }

    return lines.join('\n');
  }
}
