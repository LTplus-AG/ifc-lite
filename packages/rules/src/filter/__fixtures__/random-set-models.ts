/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Small random models with property and quantity sets of many shapes, for tests that compare two ways to read them (#15259). */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';

export const guid = (id: number) => String(id).padStart(22, '0');

export async function parse(records: readonly string[]): Promise<IfcDataStore> {
  const text = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

export function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties ?? null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id, options) => extractPropertiesOnDemand(store, id, current, occurrence, options) as ReturnType<MutablePropertyView['getForEntity']>, { readsByName: true });
  view.setQuantityExtractor((id, current = view) => extractQuantitiesOnDemand(store, id, current) as ReturnType<MutablePropertyView['getQuantitiesForEntity']>);
  return view;
}

export const NAMES = ['Pset_WallCommon', 'pset_WALLcommon', 'Pset_DoorCommon', 'Other', '/Wall/', 'Caf\\X2\\00E9\\X0\\'];
export const PROPS = ['A', 'B', 'LiningDepth', 'C'];

export function randomOf(seed: number) {
  let state = seed;
  const next = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (p: number) => next() < p, int: (n: number) => Math.floor(next() * n), of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}
export type Random = ReturnType<typeof randomOf>;

/** What a model of `randomModel` holds, so that a test can require every shape. */
export const seen = new Set<string>();

export function randomModel(r: Random): { records: string[]; walls: number[]; types: number[]; sets: number[]; rels: number[] } {
  const records: string[] = [], sets: number[] = [], qsets: number[] = [], rels: number[] = [];
  let next = 10;
  const add = (body: (id: number) => string) => { const id = next++; records.push(`#${id}=${body(id)};`); return id; };
  const note = <T>(shape: string, value: T): T => { seen.add(shape); return value; };
  const nameOf = () => r.chance(0.06) ? note('unset name', '$') : r.chance(0.06) ? note('empty name', "''") : r.chance(0.04) ? note('name of another type', '12') : `'${r.of(NAMES)}'`;
  const member = (): number | string => {
    const name = `'${r.of(PROPS)}'`, value = () => r.of(["IFCLABEL('x')", 'IFCREAL(2.)', 'IFCBOOLEAN(.T.)', '$', "IFCLABEL('')"]);
    switch (r.int(7)) {
      case 0: return note('enumeration', add(() => `IFCPROPERTYENUMERATEDVALUE(${name},$,(IFCLABEL('x'),IFCLABEL('y')),$)`));
      case 1: return note('list', add(() => `IFCPROPERTYLISTVALUE(${name},$,(IFCREAL(1.),IFCREAL(2.)),$)`));
      case 2: { const inner = add(() => `IFCPROPERTYSINGLEVALUE('In',$,${value()},$)`); return note('complex', add(() => `IFCCOMPLEXPROPERTY(${name},$,'U',(#${inner}))`)); }
      case 3: if (r.chance(0.3)) return note('missing member', '#99999'); // falls through
      default: return add(() => `IFCPROPERTYSINGLEVALUE(${name},$,${value()},$)`);
    }
  };
  const members = (make: () => number | string) => Array.from({ length: r.chance(0.12) ? note('empty set', 0) : 1 + r.int(3) }, make).map((m) => typeof m === 'number' ? `#${m}` : m).join(',');
  const pset = () => { const id = add((self) => `IFCPROPERTYSET('${guid(self)}',$,${nameOf()},$,(${members(member)}))`); sets.push(id); return id; };
  const qset = () => {
    const list = r.chance(0.08) ? note('broken quantities', '$') : `(${members(() => r.chance(0.1) ? note('missing quantity', '#99998')
      : add(() => `IFCQUANTITYLENGTH('Q',$,$,${r.of(['1.', '-2.', '$', '1.E+999'])},$)`))})`;
    const id = add((self) => `IFCELEMENTQUANTITY('${guid(self)}',$,${nameOf()},$,$,${list})`); qsets.push(id); return id;
  };
  const lining = () => note('predefined set', add((self) => `IFCDOORLININGPROPERTIES('${guid(self)}',$,'Lining',$,0.05,0.04,$,$,$,$,$,$,$,$,$,$,$)`));
  const relate = (to: readonly number[], set: number | string) => { rels.push(add((id) => `IFCRELDEFINESBYPROPERTIES('${guid(id)}',$,$,$,(${to.map((t) => `#${t}`).join(',')}),${typeof set === 'number' ? `#${set}` : set})`)); };

  for (let i = 0; i < 6; i++) pset();
  for (let i = 0; i < 3; i++) qset();
  const types = Array.from({ length: 2 }, () => add((id) => `IFCDOORTYPE('${guid(id)}',$,'T',$,$,${r.chance(0.2) ? '$' : `(${[r.of(sets), r.of(sets), r.of(qsets), ...(r.chance(0.6) ? [lining()] : [])].map((s) => `#${s}`).join(',')})`},$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$)`));
  if (r.chance(0.5)) relate([types[0]], note('set related to a type', pset()));
  const walls = Array.from({ length: 6 }, (_, i) => add((id) => `IFCDOOR('${guid(id)}',$,'D${i}',$,$,$,$,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$)`));
  for (const wall of walls) for (let i = r.int(4); i > 0; i--) relate([wall], r.chance(0.5) ? pset() : qset());
  relate(walls.slice(1, 4), note('shared set', r.of(sets)));
  relate(walls.slice(0, 2), note('set listed twice', r.of(sets)));
  if (r.chance(0.3)) relate([r.of(walls)], note('set of definitions', `IFCPROPERTYSETDEFINITIONSET((#${r.of(sets)},#${r.of(qsets)}))`));
  if (r.chance(0.3)) relate([r.of(walls)], note('predefined set on an element', lining()));
  if (r.chance(0.2)) relate([r.of(walls)], '#99997');
  types.forEach((type, i) => { const of = walls.slice(i * 2, i * 2 + 2); add((id) => `IFCRELDEFINESBYTYPE('${guid(id)}',$,$,$,(${of.map((w) => `#${w}`).join(',')}),#${type})`); });
  // Relationships need not stand in the order of their numbers.
  if (r.chance(0.5)) for (let i = records.length - 1; i > 0; i--) { const j = r.int(i + 1); [records[i], records[j]] = [records[j], records[i]]; }
  return { records, walls, types, sets, rels };
}
