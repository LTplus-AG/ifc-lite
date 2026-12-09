/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A saved validation run opened on one element marks that row
 * (`aria-current`) for mouse users too, not only by focus: the selected-option
 * tint and active edge, with its text still at 4.5:1. Measured in a real
 * browser on the compiled app stylesheet, with the row's own classes.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractFirstStringLiteralAfter } from './extract-classname';
import { CONTRAST_BROWSER_SKIP, closeContrastBrowser, warmContrastBrowser, withThemedPage, type Theme } from './render-harness';
import { contrastRatio, WCAG_AA_NORMAL_TEXT, type Rgba } from './wcag';

const ROW_CLASS = extractFirstStringLiteralAfter(
  new URL('../../components/viewer/validation/SavedValidationElements.tsx', import.meta.url).pathname,
  'data-saved-validation-row={row.id}');

before(warmContrastBrowser);
after(closeContrastBrowser);

describe('saved validation: the requested row', () => {
  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`stands out from the other rows without focus, and keeps AA text, in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      const html = `<div class="bg-background p-4"><article id="rest" class="${ROW_CLASS}">Wall 1</article><article id="current" aria-current="true" class="${ROW_CLASS}">Wall 2</article></div>`;
      const rows = await withThemedPage(theme, html, (page) => page.evaluate(`(() => {
        const ctx = document.createElement('canvas').getContext('2d');
        const page = getComputedStyle(document.body.firstElementChild).backgroundColor;
        // A colour as painted on the page: a translucent tint composited over the page's paper.
        const rgb = (c) => { ctx.fillStyle = page; ctx.fillRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: 1 }; };
        return Object.fromEntries(['rest', 'current'].map((id) => {
          const cs = getComputedStyle(document.getElementById(id));
          return [id, { fill: rgb(cs.backgroundColor), border: cs.borderTopColor, ink: rgb(cs.color) }];
        }));
      })()`) as Promise<Record<'rest' | 'current', { fill: Rgba; border: string; ink: Rgba }>>);
      assert.ok(JSON.stringify(rows.current.fill) !== JSON.stringify(rows.rest.fill) || rows.current.border !== rows.rest.border,
        'the requested row differs from the rest');
      assert.notEqual(rows.current.border, rows.rest.border, 'with its own edge');
      const ratio = contrastRatio(rows.current.ink, rows.current.fill);
      assert.ok(ratio >= WCAG_AA_NORMAL_TEXT, `requested row text ${ratio.toFixed(2)}:1`);
    });
  }
});
