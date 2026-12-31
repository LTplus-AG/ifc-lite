/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, it } from 'node:test';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { resetFeaturesForTest } from '@/lib/features';
import { markLoadIntent } from '@/lib/load-intent';
import { selectedParametricScene } from '@/lib/param-panel/selected-scene';
import { resolveEntityRef, useViewerStore } from '@/store';
import { captureFetch } from '@/test/fetch-stub';
import { cleanup, click, render, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { ViewportWelcomeCard } from '../ViewportWelcomeCard';

const original = useViewerStore.getState();
const props = {
  webgpu: { supported: true, checking: false },
  onOpenClick: () => assert.fail('unexpected file picker'),
  onStartBlank: () => assert.fail('unexpected blank project'),
  recentFiles: [],
};
const sample = (card: HTMLElement) => Array.from(card.querySelectorAll('button'))
  .find(button => button.textContent?.includes('Try parametric objects')) ?? null;
const unexpected = async () => assert.fail('unexpected model open');

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState(original);
  resetFeaturesForTest();
  localStorage.clear();
});

function Welcome() {
  const { loadFile } = useIfcLoader();
  return <ViewportWelcomeCard {...props} loadFile={loadFile} />;
}

it('ifcx-param#95 opens the shipped sample through the viewer loader and selects the 185 mm mixer for Properties', async t => {
  const bytes = readFileSync(new URL('../../../../public/samples/param-showcase.ifcx', import.meta.url));
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
    paths.push(String(url));
    return new Response(new Uint8Array(bytes));
  });
  const card = render(<Welcome />);
  const button = sample(card)!;
  assert.match(button.textContent!, /Select the mixer.*Properties → Parameters.*185 to 230 mm/);
  click(button);
  assert.ok(button.disabled);
  await waitFor(() => !button.disabled, 'the parametric sample finishes opening');
  assert.equal(paths[0], '/samples/param-showcase.ifcx');
  const state = useViewerStore.getState();
  assert.equal(state.error, null);
  assert.equal(state.models.size, 1);
  const ref = state.selectedEntity;
  assert.ok(ref);
  assert.equal(state.models.get(ref.modelId)?.name, 'param-showcase.ifcx');
  assert.deepEqual(resolveEntityRef(state.selectedEntityId!), ref);
  assert.deepEqual([...state.selectedEntityIds], [state.selectedEntityId]);
  const mixer = selectedParametricScene(ref, state.models, state.ifcDataStore)?.occurrence(ref.expressId);
  assert.equal(mixer?.pin.definition, 'example.org/sanitary/basin-mixer@1.0.0');
  assert.equal(mixer?.values.bodyHeight, 0.185);
  assert.equal(state.propertiesActiveTab, 'properties');
  assert.ok(getToasts().some(({ message }) => /Properties → Parameters.*185 to 230 mm/.test(message)));
});

it('ifcx-param#95 respects the sample, editing and WebGPU gates', () => {
  for (const feature of ['files.samples', 'edit.model'] as const) {
    resetFeaturesForTest({ default: 'all', disable: [feature] });
    assert.equal(sample(render(<ViewportWelcomeCard {...props} loadFile={unexpected} />)), null);
    cleanup();
  }
  resetFeaturesForTest();
  for (const webgpu of [{ supported: false, checking: false }, { supported: true, checking: true }]) {
    assert.ok(sample(render(<ViewportWelcomeCard {...props} webgpu={webgpu} loadFile={unexpected} />))?.disabled);
    cleanup();
  }
});

it('ifcx-param#95 leaving the welcome card cancels an unfinished sample download', async t => {
  const signals: AbortSignal[] = [];
  let finish!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { finish = resolve; });
  t.mock.method(globalThis, 'fetch', (_url: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(init?.signal);
    signals.push(init.signal);
    return response;
  });
  click(sample(render(<ViewportWelcomeCard {...props} loadFile={unexpected} />))!);
  await waitFor(() => signals.length === 1, 'the sample download starts');
  assert.equal(signals[0].aborted, false);
  cleanup();
  finish(new Response('late'));
  assert.equal(signals[0].aborted, true);
});

async function expectLateSampleIgnored(duringDownload: () => void) {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { finish = resolve; });
  const request = captureFetch(() => response);
  const loaded: File[] = [];
  try {
    const button = sample(render(<ViewportWelcomeCard {...props} loadFile={async file => { loaded.push(file); }} />))!;
    click(button);
    await waitFor(() => request.sent.length === 1, 'the sample download starts');
    duringDownload();
    finish(new Response('late'));
    await waitFor(() => !button.disabled, 'the superseded request finishes');
    assert.deepEqual(loaded, []);
    assert.ok(!getToasts().some(({ type }) => type === 'error'));
  } finally {
    request.restore();
  }
}

it('ifcx-param#95 a late sample download cannot replace a newer open', () => expectLateSampleIgnored(markLoadIntent));

it('#15935 rechecks for a model after download even without a new load intent', () => {
  return expectLateSampleIgnored(() => useViewerStore.setState(fixtureModels(fixtureModel('already-open'))));
});
