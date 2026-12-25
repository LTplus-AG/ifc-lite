/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A docked panel can be closed with its own Close button at a common window
 * size and at its narrowest. In German the longer labels pushed the button
 * out of these four headers, where it was clipped. Found in the panel audit for #14517.
 * At the narrowest width, no other control of a sidebar panel may be cut off either (#15044, #15093).
 */
import { expect, test } from '@playwright/test';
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

/** Sidebar panels without a Close of their own; their rail icon closes them. A new panel is expected to have one. */
const NO_CLOSE: readonly WorkspacePanelId[] = [
  'properties', 'appearance', 'assistant', 'collab', 'idsStudio', 'influx', 'layers', 'semantic',
];

/**
 * Counts a panel's controls and names those that are cut off unless they sit in
 * a strip that shows it scrolls sideways (`data-scroll-strip` with a fade), and
 * the buttons whose own text runs out of them (#15044, #15093, #15094). Sections
 * that can be folded are opened first. In a shared text button, a word may only
 * break if it is too long for a full line.
 */
function readControls(): { count: number; hidden: string[] } {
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
  const root = [...document.querySelectorAll('[data-detach-root]')].filter((el) => el.getBoundingClientRect().width > 0).at(-1);
  if (!root) return { count: 0, hidden: [] };
  for (const section of root.querySelectorAll('details')) section.open = true;
  const hidden: string[] = [];
  let count = 0;
  for (const el of root.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [role=switch], [role=tab], [role=combobox]')) {
    let box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4 || getComputedStyle(el).visibility === 'hidden' || el.closest('.sr-only, [aria-hidden=true]')) continue;
    count++;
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
    const shown = Math.min(box.right, right) - Math.max(box.left, left);
    const name = el.getAttribute('aria-label') || el.innerText.trim() || el.tagName;
    if (shown < box.width - 2) hidden.push(`${name} (${Math.round(Math.max(0, shown))} of ${Math.round(box.width)} px)`);
    // `truncate` shortens a label on purpose, with an ellipsis.
    else if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== 'ellipsis') hidden.push(`${name} (text ${el.scrollWidth} of ${el.clientWidth} px)`);
    const word = el.matches('.button-label') ? brokenWord(el) : null;
    if (word) hidden.push(`${name} (broken word: ${word})`);
  }
  return { count, hidden };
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
    expect((await page.evaluate(readControls)).hidden).toEqual([]);

    // Narrowest sidebar (900×800, 126 px pane): all 4 installed-extension controls stay whole and reachable.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
    await expect(row).toBeVisible();
    await expect(async () => {
      const rootWidth = await row.evaluate((item) => item.closest('[data-detach-root]')?.getBoundingClientRect().width ?? 0);
      expect(rootWidth).toBeGreaterThan(0);
      expect(rootWidth).toBeLessThanOrEqual(127);
      const narrowExt = await page.evaluate(readControls);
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
      expect((await page.evaluate(readControls)).hidden).toEqual([]);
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
        for (let i = 0; i < 20; i++) {
          const before = state;
          state = await read();
          if (state === wanted && before === wanted) break;
          await page.waitForTimeout(300);
        }
        if (state !== wanted) problems.push(`${id}: ${state}`);

        // Two equal readings here as well: some rows arrive after the header.
        let controls = await page.evaluate(readControls);
        for (let i = 0; i < 20; i++) {
          const before = JSON.stringify(controls);
          await page.waitForTimeout(300);
          controls = await page.evaluate(readControls);
          if (controls.count > 0 && JSON.stringify(controls) === before) break;
        }
        if (controls.hidden.length > 0) problems.push(`${id}: cut off: ${controls.hidden.join(', ')}`);
      }
      expect(problems).toEqual([]);
    });
  }
});
