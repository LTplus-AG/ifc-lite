/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { ColumnDefinition, ListGrouping, ListRow } from '@ifc-lite/lists';
import { buildExportModel } from './model';
import { toXlsx } from './xlsx';

const columns: ColumnDefinition[] = [
  { id: 'name', source: 'attribute', propertyName: 'Name' },
  { id: 'area', source: 'quantity', propertyName: 'Area' },
];
const rows: ListRow[] = [['A', 10], ['A', 12], ['B', 7]].map((values, i) =>
  ({ entityId: i + 1, modelId: 'm', values }));

// A deleted measure cannot contribute a grand total, even in a schedule (#1790).
for (const view of ['flat', 'nested', 'schedule'] as const) {
  it(`omits a deleted-only sum footer in the ${view} XLSX worksheet`, async () => {
    const sheet = (title: string, sumColumnIds: string[]) => {
      const grouping: ListGrouping = view === 'flat'
        ? { columnId: '', sumColumnIds }
        : { columnId: 'name', view, sumColumnIds };
      return buildExportModel({ title, columns, rows, grouping, generatedAt: 'now',
        numericCols: [false, true], columnWidths: [120, 120] });
    };
    const blob = await toXlsx([sheet('Empty', []), sheet('Valid', ['area']), sheet('Deleted', ['deleted-volume'])]);
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await blob.arrayBuffer());
    const cells = (name: string) => {
      const ws = workbook.getWorksheet(name)!;
      // Exclude the title and metadata. Include headers, data and any footer.
      return Array.from({ length: ws.rowCount - 3 }, (_, i) =>
        Array.from({ length: ws.columnCount }, (_, j) => ws.getCell(i + 4, j + 1).value));
    };
    const empty = cells('Empty');
    assert.equal(empty.some(row => row[0] === 'Total (3)'), false);
    assert.deepEqual(cells('Valid').at(-1), view === 'schedule' ? ['Total (3)', 3, 29] : ['Total (3)', 29]);
    assert.deepEqual(cells('Deleted'), empty);
  });
}
