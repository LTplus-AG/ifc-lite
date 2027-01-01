/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which rows of a colour legend stand for something drawn in that colour.
 * Colouring by class also groups relations, units, text styles and assemblies
 * that are drawn only through their parts: they have a colour in the legend,
 * and nothing in the model that shows it.
 */

import type { AutoColorLegendEntry } from '@ifc-lite/lens';
import { meshedIdsOf } from '@/lib/object-count';
import { buildModelViewIdFilter } from '@/lib/type-view-visibility';

export interface LegendByShape {
  shaped: AutoColorLegendEntry[];
  shapeless: AutoColorLegendEntry[];
}

type DrawnResult = Parameters<typeof meshedIdsOf>[0][number] & { meshes?: Parameters<typeof buildModelViewIdFilter>[0] };

/** Split `legend` in its own order. Before any geometry has arrived, every row counts as shaped. */
export function splitLegendByShape(
  legend: readonly AutoColorLegendEntry[],
  idsByEntry: ReadonlyMap<string, readonly number[]>,
  results: readonly (DrawnResult | null | undefined)[],
): LegendByShape {
  const meshed = meshedIdsOf(results);
  if (meshed.size === 0) return { shaped: [...legend], shapeless: [] };
  // A type's own geometry shows only in the Types view.
  const gates = results.map((result) => buildModelViewIdFilter(result?.meshes ?? []));
  const isDrawn = (id: number) => meshed.has(id) && gates.every((inModelView) => inModelView(id));

  const shaped: AutoColorLegendEntry[] = [];
  const shapeless: AutoColorLegendEntry[] = [];
  for (const entry of legend) {
    const ids = idsByEntry.get(entry.id);
    (!ids || ids.some(isDrawn) ? shaped : shapeless).push(entry);
  }
  return { shaped, shapeless };
}
