/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The empty viewport draws on the shell's paper/ink tokens and stacks its
 * overlays on the `--z-*` scale (#13381, charter #5478), not on a Tokyo Night
 * hex and raw `z-<n>` utilities.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import { cleanup, click, render, waitFor } from '@/test/render';
import { resolve } from '@/i18n/registry';
import { formFactorState } from '@/test/form-factor-state';
import { useViewerStore } from '@/store';
import { getWebGPUStatus } from '@/hooks/useWebGPU';
import { ViewportContainer } from './ViewportContainer';

const initial = useViewerStore.getState();
const originalIsSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');

function setGpu(gpu: unknown): void {
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'gpu', { value: gpu, configurable: true });
}

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
  if (originalIsSecureContext) Object.defineProperty(window, 'isSecureContext', originalIsSecureContext);
  else Reflect.deleteProperty(window, 'isSecureContext');
  if (originalGpu) Object.defineProperty(navigator, 'gpu', originalGpu);
  else Reflect.deleteProperty(navigator, 'gpu');
});

function assertClass(el: Element | null | undefined, cls: string): void {
  assert.ok(el, `an element with ${cls} should be rendered`);
  assert.ok(el.classList.contains(cls), `expected ${cls} in: ${el.className}`);
}

function fileDragEnter(): Event {
  const event = new Event('dragenter', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], dropEffect: 'none' } });
  return event;
}

/** The direct child of `root` that contains `el`. */
function layerOf(root: Element, el: Element | null): Element | null {
  let node = el;
  while (node && node.parentElement !== root) node = node.parentElement;
  return node;
}

describe('ViewportContainer overlay tokens', () => {
  it('paints the empty state on paper/ink tokens and stacks the banner and content on the z scale', async () => {
    setGpu(undefined);
    useViewerStore.setState(formFactorState(true));
    const host = render(<ViewportContainer />);

    const root = host.querySelector('[data-viewport]');
    assert.ok(root, 'viewport root should render');
    assertClass(root, 'bg-background');
    assertClass(root, 'text-foreground');

    // The unsupported-WebGPU banner shows once the probe settles.
    const bannerTitle = () => [...root.querySelectorAll('h2')]
      .find((heading) => heading.textContent?.trim() === resolve('viewportLighting.container.emptyState.webgpuBanner.heading'));
    await waitFor(() => Boolean(bannerTitle()), 'the mobile WebGPU banner has an h2');
    const banner = layerOf(root, bannerTitle() ?? null);
    assertClass(banner, 'z-(--z-float)');

    const troubleshooting = [...banner!.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === resolve('viewportLighting.container.emptyState.webgpuBanner.showTroubleshooting'),
    );
    assert.ok(troubleshooting, 'the banner offers troubleshooting');
    click(troubleshooting);
    assert.deepEqual([...banner!.querySelectorAll('h3')].map((heading) => heading.textContent?.trim()), [
      resolve('webgpuTroubleshooting.noApi.heading'),
      resolve('webgpuTroubleshooting.restOfToolkit.heading'),
    ]);

    const content = layerOf(root, root.querySelector('[data-tour="empty-state-card"]'));
    assertClass(content, 'z-(--z-scene)');
  });

  it('raises the full-window drop overlay above dialogs on the modal layer', async () => {
    setGpu({ requestAdapter: async () => ({}) });
    render(<ViewportContainer />);
    await waitFor(() => getWebGPUStatus().supported, 'the WebGPU probe reports support');

    act(() => { window.dispatchEvent(fileDragEnter()); });
    const findOverlay = () => Array.from(document.body.children)
      .find((child) => child.classList.contains('backdrop-blur-[2px]')) ?? null;
    await waitFor(() => findOverlay() !== null, 'the drop overlay renders');
    const overlay = findOverlay();
    assertClass(overlay, 'z-(--z-modal)');
  });
});
