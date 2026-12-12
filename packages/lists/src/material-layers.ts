/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CellValue, ColumnDefinition, ListDataProvider, ListRow } from './types.js';

// Reused type sets can expand a small input into a very large table. Refuse
// the entire result instead of silently reporting a partial quantity total.
const MAX_LAYER_CELLS = 5_000_000;

export function expandMaterialLayers(
  elements: ListRow[], provider: ListDataProvider, columns: ColumnDefinition[],
): ListRow[] {
  if (!provider.getMaterialLayerSets) throw new Error('This list provider cannot read material layers.');
  const rows: ListRow[] = [];
  for (const { entityId, modelId, values } of elements) {
    const sets = provider.getMaterialLayerSets(entityId);
    for (const [s, set] of sets.entries()) {
      if ((rows.length + set.layers.length) * Math.max(1, columns.length) > MAX_LAYER_CELLS) {
        throw new Error('Material layer list too large. Narrow the scope or select fewer columns.');
      }
      for (const [i, layer] of set.layers.entries()) {
        const cells = columns.map((column, j): CellValue => {
          if (column.source === 'material') {
            switch (column.propertyName) {
              case 'LayerSetName': return set.name ?? null;
              case 'LayerIndex': return i + 1;
              case 'LayerName': return layer.name ?? null;
              case 'LayerThickness': return Number.isFinite(layer.thickness) ? layer.thickness! : null;
              default: return layer.materialName ?? null;
            }
          }
          // Never attribute a parent measure to a layer or multiply it in a subtotal.
          if (column.source === 'quantity' || column.source === 'geometry'
            || (typeof values[j] === 'number' && column.source !== 'attribute')) return null;
          return values[j];
        });
        rows.push({ entityId, modelId, layer: { set: s + 1, index: i + 1 }, values: cells });
      }
    }
  }
  return rows;
}
