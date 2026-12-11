/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Flavor, MergeConflict } from '@ifc-lite/extensions';

export type ConflictResolution = 'theirs' | 'ours' | 'base';

export function emptyAncestorFlavor(active: Flavor): Flavor {
  return {
    schemaVersion: 1, id: active.id, name: active.name, description: active.description,
    createdAt: active.createdAt, updatedAt: active.updatedAt,
    extensions: [], lenses: [], savedQueries: [], keybindings: [], layout: { state: {} }, settings: {},
  };
}

function upsertByKey<T>(
  items: T[],
  match: (item: T) => boolean,
  src: T | undefined,
  onExisting: (cur: T, next: T) => T = (_cur, next) => next,
  onInsert: (next: T) => T = (next) => next,
): T[] {
  const idx = items.findIndex(match);
  if (!src) return idx >= 0 ? items.filter((_, i) => i !== idx) : items;
  if (idx >= 0) return items.map((cur, i) => (i === idx ? onExisting(cur, src) : cur));
  return [...items, onInsert(src)];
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
    case 'extension_version':
      merged.extensions = upsertByKey(
        merged.extensions,
        (e) => e.id === conflict.key,
        source.extensions.find((e) => e.id === conflict.key),
        (cur, next) => ({ ...next, grantedCapabilities: [...cur.grantedCapabilities] }),
        (next) => ({ ...next, grantedCapabilities: [...next.grantedCapabilities] }),
      );
      return;
    case 'extension_capabilities':
      merged.extensions = upsertByKey(
        merged.extensions,
        (e) => e.id === conflict.key,
        source.extensions.find((e) => e.id === conflict.key),
        (cur, next) => ({ ...cur, grantedCapabilities: [...next.grantedCapabilities] }),
        (next) => ({ ...next }),
      );
      return;
    case 'setting': {
      const nextSettings = { ...merged.settings };
      if (Object.hasOwn(source.settings, conflict.key)) nextSettings[conflict.key] = source.settings[conflict.key];
      else delete nextSettings[conflict.key];
      merged.settings = nextSettings;
      return;
    }
    case 'lens':
      merged.lenses = upsertByKey(merged.lenses, (l) => l.id === conflict.key, source.lenses.find((l) => l.id === conflict.key));
      return;
    case 'saved_query':
      merged.savedQueries = upsertByKey(merged.savedQueries, (q) => q.id === conflict.key, source.savedQueries.find((q) => q.id === conflict.key));
      return;
    case 'keybinding':
      merged.keybindings = upsertByKey(merged.keybindings, (k) => `${k.command}@${k.key}` === conflict.key, source.keybindings.find((k) => `${k.command}@${k.key}` === conflict.key));
  }
}
