/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Info panel's key column keeps every label whole: a long key wraps
 * instead of truncating ("Entitäten insgesa…", "Elements with Geo…"). Measured
 * in a real browser on the compiled app stylesheet: the real `InspectorRow`
 * at the narrowest right-panel width, with every model-information label of
 * every shipped locale.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InspectorRow } from '../../components/viewer/properties/inspector-ui';
import { propertiesEn } from '../../i18n/catalogues/properties.en';
import { propertiesDe } from '../../i18n/locales/de/properties';
import { propertiesFr } from '../../i18n/locales/fr/properties';
import { propertiesIt } from '../../i18n/locales/it/properties';
import { propertiesRu } from '../../i18n/locales/ru/properties';
import { CONTRAST_BROWSER_SKIP, closeContrastBrowser, warmContrastBrowser, withThemedPage } from './render-harness';

/** The model-information labels: short, placeholder-free keys of the Info panel. */
function labels(catalogue: Record<string, unknown>): string[] {
  return Object.entries(catalogue)
    .filter(([key, value]) => key.startsWith('properties.modelMetadata.') && typeof value === 'string' && !value.includes('{') && value.length <= 40)
    .map(([, value]) => value as string);
}

const LOCALES: Record<string, Record<string, unknown>> = { en: propertiesEn, de: propertiesDe, fr: propertiesFr, it: propertiesIt, ru: propertiesRu };
/** The right panel's narrowest width, in CSS px. */
const PANEL_PX = 280;

before(warmContrastBrowser);
after(closeContrastBrowser);

describe('Info panel keys stay whole', () => {
  for (const [code, catalogue] of Object.entries(LOCALES)) {
    it(`no ${code} model-information label is cut off at ${PANEL_PX} px`, { skip: CONTRAST_BROWSER_SKIP }, async () => {
      const keys = labels(catalogue);
      assert.ok(keys.length >= 8, `${code}: ${keys.length} labels`);
      const rows = keys.map((label) => renderToStaticMarkup(createElement(InspectorRow, { label, value: '1,170', copy: false }))).join('');
      const cut = await withThemedPage('light', `<div class="bg-background" style="width: ${PANEL_PX}px">${rows}</div>`, (page) => page.evaluate(`
        [...document.querySelectorAll('.inspector-kv > span:first-child')]
          .filter((key) => key.scrollWidth > key.clientWidth + 1 || key.scrollHeight > key.clientHeight + 1 || getComputedStyle(key).textOverflow === 'ellipsis')
          .map((key) => key.textContent)
      `) as Promise<string[]>);
      assert.deepEqual(cut, [], `${code}: cut-off labels`);
    });
  }
});
