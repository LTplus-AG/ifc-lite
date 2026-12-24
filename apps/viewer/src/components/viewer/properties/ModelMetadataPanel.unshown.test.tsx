/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { act } from 'react';
import { registerLocale, setLocale, type TranslationKey } from '@/i18n';
import { en } from '@/i18n/en';
import type { FederatedModel } from '@/store/types';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { ModelMetadataPanel } from './ModelMetadataPanel';

afterEach(() => { cleanup(); setLocale('en'); });

const show = (counts?: FederatedModel['streamingUnshown'], more: Partial<FederatedModel> = { isUnboundedStreaming: true }) =>
  render(<ModelMetadataPanel model={{ ...fixtureModel('large.ifc'), fileSize: 1024, loadedAt: 0, ...more, streamingUnshown: counts }} />);
const texts = (root: HTMLElement) => [...root.querySelectorAll('[data-unshown-objects] > *')].map(line => line.textContent);

describe('objects of a streamed model that cannot be shown, in the model details (#14800)', () => {
  it('says how many and why, above the part that scrolls', () => {
    const root = show({ undrawable: 1, unplaced: 3072, uncertain: true });
    assert.deepEqual(texts(root), [
      'The model may not be shown completely',
      'So far, 1 object of this file could not be drawn: its data is unreadable or its shape is too detailed.',
      'The position of 3,072 objects is not known yet, so they are not shown. Move the view to continue the search.',
      'Some objects may be missing because this file refers to data that it does not contain.',
    ]);
    const notice = root.querySelector('[data-unshown-objects]');
    assert.equal(notice?.querySelector('h3')?.textContent, texts(root)[0], 'a heading that a screen reader can jump to');
    const scrolls = root.querySelector('[data-radix-scroll-area-viewport]');
    assert.equal(!!notice && !!scrolls && !scrolls.contains(notice), true, 'it does not scroll away');
  });

  it('says it in German', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    act(() => setLocale('de'));
    assert.deepEqual(texts(show({ undrawable: 3, unplaced: 1, uncertain: true })), [
      'Das Modell wird möglicherweise nicht vollständig angezeigt',
      'Bisher konnten 3 Objekte dieser Datei nicht dargestellt werden: Die Daten sind nicht lesbar, oder die Form ist zu detailliert.',
      'Die Position von 1 Objekt ist noch nicht bekannt, deshalb wird es nicht angezeigt. Wird die Ansicht bewegt, geht die Suche weiter.',
      'Einige Objekte fehlen möglicherweise, weil diese Datei auf Daten verweist, die sie nicht enthält.',
    ]);
    cleanup();
    assert.equal(texts(show({ undrawable: 0, unplaced: 3072, uncertain: false }))[1]?.startsWith('Die Position von 3.072 Objekten ist'), true, 'and leaves out what is 0');
  });

  it('says without a number that objects may be missing', () => {
    assert.deepEqual(texts(show({ undrawable: 0, unplaced: 0, uncertain: true })), [
      'The model may not be shown completely', 'Some objects may be missing because this file refers to data that it does not contain.',
    ]);
  });

  it('says nothing when there are none, nor for a model that is not streamed', () => {
    for (const root of [show(), show({ undrawable: 0, unplaced: 0, uncertain: false }), show({ undrawable: 3, unplaced: 3, uncertain: true }, {})]) assert.deepEqual(texts(root), []);
  });

  it('has every sentence and plural form in every language', async () => {
    const packs: Record<string, Partial<Record<TranslationKey, unknown>>> = {
      en, de: (await import('@/i18n/locales/de')).default, fr: (await import('@/i18n/locales/fr')).default,
      it: (await import('@/i18n/locales/it')).default, ru: (await import('@/i18n/locales/ru')).default,
    };
    for (const [locale, pack] of Object.entries(packs)) for (const which of ['heading', 'uncertain']) {
      assert.equal(typeof (pack as Record<string, unknown>)[`unboundedStreaming.unshown.${which}`], 'string', `${locale} ${which}`);
    }
    for (const [locale, pack] of Object.entries(packs)) for (const which of ['undrawable', 'unplaced']) {
      const forms = (pack as Record<string, unknown>)[`unboundedStreaming.unshown.${which}`];
      assert.ok(forms && typeof forms === 'object', `${locale} ${which}`);
      for (const category of new Intl.PluralRules(locale).resolvedOptions().pluralCategories) {
        assert.match(String(Reflect.get(forms, category)), /\{countDisplay\}/, `${locale} ${which} ${category}`);
      }
    }
  });
});
