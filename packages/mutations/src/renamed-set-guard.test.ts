/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089 Step 1: refuse renaming a property or quantity set through its `Name`
 * or positional `@2` attribute when pending edits or deletions could be
 * orphaned or collide; keep plain renames working and fast; warn on
 * non-refusable paths (undo, journal replay, shared rooms).
 */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import { BulkQueryEngine, MutablePropertyView, prepareMutationViewMerge } from './index.js';
import * as mutations from './index.js';

const WALL_1 = 1;
const WALL_2 = 40;
const WALL_TYPE = 50;
const PSET = 11;
const PSET_2 = 31;
const QSET = 15;
const TYPE_PSET = 51;
const TYPE_QSET = 53;

const withId = <T extends object>(obj: T, expressId: number): T => {
  Object.defineProperty(obj, 'expressId', { value: expressId });
  return obj;
};

function currentName(view: MutablePropertyView, recordId: number, base: string): string {
  const pos = view.getPositionalMutationsForEntity(recordId);
  if (pos?.has(2)) {
    const val = pos.get(2);
    return typeof val === 'string' && val.trim() !== '$' ? val : '';
  }
  const attr = view.getAttributeMutationsForEntity(recordId).find(a => a.name === 'Name');
  return attr ? (attr.value === '$' ? '' : attr.value) : base;
}

function makeView(
  modelId = 'm',
  opts: { lateQuantity?: boolean; spy?: { propCalls: number; quantCalls: number } } = {},
) {
  const view = new MutablePropertyView(null, modelId);
  const propExtractor = (id: number, current: MutablePropertyView = view): PropertySet[] => {
    if (opts.spy) opts.spy.propCalls++;
    if (id === WALL_1) {
      return [
        withId({
          name: currentName(current, PSET, 'P'),
          globalId: 'g11',
          properties: [
            { name: 'N', type: PropertyValueType.Label, value: 'a' },
            { name: 'Keep', type: PropertyValueType.Label, value: 'kept' },
          ],
        }, PSET),
        withId({
          name: currentName(current, PSET_2, 'P2'),
          globalId: 'g31',
          properties: [
            { name: 'N', type: PropertyValueType.Label, value: 'b' },
            { name: 'M', type: PropertyValueType.Label, value: 'm' },
          ],
        }, PSET_2),
      ];
    }
    if (id === WALL_2) {
      return [
        withId({
          name: currentName(current, PSET, 'P'),
          globalId: 'g11',
          properties: [
            { name: 'N', type: PropertyValueType.Label, value: 'a' },
            { name: 'Keep', type: PropertyValueType.Label, value: 'kept' },
          ],
        }, PSET),
      ];
    }
    if (id === WALL_TYPE) {
      return [
        withId({
          name: currentName(current, TYPE_PSET, 'P'),
          globalId: 'g51',
          properties: [{ name: 'N', type: PropertyValueType.Label, value: 'a' }],
        }, TYPE_PSET),
      ];
    }
    return [];
  };
  const quantExtractor = (id: number, current: MutablePropertyView = view): QuantitySet[] => {
    if (opts.spy) opts.spy.quantCalls++;
    if (id === WALL_1 || id === WALL_2) {
      return [
        withId({
          name: currentName(current, QSET, 'Q'),
          quantities: [
            { name: 'L', type: QuantityType.Length, value: 5 },
            { name: 'W', type: QuantityType.Length, value: 3 },
          ],
        }, QSET),
      ];
    }
    if (id === WALL_TYPE) {
      return [
        withId({
          name: currentName(current, TYPE_QSET, 'Q'),
          quantities: [{ name: 'L', type: QuantityType.Length, value: 5 }],
        }, TYPE_QSET),
      ];
    }
    return [];
  };
  view.setOnDemandExtractor(propExtractor);
  if (!opts.lateQuantity) view.setQuantityExtractor(quantExtractor);
  return { view, quantExtractor };
}

const propSummary = (view: MutablePropertyView, id = WALL_1): string[] =>
  view.getForEntity(id).map(s => `${s.name}{${s.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`).sort();

const quantSummary = (view: MutablePropertyView, id = WALL_1): string[] =>
  view.getQuantitiesForEntity(id).map(s => `${s.name}{${s.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`).sort();

describe('#15089 Step 1: refuse set rename when pending edits could be lost or collide', () => {
  it('plain renames keep working (rename once, twice, back, and rename then edit) without scanning extractors', () => {
    const spy = { propCalls: 0, quantCalls: 0 };
    const { view } = makeView('m', { spy });

    view.setAttribute(PSET, 'Name', 'R1');
    view.setAttribute(PSET, 'Name', 'R2');
    view.setAttribute(PSET, 'Name', 'P');
    view.setAttribute(QSET, 'Name', 'QR1');
    view.setPositionalAttribute(QSET, 2, 'QR2');
    view.setPositionalAttribute(QSET, 2, 'Q');
    view.setAttribute(TYPE_PSET, 'Name', 'TP');
    view.setAttribute(TYPE_QSET, 'Name', 'TQ');

    // Speed condition: plain renames with zero pending set edits never invoke set extractors.
    expect(spy.propCalls).toBe(0);
    expect(spy.quantCalls).toBe(0);

    // Rename then edit under the new name works cleanly.
    view.setAttribute(PSET, 'Name', 'R');
    view.setProperty(WALL_1, 'R', 'N', 'z', PropertyValueType.Label);
    expect(propSummary(view)).toEqual(['P2{M=m,N=b}', 'R{Keep=kept,N=z}']);
    expect(propSummary(view, WALL_TYPE)).toEqual(['TP{N=a}']);
    expect(quantSummary(view, WALL_TYPE)).toEqual(['TQ{L=5}']);
  });

  it('refuses property & quantity rename before writing, leaves state byte-identical, and succeeds after undo', () => {
    const { view } = makeView();
    view.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    const beforeP = JSON.stringify({
      props: propSummary(view),
      attrs: view.getAttributeMutationsForEntity(PSET),
      pos: [...(view.getPositionalMutationsForEntity(PSET) ?? [])],
      history: view.getMutations().length,
    });

    let err: unknown;
    try { view.setAttribute(PSET, 'Name', 'R'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('SetRenameConflictError');
    expect((err as Error).message).toContain('"P"');
    expect((err as Error).message).toContain('#1');
    expect((err as Error).message).toContain('N');
    expect((err as Error).message).toContain('Undo');
    expect(JSON.stringify({
      props: propSummary(view),
      attrs: view.getAttributeMutationsForEntity(PSET),
      pos: [...(view.getPositionalMutationsForEntity(PSET) ?? [])],
      history: view.getMutations().length,
    })).toBe(beforeP);

    // Positional @2 and clearing Name are also refused.
    expect(() => view.setPositionalAttribute(PSET, 2, 'R')).toThrow(/#1/);
    expect(() => view.setAttribute(PSET, 'Name', '')).toThrow(/#1/);

    // Undo the pending edit first -> rename now succeeds!
    view.removePropertyMutation(WALL_1, 'P', 'N');
    view.setAttribute(PSET, 'Name', 'R');
    expect(propSummary(view)).toEqual(['P2{M=m,N=b}', 'R{Keep=kept,N=a}']);

    // Same for quantity sets (edit, refuse, undo, rename succeeds).
    view.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
    expect(() => view.setAttribute(QSET, 'Name', 'RQ')).toThrow(/#1/);
    expect(view.getAttributeMutationsForEntity(QSET)).toEqual([]);
    view.removeQuantityMutation(WALL_1, 'Q', 'L');
    view.setAttribute(QSET, 'Name', 'RQ');
    expect(quantSummary(view)).toEqual(['RQ{L=5,W=3}']);
  });

  it('refuses member deletions, shared sets (listing all owners), type sets, target edits, and N14 1.1/1.2', () => {
    const { view, quantExtractor } = makeView('m', { lateQuantity: true });
    // Shared set edited on both WALL_1 and WALL_2 -> refuses listing BOTH #1 and #40.
    view.setProperty(WALL_1, 'P', 'N', 'z1', PropertyValueType.Label);
    view.setProperty(WALL_2, 'P', 'N', 'z2', PropertyValueType.Label);
    let sharedErr: unknown;
    try { view.setAttribute(PSET, 'Name', 'R'); } catch (e) { sharedErr = e; }
    expect((sharedErr as Error).message).toContain('#1');
    expect((sharedErr as Error).message).toContain('#40');
    view.removePropertyMutation(WALL_1, 'P', 'N');
    view.removePropertyMutation(WALL_2, 'P', 'N');

    // N14 1.2: late quantityExtractor install invalidates owner cache -> Q edit still refused!
    view.setAttribute(PSET, 'Name', 'R');
    view.setAttribute(PSET, 'Name', 'P');
    view.setQuantityExtractor(quantExtractor);
    view.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
    expect(() => view.setAttribute(QSET, 'Name', 'RQ')).toThrow(/#1/);
    view.removeQuantityMutation(WALL_1, 'Q', 'L');

    // Member deletions refused too.
    view.deleteProperty(WALL_1, 'P', 'N');
    expect(() => view.setAttribute(PSET, 'Name', 'R')).toThrow(/#1/);
    view.removePropertyMutation(WALL_1, 'P', 'N');
    view.deleteQuantity(WALL_1, 'Q', 'L');
    expect(() => view.setAttribute(QSET, 'Name', 'RQ')).toThrow(/#1/);
    view.removeQuantityMutation(WALL_1, 'Q', 'L');

    // Type-owned sets refused too.
    view.setProperty(WALL_TYPE, 'P', 'N', 'tz', PropertyValueType.Label);
    expect(() => view.setAttribute(TYPE_PSET, 'Name', 'TP')).toThrow(/#50/);
    view.removePropertyMutation(WALL_TYPE, 'P', 'N');
    view.setQuantity(WALL_TYPE, 'Q', 'L', 9, QuantityType.Length);
    expect(() => view.setAttribute(TYPE_QSET, 'Name', 'TQ')).toThrow(/#50/);
    view.removeQuantityMutation(WALL_TYPE, 'Q', 'L');

    // Target name with pending edits refused.
    view.setProperty(WALL_1, 'P2', 'M', 'x', PropertyValueType.Label);
    expect(() => view.setAttribute(PSET, 'Name', 'P2')).toThrow(/"P2"/);
    view.removePropertyMutation(WALL_1, 'P2', 'M');

    // N14 1.1: renameProperty(P -> R) leaves deletedPsets '1:P', so renaming #31 P2 -> P refuses!
    view.renameProperty([WALL_1], { psetName: 'P' }, { psetName: 'R' });
    expect(() => view.setAttribute(PSET_2, 'Name', 'P')).toThrow(/"P"/);
    expect(propSummary(view)).toEqual(['P2{M=m,N=b}', 'R{Keep=kept,N=a}']);
  });

  it('refuses bulk batches and merges as a whole before first write, listing all conflicts (condition 4 & N14 1.6)', () => {
    const { view } = makeView();
    view.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    view.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);

    // BulkQueryEngine refuses the whole SET_ATTRIBUTE Name run before writing entity 0, listing both conflicts.
    const entities = {
      count: 3,
      expressId: new Uint32Array([PSET_2, PSET, QSET]),
      typeEnum: new Uint16Array([1, 1, 2]),
      name: new Uint32Array([0, 1, 2]),
      globalId: new Uint32Array([0, 1, 2]),
      getTypeName: (id: number) => (id === QSET ? 'IfcElementQuantity' : 'IfcPropertySet'),
      getName: (id: number) => (id === PSET_2 ? 'P2' : id === PSET ? 'P' : 'Q'),
      getGlobalId: (id: number) => `g${id}`,
    };
    const engine = new BulkQueryEngine(entities as never, view);
    const res = engine.execute({
      select: { expressIds: [PSET_2, PSET, QSET] },
      action: { type: 'SET_ATTRIBUTE', attribute: 'Name', value: 'AllRenamed' },
    });
    expect(res.success).toBe(false);
    expect(res.affectedEntityCount).toBe(0);
    // PSET_2 was first in the batch and untouched itself, yet NOTHING was written!
    expect(view.getAttributeMutationsForEntity(PSET_2)).toEqual([]);
    expect(res.errors?.[0]).toContain('"P"');
    expect(res.errors?.[0]).toContain('"Q"');

    // Cross-view merge refuses before writing when each view is individually legal, listing all conflicts.
    const pref = makeView('pref').view;
    const other = makeView('other').view;
    pref.setProperty(WALL_1, 'P', 'N', 'fromP', PropertyValueType.Label);
    pref.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
    other.setAttribute(PSET, 'Name', 'P2');
    other.setAttribute(QSET, 'Name', 'RQ');
    let mergeErr: unknown;
    try { prepareMutationViewMerge(pref, [other]); } catch (e) { mergeErr = e; }
    expect((mergeErr as Error).name).toBe('SetRenameConflictError');
    expect((mergeErr as Error).message).toContain('"P"');
    expect((mergeErr as Error).message).toContain('"Q"');
    expect(pref.getAttributeMutationsForEntity(PSET)).toEqual([]);
    expect(pref.getAttributeMutationsForEntity(QSET)).toEqual([]);

    // N14 1.6: target-set edit in one view + rename onto that target in another view refuses before writing.
    const targetEd = makeView('targetEd').view;
    const renamer = makeView('renamer').view;
    targetEd.setProperty(WALL_1, 'P2', 'M', 'fromP2', PropertyValueType.Label);
    renamer.setAttribute(PSET, 'Name', 'P2');
    expect(() => prepareMutationViewMerge(targetEd, [renamer])).toThrow(/already has pending edits \(M\) on "P2"/);
    expect(targetEd.getAttributeMutationsForEntity(PSET)).toEqual([]);
  });

  it('non-refusable paths (journal import, runWithoutRenameRefusal, undo) do not throw and emit warnings (condition 5)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { view } = makeView();
      view.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);

      const received: string[] = [];
      const runUnrefused = (mutations as Record<string, unknown>).runWithoutRenameRefusal as
        | (<T>(v: object, fn: () => T, onWarning?: (w: readonly string[]) => void) => T)
        | undefined;
      expect(typeof runUnrefused).toBe('function');
      runUnrefused!(view, () => view.setAttribute(PSET, 'Name', 'R'), w => received.push(...w));
      expect(received).toEqual([
        'Renamed set "P" (#11) to "R", leaving pending edits (N) on #1 under "P".',
      ]);

      // Journal import also never refuses and records the exact warning on the view.
      const fresh = makeView('fresh').view;
      const log = JSON.stringify({
        modelId: 'fresh',
        mutations: [
          { id: 'm1', type: 'UPDATE_PROPERTY', timestamp: 0, modelId: 'fresh', entityId: WALL_1, psetName: 'P', propName: 'N', newValue: 'z', valueType: PropertyValueType.Label },
          { id: 'm2', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: 'fresh', entityId: PSET, attributeName: 'Name', newValue: 'R' },
        ],
      });
      fresh.importMutations(log);
      expect((fresh as unknown as { getRenameWarnings(): readonly string[] }).getRenameWarnings()).toEqual([
        'Renamed set "P" (#11) to "R", leaving pending edits (N) on #1 under "P".',
      ]);
      // Journal import must NOT queue into drainRenameWarnings (would leak onto a later unrelated undo).
      expect((fresh as unknown as { drainRenameWarnings(): unknown[] }).drainRenameWarnings()).toEqual([]);
      // Undoing the orphaned pending edit clears the stale export warning.
      fresh.removePropertyMutation(WALL_1, 'P', 'N');
      expect((fresh as unknown as { getRenameWarnings(): readonly string[] }).getRenameWarnings()).toEqual([]);

      // Live extractor (reads current Name from view, like viewer's extractPropertiesOnDemand) must also emit the warning,
      // and runWithoutRenameRefusal must restore refusal even when fn throws.
      const liveView = new MutablePropertyView(null, 'live');
      liveView.setOnDemandExtractor((id, current = liveView) => {
        if (id !== WALL_1) return [];
        const renamed = current.getAttributeMutationsForEntity(PSET).find(a => a.name === 'Name')?.value;
        return [withId({
          name: typeof renamed === 'string' ? renamed : 'P',
          globalId: 'g',
          properties: [{ name: 'N', value: 'a', type: PropertyValueType.Label }],
        }, PSET)];
      });
      liveView.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
      const liveWarnings: string[] = [];
      runUnrefused!(liveView, () => liveView.setAttribute(PSET, 'Name', 'R'), w => liveWarnings.push(...w));
      expect(liveWarnings).toEqual([
        'Renamed set "P" (#11) to "R", leaving pending edits (N) on #1 under "P".',
      ]);
      // Warnings delivered to onWarning must NOT also stay queued in drainRenameWarnings.
      expect((liveView as unknown as { drainRenameWarnings(): unknown[] }).drainRenameWarnings()).toEqual([]);
      expect(() => runUnrefused!(liveView, () => { throw new Error('boom'); })).toThrow('boom');
      liveView.setProperty(WALL_1, 'R', 'N', 'z2', PropertyValueType.Label);
      expect(() => liveView.setAttribute(PSET, 'Name', 'R2')).toThrow(/Cannot rename set "R" \(#11\) to "R2"/);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('bulk renaming N elements after N pending property edits does not re-walk pending entities quadratically', () => {
    const N = 200;
    const bulkView = new MutablePropertyView(null, 'bulk');
    let quantityReads = 0;
    bulkView.setOnDemandExtractor((id: number) => [withId({
      name: 'Pset_A',
      globalId: 'g',
      properties: [{ name: 'P', value: 'x', type: PropertyValueType.Label }],
    }, 10_000_000 + id)]);
    bulkView.setQuantityExtractor(() => { quantityReads++; return []; });
    for (let i = 1; i <= N; i++) bulkView.setProperty(i, 'Pset_A', 'P', 'y', PropertyValueType.Label);
    expect(quantityReads).toBe(0);

    const keysSpy = vi.spyOn(Map.prototype, 'keys');
    try {
      for (let i = 1; i <= N; i++) bulkView.setAttribute(i, 'Name', `W${i}`);
      // At most one full pending-entity scan (4 map .keys() calls), never O(N) scans.
      expect(keysSpy.mock.calls.length).toBeLessThanOrEqual(8);
      expect(quantityReads).toBe(N);

      // Interleaved property edits + element renames stay incremental (zero extra full scans).
      keysSpy.mockClear();
      for (let i = N + 1; i <= N * 2; i++) {
        bulkView.setProperty(i, 'Pset_A', 'P', 'y', PropertyValueType.Label);
        bulkView.setAttribute(i, 'Name', `W${i}`);
      }
      expect(keysSpy.mock.calls.length).toBeLessThanOrEqual(8);
      expect(quantityReads).toBe(N * 2);
    } finally {
      keysSpy.mockRestore();
    }
  });

  it('non-label positional edits attaching a set (rel index 4 and type HasPropertySets index 5) reset the owner cache', () => {
    const relId = 90;
    const v = new MutablePropertyView(null, 'rel-cache');
    const makePset = (id: number, name: string): PropertySet =>
      withId({ name, globalId: `g${id}`, properties: [{ name: 'N', value: 'a', type: PropertyValueType.Label }] }, id);
    v.setOnDemandExtractor((id: number, current = v) => {
      if (id === WALL_TYPE) {
        const own = current.getPositionalMutationsForEntity(WALL_TYPE)?.get(5);
        return Array.isArray(own) && own.includes(`#${TYPE_PSET}`) ? [makePset(TYPE_PSET, 'TypeP')] : [];
      }
      const raw = current.getPositionalMutationsForEntity(relId)?.get(4);
      const related = Array.isArray(raw) ? raw : [`#${WALL_1}`];
      const out = related.includes(`#${id}`) ? [makePset(PSET, 'P')] : [];
      return id === WALL_2 ? [makePset(PSET_2, 'Q'), ...out] : out;
    });
    v.setQuantityExtractor(() => []);

    // 1. IfcRelDefinesByProperties index 4 (RelatedObjects) attaches #11 ("P") to WALL_2 after cache is filled.
    v.setProperty(WALL_2, 'P', 'N', 'mine', PropertyValueType.Label);
    v.setAttribute(WALL_1, 'Name', 'Wall'); // fills owner cache while #11 only belongs to WALL_1
    v.setPositionalAttribute(relId, 4, [`#${WALL_1}`, `#${WALL_2}`]);
    expect(() => v.setAttribute(PSET, 'Name', 'R')).toThrow(
      new RegExp(`Cannot rename set "P" \\(#${PSET}\\) to "R": #${WALL_2} has pending edits \\(N\\)`),
    );

    // 2. IfcTypeObject index 5 (HasPropertySets) attaches #51 ("TypeP") to WALL_TYPE after cache is filled.
    v.setProperty(WALL_TYPE, 'TypeP', 'N', 'type-edit', PropertyValueType.Label);
    v.setAttribute(WALL_1, 'Name', 'Wall-2'); // fills owner cache while #51 is not yet in HasPropertySets
    v.setPositionalAttribute(WALL_TYPE, 5, [`#${TYPE_PSET}`]);
    expect(() => v.setAttribute(TYPE_PSET, 'Name', 'TypeR')).toThrow(
      new RegExp(`Cannot rename set "TypeP" \\(#${TYPE_PSET}\\) to "TypeR": #${WALL_TYPE} has pending edits \\(N\\)`),
    );
  });

  it('prepareAtomic snapshots draft warnings at prepare time, reverts only its own on rollback, preserves prior warnings, and never resurrects drained items', () => {
    const drain = (v: MutablePropertyView) => v.drainRenameWarnings().map(w => w.text);

    // 1. Draft-only warning + escaped draft mutated after prepareAtomic returns.
    const { view } = makeView();
    view.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    let escaped!: MutablePropertyView;
    const tx = view.prepareAtomic(draft => {
      escaped = draft;
      draft.setAttribute(PSET, 'Name', 'R', undefined, true);
    });
    expect(view.getRenameWarnings()).toEqual([]);
    expect(drain(view)).toEqual([]);
    // Post-prepare mutation on escaped draft must NOT leak into commit (neither export nor UI queue).
    escaped.setProperty(WALL_1, 'P2', 'M', 'm2', PropertyValueType.Label);
    escaped.setAttribute(PSET_2, 'Name', 'EscapedR2', undefined, true);

    tx.commit();
    const draftMsg = `Renamed set "P" (#${PSET}) to "R", leaving pending edits (N) on #${WALL_1} under "P".`;
    expect(view.getRenameWarnings()).toEqual([draftMsg]);

    // Rollback must remove the draft-only warning from BOTH getRenameWarnings() and drainRenameWarnings().
    tx.rollback();
    expect(view.getRenameWarnings()).toEqual([]);
    expect(drain(view)).toEqual([]);

    // Escaped draft mutation after prepareAtomic must also never appear in drainRenameWarnings() on commit.
    let escaped2!: MutablePropertyView;
    const txEscaped = view.prepareAtomic(draft => {
      escaped2 = draft;
      draft.setAttribute(PSET, 'Name', 'R', undefined, true);
    });
    escaped2.setProperty(WALL_1, 'P2', 'M', 'm2', PropertyValueType.Label);
    escaped2.setAttribute(PSET_2, 'Name', 'EscapedR2', undefined, true);
    txEscaped.commit();
    expect(drain(view)).toEqual([draftMsg]);
    txEscaped.rollback();
    expect(view.getRenameWarnings()).toEqual([]);
    expect(drain(view)).toEqual([]);

    // 2. Prior warning preserved across commit + rollback when not drained.
    view.setProperty(WALL_1, 'P2', 'M', 'm0', PropertyValueType.Label);
    view.setAttribute(PSET_2, 'Name', 'PriorR2', undefined, true);
    const priorMsg = `Renamed set "P2" (#${PSET_2}) to "PriorR2", leaving pending edits (M) on #${WALL_1} under "P2".`;
    const txWithPrior = view.prepareAtomic(draft => {
      draft.setAttribute(PSET, 'Name', 'R', undefined, true);
    });
    txWithPrior.commit();
    expect(view.getRenameWarnings()).toEqual([priorMsg, draftMsg]);
    txWithPrior.rollback();
    expect(view.getRenameWarnings()).toEqual([priorMsg]);
    expect(drain(view)).toEqual([priorMsg]);

    // 3. Draining between commit and rollback must NOT resurrect drained warnings on rollback.
    view.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
    view.setAttribute(QSET, 'Name', 'PriorRQ', undefined, true);
    const priorQMsg = `Renamed set "Q" (#${QSET}) to "PriorRQ", leaving pending edits (L) on #${WALL_1} under "Q".`;
    const txDrain = view.prepareAtomic(draft => {
      draft.setAttribute(PSET, 'Name', 'R', undefined, true);
    });
    txDrain.commit();
    expect(drain(view)).toEqual([priorQMsg, draftMsg]);
    txDrain.rollback();
    expect(drain(view)).toEqual([]);
    expect(view.getRenameWarnings()).toEqual([priorMsg, priorQMsg]);
  });
});
