/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A merge preview is a plan for one (candidate, target) pair. When the user
 * moves to another pair while the preview request is in flight, the late
 * answer must not appear against the new pair: its conflicts and the
 * resolutions chosen on them would be executed against a candidate they were
 * never computed for.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, Profiler } from 'react';
import { cleanup, render, settle } from '@/test/render.js';
import { deferred } from '@/test/race.js';
import { jsonResponse } from '@/test/fetch-stub.js';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { LayerRegistryClient } from '@/lib/layers/registry-client';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { useLayerAutomationReview, type LayerAutomationReview } from '@/lib/layers/automation-review';
import { computeLayerId, setProvenance } from '@ifc-lite/ifcx';
import type { IfcxFile } from '@ifc-lite/ifcx';
import type { MergeConflict } from '@ifc-lite/merge';
import { LayerMergeSection } from './LayerMergeSection.js';

function layer(intent: string): IfcxFile {
  const draft: IfcxFile = {
    header: { id: '', ifcxVersion: '1', dataVersion: '1', author: 'test', timestamp: '2026-09-20T00:00:00Z' },
    imports: [], schemas: {}, data: [],
  };
  const withProvenance = setProvenance(draft, {
    v: 1, author: { kind: 'human', principal: 'tester' }, intent, created: '2026-09-20T00:00:00Z',
    base: null, parents: [], scope_claim: [], identity_map: [], checks: [], merge: null, signatures: [],
  });
  return { ...withProvenance, header: { ...withProvenance.header, id: computeLayerId(withProvenance) } };
}

/** One conflict on `path`, in the shape the merge service returns (`MergeConflict`). */
function conflictAt(path: string): MergeConflict {
  return {
    kind: 'concurrent-edit',
    path,
    componentKey: 'pset:x',
    ours: { hash: 'h-ours', attributes: { A: 1 } },
    theirs: { hash: 'h-theirs', attributes: { A: 2 } },
  };
}

function review(id: string, candidateId: string, refName: string): LayerAutomationReview {
  return { id, candidateId, refName, action: 'merge', entity: '', title: '', description: '', withViewpoint: false };
}

const originalFetch = globalThis.fetch;
const STALE_PATH = '/stale/wall';
// Review ids are claimed once per process, so they must never repeat across tests.
let reviewSeq = 0;

beforeEach(() => {
  localStorage.setItem('ifc-lite:collab:server-url', 'ws://registry.test');
  useViewerStore.setState({ layerStack: [], collabSelfToken: null });
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  localStorage.removeItem('ifc-lite:collab:server-url');
  useLayerAutomationReview.setState({ candidate: null });
  for (const item of getToasts()) dismiss(item.id);
});

interface Sent { url: string; body: { candidate?: string; preview?: boolean; resolutions?: unknown[] } }

interface SetupOptions {
  listRefs?: Array<Promise<Response>>;
  /** Merge request responses by call index; an index with no entry answers 'merged'. */
  merge?: Array<Promise<Response>>;
  /** Answers of the GETs of a ref (the required-checks lookup) by call index; later ones answer without a policy. */
  getRef?: Array<Promise<Response>>;
  /** Fired synchronously on every React commit during Profiler measurement. */
  onCommit?: () => void;
}

/** Mounts the section against a registry whose merge (and optionally ref) answers the test controls. */
async function setup(options: SetupOptions = {}) {
  const store = await getBrowserLayerStore();
  const a = layer('candidate A'); const b = layer('candidate B');
  store.storeLayer(a); store.storeLayer(b);
  const held = deferred<Response>();
  const merges: Sent[] = [];
  let listRefsCalls = 0;
  let getRefCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/merge')) {
      merges.push({ url, body: JSON.parse(String(init?.body)) });
      const planned = (options.merge ?? [held.promise])[merges.length - 1];
      return planned ?? jsonResponse({ status: 'merged', merge_layer: 'm' });
    }
    if (url.endsWith('/refs')) {
      const index = listRefsCalls++;
      return options.listRefs?.[index] ?? jsonResponse({ refs: { main: { layers: [] }, dev: { layers: [] } } });
    }
    if (/\/refs\/(main|dev)$/.test(url)) return options.getRef?.[getRefCalls++] ?? jsonResponse({ ref: 'main', layers: [] });
    return jsonResponse({ id: 'x' });
  }) as typeof globalThis.fetch;
  const ui = render(
    <Profiler id="merge" onRender={() => { options.onCommit?.(); }}>
      <LayerMergeSection />
    </Profiler>,
  );
  await settle();
  // The candidate select stays enabled while a preview runs, and a Radix
  // Select cannot be driven under happy-dom, so the candidate moves through
  // the automation-review store, which the section adopts the same way.
  const select = async (id: string, ref = 'main') => { act(() => useLayerAutomationReview.setState({ candidate: review(`r${reviewSeq++}`, id, ref) })); await settle(); };
  const button = (key: Parameters<typeof resolve>[0]) => [...ui.querySelectorAll('button')].find((el) => el.textContent?.trim() === resolve(key).trim());
  const press = async (el: Element | undefined, what: string) => {
    assert.ok(el, what);
    act(() => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
    await settle();
  };
  await select(a.header.id);
  await press(button('layersPanel.merge.previewButton'), 'the Preview button is rendered');
  const release = async () => {
    held.resolve(jsonResponse({ status: 'conflicts', conflicts: [conflictAt(STALE_PATH)] }));
    await settle();
  };
  return { ui, a, b, merges, select, button, press, release, settle, listRefsCalls: () => listRefsCalls };
}

/** Drives the shown conflict to a resolution and presses Execute, as a user would. */
async function resolveAndExecute(t: Awaited<ReturnType<typeof setup>>) {
  const ours = t.button('layersPanel.merge.oursOption');
  if (ours) await t.press(ours, 'resolve the shown conflict');
  const execute = t.button('layersPanel.merge.mergeWithResolutionsButton');
  if (execute && !execute.hasAttribute('disabled')) await t.press(execute, 'Execute');
}

describe('LayerMergeSection: a late merge preview', () => {
  it('control: with the pair unchanged the held preview shows its conflict and can be executed', async () => {
    const t = await setup();
    await t.release();
    assert.ok(t.ui.querySelector(`[title="${STALE_PATH}"]`), 'the conflict is shown for the pair it was computed for');
    await resolveAndExecute(t);
    const executed = t.merges.filter((m) => m.body.preview !== true);
    assert.equal(executed.length, 1);
    assert.equal(executed[0]?.body.candidate, t.a.header.id);
  });

  for (const change of ['candidate', 'target'] as const) {
    it(`does not show the previous pair's conflicts once the ${change} changes`, async () => {
      const t = await setup();
      await (change === 'candidate' ? t.select(t.b.header.id) : t.select(t.a.header.id, 'dev'));
      await t.release();
      // A boolean, not the element: a failing deepEqual on a DOM node tries to print the whole tree.
      assert.equal(t.ui.querySelector(`[title="${STALE_PATH}"]`) !== null, false, 'the old pair\'s conflicts are not shown against the new pair');
    });

    it(`cannot execute the previous pair's resolutions after the ${change} changes`, async () => {
      const t = await setup();
      await (change === 'candidate' ? t.select(t.b.header.id) : t.select(t.a.header.id, 'dev'));
      await t.release();
      await resolveAndExecute(t);
      assert.deepEqual(t.merges.filter((m) => m.body.preview !== true), [], 'no merge was executed on the strength of a stale plan');
    });
  }

  it('drops the required checks of a preview whose pair changed while they were being read', async () => {
    const stale = deferred<Response>(); const fresh = deferred<Response>();
    const t = await setup({
      merge: [Promise.resolve(jsonResponse({ status: 'conflicts', conflicts: [] })), Promise.resolve(jsonResponse({ status: 'conflicts', conflicts: [] }))],
      getRef: [stale.promise, fresh.promise],
    });
    await t.select(t.b.header.id);
    stale.resolve(jsonResponse({ ref: 'main', layers: [], policy: { requiredChecks: ['stale-spec'] } }));
    await t.settle();
    // The new pair's plan is on screen while its own required checks are still being read.
    await t.press(t.button('layersPanel.merge.previewButton'), 'Preview the new pair');
    assert.equal(t.ui.textContent?.includes(resolve('layersPanel.merge.requiredChecksLabel')), false, 'the old pair\'s required checks are not shown against the new pair\'s plan');
  });

  it('control: with the pair unchanged the required checks of the preview are shown', async () => {
    const checks = deferred<Response>();
    const t = await setup({ merge: [Promise.resolve(jsonResponse({ status: 'conflicts', conflicts: [] }))], getRef: [checks.promise] });
    checks.resolve(jsonResponse({ ref: 'main', layers: [], policy: { requiredChecks: ['stale-spec'] } }));
    await t.settle();
    assert.equal(t.ui.textContent?.includes('stale-spec'), true);
  });

  const errorToasts = () => getToasts().filter((item) => item.type === 'error').length;

  it('control: a preview that fails for the pair it was started for raises its error', async () => {
    const held = deferred<Response>();
    const t = await setup({ merge: [held.promise] });
    held.reject(new Error('registry down'));
    await t.settle();
    assert.equal(errorToasts(), 1);
  });

  it('drops the error of a preview that failed after the pair changed', async () => {
    const held = deferred<Response>();
    const t = await setup({ merge: [held.promise] });
    await t.select(t.b.header.id);
    held.reject(new Error('registry down'));
    await t.settle();
    assert.equal(errorToasts(), 0, 'the old pair\'s failure is not reported against the new pair');
  });

  it('frees the controls when the pair changes, and a superseded preview cannot clear a newer one\'s busy', async () => {
    const first = deferred<Response>(); const second = deferred<Response>();
    const t = await setup({ merge: [first.promise, second.promise] });
    const previewButton = () => t.button('layersPanel.merge.previewButton');
    assert.equal(previewButton()?.hasAttribute('disabled'), true, 'busy while the first preview runs');
    await t.select(t.b.header.id);
    assert.equal(previewButton()?.hasAttribute('disabled'), false, 'a new pair is not held up by the abandoned preview');
    await t.press(previewButton(), 'Preview the new pair');
    assert.equal(t.merges.length, 2);
    first.resolve(jsonResponse({ status: 'conflicts', conflicts: [conflictAt(STALE_PATH)] }));
    await t.settle();
    assert.equal(previewButton()?.hasAttribute('disabled'), true, 'the abandoned preview did not clear the newer one\'s busy');
    second.resolve(jsonResponse({ status: 'conflicts', conflicts: [conflictAt('/fresh/slab')] }));
    await t.settle();
    assert.equal(previewButton()?.hasAttribute('disabled'), false, 'busy ends with the newest preview');
    assert.equal(t.ui.querySelector('[title="/fresh/slab"]') !== null, true, 'the new pair\'s own plan is shown');
    assert.equal(t.ui.querySelector(`[title="${STALE_PATH}"]`) !== null, false);
  });

  it('an execute whose pair changed still reports and refreshes, but does not show its outcome', async () => {
    const execution = deferred<Response>();
    const t = await setup({ merge: [Promise.resolve(jsonResponse({ status: 'conflicts', conflicts: [conflictAt(STALE_PATH)] })), execution.promise] });
    await t.settle();
    await resolveAndExecute(t);
    assert.equal(t.merges.filter((m) => m.body.preview !== true).length, 1, 'the merge was requested');
    const refreshesBefore = t.listRefsCalls();
    await t.select(t.b.header.id);
    execution.resolve(jsonResponse({ status: 'merged', merge_layer: 'merged-layer-id' }));
    await t.settle();
    assert.equal(getToasts().some((item) => item.type === 'success' && item.message === resolve('layersPanel.merge.toastMerged', { ref: 'main', mergeLayerId: 'merged-layer-id' })), true, 'the merge is reported');
    assert.equal(t.listRefsCalls() > refreshesBefore, true, 'the layer and ref lists were refreshed');
    assert.equal(t.ui.textContent?.includes(resolve('layersPanel.merge.statusMerged', { mergeLayerId: 'merged-layer-id' })), false, 'the old pair\'s outcome is not shown against the new pair');
  });

  it('drops an old pair preview result, required checks, and error when settling in the non-discrete commit-to-cleanup gap', async () => {
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;
    const yieldFrame = () => {
      // Cross React Scheduler's 5 ms frame interval so it yields before flushing passive effects.
      const yieldAt = performance.now() + 8;
      while (performance.now() < yieldAt) {
        // intentional short spin to cross React Scheduler's frameInterval
      }
    };

    let onNextCommit: (() => void) | null = null;
    const held = deferred<Response>();
    const t = await setup({ merge: [held.promise], onCommit: () => { onNextCommit?.(); } });
    onNextCommit = () => {
      onNextCommit = null;
      held.resolve(jsonResponse({ status: 'conflicts', conflicts: [conflictAt(STALE_PATH)] }));
      yieldFrame();
    };
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      useLayerAutomationReview.setState({ candidate: review(`r${reviewSeq++}`, t.b.header.id, 'main') });
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    }
    await t.settle();
    assert.equal(onNextCommit, null, 'commit callback fired');
    assert.equal(t.ui.querySelector(`[title="${STALE_PATH}"]`) !== null, false, 'stale preview conflict must not land during commit-to-cleanup gap');

    cleanup();
    for (const item of getToasts()) dismiss(item.id);
    const staleChecks = deferred<Response>();
    const freshChecks = deferred<Response>();
    let onNextCommit2: (() => void) | null = null;
    const t2 = await setup({
      merge: [Promise.resolve(jsonResponse({ status: 'conflicts', conflicts: [] })), Promise.resolve(jsonResponse({ status: 'conflicts', conflicts: [] }))],
      getRef: [staleChecks.promise, freshChecks.promise],
      onCommit: () => { onNextCommit2?.(); },
    });
    onNextCommit2 = () => {
      onNextCommit2 = null;
      staleChecks.resolve(jsonResponse({ ref: 'main', layers: [], policy: { requiredChecks: ['stale-spec'] } }));
      yieldFrame();
    };
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      useLayerAutomationReview.setState({ candidate: review(`r${reviewSeq++}`, t2.b.header.id, 'main') });
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    }
    await t2.settle();
    assert.equal(onNextCommit2, null, 'commit callback 2 fired');
    await t2.press(t2.button('layersPanel.merge.previewButton'), 'Preview the new pair');
    assert.equal(t2.ui.textContent?.includes('stale-spec'), false, 'stale required checks must not land during commit-to-cleanup gap');
    assert.equal(t2.ui.textContent?.includes(resolve('layersPanel.merge.requiredChecksLabel')), false, 'stale required checks label must not appear on new pair');

    cleanup();
    for (const item of getToasts()) dismiss(item.id);
    const failed = deferred<Response>();
    let onNextCommit3: (() => void) | null = null;
    const t3 = await setup({ merge: [failed.promise], onCommit: () => { onNextCommit3?.(); } });
    onNextCommit3 = () => {
      onNextCommit3 = null;
      failed.reject(new Error('registry down'));
      yieldFrame();
    };
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      useLayerAutomationReview.setState({ candidate: review(`r${reviewSeq++}`, t3.b.header.id, 'main') });
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    }
    await t3.settle();
    assert.equal(onNextCommit3, null, 'commit callback 3 fired');
    assert.equal(errorToasts(), 0, 'stale preview error toast must not fire after pair change');
  });
});

it('retains the current registry target when an older token is refused (#13705)', async () => {
  const store = await getBrowserLayerStore();
  const candidate = layer('late registry refusal');
  store.storeLayer(candidate);
  const staleRefs = deferred<Response>();
  const freshRefs = deferred<Response>();
  const requests: string[] = [];
  const previews: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/refs')) {
      const token = new Headers(init?.headers).get('authorization');
      requests.push(token ?? '');
      return token === 'Bearer old' ? staleRefs.promise : freshRefs.promise;
    }
    if (url.endsWith('/merge')) previews.push(url);
    return jsonResponse({ status: 'preview', layers: [] });
  };

  useViewerStore.setState({ collabSelfToken: 'old' });
  const ui = render(<LayerMergeSection />);
  await settle();
  act(() => useViewerStore.setState({ collabSelfToken: 'new' }));
  await settle();
  assert.deepEqual(requests, ['Bearer old', 'Bearer new']);
  freshRefs.resolve(jsonResponse({ refs: { main: { layers: [] } } }));
  await settle();
  act(() => useLayerAutomationReview.setState({ candidate: review(`r${reviewSeq++}`, candidate.header.id, 'main') }));
  await settle();
  staleRefs.resolve(new Response('Unauthorized', { status: 401 }));
  await settle();

  const preview = [...ui.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === resolve('layersPanel.merge.previewButton').trim(),
  );
  assert.ok(preview);
  act(() => preview.click());
  await settle();
  assert.deepEqual(previews, ['http://registry.test/api/v1/refs/main/merge']);
  assert.equal(ui.textContent?.includes(resolve('layersPanel.registryUnavailable')), false);
});

it('drops the selected registry plan when another consumer receives a read denial (#13705)', async () => {
  useViewerStore.setState({ collabSelfToken: 'external-denial' });
  const t = await setup();
  await t.release();
  assert.ok(t.ui.querySelector(`[title="${STALE_PATH}"]`));
  const client = LayerRegistryClient.fromCollabConfig('external-denial');
  assert.ok(client);
  globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });
  await act(async () => {
    await assert.rejects(client.listLayers(), { status: 401 });
  });
  await settle();
  assert.ok(t.ui.textContent?.includes(resolve('layersPanel.registryUnavailable')));
  assert.equal(t.ui.querySelector(`[title="${STALE_PATH}"]`), null);
  assert.equal(t.button('layersPanel.merge.previewButton')?.hasAttribute('disabled'), false,
    'the candidate now has a usable local target');
  assert.equal(t.listRefsCalls(), 1);
});

it('ignores a successful refs refresh after a concurrent request denies the same client (#13705)', async () => {
  useViewerStore.setState({ collabSelfToken: 'concurrent-denial' });
  const late = deferred<Response>();
  const denied = deferred<Response>();
  let commits = 0;
  const t = await setup({ listRefs: [late.promise, denied.promise], onCommit: () => { commits++; } });
  await t.release();
  const refresh = t.ui.querySelector(`[aria-label="${resolve('layersPanel.merge.refreshAriaLabel')}"]`);
  await t.press(refresh ?? undefined, 'refresh refs while the first request is pending');
  assert.equal(t.listRefsCalls(), 2);
  denied.resolve(new Response('Unauthorized', { status: 401 }));
  await settle();
  assert.ok(t.ui.textContent?.includes(resolve('layersPanel.registryUnavailable')));
  const afterDenial = commits;
  late.resolve(jsonResponse({ refs: { obsolete: { layers: [] } } }));
  await settle();
  assert.equal(commits, afterDenial, 'late refs must not trigger a registry options update');
});
