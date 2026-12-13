/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CellValue, ColumnDefinition, ListDataProvider, ListRow } from './types.js';

export interface MaterialComponentSet {
  name?: string;
  unresolved?: boolean;
  kind: 'Layer' | 'Profile' | 'Constituent' | 'List' | 'Material' | 'Unresolved';
  members: readonly {
    /** Original one-based position if a preceding member could not be read. */
    sourceIndex?: number;
    materialName?: string; name?: string; category?: string; materialCategory?: string;
    thickness?: number; fraction?: number; profileName?: string; profileType?: string;
    position?: 'Start' | 'End'; setName?: string;
  }[];
}

// Reused type sets can expand a small input into a very large table. Refuse
// the entire result instead of silently reporting a partial quantity total.
const MAX_LAYER_CELLS = 5_000_000;

export function expandMaterialLayers(
  elements: ListRow[], provider: ListDataProvider, columns: ColumnDefinition[], mode: true | 'components',
): { rows: ListRow[]; incompleteMaterials: boolean } {
  if (mode === 'components' ? !provider.getMaterialComponentSets : !provider.getMaterialLayerSets) {
    throw new Error(mode === 'components' ? 'This list provider cannot read material components.'
      : 'This list provider cannot read material layers.');
  }
  const rows: ListRow[] = [];
  let incompleteMaterials = false;
  for (const { entityId, modelId, values } of elements) {
    const sets: readonly MaterialComponentSet[] = mode === 'components'
      ? provider.getMaterialComponentSets!(entityId)
      : provider.getMaterialLayerSets!(entityId).map(set => ({ name: set.name, kind: 'Layer', members: set.layers, unresolved: set.unresolved }));
    for (const [s, set] of sets.entries()) {
      // Keep coverage separate from cells so grouping or hiding Kind cannot hide missing members.
      if (set.unresolved || set.kind === 'Unresolved') incompleteMaterials = true;
      if ((rows.length + set.members.length) * Math.max(1, columns.length) > MAX_LAYER_CELLS) {
        throw new Error('Material layer list too large. Narrow the scope or select fewer columns.');
      }
      for (const [i, member] of set.members.entries()) {
        const index = member.sourceIndex ?? i + 1;
        const cells = columns.map((column, j): CellValue => {
          if (column.source === 'material') {
            switch (column.propertyName) {
              case 'MaterialKind': return set.kind;
              case 'LayerSetName': return member.setName ?? set.name ?? null;
              case 'MaterialCategory':
                // A profile, layer or constituent's own category describes its role.
                return member.materialCategory ?? (set.kind === 'Material' || set.kind === 'List' ? member.category ?? null : null);
              case 'ProfileName': return member.profileName ?? null;
              case 'ProfileType': return member.profileType ?? null;
              case 'ProfilePosition': return member.position ?? null;
              case 'Fraction': return Number.isFinite(member.fraction) ? member.fraction! : null;
              case 'LayerIndex': return index;
              case 'LayerName': return member.name ?? null;
              case 'LayerThickness': return Number.isFinite(member.thickness) ? member.thickness! : null;
              default: return member.materialName?.trim() || member.name?.trim() || null;
            }
          }
          // Never attribute a parent measure to a layer or multiply it in a subtotal.
          if (column.source === 'quantity' || column.source === 'geometry'
            || typeof values[j] === 'number') return null;
          return values[j];
        });
        rows.push({ entityId, modelId, layer: { set: s + 1, index }, values: cells });
      }
    }
  }
  return { rows, incompleteMaterials };
}
