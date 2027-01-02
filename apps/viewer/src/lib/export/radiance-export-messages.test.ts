/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import {
  generateRadianceSky, RadianceExportError, type RadianceExportErrorCode,
} from '@ifc-lite/export';
import { registerLocale, setLocale, type Catalogue } from '@/i18n/registry';
import { radianceRefusalReason, translateRadianceWarnings } from './radiance-export-messages';

afterEach(() => setLocale('en'));

const LOCALES: Array<[string, () => Promise<{ default: Catalogue }>]> = [
  ['de', () => import('@/i18n/locales/de')],
  ['fr', () => import('@/i18n/locales/fr')],
  ['it', () => import('@/i18n/locales/it')],
  ['ru', () => import('@/i18n/locales/ru')],
];
const RADIANCE: RadianceExportErrorCode[] = ['INVALID_OPTION', 'NO_GEOMETRY', 'LIMIT_EXCEEDED', 'INVALID_BUNDLE'];

const reasons = () => RADIANCE.map((code) => radianceRefusalReason(new RadianceExportError(code, 'raw text')));

it('every error code has its own words in every language', async () => {
  const english = reasons();
  for (const reason of english) assert.ok(reason && reason !== 'raw text');
  for (const [locale, load] of LOCALES) {
    registerLocale(locale, (await load()).default);
    setLocale(locale);
    reasons().forEach((reason, i) => assert.notEqual(reason, english[i], `${locale}: ${english[i]}`));
  }
});

it('leaves an unknown error to the caller and an unknown warning readable', () => {
  assert.equal(radianceRefusalReason(new Error('disk full')), null);
  assert.deepEqual(translateRadianceWarnings(['A new kind of warning.']), ['A new kind of warning.']);
});

it('recognises the sky warnings as the exporter words them', () => {
  const warnings = (hourUtc: number, sunAltitude?: number) => generateRadianceSky({
    date: new Date(Date.UTC(2026, 5, 21, hourUtc)),
    ...(sunAltitude === undefined ? {} : { sunPosition: { azimuth: 180, altitude: sunAltitude } }),
  }).warnings;
  for (const raw of [...warnings(0), ...warnings(12, 80), ...warnings(12, 1)]) {
    assert.notEqual(translateRadianceWarnings([raw])[0], raw);
  }
  assert.match(translateRadianceWarnings(warnings(12, 80)).at(-1) ?? '', /sun altitude of 80° is outside the 2° to 75° range/);
});
