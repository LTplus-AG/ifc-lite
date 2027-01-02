/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { IfcParser } from '@ifc-lite/parser';
import { cleanup, click, press, render } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { formFactorState } from '@/test/form-factor-state';
import { BottomStrip } from '@/components/viewer/BottomStrip';
import { MobilePanelSheet } from '@/components/viewer/MobilePanelSheet';
import { bottomPanelFlags } from './bottom-panels';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

for (const [id, mobile] of [['gantt', false], ['lists', true]] as const) {
  it(`#9742 ${mobile ? 'mobile sheet' : 'docked strip'} owns the only close row while ${id} loads`, async () => {
    const bytes = readFileSync(new URL('../../../public/samples/building-architecture.ifc', import.meta.url));
    const ifcDataStore = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer);
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore }), ...bottomPanelFlags(id), loading: false, ...formFactorState(mobile), rightPanelCollapsed: false });
    let closed = 0;
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 800, configurable: true });
    render(mobile ? <MobilePanelSheet analysisExtension={null} />
      : <BottomStrip dockedPanel={id} analysisExtension={null} containerRef={{ current: host }} closePanel={() => { closed++; }} />);
    assert.ok(document.querySelector('output[aria-live="polite"]'), 'real cold router still announces loading');
    if (!mobile) {
      const splitter = document.querySelector<HTMLElement>('[role="separator"]');
      assert.ok(splitter, 'docked BottomStrip renders a keyboard splitter');
      const min = Number(splitter.getAttribute('aria-valuemin'));
      const now = Number(splitter.getAttribute('aria-valuenow'));
      const max = Number(splitter.getAttribute('aria-valuemax'));
      assert.ok(Number.isFinite(min) && Number.isFinite(now) && Number.isFinite(max), 'splitter range attributes are numeric');
      assert.ok(min <= now && now <= max, `expected ${min} <= ${now} <= ${max}`);
      assert.equal(max, 560, 'aria-valuemax reflects 70% of container height');
      press(splitter, 'ArrowUp');
      assert.equal(Number(splitter.getAttribute('aria-valuenow')), now + 24, 'ArrowUp grows within advertised range');
      press(splitter, 'ArrowDown');
      assert.equal(Number(splitter.getAttribute('aria-valuenow')), now, 'ArrowDown shrinks back within advertised range');
    } else {
      const sheet = document.querySelector<HTMLElement>('[data-mobile-sheet]');
      const handle = sheet?.querySelector<HTMLButtonElement>('button[aria-label]:not([data-panel-close])');
      assert.ok(sheet && handle, 'mobile sheet renders a focusable resize handle button');
      const area = sheet.parentElement;
      assert.ok(area, 'mobile sheet mounts inside a layout area');
      Object.defineProperty(area, 'clientHeight', { value: 600, configurable: true });
      click(handle);
      assert.equal(sheet.style.height, '552px', 'activating mobile resize handle expands sheet to 92% of host area');
      click(handle);
      assert.equal(sheet.style.height, '360px', 'activating mobile resize handle again restores default snap height');
    }
    const close = [...document.querySelectorAll('button')].filter(button => /^Close( |$)/.test(button.getAttribute('aria-label') ?? ''));
    assert.equal(close.length, 1, 'host header remains the only title/close row from its initial mount');
    assert.deepEqual([...document.querySelectorAll('[data-panel-close]')], close, 'the host Close carries the hook every panel Close carries');
    click(close[0]);
    if (mobile) assert.equal(useViewerStore.getState().rightPanelCollapsed, true);
    else assert.equal(closed, 1);
  });
}
