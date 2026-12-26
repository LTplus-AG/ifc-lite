/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A docked panel can be closed with its own Close button at a common window
 * size and at its narrowest. In German the longer labels pushed the button
 * out of these four headers, where it was clipped. Found in the panel audit for #14517.
 * At the narrowest width, no other control of a sidebar panel may be cut off either (#15044, #15093).
 */
import { expect, test, type Page } from '@playwright/test';
import { WORKSPACE_PANELS, type WorkspacePanelId } from '../../apps/viewer/src/lib/panels/registry';
import type { ViewerState } from '../../apps/viewer/src/store';
import { packWitness } from './fixtures/palette-access-extension/pack';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

const PANELS = [
  { id: 'lens', close: 'Schließen' },
  { id: 'cost', close: 'Schließen' },
  { id: 'changes', close: 'Änderungen schließen' },
  { id: 'render', close: 'Rendering-Bereich schließen' },
] as const;

test.use({ viewport: { width: 1024, height: 768 } });

test('panels keep their Close button in reach in German', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
    localStorage.setItem('ifc-lite:locale', 'de');
  });
  await page.goto('/?model=/samples/hello-wall.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });

  // An active lens adds Clear to the Lens header, the case that lost Close first.
  await page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    state.setActiveLens(state.savedLenses[0].id);
  });

  for (const width of ['default', 'narrowest'] as const) {
    // The store keeps the width inside the limits the resize handle has.
    if (width === 'narrowest') await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
    for (const { id, close } of PANELS) {
      await page.evaluate((panel) => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(panel), id);
      const button = page.getByRole('button', { name: close, exact: true });
      await expect(button).toHaveCount(1);
      const inReach = () => button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const y = box.y + box.height / 2;
        return [box.left + 3, box.right - 3].every((x) => el.contains(document.elementFromPoint(x, y)));
      });
      await expect(async () => {
        const message = `${id} at its ${width} width shows Close`;
        expect(await inReach(), message).toBe(true);
        // Other header buttons can arrive after Close and push it out.
        await page.waitForTimeout(500);
        expect(await inReach(), message).toBe(true);
      }).toPass({ timeout: 10_000 });
      await button.click();
      await expect(button).toHaveCount(0);
    }
  }
});

/** On/off buttons of the panel itself, not those of its title bar or header (Split panel is one too). */
const PANEL_TOGGLE = '[data-detach-root] button[aria-pressed]:not([data-chrome-btn], [data-panel-action])';

/** Words of the found elements that run over more than one line. */
const splitWords = (elements: Element[]) => elements.flatMap((el) => {
  const words: string[] = [];
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const lines = [...range.getClientRects()].filter((part) => part.width > 0).map((part) => Math.round(part.top));
      if (new Set(lines).size > 1) words.push(match[0]);
    }
  }
  return words;
});

/** Sidebar panels without a Close of their own; their rail icon closes them. A new panel is expected to have one. */
const NO_CLOSE: readonly WorkspacePanelId[] = [
  'properties', 'appearance', 'assistant', 'collab', 'idsStudio', 'influx', 'layers', 'semantic',
];

/**
 * Counts a panel's controls and names those that are cut off unless they sit in
 * a strip that shows it scrolls sideways (`data-scroll-strip` with a fade), the
 * buttons whose own text overflows horizontally or vertically, bordered frames
 * that run past the panel, and non-control headings or text clipped by the edge
 * (#15044, #15093, #15094). Sections that can be folded are opened first. In a
 * shared text button, a word may only break if it is too long for a full line.
 * `within` is the panel to read, for one that has no detach root of its own.
 */
function readControls(within = '[data-detach-root]'): { loaded: boolean; count: number; hidden: string[] } {
  // A word split over two lines although it would fit on one, if the button took the whole row.
  // In a flex button the text has only the space beside the icon.
  const brokenWord = (button: HTMLElement): string | null => {
    const row = button.parentElement;
    if (!row) return null;
    const px = (style: CSSStyleDeclaration, ...names: string[]) => names.reduce((sum, name) => sum + (parseFloat(style.getPropertyValue(name)) || 0), 0);
    const style = getComputedStyle(button);
    const rowWidth = row.clientWidth - px(getComputedStyle(row), 'padding-left', 'padding-right');
    const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const beside = style.display.includes('flex')
        ? [...button.children].filter((child) => !child.contains(node) && child.getBoundingClientRect().width > 1) : [];
      const room = rowWidth - px(style, 'padding-left', 'padding-right', 'border-left-width', 'border-right-width')
        - beside.reduce((sum, child) => sum + child.getBoundingClientRect().width
          + px(getComputedStyle(child), 'margin-left', 'margin-right') + px(style, 'column-gap'), 0);
      for (const match of (node.textContent ?? '').matchAll(/[^\s\-\u2010-\u2015/.\u2026]+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const parts = [...range.getClientRects()].filter((part) => part.width > 0);
        if (new Set(parts.map((part) => Math.round(part.top))).size > 1 && parts.reduce((sum, part) => sum + part.width, 0) < room - 1) return match[0];
      }
    }
    return null;
  };
  const root = [...document.querySelectorAll(within)].filter((el) => el.getBoundingClientRect().width > 0).at(-1);
  if (!root) return { loaded: false, count: 0, hidden: [] };
  // The title bar is there before the panel, and a panel first shows a stand-in, with a Close of its own; an error screen is no panel either.
  const loaded = !root.querySelector('[data-panel-loading], [data-chunk-error]')
    && ([...root.children] as HTMLElement[]).some((part) => !part.querySelector('[data-chrome-btn]') && part.innerText.trim() !== '');
  for (const section of root.querySelectorAll('details')) section.open = true;

  const clipBounds = (el: HTMLElement, initialBox: DOMRect) => {
    let box = initialBox;
    let { left, right } = root.getBoundingClientRect();
    let scrolls = false;
    for (let parent = el.parentElement; parent && root.contains(parent); parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowX;
      if (overflow === 'visible') continue;
      const clip = parent.getBoundingClientRect();
      // Only a strip marked to show a sideways fade counts as reachable by scrolling (#15094),
      // and outer ancestors still have to keep the strip itself whole inside the panel.
      if (!scrolls && parent.hasAttribute('data-scroll-strip') && parent.hasAttribute('data-scroll-fade')
        && (overflow === 'auto' || overflow === 'scroll') && box.left - clip.left + parent.scrollLeft >= -1
        && parent.scrollWidth > parent.clientWidth + 1) {
        scrolls = true;
        box = clip;
        continue;
      }
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
    }
    return { box, left, right, scrolls };
  };

  const controlSelector = 'button, a[href], input, select, textarea, [role=switch], [role=tab], [role=combobox]';
  const hidden: string[] = [];
  let count = 0;
  for (const el of root.querySelectorAll<HTMLElement>(controlSelector)) {
    const rawBox = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rawBox.width < 4 || rawBox.height < 4 || style.visibility === 'hidden' || el.closest('.sr-only, [aria-hidden=true]')) continue;
    if (!el.closest('[data-chrome-btn]')) count++;
    const { box, left, right } = clipBounds(el, rawBox);
    const shown = Math.min(box.right, right) - Math.max(box.left, left);
    const name = el.getAttribute('aria-label') || el.innerText.trim() || el.tagName;
    if (shown < box.width - 2) hidden.push(`${name} (${Math.round(Math.max(0, shown))} of ${Math.round(box.width)} px)`);
    // `truncate` shortens a label on purpose, with an ellipsis.
    else if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 2 && style.textOverflow !== 'ellipsis') hidden.push(`${name} (text ${el.scrollWidth} of ${el.clientWidth} px)`);
    // A second wrapped line cut off or spilling out of a fixed-height button or tab (#15093).
    if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'tab') {
      // Measure the text itself: scrollHeight also counts an enlarged click area (`after:`).
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const overflowRect = [...range.getClientRects()].find((r) => r.width > 0.5 && r.height > 0.5 && (r.bottom > rawBox.bottom + 2 || r.top < rawBox.top - 2));
        if (overflowRect) {
          hidden.push(`${name} (vertical text outside box)`);
          break;
        }
      }
      // A label inside the button can cut its own text off while the button itself fits.
      const innerTexts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = innerTexts.nextNode(); node; node = innerTexts.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest('.sr-only, [aria-hidden=true]')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
        for (let label = node.parentElement; label && label !== el; label = label.parentElement) {
          const { overflowX, textOverflow } = getComputedStyle(label);
          if (overflowX === 'visible') continue;
          if (textOverflow === 'ellipsis') break;
          const clip = label.getBoundingClientRect();
          if (lines.some((r) => r.right > clip.right + 2 || r.left < clip.left - 2)) {
            hidden.push(`${name} (text cut off inside)`);
            break;
          }
        }
      }
    }
    const word = el.matches('.button-label') ? brokenWord(el) : null;
    if (word) hidden.push(`${name} (broken word: ${word})`);
  }

  // Bordered frames (switches, cards, fieldsets) that run past the panel's right edge (#15093).
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    if (el.matches(controlSelector)) continue;
    const style = getComputedStyle(el);
    if (parseFloat(style.borderRightWidth) <= 0 || style.borderRightStyle === 'none') continue;
    if (style.visibility === 'hidden' || el.closest('.sr-only, [aria-hidden=true]')) continue;
    const rawBox = el.getBoundingClientRect();
    if (rawBox.width < 4 || rawBox.height < 4) continue;
    const { box, left, right } = clipBounds(el, rawBox);
    const shown = Math.min(box.right, right) - Math.max(box.left, left);
    if (shown < box.width - 2) {
      const label = (el.innerText || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      hidden.push(`frame "${label}" (${Math.round(Math.max(0, shown))} of ${Math.round(box.width)} px)`);
    }
  }

  // Headings and non-control text clipped past the panel or card edge (#15093).
  const seenText = new Set<string>();
  const textWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
    const trimmed = node.textContent?.trim() ?? '';
    if (!trimmed) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest(controlSelector) || parent.closest('.sr-only, [aria-hidden=true]')) continue;
    const style = getComputedStyle(parent);
    if (style.visibility === 'hidden') continue;
    // Intentional single-line truncation with an ellipsis, or scrollable pre/code output.
    if (style.textOverflow === 'ellipsis' && style.overflowX !== 'visible') continue;
    const pre = parent.closest('pre');
    if (pre && ['auto', 'scroll'].includes(getComputedStyle(pre).overflowX)) continue;
    const parentBox = parent.getBoundingClientRect();
    if (parentBox.width < 2 || parentBox.height < 2) continue;
    const { left, right, scrolls } = clipBounds(parent, parentBox);
    if (scrolls) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width < 0.5 || rect.height < 0.5) continue;
      if (rect.right > right + 2 || rect.left < left - 2) {
        const snippet = trimmed.replace(/\s+/g, ' ').slice(0, 40);
        if (!seenText.has(snippet)) {
          seenText.add(snippet);
          const over = Math.round(Math.max(rect.right - right, left - rect.left));
          hidden.push(`text "${snippet}" (${over} px past edge)`);
        }
        break;
      }
    }
  }

  return { loaded, count, hidden };
}

/** The controls once the panel has loaded and two readings in a row agree: some rows arrive late. Names what is wrong. */
async function controlProblems(page: Page, where: string): Promise<string[]> {
  let reading = '';
  let controls = await page.evaluate(readControls, undefined);
  for (let i = 0; i < 30; i++) {
    const before = reading;
    reading = JSON.stringify(controls);
    if (controls.loaded && controls.count > 0 && reading === before) {
      return controls.hidden.length > 0 ? [`${where}: cut off: ${controls.hidden.join(', ')}`] : [];
    }
    await page.waitForTimeout(300);
    controls = await page.evaluate(readControls, undefined);
  }
  return [`${where}: ${!controls.loaded ? 'the panel did not load' : controls.count === 0 ? 'no controls found' : 'the controls did not settle'}`];
}

test.describe('narrowest sidebar', () => {
  test.use({ viewport: { width: 900, height: 800 } });

  // Many rows only appear with a selection or a result, so the panels below never show them.
  test('buttons that share a row stay inside the panel (#15093)', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
    await page.goto('/');
    await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__));
    await page.evaluate(() => {
      globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0);
      globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('changeSets');
    });
    const sample = page.locator('[data-detach-root] .button-label').first();
    await expect(sample).toBeVisible();
    const rows = await sample.evaluate((button) => {
      const root = button.closest('[data-detach-root]')!;
      const element = (tag: string, className: string, ...content: (Node | string)[]) => {
        const node = document.createElement(tag);
        node.className = className;
        node.append(...content);
        return node;
      };
      const textButton = (className: string, ...content: (Node | string)[]) =>
        element('button', `${button.className} ${className}`, ...content);
      const measure = (className: string, first: HTMLElement, second: HTMLElement) => {
        const line = element('div', className, first, second);
        root.append(line);
        const [a, b, panel] = [first, second, root].map((node) => node.getBoundingClientRect());
        return {
          stacked: b.top >= a.bottom,
          inside: Math.min(a.left, b.left) >= panel.left - 1 && Math.max(a.right, b.right) <= panel.right + 1,
          apart: b.top >= a.bottom || b.left >= a.right,
          secondWhole: b.width > 0 && second.scrollWidth <= second.clientWidth + 1,
        };
      };
      const swatch = element('span', 'h-3 w-3');
      const label = element('span', 'min-w-0 truncate', 'Zusammenführungseinstellungen');
      return {
        equal: measure('flex gap-2', textButton('flex-1', swatch, 'Wiederherstellen'), textButton('flex-1', 'Zusammenführen')),
        swatch: Math.round(swatch.getBoundingClientRect().width),
        count: measure('flex h-8 items-center gap-1', textButton('min-w-0 flex-1', label), element('div', 'shrink-0 text-xs', '1234')),
        shortened: label.scrollWidth > label.clientWidth && label.clientWidth > 0,
        icon: measure('flex items-center gap-1', textButton('', 'Wiederherstellen'), element('button', 'h-7 w-7 shrink-0')),
      };
    });
    const whole = { inside: true, apart: true, secondWhole: true };
    expect(rows).toEqual({
      equal: { ...whole, stacked: true },
      swatch: 12,
      count: { ...whole, stacked: false },
      shortened: true,
      icon: { ...whole, stacked: expect.any(Boolean) },
    });
  });

  test('populated installed extension actions wrap and ModelSelector keeps its keyboard focus ring visible (#15094)', async ({ page }) => {
    const packed = await packWitness();
    const owner = 'org.ifclite.e2e.palette-access';
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
      localStorage.setItem('ifc-lite:locale', 'en');
    });
    await page.goto('/?lang=en');
    await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__));

    // Install a real .iflx bundle so Extensions renders its populated row with all 4 actions (including AI Fork).
    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('extensions'));
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await (await chooserPromise).setFiles(packed.upload);
    const consent = page.getByRole('dialog', { name: `Install ${owner} v1.0.0?`, exact: true });
    await expect(consent).toBeVisible();
    await consent.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(consent).toBeHidden();

    const row = page.locator('[data-detach-root] li').filter({ hasText: owner });
    await expect(row).toBeVisible();
    const actionLocator = row.locator('button, [role=switch]');
    await expect(actionLocator).toHaveCount(4);

    // Ordinary width (1440×900, default sidebar): all 4 actions sit on one line beside the extension id.
    const normalRow = await row.evaluate((item) => {
      const idBox = item.querySelector('.font-mono')!.getBoundingClientRect();
      const boxes = [...item.querySelectorAll<HTMLElement>('button, [role=switch]')].map((el) => el.getBoundingClientRect());
      const centers = boxes.map((b) => b.top + b.height / 2);
      return {
        actionCount: boxes.length,
        singleActionLine: Math.max(...centers) - Math.min(...centers) <= 2,
        besideId: Math.min(...boxes.map((b) => b.left)) >= idBox.right - 1,
      };
    });
    expect(normalRow).toEqual({ actionCount: 4, singleActionLine: true, besideId: true });
    expect((await page.evaluate(readControls, undefined)).hidden).toEqual([]);

    // Narrowest sidebar (900×800, 126 px pane): all 4 installed-extension controls stay whole and reachable.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
    await expect(row).toBeVisible();
    await expect(async () => {
      const rootWidth = await row.evaluate((item) => item.closest('[data-detach-root]')?.getBoundingClientRect().width ?? 0);
      expect(rootWidth).toBeGreaterThan(0);
      expect(rootWidth).toBeLessThanOrEqual(127);
      const narrowExt = await page.evaluate(readControls, undefined);
      expect(narrowExt.count).toBeGreaterThanOrEqual(4);
      expect(narrowExt.hidden).toEqual([]);
    }).toPass({ timeout: 10_000 });
    const narrowActionsReachable = await row.evaluate((item) => {
      const root = item.closest('[data-detach-root]')!.getBoundingClientRect();
      return [...item.querySelectorAll<HTMLElement>('button, [role=switch]')].map((el) => {
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return b.width > 0 && b.left >= root.left - 1 && b.right <= root.right + 1 && Boolean(hit && el.contains(hit));
      });
    });
    expect(narrowActionsReachable).toEqual([true, true, true, true]);

    // Assistant ModelSelector with a long model name keeps its outer keyboard focus ring unclipped at both widths.
    await page.evaluate(() => {
      const store = globalThis.__ifc_lite_viewer_store__.getState();
      store.setChatActiveModel('claude-sonnet-5-5');
      store.showWorkspacePanel('assistant');
    });
    const selector = page.locator('[data-detach-root] form [role="combobox"]').filter({ hasText: 'Claude Sonnet 5.5' });
    await expect(selector).toBeVisible();

    for (const mode of ['narrowest', 'normal'] as const) {
      if (mode === 'normal') {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().resetSidebarLayout());
      }
      await page.locator('[data-detach-root] form select').first().focus();
      for (let step = 0; step < 5; step++) {
        await page.keyboard.press('Tab');
        if (await selector.evaluate((el) => document.activeElement === el)) break;
      }
      const focusState = await selector.evaluate((trigger) => {
        const root = trigger.closest('[data-detach-root]')!;
        const rootBox = root.getBoundingClientRect();
        const box = trigger.getBoundingClientRect();
        const style = getComputedStyle(trigger);
        const clipped: string[] = [];
        for (let p = trigger.parentElement; p && root.contains(p); p = p.parentElement) {
          const ps = getComputedStyle(p);
          const clip = p.getBoundingClientRect();
          if (ps.overflowX !== 'visible' && (box.left - clip.left < 1 || clip.right - box.right < 1)) clipped.push(`x:${p.className}`);
          if (ps.overflowY !== 'visible' && (box.top - clip.top < 1 || clip.bottom - box.bottom < 1)) clipped.push(`y:${p.className}`);
        }
        const label = trigger.querySelector<HTMLElement>('span span') ?? trigger.querySelector<HTMLElement>('span');
        return {
          focused: document.activeElement === trigger,
          insideRoot: box.left >= rootBox.left - 1 && box.right <= rootBox.right + 1,
          hasFocusRing: style.boxShadow !== 'none',
          labelVisible: Boolean(label && label.clientWidth > 0),
          clipped,
        };
      });
      expect(focusState, `ModelSelector keyboard focus at ${mode} width`).toEqual({
        focused: true,
        insideRoot: true,
        hasFocusRing: true,
        labelVisible: true,
        clipped: [],
      });
      expect((await page.evaluate(readControls, undefined)).hidden).toEqual([]);
    }
  });

  for (const locale of ['en', 'de', 'fr', 'it', 'ru']) {
    test(`every sidebar panel keeps Close and its other controls whole, ${locale} (#14795, #15044, #15093, #15094)`, async ({ page }) => {
      await page.addInitScript((language) => {
        localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
        localStorage.setItem('ifc-lite:locale', language);
      }, locale);
      // Georeferenced, so Properties shows its location buttons.
      await page.goto('/?model=/samples/building-architecture.ifc');
      await page.waitForFunction(() => {
        const state = globalThis.__ifc_lite_viewer_store__?.getState();
        return Boolean(state && state.models.size > 0 && !state.loading);
      }, null, { timeout: 120_000 });
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));

      const problems: string[] = [];
      for (const { id } of WORKSPACE_PANELS.filter((panel) => panel.region === 'side')) {
        await page.evaluate((panel) => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(panel), id);
        // First, so that Close is the panel's own and not the one of its stand-in.
        problems.push(...await controlProblems(page, id));
        const read = () => page.evaluate((panel) => {
          if (globalThis.__ifc_lite_viewer_store__.getState().sidebarActivePanel !== panel) return 'did not open';
          const button = document.querySelector('[data-detach-root] button:has(svg.lucide-x)');
          if (!button) return 'has no Close';
          const box = button.getBoundingClientRect();
          const y = box.y + box.height / 2;
          return [box.left + 3, box.right - 3].every((x) => button.contains(document.elementFromPoint(x, y))) ? 'ok' : 'Close is cut off';
        }, id);
        const wanted = NO_CLOSE.includes(id) ? 'has no Close' : 'ok';
        // Two equal readings in a row: other header buttons can arrive after Close and push it out.
        let state = '';
        let settled = false;
        for (let i = 0; i < 20; i++) {
          const before = state;
          state = await read();
          settled = state === wanted && before === wanted;
          if (settled) break;
          await page.waitForTimeout(300);
        }
        if (!settled) problems.push(`${id}: ${state === wanted ? 'Close does not settle' : state}`);
      }

      // Expanded / populated checks and narrow-width readability for #15093 on the already-loaded model.
      // 1. Clash Hard / Clearance mode switch: localized labels outside English.
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('clash'));
      await expect(page.locator(PANEL_TOGGLE).first()).toBeVisible({ timeout: 15_000 });
      const clashModes = await page.locator(PANEL_TOGGLE).evaluateAll((buttons) =>
        buttons.slice(0, 2).map((b) => (b.textContent ?? '').trim()),
      );
      expect(clashModes.filter(Boolean), 'clash: both mode buttons found').toHaveLength(2);
      if (locale !== 'en' && clashModes.some((s) => ['hard', 'clearance'].includes(s.toLowerCase()))) {
        problems.push(`clash: mode labels stayed English (${clashModes.join(' / ')})`);
      }

      // 2. Lens card names stay readable (not shrunk to 1-2 letters) at narrowest width.
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('lens'));
      await expect(page.locator(PANEL_TOGGLE).first()).toBeVisible({ timeout: 15_000 });
      const lensNameWidth = await page.locator(PANEL_TOGGLE).first().evaluate((btn) => {
        const nameEl = btn.querySelector<HTMLElement>('.font-bold');
        return nameEl ? Math.round(nameEl.getBoundingClientRect().width) : 0;
      });
      if (lensNameWidth < 50) problems.push(`lens: card name squeezed to ${lensNameWidth} px`);

      const lensSplit = await page.locator(`${PANEL_TOGGLE} .font-bold`).evaluateAll(splitWords);
      if (lensSplit.length > 0) problems.push(`lens: names split inside a word: ${lensSplit.join(', ')}`);
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('solarAnalysis'));
      const solarTitle = page.locator('[data-detach-root] h2');
      await expect(solarTitle).toHaveCount(1, { timeout: 15_000 });
      const solarSplit = await solarTitle.evaluateAll(splitWords);
      if (solarSplit.length > 0) problems.push(`solarAnalysis: title split inside a word: ${solarSplit.join(', ')}`);

      // 3. Zones new-set input stays wide enough to read what is typed at narrowest width.
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('zones'));
      const zonesInput = page.locator('[data-detach-root] input').first();
      await expect(zonesInput).toBeVisible({ timeout: 15_000 });
      const zonesInputWidth = await zonesInput.evaluate((el) => Math.round(el.getBoundingClientRect().width));
      if (zonesInputWidth < 80) problems.push(`zones: new-set input squeezed to ${zonesInputWidth} px`);

      // 4. Sources provider word "Autodesk" stays unbroken on one line at narrowest width.
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('sources'));
      const autodeskRow = page.locator('[data-detach-root]').getByText(/Autodesk/, { exact: false }).first();
      await expect(autodeskRow).toBeVisible({ timeout: 15_000 });
      const autodeskLines = await autodeskRow.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          const idx = text.indexOf('Autodesk');
          if (idx < 0) continue;
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + 'Autodesk'.length);
          return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
        }
        return 0;
      });
      if (autodeskLines !== 1) problems.push(`sources: "Autodesk" wrapped across ${autodeskLines} lines`);

      // 5. Site tabs keep Russian "Расположение" and French "Environnement" on a single line.
      if (locale === 'ru' || locale === 'fr') {
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('site'));
        const tabWord = locale === 'ru' ? 'Расположение' : 'Environnement';
        const tabEl = page.locator('[data-detach-root] [role="tab"]').filter({ hasText: tabWord }).first();
        await expect(tabEl).toBeVisible({ timeout: 15_000 });
        const tabWordLines = await tabEl.evaluate((el, word) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent ?? '';
            const idx = text.indexOf(word);
            if (idx < 0) continue;
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + word.length);
            return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
          }
          return 0;
        }, tabWord);
        if (tabWordLines !== 1) problems.push(`site: "${tabWord}" tab wrapped across ${tabWordLines} lines`);
      }

      // 6. Validation manual checklist (answering + editing) at narrowest width.
      await page.evaluate(() => {
        const store = globalThis.__ifc_lite_viewer_store__.getState();
        store.newManualChecklist();
        const groupId = store.addManualGroup('Fire safety');
        if (groupId) store.addManualItem(groupId, 'Fire rating doors');
        store.showWorkspacePanel('validation');
      });
      await expect(page.locator('[data-testid="manual-check"]')).toHaveCount(1, { timeout: 15_000 });
      // The last row under the tabs must show without scrolling while the sections are folded (readControls opens them).
      const savedReports = page.locator('[data-saved-validation-reports] summary');
      await expect.soft(savedReports, `saved reports below the validation tabs, ${locale}`).toBeInViewport({ ratio: 0.95 });
      if (locale === 'de') {
        const verdictSplit = await page.locator('[data-testid="manual-check"] fieldset button').evaluateAll(splitWords);
        if (verdictSplit.length > 0) problems.push(`validation: answers split inside a word: ${verdictSplit.join(', ')}`);
      }
      const manualAnswering = await page.evaluate(readControls, undefined);
      if (manualAnswering.hidden.length > 0) problems.push(`validation manual answering: ${manualAnswering.hidden.join(', ')}`);
      const editToggle = page.locator('[data-detach-root] button[aria-pressed]:has(svg.lucide-pencil)');
      await expect(editToggle).toHaveCount(1);
      await editToggle.click();
      await expect(page.locator('[data-testid="manual-check-edit"]')).toHaveCount(1);
      const manualEditing = await page.evaluate(readControls, undefined);
      if (manualEditing.hidden.length > 0) problems.push(`validation manual editing: ${manualEditing.hidden.join(', ')}`);
      await editToggle.click();
      await expect(page.locator('[data-testid="manual-check"]')).toHaveCount(1);
      // A long group name can be read in full, and the counter of a long list fits.
      await page.evaluate(() => {
        const store = globalThis.__ifc_lite_viewer_store__.getState();
        const groupId = store.addManualGroup('Fire doors and escape routes, IfcBuildingElementProxyInspection');
        for (let i = 0; groupId && i < 100; i++) store.addManualItem(groupId, `Door ${i + 1}`);
      });
      await expect(page.locator('[data-testid="manual-check"]')).toHaveCount(101);
      const groupNames = page.locator('[data-testid="manual-group"] h3');
      await expect(groupNames).toHaveCount(2);
      const shortened = await groupNames.evaluateAll((names) => names.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
      if (shortened.length > 0) problems.push(`validation: group name shortened: ${shortened.join(', ')}`);
      problems.push(...await controlProblems(page, 'validation, long checklist'));

      // 6b. Properties: georeferenced model with globe enabled shows WorldViewSettings + GlobePlacementControl (#15240).
      // Return HTTP 404 with CORS for external terrain tiles so GroundHeightReader settles once as final `no-data` without retrying.
      await page.route('https://tiles.mapterhorn.com/**', (route) => route.fulfill({
        status: 404,
        headers: { 'access-control-allow-origin': '*' },
      }));
      await page.evaluate(() => {
        const store = globalThis.__ifc_lite_viewer_store__.getState();
        const modelId = [...store.models.keys()][0];
        if (modelId) {
          store.setCesiumSourceModelId(modelId);
          store.setCesiumEnabled(true);
        }
        store.showWorkspacePanel('properties');
      });
      const globeRadiogroup = page.locator('[data-detach-root] fieldset[role="radiogroup"]:has(input[value="exact"])');
      await expect(globeRadiogroup).toBeVisible({ timeout: 15_000 });
      const globeRowGeometry = () => globeRadiogroup.evaluate((group) => {
        const label = group.previousElementSibling;
        if (!label) return null;
        const panelWidth = Math.round(group.closest('[data-detach-root]')?.getBoundingClientRect().width ?? 0);
        const groupBox = group.getBoundingClientRect();
        const rects: Array<{ left: number; right: number; top: number; bottom: number }> = [];
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            if (r.width > 0.5 && r.height > 0.5) rects.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
          }
        }
        if (rects.length === 0) return null;
        const textLeft = Math.min(...rects.map((r) => r.left));
        const textRight = Math.max(...rects.map((r) => r.right));
        const textBottom = Math.max(...rects.map((r) => r.bottom));
        const textTop = Math.min(...rects.map((r) => r.top));
        const overlapsSwitch = rects.some((r) =>
          r.right > groupBox.left + 1 && r.left < groupBox.right - 1 && r.bottom > groupBox.top + 1 && r.top < groupBox.bottom - 1);
        const stackedAbove = textBottom <= groupBox.top + 1;
        const sideBySide = !overlapsSwitch && textRight <= groupBox.left + 1 && textBottom > groupBox.top && textTop < groupBox.bottom;
        const box = `panel=${panelWidth}px label=[${Math.round(textLeft)},${Math.round(textTop)}..${Math.round(textRight)},${Math.round(textBottom)}] switch=[${Math.round(groupBox.left)},${Math.round(groupBox.top)}..${Math.round(groupBox.right)},${Math.round(groupBox.bottom)}]`;
        return { overlapsSwitch, stackedAbove, sideBySide, box };
      });
      problems.push(...await controlProblems(page, 'properties, globe placement'));
      const narrowGlobeGeo = await globeRowGeometry();
      if (!narrowGlobeGeo?.stackedAbove || narrowGlobeGeo.overlapsSwitch) {
        problems.push(`properties, globe placement: label was not stacked cleanly above switch when narrow (${narrowGlobeGeo?.box ?? 'missing'})`);
      }
      if (locale === 'de') {
        // 800 px window (112 px pane): OrthogonalHeight button/checkbox and stacked inspector rows stay readable inside the pane.
        // Wait for the terrain query to settle as a final (non-retrying) source before seeding 9.5 so nothing can overwrite it later.
        await page.waitForFunction(() => {
          const src = globalThis.__ifc_lite_viewer_store__.getState().cesiumTerrainSource;
          return src !== null && (src.ok || src.reason !== 'unavailable');
        }, null, { timeout: 15_000 });
        await page.evaluate(() => {
          const store = globalThis.__ifc_lite_viewer_store__.getState();
          if (store.cesiumTerrainHeight === null) store.setCesiumTerrainHeight(9.5);
          if (store.cesiumTerrainSaveHeight === null) store.setCesiumTerrainSaveHeight(9.5);
        });
        await page.setViewportSize({ width: 800, height: 800 });
        await expect.poll(() => page.locator('[data-detach-root]').first().evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(120);
        const orthoButton = page.locator('[data-detach-root] button').filter({ hasText: 'OrthogonalHeight' });
        await expect(orthoButton).toBeVisible({ timeout: 5_000 });
        problems.push(...await controlProblems(page, 'properties, globe placement 800px'));
        await expect(orthoButton).toBeVisible({ timeout: 5_000 });
        const narrowKvProblems = await page.locator('[data-detach-root] .inspector-kv').evaluateAll((rows) =>
          rows.flatMap((row) => {
            const key = row.children[0] as HTMLElement | undefined;
            const val = row.children[1] as HTMLElement | undefined;
            if (!key || !val) return [];
            const keyBox = key.getBoundingClientRect();
            const valBox = val.getBoundingClientRect();
            if (keyBox.width < 4 || valBox.width < 4) return [];
            const name = (key.textContent ?? '').trim();
            const issues: string[] = [];
            if (keyBox.bottom > valBox.top + 1) issues.push(`${name}: key not stacked above value`);
            if (keyBox.width < 60) issues.push(`${name}: key squeezed to ${Math.round(keyBox.width)} px`);
            if (getComputedStyle(key).textOverflow !== 'ellipsis' && key.scrollWidth > key.clientWidth + 1) {
              issues.push(`${name}: key clipped (${key.scrollWidth} > ${key.clientWidth} px)`);
            }
            return issues;
          }),
        );
        if (narrowKvProblems.length > 0) problems.push(`properties, globe placement 800px: ${narrowKvProblems.join(', ')}`);
        // ~256 px boundary (just above @max-3xs/panel): real label text ranges must not overlap the radio group.
        await page.setViewportSize({ width: 1000, height: 800 });
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(26));
        await expect.poll(() => page.locator('[data-detach-root]').first().evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(256);
        const at256GlobeGeo = await globeRowGeometry();
        if (!at256GlobeGeo || at256GlobeGeo.overlapsSwitch) {
          problems.push(`properties, globe placement 256px: label text overlapped switch (${at256GlobeGeo?.box ?? 'missing'})`);
        }
        problems.push(...await controlProblems(page, 'properties, globe placement 256px'));
        await page.setViewportSize({ width: 900, height: 800 });
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
      }
      if (locale === 'it') {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().resetSidebarLayout());
        await expect(globeRadiogroup).toBeVisible({ timeout: 15_000 });
        problems.push(...await controlProblems(page, 'properties normal width, globe placement'));
        const itNormalGeo = await globeRowGeometry();
        if (!itNormalGeo || itNormalGeo.overlapsSwitch || (!itNormalGeo.sideBySide && !itNormalGeo.stackedAbove)) {
          problems.push(`properties normal width: Italian globe placement label text overlapped switch (${itNormalGeo?.box ?? 'missing'})`);
        }
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setCesiumEnabled(false));
      }

      // 7. Normal width (1440×900, default sidebar): touched panels keep single-row desktop layout.
      if (locale === 'en' || locale === 'de') {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().resetSidebarLayout());
        for (const panelId of ['properties', 'validation', 'clash', 'lens', 'zones', 'sources', 'appearance', 'assistant', 'solarAnalysis', 'site'] as const) {
          await page.evaluate((id) => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(id), panelId);
          problems.push(...await controlProblems(page, `${panelId} normal width`));
          if (panelId === 'properties') {
            await expect(globeRadiogroup).toBeVisible({ timeout: 15_000 });
            const normalGlobeGeo = await globeRowGeometry();
            if (!normalGlobeGeo || normalGlobeGeo.overlapsSwitch || !normalGlobeGeo.sideBySide) {
              problems.push(`properties normal width: globe placement label and switch did not stay on one row without overlap (${normalGlobeGeo?.box ?? 'missing'})`);
            }
            await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setCesiumEnabled(false));
          }
          if (panelId === 'validation') {
            const nameWidth = await page.locator('[data-validation-panel] input[aria-label]:not([type=file])').first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
            if (nameWidth < 90) problems.push(`validation normal width: checklist name squeezed to ${nameWidth} px`);
          }
        }
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('zones'));
        const zonesNormalSingleRow = await page.locator('[data-detach-root] input').first().evaluate((input) => {
          const btn = input.parentElement?.querySelector('button');
          if (!btn) return false;
          const a = input.getBoundingClientRect();
          const b = btn.getBoundingClientRect();
          return Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) <= 3 && b.left >= a.right - 1;
        });
        if (!zonesNormalSingleRow) problems.push('zones normal width: input and Add button did not stay on one row');
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('clash'));
        const clashNormalSingleRow = await page.locator(PANEL_TOGGLE).evaluateAll((buttons) => {
          if (buttons.length < 2) return false;
          const [a, b] = buttons.slice(0, 2).map((el) => el.getBoundingClientRect());
          return Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) <= 3 && b.left >= a.right - 1;
        });
        if (!clashNormalSingleRow) problems.push('clash normal width: mode buttons did not stay on one row');
      }

      expect(problems).toEqual([]);
    });
  }

  for (const locale of ['de', 'ru']) {
    test(`a split sidebar and one between narrowest and normal width keep their content whole, ${locale} (#15093)`, async ({ page }) => {
      await page.addInitScript((language) => {
        localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
        localStorage.setItem('ifc-lite:locale', language);
      }, locale);
      await page.goto('/?model=/samples/hello-wall.ifc');
      await page.waitForFunction(() => {
        const state = globalThis.__ifc_lite_viewer_store__?.getState();
        return Boolean(state && state.models.size > 0 && !state.loading);
      }, null, { timeout: 120_000 });
      const problems: string[] = [];

      // A lens of one's own has all three actions; none may lie over what switches the lens on.
      const coveredLensTexts = () => page.locator('[data-detach-root] button[aria-pressed]:has(.font-bold)').evaluateAll((toggles) => toggles
        .filter((toggle) => toggle.parentElement?.querySelector('svg.lucide-trash-2'))
        .map((toggle) => {
          toggle.scrollIntoView({ block: 'center' });
          return [...toggle.querySelectorAll(':scope > span:last-child, .font-bold')].filter((text) => {
            const range = document.createRange();
            range.selectNodeContents(text);
            return [...range.getClientRects()].some((line) => [line.left + 1, line.left + line.width / 2, line.right - 1]
              .some((x) => !toggle.contains(document.elementFromPoint(x, line.top + line.height / 2))));
          }).map((text) => text.textContent).concat([...toggle.querySelectorAll('svg')].filter((icon) => {
            const box = icon.getBoundingClientRect();
            return [box.left + 1, box.right - 1].some((x) => !toggle.contains(document.elementFromPoint(x, box.top + box.height / 2)));
          }).map(() => 'icon'));
        }));
      const ownLens = page.locator('[data-detach-root] button:has(svg.lucide-trash-2)');

      // Split: the lower panel, here Validation with nothing opened yet, wraps and scrolls like the upper one.
      await page.evaluate(() => {
        const store = globalThis.__ifc_lite_viewer_store__.getState();
        store.setSidebarWidthPct(0);
        for (const lens of store.savedLenses.filter(({ rules }) => rules.length > 0).slice(0, 1)) store.duplicateLens(lens.id);
        store.showWorkspacePanel('lens');
        store.setSidebarSecondaryPanel('validation');
      });
      const newChecklist = page.getByTestId('validation-entry-manual').getByRole('button').first();
      await expect(newChecklist).toBeAttached({ timeout: 20_000 });
      const lower = await page.evaluate(readControls, '[data-validation-panel]');
      if (lower.count === 0) problems.push('split: no controls found in the lower panel');
      if (lower.hidden.length > 0) problems.push(`split, lower panel: ${lower.hidden.join(', ')}`);
      // Content past the end of a box that clips and cannot scroll is out of reach.
      const clippedBy = await newChecklist.evaluate((button) => {
        for (let box = button.parentElement; box && !box.matches('.panel-container'); box = box.parentElement) {
          if (getComputedStyle(box).overflowY === 'hidden' && box.scrollHeight > box.clientHeight + 1) return box.scrollHeight - box.clientHeight;
        }
        return 0;
      });
      if (clippedBy > 0) problems.push(`split, lower panel: ${clippedBy} px of the entries cannot be scrolled to`);

      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarSecondaryPanel(null));
      const pane = page.locator('[data-detach-root]').first();
      const paneWidth = () => pane.evaluate((el) => el.getBoundingClientRect().width);
      await expect(ownLens).toHaveCount(1, { timeout: 20_000 });
      // A smaller window makes the narrowest sidebar narrower still, as a classic scrollbar does.
      await page.setViewportSize({ width: 800, height: 800 });
      await expect.poll(paneWidth).toBeLessThan(120);
      expect(await coveredLensTexts(), 'lens texts or icon under an action, 800 px window').toEqual([[]]);
      await page.setViewportSize({ width: 900, height: 800 });
      await expect.poll(paneWidth).toBeGreaterThan(120);
      expect(await coveredLensTexts(), 'lens texts or icon under an action, narrowest').toEqual([[]]);

      // The narrow layout applies up to 256 px, the default width in a 1024 px window included.
      for (let pct = 15; pct < 40 && await paneWidth() < 220; pct++) {
        await page.evaluate((next) => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(next), pct);
        await page.waitForTimeout(50);
      }
      expect(await paneWidth()).toBeGreaterThan(205);
      expect(await paneWidth()).toBeLessThan(250);
      expect(await coveredLensTexts(), 'lens texts under an action, 220 px').toEqual([[]]);
      for (const id of ['lens', 'solarAnalysis', 'validation', 'clash', 'zones', 'site', 'loadReport', 'sources'] as const) {
        await page.evaluate((panel) => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(panel), id);
        problems.push(...await controlProblems(page, `${id} at 220 px`));
      }

      // With a second model, a checklist gets a model picker, as wide as the longest file name if nothing limits it.
      await page.evaluate(() => {
        const store = globalThis.__ifc_lite_viewer_store__.getState();
        const [model] = store.models.values();
        store.addModel({ ...model, id: 'second-model', name: 'office-building-architecture-existing-floors.ifc' });
        store.newManualChecklist();
        const group = store.addManualGroup('Fire safety');
        if (group) store.addManualItem(group, 'Fire rating doors');
        store.showWorkspacePanel('validation');
      });
      await expect(page.locator('[data-validation-panel] select:has(option[value="second-model"])')).toHaveCount(1, { timeout: 15_000 });
      problems.push(...await controlProblems(page, 'validation with two models at 220 px'));
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
      await expect.poll(paneWidth).toBeLessThan(130);
      problems.push(...await controlProblems(page, 'validation with two models, narrowest'));

      // Without a georeferenced model, Solar analysis asks for the location in a form of its own.
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('solarAnalysis'));
      await expect(page.locator('[data-detach-root] form button[type=submit]').first()).toBeAttached({ timeout: 20_000 });
      problems.push(...await controlProblems(page, 'solarAnalysis without a location, narrowest'));
      expect(problems).toEqual([]);
    });
  }
});

/**
 * Controls and texts of the shown panels that no scrolling brings into view (#14517). Every
 * scroller moves its contents by what is left of its scroll range, and every box that clips must
 * then still show them. Measured at the first and last 24 px, as a long text may exceed its
 * scroller. Folded sections are opened first.
 */
function outOfReach(): { loaded: boolean; count: number; hidden: string[] } {
  const roots = [...document.querySelectorAll<HTMLElement>('.panel-container, [data-detach-root]')]
    .filter((el) => el.getBoundingClientRect().width > 0 && !el.parentElement?.closest('.panel-container, [data-detach-root]'));
  const loaded = roots.length > 0 && !document.querySelector('[data-panel-loading], [data-chunk-error]');
  const hidden: string[] = [];
  let count = 0;
  for (const root of roots) {
    for (const section of root.querySelectorAll('details')) section.open = true;
    for (const el of root.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, h3, p, [role=switch], [role=tab]')) {
      const rect = el.getBoundingClientRect();
      if (rect.height < 4 || !el.checkVisibility({ visibilityProperty: true }) || el.closest('.sr-only, [aria-hidden=true]')) continue;
      count++;
      const strip = Math.min(rect.height, 24);
      const short = Math.max(...[rect.top, rect.bottom - strip].map((start) => {
        // Where scrolling can put the upper edge of this strip, inside every box so far.
        let from = start;
        let to = start;
        for (let box = el.parentElement; box && box !== document.documentElement; box = box.parentElement) {
          const { overflowY } = getComputedStyle(box);
          if (overflowY === 'visible') continue;
          if (overflowY === 'auto' || overflowY === 'scroll') {
            from -= box.scrollHeight - box.clientHeight - box.scrollTop;
            to += box.scrollTop;
          }
          const clip = box.getBoundingClientRect();
          from = Math.max(from, clip.top);
          to = Math.min(to, clip.bottom - strip);
          if (from - to > 2) return from - to;
        }
        return Math.max(from, 0) - Math.min(to, innerHeight - strip);
      }));
      if (short > 2) {
        const name = (el.getAttribute('aria-label') || el.innerText || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
        hidden.push(`${name} (${Math.round(short)} px short)`);
      }
    }
  }
  return { loaded, count, hidden };
}

/** Out-of-reach contents once two readings in a row agree. */
async function reachProblems(page: Page, where: string): Promise<string[]> {
  let before = '';
  for (let i = 0; i < 30; i++) {
    const reading = await page.evaluate(outOfReach);
    const now = JSON.stringify(reading);
    if (reading.loaded && reading.count > 0 && now === before) {
      return reading.hidden.length > 0 ? [`${where}: out of reach: ${reading.hidden.join(', ')}`] : [];
    }
    before = now;
    await page.waitForTimeout(300);
  }
  return [`${where}: the panel did not load or settle`];
}

test.describe('low window', () => {
  test('a control counts as in reach only where scrolling can bring it into view', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 620 });
    const button = (name: string) => `<button style="display:block;height:24px">${name}</button>`;
    const scroller = (height: number, name: string) =>
      `<div style="height:${height}px;overflow-y:auto">${button(`${name} first`)}<div style="height:900px"></div>${button(`${name} last`)}</div>`;
    const panel = (top: number, overflow: string, content: string) =>
      `<div class="panel-container" style="position:absolute;top:${top}px;width:300px;height:200px;overflow-y:${overflow}">${content}</div>`;
    await page.setContent(
      panel(0, 'hidden', scroller(200, 'whole scroller'))
      + panel(200, 'hidden', scroller(400, 'cut scroller'))
      + panel(400, 'auto', scroller(400, 'nested scroller')),
    );
    expect((await page.evaluate(outOfReach)).hidden).toEqual(['cut scroller last (200 px short)']);
  });

  for (const { name, height, split } of [
    { name: '1280x620', height: 620, split: false },
    { name: 'lower half of a split sidebar at 1280x720', height: 720, split: true },
  ]) {
    test(`every panel can be scrolled to its last control, ${name} (#14517)`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height });
      await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
      await page.goto('/?model=/samples/building-architecture.ifc');
      await page.waitForFunction(() => {
        const state = globalThis.__ifc_lite_viewer_store__?.getState();
        return Boolean(state && state.models.size > 0 && !state.loading);
      }, null, { timeout: 120_000 });
      const show = (id: WorkspacePanelId) => page.evaluate(({ panel, below }) => {
        const store = globalThis.__ifc_lite_viewer_store__.getState();
        store.showWorkspacePanel(below ? (panel === 'lens' ? 'zones' : 'lens') : panel);
        if (below) store.setSidebarSecondaryPanel(panel);
      }, { panel: id, below: split });

      const problems: string[] = [];
      // Properties gets its own scroller and test in #15095; Hierarchy is not a sidebar panel.
      // The bottom strip stays open once shown, which leaves the panels after it about 180 px.
      for (const { id } of WORKSPACE_PANELS.filter((panel) => panel.id !== 'properties' && (panel.region === 'side' || (!split && panel.region === 'bottom')))) {
        await show(id);
        // The assistant beside the script loads after the editor.
        if (id === 'script') await expect(page.locator('[data-chat-messages]')).toBeVisible({ timeout: 20_000 });
        problems.push(...await reachProblems(page, id));
      }

      // With a result, each section of the Clash panel opens above the list and leaves room for it.
      await show('clash');
      await page.evaluate(() => {
        const clashes = Array.from({ length: 30 }, (_, i) => ({
          id: `c${i}`, rule: 'hard-clash', status: 'hard' as const, severity: 'major' as const, distance: -0.05,
          a: { key: `a${i}`, ref: 1, model: 'm', tag: 'IfcWall' }, b: { key: `b${i}`, ref: 2, model: 'm', tag: 'IfcColumn' },
          point: [0, 0, 0] as [number, number, number],
          bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] },
        }));
        globalThis.__ifc_lite_viewer_store__.getState().setClashResult({
          clashes, rulesRun: [{ id: 'hard-clash', name: 'Hard', a: 'IfcWall', b: 'IfcColumn', mode: 'hard' }],
          summary: { total: 30, byRule: { 'hard-clash': 30 }, byTypePair: {}, bySeverity: { critical: 0, major: 30, minor: 0, info: 0 } },
          settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
        });
      });
      const sections = page.locator('[data-clash-section-strip] button[aria-controls]');
      await expect(sections).toHaveCount(3);
      for (const section of ['detection', 'quality', 'filters']) {
        await page.locator(`[aria-controls="clash-section-${section}"]`).evaluate((button: HTMLElement) => button.click());
        await expect(page.locator(`#clash-section-${section}`)).toBeVisible();
        problems.push(...await reachProblems(page, `clash result, ${section} open`));
        const listHeight = await page.locator('[data-tour="clash-results"]').evaluate((list) => list.clientHeight);
        if (listHeight < 128) problems.push(`clash result, ${section} open: ${listHeight} px left for the list`);
      }
      expect(problems).toEqual([]);
    });
  }
});
