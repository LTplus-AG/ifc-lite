/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text that is no number is refused in an attribute that holds whole numbers,
 * as in a REAL one: the attribute keeps its value and a warning names the edit
 * (#15053). The Rust half is `rust/export/tests/issue_15053_text_in_number.rs`.
 */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { MergedExporter } from './merged-exporter.js';
import { applySourceLineMutations } from './step-attribute-mutations.js';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC4' | 'IFC4X3';
const file = (schema: Schema, count: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);
#3=IFCQUANTITYCOUNT('N',$,$,${count},$);
ENDSEC;
END-ISO-10303-21;
`;

/** The schema, the count in the file, the value set, then the date and the count written; `null` is a refusal. */
const CASES: Array<[Schema, string, string, string | null, string | null]> = [
  ['IFC4', '4.', 'many', null, null],
  ['IFC4', '$', 'many', null, null],
  ['IFC4X3', '4', 'many', null, null],
  ['IFC4X3', '4', '#1', null, null],
  ['IFC4X3', '4', 'NaN', null, null],
  ['IFC4', '4.', 'Infinity', null, null],
  ['IFC4X3', '4', '.T.', null, null],
  ['IFC4', '4.', '3', '3', '3.'],
  ['IFC4', '$', '3', '3', '3.'],
  ['IFC4X3', '$', ' 3 ', '3', '3'],
  ['IFC4', '4.', '2.5', '3', '2.5'],
  ['IFC4X3', '4', '2.5', '3', '3'],
  ['IFC4', '4.', '$', '$', '$'],
  ['IFC4X3', '4', '*', '*', '*'],
  ['IFC4X3', '4', '', '$', '$'],
];

describe.each(['alone', 'in a merge'] as const)('text in a number attribute, exported %s (#15053)', (how) => {
  it.each(CASES)('%s, count %s, set to "%s"', async (schema, count, value, date, written) => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file(schema, count)).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(3);
    const history = view.createEntity('IfcOwnerHistory', [null, null, null, null, 7, null, null, 1]).expressId;
    const quantity = view.createEntity('IfcQuantityCount', ['C', null, null, 4, null]).expressId;
    for (const id of [2, history]) view.setAttribute(id, 'LastModifiedDate', value);
    for (const id of [3, quantity]) view.setAttribute(id, 'CountValue', value);

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema });
    const text = new TextDecoder().decode(content);
    for (const id of [2, history]) expect(text).toContain(`#${id}=IFCOWNERHISTORY($,$,$,$,${date ?? '7'},$,$,1);`);
    expect(text).toContain(`#3=IFCQUANTITYCOUNT('N',$,$,${written ?? count},$);`);
    const kept = /IFCQUANTITYCOUNT\('C',\$,\$,([^,]*),\$\)/.exec(text)?.[1];
    if (written === null) expect(Number(kept)).toBe(4);
    else if (/\d/.test(written)) expect(Number(kept)).toBe(Number(written));
    else expect(kept).toBe(written);

    const refused = (stats.warnings ?? []).filter((warning) => warning.includes('not written'));
    expect(refused).toHaveLength(date === null ? 4 : 0);
    if (date === null) {
      for (const [id, name] of [[2, 'LastModifiedDate'], [history, 'LastModifiedDate'], [3, 'CountValue'], [quantity, 'CountValue']]) {
        const message = `entity #${id}: attribute ${name} not written - ${JSON.stringify(value)} is not a number and the slot holds numbers only`;
        expect(refused.some((warning) => warning.endsWith(message)), message).toBe(true);
      }
    }
  });
});

it('refuses a count no double holds in an older file, as a REAL attribute does (#15053)', () => {
  const line = "#3=IFCQUANTITYCOUNT('N',$,$,4.,$);";
  const refused: string[] = [];
  const { text } = applySourceLineMutations(null, 3, line, 'IfcQuantityCount', new Map([['CountValue', '1e400']]), 'IFC4', false,
    (name, reason) => refused.push(`${name}: ${reason}`));
  expect(text).toBe(line);
  expect(refused).toEqual(['CountValue: "1e400" is not a number and the slot holds numbers only']);
});
