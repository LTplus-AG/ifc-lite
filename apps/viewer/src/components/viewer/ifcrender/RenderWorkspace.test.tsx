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
import { SettingsDialogHost } from '../settings/SettingsDialog';
import { openSettings } from '@/lib/settings/open-settings';
import { RenderPanel } from '../RenderPanel';

afterEach(() => { cleanup(); window.dispatchEvent(new window.Event('pagehide')); resetFeaturesForTest(); });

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
  const shared: ShareData[] = [];
  const copied: string[] = [];
  const images: Blob[] = [];
  let shareAvailable = true;
  const item = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  class ClipboardImage {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  }
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: ClipboardImage });
  const original = ['canShare', 'share', 'clipboard'].map(name =>
    [name, Object.getOwnPropertyDescriptor(navigator, name)] as const);
  t.after(() => {
    if (item) Object.defineProperty(globalThis, 'ClipboardItem', item);
    else Reflect.deleteProperty(globalThis, 'ClipboardItem');
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(navigator, name, descriptor);
      else Reflect.deleteProperty(navigator, name);
    }
  });
  Object.defineProperties(navigator, {
    canShare: { configurable: true, value: (data: ShareData) => shareAvailable && !!data.files?.length },
    share: { configurable: true, value: async (data: ShareData) => { shared.push(data); } },
    clipboard: { configurable: true, value: {
      writeText: async (text: string) => { copied.push(text); },
      write: async ([image]: ClipboardImage[]) => { images.push(await image.data['image/png']); },
    } },
  });
  const sent: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));
    if (sent.length === 1) return Response.json({ error: {
      message: 'fake-test-key', details: [
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '79621s' },
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [
          { quotaMetric: 'generativelanguage.googleapis.com/generate_content_paid_tier_requests',
            quotaDimensions: { model: 'fake-test-key' } },
          { quotaMetric: 'generativelanguage.googleapis.com/generate_content_fake-test-key' },
        ] },
      ],
    } }, { status: 429 });
    const parts = [{ inlineData: { mimeType: 'image/png', data: png } }];
    return Response.json({ candidates: [{ content: { parts } }] });
  });
  try {
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('private-model'))));
    const ui = render(<><RenderPanel /><SettingsDialogHost /></>);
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
    assert.equal(shared.length, 0);
    assert.equal(copied.length, 0);
    assert.equal(images.length, 0);
    // Direct generation is first and selected even before setup. Manual needs no key.
    const methods = [...ui.querySelectorAll<HTMLInputElement>('[aria-label="Generation method"] input[type=radio]')];
    assert.deepEqual(methods.map(input => input.value), ['api', 'app']);
    assert.deepEqual(methods.map(input => input.checked), [true, false]);
    assert.equal(ui.querySelector('input[type=password]'), null);
    assert.ok(button(ui, 'Add Gemini API key'));
    click(methods[1]);
    const promptToggle = button(ui, 'Show full prompt');
    const fullPrompt = document.getElementById(promptToggle.getAttribute('aria-controls')!);
    assert.ok(fullPrompt?.hidden);
    click(promptToggle);
    assert.equal(fullPrompt.hidden, false);
    assert.equal(promptToggle.getAttribute('aria-expanded'), 'true');
    await act(async () => { click(button(ui, 'Copy image 1')); });
    assert.equal(images.length, 1);
    assert.equal(images[0].type, 'image/png');
    await act(async () => { click(button(ui, 'Copy brief')); });
    assert.match(copied[0], /Warm timber/);
    assert.equal(copied[0], fullPrompt.textContent);
    click(button(ui, 'Collapse prompt'));
    assert.ok(fullPrompt.hidden);
    assert.equal(shared.length, 0);
    await act(async () => { click(button(ui, 'Share images and brief…')); });
    assert.equal(shared.length, 1);
    assert.deepEqual(Object.keys(shared[0]).sort(), ['files', 'text']);
    assert.equal(shared[0].text, copied[0]);
    assert.deepEqual(shared[0].files?.map(file => file.name), ['IFCRender-1.png']);
    assert.equal(ui.querySelector('a')?.getAttribute('href'), 'https://gemini.google.com/app');
    assert.match(ui.textContent ?? '', /Warm timber/);
    assert.equal(ui.querySelector('input[type=password]'), null);
    const imported = new File([Uint8Array.from(Buffer.from(png, 'base64'))], 'private-result.png', { type: 'image/png' });
    // #13861: a drop can omit MIME metadata. Only real PNG/JPEG bytes should reach Results.
    const untyped = new File([Uint8Array.from(Buffer.from(png, 'base64'))], 'untyped.png');
    assert.equal(untyped.type, '');
    for (const [kind, file, valid] of [
      ['paste', imported, true],
      ['drop', new File(['invalid'], 'broken.png'), false],
      ['drop', untyped, true],
    ] as const) {
      const zone = [...ui.querySelectorAll('button')].find(node => node.textContent?.startsWith('Import generated image'));
      assert.ok(zone);
      const event = new window.Event(kind, { bubbles: true, cancelable: true });
      Object.defineProperty(event, kind === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { files: [file] } });
      await act(async () => {
        zone.dispatchEvent(event);
        await setImmediate();
      });
      assert.ok(event.defaultPrevented);
      if (!valid) {
        assert.equal(button(ui, 'AI Generate').getAttribute('aria-selected'), 'true');
        assert.match(ui.querySelector('[role=alert]')?.textContent ?? '', /valid PNG or JPEG/);
        continue;
      }
      assert.equal(button(ui, 'Results').getAttribute('aria-selected'), 'true');
      mouseDown(button(ui, 'AI Generate'));
    }
    const picker = ui.querySelector<HTMLInputElement>('input[type=file]');
    assert.ok(picker);
    Object.defineProperty(picker, 'files', { value: [imported] });
    await act(async () => {
      picker.dispatchEvent(new window.Event('change', { bubbles: true }));
      await setImmediate();
    });
    assert.equal(button(ui, 'Results').getAttribute('aria-selected'), 'true');
    assert.match(ui.textContent ?? '', /Imported image/);
    assert.equal(sent.length, 0);
    mouseDown(button(ui, 'AI Generate'));
    const api = [...ui.querySelectorAll('label')].find(label => label.textContent === 'Gemini API');
    assert.ok(api);
    click(api.querySelector('input')!);
    const saveKey = (value: string) => {
      const dialog = document.querySelector<HTMLElement>('[data-settings-dialog]');
      assert.ok(dialog);
      assert.deepEqual([...dialog.querySelectorAll('[role=tab][aria-selected=true]')].map(tab => tab.textContent), ['API keys', 'Gemini']);
      const input = dialog.querySelector<HTMLInputElement>('input[type=password]');
      assert.ok(input);
      assert.equal(input.value, '');
      type(input, value);
      click(button(dialog, 'Save'));
      assert.equal(input.value, '');
      assert.match(dialog.textContent ?? '', /Gemini API key saved/);
      assert.doesNotMatch(localStorage.getItem('ifc-lite:api-keys:v1') ?? '', /fixture-key|fake-test-key/);
      click(button(dialog, 'Close'));
    };
    click(button(ui, 'Add Gemini API key'));
    saveKey('fake-test-key');
    const generate = button(ui, 'Generate · 1 paid request');
    assert.ok(generate.disabled);
    const consent = [...ui.querySelectorAll('label')].find(label => label.textContent?.includes('I agree'));
    assert.ok(consent);
    click(consent.querySelector('input')!);
    assert.equal(generate.disabled, false);
    // A credential change through Settings cannot inherit approval for another project.
    act(() => openSettings('api-keys'));
    saveKey('rotated-fixture-key');
    assert.equal(generate.disabled, true);
    act(() => openSettings('api-keys'));
    saveKey('fake-test-key');
    assert.equal(generate.disabled, true);
    click(consent.querySelector('input')!);
    assert.equal(sent.length, 0);
    click(generate);
    await act(async () => { await setImmediate(); });
    assert.equal(sent.length, 1);
    assert.match(ui.querySelector('[role=alert]')?.textContent ?? '', /Wait at least 22 hr 8 min/);
    assert.match(ui.querySelector('[role=alert]')?.textContent ?? '', /gemini-3.1-flash-image · generativelanguage.googleapis.com\/generate_content_paid_tier_requests/);
    assert.doesNotMatch(ui.textContent ?? '', /fake-test-key/);
    assert.ok(generate.disabled);
    click(generate);
    assert.equal(sent.length, 1);
    const alert = ui.querySelector('[role=alert]');
    assert.ok(alert);
    const details = alert.querySelector('details');
    assert.ok(details && !details.open);
    assert.equal(alert.querySelector('a')?.href, 'https://aistudio.google.com/rate-limit');
    click(button(ui, 'Change key'));
    saveKey('another-fixture-key');
    assert.equal(ui.querySelector('[role=alert]'), null);
    assert.ok(generate.disabled);
    assert.equal(sent.length, 1);
    const app = [...ui.querySelectorAll('label')].find(label => label.textContent?.includes('Gemini app'));
    assert.ok(app);
    shareAvailable = false;
    click(app.querySelector('input')!);
    assert.doesNotMatch(ui.textContent ?? '', /Share images and brief/);
    assert.ok(button(ui, 'Download 1'));
    assert.ok(ui.textContent?.includes(copied[0]));
    assert.equal(shared.length, 1);
    click(api.querySelector('input')!);
    const retry = button(ui, 'Generate · 1 paid request');
    assert.ok(retry.disabled);
    const agree = [...ui.querySelectorAll('label')].find(label => label.textContent?.includes('I agree'));
    assert.ok(agree);
    click(agree.querySelector('input')!);
    click(retry);
    await act(async () => { await setImmediate(); });
    assert.equal(sent.length, 2);
    const body = await sent[1].text();
    assert.match(body, /Warm timber/);
    assert.doesNotMatch(body, /private-model|fake-test-key/);
    assert.equal(button(ui, 'Results').getAttribute('aria-selected'), 'true');
    assert.ok(button(ui, 'Refine'));
    mouseDown(button(ui, 'AI Generate'));
    assert.ok(button(ui, 'Generate · 1 paid request').disabled);
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('other-model'))));
    assert.equal(ui.querySelector('input[type=password]'), null);
    assert.equal(ui.querySelector('textarea')?.value, '');
    act(() => openSettings('api-keys'));
    const settings = document.querySelector('[data-settings-dialog]');
    assert.match(settings?.textContent ?? '', /Gemini API key saved/);
    act(() => window.dispatchEvent(new window.Event('pagehide')));
    assert.doesNotMatch(settings?.textContent ?? '', /Gemini API key saved/);
  } finally {
    cleanup();
    restore();
    await h.dispose();
  }
});
