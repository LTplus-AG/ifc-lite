/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { stubLcaEdition, syntheticLcaEdition } from '@/test/lca-edition';
import { beforeEach, describe, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { EMPTY_HISTORY } from '@/lib/lca/override-history';
import { LCA_OVERLAY_LAYER_ID } from '@/lib/lca/impact-colours';
import { fixtureModel } from '@/test/store-fixture';
import { createMainViewerToolHost } from '../main-viewer-host';
import { operationArtifacts } from './artifacts';
import type { ViewerOperationContext } from './contract';
import { analyticsLcaOperations } from './analytics-lca';

// A concrete wall (2 m³) and a glulam slab (0.5 m³).
const IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCSLAB('s',$,'Slab',$,$,$,$,$,$);
#20=IFCMATERIAL('Beton',$,$);
#21=IFCMATERIAL('Brettschichtholz',$,$);
#22=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#20);
#23=IFCRELASSOCIATESMATERIAL('b',$,$,$,(#11),#21);
#30=IFCQUANTITYVOLUME('NetVolume',$,$,2.,$);
#31=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#31);
#33=IFCQUANTITYVOLUME('NetVolume',$,$,0.5,$);
#34=IFCELEMENTQUANTITY('q2',$,'Qto_SlabBaseQuantities',$,$,(#33));
#35=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#11),#34);
ENDSEC;
END-ISO-10303-21;`;

interface Summary {
  indicator: string; coloursShown: boolean; canUndo: boolean; canRedo: boolean;
  dataset: { source: string; version: string };
  totals: Record<'gwp' | 'ubp21' | 'pe', number>;
  assumedEqualShares: number;
  overrideCount: number;
  overrides: { materialName: string; code: string; quantityFactor: number }[];
  materials: { materialName: string | null; code: string | null; impact: number }[];
}

let context: ViewerOperationContext;
const commit = <T,>(write: () => T): T => write();

function seed(withModel = true, source = IFC) {
  useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  useViewerStore.setState({ models: new Map(), ifcDataStore: null, mutationViews: new Map(), mutationVersion: 0, lcaOverrides: EMPTY_HISTORY, lcaIndicator: 'gwp', lcaColoursShown: false });
  return withModel ? new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true }).then((store) => {
    useViewerStore.setState({ models: new Map([['a', { ...fixtureModel('a'), ifcDataStore: store }]]) });
  }) : Promise.resolve();
}

async function run<T = Summary>(id: string, input: unknown = {}): Promise<T> {
  const entry = analyticsLcaOperations.find((row) => row.id === id);
  assert.ok(entry, id);
  const result = await entry.execute(input, context);
  entry.validateResult(JSON.parse(JSON.stringify(result)));
  return result as T;
}

const layer = () => useViewerStore.getState().overlayLayers.get(LCA_OVERLAY_LAYER_ID);

describe('LCA operations (#13356)', () => {
  stubLcaEdition();
  beforeEach(async () => {
    await seed();
    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    context = { host, commit, commitAsync: (write) => write(), ownGeometry: (work) => work(), retain: () => {}, artifacts: operationArtifacts(host, commit) };
  });

  it('cancels an assessment while the first lcadata.ch load is pending and recovers on retry (#13682)', async () => {
    const prevFetch = globalThis.fetch;
    const fetches: { signal: AbortSignal | null | undefined; settle: (action: { ok: Response } | { err: Error }) => void }[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(String(input), 'https://www.lcadata.ch/api/kbob/datasets/2009-1-2022-v9.0');
      return new Promise<Response>((resolve, reject) => {
        fetches.push({
          signal: init?.signal,
          settle: (action) => ('ok' in action ? resolve(action.ok) : reject(action.err)),
        });
      });
    }) as typeof fetch;
    try {
      const preAborted = new AbortController();
      preAborted.abort();
      context = { ...context, signal: preAborted.signal };
      await assert.rejects(run('lca.assess'), { name: 'AbortError' });
      assert.equal(fetches.length, 0, 'pre-aborted caller must not start the dataset fetch');

      // Cancelling the sole waiter aborts the stalled fetch and drops it so a retry starts fresh.
      const sole = new AbortController();
      context = { ...context, signal: sole.signal };
      const stalled = run('lca.assess');
      let outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
      let reason: unknown;
      stalled.then(
        () => { outcome = 'resolved'; },
        (err: unknown) => { outcome = 'rejected'; reason = err; },
      );
      await Promise.resolve();
      assert.equal(fetches.length, 1);
      sole.abort();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(outcome, 'rejected', 'cancellation must not wait for a stalled lcadata.ch fetch');
      assert.ok(reason instanceof Error && reason.name === 'AbortError');
      assert.equal(fetches[0].signal?.aborted, true, 'sole-waiter abort must cancel the stalled request');

      // A failed retry clears in-flight state so a subsequent call can try again; a late settlement
      // of the cancelled first request neither populates the cache nor clobbers the newer retry.
      context = { ...context, signal: undefined };
      const failed = run('lca.assess');
      await Promise.resolve();
      assert.equal(fetches.length, 2, 'retry after sole-waiter abort must start a fresh request');
      fetches[0].settle({ ok: Response.json(syntheticLcaEdition) });
      await Promise.resolve();
      fetches[1].settle({ err: new Error('network down') });
      await assert.rejects(failed, /could not reach/);

      // A synchronous abort-then-resubscribe (React effect cleanup -> next effect) reuses the
      // in-flight fetch without restarting it, and cancelling one of two concurrent callers keeps
      // the shared request alive for the other.
      const rerun = new AbortController();
      context = { ...context, signal: rerun.signal };
      const superseded = run('lca.assess');
      await Promise.resolve();
      assert.equal(fetches.length, 3);
      rerun.abort();
      const first = new AbortController();
      context = { ...context, signal: first.signal };
      const cancelled = run('lca.assess');
      await assert.rejects(superseded, { name: 'AbortError' });
      assert.equal(fetches.length, 3, 'synchronous re-subscription must reuse the in-flight request');
      assert.equal(fetches[2].signal?.aborted, false, 'synchronous re-subscription must not abort the shared request');

      context = { ...context, signal: undefined };
      const shared = run('lca.assess');
      assert.equal(fetches.length, 3);
      first.abort();
      await assert.rejects(cancelled, { name: 'AbortError' });
      assert.equal(fetches[2].signal?.aborted, false, 'shared request stays active while another caller waits');
      fetches[2].settle({ ok: Response.json(syntheticLcaEdition) });
      const out = await shared;
      assert.equal(out.dataset.source, 'kbob');
    } finally {
      for (const f of fetches) f.settle({ err: new Error('cleanup') });
      globalThis.fetch = prevFetch;
    }
  });

  it('assesses the loaded models against the pinned KBOB edition', async () => {
    const out = await run('lca.assess');
    assert.equal(out.dataset.source, 'kbob');
    assert.equal(out.indicator, 'gwp');
    assert.ok(out.totals.gwp > 0);
    assert.deepEqual(out.materials.map((m) => m.materialName).sort(), ['Beton', 'Brettschichtholz']);
  });

  it('reports the two assumed shares of a wall in lca.assess (#16154)', async () => {
    assert.equal((await run('lca.assess')).assumedEqualShares, 0);
    await seed(true, IFC.replace('#22=', '#24=IFCMATERIALLIST((#20,#21));\n#22=').replace('(#10),#20', '(#10),#24'));
    assert.equal((await run('lca.assess')).assumedEqualShares, 2);
  });

  it('sets an override with undo, redo and clear, and refuses an empty history', async () => {
    const base = await run('lca.assess');
    const beton = base.materials.find((m) => m.materialName === 'Beton');
    assert.ok(beton?.code);
    const doubled = await run('lca.setOverride', { materialName: 'Beton', code: beton.code, quantityFactor: 2 });
    assert.equal(doubled.overrideCount, 1);
    assert.deepEqual((await run('lca.assess')).overrides, [{ materialName: 'Beton', code: beton.code, quantityFactor: 2 }]);
    assert.ok(doubled.totals.gwp > base.totals.gwp);
    assert.equal((await run('lca.history', { action: 'undo' })).totals.gwp, base.totals.gwp);
    assert.equal((await run('lca.history', { action: 'redo' })).totals.gwp, doubled.totals.gwp);
    const cleared = await run('lca.history', { action: 'clear' });
    assert.deepEqual([cleared.overrideCount, cleared.canUndo, cleared.canRedo], [0, true, false]);
    await assert.rejects(run('lca.history', { action: 'redo' }), /nothing to redo/);
    await assert.rejects(run('lca.history', { action: 'clear' }), /no what-if overrides/);
  });

  it('refuses an unknown KBOB code, an unassessed or blank material and an invalid factor without writing', async () => {
    await assert.rejects(run('lca.setOverride', { materialName: 'Beton', code: '99.999', quantityFactor: 1 }), /No KBOB entry/);
    const { materials } = await run('lca.assess');
    const code = materials[0].code;
    await assert.rejects(run('lca.setOverride', { materialName: 'Stahl', code, quantityFactor: 1 }), /No assessed material/);
    const entry = analyticsLcaOperations.find((row) => row.id === 'lca.setOverride');
    assert.ok(entry);
    for (const quantityFactor of [-1, 2e6, '2']) assert.throws(() => entry.validate({ materialName: 'Beton', code, quantityFactor }));
    assert.throws(() => entry.validate({ materialName: '  ', code, quantityFactor: 1 }));
    assert.equal(useViewerStore.getState().lcaOverrides, EMPTY_HISTORY);
  });

  it('colours by impact with the panel closed, follows the indicator and an override, and removes the colours', async () => {
    // [wall, slab] colours. The concrete wall is the larger GWP and the glulam
    // slab the larger primary energy, so each step below swaps the two.
    const colours = () => {
      const map = layer()?.colorOverrides;
      assert.equal(map?.size, 2);
      return [...map.keys()].sort((x, y) => x - y).map((id) => map.get(id));
    };
    await run('lca.setColours', { shown: true });
    const [high, low] = colours();
    assert.notDeepEqual(high, low);
    await run('lca.setIndicator', { indicator: 'pe' });
    assert.deepEqual(colours(), [low, high]);
    // The wall priced as glulam: 2 m³ against the slab's 0.5 m³.
    await run('lca.setOverride', { materialName: 'Beton', code: '07.003', quantityFactor: 1 });
    assert.deepEqual(colours(), [high, low]);
    await run('lca.setColours', { shown: false });
    assert.equal(layer(), undefined);
  });

  // Runs `before` just ahead of the operation's commit: the last moment other work can land.
  const beforeCommit = (before: () => void) => { context = { ...context, commit: (write) => { before(); return write(); } }; };

  it('refuses a write whose models were torn down after the match, and writes nothing (Astra on e3e087c148)', async () => {
    beforeCommit(() => useViewerStore.getState().clearAllModels());
    await assert.rejects(run('lca.setColours', { shown: true }), /models changed/);
    assert.equal(useViewerStore.getState().lcaColoursShown, false);
    assert.equal(layer(), undefined);
  });

  it('refuses a write when any matched input changes before the commit, and writes nothing (Astra and Opus on e837ad9a7d)', async () => {
    const a = useViewerStore.getState().models.get('a')!;
    // Differs from `a` only in its id, so the reorder pins the model ids.
    const b = { ...a, id: 'b' };
    const set = (...entries: (typeof a)[]) => useViewerStore.setState({ models: new Map(entries.map((m) => [m.id, m])) });
    const changes: [string, (typeof a)[], () => void][] = [
      ['a new view', [a], () => useViewerStore.setState({ mutationViews: new Map([['a', new MutablePropertyView(null, 'a')]]) })],
      ['an idOffset change', [a], () => set({ ...a, idOffset: 1 })],
      ['a replaced store', [a], () => set({ ...a, ifcDataStore: { ...a.ifcDataStore! } })],
      ['a mutationVersion bump', [a], () => useViewerStore.setState({ mutationVersion: 1 })],
      ['an added model', [a], () => set(a, b)],
      ['a removed model', [a, b], () => set(a)],
      ['a reorder', [a, b], () => set(b, a)],
    ];
    for (const [change, start, apply] of changes) {
      await seed(false);
      set(...start);
      beforeCommit(apply);
      await assert.rejects(run('lca.setIndicator', { indicator: 'pe' }), /models changed/, change);
      assert.equal(useViewerStore.getState().lcaIndicator, 'gwp', change);
    }
  });

  it('writes after a visibility, collapse or rename change during the match and before the commit (#13657)', async () => {
    const cosmetic = (name: string) => {
      const s = useViewerStore.getState();
      s.setModelVisibility('a', false);
      s.setModelCollapsed('a', true);
      s.setModelName('a', name);
    };
    beforeCommit(() => cosmetic('Renamed again'));
    const written = run('lca.setIndicator', { indicator: 'pe' });
    cosmetic('Renamed');
    assert.equal((await written).indicator, 'pe');
  });

  it('writes the input it was called with when the caller edits it during the match (#13657)', async () => {
    const indicator = { indicator: 'pe' };
    beforeCommit(() => Object.assign(indicator, { indicator: 'bogus' }));
    assert.equal((await run('lca.setIndicator', indicator)).indicator, 'pe');
    // Edited while the match awaits the dataset, before the code and name checks.
    const override = { materialName: ' Beton ', code: '07.003', quantityFactor: 2 };
    const written = run('lca.setOverride', override);
    Object.assign(override, { materialName: 'Stahl', code: '99.999', quantityFactor: -1 });
    await written;
    assert.deepEqual(useViewerStore.getState().lcaOverrides.present, [{ materialName: 'Beton', code: '07.003', quantityFactor: 2 }]);
  });

  it('refuses an undo whose step was undone after the check (/code-review on 86f7123891)', async () => {
    useViewerStore.getState().setLcaOverride({ materialName: 'Beton', code: '07.003' });
    beforeCommit(() => useViewerStore.getState().undoLcaOverride());
    await assert.rejects(run('lca.history', { action: 'undo' }), /nothing to undo/);
    assert.deepEqual(useViewerStore.getState().lcaOverrides.future.length, 1);
  });

  it('answers a write with a fixed-size state however many materials there are (Astra on e3e087c148)', async () => {
    const names = Array.from({ length: 300 }, (_, i) => `${'Material '.repeat(26)}${i}`);
    const rows = names.flatMap((name, i) => [
      `#${1000 + i}=IFCWALL('w${i}',$,'Wall',$,$,$,$,$,$);`,
      `#${2000 + i}=IFCMATERIAL('${name}',$,$);`,
      `#${3000 + i}=IFCRELASSOCIATESMATERIAL('a${i}',$,$,$,(#${1000 + i}),#${2000 + i});`,
    ]);
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC.replace('ENDSEC;\nEND-ISO', `${rows.join('\n')}\nENDSEC;\nEND-ISO`)).buffer, { disableWorkerScan: true });
    useViewerStore.setState({ models: new Map([['a', { ...fixtureModel('a'), ifcDataStore: store }]]) });
    assert.ok(JSON.stringify(await run('lca.assess')).length > 300 * 240);
    const written = JSON.stringify(await run('lca.setIndicator', { indicator: 'ubp21' }));
    assert.ok(written.length < 2000, `${written.length} bytes`);
  });

  it('refuses every operation with no model loaded, and writes nothing', async () => {
    await seed(false);
    await assert.rejects(run('lca.assess'), /No model is loaded/);
    await assert.rejects(run('lca.setColours', { shown: true }), /No model is loaded/);
    assert.equal(useViewerStore.getState().lcaColoursShown, false);
    assert.equal(layer(), undefined);
  });
});
