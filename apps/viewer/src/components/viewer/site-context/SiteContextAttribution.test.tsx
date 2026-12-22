/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { Toaster } from '@/components/ui/toast';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud';
import { SiteContextAttribution } from './SiteContextAttribution';

const IMAGE_CREDIT = { datasetId: 'test-images', text: 'Test Survey Office', licence: 'CC BY 4.0', termsUrl: 'https://example.org/terms', restrictions: [], termsVerifiedOn: '2026-12-22' };
const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

function showImagery() {
  const terrain = { ...fixtureModel('terrain'), visible: true };
  useViewerStore.setState({ models: new Map([[terrain.id, terrain]]) });
  useViewerStore.getState().registerSiteContextModel(terrain.id, {
    kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0],
    imagery: { attribution: IMAGE_CREDIT, groundSampleDistance: 0.3 },
  });
  return terrain.id;
}
const hideImagery = (id: string) => act(() => useViewerStore.getState().updateSiteContextModel(id, { imagery: undefined }));

test('the image credit is in the viewport for as long as the images are', () => {
  const id = showImagery();
  const root = render(<><ViewportHud /><SiteContextAttribution /></>);
  const credit = () => root.querySelector('[data-testid="site-context-attribution"]');
  assert.equal(credit()?.textContent, IMAGE_CREDIT.text);
  hideImagery(id);
  assert.equal(credit(), null);
});

test('messages in the viewport stay above the credits, at any height of theirs, and come down when they go', () => {
  const original = globalThis.ResizeObserver;
  const reports: Array<() => void> = [];
  globalThis.ResizeObserver = class {
    constructor(report: () => void) { reports.push(report); }
    observe() {} unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    const id = showImagery();
    const root = render(<div><ViewportHud /><SiteContextAttribution /><Toaster variant="absolute" /></div>);
    const credits = root.querySelector<HTMLElement>('[data-testid="site-context-attribution"]')!;
    const region = credits.closest<HTMLElement>('[data-hud-region]')!;
    const reserved = () => document.documentElement.style.getPropertyValue('--viewport-credits-height');
    region.getBoundingClientRect = () => ({ bottom: 800 }) as DOMRect;
    for (const [top, height] of [[737.5, '63px'], [640, '160px']] as const) {
      credits.getBoundingClientRect = () => ({ top }) as DOMRect;
      act(() => reports.forEach(report => report()));
      assert.equal(reserved(), height);
    }
    assert.match(root.querySelector('[data-toast-anchor]')!.className, /bottom-\[calc\(var\(--viewport-credits-height\)/);
    hideImagery(id);
    assert.equal(reserved(), '');
  } finally {
    globalThis.ResizeObserver = original;
  }
});
