/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Once a clash run has results, the panel must give the list the height: the
 * setup, quality gates, sort/filter/export and exclusions fold into one strip
 * of toggles (closed by default) instead of stacking above the list, and each
 * one is still a single click away.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { Clash, ClashResult } from '@ifc-lite/clash';
import { typeAnyExclusion } from '@/lib/clash/exclusions';
import { useQualityGatePreferences } from '@/lib/clash/quality-gate-preferences';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { CLASH_TOUR } from '@/lib/tours/tours/clash';
import { createClashSlice } from '@/store/slices/clashSlice';
import { captureUiSnapshot, restoreUiSnapshot } from '@/lib/tours/snapshot';
import { ClashPanel } from './ClashPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 600, configurable: true });
// The header measures its own width to decide how many actions fit inline; give it room.
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
  get(this: HTMLElement) { return this.hasAttribute('data-panel-header') ? 4000 : 800; },
  configurable: true,
});
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600, configurable: true });

const initial = useViewerStore.getState();

function clash(id: string, tag: string): Clash {
  return {
    id,
    a: { key: `${id}-a`, ref: 1, model: 'm', tag },
    b: { key: `${id}-b`, ref: 2, model: 'm', tag: 'IfcColumn' },
    rule: 'hard-clash',
    status: 'hard',
    distance: -0.05,
    point: [0, 0, 0],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    severity: 'major',
  };
}

const CLASHES = [clash('c1', 'IfcWall'), clash('c2', 'IfcBeam'), clash('c3', 'IfcSlab')];
const RESULT: ClashResult = {
  clashes: CLASHES,
  summary: { total: 3, byRule: { 'hard-clash': 3 }, byTypePair: {}, bySeverity: { critical: 0, major: 3, minor: 0, info: 0 } },
  rulesRun: [{ id: 'rule-0', name: 'Rule 0', a: 'IfcWall', b: 'IfcSlab', mode: 'hard' }],
  settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
};

afterEach(() => {
  cleanup();
  globalThis.localStorage?.removeItem('ifc-lite:clash:list-only');
  useViewerStore.setState(initial, true);
  useQualityGatePreferences.setState({ draft: null });
});

async function mount(state: Record<string, unknown> = {}) {
  useViewerStore.setState({ clashResult: RESULT, clashGroups: [], clashHideTouching: false, ...state });
  let ui!: HTMLElement;
  await act(async () => { ui = render(<ClashPanel />); });
  return ui;
}

/** What is on screen: closed strip sections stay mounted but `hidden`, so skip those subtrees. */
function text(root: ParentNode): string {
  const copy = (root as Node).cloneNode(true) as Element;
  for (const h of copy.querySelectorAll('[hidden]')) h.remove();
  return copy.textContent?.replace(/\s+/g, ' ') ?? '';
}
const shown = (el: Element) => !el.closest('[hidden]');
const toggle = (root: ParentNode, label: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) => shown(b) && label.test(b.textContent ?? ''));
const button = (root: ParentNode, label: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => shown(b) && label.test(b.textContent ?? ''));

const listOnlyButton = (ui: ParentNode) => ui.querySelector<HTMLButtonElement>('[data-panel-action="clash-list-only"]');
const gateLabel = (ui: ParentNode) => [...ui.querySelectorAll<HTMLInputElement>('input[aria-label]')]
  .find((i) => shown(i) && i.getAttribute('aria-label')?.endsWith('Category name 1'));
/** Type into the first gate label the way a user would, without saving. */
async function typeGateLabel(ui: ParentNode, value: string): Promise<void> {
  const input = gateLabel(ui);
  assert.ok(input, 'setup: the first gate label is editable');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(gateLabel(ui)!.value, value, 'setup: the edit landed in the draft');
}

describe('Clash panel keeps the list roomy once results exist', () => {
  it('stacks none of the setup, gate, filter or export controls above the list by default', async () => {
    const ui = await mount();
    const t = text(ui);
    assert.doesNotMatch(t, /Configure quality gates/);
    assert.doesNotMatch(t, /Hide touching/);
    assert.doesNotMatch(t, /Highlight all/);
    // Booleans only: a failing assert.equal on a DOM node tries to print the whole tree.
    assert.ok(!ui.querySelector('select[aria-label="Sort by"], select[aria-label="Sort"]'), 'sort select is folded');
    assert.ok(!button(ui, /Detect all clashes/), 'setup is folded');
    // The results themselves are on screen.
    assert.match(t, /IfcWall/);
    for (const label of [/Detection/, /Quality gates/, /View and export/]) {
      assert.ok(toggle(ui, label), `a toggle for ${label}`);
      assert.equal(toggle(ui, label)?.getAttribute('aria-expanded'), 'false');
    }
  });

  it('keeps every folded control one click away', async () => {
    const ui = await mount();
    // Check each toggle exists before clicking it, so a missing one is a plain assertion failure.
    for (const label of [/Quality gates/, /View and export/, /Detection/]) assert.ok(toggle(ui, label), `a toggle for ${label}`);
    click(toggle(ui, /Quality gates/)!);
    assert.match(text(ui), /Configure quality gates/);

    click(toggle(ui, /View and export/)!);
    assert.match(text(ui), /Hide touching/);
    assert.ok(button(ui, /Highlight all/));
    assert.ok(button(ui, /Clear/));
    assert.ok(button(ui, /BCF/), 'export stays reachable');
    assert.doesNotMatch(text(ui), /Configure quality gates/, 'one section open at a time');

    click(toggle(ui, /Detection/)!);
    assert.ok(button(ui, /Detect all clashes/));

    click(toggle(ui, /Detection/)!);
    assert.ok(!button(ui, /Detect all clashes/), 'the same toggle closes it again');
  });

  it('keeps an unsaved quality gate edit when another section is opened and closed', async () => {
    const ui = await mount();
    click(toggle(ui, /Quality gates/)!);
    const label = () => gateLabel(ui);
    assert.ok(label(), 'setup: the first gate label is editable');
    await act(async () => {
      const input = label()!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Draft not saved');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(label()!.value, 'Draft not saved', 'setup: the edit landed in the draft');
    click(toggle(ui, /View and export/)!);
    assert.equal(label(), undefined, 'the gates are out of sight while another section is open');
    click(toggle(ui, /Quality gates/)!);
    assert.equal(label()?.value, 'Draft not saved', 'the unsaved edit is still there');
  });

  it('keeps an unsaved quality gate edit through list-only and back', async () => {
    const ui = await mount();
    click(toggle(ui, /Quality gates/)!);
    await typeGateLabel(ui, 'Draft not saved');
    click(listOnlyButton(ui)!);
    assert.equal(gateLabel(ui), undefined, 'setup: list-only folds the gates away');
    click(listOnlyButton(ui)!);
    // The strip remembers the open section across list-only; open it only if it is closed.
    if (toggle(ui, /Quality gates/)!.getAttribute('aria-expanded') !== 'true') click(toggle(ui, /Quality gates/)!);
    assert.equal(gateLabel(ui)?.value, 'Draft not saved', 'the unsaved edit survives list-only');
  });

  it('offers to discard an unsaved gate edit, an invalid one included', async () => {
    const ui = await mount();
    click(toggle(ui, /Quality gates/)!);
    const discard = () => ui.querySelector<HTMLButtonElement>('[data-clash-quality-discard]');
    assert.equal(discard(), null, 'nothing to discard before an edit');
    await typeGateLabel(ui, '');
    assert.match(text(ui), /Save thresholds/, 'setup: the editor is open');
    assert.ok(discard(), 'an edit, even one Save refuses, can be discarded');
    click(discard()!);
    assert.equal(useQualityGatePreferences.getState().draft, null, 'the draft is gone');
    assert.notEqual(gateLabel(ui)?.value, '', 'the editor shows the saved config again');
    assert.equal(discard(), null);
  });

  it('keeps an unsaved edit from the pre-run editor once the first run completes', async () => {
    const ui = await mount({ clashResult: null });
    await typeGateLabel(ui, 'Draft not saved');
    await act(async () => { useViewerStore.setState({ clashResult: RESULT }); });
    if (toggle(ui, /Quality gates/)!.getAttribute('aria-expanded') !== 'true') click(toggle(ui, /Quality gates/)!);
    assert.equal(gateLabel(ui)?.value, 'Draft not saved', 'the edit made before the run is still there');
  });

  it('folds the exclusion list behind a toggle that names how many it hides', async () => {
    const rule = typeAnyExclusion('IfcDoor');
    const ui = await mount({ clashExclusions: [rule] });
    assert.doesNotMatch(text(ui), /IfcDoor/, 'the rule list is folded');
    const excluded = toggle(ui, /Excluded/);
    assert.ok(excluded);
    click(excluded!);
    assert.match(text(ui), /IfcDoor/, 'the rule is listed once opened');
    assert.ok(button(ui, /Clear all/));
  });

  it('keeps the setup open before the first run', async () => {
    const ui = await mount({ clashResult: null });
    assert.ok(button(ui, /Detect all clashes/));
    assert.ok(!ui.querySelector('[data-clash-section-strip]'), 'no strip before the first run');
  });

  it('shows the quality gates and saved exclusions with the setup before the first run', async () => {
    const rule = typeAnyExclusion('IfcDoor');
    const ui = await mount({ clashResult: null, clashExclusions: [rule] });
    assert.match(text(ui), /Configure quality gates/, 'gates are editable before a run');
    assert.match(text(ui), /IfcDoor/, 'the saved exclusion is listed before a run');
    const box = ui.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label*="IfcDoor"]');
    assert.ok(box, 'the exclusion has its enable checkbox');
    assert.equal(box!.checked, true);
    click(box!);
    const saved = useViewerStore.getState().clashExclusions.find((r) => r.id === rule.id);
    assert.equal(saved?.enabled, false, 'the exclusion can be disabled before the first run');
  });

  it('names an unevaluated gate on the folded quality toggle, not just the best score', async () => {
    const raw: ClashResult = {
      ...RESULT,
      clashes: [],
      rulesRun: [
        { id: 'rule-0', name: 'Rule 0', a: 'IfcWall', b: 'IfcSlab', mode: 'hard' },
        { id: 'rule-1', name: 'Rule 1', a: 'IfcDuct', b: 'IfcBeam', mode: 'hard' },
      ],
      ruleCoverage: [{
        rule: 'rule-0', matchedA: 1, matchedB: 1,
        matchedElements: [{ model: 'm', key: 'w', ref: 5 }, { model: 'm', key: 's', ref: 6 }],
      }],
    };
    const ui = await mount({ clashRawResult: raw });
    const gates = toggle(ui, /Quality gates/);
    assert.ok(gates);
    assert.match(text(gates!), /100(\.0)?%/, 'the evaluated gate is scored');
    assert.match(text(gates!), /Coverage unavailable/, 'the other gate is not hidden behind 100%');
  });

  it('moves the solid status line behind the view toggle', async () => {
    const ui = await mount({ clashSelectedId: 'c1', clashSolidStatus: 'solid', clashSolidVolumeM3: 0.5 });
    const status = () => [...ui.querySelectorAll('[data-testid="clash-solid-status"]')].some(shown);
    assert.ok(!status(), 'folded by default');
    click(toggle(ui, /View and export/)!);
    assert.ok(status(), 'shown once the section is open');
  });
});

describe('Clash panel list-only mode', () => {
  const stored = () => globalThis.localStorage?.getItem('ifc-lite:clash:list-only');

  it('collapses the summary, toolbar and strip to one line and keeps the list', async () => {
    const ui = await mount();
    assert.ok(ui.querySelector('[data-clash-section-strip]'));
    assert.ok(listOnlyButton(ui), 'a header action for list-only');
    click(listOnlyButton(ui)!);
    assert.ok(!ui.querySelector('[data-clash-section-strip]'), 'strip folded');
    assert.ok(!button(ui, /Group selected/), 'toolbar folded');
    assert.ok(!button(ui, /Pairs/), 'view toggle folded');
    const bar = ui.querySelector('[data-clash-list-only]');
    assert.ok(bar, 'the slim line is shown');
    assert.match(text(bar!), /3 clashes/);
    assert.match(text(bar!), /Pairs/);
    assert.match(text(ui), /IfcWall/, 'the list remains');
    assert.match(text(ui), /IfcSlab/);
  });

  it('expands again and remembers the choice', async () => {
    let ui = await mount();
    click(listOnlyButton(ui)!);
    assert.equal(stored(), '1');
    cleanup();
    ui = await mount();
    assert.ok(ui.querySelector('[data-clash-list-only]'), 'a fresh mount starts collapsed');
    assert.ok(!ui.querySelector('[data-clash-section-strip]'));
    click(button(ui, /Show summary and filters/)!);
    assert.ok(!ui.querySelector('[data-clash-list-only]'));
    assert.ok(ui.querySelector('[data-clash-section-strip]'), 'strip is back');
    assert.ok(button(ui, /Group selected/), 'toolbar is back');
    assert.equal(stored(), '0');
  });

  it('names an empty status filter instead of showing nothing', async () => {
    const ui = await mount({ clashStatusFilter: new Set() });
    click(listOnlyButton(ui)!);
    assert.match(text(ui.querySelector('[data-clash-list-only]')!), /No statuses selected/);
  });

  it('names how many findings an exclusion hides, since list-only folds the Excluded section', async () => {
    const ui = await mount({ clashExclusions: [typeAnyExclusion('IfcWall')], clashSuppressedCount: 1 });
    click(listOnlyButton(ui)!);
    assert.match(text(ui.querySelector('[data-clash-list-only]')!), /1 excluded/);
  });

  it('keeps the excluded count out of the part of the line a narrow panel truncates', async () => {
    const ui = await mount({
      clashExclusions: [typeAnyExclusion('IfcWall')], clashSuppressedCount: 1,
      clashHideTouching: true, clashStatusFilter: new Set(['open']),
    });
    click(listOnlyButton(ui)!);
    const bar = ui.querySelector('[data-clash-list-only]')!;
    const truncating = [...bar.querySelectorAll('.truncate')];
    assert.ok(truncating.length > 0, 'the counts still truncate');
    assert.ok(truncating.every((el) => !/excluded/.test(el.textContent ?? '')), 'the count is not in a truncating span');
    const own = bar.querySelector('[data-clash-list-only-excluded]');
    assert.match(own?.textContent ?? '', /1 excluded/);
    assert.match(own?.className ?? '', /shrink-0/, 'and it does not shrink');
  });

  it('reads the saved choice when the store is created, as on a reload', () => {
    const fresh = () => createClashSlice(() => {}, () => ({}) as never, {} as never).clashListOnly;
    globalThis.localStorage.setItem('ifc-lite:clash:list-only', '1');
    assert.equal(fresh(), true);
    globalThis.localStorage.setItem('ifc-lite:clash:list-only', '0');
    assert.equal(fresh(), false);
  });

  it('says how many findings a filter leaves, like the regular summary', async () => {
    const touching: Clash = { ...clash('c3', 'IfcSlab'), status: 'touch', distance: 0 };
    const ui = await mount({ clashHideTouching: true, clashResult: { ...RESULT, clashes: [CLASHES[0], CLASHES[1], touching] } });
    assert.match(text(ui), /3 clashes · 2 shown/, 'setup: the regular summary names the shown count');
    click(listOnlyButton(ui)!);
    assert.match(text(ui.querySelector('[data-clash-list-only]')!), /3 clashes · 2 shown/);
  });

  it('never lets the counts or the expand button push the active filters out of a narrow line', async () => {
    const ui = await mount({ clashHideTouching: true, clashStatusFilter: new Set(['open']) });
    click(listOnlyButton(ui)!);
    const bar = ui.querySelector('[data-clash-list-only]')!;
    assert.match(bar.className, /flex-wrap/, 'the line wraps instead of cutting');
    const chips = [...bar.querySelectorAll('[data-clash-list-only-filter]')];
    assert.ok(chips.some((el) => /Hide touching/.test(el.textContent ?? '')), 'Hide touching has its own chip');
    assert.ok(chips.some((el) => /Open/.test(el.textContent ?? '')), 'the status filter has its own chip');
    for (const el of chips) {
      assert.equal(el.closest('.truncate'), null, `"${el.textContent}" is outside any truncating span`);
      assert.match(el.className, /shrink-0/, `"${el.textContent}" does not shrink`);
    }
    const truncating = [...bar.querySelectorAll('.truncate')];
    assert.ok(truncating.every((el) => !/Hide touching|Open/.test(el.textContent ?? '')), 'only the counts truncate');
  });

  it('names the active filters in the slim line', async () => {
    const ui = await mount({ clashHideTouching: true });
    click(listOnlyButton(ui)!);
    assert.match(text(ui.querySelector('[data-clash-list-only]')!), /Hide touching/);
  });
});

describe('Clash tour reaches controls the panel folds', () => {
  const step = (id: string) => CLASH_TOUR.steps.find((st) => st.id === id);

  it('leaves list-only and opens View and export for the focus-mode and BCF steps', async () => {
    for (const id of ['focus-mode', 'bcf-handoff']) {
      useViewerStore.setState({ clashResult: RESULT, clashListOnly: true, clashOpenSection: null });
      await step(id)?.prepare?.(useViewerStore);
      assert.equal(useViewerStore.getState().clashListOnly, false, `${id}: list-only left`);
      assert.equal(useViewerStore.getState().clashOpenSection, 'filters', `${id}: View and export opened`);
    }
  });

  it('does not overwrite the saved list-only choice', async () => {
    globalThis.localStorage.setItem('ifc-lite:clash:list-only', '1');
    useViewerStore.setState({ clashResult: RESULT, clashListOnly: true, clashOpenSection: null });
    await step('read-summary')?.prepare?.(useViewerStore);
    await step('focus-mode')?.prepare?.(useViewerStore);
    assert.equal(useViewerStore.getState().clashListOnly, false, 'the tour still reveals the controls');
    assert.equal(globalThis.localStorage.getItem('ifc-lite:clash:list-only'), '1', 'the next visit opens list-only again');
  });

  it('puts list-only back when the tour ends', async () => {
    globalThis.localStorage.setItem('ifc-lite:clash:list-only', '1');
    useViewerStore.setState({ clashResult: RESULT, clashListOnly: true, clashOpenSection: null });
    const snapshot = captureUiSnapshot(useViewerStore);
    await step('read-summary')?.prepare?.(useViewerStore);
    assert.equal(useViewerStore.getState().clashListOnly, false);
    restoreUiSnapshot(useViewerStore, snapshot);
    assert.equal(useViewerStore.getState().clashListOnly, true, 'reopening the panel this session shows list-only again');
    assert.equal(globalThis.localStorage.getItem('ifc-lite:clash:list-only'), '1');
  });

  it('keeps a list-only choice the user made during the tour', async () => {
    globalThis.localStorage.setItem('ifc-lite:clash:list-only', '0');
    useViewerStore.setState({ clashResult: RESULT, clashListOnly: false, clashOpenSection: null });
    const snapshot = captureUiSnapshot(useViewerStore);
    await step('read-summary')?.prepare?.(useViewerStore);
    useViewerStore.getState().setClashListOnly(true);
    await step('focus-mode')?.prepare?.(useViewerStore);
    assert.equal(useViewerStore.getState().clashListOnly, false, 'a later step temporarily opens the controls');
    restoreUiSnapshot(useViewerStore, snapshot);
    assert.equal(useViewerStore.getState().clashListOnly, true, 'the live value matches the choice');
    assert.equal(globalThis.localStorage.getItem('ifc-lite:clash:list-only'), '1', 'and the saved preference agrees');
  });

  it('keeps a session list-only choice when storage rejects the write (#13340)', async (t) => {
    const key = 'ifc-lite:clash:list-only';
    localStorage.setItem(key, '0');
    useViewerStore.setState({ clashResult: RESULT, clashListOnly: false, clashOpenSection: null });
    const snapshot = captureUiSnapshot(useViewerStore);
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
    const blocked = t.mock.fn(() => {
      throw new Error('Storage unavailable');
    });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: blocked } });
    try {
      useViewerStore.getState().setClashListOnly(true);
      assert.equal(blocked.mock.callCount(), 1);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', original);
    }
    await step('focus-mode')?.prepare?.(useViewerStore);
    assert.equal(useViewerStore.getState().clashListOnly, false);
    restoreUiSnapshot(useViewerStore, snapshot);
    assert.equal(useViewerStore.getState().clashListOnly, true);
    assert.equal(localStorage.getItem(key), '0', 'tour restoration does not write the preference');
  });

  it('puts the open section back when the tour ends', async () => {
    useViewerStore.setState({ clashResult: RESULT, clashListOnly: false, clashOpenSection: null });
    const snapshot = captureUiSnapshot(useViewerStore);
    await step('focus-mode')?.prepare?.(useViewerStore);
    assert.notEqual(useViewerStore.getState().clashOpenSection, null, 'the step opens the section its anchor is in');
    restoreUiSnapshot(useViewerStore, snapshot);
    assert.equal(useViewerStore.getState().clashOpenSection, null, 'the list gets its height back');
  });

  it('leaves list-only for the summary step, and opens Detection for a re-run', async () => {
    useViewerStore.setState({ clashResult: RESULT, clashListOnly: true, clashOpenSection: null });
    await step('read-summary')?.prepare?.(useViewerStore);
    assert.equal(useViewerStore.getState().clashListOnly, false);
    await step('run-detection')?.prepare?.(useViewerStore);
    assert.equal(useViewerStore.getState().clashOpenSection, 'detection');
  });
});
