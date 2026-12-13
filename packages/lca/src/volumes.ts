/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Turn per-element material volumes into {@link MaterialQuantity} shares.
 *
 * The input is the subset of `@ifc-lite/parser`'s `ElementMaterialVolumes`
 * that LCA reads, declared structurally so this package stays IFC-free: pass
 * `extractMaterialVolumes(store, id)` results straight in.
 */

import type { MaterialQuantity } from './calculate.js';

export interface VolumeShareInput {
  materialName?: string;
  /** m3, or `null` when the element has no volume to split. */
  volume: number | null;
}

export interface ElementVolumesInput {
  entityId: number;
  associations: ReadonlyArray<{ shares: readonly VolumeShareInput[]; unresolved: boolean }>;
  /** `false` when the store cannot resolve material membership (server-parsed). */
  complete: boolean;
}

/**
 * One share per material layer, constituent or profile of the first material
 * association (never summed across associations). Elements the source cannot
 * resolve become one unnamed, unquantified share so they show up as gaps.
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
    const first = el.associations[0];
    if (!el.complete || first?.unresolved) {
      out.push({ ...base, materialName: null, quantities: {}, unquantified: el.complete ? 'unresolved' : 'incomplete' });
      continue;
    }
    if (!first) continue;
    for (const share of first.shares) {
      const materialName = share.materialName ?? null;
      out.push(
        share.volume === null
          ? { ...base, materialName, quantities: {}, unquantified: 'no-quantity' }
          : { ...base, materialName, quantities: { m3: share.volume } },
      );
    }
  }
  return out;
}
