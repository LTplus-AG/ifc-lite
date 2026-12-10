/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer shell on the IFClite tokens (`@ifc-lite/brand`), measured in real
 * Chrome on the compiled app stylesheet, in both themes: every text role
 * clears 4.5:1 on every shell surface, and the control border, the focus ring
 * and the strong rule clear 3:1 (WCAG 1.4.11). The brand package tests its
 * raw tokens; this tests the viewer's mapping of them, which is where a
 * wrong alias (a muted ink on a recessed surface, a decorative hairline as a
 * control edge) would surface.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRAST_BROWSER_SKIP,
  closeContrastBrowser,
  measureTextContrastOnSurface,
  warmContrastBrowser,
  withThemedPage,
  type Theme,
} from './render-harness';
import { extractFirstStringLiteralAfter } from './extract-classname';
import { contrastRatio, WCAG_AA_LARGE_TEXT, WCAG_AA_NORMAL_TEXT, type Rgba } from './wcag';

const THEMES: Theme[] = ['light', 'dark'];
/** Shell surfaces: panel, card/dialog, popover, recessed (muted/raised). */
const SURFACES = ['bg-background', 'bg-card', 'bg-popover', 'bg-muted', 'bg-panel', 'bg-raised'] as const;
/** Text roles the chrome sets on those surfaces. */
const TEXT = ['text-foreground', 'text-muted-foreground', 'text-active', 'text-danger', 'text-warn', 'text-ok', 'text-info'] as const;
/** Graphics that must stand out as a boundary or indicator (measured as a colour pair). */
const GRAPHICS = ['text-input', 'text-ring', 'text-line-strong', 'text-primary'] as const;

const TOAST = new URL('../../components/ui/toast.tsx', import.meta.url).pathname;
/** The toast's dismiss button: transparent, so its ring sits on the toast's own fill. */
const TOAST_DISMISS_CLASS = extractFirstStringLiteralAfter(TOAST, "aria-label={t('viewerShell.toast.dismiss')}");
const SWITCH_CLASS = extractFirstStringLiteralAfter(new URL('../../components/ui/switch.tsx', import.meta.url).pathname, '<SwitchPrimitives.Root');
const RIBBON_PRIMITIVES = new URL('../../components/viewer/ribbon/primitives.tsx', import.meta.url).pathname;
const RIBBON_ACTIVE_CLASS = extractFirstStringLiteralAfter(RIBBON_PRIMITIVES, 'export const RIBBON_ACTIVE_CLASS =');
/** Controls whose fill (or size) hides an inset ink ring; each carries id="b". */
const FILLED_CONTROLS: ReadonlyArray<[string, string]> = [
  ['a bg-primary button', '<button id="b" class="bg-primary text-primary-foreground px-4 py-2">Go</button>'],
  ['a bg-destructive button', '<button id="b" class="bg-destructive text-destructive-foreground px-4 py-2">Delete</button>'],
  ['a checked Switch', `<button id="b" role="switch" aria-checked="true" data-state="checked" class="${SWITCH_CLASS}"></button>`],
  ['an unchecked Switch', `<button id="b" role="switch" aria-checked="false" data-state="unchecked" class="${SWITCH_CLASS}"></button>`],
  ['a checked checkbox', '<input id="b" type="checkbox" checked class="h-4 w-4 accent-primary">'],
  ['a toggle that is on (data-state)', '<button id="b" data-state="on" class="bg-foreground text-background px-2 py-1">B</button>'],
];

/** Tab to the control with id="b" and read its focus ring and the colours around it. */
function focusRing(theme: Theme, html: string) {
  return withThemedPage(theme, html, async (page) => {
    await page.keyboard.press('Tab');
    // A string, so the bundler's helpers never reach the page.
    return page.evaluate(`(() => {
      const el = document.getElementById('b');
      const cs = getComputedStyle(el);
      const ctx = document.createElement('canvas').getContext('2d');
      const rgb = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: 1 }; };
      let up = el.parentElement;
      while (up && getComputedStyle(up).backgroundColor === 'rgba(0, 0, 0, 0)') up = up.parentElement;
      const behindCss = getComputedStyle(up || document.body).backgroundColor;
      const composite = (fg, bg) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = bg; ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = fg; ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: 1 }; };
      return { focused: document.activeElement === el, offset: parseFloat(cs.outlineOffset), width: parseFloat(cs.outlineWidth),
        outline: rgb(cs.outlineColor), fill: composite(cs.backgroundColor, behindCss), behind: rgb(behindCss) };
    })()`) as Promise<{ focused: boolean; offset: number; width: number; outline: Rgba; fill: Rgba; behind: Rgba }>;
  });
}

before(warmContrastBrowser);
after(closeContrastBrowser);

describe('IFClite shell tokens: text 4.5:1, controls and focus 3:1', () => {
  for (const theme of THEMES) {
    for (const surface of SURFACES) {
      for (const text of TEXT) {
        it(`${text} on ${surface} clears 4.5:1 in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
          const ratio = await measureTextContrastOnSurface(theme, surface, text, 'bg-background');
          assert.ok(ratio >= WCAG_AA_NORMAL_TEXT, `${text} on ${surface} in ${theme}: ${ratio.toFixed(2)}:1`);
        });
      }
      for (const graphic of GRAPHICS) {
        it(`${graphic.replace('text-', '')} on ${surface} clears 3:1 in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
          const ratio = await measureTextContrastOnSurface(theme, surface, graphic, 'bg-background');
          assert.ok(ratio >= WCAG_AA_LARGE_TEXT, `${graphic} on ${surface} in ${theme}: ${ratio.toFixed(2)}:1`);
        });
      }
    }
    for (const [name, markup] of FILLED_CONTROLS) {
      it(`the focus ring stays visible on ${name} in ${theme} (WCAG 2.4.7)`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
        const ring = await focusRing(theme, `<div class="bg-background p-8">${markup}</div>`);
        assert.ok(ring.focused, 'the control took keyboard focus');
        assert.ok(ring.width >= 2, `ring width ${ring.width}px`);
        // An ink ring on an ink fill (or on a control too small for an inset
        // ring) must stand clear of it...
        assert.ok(ring.offset >= 2, `ring offset ${ring.offset}px: an inset ring would sit on the fill`);
        // ...on the surface around it, where it clears 3:1.
        const ratio = contrastRatio(ring.outline, ring.behind);
        assert.ok(ratio >= WCAG_AA_LARGE_TEXT, `ring on the surrounding surface in ${theme}: ${ratio.toFixed(2)}:1`);
      });
    }
    for (const transition of ['transition-colors', 'transition-all']) {
      it(`the focus ring appears at once on a ${transition} control, without fading in, in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
        // A red label, so a ring fading in from currentColor is caught at its first frame.
        const ring = await focusRing(theme,
          `<div class="bg-background p-8"><button id="b" class="${transition} duration-[10s] bg-background px-4 py-2" style="color: rgb(255, 0, 0)">Go</button></div>`);
        const settled = await focusRing(theme, '<div class="bg-background p-8"><button id="b" class="bg-background px-4 py-2">Go</button></div>');
        assert.ok(ring.focused);
        assert.deepEqual(ring.outline, settled.outline, 'the ring has its final colour on the first frame of focus');
        assert.equal(ring.width, settled.width, 'and its final width');
        assert.equal(ring.offset, settled.offset, 'and its final offset');
      });
    }
    it(`an outline drawn for something other than focus keeps the browser's offset in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      // A drop target's dashed frame (IDS Studio) and an editor wrapper's own outline (CodeMirror).
      const offsets = await withThemedPage(theme,
        '<div id="drop" class="outline-dashed outline-2 outline-primary p-4">Drop</div><div id="cm" class="cm-editor" style="outline: 1px dotted">Editor</div>',
        (page) => page.evaluate(`['drop', 'cm'].map((id) => getComputedStyle(document.getElementById(id)).outlineOffset)`) as Promise<string[]>);
      assert.deepEqual(offsets, ['0px', '0px']);
    });
    it(`a pressed tool in the ribbon band draws its ring inside with AA contrast so the band's overflow cannot clip it, in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      const ring = await focusRing(theme,
        `<div class="shell-ribbon-band bg-panel overflow-x-auto overflow-y-hidden"><div class="flex h-12 items-stretch px-1"><button id="b" aria-pressed="true" class="${RIBBON_ACTIVE_CLASS} px-2">Select</button></div></div>`);
      assert.ok(ring.focused);
      assert.ok(ring.width >= 2, `ring width ${ring.width}px`);
      assert.ok(ring.offset <= -ring.width, `ring offset ${ring.offset}px keeps the whole ring inside the button`);
      const ratio = contrastRatio(ring.outline, ring.fill);
      assert.ok(ratio >= WCAG_AA_LARGE_TEXT, `focus ring on pressed ribbon tool in ${theme}: ${ratio.toFixed(2)}:1`);
    });
    it(`the error toast's dismiss button shows its focus ring on the toast's ink fill in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      // The error row as toast.tsx renders it: an ink fill marked data-ink-surface.
      const ring = await focusRing(theme,
        `<div data-ink-surface class="flex border border-foreground bg-foreground text-background px-3 py-2"><button id="b" class="${TOAST_DISMISS_CLASS}">x</button></div>`);
      assert.ok(ring.focused);
      assert.ok(ring.width >= 2, `ring width ${ring.width}px`);
      const ratio = contrastRatio(ring.outline, ring.behind);
      assert.ok(ratio >= WCAG_AA_LARGE_TEXT, `ring on the error toast's fill in ${theme}: ${ratio.toFixed(2)}:1`);
    });
    it(`the primary label clears 4.5:1 on the primary fill in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      const ratio = await measureTextContrastOnSurface(theme, 'bg-primary', 'text-primary-foreground', 'bg-background');
      assert.ok(ratio >= WCAG_AA_NORMAL_TEXT, `primary label in ${theme}: ${ratio.toFixed(2)}:1`);
    });
    it(`a solid status label clears 4.5:1 on every solid status fill in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      for (const fill of ['bg-danger-solid', 'bg-warn-solid', 'bg-ok-solid', 'bg-info-solid']) {
        const ratio = await measureTextContrastOnSurface(theme, fill, 'text-solid-foreground', 'bg-background');
        assert.ok(ratio >= WCAG_AA_NORMAL_TEXT, `${fill} label in ${theme}: ${ratio.toFixed(2)}:1`);
      }
    });
  }
});
