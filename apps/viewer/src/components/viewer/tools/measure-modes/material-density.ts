/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DensityResult } from './weight';

/** The minimal shape this module needs from `extractMaterialPropertiesOnDemand`. */
export interface MaterialPsetGroupLike {
  materialId: number;
  materialName: string;
  psets: ReadonlyArray<{
    name: string;
    properties: ReadonlyArray<{
      name: string; value: unknown;
      unit?: string; unitSiScale?: number; unitSiOffset?: number;
    }>;
  }>;
}

/** What an element is made of, and whether that is all of it. */
export interface ElementMaterials {
  /** Every base material of the element. */
  ids?: readonly number[];
  /** `false` when a part of it names no material, such as an air gap. */
  complete: boolean;
  /** Only a set proven to be the sole assignment can speak for all parts. */
  wholeSetId?: number;
  single?: boolean;
  members?: readonly {
    materialId: number | null;
    memberId?: number;
    fraction?: number;
    thickness?: number;
  }[];
}

interface Reading { density: number; provenance: string }
const tolerance = 1e-9;
function agrees(a: number, b: number): boolean {
  return Math.abs(a - b) <= tolerance * Math.max(a, b);
}
function picked(reading: Reading): DensityResult {
  return { kind: 'density', pick: { ...reading, basis: 'derived-ifc-density' } };
}

const incomplete = { kind: 'none', reason: 'density-incomplete' } as const;
const ambiguous = { kind: 'none', reason: 'density-ambiguous' } as const;
const unreadable = { kind: 'none', reason: 'density-unit-unreadable' } as const;

/** Keep each unit and density paired until it has been converted to kg/m³. */
export function pickIfcDensity(
  groups: ReadonlyArray<MaterialPsetGroupLike>,
  toSi: (value: number) => number = (v) => v,
  materials: ElementMaterials,
): DensityResult {
  const readings = new Map<number, Reading>();
  for (const group of groups) {
    for (const pset of group.psets) {
      if (pset.name.trim().toLowerCase() !== 'pset_materialcommon') continue;
      for (const property of pset.properties) {
        if (property.name.trim().toLowerCase() !== 'massdensity') continue;
        const { value, unit, unitSiScale, unitSiOffset } = property;
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
        if (unitSiScale === undefined && (unit !== undefined || unitSiOffset !== undefined)) return unreadable;
        const density = unitSiScale === undefined ? toSi(value) : value * unitSiScale + (unitSiOffset ?? 0);
        if (!Number.isFinite(density) || (unitSiScale !== undefined && unitSiScale <= 0)) return unreadable;
        if (density <= 0) continue;
        const old = readings.get(group.materialId);
        if (old && !agrees(density, old.density)) return ambiguous;
        readings.set(group.materialId, { density, provenance: `${group.materialName} · ${pset.name}.${property.name}` });
      }
    }
  }
  if (!readings.size) return { kind: 'none', reason: 'no-density' };
  const members: NonNullable<ElementMaterials['members']> = materials.members ?? (materials.ids ?? []).map(materialId => ({ materialId }));
  const whole = materials.wholeSetId === undefined ? undefined : readings.get(materials.wholeSetId);
  if (whole) return picked(whole);

  let first: Reading | undefined;
  let common = true;
  let missing = !materials.complete;
  let total = 0;
  let weighted = 0;
  const sources = new Set<string>();
  for (const part of members) {
    const member = part.memberId === undefined ? undefined : readings.get(part.memberId);
    const material = part.materialId === null ? undefined : readings.get(part.materialId);
    if (member && material && !agrees(member.density, material.density)) return ambiguous;
    const reading = member ?? material;
    if (!reading) { missing = true; continue; }
    first ??= reading;
    common &&= agrees(reading.density, first.density);
    const share = part.fraction ?? part.thickness ?? NaN;
    weighted += share * reading.density;
    total += share;
    sources.add(reading.provenance);
  }
  if (!common && (!materials.single || !Number.isFinite(total) || total <= 0)) return ambiguous;
  if (!first || missing) return incomplete;
  if (common) return picked(first);
  const density = weighted / total;
  return Number.isFinite(density) ? picked({ density, provenance: [...sources].join(' + ') }) : unreadable;
}
