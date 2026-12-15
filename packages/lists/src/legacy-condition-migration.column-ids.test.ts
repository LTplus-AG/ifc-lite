/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A saved or imported list that repeats a column id is decoded with unique
 * ids (#13776): every consumer names columns by id, so the second of two such
 * columns could not otherwise be grouped, summed or sorted on its own.
 */

import { describe, expect, it } from 'vitest';
import { migrateLegacyListDefinition } from './legacy-condition-migration.js';

const saved = (columnIds: string[], extra: Record<string, unknown> = {}) => ({
  id: 'l', name: 'Imported', createdAt: 1, updatedAt: 1, entityTypes: [], groups: [],
  columns: columnIds.map((id, i) => ({ id, source: 'attribute', propertyName: `P${i}` })),
  ...extra,
});

describe('migrateLegacyListDefinition column ids (#13776)', () => {
  it('gives each repeat of an id after the first a fresh one, keeping the order and the rest of the column', () => {
    const list = migrateLegacyListDefinition(saved(['storey', 'storey', 'area', 'storey']));
    expect(list.columns.map((c) => [c.id, c.propertyName])).toEqual([
      ['storey', 'P0'], ['storey-2', 'P1'], ['area', 'P2'], ['storey-3', 'P3'],
    ]);
  });

  it('never takes an id another column already has', () => {
    const list = migrateLegacyListDefinition(saved(['storey', 'storey', 'storey-2']));
    expect(list.columns.map((c) => c.id)).toEqual(['storey', 'storey-3', 'storey-2']);
  });

  it('never takes an id a grouping or sort still names, even for a column the list no longer has', () => {
    const list = migrateLegacyListDefinition(saved(['storey', 'storey'], {
      grouping: { columnId: 'storey', sumColumnIds: ['storey-2'] },
      sortBy: { columnId: 'storey-3', direction: 'asc' },
    }));
    expect(list.columns.map((c) => c.id)).toEqual(['storey', 'storey-4']);
  });

  it('keeps grouping and sortBy on the column they named before', () => {
    const list = migrateLegacyListDefinition(saved(['storey', 'storey', 'area', 'area'], {
      grouping: { columnId: 'storey', columnIds: ['storey'], sumColumnIds: ['area'] },
      sortBy: { columnId: 'area', direction: 'desc' },
    }));
    expect(list.grouping).toEqual({ columnId: 'storey', columnIds: ['storey'], sumColumnIds: ['area'] });
    expect(list.sortBy).toEqual({ columnId: 'area', direction: 'desc' });
    expect(list.columns.map((c) => c.id)).toEqual(['storey', 'storey-2', 'area', 'area-2']);
  });

  it('is idempotent, and leaves a list with unique ids as it was', () => {
    const once = migrateLegacyListDefinition(saved(['a', 'a', 'b']));
    expect(migrateLegacyListDefinition(once).columns).toEqual(once.columns);
    const unique = saved(['a', 'b']);
    expect(migrateLegacyListDefinition(unique).columns).toBe(unique.columns);
  });
});
