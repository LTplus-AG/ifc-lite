/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the sources of the surroundings report, read by a user who chose another language. */

import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { registerLocale, setLocale } from '@/i18n';
import { requiredModule } from '@/i18n/__tests__/required-module';
import de from '@/i18n/locales/de';
import fr from '@/i18n/locales/fr';
import it from '@/i18n/locales/it';
import ru from '@/i18n/locales/ru';
import { resolve } from '@/i18n/registry';
import { shownIssue } from './shown-issue';

const LOCALES = { de, fr, it, ru };

before(() => {
  for (const [locale, catalogue] of Object.entries(LOCALES)) registerLocale(locale, catalogue);
});
afterEach(() => setLocale('en'));

const show = (message: string) => shownIssue({ code: 'source-remark', severity: 'warning', message }, resolve);
const UNPLACED = (count: number) => `${count} footprints lacked a usable ground sample or height and were omitted from the 3D preview.`;

test('a remark with a number is read in the language of the user, in the right plural form', () => {
  const read = (locale: string, count: number) => {
    setLocale(locale);
    return show(UNPLACED(count));
  };
  assert.equal(read('en', 119), UNPLACED(119));
  assert.equal(read('de', 119), '119 Grundrisse haben keine brauchbare Gelände- oder Gebäudehöhe und fehlen in der 3D-Ansicht.');
  assert.equal(read('de', 1), '1 Grundriss hat keine brauchbare Gelände- oder Gebäudehöhe und fehlt in der 3D-Ansicht.');
  assert.equal(read('fr', 119), '119 emprises n’ont pas d’altitude du sol ou de hauteur utilisable et manquent dans la vue 3D.');
  assert.equal(read('it', 119), '119 impronte non hanno una quota del terreno o un’altezza utilizzabile e mancano nella vista 3D.');
  assert.equal(read('ru', 23), '23 контура не имеют пригодной высоты рельефа или здания и не показаны в 3D.');
});

test('every known message finds its own translation in every language', async () => {
  const { siteIssuesEn } = await requiredModule(
    () => import('@/i18n/catalogues/site-issues.en'),
    'the site context issue catalogue exists',
  );
  const amounts = new Set(['count', 'total', 'matches', 'extruded', 'estimated', 'grounded', 'spacing', 'status', 'windows', 'requests']);
  for (const locale of Object.keys(LOCALES)) {
    for (const key of Object.keys(siteIssuesEn) as Array<keyof typeof siteIssuesEn>) {
      const names = [...siteIssuesEn[key].matchAll(/\{(\w+)\}/g)].map(match => match[1]);
      const params = Object.fromEntries(names.map((name, index) => [name, amounts.has(name) ? 21 + index : `text ${index}`]));
      setLocale('en');
      const message = resolve(key, params);
      setLocale(locale);
      assert.equal(show(message), resolve(key, params), `${locale} ${key}`);
      assert.notEqual(show(message), message, `${locale} ${key} is translated`);
    }
  }
});

test('the cause inside a message is translated with it', () => {
  setLocale('de');
  assert.equal(
    show('Context terrain ground is unavailable. 3D building placement suppressed for 12 fetched footprints to avoid placing them at Z=0; existing placed layers were kept. Retry when terrain recovers or switch to Flat 2D.'),
    'Die Geländehöhe der Umgebung ist nicht verfügbar. Geladene Grundrisse ohne 3D-Gebäude: 12. Ohne Geländehöhe stünden die Gebäude auf Höhe 0. Bereits platzierte Ebenen bleiben. Später erneut laden oder „Flach 2D“ wählen.',
  );
});

test('a failed load that names several failures is translated sentence by sentence, and keeps what is not known', () => {
  setLocale('de');
  assert.equal(
    show('connection reset The source could not be loaded at this location. Overture buildings unavailable (HTTP 503)'),
    'connection reset Die Quelle konnte an diesem Ort nicht geladen werden. Gebäude von Overture nicht verfügbar (HTTP 503)',
  );
});

test('a message nobody translated stays as its source wrote it', () => {
  setLocale('de');
  assert.equal(show('Roof 12 has an open ring.'), 'Roof 12 has an open ring.');
});

test('an EPSG code and a tile name are not numbers to be rounded or counted', () => {
  setLocale('de');
  assert.ok(show('The layer could not be placed: the datum grid of EPSG:28992 is not available.').includes('EPSG:28992'), 'the code is kept');
  assert.ok(show('LoD2 catalogue has no tile 0390_5818.').includes('0390_5818'), 'the tile name is kept');
});

test('BAG count remarks translate single and comma-separated totals in whole and combined messages', () => {
  for (const matches of ['12', '12, 14']) {
    const message = `BAG reported ${matches} matches but returned 10 distinct buildings.`;
    for (const locale of Object.keys(LOCALES)) {
      setLocale(locale);
      const expected = resolve('siteContext.issue.plan.bagCount', { matches, count: 10 });
      assert.equal(show(message), expected, `${locale} whole (${matches})`);
      assert.notEqual(show(message), message, `${locale} translated (${matches})`);
      assert.equal(show(`connection reset ${message}`), `connection reset ${expected}`, `${locale} fallback (${matches})`);
    }
  }
});
