/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostedFeatures, readFeatureHostGraph, type FeatureReader } from './hosted-features.js';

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

  it('keeps legacy single-id hostedFeatures and batch readFeatureHostGraph linear without reading unrelated high-fan-out hosts/openings', () => {
    const openingCount = 200;
    const VOIDS = 'IFCRELVOIDSELEMENT';
    const ties: Array<{ id: number; host: number; opening: number }> = [];
    for (let i = 0; i < openingCount; i++) {
      ties.push({ id: 1000 + i, host: 5, opening: 100 + i });
    }
    // Add one duplicate tie on opening #100 to exercise Set deduplication in readFeatureHostGraph.
    ties.push({ id: 2000, host: 5, opening: 100 });
    const byId = new Map(ties.map((t) => [t.id, t]));
    const reads = new Map<number, number>();
    const reader: FeatureReader = {
      declares: (type: string) => type === VOIDS,
      *ids(type: string) { if (type === VOIDS) for (const t of ties) yield t.id; },
      entity(id: number) {
        reads.set(id, (reads.get(id) ?? 0) + 1);
        const tie = byId.get(id);
        if (tie) {
          return { type: VOIDS, names: ['RelatingBuildingElement', 'RelatedOpeningElement'], attributes: [`#${tie.host}`, `#${tie.opening}`] };
        }
        return { type: id < 10 ? 'IfcWall' : 'IfcOpeningElement', names: [], attributes: [] };
      },
    } as unknown as FeatureReader;

    // 1. Unrelated deletion (#6 beside 200-opening wall #5): neither legacy hostedFeatures nor batch graph reads #5 or its openings
    // or runs Array.prototype.includes deduplication scans.
    const includesSpy = vi.spyOn(Array.prototype, 'includes');
    const unrelatedSingle = hostedFeatures(reader, 6);
    const singleIncludes = includesSpy.mock.calls.length;
    const singleWallReads = reads.get(5) ?? 0;
    const singleOpeningReads = Array.from({ length: openingCount }, (_, i) => reads.get(100 + i) ?? 0);

    reads.clear();
    includesSpy.mockClear();
    const graph = readFeatureHostGraph(reader);
    const unrelatedBatch = graph.resolveHosted([6]);
    const batchIncludes = includesSpy.mock.calls.length;
    const batchWallReads = reads.get(5) ?? 0;
    const batchOpeningReads = Array.from({ length: openingCount }, (_, i) => reads.get(100 + i) ?? 0);
    includesSpy.mockRestore();

    expect(unrelatedSingle).toEqual({ features: [], relationships: [] });
    expect(singleWallReads).toBe(0);
    expect(singleOpeningReads.every((n) => n === 0)).toBe(true);
    expect(singleIncludes).toBe(0);

    expect(unrelatedBatch).toEqual({ features: [], relationships: [] });
    expect(batchWallReads).toBe(0);
    expect(batchOpeningReads.every((n) => n === 0)).toBe(true);
    expect(batchIncludes).toBe(0);

    // 2. Deleting the 200-opening wall #5 preserves exact tie order and reads each opening once per voiding tie (#100 has 2 ties).
    reads.clear();
    const single = hostedFeatures(reader, 5);
    expect(single.relationships).toEqual(ties.map((t) => t.id));
    expect(single.features).toEqual(Array.from({ length: openingCount }, (_, i) => 100 + openingCount - 1 - i));
    expect(reads.get(5) ?? 0).toBe(0);
    expect(reads.get(100)).toBe(2);
    for (let i = 1; i < openingCount; i++) expect(reads.get(100 + i)).toBe(1);

    // 3. Batch graph matches legacy order and deduplicates duplicate host-feature pairs with Set.
    expect(graph.resolveHosted([5])).toEqual(single);
    expect(graph.featuresOf(5)).toHaveLength(openingCount);
    expect(graph.hostsOf(100)).toEqual([5]);
  });
});
