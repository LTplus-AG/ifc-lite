/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { buildSubtotalPlan, parseSubtotalsSpec } from './schedule-aggregate.js';
import { renderScheduleCsvWithSubtotals, subtotalCells } from './schedule-render.js';
import { renderScheduleHtmlWithSubtotals } from './schedule-render-html.js';
import { renderScheduleMarkdownWithSubtotals } from './schedule-render-md.js';

const formats = [
  { name: 'CSV', render: renderScheduleCsvWithSubtotals, separator: ',' },
  { name: 'Markdown', render: renderScheduleMarkdownWithSubtotals, separator: ' | ' },
  { name: 'HTML', render: renderScheduleHtmlWithSubtotals, separator: '</td><td>' },
];

// #15259: rendering another subtotal should not trigger another search for
// each aggregation's column. Count actual header accesses after planning.
describe.each(formats)('$name schedule subtotal headers', ({ render, separator }) => {
  it.each([8, 64, 512])('resolves headers once across %i groups', groupCount => {
    const headers = ['Level', ...Array.from({ length: 16 }, (_, i) => `Area:${i}`)];
    const columns = headers.map(header => ({ header, path: header }));
    const aggs = parseSubtotalsSpec(['count', ...headers.slice(1).map(h => `sum:${h}`)].join(','), columns);
    const rows = Array.from({ length: groupCount }, (_, i) => [`L${i}`, ...headers.slice(1).map((_, j) => i + j)]);
    const plan = buildSubtotalPlan(rows, [{ header: 'Level', index: 0 }], aggs);
    let reads = 0;
    const measured = columns.map(({ header, path }) => ({
      path,
      get header() { reads++; return header; },
    }));

    const output = render(measured, plan);
    const last = groupCount - 1;
    expect(output).toContain([`Subtotal (Level=L${last}): 1`, ...rows[last].slice(1)].join(separator));
    const totals = headers.slice(1).map((_, j) => groupCount * (last / 2 + j));
    expect(output).toContain([`Total: ${groupCount}`, ...totals].join(separator));
    // One read to print the header and one to resolve the target positions.
    expect(reads).toBeLessThanOrEqual(2 * columns.length);
  });
});

it('#15259 keeps repeated aggregates in the first matching column and skips unknown targets', () => {
  const columns = ['Area', 'Area', 'Level'].map(header => ({ header, path: header }));
  expect(subtotalCells(columns, {
    kind: 'subtotal',
    groupValues: [{ header: 'Area', index: 0, value: 4 }, { header: 'Level', index: 2, value: 'A' }],
    values: [{ spec: 'sum:Area', value: 8 }, { spec: 'avg:Area', value: 4 }, { spec: 'min:Other', value: 1 }],
  })).toEqual(['sum: 8, avg: 4', '', 'Subtotal (Area=4, Level=A)']);
});
