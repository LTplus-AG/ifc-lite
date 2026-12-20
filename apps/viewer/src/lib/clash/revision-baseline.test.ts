/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert';
import type { Clash, ClashResult, ClashRuleCoverage } from '@ifc-lite/clash';
import { captureModelNames, decodeRevisionBaseline, loadRevisionBaseline, saveRevisionBaseline } from './revision-baseline.js';

class MemoryStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  setItem(key: string, value: string): void { this.store.set(key, value); }
  removeItem(key: string): void { this.store.delete(key); }
}

/** Mirrors a real browser `localStorage`: `setItem` throws once the total
 *  stored size would exceed `limit` (bytes, UTF-16 code units) — same
 *  contract as `QuotaExceededError`, just without a DOM to get it from. */
class QuotaLimitedStorage {
  private store = new Map<string, string>();
  constructor(private readonly limit: number) {}
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  setItem(key: string, value: string): void {
    const existing = this.store.get(key)?.length ?? 0;
    const projected = [...this.store.entries()].reduce((sum, [k, v]) => sum + (k === key ? 0 : v.length), 0)
      + value.length;
    if (projected > this.limit) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    void existing;
    this.store.set(key, value);
  }
  removeItem(key: string): void { this.store.delete(key); }
}

const g = globalThis as { localStorage?: unknown };

function clash(model: string): Clash {
  return {
    id: 'r m1 m2',
    a: { key: 'a', ref: 1, model, tag: 'IfcWall' },
    b: { key: 'b', ref: 2, model, tag: 'IfcDuct' },
    rule: 'r',
    status: 'hard',
    distance: -0.01,
    point: [0, 0, 0],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    severity: 'major',
  };
}

function result(clashes: Clash[]): ClashResult {
  return {
    clashes,
    summary: { total: clashes.length, byRule: {}, byTypePair: {}, bySeverity: { critical: 0, major: 0, minor: 0, info: 0 } },
    rulesRun: [],
    settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
  };
}

describe('clash revision baseline persistence (#3928)', () => {
  beforeEach(() => {
    g.localStorage = new MemoryStorage();
  });

  it('returns null when nothing is stored', () => {
    assert.strictEqual(loadRevisionBaseline(), null);
  });

  it('round-trips a saved baseline (result + model names + timestamp)', () => {
    const r = result([clash('m1')]);
    const save = saveRevisionBaseline({ result: r, modelNames: { m1: 'building.ifc' }, takenAt: 1000 });
    assert.deepStrictEqual(save, { ok: true });

    const loaded = loadRevisionBaseline();
    assert.ok(loaded);
    assert.strictEqual(loaded.takenAt, 1000);
    assert.deepStrictEqual(loaded.modelNames, { m1: 'building.ifc' });
    assert.strictEqual(loaded.result.clashes.length, 1);
    assert.strictEqual(loaded.result.clashes[0]?.id, 'r m1 m2');
  });

  it('clearing with null removes the stored baseline', () => {
    saveRevisionBaseline({ result: result([]), modelNames: {}, takenAt: 1 });
    assert.notStrictEqual(loadRevisionBaseline(), null);

    assert.deepStrictEqual(saveRevisionBaseline(null), { ok: true });
    assert.strictEqual(loadRevisionBaseline(), null);
  });

  it('a corrupted stored value is treated as absent, not thrown', () => {
    (g.localStorage as MemoryStorage).setItem('ifc-lite-clash-revision-baseline', '{not json');
    const previousWarn = console.warn;
    let reported = false;
    console.warn = () => { reported = true; };
    try {
      assert.strictEqual(loadRevisionBaseline(), null);
    } finally {
      console.warn = previousWarn;
    }
    assert.strictEqual(reported, true);
  });

  it('a structurally-thin baseline (result missing clashes) is rejected, not accepted as valid (#3947)', () => {
    // `body.result` here IS a plain object, so a check that only asks
    // `typeof result === 'object'` accepts it — then `compareClashRuns`'s
    // `for (const clash of run.clashes)` throws on `undefined`, uncaught, in
    // the compare dialog's click handler.
    (g.localStorage as MemoryStorage).setItem(
      'ifc-lite-clash-revision-baseline',
      JSON.stringify({ schemaVersion: 1, baseline: { result: {}, modelNames: {}, takenAt: 1 } }),
    );
    assert.strictEqual(loadRevisionBaseline(), null);
  });

  it('a baseline whose result.clashes is present but not an array is rejected', () => {
    (g.localStorage as MemoryStorage).setItem(
      'ifc-lite-clash-revision-baseline',
      JSON.stringify({ schemaVersion: 1, baseline: { result: { clashes: 'nope' }, modelNames: {}, takenAt: 1 } }),
    );
    assert.strictEqual(loadRevisionBaseline(), null);
  });

  it('a baseline stored under an unrecognized schema version is rejected, not trusted as-is (#3947)', () => {
    const validBody = { result: result([clash('m1')]), modelNames: { m1: 'building.ifc' }, takenAt: 1000 };
    (g.localStorage as MemoryStorage).setItem(
      'ifc-lite-clash-revision-baseline',
      JSON.stringify({ schemaVersion: 999, baseline: validBody }),
    );
    assert.strictEqual(loadRevisionBaseline(), null);
  });

  it('a baseline with no schemaVersion at all is rejected', () => {
    const validBody = { result: result([clash('m1')]), modelNames: { m1: 'building.ifc' }, takenAt: 1000 };
    (g.localStorage as MemoryStorage).setItem('ifc-lite-clash-revision-baseline', JSON.stringify({ baseline: validBody }));
    assert.strictEqual(loadRevisionBaseline(), null);
  });

  it('rejects malformed clash status, severity, distance, summary, rulesRun, and ruleCoverage', () => {
    const base = {
      schemaVersion: 1,
      baseline: {
        result: result([clash('m1')]),
        modelNames: { m1: 'building.ifc' },
        takenAt: 1000,
      },
    };
    const wrap = (mutate: (copy: Record<string, unknown>) => void) => {
      const copy = structuredClone(base) as Record<string, unknown>;
      mutate(copy);
      return JSON.stringify(copy);
    };
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['invalid clash status', wrap((c) => { ((c.baseline as { result: { clashes: Array<Record<string, unknown>> } }).result.clashes[0]).status = 'bogus'; })],
      ['invalid clash severity', wrap((c) => { ((c.baseline as { result: { clashes: Array<Record<string, unknown>> } }).result.clashes[0]).severity = 'extreme'; })],
      ['null clash distance', wrap((c) => { ((c.baseline as { result: { clashes: Array<Record<string, unknown>> } }).result.clashes[0]).distance = null; })],
      ['missing clash point', wrap((c) => { delete ((c.baseline as { result: { clashes: Array<Record<string, unknown>> } }).result.clashes[0]).point; })],
      ['missing summary', wrap((c) => { delete (c.baseline as { result: Record<string, unknown> }).result.summary; })],
      ['missing settings', wrap((c) => { delete (c.baseline as { result: Record<string, unknown> }).result.settings; })],
      ['incomplete rule in rulesRun', wrap((c) => { (c.baseline as { result: { rulesRun: unknown[] } }).result.rulesRun = [{ id: 'r1' }]; })],
      ['malformed ruleCoverage entry', wrap((c) => { (c.baseline as { result: { ruleCoverage: unknown[] } }).result.ruleCoverage = [{}]; })],
      ['non-string modelName value', wrap((c) => { (c.baseline as { modelNames: Record<string, unknown> }).modelNames.m1 = 42; })],
      ['non-number summary.byRule value', wrap((c) => { (c.baseline as { result: { summary: { byRule: Record<string, unknown> } } }).result.summary.byRule.r1 = 'bad'; })],
    ];
    for (const [label, payload] of cases) {
      assert.throws(() => decodeRevisionBaseline(payload), /Invalid saved clash baseline result/, `expected rejection for ${label}`);
    }
  });

  it('round-trips own constructor and __proto__ keys in summary maps without mutating prototypes', () => {
    const base = {
      schemaVersion: 1,
      baseline: {
        result: result([clash('m1')]),
        modelNames: { m1: 'building.ifc' },
        takenAt: 1000,
      },
    };
    const wire = JSON.stringify(base).replace('"byRule":{}', '"byRule":{"constructor":2,"__proto__":3}');
    const decoded = decodeRevisionBaseline(wire);
    assert.strictEqual(Object.getPrototypeOf(decoded.result.summary.byRule), Object.prototype);
    assert.strictEqual(Object.hasOwn(decoded.result.summary.byRule, 'constructor'), true);
    assert.strictEqual(Object.hasOwn(decoded.result.summary.byRule, '__proto__'), true);
    assert.strictEqual(decoded.result.summary.byRule['constructor'], 2);
    assert.strictEqual(Object.getOwnPropertyDescriptor(decoded.result.summary.byRule, '__proto__')?.value, 3);
  });

  it('preserves full valid ClashResult optional fields through decodeRevisionBaseline', () => {
    const fullResult: ClashResult = {
      clashes: [{
        ...clash('m1'),
        a: { key: 'a', ref: 1, model: 'm1', tag: 'IfcWall', name: 'Wall-1', keyAmbiguous: true },
        b: { key: 'b', ref: 2, model: 'm1', tag: 'IfcDuct' },
        status: 'clearance',
        distance: 0.05,
        distanceKind: 'mesh',
        depthFloor: 1e-5,
      }],
      summary: {
        total: 1,
        byRule: { r1: 1 },
        byTypePair: { 'IfcWall:IfcDuct': 1 },
        bySeverity: { critical: 0, major: 1, minor: 0, info: 0 },
        byStorey: { 'Level 1': 1 },
      },
      truncated: { reason: 'cap', droppedPairs: 4 },
      rulesRun: [{
        id: 'r1', name: 'Walls vs Ducts', a: 'IfcWall', b: 'IfcDuct',
        membersA: ['m1:1'], membersB: ['m1:2'], mode: 'clearance',
        tolerance: 0.002, clearance: 0.1, severity: 'major', reportTouch: true,
      }],
      ruleCoverage: [{
        rule: 'r1', matchedA: 3, matchedB: null, fromMembersA: true, fromMembersB: false,
        candidatesExamined: 12,
      }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: false },
    };
    const encoded = JSON.stringify({
      schemaVersion: 1,
      baseline: { result: fullResult, modelNames: { m1: 'building.ifc' }, takenAt: 4200 },
    });
    const decoded = decodeRevisionBaseline(encoded);
    assert.deepStrictEqual(decoded, { result: fullResult, modelNames: { m1: 'building.ifc' }, takenAt: 4200 });
  });
});

/** A `ClashRuleCoverage` carrying the #3947 per-element key arrays, sized so
 *  a handful of rules on a broad selector are enough to blow a small quota —
 *  standing in for "a broad rule on a large federated model" from #3953. */
function coverageWithKeys(
  rule: string, matchedA: number, matchedB: number, fromMembersA: boolean, fromMembersB: boolean,
): ClashRuleCoverage {
  const keysA = Array.from({ length: matchedA }, (_, i) => `2N1SPBejP08uMKa3Ea${rule}${String(i).padStart(6, '0')}`);
  const keysB = Array.from({ length: matchedB }, (_, i) => `1O2SPBejP08uMKa3Fb${rule}${String(i).padStart(6, '0')}`);
  return { rule, matchedA, matchedB, fromMembersA, fromMembersB, matchedKeysA: keysA, matchedKeysB: keysB,
    matchedElements: keysA.map((key, ref) => ({ model: 'm1', key, ref })) };
}

describe('saveRevisionBaseline size (#3953: matchedKeysA/B growth from #3947)', () => {
  beforeEach(() => {
    g.localStorage = new QuotaLimitedStorage(20_000);
  });

  it(
    'saves successfully under a quota that #3947\'s unstripped matchedKeysA/B would have exceeded, ' +
      'because compareClashRevisions never reads a BASELINE\'s own matchedKeysA/B ' +
      '(revision.ts: ruleMatchedKeys/noMatchRuleIdSet are only ever called on the CURRENT run) ' +
      '— so they are safe to drop before the baseline is persisted',
    () => {
      const r: ClashResult = {
        ...result([clash('m1')]),
        ruleCoverage: [
          coverageWithKeys('r1', 400, 300, true, false),
          coverageWithKeys('r2', 200, 500, false, true),
        ],
      };
      const outcome = saveRevisionBaseline({ result: r, modelNames: { m1: 'building.ifc' }, takenAt: 1000 });
      assert.deepStrictEqual(outcome, { ok: true });

      // And the coverage's small, still-useful fields (counts, fromMembers)
      // survive the round trip — only the unbounded key arrays are gone.
      const loaded = loadRevisionBaseline();
      assert.ok(loaded);
      const coverage = loaded.result.ruleCoverage;
      assert.ok(coverage);
      assert.deepStrictEqual(coverage, [
        { rule: 'r1', matchedA: 400, matchedB: 300, fromMembersA: true, fromMembersB: false },
        { rule: 'r2', matchedA: 200, matchedB: 500, fromMembersA: false, fromMembersB: true },
      ]);
      for (const entry of coverage) {
        assert.strictEqual(Object.hasOwn(entry, 'matchedKeysA'), false);
        assert.strictEqual(Object.hasOwn(entry, 'matchedKeysB'), false);
        assert.strictEqual(Object.hasOwn(entry, 'matchedElements'), false, '#9259 per-load members never persist into a revision baseline');
      }
    },
  );

  it('a baseline with no ruleCoverage at all still round-trips (nothing to strip)', () => {
    const outcome = saveRevisionBaseline({ result: result([clash('m1')]), modelNames: { m1: 'building.ifc' }, takenAt: 1000 });
    assert.deepStrictEqual(outcome, { ok: true });
    assert.strictEqual(loadRevisionBaseline()?.result.ruleCoverage, undefined);
  });
});

describe('captureModelNames (#3928)', () => {
  it('maps every model id referenced by the result to its live display name', () => {
    const r = result([clash('m1')]);
    const models = new Map([['m1', { name: 'architecture.ifc' }], ['m2', { name: 'unrelated.ifc' }]]);
    assert.deepStrictEqual(captureModelNames(r, models), { m1: 'architecture.ifc' });
  });

  it('a model referenced by a clash but no longer in the live model map is omitted, not fabricated', () => {
    const r = result([clash('m1')]);
    assert.deepStrictEqual(captureModelNames(r, new Map()), {});
  });

  it('an empty result maps to an empty record', () => {
    assert.deepStrictEqual(captureModelNames(result([]), new Map()), {});
  });
});
