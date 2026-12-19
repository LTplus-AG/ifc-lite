/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Clash, ClashResult } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { ClashPanel } from './ClashPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 600, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600, configurable: true });

const initial = useViewerStore.getState();

function makeResult(): ClashResult {
  const clashes: Clash[] = [
    {
      id: 'c1',
      a: { key: 'a1', ref: 1, model: 'm1', tag: 'IfcWall', name: 'Wall 1' },
      b: { key: 'b1', ref: 2, model: 'm1', tag: 'IfcBeam', name: 'Beam 1' },
      rule: 'rule-arch-struct',
      status: 'hard',
      distance: -0.05,
      point: [0, 0, 0],
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      severity: 'major',
    },
  ];
  return {
    clashes,
    summary: {
      total: 1,
      byRule: { 'rule-arch-struct': 1 },
      byTypePair: { 'IfcBeam vs IfcWall': 1 },
      bySeverity: { critical: 0, major: 1, minor: 0, info: 0 },
    },
    rulesRun: [{ id: 'rule-arch-struct', name: 'Architecture vs Structure', a: 'IfcWall', b: 'IfcBeam', mode: 'hard' }],
    settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
  };
}

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

describe('ClashPanel Part 2 extracted hooks', () => {
  it('groups findings by rule name and shows list-only summary via useClashPanelDerived', () => {
    const res = makeResult();
    useViewerStore.setState({
      clashResult: res,
      clashRawResult: res,
      clashGroupBy: 'rule',
      clashListOnly: false,
      clashOpenSection: null,
    });
    const root = render(<ClashPanel />);
    const resultsList = root.querySelector('[data-tour="clash-results"]');
    assert.ok(resultsList, 'expected clash results list to render');
    assert.match(resultsList.textContent ?? '', /Architecture vs Structure/);
    assert.doesNotMatch(resultsList.textContent ?? '', /rule-arch-struct/);
  });

  it('clears clash focus on unmount when no clash host remains open via useClashPanelActions', () => {
    const res = makeResult();
    useViewerStore.setState({
      clashResult: res,
      clashRawResult: res,
      clashSelectedId: 'c1',
      clashPanelVisible: false,
      sidebarSecondaryPanel: null,
      floatingPanels: [],
      poppedOutIds: [],
    });
    render(<ClashPanel />);
    assert.equal(useViewerStore.getState().clashSelectedId, 'c1');

    cleanup();
    assert.equal(useViewerStore.getState().clashSelectedId, null);
  });
});
