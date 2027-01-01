/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Show only…" on a storey row: this storey, and when asked only its walls, doors and so on.
 * Both parts are the states the tree already has (Solo and the class filter), so the chips
 * in the footer name them and each can be lifted by itself.
 */

import type { EntityRef } from '@/store/types';
import { resolveEntityRef, useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { applyLevelDisplayMode } from '@/store/levelDisplay';
import { typeVisibilityKey } from '@/store/typeVisibilityFilter';
import { classFamily, compareClassFamilies } from '@/lib/ifc-class-plural';
import { effectiveRowType } from './treeOverlay';

export interface ShowOnlyChoice {
  family: string;
  count: number;
}

function familyOf(globalId: number): string | null {
  const { models, ifcDataStore, mutationViews } = useViewerStore.getState();
  const ref = resolveEntityRef(globalId);
  const store = models.get(ref.modelId)?.ifcDataStore ?? ifcDataStore;
  const type = store && effectiveRowType(store, mutationViews.get(ref.modelId), ref.expressId);
  return type ? classFamily(type) : null;
}

/** What stands on a storey, by plain class, familiar classes first. */
export function showOnlyChoices(elements: readonly number[]): ShowOnlyChoice[] {
  const counts = new Map<string, number>();
  for (const id of elements) {
    const family = familyOf(id);
    if (family) counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  return [...counts].map(([family, count]) => ({ family, count })).sort((a, b) => compareClassFamilies(a.family, b.family));
}

/** Every element of a class family in the loaded models, plus those `elements` the session retyped or added. */
function familyMembers(family: string, elements: readonly number[]): number[] {
  const { models, ifcDataStore } = useViewerStore.getState();
  const ids = new Set(elements.filter((id) => familyOf(id) === family));
  const stores = models.size > 0
    ? [...models].map(([modelId, model]) => [modelId, model.ifcDataStore] as const)
    : [['legacy', ifcDataStore] as const];
  for (const [modelId, store] of stores) {
    // @raw-entity-enumeration-ok file rows, each checked against its effective class below; retyped and added parts arrive as `elements`
    for (const [type, members] of store?.entityIndex.byType ?? []) {
      if (classFamily(type) !== family) continue;
      for (const expressId of members) {
        const id = toGlobalIdFromModels(models, modelId, expressId);
        if (familyOf(id) === family) ids.add(id);
      }
    }
  }
  return [...ids];
}

/** Show this storey and nothing else; with a `family`, of it only that class. An older isolation would hide part of it, so it goes; a class that is switched off (rooms, by default) is switched on. */
export function showOnlyOnStorey(storeys: readonly EntityRef[], elements: readonly number[], family: string | null, label: string): void {
  applyLevelDisplayMode('solo', storeys);
  const state = useViewerStore.getState();
  state.clearIsolation();
  state.clearClassFilter();
  if (!family) return;
  const toggle = typeVisibilityKey(family);
  if (toggle && !state.typeVisibility[toggle]) state.toggleTypeVisibility(toggle);
  state.setClassFilter(familyMembers(family, elements), label);
}
