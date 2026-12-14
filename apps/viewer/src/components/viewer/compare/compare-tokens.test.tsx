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
import { CompareResultView } from './CompareResultView.js';
import { CompareResultsList } from './CompareResultsList.js';
import { CompareRunControls } from './CompareRunControls.js';
import { CompareSetupControls } from './CompareSetupControls.js';
import { SavedComparisonLibrary } from './SavedComparisonLibrary.js';

const BANNED_TOKEN_RE = /^(?:text-\[#(?:9ece6a|e0af68|f7768e)\]|max-h-\[42%\]|max-w-\[(?:40%|45%|10rem)\])$/;

function classTokens(element: Element): string[] {
  return (element.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean);
}

function allClassTokens(root: HTMLElement): string[] {
  const tokens: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    tokens.push(...classTokens(el));
  }
  return tokens;
}

function assertNoBannedTokens(root: HTMLElement, context: string): void {
  const hits = allClassTokens(root).filter((token) => BANNED_TOKEN_RE.test(token));
  assert.deepEqual(hits, [], `${context}: unexpected legacy hex or arbitrary classes: ${hits.join(', ')}`);
}

const sampleRow: CompareRow = {
  key: '0Wall00000000000000001',
  ifcType: 'IfcWall',
  name: 'Exterior Wall',
  state: 'modified',
  changeKinds: ['data'],
  ref: { modelId: 'm2', localId: 10, globalId: 10 },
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

beforeEach(() => {
  restoreLayout = installLayout();
});

afterEach(() => {
  cleanup();
  restoreLayout();
  restoreLayout = () => {};
  useViewerStore.setState(initialStore, true);
  localStorage.clear();
});

describe('Compare panel UI token & primitive convergence', () => {
  it('converges BcfFromChange, ChangeDetailView, CompareAnalysisSections, CompareBlacklist, CompareExportBar, CompareImpactSection, and CompareKeyProperty', async () => {
    const bcfUi = render(
      <BcfFromChange
        row={sampleRow}
        detail={null}
        author="tester@example.invalid"
        open={false}
        createdTitle="Wall discrepancy"
        onStart={() => {}}
        onCancel={() => {}}
        onSubmit={() => {}}
        onOpenBcfPanel={() => {}}
      />,
    );
    const checkIcon = bcfUi.querySelector('svg');
    assert.ok(checkIcon !== null, 'Expected created CheckCircle2 icon');
    assert.ok(classTokens(checkIcon).includes('text-ok'), 'BcfFromChange created icon uses semantic text-ok');
    assertNoBannedTokens(bcfUi, 'BcfFromChange');

    const detailUi = render(
      <ChangeDetailView
        row={sampleRow}
        detail={{
          geometry: null,
          dataOnlyGeometric: false,
          data: [
            { category: 'property', group: 'Pset_WallCommon', name: 'FireRating', before: 'EI30', after: 'EI60', kind: 'changed' },
            { category: 'attribute', name: 'Tag', after: 'W-01', kind: 'added' },
            { category: 'attribute', name: 'Description', before: 'Old note', kind: 'removed' },
          ],
        }}
      />,
    );
    const detailRoot = detailUi.firstElementChild;
    assert.ok(detailRoot !== null, 'Expected ChangeDetailView root');
    assert.ok(classTokens(detailRoot).includes('max-h-21/50'), 'ChangeDetailView root uses canonical max-h-21/50');
    const detailHtmlTokens = allClassTokens(detailUi);
    assert.ok(detailHtmlTokens.includes('text-warn'), 'changed FieldDelta uses text-warn');
    assert.ok(detailHtmlTokens.includes('text-ok'), 'added FieldDelta uses text-ok');
    assert.ok(detailHtmlTokens.includes('text-danger'), 'removed FieldDelta uses text-danger');
    assert.ok(detailHtmlTokens.includes('max-w-2/5'), 'FieldDelta group uses max-w-2/5');
    assert.ok(detailHtmlTokens.includes('max-w-9/20'), 'FieldDelta before/after uses max-w-9/20');
    assertNoBannedTokens(detailUi, 'ChangeDetailView');

    const sectionsUi = render(<CompareAnalysisSections result={emptyResult} />);
    const triggerBtn = sectionsUi.querySelector<HTMLButtonElement>('button[type="button"]');
    assert.ok(triggerBtn !== null, 'Expected CollapsibleTrigger <Button>');
    const triggerTokens = classTokens(triggerBtn);
    assert.ok(triggerTokens.includes('flex'), 'CollapsibleTrigger Button uses flex');
    assert.ok(triggerTokens.includes('justify-start'), 'CollapsibleTrigger Button uses justify-start');
    assert.ok(triggerTokens.includes('hover:text-foreground'), 'CollapsibleTrigger Button overrides ghost hover text');
    assert.ok(triggerTokens.includes('[&_svg]:size-3.5'), 'CollapsibleTrigger Button uses [&_svg]:size-3.5');
    assert.equal(triggerTokens.includes('hover:text-accent-foreground'), false, 'hover:text-accent-foreground must not leak');
    assert.equal(triggerTokens.includes('[&_svg]:size-4'), false, '[&_svg]:size-4 must be overridden');
    assert.equal(triggerBtn.getAttribute('aria-expanded'), 'false', 'Collapsible starts closed');
    click(triggerBtn);
    assert.equal(triggerBtn.getAttribute('aria-expanded'), 'true', 'Collapsible toggles open on click');

    const removedTypes: string[] = [];
    let clearedCount = 0;
    const blacklistUi = render(
      <CompareBlacklist
        excludedTypes={['IfcOpeningElement']}
        changedTypeCounts={[{ type: 'IfcWall', count: 3 }]}
        onAdd={() => {}}
        onRemove={(typeName) => removedTypes.push(typeName)}
        onClear={() => { clearedCount++; }}
      />,
    );
    const blSelect = blacklistUi.querySelector('select');
    assert.ok(blSelect !== null, 'Expected preserved native <select> in CompareBlacklist');
    assert.ok(classTokens(blSelect).includes('max-w-40'), 'blacklist select uses canonical max-w-40');
    const removeChipBtn = blacklistUi.querySelector<HTMLButtonElement>('button[aria-label*="Opening" i]');
    assert.ok(removeChipBtn !== null, 'Expected chip remove <Button> with aria-label');
    const removeTokens = classTokens(removeChipBtn);
    assert.ok(removeTokens.includes('[&_svg]:size-3'), 'chip remove Button sets [&_svg]:size-3');
    assert.ok(removeTokens.includes('hover:bg-transparent'), 'chip remove Button uses hover:bg-transparent');
    assert.ok(removeTokens.includes('hover:text-foreground'), 'chip remove Button overrides hover:text-foreground');
    click(removeChipBtn);
    assert.deepEqual(removedTypes, ['IfcOpeningElement'], 'clicking chip remove Button fires onRemove');
    const clearBtn = Array.from(blacklistUi.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Clear');
    assert.ok(clearBtn !== undefined, 'Expected Clear <Button>');
    assert.ok(classTokens(clearBtn).includes('text-2xs'), 'Clear Button uses text-2xs');
    assert.ok(classTokens(clearBtn).includes('font-normal'), 'Clear Button overrides font-normal');
    click(clearBtn);
    assert.equal(clearedCount, 1, 'clicking Clear Button fires onClear');
    assertNoBannedTokens(blacklistUi, 'CompareBlacklist');

    useViewerStore.setState({ models: new Map(), compareAcceptedIdentity: [], compareExcludedTypes: [] });
    const exportUi = render(<CompareExportBar result={emptyResult} reportable={false} />);
    const importSidecarInput = exportUi.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(importSidecarInput !== null, 'Expected HiddenFileInput in CompareExportBar');
    assert.equal(importSidecarInput.className, 'hidden', 'CompareExportBar uses HiddenFileInput className="hidden"');
    const mapBtn = Array.from(exportUi.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Export map');
    assert.ok(mapBtn !== undefined, 'Expected Export identity map Button');
    click(mapBtn);
    await waitFor(() => exportUi.querySelector('output') !== null, 'Expected refusal message output when models are missing');
    const exportMsg = exportUi.querySelector('output');
    assert.ok(exportMsg !== null, 'Expected refusal message output when models are missing');
    assert.ok(classTokens(exportMsg).includes('text-warn'), 'CompareExportBar message uses text-warn');
    assertNoBannedTokens(exportUi, 'CompareExportBar');

    const impactSelected: string[] = [];
    const impactOpened: string[] = [];
    const impactData: CompareImpact = {
      changedElements: 2,
      unresolvedChanges: 0,
      sources: { clash: 'available', validation: 'unavailable', list: 'stale', bcf: 'unavailable' },
      totals: { clash: 2, validation: 0, list: 0, bcf: 0 },
      totalRows: 2,
      rowsTruncated: false,
      rows: [
        {
          kind: 'clash',
          clashId: 'cl-disabled',
          reviewKey: 'rk-disabled',
          rule: 'Wall-Pipe',
          status: 'active',
          severity: 'hard',
          distance: -0.02,
          elements: [{ globalId: 'G1', side: 'head', ifcType: 'IfcWall' }],
          changed: [{ globalId: 'G1', side: 'head', state: 'modified', changeKinds: ['geometry'], ifcType: 'IfcWall' }],
        },
        {
          kind: 'clash',
          clashId: 'cl-enabled',
          reviewKey: 'rk-enabled',
          rule: 'Beam-Duct',
          status: 'active',
          severity: 'hard',
          distance: -0.01,
          elements: [{ globalId: 'G2', side: 'head', ifcType: 'IfcBeam' }],
          changed: [{ globalId: 'G2', side: 'head', state: 'added', changeKinds: [], ifcType: 'IfcBeam' }],
        },
      ],
    };
    const navigation: ImpactNavigation = {
      canOpen: (r) => r.kind === 'clash' && r.clashId === 'cl-enabled',
      open: (r) => { if (r.kind === 'clash') impactOpened.push(r.clashId); return true; },
      canSelect: (r) => r.kind === 'clash' && r.clashId === 'cl-enabled',
      select: (r, c) => { if (r.kind === 'clash') impactSelected.push(`${r.clashId}:${c.globalId}`); return true; },
    };
    const impactUi = render(<CompareImpactSection impact={impactData} navigation={navigation} />);
    const impactButtons = Array.from(impactUi.querySelectorAll('button'));
    assert.equal(impactButtons.length, 4, 'Expected 2 Open Buttons and 2 ChangedChips Buttons');
    const disabledButtons = impactButtons.filter((b) => b.disabled);
    assert.equal(disabledButtons.length, 2, 'Expected disabled Open + ChangedChips Buttons for first row');
    for (const btn of disabledButtons) {
      const tokens = classTokens(btn);
      assert.ok(tokens.includes('disabled:pointer-events-auto'), 'disabled Button preserves pointer-events for tooltip');
      assert.ok(tokens.includes('disabled:cursor-not-allowed'), 'disabled Button keeps cursor-not-allowed');
      assert.ok(tokens.includes('disabled:opacity-60'), 'disabled Button keeps opacity-60');
      assert.ok((btn.getAttribute('title') ?? '').length > 0, 'disabled Button preserves title attribute');
    }
    const enabledButtons = impactButtons.filter((b) => !b.disabled);
    assert.equal(enabledButtons.length, 2, 'Expected enabled Open + ChangedChips Buttons for second row');
    click(enabledButtons[0]);
    click(enabledButtons[1]);
    assert.deepEqual(impactOpened, ['cl-enabled'], 'enabled Open Button calls navigation.open');
    assert.deepEqual(impactSelected, ['cl-enabled:G2'], 'enabled ChangedChips Button calls navigation.select');

    const committedKeys: Array<string | undefined> = [];
    const keyUi = render(
      <CompareKeyProperty
        keyProperty={undefined}
        onKeyProperty={(v) => committedKeys.push(v)}
        duplicateInfo={{ count: 2, shown: ['A1', 'A2'], truncated: false }}
      />,
    );
    const keyInput = keyUi.querySelector<HTMLInputElement>('input[type="text"]');
    assert.ok(keyInput !== null, 'Expected CompareKeyProperty <Input>');
    const keyInputTokens = classTokens(keyInput);
    assert.ok(keyInputTokens.includes('h-auto'), 'CompareKeyProperty Input overrides h-auto');
    assert.ok(keyInputTokens.includes('w-auto'), 'CompareKeyProperty Input overrides w-auto');
    assert.ok(keyInputTokens.includes('flex-1'), 'CompareKeyProperty Input keeps flex-1');
    assert.ok(keyInputTokens.includes('border-border'), 'CompareKeyProperty Input keeps border-border');
    assert.ok(keyInputTokens.includes('shadow-none'), 'CompareKeyProperty Input clears shadow-none');
    const dupNote = keyUi.querySelector('p');
    assert.ok(dupNote !== null, 'Expected duplicate key warning paragraph');
    assert.ok(classTokens(dupNote).includes('text-warn'), 'duplicate warning uses text-warn');
    type(keyInput, 'Pset_Wall.');
    const invalidNote = keyUi.querySelector('p');
    assert.ok(invalidNote !== null, 'Expected invalid scheme warning paragraph');
    assert.ok(classTokens(invalidNote).includes('text-warn'), 'invalid warning uses text-warn');
    type(keyInput, 'Tag');
    blur(keyInput);
    assert.deepEqual(committedKeys, ['Tag'], 'valid authored key commits via shared <Input>');
    assertNoBannedTokens(keyUi, 'CompareKeyProperty');
  });

  it('converges CompareMatchGroups, CompareResultsList, CompareSuggestions, CompareResultView, CompareRunControls, CompareSetupControls, and SavedComparisonLibrary', () => {
    const matchRows: CompareMatchRow[] = [
      {
        key: 'match:renamed:1',
        kind: 'renamed',
        retiring: true,
        ifcType: 'IfcWall',
        name: 'Renamed Wall',
        baseCount: 1,
        headCount: 1,
        refs: [{ modelId: 'm2', localId: 2, globalId: 2 }],
      },
    ];
    const focusMatchGroupCalls: number[] = [];
    const focusMatchKeys: string[] = [];
    const suggestions: SuggestionRow[] = [
      {
        key: 'suggest:ambiguous:1',
        kind: 'ambiguous',
        evidence: 'footprint 0.90',
        ifcType: 'IfcDoor',
        name: 'Door candidate',
        crossClass: false,
        refs: [{ modelId: 'm1', localId: 3, globalId: 3 }],
        bases: [
          { key: 'D1', name: 'Door 1', ifcType: 'IfcDoor', ref: { modelId: 'm1', localId: 3, globalId: 3 } },
          { key: 'D2', name: 'Door 2', ifcType: 'IfcDoor', ref: { modelId: 'm1', localId: 4, globalId: 4 } },
        ],
        heads: [
          { key: 'H1', name: 'Head Door 1', ifcType: 'IfcDoor', ref: { modelId: 'm2', localId: 5, globalId: 5 } },
        ],
      },
    ];
    const focusGroupStates: string[] = [];
    const focusRowKeys: string[] = [];
    const focusSuggestionGroups: number[] = [];
    const focusSuggestionKeys: string[] = [];

    const resultsUi = render(
      <CompareResultsList
        result={emptyResult}
        groups={new Map([['modified', { rows: [sampleRow] }]])}
        counts={emptyResult.diff.counts}
        split={null}
        matchRows={matchRows}
        selectedKey={sampleRow.key}
        onFocus={(r) => focusRowKeys.push(r.key)}
        onFocusGroup={(st) => focusGroupStates.push(st)}
        onFocusMatch={(r) => focusMatchKeys.push(r.key)}
        onFocusMatchGroup={(rows) => focusMatchGroupCalls.push(rows.length)}
        suggestions={suggestions}
        suggestionDecisions={{ accepted: [], rejected: new Set() }}
        onFocusSuggestion={(r) => focusSuggestionKeys.push(r.key)}
        onFocusSuggestionGroup={(rows) => focusSuggestionGroups.push(rows.length)}
        onAcceptSuggestion={() => {}}
        onRejectSuggestion={() => {}}
      />,
    );

    const groupHeaders = resultsUi.querySelectorAll<HTMLButtonElement>('button.group');
    assert.equal(groupHeaders.length, 3, 'Expected 3 group header Buttons (CompareResultsList, CompareMatchGroups, CompareSuggestions)');
    for (const hdr of groupHeaders) {
      const tokens = classTokens(hdr);
      assert.ok(tokens.includes('flex'), 'group header Button preserves flex');
      assert.ok(tokens.includes('justify-start'), 'group header Button uses justify-start');
      assert.ok(tokens.includes('[&_svg]:size-3.5'), 'group header Button uses [&_svg]:size-3.5');
      assert.ok(tokens.includes('hover:text-foreground'), 'group header Button overrides hover:text-foreground');
      assert.equal(tokens.includes('hover:text-accent-foreground'), false, 'group header Button does not leak accent-foreground');
      const svgs = hdr.querySelectorAll('svg');
      assert.equal(svgs.length, 2, 'group header renders lead Icon and MousePointerClick');
      assert.ok(classTokens(svgs[1]).includes('size-3!'), 'MousePointerClick keeps size-3! over Button [&_svg]:size-3.5');
      click(hdr);
    }
    assert.deepEqual(focusGroupStates, ['modified'], 'CompareResultsList group header fires onFocusGroup');
    assert.deepEqual(focusMatchGroupCalls, [1], 'CompareMatchGroups header fires onFocusMatchGroup');
    assert.deepEqual(focusSuggestionGroups, [1], 'CompareSuggestions header fires onFocusSuggestionGroup');

    const rowButtons = Array.from(resultsUi.querySelectorAll<HTMLButtonElement>('button[type="button"]')).filter((b) =>
      classTokens(b).includes('text-left'),
    );
    assert.equal(rowButtons.length, 3, 'Expected 3 row Buttons across Modified, Matched, and Suggestions');
    for (const rowBtn of rowButtons) {
      const tokens = classTokens(rowBtn);
      assert.ok(tokens.includes('flex'), 'row Button uses flex');
      assert.ok(tokens.includes('justify-start'), 'row Button uses justify-start');
      assert.ok(tokens.includes('font-normal'), 'row Button overrides font-normal');
      assert.ok(tokens.includes('hover:text-foreground'), 'row Button overrides hover:text-foreground');
      click(rowBtn);
    }
    assert.deepEqual(focusRowKeys, [sampleRow.key], 'CompareResultsList row Button fires onFocus');
    assert.deepEqual(focusMatchKeys, ['match:renamed:1'], 'CompareMatchGroups row Button fires onFocusMatch');
    assert.deepEqual(focusSuggestionKeys, ['suggest:ambiguous:1'], 'CompareSuggestions row Button fires onFocusSuggestion');

    const candidateSelects = resultsUi.querySelectorAll('select');
    assert.equal(candidateSelects.length, 2, 'Expected preserved 2 candidate <select> elements in CompareSuggestions');
    for (const sel of candidateSelects) {
      assert.ok(classTokens(sel).includes('max-w-9/20'), 'candidate <select> uses canonical max-w-9/20');
    }
    assertNoBannedTokens(resultsUi, 'CompareResultsList/MatchGroups/Suggestions');

    const badgeClicks: string[] = [];
    const filtersReset: unknown[] = [];
    const viewUi = render(
      <CompareResultView
        result={emptyResult}
        filter={{ category: 'modified', kind: 'data' }}
        onFilter={(next) => { badgeClicks.push(next.category ?? 'reset'); filtersReset.push(next); }}
        split={null}
        matchedElements={1}
        exportBar={<div />}
        list={<div />}
        detail={<div />}
      />,
    );
    const kindSelect = viewUi.querySelector('select');
    assert.ok(kindSelect !== null, 'Expected preserved kind <select> in CompareResultView');
    const changedBadgeBtn = viewUi.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    assert.ok(changedBadgeBtn !== null, 'Expected pressed CountBadge <Button>');
    const badgeTokens = classTokens(changedBadgeBtn);
    assert.ok(badgeTokens.includes('whitespace-normal'), 'CountBadge overrides whitespace-nowrap');
    assert.ok(badgeTokens.includes('font-normal'), 'CountBadge overrides font-normal');
    assert.ok(badgeTokens.includes('focus-visible:outline-solid'), 'CountBadge overrides outline-none with outline-solid');
    assert.ok(badgeTokens.includes('focus-visible:outline-1'), 'CountBadge sets focus-visible:outline-1');
    assert.ok(badgeTokens.includes('focus-visible:outline-primary'), 'CountBadge sets focus-visible:outline-primary');
    assert.ok(badgeTokens.includes('focus-visible:ring-0'), 'CountBadge clears default focus-visible:ring-1');
    assert.equal(badgeTokens.includes('focus-visible:outline-none'), false, 'Button default focus-visible:outline-none must be overridden');

    const resetBtn = Array.from(viewUi.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Show all results');
    assert.ok(resetBtn !== undefined, 'Expected filter Reset <Button>');
    assert.ok(classTokens(resetBtn).includes('font-normal'), 'Reset Button preserves font-normal');
    assert.ok(classTokens(resetBtn).includes('hover:bg-muted'), 'Reset Button uses hover:bg-muted');
    assert.ok(classTokens(resetBtn).includes('hover:text-foreground'), 'Reset Button overrides hover:text-foreground');
    click(changedBadgeBtn);
    click(resetBtn);
    assert.deepEqual(badgeClicks, ['reset', 'reset'], 'CountBadge and Reset Button update filter cleanly');
    assert.equal(filtersReset.length, 2, 'CountBadge and Reset Button invoke onFilter');

    let nextUnchanged: boolean | undefined;
    let nextMatchByContent: boolean | undefined;
    const runUi = render(
      <CompareRunControls
        models={[{ id: 'm1', name: 'A.ifc' }, { id: 'm2', name: 'B.ifc' }]}
        baseModelId="m1"
        headModelId="m2"
        onBaseModelId={() => {}}
        onHeadModelId={() => {}}
        scope="both"
        onScope={() => {}}
        showUnchanged={false}
        onShowUnchanged={(v) => { nextUnchanged = v; }}
        matchByContent={true}
        onMatchByContent={(v) => { nextMatchByContent = v; }}
        keyProperty={undefined}
        onKeyProperty={() => {}}
        duplicateInfo={null}
        canRun={true}
        running={false}
        onRun={() => {}}
        onCancel={() => {}}
        geometryUnavailable={true}
        placementOnlyGeometry={false}
        excludedTypes={[]}
        changedTypeCounts={[]}
        onAddExcludedType={() => {}}
        onRemoveExcludedType={() => {}}
        onClearExcludedTypes={() => {}}
      />,
    );
    assert.equal(runUi.querySelectorAll('select').length, 2, 'Expected preserved base/head <select> elements');
    const runChecks = runUi.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    assert.equal(runChecks.length, 2, 'Expected two shared <Checkbox> controls in CompareRunControls');
    for (const cb of runChecks) {
      assert.ok(classTokens(cb).includes('border-input'), 'Checkbox carries border-input');
      assert.ok(classTokens(cb).includes('accent-primary'), 'Checkbox carries accent-primary');
    }
    act(() => { runChecks[0].click(); });
    act(() => { runChecks[1].click(); });
    assert.equal(nextUnchanged, true, 'showUnchanged Checkbox toggles onCheckedChange');
    assert.equal(nextMatchByContent, false, 'matchByContent Checkbox toggles onCheckedChange');
    const geomWarn = Array.from(runUi.querySelectorAll('p')).find((p) => classTokens(p).includes('text-warn'));
    assert.ok(geomWarn !== undefined, 'geometryUnavailable warning uses text-warn');
    assertNoBannedTokens(runUi, 'CompareRunControls');

    const setupUi = render(<CompareSetupControls />);
    const setupFile = setupUi.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(setupFile !== null, 'Expected HiddenFileInput in CompareSetupControls');
    assert.equal(setupFile.className, 'hidden', 'CompareSetupControls uses HiddenFileInput className="hidden"');
    assert.equal(setupFile.accept, '.comparison.json,application/json', 'CompareSetupControls preserves accept filter');

    const dummySaved = snapshotComparison(comparisonResult('A', 'B'), comparisonModels(), 'Saved 1');
    useViewerStore.setState({
      savedComparisons: [dummySaved],
      savedComparisonsStorage: { phase: 'ready', recovered: false, items: { [dummySaved.id]: 'saved' } },
      models: new Map(),
      mutationVersion: 0,
    });
    const libUi = render(<SavedComparisonLibrary result={emptyResult} running={false} />);
    assert.ok(libUi.querySelector('select') !== null, 'Expected preserved saved-comparisons <select>');
    const libInputs = libUi.querySelectorAll<HTMLInputElement>('input:not([type="file"])');
    assert.equal(libInputs.length, 1, 'Expected shared <Input> for saved comparison name');
    for (const inp of libInputs) {
      const tokens = classTokens(inp);
      assert.ok(tokens.includes('h-auto'), 'SavedComparisonLibrary Input overrides h-auto');
      assert.ok(tokens.includes('w-auto'), 'SavedComparisonLibrary Input overrides w-auto');
      assert.ok(tokens.includes('flex-1'), 'SavedComparisonLibrary Input preserves flex-1');
      assert.ok(tokens.includes('border-border'), 'SavedComparisonLibrary Input uses border-border');
      assert.ok(tokens.includes('shadow-none'), 'SavedComparisonLibrary Input clears shadow-none');
    }
    const libSelect = libUi.querySelector<HTMLSelectElement>('select');
    assert.ok(libSelect !== null, 'Expected saved comparison picker select');
    act(() => {
      libSelect.value = dummySaved.id;
      libSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const renameInput = libUi.querySelector<HTMLInputElement>('input[aria-label*="Rename" i]');
    assert.ok(renameInput !== null, 'Expected rename <Input> when saved comparison is selected');
    assert.ok(classTokens(renameInput).includes('shadow-none'), 'rename Input clears shadow-none');
    assert.ok(classTokens(renameInput).includes('w-auto'), 'rename Input overrides w-auto');
  });
});
