/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The code editor of the Script panel keeps a usable height in the bottom
 * strip: at the default strip height, before and after a run, and at the
 * strip's minimum the wheel reaches everything. The rows above the editor and
 * a fixed-height Output once took the whole strip and left the editor 0 px,
 * the fault #14517 describes for Properties.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { BOTTOM_STRIP_DEFAULT_HEIGHT, BOTTOM_STRIP_MIN_HEIGHT } from '../../apps/viewer/src/lib/panels/bottom-strip-persistence';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

// Set here, not with `setViewportSize`: after that resize Chrome sometimes ignores the wheel.
test.use({ viewport: { width: 1440, height: 900 } });

/** Six lines of 13 px code: below that, a loop and its condition do not fit. */
const SIX_LINES = 130;

const showScript = (page: Page, visible: boolean) => page.evaluate((next) => {
  globalThis.__ifc_lite_viewer_store__.getState().setScriptPanelVisible(next);
}, visible);

async function openScript(page: Page, chat: boolean) {
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto('/');
  await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__));
  await page.evaluate((visible) => globalThis.__ifc_lite_viewer_store__.getState().setChatPanelVisible(visible), chat);
  await showScript(page, true);
  await expect(page.locator('[data-bottom-strip] .cm-scroller')).toHaveCount(1);
}

async function runScript(page: Page, code: string) {
  await page.evaluate((next) => globalThis.__ifc_lite_viewer_store__.getState().setScriptEditorContent(next), code);
  await page.locator('[data-bottom-strip] [data-tour="script-run"]').click();
}

/** The height of `target` a person can see: cut by every clipping ancestor. */
const seenHeight = (target: Locator) => target.evaluate((el) => {
  let { top, bottom } = el.getBoundingClientRect();
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === 'visible') continue;
    const box = p.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return Math.max(0, bottom - top);
});

for (const chat of [true, false]) {
  test(`the code editor shows at least six lines in the default strip, AI chat ${chat ? 'open' : 'closed'}`, async ({ page }) => {
    await openScript(page, chat);
    const strip = page.locator('[data-bottom-strip]');
    const editor = strip.locator('.cm-scroller');
    const output = strip.locator('[data-tour="script-output"]');
    expect(await strip.evaluate((el: HTMLElement) => el.offsetHeight)).toBe(BOTTOM_STRIP_DEFAULT_HEIGHT);
    expect(await seenHeight(editor)).toBeGreaterThanOrEqual(SIX_LINES);

    await runScript(page, "for (let i = 0; i < 30; i++) console.log('line ' + i)");
    await expect(output.getByText('line 0', { exact: true })).toBeInViewport();
    expect(await seenHeight(editor)).toBeGreaterThanOrEqual(SIX_LINES);

    await runScript(page, "throw new Error('Fire rating is missing')");
    await expect(output.getByText(/Fire rating is missing/)).toBeInViewport();
    expect(await seenHeight(editor)).toBeGreaterThanOrEqual(SIX_LINES);
  });
}

test('at the minimum strip height the wheel reaches the output below the code', async ({ page }) => {
  await openScript(page, true);
  const strip = page.locator('[data-bottom-strip]');
  await runScript(page, "console.log('the only line')");
  const line = strip.getByText('the only line', { exact: true });
  await expect(line).toHaveCount(1);

  const edge = await strip.locator('[role="separator"][aria-orientation="horizontal"]').first().boundingBox();
  if (!edge) throw new Error('the strip has no resize edge');
  await page.mouse.move(edge.x + 400, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 400, edge.y + 220, { steps: 4 });
  await page.mouse.up();
  expect(await strip.evaluate((el: HTMLElement) => el.offsetHeight)).toBe(BOTTOM_STRIP_MIN_HEIGHT);

  const editor = strip.locator('.cm-scroller');
  expect(await seenHeight(editor)).toBeGreaterThan(0);
  const box = await editor.boundingBox();
  if (!box) throw new Error('the editor has no box');
  await page.mouse.move(box.x + 200, box.y + 10);
  await page.mouse.wheel(0, 2000);
  await expect(line).toBeInViewport();

  // Opened again at this height, the panel starts at its controls.
  await showScript(page, false);
  await expect(strip).toHaveCount(0);
  await showScript(page, true);
  await expect(strip.locator('textarea')).toBeFocused();
  await expect(strip.locator('[data-tour="script-run"]')).toBeInViewport({ ratio: 1 });
});

test('in a narrow panel the chat stacks below the script, and its button brings it into view', async ({ page }) => {
  await openScript(page, true);
  await page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    state.floatPanel('script');
    state.setFloatingPanelRect('script', { x: 200, y: 100, w: 440, h: 460 });
  });
  await expect(page.locator('[data-bottom-strip]')).toHaveCount(0);
  const editor = page.locator('.cm-scroller');
  const run = page.locator('[data-tour="script-run"]');
  const chatInput = page.getByPlaceholder('Ask anything...');
  await expect.poll(() => seenHeight(editor)).toBeGreaterThanOrEqual(SIX_LINES);
  await expect(chatInput).not.toBeInViewport();

  const toggle = page.locator('[data-tour="script-chat-toggle"]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(chatInput).toBeInViewport();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(chatInput).toBeFocused();
  await expect(run).toBeInViewport({ ratio: 1 });

  // A run shows its output, not the chat.
  await run.click();
  await expect(chatInput).not.toBeInViewport();
  await expect(page.locator('[data-tour="script-output"]')).toBeInViewport();
});

test('opened for the first time in a narrow panel, the code is in view and the chat is not', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto('/');
  await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__));
  await page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    state.floatPanel('script');
    state.setFloatingPanelRect('script', { x: 200, y: 100, w: 440, h: 460 });
  });
  await expect(page.getByPlaceholder('Ask anything...')).toHaveCount(1);
  await expect(page.getByPlaceholder('Ask anything...')).not.toBeInViewport();
  await expect(page.getByPlaceholder('Ask anything...')).not.toBeFocused();
  await expect.poll(() => seenHeight(page.locator('.cm-scroller'))).toBeGreaterThanOrEqual(SIX_LINES);
});
