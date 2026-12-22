/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { SiteContextLayerKind } from '@ifc-lite/site-context';
import { SITE_CONTEXT_MATERIALS, scaleRgbaLuminance, type ContextVisualPalette, type RgbaTuple } from './context-lookdev';

// Display finishes only. Neither colours nor roughness are survey attributes.
// Keep water opaque so it participates in depth testing in both Live and Trace.
const finishes = {
  water:  { roughness: 0.23, natural: [0.23, 0.48, 0.55, 1], clay: [0.57, 0.70, 0.74, 1] },
  road:   { roughness: 0.91, natural: [0.42, 0.44, 0.46, 1], clay: [0.62, 0.61, 0.59, 1] },
  bridge: { roughness: 0.78, natural: [0.63, 0.60, 0.54, 1], clay: [0.71, 0.70, 0.67, 1] },
  trunk:  { roughness: 0.93, natural: [0.39, 0.28, 0.19, 1], clay: [0.49, 0.43, 0.36, 1] },
  canopy: { roughness: 0.89, natural: [0.28, 0.49, 0.27, 1], clay: [0.49, 0.59, 0.45, 1] },
} as const satisfies Record<string, {roughness: number; natural: RgbaTuple; clay: RgbaTuple}>;

type Surface = keyof typeof finishes;
function isSurface(value: unknown): value is Surface {
  return typeof value === 'string' && Object.hasOwn(finishes, value);
}

// Keep semantic identity with the mesh across federation and immutable style changes.
// A renderer may reuse the same roughness on completely different surfaces.
type ContextMaterial = NonNullable<MeshData['material']> & {
  contextRole: Surface | 'roof' | 'wall';
  contextScale: number;
};

export function partMaterial(kind: SiteContextLayerKind, name: string, scale: number): ContextMaterial | undefined {
  if (kind === 'buildings') {
    const roof = name === 'roof';
    return {
      ...(roof ? SITE_CONTEXT_MATERIALS.buildingRoof : SITE_CONTEXT_MATERIALS.buildings),
      contextRole: roof ? 'roof' : 'wall', contextScale: scale,
    };
  }
  if ((kind === 'terrain' || kind === 'vegetation') && isSurface(name)) {
    return { roughness: finishes[name].roughness, contextRole: name, contextScale: 1 };
  }
  return undefined;
}

export function surfaceColour(material: MeshData['material'], palette: ContextVisualPalette): MeshData['color'] | undefined {
  if (!material || !('contextRole' in material) || !isSurface(material.contextRole)) return undefined;
  const finish = finishes[material.contextRole];
  if (palette.id === 'shadow-study') return [...palette.terrain];
  return [...(palette.id === 'architectural-clay' ? finish.clay : finish.natural)];
}

export function buildingColour(mesh: MeshData, palette: ContextVisualPalette): MeshData['color'] {
  const material = mesh.material;
  const roof = material && 'contextRole' in material
    ? material.contextRole === 'roof'
    : material?.roughness === SITE_CONTEXT_MATERIALS.buildingRoof.roughness;
  const scale = material && 'contextScale' in material && typeof material.contextScale === 'number'
    ? material.contextScale : 1;
  return scaleRgbaLuminance(roof ? palette.buildingRoof : palette.buildings, scale);
}
