/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import type { ContextSnapshotFeature } from '../snapshot-types.js';
import { footprintRings, prismMesh, type FootprintSource } from './footprint-prism.js';

const SOURCE: FootprintSource = { label: 'BD TOPO', system: 'Lambert-93', extent: [0, 6_000_000, 1_400_000, 7_300_000] };
export const FRANCE_MAX_VERTICES = 120_000;
export class FranceFootprintBudgetError extends Error {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a BD TOPO object');
  return value as Record<string, unknown>;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function altitude(value: unknown): number | null {
  const h = number(value);
  return h !== null && h >= -500 && h <= 6000 ? h : null;
}

export function franceBuildingIdentity(value: unknown) {
  const feature = record(value);
  const props = record(feature.properties);
  if (feature.type !== 'Feature' || typeof props.cleabs !== 'string' || !/^BATIMENT[A-Z0-9]{1,64}$/.test(props.cleabs)) {
    throw new Error('Missing stable BD TOPO CLEABS');
  }
  return { id: props.cleabs, props, geometry: feature.geometry };
}

export function buildFranceBuilding(input: ReturnType<typeof franceBuildingIdentity>, sourceId: string,
  remainingVertices: number, terrain?: TerrainGrid): { feature: ContextSnapshotFeature; vertices: number } {
  const polygons = footprintRings(input.geometry, SOURCE);
  const vertices = polygons.reduce((sum, polygon) => sum + polygon.reduce((total, ring) => total + ring.length, 0), 0);
  if (vertices > remainingVertices) throw new FranceFootprintBudgetError('BD TOPO footprint budget exceeded');
  const [x, y] = polygons[0][0][0];
  const p = input.props;
  const sourceBase = altitude(p.altitude_minimale_sol);
  const sampledBase = terrain && sampleTerrain(terrain, x, y);
  const base = sourceBase ?? (sampledBase !== undefined && Number.isFinite(sampledBase) ? sampledBase : null);
  const height = number(p.hauteur);
  const use = typeof p.usage_1 === 'string' ? p.usage_1 : null;
  const mesh = base !== null && height !== null && height > 0 && height <= 1000
    ? prismMesh([{ polygons, bottom: 0, top: height }], [x, y], SOURCE.label) : null;
  const roofMin = altitude(p.altitude_minimale_toit);
  const roofMax = altitude(p.altitude_maximale_toit);
  const courtyards = polygons.reduce((total, polygon) => total + polygon.length - 1, 0);
  return { vertices, feature: {
    id: `building:ign:${input.id}`, sourceId, sourceObjectId: input.id,
    ifcType: 'IfcBuilding', name: use ?? 'Bâtiment',
    origin: [x, y, base ?? 0], mesh,
    attributes: { IfcLite_SiteContextBuilding: {
      ...(use !== null ? { ObjectType: use } : {}),
      ...(height !== null ? { HeightToHighestGutter: height } : {}),
      ...(sourceBase !== null ? { TerrainPoint: sourceBase } : {}),
      ...(roofMin !== null ? { RoofMin: roofMin } : {}),
      ...(roofMax !== null ? { RoofMax: roofMax } : {}),
    } },
    provenance: {
      ...(sourceBase === null ? { base: base !== null ? 'RGE_ALTI' : null } : {}),
      ...(!mesh ? { footprintLambert93: polygons } : {}),
      ...(courtyards > 0 ? { courtyardRings: courtyards } : {}),
      dateModification: typeof p.date_modification === 'string' ? p.date_modification : null,
      altimetryMethod: typeof p.methode_d_acquisition_altimetrique === 'string' ? p.methode_d_acquisition_altimetrique : null,
      altimetryPrecisionMetres: number(p.precision_altimetrique),
    },
  } };
}
