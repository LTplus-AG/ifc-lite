/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A document table's embedded list that repeats a column id loads with unique
 * ids (#13776), whether the document is opened from storage or from a file, so
 * its grouped export totals the column it names rather than the first one with
 * that id.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { documentContent, parseDocumentFile } from './persistence.js';
import { coverSheetDocument } from './presets.js';
import type { DocumentSpec } from './types.js';

const list = {
  id: 'l', name: 'Areas', createdAt: 0, updatedAt: 0, entityTypes: [], groups: [],
  columns: [
    { id: 'name', source: 'attribute', propertyName: 'Name' },
    { id: 'area', source: 'quantity', psetName: 'Qto', propertyName: 'Area' },
    { id: 'area', source: 'quantity', psetName: 'Qto', propertyName: 'Volume' },
  ],
  grouping: { columnId: 'name', sumColumnIds: ['area'] },
};
const stored = { ...coverSheetDocument(), blocks: [{ kind: 'table', id: 'tb', source: { kind: 'list', list } }] };
const listOf = (document: DocumentSpec | null) => {
  const block = document?.blocks[0];
  return block?.kind === 'table' && block.source.kind === 'list' ? block.source.list : undefined;
};
const columnIds = (document: DocumentSpec | null) => listOf(document)?.columns.map((column) => column.id);

describe('document table lists that repeat a column id (#13776)', () => {
  it('load from storage with unique column ids, the sum still on the column it named', () => {
    const loaded = documentContent.decode(structuredClone(stored));
    assert.deepEqual(columnIds(loaded), ['name', 'area', 'area-2']);
    assert.deepEqual(listOf(loaded)?.grouping?.sumColumnIds, ['area'], 'the sum still names Area');
  });

  it('load from a document file with unique column ids', () => {
    assert.deepEqual(columnIds(parseDocumentFile(JSON.stringify(stored))), ['name', 'area', 'area-2']);
  });
});
