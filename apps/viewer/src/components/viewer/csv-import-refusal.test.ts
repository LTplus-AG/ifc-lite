/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutationGuardError } from '@ifc-lite/mutations';
import { registerLocale, setLocale } from '@/i18n';
import ru from '@/i18n/locales/ru';
import { shownRefusal } from '@/lib/refusal';
import { readingRefusal } from '@/lib/reading-refusals';
import { csvImportRefusal } from './csv-import-refusal';

registerLocale('ru', ru);

describe('why a CSV import stopped', () => {
  afterEach(() => setLocale('en'));

  it('says nothing for an import without errors', () => { assert.equal(csvImportRefusal({ errors: [], mutationsCreated: 2 }), null); });

  it('recognises a refused role by its class, and only says nothing was imported when that is so', () => {
    const error = new MutationGuardError();
    const refused = (mutationsCreated: number) => csvImportRefusal({ errors: [error.message], failures: [{ during: 'import', error }], mutationsCreated });
    assert.equal(refused(0)?.message?.labelKey, 'readingRefusal.csv.denied');
    assert.equal(refused(3)?.message?.labelKey, 'readingRefusal.csv.stopped');
    assert.equal(refused(0)?.reason, error.message);
  });

  it('joins a stopped import and a lost undo entry in the chosen language', async () => {
    const both = csvImportRefusal({ errors: ['onApplied: a', 'b'], mutationsCreated: 1,
      failures: [{ during: 'onApplied', error: new Error('a') }, { during: 'import', error: new Error('b') }] })!;
    assert.equal(both.reason, 'onApplied: a\nb');
    setLocale('ru');
    for (const [key, reason] of [['readingRefusal.csv.undo', 'a'], ['readingRefusal.csv.stopped', 'b']] as const) {
      assert.ok(shownRefusal(both).includes(shownRefusal(readingRefusal(key, { reason }))));
    }
  });
});
