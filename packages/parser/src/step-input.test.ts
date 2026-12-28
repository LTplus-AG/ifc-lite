/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { plainStepModelBytes } from './step-input.js';

const model = (records: string, schema = "('IFC4')") => new TextEncoder().encode(
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','',(''),(''),'','','');\nFILE_SCHEMA(${schema});\nENDSEC;\nDATA;\n${records}\nENDSEC;\nEND-ISO-10303-21;\n`,
);
const WALL = "#1=IFCWALL('0000000000000000000001',$,'It''s (a, wall)',$,$,$,$,$,$);";
const wall = (value: string) => `#2=IFCWALL('0000000000000000000002',$,$,$,$,$,$,${value},$);`;
const nested = (levels: number) => '('.repeat(levels) + '1' + ')'.repeat(levels);
const values = (count: number) => Array(count).fill('$').join(',');

describe('plainStepModelBytes', () => {
  it.each([
    ['one record', WALL],
    ['a long string with brackets and commas', wall(`'${'(,'.repeat(5000)}'`)],
    ['a list of 100,000 values', wall(`(${values(100_000)})`)],
    ['256 attributes', `#2=IFCWALL(${values(256)});`],
    ['a list 99 levels deep', wall(nested(99) + ' '.repeat(200))],
  ])('returns the bytes of a model with %s', async (_name, records) => {
    const bytes = model(records);
    expect(await plainStepModelBytes(bytes)).toEqual(bytes);
  });

  it.each([
    ['no record', ''],
    ['a record that cannot be read', '#1=garbage;'],
    ['an express id that is too large', `${WALL}\n#99999999999=IFCWALL();`],
    ['257 attributes', `#2=IFCWALL(${values(257)});`],
    ['257 attributes in the last of two records', `${WALL}\n#2=IFCWALL(${values(257)});`],
    ['a list 100 levels deep', wall(nested(100) + ' '.repeat(200))],
    ['a comment inside a long record', wall(`${' '.repeat(200)}/* ) */ $`)],
    ['257 attributes that a stray quote seems to enclose', `#2=IFCWALL(12'${values(258)}');`],
    ['257 attributes behind two strings in one value', `#2=IFCWALL('a' '${values(258)}');`],
    ['257 attributes behind a string with an escaped quote', `#2=IFCWALL('\\S\\')',${values(256)});`],
    ['an open string', "#2=IFCWALL('open,$);"],
  ])('leaves a model with %s to the parser', async (_name, records) => {
    expect(await plainStepModelBytes(model(records))).toBeUndefined();
  });

  it.each([
    "('IFC4X4_DEV_20250101')", "('ifc4x4_dev')", "('IFC4\\X\\584')", "('IFC4','IFC2X3')", "(/* IFC4X4 */ 'IFC4')", '($)', "('IFC4');\nFILE_SCHEMA(('IFC4X4')",
    "('IFC4');\nfile_schema(('IFC4X4_DEV_20250101')", "('IFC4');\nMY_FILE_SCHEMA(('IFC4')",
  ])('leaves a model with FILE_SCHEMA %s to the parser', async (schema) => {
    expect(await plainStepModelBytes(model(WALL, schema))).toBeUndefined();
  });

  it('tells a FILE_SCHEMA in a comment from one behind it', async () => {
    const accepted = async (before: string, schema = "FILE_SCHEMA(('IFC4'));") => {
      const text = new TextDecoder().decode(model(WALL)).replace("FILE_SCHEMA(('IFC4'));", before + schema);
      return await plainStepModelBytes(new TextEncoder().encode(text)) !== undefined;
    };
    // Revit starts every header with a comment.
    expect(await accepted('/****\n* STEP Physical File\n****/\n')).toBe(true);
    const commented = "/* FILE_SCHEMA(('IFC4')); */\n";
    expect(await accepted(commented)).toBe(false);
    expect(await accepted(commented, '')).toBe(false);
    expect(await accepted("/*/ FILE_SCHEMA(('IFC4')); */", '')).toBe(false);
    expect(await accepted(commented, "file_schema(('IFC4X4_DEV_20250101'));")).toBe(false);
  });

  it('leaves input that is no complete STEP file to the parser', async () => {
    const whole = model(WALL);
    for (const input of [new Uint8Array(0), new TextEncoder().encode('no'), whole.subarray(0, whole.length - 30), new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])]) {
      expect(await plainStepModelBytes(input)).toBeUndefined();
    }
  });
});
