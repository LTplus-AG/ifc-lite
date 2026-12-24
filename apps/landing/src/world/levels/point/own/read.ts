/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** From a chosen file to what stops `point` and `bits` draw. Runs in the worker; the test calls it directly. */
import type { Field, IndexRows } from '../field.js';
import { argumentsOf, plainText } from '../field.js';
import { Follower } from './follow.js';
import type { OwnFacts } from './index.js';
import { rowFinder, type Records, Refusal, Scanner } from './scan.js';
import { Shelf } from './shelf.js';

export interface OwnField { field: Field; facts: OwnFacts }

const SLICE = 1 << 22;
const AHEAD = 4;
/** As in world/point/build.mjs: lines on both sides of a link, samples from all over the file, characters kept. */
const AROUND = 26;
const FILL_RUNS = 44;
const FILL = 40;
const LONGEST = 368;
/** Characters of a line in the chain. A storey may name a hundred thousand elements. */
const LINK = 1 << 20;
/** Rows of the die and the place of the hero line among them, as in levels/bits/die.ts. */
const ROWS = 128;
const HERO_ROW = 64;
/** More links than this are out of sight. */
const LINKS = 17;

/** What the first bytes give away, in words for the visitor. */
function refuseOthers(head: Uint8Array, size: number): void {
  if (!size) throw new Refusal('This file is empty.');
  const text = String.fromCharCode(...head.subarray(0, 400)).replace(/^ï»¿/, '').trimStart();
  if (text.startsWith('PK')) throw new Refusal('This is a zip file. Unpack it and choose the .ifc inside.');
  if (text.startsWith('<')) throw new Refusal('This is an XML file. This page reads IFC as STEP text, the usual .ifc.');
  if (text.startsWith('{') || text.startsWith('[')) throw new Refusal('This is a JSON file. This page reads IFC as STEP text, the usual .ifc.');
  if (!/ISO-10303-21/.test(text)) throw new Refusal('This is not an IFC file. An .ifc begins with ISO-10303-21.');
}

async function scan(file: Blob, onStep: (share: number, records: number) => void): Promise<Scanner> {
  const scanner = new Scanner(file.size);
  let told = 0;
  // The next slices are on their way while one is scanned.
  const ahead: Array<Promise<ArrayBuffer>> = [];
  for (let at = 0; at < file.size; at += SLICE) {
    for (let next = at + ahead.length * SLICE; next < file.size && ahead.length <= AHEAD; next += SLICE) {
      const slice = file.slice(next, next + SLICE).arrayBuffer();
      slice.catch(() => { /* swallow-ok: told where the slice is awaited, unless an earlier one ends the work */ });
      ahead.push(slice);
    }
    const bytes = new Uint8Array((await ahead.shift()) ?? new ArrayBuffer(0));
    if (!at) refuseOthers(bytes, file.size);
    scanner.feed(bytes, at);
    const now = performance.now();
    if (now - told > 100) {
      told = now;
      onStep(Math.min(1, (at + bytes.length) / file.size), scanner.count);
    }
  }
  if (!file.size) refuseOthers(new Uint8Array(), 0);
  onStep(1, scanner.count);
  return scanner;
}

const schemaOf = (header: string): string => /FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/i.exec(header)?.[1].trim().toUpperCase() ?? '';

/** The index around the hero line. Its row is always the same one, so rows before the first record stay empty. */
async function dieRows(records: Records, shelf: Shelf, row: number, dot: number, size: number): Promise<IndexRows> {
  const first = row - HERO_ROW;
  const pick = (values: ArrayLike<number>): number[] =>
    Array.from({ length: ROWS }, (_, r) => (first + r >= 0 && first + r < records.count ? values[first + r] : 0));
  const textFirst = dot - HERO_ROW;
  const [from, to] = [Math.max(0, textFirst), Math.min(size, textFirst + ROWS)];
  const bytes = await shelf.bytes(from, to - from);
  const text = Array.from({ length: ROWS }, (_, r) => bytes[textFirst + r - from] ?? 0);
  const typeIndices = pick(records.types);
  return {
    first, expressIds: pick(records.ids), byteOffsets: pick(records.offsets), byteLengths: pick(records.lengths), typeIndices,
    textFirst, text, typeNames: Object.fromEntries(typeIndices.map((type) => [type, records.typeNames[type] ?? ''])),
  };
}

/** `spelled` is names.txt. */
export async function readOwn(file: Blob, name: string, spelled: string, onStep: (share: number, records: number) => void): Promise<OwnField> {
  const scanner = await scan(file, onStep);
  const records = scanner.records();
  const schema = schemaOf(scanner.header);
  if (schema && !schema.startsWith('IFC')) throw new Refusal(`This is a STEP file, but not a building: its schema is ${schema.slice(0, 40)}.`);
  if (!records.count) throw new Refusal('This file has an IFC header, but no records after it.');

  const shelf = new Shelf(file, records);
  const rowOf = rowFinder(records);
  const { chain: whole, element } = await new Follower(records, shelf, rowOf).find();
  const chain = whole.filter((id) => rowOf(id) >= 0).slice(0, LINKS);
  const [heroId] = chain;

  const runs: Array<[number, number]> = [];
  const text: string[][] = [];
  const take = async (first: number, count: number): Promise<void> => {
    const from = Math.max(0, Math.min(first, records.count - count));
    const lines: string[] = [];
    for (let row = from; row < Math.min(records.count, from + count); row += 1) {
      const line = await shelf.line(row, chain.includes(records.ids[row]) ? LINK : LONGEST);
      lines.push(line);
    }
    runs.push([from, lines.length]);
    text.push(lines);
  };
  for (const id of chain) await take(rowOf(id) - AROUND, AROUND * 2 + 1);
  for (let i = 0; i < FILL_RUNS; i += 1) await take(Math.floor(((i + 0.5) / FILL_RUNS) * records.count), FILL);

  const heroRow = rowOf(heroId);
  const known = new Map(spelled.split('\n').map((type) => [type.toUpperCase(), type]));
  const names = Object.fromEntries(records.typeNames.map((type) => [type, known.get(type) ?? type]));
  const written = await shelf.bytes(records.offsets[heroRow], records.lengths[heroRow]);
  const index = await dieRows(records, shelf, heroRow, records.offsets[heroRow] + written.indexOf(46), file.size);

  const about = async (id: number): Promise<{ line: string; type: string }> => {
    const row = rowOf(id);
    return { line: await shelf.line(row), type: records.typeNames[records.types[row]] };
  };
  const line = await shelf.line(heroRow);
  const part = element && rowOf(element) >= 0 ? await about(element) : null;
  const given = part ? argumentsOf(part.line) : [];
  const project = records.typeNames.indexOf('IFCPROJECT');
  const projectRow = project < 0 ? -1 : records.types.subarray(0, records.count).indexOf(project);
  return {
    field: { file: name, bytes: file.size, records: records.count, hero: heroId, citedBy: chain.slice(1, 2), chain, runs, index, names, text },
    facts: {
      name, bytes: file.size, schema, records: records.count, point: { expressId: heroId, line },
      element: part && { expressId: element, type: names[part.type], name: plainText(given[2]), globalId: plainText(given[0]) },
      project: projectRow < 0 ? '' : plainText(argumentsOf(await shelf.line(projectRow))[2]),
      complete: scanner.complete,
    },
  };
}
