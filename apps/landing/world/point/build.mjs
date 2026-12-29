/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Takes the text of stops `point` and `bits` out of the real file, unchanged.
 *   node world/point/build.mjs [file.ifc] [point id]
 * Without an id it is the one in terrace.json, step.heroVertex. Writes public/world/point/field.txt (runs of whole lines) and field.json (where they come from, the chain of
 * citations from the point up to IfcProject, and the index columns the parser would build for the lines around it).
 * Also src/world/levels/point/own/names.txt: every entity name as EXPRESS spells it, for a file the visitor opens.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IFC_ENTITY_NAMES } from '../../../../packages/data/src/ifc-schema/generated/entity-names.ts';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const file = process.argv[2] ?? at('../../public/world/model/terrace.ifc');
const source = readFileSync(file);
const text = source.toString('latin1');

/** Every record of the DATA section: id, type, byte offset and length up to and including the semicolon. */
const records = [];
{
  const line = /^#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(.*\);[ \t]*\r?$/gm;
  for (let m = line.exec(text); m; m = line.exec(text)) {
    const body = m[0].trimEnd();
    records.push({ id: Number(m[1]), type: m[2], offset: m.index, length: body.length, body });
  }
}
const row = new Map(records.map((record, i) => [record.id, i]));

/** Ids a record cites, not counting `#` inside strings. */
const cites = (record) =>
  [...record.body.slice(record.body.indexOf('=')).replace(/'(?:[^']|'')*'/g, "''").matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
const citedBy = new Map();
for (const record of records) {
  for (const id of new Set(cites(record))) citedBy.set(id, [...(citedBy.get(id) ?? []), record.id]);
}

const heroId = Number(process.argv[3] ?? findPoint());
if (records[row.get(heroId)]?.type !== 'IFCCARTESIANPOINT') throw new Error(`#${heroId} is not an IFCCARTESIANPOINT`);

function findPoint() {
  const { step } = JSON.parse(readFileSync(file.replace(/\.ifc$/, '.json'), 'utf8'));
  const { expressId, text: line } = step.heroVertex;
  if (!text.includes(`\n${line}`)) throw new Error(`terrace.json and ${file} disagree about #${expressId}`);
  return expressId;
}

/** Shortest way up: through whatever cites a record, and from a relationship to its relating object. */
function chainToProject(start) {
  const cameFrom = new Map([[start, 0]]);
  const queue = [start];
  while (queue.length) {
    const id = queue.shift();
    const { type } = records[row.get(id)];
    if (type === 'IFCPROJECT') {
      const chain = [];
      for (let step = id; step; step = cameFrom.get(step)) chain.unshift(step);
      return chain;
    }
    let next = citedBy.get(id) ?? [];
    const args = records[row.get(id)].body;
    if (type === 'IFCRELAGGREGATES') next = [Number(/#(\d+),\(/.exec(args.slice(args.indexOf('=')))[1])];
    else if (type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') next = [Number(/#(\d+)\);$/.exec(args)[1])];
    else next = next.filter((n) => !/^IFCREL(?!AGG|CONT)/.test(records[row.get(n)].type));
    for (const n of next) if (!cameFrom.has(n)) { cameFrom.set(n, id); queue.push(n); }
  }
  throw new Error(`#${start} does not lead to IFCPROJECT`);
}
const chain = chainToProject(heroId);

// Runs of consecutive records: one around each link of the chain, then an even sample through the file.
const AROUND = 26;
const FILL_RUNS = 44;
const FILL = 40;
/** Point lists run to 170 kB in one record: only their beginning is set. */
const LONGEST = 368;
/** A line of the chain is kept up to the ids of its neighbours in the chain, so a thread can end on them. */
const needed = ({ id, body }) => {
  const i = chain.indexOf(id);
  if (i < 0) return 0;
  return Math.max(...[chain[i - 1], chain[i + 1]].map((other) => (other ? body.search(new RegExp(`#${other}(?!\\d)`)) : -1))) + 80;
};
const runs = [];
const text2 = [];
const take = (first, count) => {
  const from = Math.max(0, Math.min(first, records.length - count));
  const part = records.slice(from, from + count);
  runs.push([from, part.length]);
  text2.push(...part.map((r) => r.body.slice(0, Math.max(LONGEST, needed(r)))));
};
for (const id of chain) take(row.get(id) - AROUND, AROUND * 2 + 1);
for (let i = 0; i < FILL_RUNS; i += 1) take(Math.floor(((i + 0.5) / FILL_RUNS) * records.length), FILL);

// The parser's compact entity index (packages/parser/src/compact-entity-index-columns.ts) for the rows of the die.
const typeStrings = [];
const typeOf = new Map();
for (const { type } of records) if (!typeOf.has(type)) { typeOf.set(type, typeStrings.length); typeStrings.push(type); }
const DIE_ROWS = 128;
/** The place of the hero line among them, as in src/world/levels/bits/die.ts. */
const HERO_ROW = 64;
const first = Math.max(0, Math.min(row.get(heroId) - HERO_ROW, records.length - DIE_ROWS));
const die = records.slice(first, first + DIE_ROWS);
/** The source bytes beside them, so that the decimal point of the hero line lies in the hero's own row. */
const hero = records[row.get(heroId)];
const textFirst = hero.offset + hero.body.indexOf('.') - (row.get(heroId) - first);
const pick = (key) => die.map((record) => (key === 'type' ? typeOf.get(record.type) : record[key]));

const shownTypes = [...text2.map((line) => /=\s*([A-Z0-9_]+)/.exec(line)?.[1] ?? ''), ...die.map(({ type }) => type)].filter(Boolean);
const out = at('../../public/world/point/');
mkdirSync(out, { recursive: true });
writeFileSync(`${out}field.txt`, `${text2.join('\n')}\n`);
writeFileSync(`${out}field.json`, `${JSON.stringify({
  file: file.split('/').pop(), bytes: source.length, records: records.length,
  hero: heroId, citedBy: citedBy.get(heroId), chain, runs,
  // As EXPRESS spells the types in these lines.
  names: Object.fromEntries([...new Set(shownTypes)].sort().map((type) => [type, IFC_ENTITY_NAMES[type] ?? type])),
  index: {
    first, expressIds: pick('id'), byteOffsets: pick('offset'), byteLengths: pick('length'), typeIndices: pick('type'),
    textFirst, text: [...source.subarray(textFirst, textFirst + DIE_ROWS)],
    typeNames: Object.fromEntries(die.map((r) => [typeOf.get(r.type), r.type])),
  },
})}\n`);
writeFileSync(at('../../src/world/levels/point/own/names.txt'), `${[...new Set(Object.values(IFC_ENTITY_NAMES))].sort().join('\n')}\n`);
console.log(`${records.length} records, chain ${chain.map((id) => `#${id} ${records[row.get(id)].type}`).join(' > ')}`);
console.log(`${text2.length} lines, ${text2.join('\n').length} bytes; cited by ${citedBy.get(heroId).join(' ')}`);
