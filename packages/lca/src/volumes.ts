/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Turn per-element material volumes into {@link MaterialQuantity} shares.
 *
 * The input is the subset of `@ifc-lite/parser`'s per-element material-volume
 * shape (`extractMaterialVolumes`), declared structurally so this package stays
 * IFC-free.
 */

import { materialKey, type MaterialQuantity } from './calculate.js';

export interface VolumeShareInput {
  materialName?: string;
  fractionSource?: MaterialQuantity['fractionSource'];
  /** m3, or `null` when the element has no volume to split. */
  volume: number | null;
}

export interface ElementVolumesInput {
  entityId: number;
  /** m3. Carried onto the unnamed share of an element with no material. */
  elementVolume: number | null;
  associations: ReadonlyArray<{ shares: readonly VolumeShareInput[]; unresolved: boolean }>;
  /** `false` when the store cannot resolve material membership (server-parsed). */
  complete: boolean;
}

/** Compare what LCA would allocate to each material, independently of layer order. */
function materialVolumes(shares: readonly VolumeShareInput[]): Map<string, number | null> {
  const totals = new Map<string, number | null>();
  for (const { materialName, volume } of shares) {
    const key = materialKey(materialName ?? null);
    const prior = totals.get(key);
    totals.set(key, prior === null || volume === null ? null : (prior ?? 0) + volume);
  }
  return totals;
}

function assumesEqual(shares: readonly VolumeShareInput[]): boolean {
  let first: string | undefined;
  for (const share of shares) {
    if (share.fractionSource !== 'equal') continue;
    const name = materialKey(share.materialName ?? null);
    if (first !== undefined && (!name || name !== first)) return true;
    first = name;
  }
  return false;
}

function evidence(shares: readonly VolumeShareInput[]): number {
  if (assumesEqual(shares)) return 0;
  return shares.some(s => s.fractionSource === 'thickness' || s.fractionSource === 'width-quantity') ? 1 : 2;
}

/** A plain material can be a fallback for one layer of the breakdown (#13361).
 * Compare the other associations by material, keeping the strongest evidence. */
function consistentShares(el: ElementVolumesInput): readonly VolumeShareInput[] | null {
  if (el.associations.length < 2) return el.associations[0]?.shares ?? [];
  const detailed = el.associations.some(a => a.shares.length > 1);
  const breakdowns = el.associations.filter(a => !detailed || a.shares.length !== 1);
  const candidates = breakdowns.map(({ shares }) => ({
    shares, rank: evidence(shares),
    // Stable tie-break for equivalent rows, including repeated materials.
    key: JSON.stringify(shares.map(s => [s.materialName, s.volume, s.fractionSource])),
  }));
  const best = candidates.reduce((a, b) => b.rank > a.rank || (b.rank === a.rank && b.key < a.key) ? b : a);
  const expected = materialVolumes(best.shares);
  if (detailed) {
    for (const { shares } of el.associations) {
      if (shares.length !== 1) continue;
      const name = materialKey(shares[0].materialName ?? null);
      if (!name || !expected.has(name)) return null;
    }
  }
  const tolerance = Math.abs(el.elementVolume ?? 0) * 1e-6;
  for (const candidate of candidates) {
    if (candidate === best) continue;
    const actual = materialVolumes(candidate.shares);
    if (actual.size !== expected.size) return null;
    // A constituent set can state some fractions and guess only the rest.
    // If a name recurs in both, the stated part is still a lower bound.
    const partial = candidate.rank === 0 && best.rank > 0;
    const assumed = new Set(partial ? candidate.shares.filter(s => s.fractionSource === 'equal')
      .map(s => materialKey(s.materialName ?? null)) : []);
    const stated = partial ? materialVolumes(candidate.shares.filter(s => s.fractionSource !== 'equal')) : null;
    for (const [name, volume] of actual) {
      const other = expected.get(name);
      if (other === undefined) return null;
      if (assumed.has(name)) {
        const minimum = stated?.get(name);
        if (minimum !== undefined && (minimum === null || other === null || minimum > other + tolerance)) return null;
        continue;
      }
      if (other === volume) continue;
      if (other === null || volume === null || !(Math.abs(other - volume) <= tolerance)) return null;
    }
  }
  return best.shares;
}

/**
 * Keep one detailed breakdown, including repeated layers. Conflicting
 * assignments leave a single unresolved share, just like an unreadable
 * association. An occurrence's materials take priority over its type's.
 *
 * @param elementId maps the source entity id to the id results should carry
 *   (a federated global id in the viewer). Defaults to the entity id.
 */
export function sharesFromVolumes(
  elements: Iterable<ElementVolumesInput>,
  ifcTypeOf?: (entityId: number) => string | undefined,
  elementId: (entityId: number) => number = (id) => id,
): MaterialQuantity[] {
  const out: MaterialQuantity[] = [];
  for (const el of elements) {
    const base = { elementId: elementId(el.entityId), ifcType: ifcTypeOf?.(el.entityId) };
    // An unresolved association names the gap even when it also makes the
    // element incomplete, as the parser's reader reports it.
    const detailed = el.associations.some((a) => a.unresolved) ? null : consistentShares(el);
    if (!detailed || !el.complete) {
      out.push({ ...base, materialName: null, quantities: {}, unquantified: detailed ? 'incomplete' : 'unresolved' });
      continue;
    }
    // No material, or an empty set: one unnamed share keeps the element visible as unassigned.
    const shares: readonly VolumeShareInput[] = detailed.length ? detailed : [{ volume: el.elementVolume }];
    const assumed = assumesEqual(shares);
    const remainder = shares.some(s => s.fractionSource === 'fraction');
    for (const share of shares) {
      const authored = share.materialName ?? null;
      const materialName = materialKey(authored) ? authored : null;
      const row: MaterialQuantity = share.volume === null
        ? { ...base, materialName, quantities: {}, unquantified: 'no-quantity' }
        : { ...base, materialName, quantities: { m3: share.volume } };
      if (share.fractionSource) {
        // One implicit constituent gets the exact remainder of the authored
        // fractions. Repeated entries of one material still take one share.
        row.fractionSource = share.fractionSource === 'equal' && !assumed
          ? (remainder ? 'fraction' : 'single')
          : share.fractionSource;
      }
      out.push(row);
    }
  }
  return out;
}
