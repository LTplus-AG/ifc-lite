/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral coverage for the viewer UI-drift burn-down (W1-16b): verifies that
 * migrated viewer components render semantic @theme token classes and standard
 * Tailwind scale utilities instead of raw palette/bw classes and arbitrary
 * widths, while preserving interactive and layout behavior.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyFilterGroup } from '@ifc-lite/rules';
import { cleanup, click, press, render } from '@/test/render';
import { setLocale } from '@/i18n';
import type { ManualReportBlock } from '@/lib/document/manual-report-types';
import type { IdsReportBlock } from '@/lib/document/types';
import { CodeEditor } from './CodeEditor';
import { AutoColorRow, RuleRow } from './LensLegendRows';
import { PropertyBooleanChoices } from './PropertyBooleanChoices';
import { SearchableSelect } from './SearchableSelect';
import { TextAnnotationEditor } from './TextAnnotationEditor';
import { IdsReportPreview } from './document/IdsReportPreview';
import { ManualReportPreview } from './document/ManualReportPreview';

const RAW_PALETTE_OR_BW_CLASS = /\b(?:bg|text|border|ring|hover:bg|hover:text|dark:text|dark:bg|dark:border|dark:hover:bg|dark:ring)-(?:zinc|neutral|emerald|rose|sky|amber|cyan|green|yellow|red|violet|white|black)(?:-\d{2,3})?(?:\/\d{1,3})?\b/;

function assertTokens(el: Element | null | undefined, ...tokens: string[]) {
  assert.ok(el, 'element rendered');
  for (const token of tokens) assert.ok(el.classList.contains(token), `${token} in "${el.getAttribute('class')}"`);
}

function collectClassNames(root: HTMLElement): string[] {
  const classes: string[] = [];
  for (const el of root.querySelectorAll('*')) {
    const cls = el.getAttribute('class');
    if (cls) classes.push(cls);
  }
  return classes;
}

beforeEach(() => {
  setLocale('en');
});

afterEach(() => {
  cleanup();
});

describe('viewer ui-drift semantic tokens & primitives (W1-16b)', () => {
  it('LensLegendRows renders semantic surface, ring, and width tokens while keeping isolation clicks', () => {
    let clicked = 0;
    const ui = render(
      <>
        <RuleRow
          rule={{
            id: 'r1',
            name: 'Exterior Walls',
            enabled: true,
            groups: [emptyFilterGroup()],
            action: 'colorize',
            color: '#2266aa',
          }}
          count={42}
          isIsolated
          onClick={() => { clicked += 1; }}
        />
        <RuleRow
          rule={{
            id: 'r2',
            name: 'Empty Rule',
            enabled: true,
            groups: [emptyFilterGroup()],
            action: 'colorize',
            color: '#999999',
          }}
          count={0}
          onClick={() => { clicked += 10; }}
        />
        <AutoColorRow
          entry={{ id: '__absent__', name: 'Unclassified', color: '#888888', count: 5, isAbsent: true }}
          onClick={() => {}}
        />
      </>,
    );

    const buttons = [...ui.querySelectorAll('button')];
    assert.equal(buttons.length, 3);
    assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
    assert.equal(buttons[1].disabled, true, 'empty RuleRow remains non-interactive');
    assert.ok(buttons[0].className.includes('bg-active-surface'), 'isolated RuleRow uses semantic bg-active-surface');
    assert.ok(buttons[0].className.includes('hover:bg-muted/80'), 'clickable RuleRow uses semantic hover:bg-muted/80');

    click(buttons[0]);
    click(buttons[1]);
    assert.equal(clicked, 1, 'clicking isolated RuleRow invokes onClick while empty RuleRow ignores clicks');

    const joined = collectClassNames(ui).join(' ');
    assert.ok(joined.includes('ring-foreground/15'), 'swatches use semantic ring-foreground/15');
    assert.ok(joined.includes('min-w-5'), 'counts use standard Tailwind min-w-5 instead of min-w-[2ch]');
    assert.ok(joined.includes('text-foreground'), 'labels use semantic text-foreground');
    assert.ok(joined.includes('text-muted-foreground'), 'counts and absent rows use semantic text-muted-foreground');
    assert.equal(RAW_PALETTE_OR_BW_CLASS.test(joined), false, `unexpected raw palette/bw class in LensLegendRows: ${joined}`);
    assert.equal(joined.includes('min-w-[2ch]'), false, 'arbitrary min-w-[2ch] removed');
  });

  it('IdsReportPreview renders semantic status bands, warning surfaces, and muted document classes', () => {
    const compactBlock: IdsReportBlock = {
      kind: 'ids-report',
      id: 'blk-compact',
      variant: 'compact',
      sourceKind: 'ids',
      sourceName: 'Wall Requirements',
      generatedAt: '2026-07-11T10:00:00.000Z',
      summary: { checked: 15, passed: 9, failed: 6, passRate: 60, warnings: 1 },
      checks: [
        {
          id: 'spec-ok',
          shortDescription: 'LoadBearing set',
          checked: 5,
          passed: 5,
          failed: 0,
          passRate: 100,
          rules: [],
        },
        {
          id: 'spec-warn',
          shortDescription: 'Thermal transmittance',
          checked: 5,
          passed: 3,
          failed: 2,
          passRate: 60,
          rules: [],
        },
        {
          id: 'spec-bad',
          shortDescription: 'FireRating present',
          severity: 'warning',
          checked: 5,
          passed: 0,
          failed: 5,
          passRate: 0,
          cardinality: { actual: 0, min: 1, passed: false },
          rules: [
            {
              id: 'rule-1',
              shortDescription: 'Pset_WallCommon.FireRating',
              checked: 5,
              passed: 0,
              failed: 5,
              passRate: 0,
            },
          ],
        },
      ],
    };

    const emptyBlock: IdsReportBlock = {
      kind: 'ids-report',
      id: 'blk-empty',
      variant: 'long',
      sourceKind: 'ids',
      sourceName: 'Empty Spec',
      generatedAt: '2026-07-11T10:00:00.000Z',
      reportModels: [{ name: 'Model A' }],
      summary: { checked: 0, passed: 0, failed: 0, passRate: 100 },
      checks: [],
    };
    const manualBlock: ManualReportBlock = {
      kind: 'manual-report',
      id: 'blk-manual',
      variant: 'compact',
      checklistId: 'chk-1',
      checklistName: 'Quality Gate',
      modelFingerprint: 'fp-1',
      generatedAt: '2026-07-11T10:00:00.000Z',
      reportModels: [{ name: 'Model A' }],
      summary: { total: 0, pass: 0, fail: 0, warning: 0, unanswered: 0 },
      groups: [],
    };

    const ui = render(
      <>
        <IdsReportPreview block={compactBlock} />
        <IdsReportPreview block={emptyBlock} />
        <ManualReportPreview block={manualBlock} />
      </>,
    );
    const idsRoots = [...ui.querySelectorAll<HTMLElement>('[data-block-ids-report]')];
    const idsJoined = idsRoots.flatMap(collectClassNames).join(' ');

    for (const [specId, rate, expectedBand] of [
      ['spec-ok', '100', 'bg-ok-solid'],
      ['spec-warn', '60', 'bg-warn-solid'],
      ['spec-bad', '0', 'bg-danger-solid'],
    ] as const) {
      const track = ui.querySelector<HTMLElement>(`[data-ids-report-spec="${specId}"] [data-ids-report-bar="${rate}"]`);
      assert.ok(track, `${specId} renders rate bar for ${rate}%`);
      assert.ok(track.className.includes('bg-border'), `${specId} rate bar track uses semantic bg-border`);
      const fill = track.firstElementChild as HTMLElement | null;
      assert.ok(fill, `${specId} renders rate bar fill`);
      assert.ok(fill.className.includes(expectedBand), `${specId} (${rate}%) bar uses ${expectedBand}, got ${fill.className}`);
      assert.equal(fill.style.width, `${rate}%`);
    }
    const warningBadge = ui.querySelector<HTMLElement>('[data-ids-report-spec="spec-bad"] [data-ids-report-warning]');
    assert.ok(warningBadge?.className.includes('bg-warn-surface') && warningBadge.className.includes('text-warn'), 'warning badge uses bg-warn-surface and text-warn');
    const summaryBox = idsRoots[0]?.querySelector<HTMLElement>('.flex.flex-wrap.rounded');
    assert.ok(summaryBox?.className.includes('bg-muted') && summaryBox.className.includes('border-border'), 'summary box uses semantic bg-muted and border-border');
    const rowCounters = [...ui.querySelectorAll<HTMLElement>('[data-ids-report-row] > span.w-24')];
    assert.ok(rowCounters.length > 0, 'compact check secondary counters rendered');
    for (const counter of rowCounters) {
      assert.ok(counter.className.includes('document-preview-muted'), `secondary counter must use document-preview-muted: ${counter.className}`);
    }
    const scopeRows = [...ui.querySelectorAll<HTMLElement>('[data-report-model-scope]')];
    assert.equal(scopeRows.length, 2, 'both IDS and Manual reports render model-scope row');
    for (const row of scopeRows) {
      assert.ok(row.className.includes('document-preview-muted'), `model-scope row must use document-preview-muted: ${row.className}`);
      assert.equal(RAW_PALETTE_OR_BW_CLASS.test(row.className), false, `unexpected raw palette class on scope row: ${row.className}`);
    }
    const emptyNotice = ui.querySelector<HTMLElement>('[data-block-ids-report] .border-dashed');
    assert.ok(emptyNotice?.className.includes('border-input') && emptyNotice.className.includes('document-preview-muted'), 'empty IDS placeholder uses border-input and document-preview-muted');
    assert.equal(RAW_PALETTE_OR_BW_CLASS.test(idsJoined), false, `unexpected raw palette/bw class in IdsReportPreview: ${idsJoined}`);
  });
});

// Drift batch b (#13381): top-level viewer controls take #13276's mapping too.
describe('viewer control tokens (#13381 drift batch b)', () => {
  it('boolean choices: unselected chips use input border, muted ink and muted hover; a click still chooses', () => {
    const chosen: string[] = [];
    const root = render(<PropertyBooleanChoices value="true" onChange={(v) => chosen.push(v)} />);
    const labels = [...root.querySelectorAll('label')];
    assert.equal(labels.length, 3);
    const unselected = labels.filter((label) => !label.classList.contains('bg-overlay-accent'));
    assert.equal(unselected.length, 2);
    for (const label of unselected) assertTokens(label, 'bg-card', 'text-muted-foreground', 'border-input', 'hover:bg-muted');
    assert.deepEqual(collectClassNames(root).filter((c) => RAW_PALETTE_OR_BW_CLASS.test(c)), []);
    click(unselected[1].querySelector('input')!);
    assert.deepEqual(chosen, ['false']);
  });

  it('searchable select: input-bordered trigger, primitive popover frame, muted option hover; picking still changes', () => {
    const picked: string[] = [];
    const root = render(<SearchableSelect value="" options={['IfcWall', 'IfcSlab']} onChange={(v) => picked.push(v)} />);
    const trigger = root.querySelector('button')!;
    assertTokens(trigger, 'bg-card', 'border-input');
    click(trigger);
    const option = [...document.querySelectorAll('button')].find((b) => b.textContent === 'IfcSlab');
    assertTokens(option, 'hover:bg-muted');
    // The popover keeps PopoverContent's floating-surface frame instead of overriding it.
    const popup = option!.closest<HTMLElement>('.bg-popover');
    assertTokens(popup, 'border-line-strong', 'z-[120]');
    // The override that stays: above dialogs (not the primitive's z-50) and as wide as the trigger.
    assert.equal(popup!.classList.contains('z-50'), false);
    assert.equal(popup!.style.width, 'var(--radix-popper-anchor-width)');
    assert.deepEqual(collectClassNames(document.body).filter((c) => RAW_PALETTE_OR_BW_CLASS.test(c)), []);
    click(option!);
    assert.deepEqual(picked, ['IfcSlab']);
  });

  it('text-annotation editor: the frame on its fixed white paper is the strong line edge; Escape still cancels', () => {
    const cancelled: string[] = [];
    const annotation = { id: 'a1', position: { x: 0, y: 0 }, text: '', fontSize: 14, color: '#000000', backgroundColor: '#ffffff', borderColor: '#000000' };
    const root = render(<TextAnnotationEditor annotation={annotation} screenX={0} screenY={0} onConfirm={() => {}} onCancel={(id) => cancelled.push(id)} />);
    const textarea = root.querySelector('textarea')!;
    // --ifl-line-strong on #fff: 3.71:1 light, 5.21:1 dark (WCAG non-text >= 3:1); the overlay accent fell to 2.52:1 in dark.
    assertTokens(textarea, 'border-2', 'border-line-strong');
    assert.equal(textarea.classList.contains('border-overlay-accent'), false);
    assert.equal(textarea.style.backgroundColor, '#ffffff');
    press(textarea, 'Escape');
    assert.deepEqual(cancelled, ['a1']);
  });

  it('script editor: its CodeMirror theme reads the semantic colour variables', () => {
    render(<CodeEditor value="console.log(1)" onChange={() => {}} />);
    // Only CodeMirror's own theme rules (style-mod scopes them under `.ͼ…` classes).
    const css = [
      ...[...document.querySelectorAll('style')].flatMap((s) => (s.textContent ?? '').split('}')),
      ...(document.adoptedStyleSheets ?? []).flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)),
    ].filter((rule) => rule.includes('.ͼ')).join('\n');
    assert.match(css, /var\(--color-foreground\)/, 'editor text and caret follow the foreground token');
    assert.match(css, /var\(--color-popover\)/, 'tooltips sit on the popover token');
    assert.match(css, /var\(--ifl-line-strong\)/, 'tooltips take the floating-surface edge');
    // Only `@theme` tokens the app's utilities use reach :root; `@theme inline` aliases such as
    // `--color-line-strong` / `--color-ink-3` never do, so the editor may only read these.
    const EMITTED = new Set(['--color-foreground', '--color-muted-foreground', '--color-popover']);
    const semanticVars = [...new Set([...css.matchAll(/var\((--color-[\w-]+)\)/g)].map((m) => m[1]))];
    assert.deepEqual(semanticVars.filter((name) => !EMITTED.has(name)), [], 'editor theme reads only emitted --color-* tokens');
  });
});
