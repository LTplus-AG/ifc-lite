/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { act } from 'react';
import type { Clash, ClashResult } from '@ifc-lite/clash';
import { clashReviewKey } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { cleanup, click, press, render } from '@/test/render.js';
import { ClashPanel } from './ClashPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 600, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600, configurable: true });

const initial = useViewerStore.getState();

function makeClash(id: string, distance: number): Clash {
  return {
    id,
    a: { key: `${id}-a`, ref: 1, model: 'm1', tag: 'IfcWall', name: 'Wall A' },
    b: { key: `${id}-b`, ref: 2, model: 'm1', tag: 'IfcColumn', name: 'Col B' },
    rule: 'all-clashes',
    status: 'hard',
    distance,
    point: [0, 0, 0],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    severity: 'major',
  };
}

function makeResult(clashes: Clash[]): ClashResult {
  return {
    clashes,
    summary: {
      total: clashes.length,
      byRule: { 'all-clashes': clashes.length },
      byTypePair: { 'IfcColumn vs IfcWall': clashes.length },
      bySeverity: { critical: 0, major: clashes.length, minor: 0, info: 0 },
    },
    rulesRun: [{ id: 'all-clashes', name: 'All clashes', a: 'IfcWall', b: 'IfcColumn', mode: 'hard' }],
    settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
  };
}

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

describe('ClashPanel Part 1 extracted UI sections', () => {
  it('switches detection mode to clearance and reveals the clearance gap input', () => {
    useViewerStore.setState({ clashResult: null, clashRawResult: null, clashMode: 'hard' });
    const root = render(<ClashPanel />);
    const hardBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Hard');
    const clearanceBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Clearance');
    const gapLabel = () => [...root.querySelectorAll('label')].find((l) => /^Gap/i.test(l.textContent?.trim() ?? ''));
    assert.ok(hardBtn, 'expected localized Hard mode toggle button');
    assert.ok(clearanceBtn, 'expected localized Clearance mode toggle button');
    assert.equal(gapLabel(), undefined, 'hard mode must not show the clearance gap input');

    click(clearanceBtn);
    assert.equal(useViewerStore.getState().clashMode, 'clearance');
    assert.ok(gapLabel()?.querySelector('input[type="number"]'), 'clearance mode must show the gap input');
  });

  it('toggles Hide touching in the filters section and updates store state', () => {
    const res = makeResult([makeClash('c-hard', -0.05), makeClash('c-touch', 0)]);
    useViewerStore.setState({
      clashResult: res,
      clashRawResult: res,
      clashListOnly: false,
      clashOpenSection: 'filters',
      clashHideTouching: false,
    });
    const root = render(<ClashPanel />);
    const hideTouchingInput = [...root.querySelectorAll('label')]
      .find((label) => /Hide touching/i.test(label.textContent ?? ''))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement | null | undefined;
    assert.ok(hideTouchingInput, 'expected Hide touching checkbox');
    assert.equal(hideTouchingInput.checked, false);

    click(hideTouchingInput);
    assert.equal(useViewerStore.getState().clashHideTouching, true);
  });

  it('toggles Hide touching with Space, once per press', () => {
    const res = makeResult([makeClash('c-hard', -0.05), makeClash('c-touch', 0)]);
    useViewerStore.setState({
      clashResult: res,
      clashRawResult: res,
      clashListOnly: false,
      clashOpenSection: 'filters',
      clashHideTouching: false,
    });
    const root = render(<ClashPanel />);
    const box = () => [...root.querySelectorAll('label')]
      .find((label) => /Hide touching/i.test(label.textContent ?? ''))
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const first = box();
    assert.ok(first, 'expected Hide touching checkbox');

    press(first, ' ');
    assert.equal(useViewerStore.getState().clashHideTouching, true);
    assert.equal(box()?.checked, true);
    press(box()!, ' ', { repeat: true });
    assert.equal(useViewerStore.getState().clashHideTouching, true, 'a held key does not flip it back');
    press(box()!, ' ');
    assert.equal(useViewerStore.getState().clashHideTouching, false);
    assert.equal(box()?.checked, false);
  });

  it('expands a clash pair row to render element sides, exclusions, and review controls', () => {
    const clash = makeClash('c-1', -0.04);
    const res = makeResult([clash]);
    useViewerStore.setState({
      clashResult: res,
      clashRawResult: res,
      clashListOnly: false,
      clashOpenSection: null,
    });
    const root = render(<ClashPanel />);
    const expandBtn = [...root.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-expanded') === 'false' && /Show both objects/i.test(b.getAttribute('title') ?? ''),
    );
    assert.ok(expandBtn, 'expected row expand toggle button');
    assert.equal(root.querySelector('[data-clash-side="a"]'), null);

    click(expandBtn);
    assert.ok(root.querySelector('[data-clash-side="a"]'), 'expected expanded side A element row');
    assert.ok(root.querySelector('[data-clash-side="b"]'), 'expected expanded side B element row');
    const resolvedBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Resolved');
    assert.ok(resolvedBtn, 'expected Resolved review button in detail row');

    act(() => { click(resolvedBtn); });
    const saved = useViewerStore.getState().clashReviews.get(clashReviewKey(clash));
    assert.equal(saved?.status, 'resolved');
  });
});
