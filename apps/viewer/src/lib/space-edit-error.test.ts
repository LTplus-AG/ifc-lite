/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14200: when the engine refuses a room outline over the corner limit, the user reads why in their language. */

import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerLocale, setLocale } from '@/i18n/registry';
import { storeyFootprintFace } from '@/lib/rooms/storey-footprint';
import type { WallRect } from '@/lib/wall-rects-from-meshes';
import { editRefusal } from './space-edit-error.js';

const EXPECTED = {
  en: 'The room outline would have too many corners',
  de: 'Der Raumumriss hätte zu viele Ecken',
  fr: 'Le contour de la pièce aurait trop d’angles',
  it: 'Il contorno del locale avrebbe troppi vertici',
  ru: 'В контуре помещения было бы слишком много углов',
};
const refusal = (name: string) => Object.assign(new Error('engine prose'), { name });
const refusing = (name: string) => ({ fromWallRects: () => { throw refusal(name); } });
const WALL: WallRect = { corners: [[0, 0], [1, 0], [1, 1], [0, 1]], centreline: [[0, 0], [1, 0]], thickness: 1 };

afterEach(() => setLocale('en'));

it('a footprint and an edit over the corner limit give the reason in all five languages', async () => {
  registerLocale('de', (await import('@/i18n/locales/de')).default);
  registerLocale('fr', (await import('@/i18n/locales/fr')).default);
  registerLocale('it', (await import('@/i18n/locales/it')).default);
  registerLocale('ru', (await import('@/i18n/locales/ru')).default);
  for (const [locale, message] of Object.entries(EXPECTED)) {
    setLocale(locale);
    assert.throws(() => storeyFootprintFace([WALL], 0.05, refusing('TooManyVertices')), { message }, locale);
    assert.equal(editRefusal(refusal('TooManyVertices')), message);
  }
});

it('another refusal keeps the engine\'s reason', () => {
  assert.throws(() => storeyFootprintFace([WALL], 0.05, refusing('BridgeEdge')), { name: 'BridgeEdge' });
  assert.match(editRefusal(refusal('BridgeEdge')), /engine prose/);
});
