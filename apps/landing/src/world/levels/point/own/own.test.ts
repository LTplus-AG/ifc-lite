/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** node_modules/.bin/tsx --test src/world/levels/point/own/own.test.ts */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BANDS } from '../common.glsl.js';
import { argumentsOf, plainText } from '../field.js';
import { compose } from '../layout.js';
import { readOwn } from './read.js';
import { Refusal, rowFinder, Scanner } from './scan.js';
import { pointScore, refsOf } from './step.js';

const HEAD = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a;b','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const TAIL = 'ENDSEC;\nEND-ISO-10303-21;\n';
const BODY = `#1=IFCPROJECT('0000000000000000000001',$,'Haus \\X2\\00FC\\X0\\ber',$,$,$,$,(#9),#8);
#2=IFCBUILDING('0000000000000000000002',$,'B',$,$,$,$,$,$,$,$,$);
#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));
#4=IFCWALL('0000000000000000000004',$,'It''s; a #77 /* wall */',$,$,#5,$,$,$);
#5=IFCLOCALPLACEMENT($,#6);
#6=IFCAXIS2PLACEMENT3D(#7,$,$);
/* a comment; with #99=IFCWALL( in it */
#7=IFCCARTESIANPOINT((12.25,-3.5,2.75));
#10=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000005',$,$,$,(#4),#2);
`;

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const scan = (text: string, slice: number): Scanner => {
  const bytes = encode(text);
  const scanner = new Scanner(bytes.length);
  for (let at = 0; at < bytes.length; at += slice) scanner.feed(bytes.subarray(at, at + slice), at);
  return scanner;
};
const read = (text: string | Uint8Array<ArrayBuffer>) => readOwn(new Blob([text]), 'my.ifc', 'IfcWall\nIfcProject\n', () => {});

test('finds the same records however the file is cut', () => {
  const text = HEAD + BODY + TAIL;
  const whole = scan(text, 1 << 20);
  assert.equal(whole.count, 8);
  assert.ok(whole.complete);
  const { ids, offsets, lengths } = whole.records();
  for (let n = 0; n < whole.count; n += 1) {
    const line = text.slice(offsets[n], offsets[n] + lengths[n]);
    assert.ok(line.startsWith(`#${ids[n]}=`) && line.endsWith(';'), line);
  }
  for (const slice of [1, 2, 3, 7, 64]) {
    const cut = scan(text, slice);
    assert.deepEqual([...cut.records().offsets.slice(0, 8)], [...offsets.slice(0, 8)]);
    assert.equal(cut.header, whole.header);
  }
});

test('a text that never ends costs one record, not the file', () => {
  const scanner = scan(`${HEAD}#1=IFCWALL('open,$);\n#2=IFCDOOR('x');\n#3=IFCDOOR('y');\n${TAIL}`, 5);
  assert.deepEqual([...scanner.records().ids.slice(0, scanner.count)], [2, 3]);
  assert.equal(scanner.broken, 1);
});

test('finds rows by id in sorted, shuffled and sparse files', () => {
  for (const ids of [[1, 5, 9], [9, 1, 5], [4_000_000_000, 7, 12]]) {
    const find = rowFinder({ count: 3, ids: Uint32Array.from(ids), offsets: new Uint32Array(3), lengths: new Uint32Array(3), types: new Uint16Array(3), typeNames: [] });
    ids.forEach((id, row) => assert.equal(find(id), row));
    assert.equal(find(6), -1);
  }
});

test('reads texts and references as STEP writes them', () => {
  assert.equal(plainText("'It''s \\X2\\00FC\\X0\\ \\S\\d \\X\\E9'"), "It's ü ä é");
  assert.deepEqual(refsOf("#4=IFCWALL('#77',$,#5,(#6,#7));"), [5, 6, 7]);
  assert.deepEqual(argumentsOf("#4=IFCWALL('a,(b', #5 ,(#6,#7));"), ["'a,(b'", '#5', '(#6,#7)']);
  assert.equal(pointScore('#7=IFCCARTESIANPOINT((0,0));'), -1);
  // Short numbers before long ones, and any number before nothing but zeros.
  const scores = ['(12.25,-3.5,2.75)', '(4945.499999999998,-1683.9999999999836,0.)', '(0.,0.,0.)'].map((xyz) => pointScore(`#7=IFCCARTESIANPOINT(${xyz});`));
  assert.ok(scores[0] > scores[1] && scores[1] > scores[2], scores.join(' '));
});

test('follows a point up to its project, and puts its full stop in the middle of the die', async () => {
  const { field, facts } = await read(HEAD + BODY + TAIL);
  assert.deepEqual(field.chain, [7, 6, 5, 4, 10, 2, 3, 1]);
  assert.deepEqual(facts.element, { expressId: 4, type: 'IfcWall', name: "It's; a #77 /* wall */", globalId: '0000000000000000000004' });
  assert.equal(facts.project, 'Haus über');
  assert.equal(facts.schema, 'IFC4');
  assert.equal(facts.point.line, '#7=IFCCARTESIANPOINT((12.25,-3.5,2.75));');
  assert.equal(field.index.text[64], 46);
  assert.equal(field.index.expressIds[64], 7);
  for (const narrow of [false, true]) {
    const layout = compose(field, narrow);
    assert.ok(layout.bands.length <= MAX_BANDS);
    assert.ok(layout.find(7, '#7'));
    assert.ok(layout.find(6, '#7'));
  }
});

test('sets a long point in rows, with the full stop where the camera falls', async () => {
  const long = '#7=IFCCARTESIANPOINT((-1683999.99999999836,4945123.499999999998,1234567.000000000123));';
  const { field, facts } = await read(HEAD + BODY.replace(/#7=IFCCART.*\n/, `${long}\n`) + TAIL);
  assert.equal(facts.point.line, long);
  const { slugs, columns, grid } = compose(field, false);
  assert.equal(slugs.filter(({ line }) => line === long).map(({ text }) => text).join('').includes(long), true);
  const slug = slugs.find(({ line, text }) => line === long && text.includes('.'));
  assert.ok(slug);
  assert.equal(grid[(slug.row * columns + slug.column + slug.text.indexOf('.')) * 4], 14);
  assert.ok(Math.abs(slug.band.left + (slug.column + slug.text.indexOf('.') + 0.5) * 0.618 * 0.33) < 1e-9);
});

test('a file that stops in the middle still shows what it has', async () => {
  const { facts } = await read(HEAD + BODY);
  assert.equal(facts.complete, false);
  const cut = await read(HEAD + BODY.slice(0, -40));
  assert.equal(cut.facts.element?.expressId, 4);
});

test('names in an old alphabet are read byte by byte', async () => {
  const bytes = encode(HEAD + BODY.replace("It''s;", 'K@che'));
  bytes[bytes.indexOf(64)] = 0xfc;
  assert.equal((await read(bytes)).facts.element?.name, 'Küche a #77 /* wall */');
});

test('says in plain words what it cannot show', async () => {
  const refused = async (content: string, words: RegExp): Promise<void> => {
    await assert.rejects(read(content), (error) => error instanceof Refusal && words.test(error.message), content.slice(0, 40));
  };
  await refused('', /empty/);
  await refused('PK\u0003\u0004', /zip/);
  await refused('<?xml version="1.0"?>', /XML/);
  await refused('{"header":{}}', /JSON/);
  await refused('hello', /not an IFC file/);
  await refused(HEAD.replace('IFC4', 'AUTOMOTIVE_DESIGN') + BODY + TAIL, /not a building/);
  await refused(HEAD + TAIL, /no records/);
  await refused(`${HEAD}#1=IFCPROJECT('0000000000000000000001',$,$,$,$,$,$,$,$);\n${TAIL}`, /no point/);
});
