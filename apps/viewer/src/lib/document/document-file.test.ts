/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerLocale, setLocale } from '@/i18n';
import de from '@/i18n/locales/de';
import { refusalFrom, shownRefusal, type Refusal } from '@/lib/refusal';
import { importDocument, readDocumentText, readImageFile } from './document-file';
import { parseDocumentFile } from './persistence';
import { DOCUMENT_VERSION } from './types';

registerLocale('de', de);

const document = { version: DOCUMENT_VERSION, id: 'd', name: 'Report', page: { size: 'A4', orientation: 'portrait' }, blocks: [{ kind: 'text', id: 't', style: 'body', text: 'Hi' }] };

function refusedBy(run: () => unknown): Refusal {
  try { run(); } catch (error) { return refusalFrom(error); }
  throw new Error('nothing was refused');
}
const refusedText = (value: unknown) => refusedBy(() => readDocumentText(typeof value === 'string' ? value : JSON.stringify(value)));

describe('a document file the user picked', () => {
  afterEach(() => setLocale('en'));

  it('opens as before', () => { assert.equal(readDocumentText(JSON.stringify(document)).name, 'Report'); });

  it('says by key what is wrong, and keeps the validator\'s English', () => {
    assert.equal(refusedText('{').message?.labelKey, 'readingRefusal.document.notJson');
    for (const other of [[], null, 3, { rules: [] }]) assert.equal(refusedText(other).message?.labelKey, 'readingRefusal.document.notDocument');
    const newer = refusedText({ ...document, version: DOCUMENT_VERSION + 1 });
    assert.deepEqual(newer.message, { labelKey: 'readingRefusal.document.newer', params: { version: DOCUMENT_VERSION + 1, known: DOCUMENT_VERSION } });
    const broken = { ...document, blocks: [{ kind: 'text', id: 't', style: 'body', text: 4 }] };
    const entries = refusedText(broken);
    assert.deepEqual(entries.message, { labelKey: 'readingRefusal.document.entries', params: { paths: 'blocks[0].text' } });
    assert.equal(entries.reason, refusedBy(() => parseDocumentFile(JSON.stringify(broken))).reason);
  });

  it('is refused in the chosen language, from the file to the picture in it', async () => {
    const image = await readImageFile(new File(['x'], 'a.gif', { type: 'image/gif' })).catch(refusalFrom) as Refusal;
    assert.equal(image.reason, 'Only PNG and JPEG images can be placed in a document');
    const large = await readImageFile(new File([new Uint8Array(1_500_000)], 'a.png', { type: 'image/png' })).catch(refusalFrom) as Refusal;
    assert.match(large.reason, /^Image is 1\.5 MB/);
    const file = await importDocument(new File(['{'], 'a.json')).catch(refusalFrom) as Refusal;
    setLocale('de');
    for (const refused of [image, large, file]) assert.ok(refused.message && shownRefusal(refused) !== shownRefusal({ reason: refused.reason }));
    assert.match(shownRefusal(large), /1\.5|1,5/);
  });
});
