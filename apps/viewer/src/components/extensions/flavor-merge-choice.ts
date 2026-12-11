/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Flavor, MergeConflict } from '@ifc-lite/extensions';

export type ConflictResolution = 'theirs' | 'ours' | 'base';

export function emptyAncestorFlavor(active: Flavor): Flavor {
  return {
    schemaVersion: 1,
    id: active.id,
    name: active.name,
    description: active.description,
    createdAt: active.createdAt,
    updatedAt: active.updatedAt,
    extensions: [],
    lenses: [],
    savedQueries: [],
    keybindings: [],
    layout: { state: {} },
    settings: {},
  };
}

/**
 * Apply the user's selected side ('theirs' | 'ours' | 'base') for a single
 * conflict onto `merged`. Handles `'ours'` explicitly too so default merge
 * tie-breakers (e.g. semver max or capability intersection) never override an
 * intentional selection.
 */
export function applyMergeChoice(
  merged: Flavor,
  conflict: MergeConflict,
  choice: ConflictResolution,
  theirs: Flavor,
  ours: Flavor,
  base: Flavor,
): void {
  const source = choice === 'theirs' ? theirs : choice === 'ours' ? ours : base;
  switch (conflict.kind) {
    case 'extension_version': {
      const src = source.extensions.find((e) => e.id === conflict.key);
      const idx = merged.extensions.findIndex((e) => e.id === conflict.key);
      if (!src) {
        if (idx >= 0) merged.extensions.splice(idx, 1);
        return;
      }
      if (idx >= 0) {
        merged.extensions[idx] = {
          ...src,
          grantedCapabilities: [...merged.extensions[idx].grantedCapabilities],
        };
      } else {
        merged.extensions = [...merged.extensions, { ...src, grantedCapabilities: [...src.grantedCapabilities] }];
      }
      break;
    }
    case 'extension_capabilities': {
      const src = source.extensions.find((e) => e.id === conflict.key);
      const idx = merged.extensions.findIndex((e) => e.id === conflict.key);
      if (!src) {
        if (idx >= 0) merged.extensions.splice(idx, 1);
        return;
      }
      if (idx >= 0) {
        merged.extensions[idx] = {
          ...merged.extensions[idx],
          grantedCapabilities: [...src.grantedCapabilities],
        };
      } else {
        merged.extensions = [...merged.extensions, { ...src }];
      }
      break;
    }
    case 'setting': {
      const nextSettings = { ...merged.settings };
      if (Object.hasOwn(source.settings, conflict.key)) {
        nextSettings[conflict.key] = source.settings[conflict.key];
      } else {
        delete nextSettings[conflict.key];
      }
      merged.settings = nextSettings;
      break;
    }
    case 'lens': {
      const src = source.lenses.find((l) => l.id === conflict.key);
      const idx = merged.lenses.findIndex((l) => l.id === conflict.key);
      if (!src) {
        if (idx >= 0) merged.lenses.splice(idx, 1);
        return;
      }
      if (idx >= 0) merged.lenses[idx] = src;
      else merged.lenses = [...merged.lenses, src];
      break;
    }
    case 'saved_query': {
      const src = source.savedQueries.find((q) => q.id === conflict.key);
      const idx = merged.savedQueries.findIndex((q) => q.id === conflict.key);
      if (!src) {
        if (idx >= 0) merged.savedQueries.splice(idx, 1);
        return;
      }
      if (idx >= 0) merged.savedQueries[idx] = src;
      else merged.savedQueries = [...merged.savedQueries, src];
      break;
    }
    case 'keybinding': {
      const atIdx = conflict.key.lastIndexOf('@');
      const command = atIdx >= 0 ? conflict.key.slice(0, atIdx) : conflict.key;
      const key = atIdx >= 0 ? conflict.key.slice(atIdx + 1) : '';
      const src = source.keybindings.find((k) => k.command === command && k.key === key);
      const idx = merged.keybindings.findIndex((k) => k.command === command && k.key === key);
      if (!src) {
        if (idx >= 0) merged.keybindings.splice(idx, 1);
        return;
      }
      if (idx >= 0) merged.keybindings[idx] = src;
      else merged.keybindings = [...merged.keybindings, src];
      break;
    }
  }
}
