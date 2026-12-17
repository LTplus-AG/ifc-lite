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
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import tailwind from '@tailwindcss/postcss';
import postcss, { type Root, type Rule as CssRule } from 'postcss';
import { chromium, type Browser } from 'playwright-core';
import { contrastLaunchOptions, contrastSkipReason, resolveHostContrastBrowser } from '@/test/contrast/browser-resolution';
import { EntityTableBuilder, StringTable } from '@ifc-lite/data';
import { emptyFilterGroup, Rule } from '@ifc-lite/rules';
import { cleanup, click, press, render, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { setLocale } from '@/i18n';
import type { ManualReportBlock } from '@/lib/document/manual-report-types';
import type { IdsReportBlock } from '@/lib/document/types';
import { CodeEditor } from './CodeEditor';
import { AutoColorRow, RuleRow } from './LensLegendRows';
import { PropertyBooleanChoices } from './PropertyBooleanChoices';
import { SearchModalFilter } from './SearchModal.filter';
import { SearchPopoverBody } from './SearchInlinePopoverBody';
import { ViewportOverlays } from './ViewportOverlays';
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

function hasGutterColor(rule: CssRule, gutter: string): boolean {
  return rule.selector.includes('.cm-activeLineGutter') && rule.nodes.some((node) =>
    node.type === 'decl' && node.prop === 'color' && node.value.trim() === `var(${gutter})`,
  );
}

function unconditionalRootVariables(css: Root, html: HTMLElement): Map<string, string> {
  const variables = new Map<string, string>();
  css.walkRules((rule) => {
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type === 'atrule' && parent.name !== 'layer') return;
    }
    if (!rule.selectors.some((selector) =>
      /^(?::root|html\b|\.dark\b|\[data-theme)/.test(selector) && html.matches(selector),
    )) return;
    for (const node of rule.nodes) {
      if (node.type === 'decl' && node.prop.startsWith('--')) variables.set(node.prop, node.value);
    }
  });
  return variables;
}

const hostBrowser = resolveHostContrastBrowser(process.env);
const browserOptions = { skip: contrastSkipReason(hostBrowser, process.env) };
let browser: Browser | undefined;
after(async () => { await browser?.close(); });

// Use a blank document so only declarations selected from the compiled stylesheet
// can resolve. Chromium handles alias cycles, nested fallbacks and CSS Color syntax.
async function invalidColors(variables: Map<string, string>, expressions: string[]): Promise<string[]> {
  browser ??= await chromium.launch({ headless: true, ...contrastLaunchOptions(hostBrowser) });
  const page = await browser.newPage();
  try {
    return await page.evaluate(({ entries, expressions }) => {
      const root = document.documentElement;
      for (const [name, value] of entries) root.style.setProperty(name, value);
      const computed = getComputedStyle(root);
      return expressions.filter((expression) => {
        root.style.setProperty('--probe-color', expression);
        const color = computed.getPropertyValue('--probe-color').trim();
        return !color || !CSS.supports('color', color);
      });
    }, { entries: [...variables], expressions });
  } finally {
    await page.close();
  }
}

// Extract whole var() calls, including their fallbacks, from shorthands such as borders.
function colorReferences(value: string): string[] {
  const references = /\bvar\(\s*--(?:color|ifl)-/gi;
  const expressions: string[] = [];
  let match;
  while ((match = references.exec(value))) {
    let end = references.lastIndex;
    let depth = 1;
    while (end < value.length && depth > 0) {
      if (value[end] === '(') depth++;
      if (value[end] === ')') depth--;
      end++;
    }
    assert.equal(depth, 0, `unterminated color reference in ${value}`);
    expressions.push(value.slice(match.index, end));
    references.lastIndex = end;
  }
  return expressions;
}

it('only counts unconditional root tokens, including layered defaults (#13934)', () => {
  const css = postcss.parse(`
    @media not all { :root { --color-foreground: #fff } }
    @layer theme { :root { --ifl-line: #abc; } }
    @layer theme { @supports (display: grid) { :root { --ifl-line: red } } }
    @media print { @layer theme { :root { --ifl-line: blue } } }
  `);
  assert.deepEqual(unconditionalRootVariables(css, document.documentElement), new Map([['--ifl-line', '#abc']]));
});

it('rejects background-only gutters and broken color aliases (#13934)', browserOptions, async () => {
  // Synthetic references belong to the isolated document, outside the viewer token catalogue.
  const cssVar = (name: string, fallback?: string) =>
    fallback === undefined ? `var(${name})` : `var(${name}, ${fallback})`;
  const rule = postcss.parse(`.cm-activeLineGutter { background-color: ${cssVar('--ink')} }`).first;
  assert.ok(rule?.type === 'rule');
  assert.equal(hasGutterColor(rule, '--ink'), false);
  const variables = new Map([
    ['--color-foreground', '12px'],
    ['--color-alias', cssVar('--color-foreground')],
    ['--color-ink', cssVar('--missing')],
    ['--color-empty', ' '],
    ['--color-cycle', cssVar('--loop', 'red')],
    ['--loop', cssVar('--color-cycle')],
    ['--ifl-line-strong', 'oklch(50% 0.1 60)'],
  ]);
  const invalid = [
    cssVar('--color-foreground'), cssVar('--color-alias'), cssVar('--color-ink'),
    cssVar('--color-empty'), cssVar('--color-cycle'),
    `color-mix(in srgb, ${cssVar('--color-ink', 'red')}, ${cssVar('--missing')})`,
  ];
  const border = colorReferences('1px solid var(--ifl-line-strong)');
  assert.deepEqual(border, ['var(--ifl-line-strong)']);
  assert.deepEqual(await invalidColors(variables, [
    ...invalid, ...border, cssVar('--color-cycle', 'blue'), cssVar('--color-ink', cssVar('--missing', 'rgb(1, 2, 3)')),
  ]), invalid);
});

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

  it('keeps the popover fill behind the pressed basepoint toggle (#13812)', () => {
    const original = useViewerStore.getState();
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('basepoint')),
      isMobile: false,
      showModelBasepoints: false,
    });
    try {
      const ui = render(<ViewportOverlays hideViewCube hideAxis hideScale />);
      const toggle = ui.querySelector<HTMLButtonElement>('button[aria-pressed="false"]');
      assert.ok(toggle);
      click(toggle);
      assert.equal(toggle.getAttribute('aria-pressed'), 'true');
      assertTokens(toggle, 'bg-popover/80', 'active-overlay', 'border-active-border');
    } finally {
      cleanup();
      useViewerStore.setState(original, true);
    }
  });

  it('keeps the type chip outlined on a highlighted search result (#13812)', () => {
    const ui = render(
      <SearchPopoverBody
        results={[{
          modelId: 'model', expressId: 42, typeName: 'IfcWall', name: 'Wall',
          globalId: '', description: '', objectType: '', matchField: 'name', score: 1,
        }]}
        query="Wall"
        highlightIndex={0}
        modelsCount={1}
        indexingCount={0}
        onSelect={() => {}}
        onHover={() => {}}
        onOpenAdvanced={() => {}}
      />,
    );
    const selected = ui.querySelector('[role="option"][aria-selected="true"]');
    const chip = [...(selected?.querySelectorAll('span') ?? [])].find((el) => el.textContent === 'IfcWall');
    assertTokens(chip, 'bg-border', 'ring-1', 'ring-inset', 'ring-line-strong');
  });

  it('keeps a visible progress track while the filter scans a model (#13812)', async () => {
    const original = useViewerStore.getState();
    // One entity beyond the viewer's scan chunk leaves the progress UI visible
    // while the evaluator yields. A rule that finds nothing avoids an early limit.
    const scanned = 20_000;
    const total = scanned + 1;
    const model = fixtureModel('progress');
    assert.ok(model.ifcDataStore);
    const strings = new StringTable();
    const builder = new EntityTableBuilder(total, strings);
    for (let id = 1; id <= total; id++) builder.add(id, 'IFCWALL', '', 'Wall', '', '', false, false);
    useViewerStore.setState({
      ...fixtureModels({
        ...model,
        maxExpressId: total,
        ifcDataStore: { ...model.ifcDataStore, strings, entities: builder.build() },
      }),
      searchFilter: { ...original.searchFilter, groups: [{ rules: [Rule.name('contains', 'Missing')], combinator: 'AND' }] },
    });
    try {
      const ui = render(<SearchModalFilter />);
      const run = [...ui.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Run');
      assert.ok(run);
      click(run);
      const progress = `${scanned.toLocaleString()} / ${total.toLocaleString()}`;
      const count = [...ui.querySelectorAll('span')].find((span) =>
        span.childElementCount === 0 && span.textContent === progress,
      );
      const track = count?.previousElementSibling;
      await waitFor(() => !useViewerStore.getState().searchFilterRunning, 'filter finishes after showing progress');
      assert.equal(useViewerStore.getState().searchFilterError, null);
      assert.ok(useViewerStore.getState().searchFilterResult);
      assertTokens(track, 'bg-border');
      assertTokens(track?.firstElementChild, 'bg-primary');
    } finally {
      cleanup();
      useViewerStore.setState(original, true);
    }
  });

  it('resolves each active CodeMirror theme against compiled viewer CSS without test candidates (#13812)', browserOptions, async () => {
    const from = fileURLToPath(new URL('../../ui-drift-test-entry.css', import.meta.url));
    const input = [
      '@import "./index.css";',
      '@source not "./**/*.test.{ts,tsx}";',
      '@source not "./**/__tests__";',
      '@source not "./test";',
    ].join('\n');
    const { root: productionCss } = await postcss([tailwind()]).process(input, { from });
    // Tailwind would emit this test-only utility if it scanned this file.
    assert.doesNotMatch(productionCss.toString(), /z-index: 1234567\b/, 'omits test-only z-[1234567]');
    const html = document.documentElement;
    const originalDark = html.classList.contains('dark');
    const originalTheme = html.getAttribute('data-theme');

    try {
      for (const theme of ['light', 'dark']) {
        html.classList.toggle('dark', theme === 'dark');
        html.setAttribute('data-theme', theme);
        const ui = render(<CodeEditor value="console.log(1)" onChange={() => {}} />);
        const editor = ui.querySelector('.cm-editor');
        assert.ok(editor);

        const injectedStyles = [
          ...[...document.querySelectorAll('style')].map((style) => style.textContent ?? ''),
          ...(document.adoptedStyleSheets ?? []).flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)),
        ].join('\n');
        const activeRules: CssRule[] = [];
        postcss.parse(injectedStyles).walkRules((rule) => {
          const scopedClasses = [...rule.selector.matchAll(/\.(ͼ[\w]+)/g)].map((match) => match[1]);
          if (scopedClasses.some((name) => editor.classList.contains(name))) activeRules.push(rule);
        });
        const css = activeRules.join('\n');
        const gutter = theme === 'dark' ? '--color-foreground' : '--color-muted-foreground';
        assert.ok(activeRules.some((rule) => hasGutterColor(rule, gutter)));
        assert.match(css, /var\(--color-foreground\)/);
        assert.match(css, /var\(--color-popover\)/);
        assert.match(css, /var\(--ifl-ink-3\)/);
        assert.match(css, /var\(--ifl-line-strong\)/);

        const rootVariables = unconditionalRootVariables(productionCss, html);
        const expressions = new Set<string>();
        for (const rule of activeRules) {
          rule.walkDecls(({ value }) => {
            for (const reference of colorReferences(value)) expressions.add(reference);
          });
        }
        assert.ok(expressions.size > 0);
        assert.deepEqual(await invalidColors(rootVariables, [...expressions]), [], `invalid ${theme} editor colors`);
        cleanup();
      }
    } finally {
      cleanup();
      html.classList.toggle('dark', originalDark);
      if (originalTheme === null) html.removeAttribute('data-theme');
      else html.setAttribute('data-theme', originalTheme);
    }
  });
});
