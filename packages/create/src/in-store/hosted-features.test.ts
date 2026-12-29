/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostedFeatures, type FeatureReader } from './hosted-features.js';

const ADHERES = 'IFCRELADHERESTOELEMENT', PROJECTS = 'IFCRELPROJECTSELEMENT';
const NAMES = {
  [ADHERES]: ['RelatingElement', 'RelatedSurfaceFeatures'],
  [PROJECTS]: ['RelatingElement', 'RelatedFeatureElement'],
};
interface Tie { id: number; type: keyof typeof NAMES; host: number; features: number[] }

/** A file with `ties`. Every other record is a surface feature, except the walls below #10. */
function readerOf(ties: readonly Tie[]): FeatureReader {
  const byId = new Map(ties.map(tie => [tie.id, tie]));
  return {
    declares: () => true,
    *ids(type: string) { for (const tie of ties) if (tie.type === type) yield tie.id; },
    entity(id: number) {
      const tie = byId.get(id);
      return tie
        ? { type: tie.type, names: NAMES[tie.type], attributes: [`#${tie.host}`, tie.features.map(feature => `#${feature}`)] }
        : { type: id < 10 ? 'IfcWall' : 'IfcSurfaceFeature', names: [], attributes: [] };
    },
  } as unknown as FeatureReader;
}

/** The rule in its plainest form: ask every relationship again for every feature. */
function plain(unsorted: readonly Tie[], removedId: number) {
  const ties = [...unsorted.filter(tie => tie.type === PROJECTS), ...unsorted.filter(tie => tie.type === ADHERES)];
  const relationships: number[] = [];
  const gone = new Set([removedId]);
  for (const host of gone) for (const tie of ties) {
    if (tie.host !== host && tie.id !== host) continue;
    if (tie.id !== removedId) relationships.push(tie.id);
    for (const feature of new Set(tie.features)) {
      if (feature >= 10 && !ties.some(other => other.type === tie.type && other.features.includes(feature) && other.id !== removedId && !gone.has(other.host))) gone.add(feature);
    }
  }
  gone.delete(removedId);
  return { features: [...gone].reverse(), relationships };
}

afterEach(() => vi.restoreAllMocks());

describe('hostedFeatures', () => {
  it('names the same records in the same order as asking every relationship for every feature', () => {
    let seed = 7;
    const next = (below: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % below; };
    let cascades = 0;
    for (let round = 0; round < 400; round++) {
      // Hosts and features come from one small pool, so there are shared features, chains, cycles and walls named as features.
      const ties = Array.from({ length: 1 + next(9) }, (_, i): Tie => ({
        id: 100 + i, type: next(3) ? ADHERES : PROJECTS, host: 6 + next(12), features: Array.from({ length: 1 + next(3) }, () => 6 + next(12)),
      }));
      for (const removedId of [6, 7, 12, 100]) {
        const expected = plain(ties, removedId);
        expect(hostedFeatures(readerOf(ties), removedId), JSON.stringify({ removedId, ties })).toEqual(expected);
        if (expected.features.length > 2) cascades++;
      }
    }
    expect(cascades).toBeGreaterThan(50);
  });

  it.each([['a relationship each', 1], ['two hosts that both go', 2]])('looks at each relationship once per feature: 400 features with %s', (_, hosts) => {
    const count = 400;
    // With two hosts, #11 is a feature of the wall #5 itself.
    const ties: Tie[] = hosts === 2 ? [{ id: 5000, type: ADHERES, host: 5, features: [11] }] : [];
    for (let i = 0; i < count; i++) for (let host = 0; host < hosts; host++) {
      ties.push({ id: 1000 + i * hosts + host, type: ADHERES, host: host ? 11 : 5, features: [100 + i] });
    }
    const reader = readerOf(ties);
    const lookups = [vi.spyOn(Set.prototype, 'has'), vi.spyOn(Map.prototype, 'get')];
    const { features, relationships } = hostedFeatures(reader, 5);
    const calls = lookups.reduce((sum, { mock }) => sum + mock.calls.length, 0);
    vi.restoreAllMocks();
    expect(features).toHaveLength(count + hosts - 1);
    expect(relationships).toHaveLength(ties.length);
    // One relationship per feature asked about every other one would be 160,000.
    expect(calls).toBeLessThan(40 * ties.length);
  });
});
