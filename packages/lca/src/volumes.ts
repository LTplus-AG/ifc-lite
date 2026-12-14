/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Turn per-element material volumes into {@link MaterialQuantity} shares.
 *
 * The input is the subset of the per-element material-volume shape agreed for
 * `@ifc-lite/parser` (`extractMaterialVolumes`, in progress), declared
 * structurally so this package stays IFC-free.
 */

import { materialKey, type MaterialQuantity } from './calculate.js';

export interface VolumeShareInput {
  materialName?: string;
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

/**
 * One share per material layer, constituent or profile of the most detailed
 * material association (the one with most shares, first on a tie; never
 * summed across associations). The associations are the element's own, or
 * its type's when it has none, so this picks a multi-layer set over a plain
 * material fallback. Elements the source cannot resolve, in any
 * association, become one unnamed, unquantified share so they show up as gaps.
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
    const unresolved = el.associations.some((a) => a.unresolved);
    if (unresolved || !el.complete) {
      out.push({ ...base, materialName: null, quantities: {}, unquantified: unresolved ? 'unresolved' : 'incomplete' });
      continue;
    }
    // No material, or an empty set: one unnamed share keeps the element visible as unassigned.
    let detailed: readonly VolumeShareInput[] = [];
    for (const a of el.associations) if (a.shares.length > detailed.length) detailed = a.shares;
    const shares = detailed.length ? detailed : [{ volume: el.elementVolume }];
    for (const share of shares) {
      const authored = share.materialName ?? null;
      const materialName = materialKey(authored) ? authored : null;
      out.push(
        share.volume === null
          ? { ...base, materialName, quantities: {}, unquantified: 'no-quantity' }
          : { ...base, materialName, quantities: { m3: share.volume } },
      );
    }
  }
  return out;
}
