/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Desktop Settings lists its sections down the side (a vertical tab list).
 * Measured in real Chrome on the compiled app stylesheet, with Settings' own
 * classes and the shared `Tabs` parts at the desktop dialog's height: every
 * section tab keeps its own height, sits inside the list and takes a click at
 * its centre. When the shared trigger filled its strip's height, the first
 * tab took the whole list and the other sections could not be reached.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { extractFirstStringLiteralAfter } from './extract-classname';
import { CONTRAST_BROWSER_SKIP, closeContrastBrowser, warmContrastBrowser, withThemedPage, type Theme } from './render-harness';

const SETTINGS = new URL('../../components/viewer/settings/SettingsDialog.tsx', import.meta.url).pathname;
const TAB_LIST_CLASS = extractFirstStringLiteralAfter(SETTINGS, 'const TAB_LIST_CLASS =');
const TAB_TRIGGER_CLASS = extractFirstStringLiteralAfter(SETTINGS, 'const TAB_TRIGGER_CLASS =');
/** The `Tabs` root's classes, as Settings sets them. */
const TABS_CLASS = extractFirstStringLiteralAfter(SETTINGS, "orientation={wide ? 'vertical' : 'horizontal'}");
const SECTIONS = ['General', 'Display', 'Performance', 'Language', 'Collaboration', 'Feature flags'];

function markup() {
  return renderToStaticMarkup(
    // The desktop dialog's body: a flex column about 540 px tall.
    h('div', { style: { display: 'flex', flexDirection: 'column', height: 540, width: 672 } },
      h(Tabs, { orientation: 'vertical', value: 'general', className: TABS_CLASS },
        h(TabsList, { className: TAB_LIST_CLASS },
          SECTIONS.map((label) => h(TabsTrigger, { key: label, value: label.toLowerCase(), className: TAB_TRIGGER_CLASS }, label))))),
  );
}

before(warmContrastBrowser);
after(closeContrastBrowser);

describe('desktop Settings sections', () => {
  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`every section tab is its own height and takes a click, in ${theme}`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      const tabs = await withThemedPage(theme, markup(), (page) => page.evaluate(`(() => {
        const list = document.querySelector('[role="tablist"]').getBoundingClientRect();
        return [...document.querySelectorAll('[role="tab"]')].map((tab) => {
          const r = tab.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { label: tab.textContent, height: r.height, inside: r.top >= list.top - 1 && r.bottom <= list.bottom + 1,
            clickable: hit === tab || tab.contains(hit), orientation: tab.getAttribute('data-orientation') };
        });
      })()`) as Promise<Array<{ label: string; height: number; inside: boolean; clickable: boolean; orientation: string }>>);
      assert.equal(tabs.length, SECTIONS.length);
      for (const tab of tabs) {
        assert.equal(tab.orientation, 'vertical');
        assert.ok(tab.height < 60, `${tab.label} is ${tab.height} px tall`);
        assert.ok(tab.inside, `${tab.label} sits inside the list`);
        assert.ok(tab.clickable, `${tab.label} takes a click at its centre`);
      }
    });
  }
});
