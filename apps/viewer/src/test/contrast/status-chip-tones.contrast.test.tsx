/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Status chips read from fill, pattern and frame, never hue, so every tone
 * must look different from every other in its frame, fill or pattern, not
 * only in the colour of its word: failed solid ink, passed an outline, in
 * progress hatched, ready (to apply) a dashed ink outline, a warning a solid
 * ink outline, neutral no frame. Measured in a real browser on
 * the compiled app stylesheet, one real `StatusChip` per tone, both themes:
 * the frame's style and colour, the fill and the pattern.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusChip, type ResultStatus } from '../../components/viewer/result/StatusChip';
import { CONTRAST_BROWSER_SKIP, closeContrastBrowser, warmContrastBrowser, withThemedPage, type Theme } from './render-harness';

/** One status per tone. */
const BY_TONE: Record<string, ResultStatus> = {
  neutral: 'queued',
  progress: 'running',
  ready: 'ready',
  good: 'complete',
  warn: 'partial',
  bad: 'failed',
};

before(warmContrastBrowser);
after(closeContrastBrowser);

describe('status chips: every tone is distinct', () => {
  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`no two tones look alike in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      const html = `<div class="bg-background p-4">${Object.values(BY_TONE).map((status) => renderToStaticMarkup(createElement(StatusChip, { status }))).join(' ')}</div>`;
      const looks = await withThemedPage(theme, html, (page) => page.evaluate(`Object.fromEntries([...document.querySelectorAll('[data-status]')].map((chip) => {
        const cs = getComputedStyle(chip);
        // The frame (no frame where it is transparent), the fill and the pattern; not the word's colour.
        const frame = cs.borderTopColor === 'rgba(0, 0, 0, 0)' ? 'no frame' : cs.borderTopStyle + ' ' + cs.borderTopColor;
        return [chip.dataset.status, [frame, cs.backgroundColor, cs.backgroundImage === 'none' ? 'plain' : 'pattern'].join(' | ')];
      }))`) as Promise<Record<string, string>>);
      const tones = Object.entries(BY_TONE);
      for (let i = 0; i < tones.length; i++) {
        for (let j = i + 1; j < tones.length; j++) {
          const [a, sa] = tones[i];
          const [b, sb] = tones[j];
          assert.ok(looks[sa] && looks[sb], `${sa} and ${sb} rendered`);
          assert.notEqual(looks[sa], looks[sb], `${a} (${sa}) and ${b} (${sb}) look the same in ${theme}: ${looks[sa]}`);
        }
      }
    });
  }
});
