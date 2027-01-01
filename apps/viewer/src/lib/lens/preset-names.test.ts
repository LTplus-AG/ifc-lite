/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_LENSES } from '@ifc-lite/lens';
import de from '@/i18n/locales/de';
import type { TranslationKey } from '@/i18n';
import { shownLensName, shownRuleName } from './preset-names.js';

const german = (key: TranslationKey) => String(de[key]);

it('names every colouring that comes with the viewer, and its rules, in the language of the user', () => {
  for (const lens of BUILTIN_LENSES) {
    assert.notEqual(shownLensName(lens, german), lens.name);
    for (const rule of lens.rules) assert.notEqual(shownRuleName(lens.id, rule, german), rule.name);
  }
});

it('keeps a name somebody has written', () => {
  const [lens] = BUILTIN_LENSES;
  assert.equal(shownLensName({ ...lens, name: 'Meine Farben' }, german), 'Meine Farben');
  assert.equal(shownLensName({ id: 'my-own', name: lens.name }, german), lens.name);
  assert.equal(shownRuleName('my-own', { id: 'col', name: 'Columns' }, german), 'Columns');
});
