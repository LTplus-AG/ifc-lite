/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { createCachedAccessor } from './cached-accessor.js';
import type { IFCDataAccessor } from '../types.js';

const base: IFCDataAccessor = {
  getEntityType: () => undefined,
  getEntityName: () => undefined,
  getGlobalId: () => undefined,
  getDescription: () => undefined,
  getObjectType: () => undefined,
  getEntitiesByType: () => [],
  getAllEntityIds: () => [],
  getPropertyValue: () => undefined,
  getPropertySets: () => [],
  getClassifications: () => [],
  getMaterials: () => [],
  getParent: () => undefined,
  getAttribute: () => undefined,
};

describe('createCachedAccessor: lists over the whole model', () => {
  const lists = ['getEntitiesWithProperties', 'getEntitiesWithClassifications', 'getEntitiesWithMaterials'] as const;

  it.each(lists)('%s is asked again after it threw, then kept', (name) => {
    const list = vi.fn<() => number[]>()
      .mockImplementationOnce(() => { throw new Error('not readable yet'); })
      .mockReturnValue([1, 2]);
    const cached = createCachedAccessor({ ...base, [name]: list });
    expect(() => cached[name]?.()).toThrow('not readable yet');
    expect(cached[name]?.()).toEqual([1, 2]);
    expect(cached[name]?.()).toEqual([1, 2]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it.each(lists)('%s is asked once when it has no list', (name) => {
    const list = vi.fn(() => undefined);
    const cached = createCachedAccessor({ ...base, [name]: list });
    expect(cached[name]?.()).toBeUndefined();
    expect(cached[name]?.()).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(1);
  });
});
