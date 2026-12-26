/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic material-label extraction for `ifc-lite git-diff`, resolving
 * `IfcMaterial`, `IfcMaterialLayerSet`, `IfcMaterialProfileSet`,
 * `IfcMaterialConstituentSet`, and `IfcMaterialList` associations.
 */

import { extractAllMaterialsOnDemand, type IfcDataStore, type MaterialInfo } from '@ifc-lite/parser';

/** Extract deterministic material labels for one comparable entity. */
export function extractElementMaterialLabels(store: IfcDataStore, expressId: number): string[] {
  const infos: MaterialInfo[] = extractAllMaterialsOnDemand(store, expressId);
  const labels: string[] = [];
  for (const info of infos) {
    if (info.type === 'Material') {
      if (info.name) labels.push(info.category ? `${info.name} (${info.category})` : info.name);
      else if (info.unresolved) labels.push('(unresolved material)');
    } else if (info.type === 'MaterialLayerSet') {
      const parts = (info.layers ?? []).map((layer) => {
        const name = layer.materialName ?? 'unnamed';
        return layer.thickness !== undefined ? `${name}:${layer.thickness}` : name;
      });
      const prefix = info.name ? `${info.name}: ` : '';
      labels.push(`${prefix}[${parts.join(', ')}]`);
    } else if (info.type === 'MaterialProfileSet') {
      const parts = (info.profiles ?? []).map((p) => p.materialName ?? p.name ?? 'unnamed');
      const prefix = info.name ? `${info.name}: ` : '';
      labels.push(`${prefix}[${parts.join(', ')}]`);
    } else if (info.type === 'MaterialConstituentSet') {
      const parts = (info.constituents ?? []).map((c) => {
        const mat = c.materialName ?? 'unnamed';
        return c.name ? `${c.name}=${mat}` : mat;
      });
      const prefix = info.name ? `${info.name}: ` : '';
      labels.push(`${prefix}[${parts.join(', ')}]`);
    } else if (info.type === 'MaterialList') {
      const parts = (info.materials ?? []).map((m) => (m.category ? `${m.name} (${m.category})` : m.name));
      labels.push(`[${parts.join(', ')}]`);
    }
  }
  return labels.sort();
}

/** True when two sorted material-label lists differ. */
export function materialsDiffer(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}
