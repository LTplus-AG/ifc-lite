/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import '@/test/content-fixture.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { installLayout } from '@/test/dom-layout.js';
import { render, click, type, blur, cleanup, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store/index.js';
import type { CompareResult } from '@/store/slices/compareSlice.js';
import type { CompareImpact } from '@/lib/compare/impact.js';
import type { ImpactNavigation } from '@/lib/compare/impact-navigation.js';
import type { SuggestionRow } from '@/lib/compare/suggestions.js';
import { comparisonModels, comparisonResult } from '@/test/saved-comparison-fixture.js';
import { snapshotComparison } from '@/lib/compare/savedComparisons.js';
import type { CompareMatchRow, CompareRow } from './changeRow.js';
import { BcfFromChange } from './BcfFromChange.js';
import { ChangeDetailView } from './ChangeDetailView.js';
import { CompareAnalysisSections } from './CompareAnalysisSections.js';
import { CompareBlacklist } from './CompareBlacklist.js';
import { CompareExportBar } from './CompareExportBar.js';
import { CompareImpactSection } from './CompareImpactSection.js';
import { CompareKeyProperty } from './CompareKeyProperty.js';
import { CompareMatchGroups } from './CompareMatchGroups.js';
import { CompareResultView } from './CompareResultView.js';
import { CompareResultsList } from './CompareResultsList.js';
import { CompareRunControls } from './CompareRunControls.js';
import { CompareSetupControls } from './CompareSetupControls.js';
import { CompareSuggestions } from './CompareSuggestions.js';
import { SavedComparisonLibrary } from './SavedComparisonLibrary.js';

const BANNED_TOKEN_RE = /^(?:text-\[#(?:9ece6a|e0af68|f7768e)\]|max-h-\[42%\]|max-w-\[(?:40%|45%|10rem)\])$/;

function classTokens(element: Element): string[] {
  return (element.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean);
}

function allClassTokens(root: HTMLElement): string[] {
  const tokens: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) tokens.push(...classTokens(el));
  return tokens;
}

function assertNoBannedTokens(root: HTMLElement, context: string): void {
  const hits = allClassTokens(root).filter((token) => BANNED_TOKEN_RE.test(token));
  assert.deepEqual(hits, [], `${context}: unexpected legacy hex or arbitrary classes: ${hits.join(', ')}`);
}

function assertGroupHeaderButton(hdr: HTMLButtonElement, label: string): void {
  const tokens = classTokens(hdr);
  assert.ok(tokens.includes('flex'), `${label}: group header preserves flex`);
  assert.ok(tokens.includes('justify-start'), `${label}: group header uses justify-start`);
  assert.ok(tokens.includes('whitespace-normal'), `${label}: group header overrides whitespace-nowrap`);
  assert.ok(tokens.includes('text-left'), `${label}: group header uses text-left`);
  assert.ok(tokens.includes('[&_svg]:size-3.5'), `${label}: group header uses [&_svg]:size-3.5`);
  assert.ok(tokens.includes('hover:text-foreground'), `${label}: group header overrides hover:text-foreground`);
  assert.equal(tokens.includes('whitespace-nowrap'), false, `${label}: whitespace-nowrap must be overridden`);
  assert.equal(tokens.includes('hover:text-accent-foreground'), false, `${label}: accent-foreground must not leak`);
  const svgs = hdr.querySelectorAll('svg');
  assert.equal(svgs.length, 2, `${label}: group header renders lead Icon and MousePointerClick`);
  assert.ok(classTokens(svgs[1]).includes('size-3!'), `${label}: MousePointerClick keeps size-3!`);
}

function assertRowButton(btn: HTMLButtonElement, selected: boolean, label: string): void {
  const tokens = classTokens(btn);
  assert.ok(tokens.includes('flex'), `${label}: row Button uses flex`);
  assert.ok(tokens.includes('justify-start'), `${label}: row Button uses justify-start`);
  assert.ok(tokens.includes('font-normal'), `${label}: row Button overrides font-normal`);
  assert.ok(tokens.includes('hover:bg-muted'), `${label}: row Button uses hover:bg-muted`);
  assert.ok(tokens.includes('hover:text-foreground'), `${label}: row Button overrides hover:text-foreground`);
  assert.equal(tokens.includes('hover:bg-accent'), false, `${label}: ghost hover:bg-accent must be overridden`);
  assert.equal(tokens.includes('bg-muted'), selected, `${label}: bg-muted strictly tracks selection (${selected})`);
}

const sampleRow: CompareRow = {
  key: '0Wall00000000000000001',
  ifcType: 'IfcWall',
  name: 'Exterior Wall',
  state: 'modified',
  changeKinds: ['data'],
  ref: { modelId: 'm2', localId: 10, globalId: 10 },
};

const secondRow: CompareRow = {
  key: '0Wall00000000000000002',
  ifcType: 'IfcWall',
  name: 'Interior Wall',
  state: 'modified',
  changeKinds: ['geometry'],
  ref: { modelId: 'm2', localId: 11, globalId: 11 },
};

const emptyResult: CompareResult = {
  baseModelId: 'm1',
  headModelId: 'm2',
  baseName: 'Arch v1',
  headName: 'Arch v2',
  scope: 'both',
  geometryUnavailable: false,
  excludedHiddenIds: new Set(),
  diff: {
    scope: 'both',
    excludedTypes: [],
    entries: [],
    byKey: new Map(),
    counts: { added: 1, modified: 2, deleted: 0, unchanged: 5 },
  },
};

const initialStore = useViewerStore.getState();
let restoreLayout: () => void = () => {};

beforeEach(() => { restoreLayout = installLayout(); });
afterEach(() => {
  cleanup();
  restoreLayout();
  restoreLayout = () => {};
  useViewerStore.setState(initialStore, true);
  localStorage.clear();
});

describe('Compare panel UI token & primitive convergence', () => {
  it('converges BcfFromChange created status icon to text-ok', () => {
    const ui = render(
      <BcfFromChange row={sampleRow} detail={null} author="tester@example.invalid" open={false} createdTitle="Wall discrepancy"
        onStart={() => {}} onCancel={() => {}} onSubmit={() => {}} onOpenBcfPanel={() => {}} />,
    );
    const checkIcon = ui.querySelector('svg');
    assert.ok(checkIcon !== null, 'Expected created CheckCircle2 icon');
    assert.ok(classTokens(checkIcon).includes('text-ok'), 'BcfFromChange created icon uses semantic text-ok');
    assertNoBannedTokens(ui, 'BcfFromChange');
  });

  it('converges ChangeDetailView fractions and #8802 delta status roles', () => {
    const ui = render(
      <ChangeDetailView row={sampleRow} detail={{
        geometry: null, dataOnlyGeometric: false,
        data: [
          { category: 'property', group: 'Pset_WallCommon', name: 'FireRating', before: 'EI30', after: 'EI60', kind: 'changed' },
          { category: 'attribute', name: 'Tag', after: 'W-01', kind: 'added' },
          { category: 'attribute', name: 'Description', before: 'Old note', kind: 'removed' },
        ],
      }} />,
    );
    const root = ui.firstElementChild;
    assert.ok(root !== null, 'Expected ChangeDetailView root');
    assert.ok(classTokens(root).includes('max-h-21/50'), 'ChangeDetailView root uses canonical max-h-21/50');
    const tokens = allClassTokens(ui);
    assert.ok(tokens.includes('text-warn'), 'changed FieldDelta uses text-warn');
    assert.ok(tokens.includes('text-ok'), 'added FieldDelta uses text-ok');
    assert.ok(tokens.includes('text-danger'), 'removed FieldDelta uses text-danger');
    assert.ok(tokens.includes('max-w-2/5'), 'FieldDelta group uses max-w-2/5');
    assert.ok(tokens.includes('max-w-9/20'), 'FieldDelta before/after uses max-w-9/20');
    assertNoBannedTokens(ui, 'ChangeDetailView');
  });

  it('converges CompareAnalysisSections collapsible trigger Button with wrapping and toggle', () => {
    const ui = render(<CompareAnalysisSections result={emptyResult} />);
    const trigger = ui.querySelector<HTMLButtonElement>('button[type="button"]');
    assert.ok(trigger !== null, 'Expected CollapsibleTrigger <Button>');
    const tokens = classTokens(trigger);
    assert.ok(tokens.includes('flex'), 'CollapsibleTrigger Button uses flex');
    assert.ok(tokens.includes('justify-start'), 'CollapsibleTrigger Button uses justify-start');
    assert.ok(tokens.includes('whitespace-normal'), 'CollapsibleTrigger Button overrides whitespace-nowrap');
    assert.ok(tokens.includes('text-left'), 'CollapsibleTrigger Button uses text-left');
    assert.ok(tokens.includes('hover:text-foreground'), 'CollapsibleTrigger Button overrides ghost hover text');
    assert.ok(tokens.includes('[&_svg]:size-3.5'), 'CollapsibleTrigger Button uses [&_svg]:size-3.5');
    assert.equal(tokens.includes('whitespace-nowrap'), false, 'whitespace-nowrap must be overridden');
    assert.equal(tokens.includes('hover:text-accent-foreground'), false, 'hover:text-accent-foreground must not leak');
    assert.equal(tokens.includes('[&_svg]:size-4'), false, '[&_svg]:size-4 must be overridden');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'Collapsible starts closed');
    click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'Collapsible toggles open on click');
  });

  it('converges CompareBlacklist chips, clear Button, and preserved max-w-40 select', () => {
    const removed: string[] = [];
    let cleared = 0;
    const ui = render(
      <CompareBlacklist excludedTypes={['IfcOpeningElement']} changedTypeCounts={[{ type: 'IfcWall', count: 3 }]}
        onAdd={() => {}} onRemove={(typeName) => removed.push(typeName)} onClear={() => { cleared++; }} />,
    );
    const select = ui.querySelector('select');
    assert.ok(select !== null, 'Expected preserved native <select> in CompareBlacklist');
    assert.ok(classTokens(select).includes('max-w-40'), 'blacklist select uses canonical max-w-40');
    const removeBtn = ui.querySelector<HTMLButtonElement>('button[aria-label*="Opening" i]');
    assert.ok(removeBtn !== null, 'Expected chip remove <Button> with aria-label');
    const removeTokens = classTokens(removeBtn);
    assert.ok(removeTokens.includes('[&_svg]:size-3'), 'chip remove Button sets [&_svg]:size-3');
    assert.ok(removeTokens.includes('hover:bg-transparent'), 'chip remove Button uses hover:bg-transparent');
    assert.ok(removeTokens.includes('hover:text-foreground'), 'chip remove Button overrides hover:text-foreground');
    click(removeBtn);
    assert.deepEqual(removed, ['IfcOpeningElement'], 'clicking chip remove Button fires onRemove');
    const clearBtn = Array.from(ui.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Clear');
    assert.ok(clearBtn !== undefined, 'Expected Clear <Button>');
    assert.ok(classTokens(clearBtn).includes('text-2xs'), 'Clear Button uses text-2xs');
    assert.ok(classTokens(clearBtn).includes('font-normal'), 'Clear Button overrides font-normal');
    click(clearBtn);
    assert.equal(cleared, 1, 'clicking Clear Button fires onClear');
    assertNoBannedTokens(ui, 'CompareBlacklist');
  });

  it('converges CompareExportBar HiddenFileInput and text-warn status output', async () => {
    useViewerStore.setState({ models: new Map(), compareAcceptedIdentity: [], compareExcludedTypes: [] });
    const ui = render(<CompareExportBar result={emptyResult} reportable={false} />);
    const input = ui.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(input !== null, 'Expected HiddenFileInput in CompareExportBar');
    assert.equal(input.className, 'hidden', 'CompareExportBar uses HiddenFileInput className="hidden"');
    const mapBtn = Array.from(ui.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Export map');
    assert.ok(mapBtn !== undefined, 'Expected Export identity map Button');
    click(mapBtn);
    await waitFor(() => ui.querySelector('output') !== null, 'Expected refusal message output when models are missing');
    const msg = ui.querySelector('output');
    assert.ok(msg !== null, 'Expected refusal message output element');
    assert.ok(classTokens(msg).includes('text-warn'), 'CompareExportBar message uses text-warn');
    assertNoBannedTokens(ui, 'CompareExportBar');
  });

  it('converges CompareImpactSection disabled tooltip Buttons and enabled navigation clicks', () => {
    const selected: string[] = [];
    const opened: string[] = [];
    const impact: CompareImpact = {
      changedElements: 2, unresolvedChanges: 0,
      sources: { clash: 'available', validation: 'unavailable', list: 'stale', bcf: 'unavailable' },
      totals: { clash: 2, validation: 0, list: 0, bcf: 0 }, totalRows: 2, rowsTruncated: false,
      rows: [
        {
          kind: 'clash', clashId: 'cl-disabled', reviewKey: 'rk-disabled', rule: 'Wall-Pipe', status: 'active',
          severity: 'hard', distance: -0.02, elements: [{ globalId: 'G1', side: 'head', ifcType: 'IfcWall' }],
          changed: [{ globalId: 'G1', side: 'head', state: 'modified', changeKinds: ['geometry'], ifcType: 'IfcWall' }],
        },
        {
          kind: 'clash', clashId: 'cl-enabled', reviewKey: 'rk-enabled', rule: 'Beam-Duct', status: 'active',
          severity: 'hard', distance: -0.01, elements: [{ globalId: 'G2', side: 'head', ifcType: 'IfcBeam' }],
          changed: [{ globalId: 'G2', side: 'head', state: 'added', changeKinds: [], ifcType: 'IfcBeam' }],
        },
      ],
    };
    const navigation: ImpactNavigation = {
      canOpen: (r) => r.kind === 'clash' && r.clashId === 'cl-enabled',
      open: (r) => { if (r.kind === 'clash') opened.push(r.clashId); return true; },
      canSelect: (r) => r.kind === 'clash' && r.clashId === 'cl-enabled',
      select: (r, c) => { if (r.kind === 'clash') selected.push(`${r.clashId}:${c.globalId}`); return true; },
    };
    const ui = render(<CompareImpactSection impact={impact} navigation={navigation} />);
    const buttons = Array.from(ui.querySelectorAll('button'));
    assert.equal(buttons.length, 4, 'Expected 2 Open Buttons and 2 ChangedChips Buttons');
    const disabled = buttons.filter((b) => b.disabled);
    assert.equal(disabled.length, 2, 'Expected disabled Open + ChangedChips Buttons for first row');
    for (const btn of disabled) {
      const tokens = classTokens(btn);
      assert.ok(tokens.includes('disabled:pointer-events-auto'), 'disabled Button preserves pointer-events for tooltip');
      assert.ok(tokens.includes('disabled:cursor-not-allowed'), 'disabled Button keeps cursor-not-allowed');
      assert.ok(tokens.includes('disabled:opacity-60'), 'disabled Button keeps opacity-60');
      assert.ok((btn.getAttribute('title') ?? '').length > 0, 'disabled Button preserves title attribute');
    }
    const enabled = buttons.filter((b) => !b.disabled);
    assert.equal(enabled.length, 2, 'Expected enabled Open + ChangedChips Buttons for second row');
    click(enabled[0]);
    click(enabled[1]);
    assert.deepEqual(opened, ['cl-enabled'], 'enabled Open Button calls navigation.open');
    assert.deepEqual(selected, ['cl-enabled:G2'], 'enabled ChangedChips Button calls navigation.select');
  });

  it('converges CompareKeyProperty shared Input and text-warn validation/duplicate notes', () => {
    const committed: Array<string | undefined> = [];
    const ui = render(
      <CompareKeyProperty keyProperty={undefined} onKeyProperty={(v) => committed.push(v)}
        duplicateInfo={{ count: 2, shown: ['A1', 'A2'], truncated: false }} />,
    );
    const input = ui.querySelector<HTMLInputElement>('input[type="text"]');
    assert.ok(input !== null, 'Expected CompareKeyProperty <Input>');
    const tokens = classTokens(input);
    assert.ok(tokens.includes('h-auto'), 'CompareKeyProperty Input overrides h-auto');
    assert.ok(tokens.includes('w-auto'), 'CompareKeyProperty Input overrides w-auto');
    assert.ok(tokens.includes('flex-1'), 'CompareKeyProperty Input keeps flex-1');
    assert.ok(tokens.includes('border-border'), 'CompareKeyProperty Input keeps border-border');
    assert.ok(tokens.includes('shadow-none'), 'CompareKeyProperty Input clears shadow-none');
    const dupNote = ui.querySelector('p');
    assert.ok(dupNote !== null, 'Expected duplicate key warning paragraph');
    assert.ok(classTokens(dupNote).includes('text-warn'), 'duplicate warning uses text-warn');
    type(input, 'Pset_Wall.');
    const invalidNote = ui.querySelector('p');
    assert.ok(invalidNote !== null, 'Expected invalid scheme warning paragraph');
    assert.ok(classTokens(invalidNote).includes('text-warn'), 'invalid warning uses text-warn');
    type(input, 'Tag');
    blur(input);
    assert.deepEqual(committed, ['Tag'], 'valid authored key commits via shared <Input>');
    assertNoBannedTokens(ui, 'CompareKeyProperty');
  });

  it('converges CompareMatchGroups wrapping header Button and selected/unselected row Buttons', () => {
    const matchRows: CompareMatchRow[] = [
      { key: 'match:1', kind: 'renamed', retiring: true, ifcType: 'IfcWall', name: 'Wall A', baseCount: 1, headCount: 1, refs: [{ modelId: 'm2', localId: 2, globalId: 2 }] },
      { key: 'match:2', kind: 'moved', retiring: true, ifcType: 'IfcWall', name: 'Wall B', baseCount: 1, headCount: 1, refs: [{ modelId: 'm2', localId: 3, globalId: 3 }] },
    ];
    let groupClicks = 0;
    const rowClicks: string[] = [];
    const ui = render(
      <CompareMatchGroups rows={matchRows} selectedKey="match:1"
        onFocus={(r) => rowClicks.push(r.key)} onFocusGroup={(rows) => { groupClicks = rows.length; }} />,
    );
    const hdr = ui.querySelector<HTMLButtonElement>('button.group');
    assert.ok(hdr !== null, 'Expected CompareMatchGroups header Button');
    assertGroupHeaderButton(hdr, 'CompareMatchGroups');
    click(hdr);
    assert.equal(groupClicks, 2, 'CompareMatchGroups header fires onFocusGroup');
    const rows = Array.from(ui.querySelectorAll<HTMLButtonElement>('button[type="button"]')).filter((b) => classTokens(b).includes('text-left') && !b.classList.contains('group'));
    assert.equal(rows.length, 2, 'Expected 2 MatchGroup row Buttons');
    assertRowButton(rows[0], true, 'CompareMatchGroups selected row');
    assertRowButton(rows[1], false, 'CompareMatchGroups unselected row');
    click(rows[1]);
    assert.deepEqual(rowClicks, ['match:2'], 'CompareMatchGroups row click fires onFocus');
  });

  it('converges CompareResultsList wrapping header Button and selected/unselected row Buttons', () => {
    const groupClicks: string[] = [];
    const rowClicks: string[] = [];
    const ui = render(
      <CompareResultsList result={emptyResult} groups={new Map([['modified', { rows: [sampleRow, secondRow] }]])}
        counts={emptyResult.diff.counts} split={null} matchRows={[]} selectedKey={sampleRow.key}
        onFocus={(r) => rowClicks.push(r.key)} onFocusGroup={(st) => groupClicks.push(st)}
        onFocusMatch={() => {}} onFocusMatchGroup={() => {}} suggestions={[]} suggestionDecisions={{ accepted: [], rejected: new Set() }}
        onFocusSuggestion={() => {}} onFocusSuggestionGroup={() => {}} onAcceptSuggestion={() => {}} onRejectSuggestion={() => {}} />,
    );
    const hdr = ui.querySelector<HTMLButtonElement>('button.group');
    assert.ok(hdr !== null, 'Expected CompareResultsList header Button');
    assertGroupHeaderButton(hdr, 'CompareResultsList');
    click(hdr);
    assert.deepEqual(groupClicks, ['modified'], 'CompareResultsList header fires onFocusGroup');
    const rows = Array.from(ui.querySelectorAll<HTMLButtonElement>('button[type="button"]')).filter((b) => classTokens(b).includes('text-left') && !b.classList.contains('group'));
    assert.equal(rows.length, 2, 'Expected 2 CompareResultsList row Buttons');
    assertRowButton(rows[0], true, 'CompareResultsList selected row');
    assertRowButton(rows[1], false, 'CompareResultsList unselected row');
    click(rows[1]);
    assert.deepEqual(rowClicks, [secondRow.key], 'CompareResultsList row click fires onFocus');
  });

  it('converges CompareSuggestions wrapping header, row Buttons, and preserved max-w-9/20 candidate selects', () => {
    const suggestions: SuggestionRow[] = [
      {
        key: 'suggest:1', kind: 'ambiguous', evidence: 'footprint 0.90', ifcType: 'IfcDoor', name: 'Door candidate', crossClass: false,
        refs: [{ modelId: 'm1', localId: 3, globalId: 3 }],
        bases: [{ key: 'D1', name: 'Door 1', ifcType: 'IfcDoor', ref: { modelId: 'm1', localId: 3, globalId: 3 } },
          { key: 'D2', name: 'Door 2', ifcType: 'IfcDoor', ref: { modelId: 'm1', localId: 4, globalId: 4 } }],
        heads: [{ key: 'H1', name: 'Head Door 1', ifcType: 'IfcDoor', ref: { modelId: 'm2', localId: 5, globalId: 5 } }],
      },
      {
        key: 'suggest:2', kind: 'successor', evidence: 'footprint 0.85', ifcType: 'IfcDoor', name: 'Door other', crossClass: false,
        refs: [{ modelId: 'm1', localId: 6, globalId: 6 }],
        bases: [{ key: 'D3', name: 'Door 3', ifcType: 'IfcDoor', ref: { modelId: 'm1', localId: 6, globalId: 6 } }],
        heads: [{ key: 'H2', name: 'Head Door 2', ifcType: 'IfcDoor', ref: { modelId: 'm2', localId: 7, globalId: 7 } }],
      },
    ];
    let groupCount = 0;
    const clicked: string[] = [];
    const ui = render(
      <CompareSuggestions rows={suggestions} selectedKey="suggest:1" decisions={{ accepted: [], rejected: new Set() }}
        onFocus={(r) => clicked.push(r.key)} onFocusGroup={(rows) => { groupCount = rows.length; }}
        onAccept={() => {}} onReject={() => {}} />,
    );
    const hdr = ui.querySelector<HTMLButtonElement>('button.group');
    assert.ok(hdr !== null, 'Expected CompareSuggestions header Button');
    assertGroupHeaderButton(hdr, 'CompareSuggestions');
    click(hdr);
    assert.equal(groupCount, 2, 'CompareSuggestions header fires onFocusGroup');
    const rowBtns = Array.from(ui.querySelectorAll<HTMLButtonElement>('button[type="button"]')).filter((b) => classTokens(b).includes('text-left') && !b.classList.contains('group'));
    assert.equal(rowBtns.length, 2, 'Expected 2 suggestion row Buttons');
    assertRowButton(rowBtns[0], false, 'CompareSuggestions wrapper carries selected bg-muted, not button');
    assert.ok(classTokens(rowBtns[0].parentElement!).includes('bg-muted'), 'selected suggestion wrapper carries bg-muted');
    assert.equal(classTokens(rowBtns[1].parentElement!).includes('bg-muted'), false, 'unselected suggestion wrapper omits bg-muted');
    click(rowBtns[1]);
    assert.deepEqual(clicked, ['suggest:2'], 'CompareSuggestions row click fires onFocus');
    const selects = ui.querySelectorAll('select');
    assert.equal(selects.length, 2, 'Expected preserved 2 candidate <select> elements');
    for (const sel of selects) assert.ok(classTokens(sel).includes('max-w-9/20'), 'candidate <select> uses max-w-9/20');
    assertNoBannedTokens(ui, 'CompareSuggestions');
  });

  it('converges CompareResultView CountBadge focus/wrap overrides, reset Button, and preserved kind select', () => {
    const nextFilters: Array<string | null> = [];
    const ui = render(
      <CompareResultView result={emptyResult} filter={{ category: 'modified', kind: 'data' }}
        onFilter={(next) => nextFilters.push(next.category)} split={null} matchedElements={1}
        exportBar={<div />} list={<div />} detail={<div />} />,
    );
    assert.ok(ui.querySelector('select') !== null, 'Expected preserved kind <select> in CompareResultView');
    const badge = ui.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    assert.ok(badge !== null, 'Expected pressed CountBadge <Button>');
    const badgeTokens = classTokens(badge);
    assert.ok(badgeTokens.includes('whitespace-normal'), 'CountBadge overrides whitespace-nowrap');
    assert.ok(badgeTokens.includes('font-normal'), 'CountBadge overrides font-normal');
    assert.ok(badgeTokens.includes('focus-visible:outline-solid'), 'CountBadge overrides outline-none with outline-solid');
    assert.ok(badgeTokens.includes('focus-visible:outline-1'), 'CountBadge sets focus-visible:outline-1');
    assert.ok(badgeTokens.includes('focus-visible:outline-primary'), 'CountBadge sets focus-visible:outline-primary');
    assert.ok(badgeTokens.includes('focus-visible:ring-0'), 'CountBadge clears default focus-visible:ring-1');
    assert.equal(badgeTokens.includes('focus-visible:outline-none'), false, 'focus-visible:outline-none must be overridden');
    const resetBtn = Array.from(ui.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Show all results');
    assert.ok(resetBtn !== undefined, 'Expected filter Reset <Button>');
    assert.ok(classTokens(resetBtn).includes('font-normal'), 'Reset Button preserves font-normal');
    assert.ok(classTokens(resetBtn).includes('hover:bg-muted'), 'Reset Button uses hover:bg-muted');
    assert.ok(classTokens(resetBtn).includes('hover:text-foreground'), 'Reset Button overrides hover:text-foreground');
    click(badge);
    click(resetBtn);
    assert.deepEqual(nextFilters, [null, null], 'CountBadge and Reset Button update filter cleanly');
  });

  it('converges CompareRunControls Checkboxes, text-warn notice, and preserved model selects', () => {
    let unchanged: boolean | undefined;
    let matchContent: boolean | undefined;
    const ui = render(
      <CompareRunControls models={[{ id: 'm1', name: 'A.ifc' }, { id: 'm2', name: 'B.ifc' }]}
        baseModelId="m1" headModelId="m2" onBaseModelId={() => {}} onHeadModelId={() => {}} scope="both" onScope={() => {}}
        showUnchanged={false} onShowUnchanged={(v) => { unchanged = v; }}
        matchByContent={true} onMatchByContent={(v) => { matchContent = v; }}
        keyProperty={undefined} onKeyProperty={() => {}} duplicateInfo={null} canRun={true} running={false}
        onRun={() => {}} onCancel={() => {}} geometryUnavailable={true} placementOnlyGeometry={false}
        excludedTypes={[]} changedTypeCounts={[]} onAddExcludedType={() => {}} onRemoveExcludedType={() => {}} onClearExcludedTypes={() => {}} />,
    );
    assert.equal(ui.querySelectorAll('select').length, 2, 'Expected preserved base/head <select> elements');
    const checks = ui.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    assert.equal(checks.length, 2, 'Expected two shared <Checkbox> controls');
    for (const cb of checks) {
      assert.ok(classTokens(cb).includes('border-input'), 'Checkbox carries border-input');
      assert.ok(classTokens(cb).includes('accent-primary'), 'Checkbox carries accent-primary');
    }
    assert.equal(classTokens(checks[1]).includes('mt-0.5'), false, 'matchByContent 16px Checkbox drops mt-0.5 offset');
    act(() => { checks[0].click(); });
    act(() => { checks[1].click(); });
    assert.equal(unchanged, true, 'showUnchanged Checkbox toggles onCheckedChange');
    assert.equal(matchContent, false, 'matchByContent Checkbox toggles onCheckedChange');
    assert.ok(Array.from(ui.querySelectorAll('p')).some((p) => classTokens(p).includes('text-warn')), 'geometry warning uses text-warn');
    assertNoBannedTokens(ui, 'CompareRunControls');
  });

  it('converges CompareSetupControls hidden recipe upload input to HiddenFileInput', () => {
    const ui = render(<CompareSetupControls />);
    const fileInput = ui.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(fileInput !== null, 'Expected HiddenFileInput in CompareSetupControls');
    assert.equal(fileInput.className, 'hidden', 'CompareSetupControls uses HiddenFileInput className="hidden"');
    assert.equal(fileInput.accept, '.comparison.json,application/json', 'CompareSetupControls preserves accept filter');
  });

  it('converges SavedComparisonLibrary name and rename Inputs while preserving picker select', () => {
    const dummySaved = snapshotComparison(comparisonResult('A', 'B'), comparisonModels(), 'Saved 1');
    useViewerStore.setState({
      savedComparisons: [dummySaved],
      savedComparisonsStorage: { phase: 'ready', recovered: false, items: { [dummySaved.id]: 'saved' } },
      models: new Map(),
      mutationVersion: 0,
    });
    const ui = render(<SavedComparisonLibrary result={emptyResult} running={false} />);
    const select = ui.querySelector<HTMLSelectElement>('select');
    assert.ok(select !== null, 'Expected preserved saved-comparisons <select>');
    const inputs = ui.querySelectorAll<HTMLInputElement>('input:not([type="file"])');
    assert.equal(inputs.length, 1, 'Expected shared <Input> for saved comparison name');
    for (const inp of inputs) {
      const tokens = classTokens(inp);
      assert.ok(tokens.includes('h-auto'), 'SavedComparisonLibrary Input overrides h-auto');
      assert.ok(tokens.includes('w-auto'), 'SavedComparisonLibrary Input overrides w-auto');
      assert.ok(tokens.includes('flex-1'), 'SavedComparisonLibrary Input preserves flex-1');
      assert.ok(tokens.includes('border-border'), 'SavedComparisonLibrary Input uses border-border');
      assert.ok(tokens.includes('shadow-none'), 'SavedComparisonLibrary Input clears shadow-none');
    }
    act(() => { select.value = dummySaved.id; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
    const renameInput = ui.querySelector<HTMLInputElement>('input[aria-label*="Rename" i]');
    assert.ok(renameInput !== null, 'Expected rename <Input> when saved comparison is selected');
    assert.ok(classTokens(renameInput).includes('shadow-none'), 'rename Input clears shadow-none');
    assert.ok(classTokens(renameInput).includes('w-auto'), 'rename Input overrides w-auto');
  });
});
