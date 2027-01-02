/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChangeSetManager,
  MutablePropertyView,
  generateChangeSetId,
  generateMutationId,
} from '../src/index.js';

const FIXED_TIMESTAMP = 1_700_000_000_000;
const FIXED_RANDOM = 0.123456789;
const EXPECTED_RANDOM_SUFFIX = FIXED_RANDOM.toString(36).substring(2, 9);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mutation and change-set ID generation', () => {
  it('generates strictly unique mutation IDs within the same millisecond under constant Math.random', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TIMESTAMP);
    vi.spyOn(Math, 'random').mockReturnValue(FIXED_RANDOM);

    const count = 50;
    const ids = Array.from({ length: count }, () => generateMutationId());

    expect(new Set(ids).size).toBe(count);

    let previousCounter: number | null = null;
    for (const id of ids) {
      const parts = id.split('_');
      expect(parts).toHaveLength(4);
      expect(parts[0]).toBe('mut');
      expect(parts[1]).toBe(String(FIXED_TIMESTAMP));
      expect(parts[3]).toBe(EXPECTED_RANDOM_SUFFIX);

      const counter = Number.parseInt(parts[2] ?? '', 36);
      expect(Number.isSafeInteger(counter) && counter > 0).toBe(true);
      if (previousCounter !== null) {
        expect(counter).toBe(previousCounter + 1);
      }
      previousCounter = counter;
    }
  });

  it('generates strictly unique change-set IDs within the same millisecond under constant Math.random', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TIMESTAMP);
    vi.spyOn(Math, 'random').mockReturnValue(FIXED_RANDOM);

    const count = 50;
    const ids = Array.from({ length: count }, () => generateChangeSetId());

    expect(new Set(ids).size).toBe(count);

    let previousCounter: number | null = null;
    for (const id of ids) {
      const parts = id.split('_');
      expect(parts).toHaveLength(4);
      expect(parts[0]).toBe('cs');
      expect(parts[1]).toBe(String(FIXED_TIMESTAMP));
      expect(parts[3]).toBe(EXPECTED_RANDOM_SUFFIX);

      const counter = Number.parseInt(parts[2] ?? '', 36);
      expect(Number.isSafeInteger(counter) && counter > 0).toBe(true);
      if (previousCounter !== null) {
        expect(counter).toBe(previousCounter + 1);
      }
      previousCounter = counter;
    }
  });

  it('remains strictly unique when Math.random returns 0', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TIMESTAMP);
    vi.spyOn(Math, 'random').mockReturnValue(0);

    const mutationIds = Array.from({ length: 10 }, () => generateMutationId());
    const changeSetIds = Array.from({ length: 10 }, () => generateChangeSetId());

    expect(new Set(mutationIds).size).toBe(10);
    expect(new Set(changeSetIds).size).toBe(10);
    for (const id of mutationIds) {
      expect(id.startsWith(`mut_${FIXED_TIMESTAMP}_`)).toBe(true);
    }
    for (const id of changeSetIds) {
      expect(id.startsWith(`cs_${FIXED_TIMESTAMP}_`)).toBe(true);
    }
  });

  it('prevents duplicate journal identities in MutablePropertyView under identical clock and RNG output', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TIMESTAMP);
    vi.spyOn(Math, 'random').mockReturnValue(FIXED_RANDOM);

    const view = new MutablePropertyView(null, 'model-1');
    const first = view.setProperty(1, 'Pset_WallCommon', 'Reference', 'W-01');
    const second = view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'REI60');
    const third = view.setProperty(2, 'Pset_WallCommon', 'Reference', 'W-02');

    const ids = [first.id, second.id, third.id];
    expect(new Set(ids).size).toBe(3);
    expect(view.getMutations().map((mutation) => mutation.id)).toEqual(ids);
  });

  it('prevents ChangeSetManager entries from colliding under identical clock and RNG output', () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TIMESTAMP);
    vi.spyOn(Math, 'random').mockReturnValue(FIXED_RANDOM);

    const manager = new ChangeSetManager();
    const first = manager.createChangeSet('First');
    const second = manager.createChangeSet('Second');
    const imported = manager.importChangeSet(manager.exportChangeSet(first.id));
    const merged = manager.mergeChangeSets([first.id, second.id], 'Merged');

    const ids = [first.id, second.id, imported.id, merged.id];
    expect(new Set(ids).size).toBe(4);
    expect(manager.getAllChangeSets()).toHaveLength(4);
  });
});
