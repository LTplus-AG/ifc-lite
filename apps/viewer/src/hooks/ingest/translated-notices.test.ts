/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { getToasts } from '@/components/ui/toast-store';
import { registerLocale, setLocale } from '@/i18n/registry';
import { GeoRasterBundle } from '@/lib/terrain-imagery/raster-bundle.js';
import { orthoPng } from '@/lib/terrain-imagery/synthetic-orthophoto.fixture.js';
import { useViewerStore } from '@/store';
import { publishIfcxLayerStack, type ComposedIfcxPayload } from './federatedIfcxComposition.js';
import { drapeGeoRasterBundle } from './terrainImageryDrape.js';

before(async () => {
  registerLocale('de', (await import('@/i18n/locales/de')).default);
  registerLocale('fr', (await import('@/i18n/locales/fr')).default);
  registerLocale('it', (await import('@/i18n/locales/it')).default);
  registerLocale('ru', (await import('@/i18n/locales/ru')).default);
});
afterEach(() => {
  setLocale('en');
  useViewerStore.getState().clearAllModels();
});

const latest = () => getToasts().at(-1)?.message;

it('#14708 a refused terrain image is explained in the chosen language, the reason included', async () => {
  const expected = {
    de: 'Bild nicht aufgelegt: ortho.pgw: Das World-File hat 5 Wertzeilen; nötig sind genau sechs.',
    fr: 'Image non appliquée : ortho.pgw: Le fichier de géoréférencement contient 5 lignes de valeurs ; il en faut exactement six.',
    it: 'Immagine non applicata: ortho.pgw: Il world file ha 5 righe di valori; ne servono esattamente sei.',
    ru: 'Изображение не наложено: ortho.pgw: В файле привязки 5 строк значений; должно быть ровно шесть.',
    en: 'Imagery not draped: ortho.pgw: The world file has 5 value lines; a world file has exactly six.',
  };
  for (const [locale, message] of Object.entries(expected)) {
    setLocale(locale);
    await drapeGeoRasterBundle(new GeoRasterBundle(
      new File([new Uint8Array(orthoPng())], 'ortho.png'), new File(['0.5\n0\n0\n-0.5\n2600000\n'], 'ortho.pgw'), [],
    ));
    assert.equal(latest(), message, locale);
  }
});

it('#14753 the first composed layers are announced in the chosen language', () => {
  const expected = {
    de: '2 Ebenen zusammengesetzt – im Ebenenbereich lassen sie sich prüfen, vergleichen, veröffentlichen und zusammenführen.',
    fr: '2 calques composés — examinez-les, comparez-les, publiez-les et fusionnez-les dans le panneau Calques.',
    it: '2 layer composti: esaminali, confrontali, pubblicali e uniscili nel pannello Layer.',
    ru: 'Объединено 2 слоя — просматривайте, сравнивайте, публикуйте и сливайте их на панели слоёв.',
    en: 'Composed 2 layers - inspect, diff, publish, and merge them in the Layers panel.',
  };
  for (const [locale, message] of Object.entries(expected)) {
    setLocale(locale);
    window.localStorage.removeItem('ifc-lite:layers:intro-shown');
    publishIfcxLayerStack({ layerStack: [{ id: 'a' }, { id: 'b' }] } as unknown as ComposedIfcxPayload, 'model');
    assert.equal(latest(), message, locale);
  }
});
