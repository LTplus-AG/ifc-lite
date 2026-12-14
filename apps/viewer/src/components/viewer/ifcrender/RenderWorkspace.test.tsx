/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { act } from 'react';
import { cleanup, click, mouseDown, render, type } from '@/test/render';
import { captureLifecycle } from '@/test/capture-lifecycle';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { resetFeaturesForTest } from '@/lib/features';
import { publishLiveStatus, readLiveStatus } from '@/lib/photoreal/photoreal-state';
import { useViewerStore } from '@/store';
import { RenderPanel } from '../RenderPanel';

afterEach(() => { cleanup(); resetFeaturesForTest(); });

function button(ui: HTMLElement, name: string) {
  const match = [...ui.querySelectorAll('button')].find(node => node.textContent === name);
  assert.ok(match, name + ' missing. ' + (ui.querySelector('[role=alert]')?.textContent ?? ''));
  return match;
}

it('keeps Live and Trace mounted and preserves the brief across native Render tabs (#13352)', t => {
  const previous = readLiveStatus();
  t.after(() => { act(() => publishLiveStatus(previous)); });
  publishLiveStatus('ready');
  const ui = render(<RenderPanel />);
  assert.deepEqual([...ui.querySelectorAll('[role=tab]')].map(tab => tab.textContent),
    ['Local', 'AI Generate', 'Results']);
  const live = ui.querySelector<HTMLInputElement>('input[value=live]');
  const trace = ui.querySelector<HTMLInputElement>('input[value=trace]');
  assert.ok(live?.checked);
  assert.ok(trace && !trace.checked);
  const local = ui.querySelector('button[aria-label="Save viewport as PNG"]');
  assert.ok(local);
  mouseDown(button(ui, 'AI Generate'));
  assert.equal(ui.querySelector('[role=dialog]'), null);
  assert.ok(local.closest('[hidden]'));
  const brief = ui.querySelector('textarea');
  assert.ok(brief);
  type(brief, 'Warm timber');
  mouseDown(button(ui, 'Results'));
  assert.match(ui.textContent ?? '', /compare it here/);
  mouseDown(button(ui, 'Local'));
  assert.equal(ui.querySelector('input[value=live]'), live);
  assert.equal(ui.querySelector('input[value=trace]'), trace);
  assert.ok(live.checked);
  assert.equal(local.closest('[hidden]'), null);
  assert.equal(ui.querySelector('button[aria-label="Save viewport as PNG"]'), local);
  mouseDown(button(ui, 'AI Generate'));
  assert.equal(ui.querySelector('textarea')?.value, 'Warm timber');
});

it('hides generation and results independently for every restricted deployment (#13352)', () => {
  for (const feature of ['ai.ifcrender', 'ai.assistant', 'privacy.third-party', 'export.files', 'view.render'] as const) {
    resetFeaturesForTest({ default: 'all', disable: [feature] });
    const ui = render(<RenderPanel />);
    assert.doesNotMatch(ui.textContent ?? '', /AI Generate|Results/, feature);
    assert.ok(ui.querySelector('button'), feature);
    cleanup();
  }
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

// Only the canvas codec and HTTP boundary are simulated. Capture still has to
// take ownership of a live drawing buffer before presentation (#13352).
function simulateCodec() {
  const originals = ['OffscreenCanvas', 'createImageBitmap'].map(name =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  class Canvas {
    getContext() {
      return {
        fillRect() {},
        drawImage(input: HTMLCanvasElement | ImageBitmap) {
          if ('toDataURL' in input) input.toDataURL();
        },
      };
    }
    async convertToBlob() {
      return new Blob([Uint8Array.from(Buffer.from(png, 'base64'))], { type: 'image/png' });
    }
  }
  Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: Canvas });
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true, value: async () => ({ width: 1, height: 1, close() {} }),
  });
  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  };
}

it('reviews a real viewport capture locally and sends once only after explicit paid consent (#13352)', async t => {
  const h = await captureLifecycle(1);
  const restore = simulateCodec();
  const sent: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));
    const parts = [{ inlineData: { mimeType: 'image/png', data: png } }];
    return Response.json({ candidates: [{ content: { parts } }] });
  });
  try {
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('private-model'))));
    const ui = render(<RenderPanel />);
    h.step();
    mouseDown(button(ui, 'AI Generate'));
    click(button(ui, 'Capture view'));
    await act(async () => {
      await h.flush();
      h.step();
      await setImmediate();
    });
    assert.ok(ui.querySelector('img[alt="Captured view"]'), ui.querySelector('[role=alert]')?.textContent ?? '');
    type(ui.querySelector('textarea')!, 'Warm timber');
    click(button(ui, 'Review inputs'));
    assert.ok(button(ui, 'Copy brief'));
    assert.match(ui.textContent ?? '', /Warm timber/);
    assert.equal(ui.querySelector('input[type=password]'), null);
    const file = ui.querySelector<HTMLInputElement>('input[type=file]');
    assert.ok(file);
    const imported = new File([Uint8Array.from(Buffer.from(png, 'base64'))], 'private-result.png', { type: 'image/png' });
    Object.defineProperty(file, 'files', { value: [imported] });
    await act(async () => {
      file.dispatchEvent(new window.Event('change', { bubbles: true }));
      await setImmediate();
    });
    assert.equal(button(ui, 'Results').getAttribute('aria-selected'), 'true');
    assert.match(ui.textContent ?? '', /Imported image/);
    assert.equal(sent.length, 0);
    mouseDown(button(ui, 'AI Generate'));
    const api = [...ui.querySelectorAll('label')].find(label => label.textContent === 'Gemini API');
    assert.ok(api);
    click(api.querySelector('input')!);
    type(ui.querySelector('input[type=password]')!, 'fake-test-key');
    const generate = button(ui, 'Generate · 1 paid request');
    assert.ok(generate.disabled);
    const consent = [...ui.querySelectorAll('label')].find(label => label.textContent?.includes('I agree'));
    assert.ok(consent);
    click(consent.querySelector('input')!);
    assert.equal(generate.disabled, false);
    assert.equal(sent.length, 0);
    click(generate);
    await act(async () => { await setImmediate(); });
    assert.equal(sent.length, 1);
    const body = await sent[0].text();
    assert.match(body, /Warm timber/);
    assert.doesNotMatch(body, /private-model|fake-test-key/);
    assert.equal(button(ui, 'Results').getAttribute('aria-selected'), 'true');
    assert.ok(button(ui, 'Refine'));
    mouseDown(button(ui, 'AI Generate'));
    assert.ok(button(ui, 'Generate · 1 paid request').disabled);
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('other-model'))));
    assert.equal(ui.querySelector('input[type=password]'), null);
    assert.equal(ui.querySelector('textarea')?.value, '');
  } finally {
    cleanup();
    restore();
    await h.dispose();
  }
});
