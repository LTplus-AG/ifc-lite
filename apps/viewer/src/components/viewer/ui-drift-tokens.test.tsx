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
import postcss from 'postcss';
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

const hostBrowser = resolveHostContrastBrowser(process.env);
const browserOptions = { skip: contrastSkipReason(hostBrowser, process.env) };
let browser: Browser | undefined;
after(async () => { await browser?.close(); });

function unwrapSelectorGroup(part: string): string | undefined {
  const prefix = part.match(/^:(?:is|where)\(/)?.[0];
  if (!prefix) return undefined;
  let depth = 1;
  for (let i = prefix.length; i < part.length; i++) {
    if (part[i] === '(') depth++;
    if (part[i] === ')' && --depth === 0) {
      return i === part.length - 1 ? part.slice(prefix.length, i) : undefined;
    }
  }
  return undefined;
}

// Split only marker selectors. Chromium still applies the original stylesheet
// with its original specificity. Never let one mounted alternative cover another.
function markerSelectors(selector: string): string[] {
  if (!/\.ͼ\w+/.test(selector)) return [];
  const parts = postcss.list.space(selector.replace(/>/g, ' > '));
  for (const [i, part] of parts.entries()) {
    if (!/:(?:is|where)\(/.test(part)) continue;
    const group = unwrapSelectorGroup(part);
    // A group inside a compound is safe to splice only for simple class lists.
    const classes = part.match(/^((?:\.[-\wͼ]+)*):(?:is|where)\((\.[-\wͼ]+(?:\s*,\s*\.[-\wͼ]+)*)\)((?:\.[-\wͼ]+)*)$/);
    const inner = group ?? classes?.[2];
    assert.ok(inner, `Unsupported scoped selector: ${selector}`);
    return postcss.list.comma(inner).flatMap((branch) => {
      const replacement = classes ? classes[1] + branch + classes[3] : branch;
      return markerSelectors([...parts.slice(0, i), replacement, ...parts.slice(i + 1)].join(' '));
    });
  }
  return [selector];
}

// style-mod attaches generated scope classes to the editor alone. Keep the
// ancestor and editor compounds intact for Chromium, dropping the entire
// surface suffix regardless of its depth, tag, attributes or pseudo-state.
function editorScope(selector: string): string {
  const parts = postcss.list.space(selector.replace(/>/g, ' > '));
  const scope = parts.findIndex((part) => /\.ͼ\w+/.test(part));
  assert.ok(scope >= 0, `Missing CodeMirror scope in ${selector}`);
  const part = parts[scope];
  // A simple negation can qualify an explicit editor class, never supply it.
  const direct = part.replace(/:not\(\.ͼ\w+(?:\.[\w-]+)*\)/g, '');
  let depth = 0;
  let hasScope = false;
  for (const [token] of direct.matchAll(/[()]|\.ͼ\w+/g)) {
    if (token === '(') depth++;
    else if (token === ')') depth--;
    else if (depth > 0) assert.fail(`Unsupported scoped selector: ${selector}`);
    else hasScope = true;
  }
  assert.ok(hasScope, `Unsupported scoped selector: ${selector}`);
  // Another editor-only class on a descendant requires a second editor.
  if (parts.slice(scope + 1).some((part) => /\.(?:ͼ\w+|cm-editor|cm-focused)(?![-\w])/.test(part.split(':', 1)[0]))) {
    return ':not(*)';
  }
  return parts.slice(0, scope + 1).join(' ');
}

async function inspectEditor(css: string, injectedStyles: string, className: string, theme: string) {
  browser ??= await chromium.launch({ headless: true, ...contrastLaunchOptions(hostBrowser) });
  const page = await browser.newPage();
  try {
    await page.addStyleTag({ content: css });
    // CSSOM can omit a var()-based shorthand after a partial longhand override.
    // Keep the original values and tag their locations before Chromium parses them.
    const source = postcss.parse(injectedStyles);
    const values: [string, string][] = [];
    const markers: string[] = [];
    const scopes: string[] = [];
    source.walkDecls((decl) => {
      if (decl.prop.startsWith('--') || !/\bvar\(/i.test(decl.value)) return;
      const levels: string[][] = [];
      const conditions: string[] = [];
      for (let parent = decl.parent; parent && parent.type !== 'root'; parent = parent.parent) {
        if (parent.type === 'rule') levels.unshift(parent.selectors);
        if (parent.type === 'atrule') conditions.push(`@${parent.name} ${parent.params}`);
      }
      // Track list branches independently. A mounted sibling cannot vouch
      // for the local custom properties of a different, unmounted surface.
      let selectors = levels.shift() ?? [];
      for (const level of levels) {
        selectors = selectors.flatMap((outer) => level.map((inner) =>
          inner.includes('&') ? inner.replaceAll('&', () => outer) : `${outer} ${inner}`,
        ));
      }
      for (const selector of selectors.flatMap(markerSelectors)) {
        const index = values.push([decl.prop, decl.value]) - 1;
        const scope = editorScope(selector);
        scopes.push(scope);
        let marker = `${selector} { --editor-declaration-${index}: 1; }
          ${scope} { --editor-scope-${index}: 1; }`;
        for (const condition of conditions) marker = `${condition} { ${marker} }`;
        markers.push(marker);
      }
    });
    await page.emulateMedia({ colorScheme: theme === 'dark' ? 'dark' : 'light' });
    await page.addStyleTag({ content: injectedStyles });
    await page.addStyleTag({ content: markers.join('\n') });
    return await page.evaluate(({ className, theme, values, scopes }) => {
      for (const scope of scopes) {
        if (!CSS.supports(`selector(${scope})`)) throw new Error(`Unsupported editor scope: ${scope}`);
      }
      const root = document.documentElement;
      root.classList.toggle('dark', theme === 'dark');
      root.setAttribute('data-theme', theme);
      // Registration prevents inheritance without overriding markers in lower-priority layers.
      values.forEach((_, index) => {
        CSS.registerProperty({ name: `--editor-scope-${index}`, syntax: '*', inherits: false, initialValue: '0' });
        CSS.registerProperty({ name: `--editor-declaration-${index}`, syntax: '*', inherits: false, initialValue: '0' });
      });
      CSS.registerProperty({ name: '--editor-probe', syntax: '*', inherits: false });
      const editor = document.createElement('div');
      editor.className = className;
      const scroller = document.createElement('div');
      scroller.className = 'cm-scroller';
      // CodeMirror sets this inline while it corrects a scroll and leaves it empty
      // otherwise, which means no transform. Use its active state, like the surfaces below.
      scroller.style.setProperty('--scroll-offset', '0px');
      const gutters = document.createElement('div');
      gutters.className = 'cm-gutters';
      const gutter = document.createElement('div');
      gutter.className = 'cm-gutterElement cm-activeLineGutter';
      const column = document.createElement('div');
      column.className = 'cm-gutter cm-lineNumbers';
      column.append(gutter);
      gutters.append(column);
      scroller.append(gutters);
      editor.append(scroller);
      // Include transient CodeMirror surfaces even when the mounted editor is idle.
      scroller.insertAdjacentHTML('beforeend', `
        <div class="cm-content"><div class="cm-line cm-activeLine"><span class="cm-selectionMatch"></span></div></div>
        <div class="cm-selectionLayer"><div class="cm-selectionBackground"></div></div>
        <div class="cm-cursorLayer"><div class="cm-cursor"></div></div>
      `);
      editor.insertAdjacentHTML('beforeend', `
        <div class="cm-tooltip cm-tooltip-autocomplete"><ul><li aria-selected="true"><span class="cm-completionIcon"></span></li></ul></div>
      `);
      const probe = document.createElement('div');
      const token = theme === 'dark' ? '--color-foreground' : '--color-muted-foreground';
      const color = getComputedStyle(root).getPropertyValue(token).trim();
      if (!color || !CSS.supports('color', color)) throw new Error(`Invalid gutter token ${token}`);
      probe.style.setProperty('color', color, 'important');
      document.body.append(editor, probe);
      const expected = getComputedStyle(probe).color;
      // Inheriting the parent foreground must fail even if the root uses the expected color.
      column.style.setProperty('color', expected === 'rgb(1, 2, 3)' ? 'rgb(4, 5, 6)' : 'rgb(1, 2, 3)', 'important');
      const foregrounds: string[] = [];

      const targets = [editor, ...editor.querySelectorAll<HTMLElement>('*')];
      const witnessed = new Set<number>();
      const matched = new Set<number>();
      const failed = new Set<number>();
      for (const focused of [false, true]) {
        editor.classList.toggle('cm-focused', focused);
        if (focused) {
          const content = editor.querySelector<HTMLElement>('.cm-content');
          if (!content) throw new Error('Missing editor content');
          content.tabIndex = 0;
          content.focus();
          if (!content.matches(':focus')) throw new Error('Editor content did not receive focus');
        }
        foregrounds.push(getComputedStyle(gutter).color);
        for (const target of targets) {
          const computed = getComputedStyle(target);
          values.forEach(([prop, value], index) => {
            if (computed.getPropertyValue(`--editor-declaration-${index}`).trim() !== '1') return;
            matched.add(index);
            target.style.setProperty('--editor-probe', value);
            const resolved = computed.getPropertyValue('--editor-probe').trim();
            target.style.removeProperty('--editor-probe');
            if (!resolved || !CSS.supports(prop, resolved)) failed.add(index);
          });
        }
        const editorStyle = getComputedStyle(editor);
        values.forEach((_, index) => {
          if (editorStyle.getPropertyValue(`--editor-scope-${index}`).trim() === '1') witnessed.add(index);
        });
      }
      const declarations = values.filter((_, index) => matched.has(index)).map(([, value]) => value);
      const invalid = values.filter((_, index) => failed.has(index));
      const unmatched = values.filter((_, index) => witnessed.has(index) && !matched.has(index));
      return { expected, foregrounds, declarations, invalid, unmatched };
    }, { className, theme, values, scopes });
  } finally {
    await page.close();
  }
}

// Synthetic references belong to the isolated document, outside the viewer token catalogue.
const cssVar = (name: string, fallback?: string) =>
  fallback === undefined ? `var(${name})` : `var(${name}, ${fallback})`;

it('rejects unsupported functional editor scopes (#13934)', () => {
  // Expanding a disjunction under negation would change which elements match.
  assert.throws(() => markerSelectors('.ͼ1 .cm-content:not(:is(.a, .b))'), /Unsupported scoped selector/);
  for (const selector of [':not(.ͼ1)', 'html.dark :has(.ͼ1 .cm-foo)', ':is(.ͼ1 .cm-foo):hover']) {
    assert.throws(() => editorScope(selector), /Unsupported scoped selector/);
  }
});

it('reports active editor declarations missing a fixture target (#13934)', browserOptions, async () => {
  const missing = [
    '.ͼ1 .cm-unmounted-surface',
    '.ͼ1 .cm-editor-panel',
    '.ͼ1 .cm-focused-match',
    '.ͼ1 .ͼ2-panel',
    '.ͼ1>.cm-absent',
    '.ͼ1 .cm-panels > .cm-panel',
    '.ͼ1 .cm-tooltip a',
    '.ͼ1 .cm-button[disabled]',
    '.ͼ1 .custom-surface',
    '.ͼ1 .cm-selectionBackground:hover',
    '.ͼ1 .cm-absent:not(.cm-disabled)',
    '.ͼ1:not(:has(.cm-absent)) .cm-other',
    ':is(.ͼ1 .cm-absent, .ͼ3 .cm-absent)',
    ':where(.ͼ1 .cm-absent)',
    'html.dark :where(:is(.ͼ1 .cm-missing:not(.disabled), .ͼ3 .cm-other))',
    '.ͼ1 :is(.ͼ3, .cm-absent)',
    '.ͼ1 .cm-absent:not(.ͼ3)',
    ':is(.ͼ1.cm-focused, .ͼ3) .cm-absent',
    '.ͼ1:not(.ͼ3.cm-focused) .cm-absent',
    '.ͼ1:not(.cm-focused) .cm-absent',
  ];
  const styles = `
    .ͼ1 .cm-selectionLayer > .cm-selectionBackground { background-color: ${cssVar('--missing-selection')} }
    .ͼ1 .cm-line .cm-selectionMatch { color: var(--color-foreground) }
    .ͼ1 li .cm-completionIcon { color: var(--color-foreground) }
    ${missing.map((selector, i) => `${selector} { color: ${cssVar(`--absent-${i}`)} }`).join('\n')}
    .ͼ1 .cm-content, .ͼ1 .cm-absent { color: var(--color-foreground) }
    .ͼ1 .cm-editor, .ͼ1 .cm-focused { color: ${cssVar('--nested-editor')} }
    .ͼ1 { .ͼ3, .cm-absent { color: ${cssVar('--child')} } }
    .ͼ3, .cm-editor { &.ͼ1 .cm-absent { color: ${cssVar('--parent')} } }
    .ͼ1 { &.ͼ2>.cm-absent { color: ${cssVar('--direct')} } }
    .ͼ3, .cm-editor.cm-focused { &.ͼ1 .cm-absent { color: ${cssVar('--qualified')} } }
    [data-theme="dark"] .cm-editor { &.ͼ1 .cm-absent { color: ${cssVar('--dark')} } }
    :is(.cm-editor, .other) { &.ͼ1 .cm-absent { color: ${cssVar('--outer')} } }
    [data-theme="light"] { .ͼ1 .cm-absent { color: ${cssVar('--outer-light')} } }
    .ͼ1 { [data-theme="light"] & .cm-absent { color: ${cssVar('--inner-light')} } }
    .ͼ1 { .cm-scroller { &.ͼ2 .cm-absent { color: ${cssVar('--intermediate')} } } }
    .ͼ1 { &.cm-other-mode .cm-absent { color: ${cssVar('--mode')} } }
    .ͼ3, .cm-editor .cm-other { &.ͼ1 .cm-absent { color: ${cssVar('--other')} } }
    .ͼ1 { .ͼ3, .cm-other { &.ͼ2 .cm-absent { color: ${cssVar('--middle')} } } }
    .ͼ1 { .ͼ2 .cm-absent { color: ${cssVar('--descendant')} } }
    .ͼ1 .ͼ2 .cm-absent { color: ${cssVar('--flat-descendant')} }
    [data-theme="light"] .ͼ1 .cm-absent { color: ${cssVar('--light')} }
    .ͼ1.ͼ3 .cm-unmounted-surface { color: ${cssVar('--inactive-theme')} }
    @media not all { .ͼ1 .cm-unmounted-surface { color: ${cssVar('--inactive-media')} } }
    @layer theme { .ͼ1 { @supports (display: grid) { &.ͼ2 .cm-absent { color: ${cssVar('--nested')} } } } }
  `;
  const result = await inspectEditor(':root { --color-foreground: blue; }', styles, 'cm-editor ͼ1 ͼ2', 'dark');
  assert.deepEqual(result.invalid, [['background-color', cssVar('--missing-selection')]]);
  assert.deepEqual(result.unmatched, [
    ...missing.map((_, i) => ['color', cssVar(`--absent-${i}`)]),
    ['color', 'var(--color-foreground)'],
    ['color', cssVar('--child')], ['color', cssVar('--parent')], ['color', cssVar('--direct')],
    ['color', cssVar('--qualified')], ['color', cssVar('--dark')], ['color', cssVar('--outer')],
    ['color', cssVar('--nested')],
  ]);
});

it('checks each functional surface alternative independently (#13934)', browserOptions, async () => {
  const styles = `
    :is(.ͼ1 .cm-missing:not(.disabled), .ͼ1 .cm-other) { outline-color: var(--color-foreground) }
    html.dark :is(.ͼ1 .cm-missing:not(.disabled), .ͼ1 .cm-other) { border-color: var(--color-foreground) }
    .ͼ1 :is(.cm-content, .cm-absent) { color: var(--color-foreground) }
    .ͼ1 :where(.cm-content, :is(.cm-line, .cm-other)) { background-color: var(--color-foreground) }
    :is(.ͼ1 .cm-content, .ͼ3 .cm-inactive) { caret-color: var(--color-foreground) }
  `;
  const result = await inspectEditor(':root { --color-foreground: blue; }', styles, 'cm-editor ͼ1 ͼ2', 'dark');
  assert.deepEqual(result.invalid, []);
  assert.deepEqual(result.unmatched, [
    ['outline-color', 'var(--color-foreground)'], ['outline-color', 'var(--color-foreground)'],
    ['border-color', 'var(--color-foreground)'], ['border-color', 'var(--color-foreground)'],
    ['color', 'var(--color-foreground)'],
    ['background-color', 'var(--color-foreground)'],
  ]);
});

it('resolves declarations on their own elements in idle and focused editors (#13934)', browserOptions, async () => {
  const css = ':root { --color-foreground: blue; --color-popover: white; }';
  const styles = `
    .ͼ1 {
      --color-popover: ${cssVar('--missing')};
      background-color: var(--color-popover);
      color: var(--color-foreground);
    }
    .ͼ1.cm-focused { --color-popover: green; }
    .ͼ1 .cm-content { --color-foreground: ${cssVar('--missing-child')}; }
    .ͼ1 .cm-content:focus { color: ${cssVar('--missing-focus')}; }
    .ͼ1.cm-focused .cm-tooltip-autocomplete li[aria-selected=true] { color: ${cssVar('--missing-item')}; }
  `;
  const result = await inspectEditor(css, styles, 'cm-editor ͼ1', 'dark');
  assert.deepEqual(result.invalid, [
    ['background-color', 'var(--color-popover)'],
    ['color', cssVar('--missing-focus')],
    ['color', cssVar('--missing-item')],
  ]);
});

it('checks active conditions and the rendered gutter foreground (#13934)', browserOptions, async () => {
  const css = ':root { --color-foreground: blue; }';
  const classes = 'cm-editor ͼ1 ͼ2';
  const inactive = '.ͼ1.ͼ3 .cm-activeLineGutter';
  const styles = `
    ${inactive} { color: var(--color-foreground) }
    ${inactive}, .ͼ1 .cm-content { color: var(--color-foreground) }
    .ͼ1 .cm-activeLineGutter { background-color: var(--color-foreground) }
    @media screen { .ͼ1.ͼ2 { color: ${cssVar('--missing-screen')} } }
    @supports (display: grid) { @layer theme { .ͼ1 { color: ${cssVar('--missing-grid')} } } }
    @media not all { .ͼ1 { color: ${cssVar('--missing-inactive')} } }
    .ͼ1.ͼ3 { color: ${cssVar('--missing-theme')}; .ͼ2 { color: ${cssVar('--inactive-parent')} } }
    :is(.ͼ1, .ͼ2) .ͼ3 { color: ${cssVar('--inactive-list')} }
    @supports not (display: grid) { .ͼ1 { color: ${cssVar('--inactive-supports')} } }
    .ͼ1 {
      @media screen { color: ${cssVar('--nested-media')} }
      .cm-content { color: ${cssVar('--nested-selector')} }
    }
  `;
  const inherited = await inspectEditor(css, styles, classes, 'dark');
  assert.deepEqual(inherited.foregrounds, ['rgb(1, 2, 3)', 'rgb(1, 2, 3)']);
  assert.deepEqual(inherited.invalid, [
    ['color', cssVar('--missing-screen')], ['color', cssVar('--missing-grid')],
    ['color', cssVar('--nested-media')], ['color', cssVar('--nested-selector')],
  ]);
  await assert.rejects(inspectEditor(css, styles, classes, 'light'), /Invalid gutter token --color-muted-foreground/);
  const override = await inspectEditor(css, `
    .ͼ1.ͼ2 .cm-activeLineGutter { color: red }
    .ͼ1 .cm-activeLineGutter { color: var(--color-foreground) }
  `, classes, 'dark');
  assert.equal(override.expected, 'rgb(0, 0, 255)');
  assert.deepEqual(override.foregrounds, ['rgb(255, 0, 0)', 'rgb(255, 0, 0)']);
  const focusOverride = await inspectEditor(css, `
    .ͼ1 .cm-activeLineGutter { color: var(--color-foreground) }
    .ͼ1.cm-focused .cm-activeLineGutter { color: red !important }
  `, classes, 'dark');
  assert.deepEqual(focusOverride.foregrounds, [focusOverride.expected, 'rgb(255, 0, 0)']);
});

it('matches functional selectors and nested selector lists in Chromium (#13934)', browserOptions, async () => {
  const selectors = [
    ':is(.ͼ1, .ͼ3) .cm-content',
    ':where(.ͼ1, .ͼ3)',
    '.ͼ1:not(.ͼ3)',
  ];
  const styles = `
    ${selectors.map((selector) => `${selector} { color: ${cssVar('--missing')} }`).join('\n')}
    .ͼ1:not(.ͼ2) { color: ${cssVar('--inactive')} }
    .ͼ1 { .ͼ3, .cm-content { color: ${cssVar('--nested-child')} } }
    .ͼ3, .cm-editor { &.ͼ1 { color: ${cssVar('--nested-parent')} } }
  `;
  const result = await inspectEditor(':root { --color-foreground: blue; }', styles, 'cm-editor ͼ1 ͼ2', 'dark');
  assert.deepEqual(result.invalid, [
    ...selectors.map(() => ['color', cssVar('--missing')]),
    ['color', cssVar('--nested-child')], ['color', cssVar('--nested-parent')],
  ]);
});

it('checks the winning token and every operand of each editor declaration (#13934)', browserOptions, async () => {
  const css = `
    :root {
      --color-foreground: red;
      --color-layer: 12px;
      --color-alias: ${cssVar('--color-layer')};
      --color-ink: ${cssVar('--missing')};
      --color-empty: ;
      --color-cycle: ${cssVar('--loop', 'red')};
      --loop: ${cssVar('--color-cycle')};
    }
    @media not all { :root { --color-hidden: #fff; } }
    @layer theme { :root { --color-layer: red; --ifl-line-strong: oklch(50% 0.1 60); } }
  `;
  const invalid = [
    cssVar('--color-hidden'), cssVar('--color-layer'), cssVar('--color-alias'),
    cssVar('--color-ink'), cssVar('--color-empty'), cssVar('--color-cycle'),
    `color-mix(in srgb, ${cssVar('--color-foreground')}, ${cssVar('--missing')})`,
  ];
  const styles = `
    ${invalid.map((value) => `.ͼ1 { color: ${value}; }`).join('\n')}
    .ͼ1 { border: 1px solid var(--ifl-line-strong); }
    .ͼ1 { border: 1px solid ${cssVar('--missing')}; border-bottom: none; }
    .ͼ1 { color: ${cssVar('--color-cycle', 'blue')}; }
    .ͼ1 { color: ${cssVar('--color-ink', cssVar('--missing', 'rgb(1, 2, 3)'))}; }
  `;
  const result = await inspectEditor(css, styles, 'cm-editor ͼ1', 'dark');
  assert.deepEqual(result.invalid, [
    ...invalid.map((value) => ['color', value]), ['border', `1px solid ${cssVar('--missing')}`],
  ]);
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
    assertTokens(popup, 'border-line-strong', 'z-120');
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
        const result = await inspectEditor(productionCss.toString(), injectedStyles, editor.className, theme);
        assert.deepEqual(result.foregrounds, [result.expected, result.expected], `${theme} active line gutter foreground`);
        const css = result.declarations.join('\n');
        assert.match(css, /var\(--color-foreground\)/);
        assert.match(css, /var\(--color-popover\)/);
        assert.match(css, /var\(--ifl-ink-3\)/);
        assert.match(css, /var\(--ifl-line-strong\)/);

        assert.deepEqual(result.unmatched, [], `unmounted ${theme} editor declarations`);
        assert.deepEqual(result.invalid, [],
          `invalid ${theme} editor declarations`);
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
