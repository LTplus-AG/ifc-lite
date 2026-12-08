/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The collapsed row's review badge shows what the review is, the same way the
 * expanded controls do: an accepted clash with disposition 'ignored' reads
 * "Ignored", never "Accepted".
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Clash, ClashResult } from '@ifc-lite/clash';
import { clashReviewKey } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { ClashPanel } from './ClashPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 600, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600, configurable: true });

function clash(id: string, tagA: string): Clash {
  return {
    id, a: { key: `${id}-a`, ref: 1, model: 'm', tag: tagA }, b: { key: `${id}-b`, ref: 2, model: 'm', tag: 'IfcColumn' },
    rule: 'hard-clash', status: 'hard', distance: -0.05, point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, severity: 'major',
  };
}

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
  useViewerStore.setState({ clashResult: null, clashGroups: null, clashReviews: new Map(), clashStatusFilter: new Set(['open', 'resolved', 'accepted']) });
});

describe('ClashPanel — review badge', () => {
  it('shows Ignored for an accepted clash ignored, and Accepted for a plain accepted one', async () => {
    const ignored = clash('ignored-1', 'IfcWall');
    const accepted = clash('accepted-1', 'IfcBeam');
    const clashes = [ignored, accepted];
    const result: ClashResult = {
      clashes,
      summary: { total: 2, byRule: { 'hard-clash': 2 }, byTypePair: {}, bySeverity: { critical: 0, major: 2, minor: 0, info: 0 } },
      rulesRun: [{ id: 'hard-clash', name: 'Hard clash', a: 'IfcWall', b: 'IfcBeam', mode: 'hard' }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };
    useViewerStore.setState({
      clashResult: result, clashGroups: [],
      clashReviews: new Map([
        [clashReviewKey(ignored), { status: 'accepted' as const, disposition: 'ignored' as const }],
        [clashReviewKey(accepted), { status: 'accepted' as const }],
      ]),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<ClashPanel />); });

    const badges = [...container.querySelectorAll('span.rounded-full')].map((el) => el.textContent?.trim()).filter((t) => t === 'Ignored' || t === 'Accepted');
    assert.deepEqual(badges.sort(), ['Accepted', 'Ignored'], `one badge each; got ${JSON.stringify(badges)}`);
  });
});
