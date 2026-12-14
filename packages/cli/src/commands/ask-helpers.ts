/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared recipe types and property/quantity helpers for `ifc-lite ask`.
 */

import { filterBuildingElements } from '@ifc-lite/sdk/headless';
import { firstNonBlank } from '../output.js';
import type { CliAskBim, CliAskEntity, CliAskStore, CliEntityRef } from './cli-bim-types.js';

export interface RecipeResult {
  answer: string;
  [key: string]: unknown;
}

export interface Recipe {
  name: string;
  patterns: RegExp[];
  description: string;
  execute: (bim: CliAskBim, store: CliAskStore, match?: RegExpMatchArray) => RecipeResult;
}

/**
 * Get exterior walls and their total area. Returns whether IsExternal data exists at all.
 */
export function getExteriorWalls(bim: CliAskBim): { exteriorWalls: CliAskEntity[]; area: number; hasIsExternalData: boolean } {
  const walls = bim.query().byType('IfcWall').toArray();
  const exteriorWalls: CliAskEntity[] = [];
  let area = 0;
  let hasIsExternalData = false;

  for (const w of walls) {
    const isExt = getPropValue(bim, w.ref, 'Pset_WallCommon', 'IsExternal');
    if (isExt !== undefined) {
      hasIsExternalData = true;
      if (isExt === true || isExt === 'TRUE' || isExt === '.T.') {
        exteriorWalls.push(w);
        area += getQuantity(bim, w.ref, ['GrossSideArea', 'NetSideArea']);
      }
    }
  }

  return { exteriorWalls, area, hasIsExternalData };
}

/** Read the first matching numeric quantity value across an entity's quantity sets. */
export function getQuantity(bim: CliAskBim, ref: CliEntityRef | undefined, names: string[]): number {
  if (ref === undefined) return 0;
  try {
    const qsets = bim.quantities(ref);
    for (const qset of qsets) {
      for (const q of qset.quantities) {
        if (names.includes(q.name)) {
          return Number(q.value) || 0;
        }
      }
    }
  } catch {
    // swallow-ok: entity lacks readable quantity sets in this recipe aggregate; treat as 0
  }
  return 0;
}

/** Read a single property value from a named property set on an entity, or undefined when missing. */
export function getPropValue(bim: CliAskBim, ref: CliEntityRef | undefined, psetName: string, propName: string): unknown {
  if (ref === undefined) return undefined;
  try {
    const psets = bim.properties(ref);
    for (const pset of psets) {
      if (pset.name === psetName) {
        const prop = pset.properties?.find(p => p.name === propName);
        if (prop) return prop.value;
      }
    }
  } catch {
    // swallow-ok: entity lacks readable property sets in this recipe lookup; treat as missing
  }
  return undefined;
}

const EXTREME_TYPE_MAP: Record<string, string> = {
  wall: 'IfcWall', slab: 'IfcSlab', window: 'IfcWindow', door: 'IfcDoor',
  column: 'IfcColumn', beam: 'IfcBeam', roof: 'IfcRoof', pile: 'IfcPile',
};

/** Locate the largest or smallest building element of the hinted IFC type by area or volume. */
export function findExtremeElement(bim: CliAskBim, typeHint: string, mode: 'largest' | 'smallest'): RecipeResult {
  const ifcType = EXTREME_TYPE_MAP[typeHint] ?? ('Ifc' + typeHint.charAt(0).toUpperCase() + typeHint.slice(1));
  const areaNames = ifcType === 'IfcWall'
    ? ['GrossSideArea', 'NetSideArea']
    : ['GrossArea', 'NetArea', 'Area', 'GrossSideArea'];

  const typed = bim.query().byType(ifcType).toArray().filter((e): e is CliAskEntity & { type: string } => typeof e.type === 'string');
  const entities = filterBuildingElements(typed);
  let bestEntity: CliAskEntity | null = null;
  let bestValue = mode === 'largest' ? 0 : Infinity;
  for (const e of entities) {
    const val = getQuantity(bim, e.ref, areaNames) || getQuantity(bim, e.ref, ['GrossVolume', 'NetVolume']);
    if (mode === 'largest' ? val > bestValue : val > 0 && val < bestValue) {
      bestValue = val;
      bestEntity = e;
    }
  }
  if (!bestEntity) {
    const suffix = mode === 'largest' ? 'found' : 'with quantities found';
    return { answer: `No ${ifcType} entities ${suffix}`, count: 0 };
  }
  const label = mode === 'largest' ? 'Largest' : 'Smallest';
  return {
    answer: `${label} ${ifcType}: "${firstNonBlank(bestEntity.name) ?? '(unnamed)'}" with ${round(bestValue)} (m2 or m3)`,
    name: bestEntity.name,
    globalId: bestEntity.globalId,
    value: round(bestValue),
    type: ifcType,
  };
}

/** Round a numeric measurement to two decimal places for recipe summaries. */
export function round(n: number): number {
  return Math.round(n * 100) / 100;
}
