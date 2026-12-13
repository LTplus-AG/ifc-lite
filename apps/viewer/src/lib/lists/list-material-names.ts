/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ListDataProvider } from '@ifc-lite/lists';
import type { MaterialInfo } from '@ifc-lite/parser';

/** Every material-name string exposed by one material association. */
export function materialNamesOf(info: MaterialInfo | null): string[] {
  if (!info) return [];
  const names: string[] = [];
  const push = (s: string | undefined) => { if (s) names.push(s); };
  push(info.name);
  for (const l of info.layers ?? []) { push(l.materialName); push(l.name); }
  for (const c of info.constituents ?? []) { push(c.materialName); push(c.name); }
  for (const p of info.profiles ?? []) { push(p.materialName); push(p.name); }
  for (const m of info.materials ?? []) push(m.name);
  return names;
}

// An unreadable definition has no known kind. Preserve the coverage gap
// without inventing a layer or counting known non-layer sets as layers.
export function layerSets({ type, name, layers, unresolved }: MaterialInfo) {
  if (layers) return [{ name, layers, unresolved }];
  if (unresolved && (type === 'Material' || type === 'MaterialLayerSet')) return [{ name, layers: [], unresolved }];
  return [];
}

type ComponentSet = ReturnType<NonNullable<ListDataProvider['getMaterialComponentSets']>>[number];

/** Keep source order and repeated members. No weights are inferred from
 * fractions, profiles, list membership or a second material association. */
export function componentSets(info: MaterialInfo): ComponentSet[] {
  const { name, layers, profiles, constituents, materials } = info;
  const sets: ComponentSet[] = [];
  if (layers?.length) sets.push({ name, kind: 'Layer', members: layers });
  if (profiles?.length) {
    if (profiles.some(p => p.position)) {
      for (const position of ['Start', 'End'] as const) {
        const members = profiles.filter(p => p.position === position);
        if (members.length) sets.push({ name: members[0].setName, kind: 'Profile', members });
      }
    } else sets.push({ name, kind: 'Profile', members: profiles });
  }
  if (constituents?.length) sets.push({ name, kind: 'Constituent', members: constituents });
  if (materials?.length) sets.push({ kind: 'List', members: materials.map(({ name: materialName, ...rest }) => ({ materialName, ...rest })) });
  if (info.type === 'Material' && !info.unresolved) {
    sets.push({ kind: 'Material', members: [{ materialName: name, category: info.category }] });
  }
  // A readable empty set adds no component rows; only an incomplete one is flagged.
  if (info.unresolved) sets.push({ kind: 'Unresolved', name, members: [{}] });
  return sets;
}
