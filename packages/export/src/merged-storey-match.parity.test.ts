/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript half of the merged storey-matching parity pin. The Rust half is
 * `rust/export/tests/merged_storey_match_parity.rs`; both read
 * `rust/export/tests/fixtures/merged_storey_match_vectors.json`, whose `about`
 * documents each field.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeExportOptions, type MergeModelInput } from './merged-exporter.js';
import { readStepSlots } from './step-argument-parser.js';

interface Storey { key: string; guid?: string; name: string; elevation: string; empty?: boolean }
interface Building { type?: string; key: string; guid?: string; name: string; storeys: Storey[] }
interface Model { unit: string; buildings: Building[]; storeys?: Storey[] }
interface Case {
  name: string;
  schema?: MergeExportOptions['schema'];
  options?: Pick<MergeExportOptions, 'mergeBuildings' | 'mergeStoreys' | 'dropEmptyContainers'>;
  models: [Model, Model];
  matches: Record<string, string | null>;
  moved?: string[];
  buildings?: number;
}

// NOT guarded by existsSync: a missing fixture means the pin is not enforced.
const cases: Case[] = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../rust/export/tests/fixtures/merged_storey_match_vectors.json', import.meta.url)), 'utf8',
)).cases;

const guid = (key: string) => key.padEnd(22, '0');
const guidOf = (container: { key: string; guid?: string }) => guid(container.guid ?? container.key);
const storeysOf = (model: Model) => [...model.buildings.flatMap(b => b.storeys), ...(model.storeys ?? [])].filter(s => !s.empty);

function render(model: Model, tag: string, schema: string): string {
  const lines: string[] = [];
  const add = (record: string) => { lines.push(`#${lines.length + 1}=${record};`); return `#${lines.length}`; };
  const aggregate = (parent: string, children: string[]) => {
    if (children.length) add(`IFCRELAGGREGATES('${guid(`${tag}r${lines.length}`)}',$,$,$,${parent},(${children.join(',')}))`);
  };
  const storey = (s: Storey) => {
    const ref = add(`IFCBUILDINGSTOREY('${guidOf(s)}',$,'${s.name}',$,$,$,$,$,.ELEMENT.,${s.elevation})`);
    if (s.empty) return ref;
    const wall = add(`IFCWALL('${guid(`w${s.key}`)}',$,'W',$,$,$,$,$,$)`);
    add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`c${s.key}`)}',$,$,$,(${wall}),${ref})`);
    return ref;
  };
  const units = add(`IFCUNITASSIGNMENT((${add(`IFCSIUNIT(*,.LENGTHUNIT.,${model.unit},.METRE.)`)}))`);
  const project = add(`IFCPROJECT('${guid(`${tag}p`)}',$,'P',$,$,$,$,$,${units})`);
  const site = add(`IFCSITE('${guid(`${tag}s`)}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$)`);
  aggregate(project, [site]);
  aggregate(site, model.buildings.map(b => {
    const ref = add(b.type
      ? `${b.type}('${guidOf(b)}',$,'${b.name}',$,$,$,$,$,.ELEMENT.,$)`
      : `IFCBUILDING('${guidOf(b)}',$,'${b.name}',$,$,$,$,$,.ELEMENT.,$,$,$)`);
    aggregate(ref, b.storeys.map(storey));
    return ref;
  }));
  (model.storeys ?? []).forEach(storey);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

/** Merge the models; the record of the storey each wall ends up in, by the wall's GlobalId, and how many storeys and buildings are written. */
async function storeyOfWalls(models: Model[], schema: NonNullable<Case['schema']>, options: Partial<MergeExportOptions>): Promise<{ homes: Map<string, string>; storeys: number; buildings: number; warnings: string[] }> {
  const inputs: MergeModelInput[] = await Promise.all(models.map(async (model, i) => {
    const bytes = new TextEncoder().encode(render(model, `m${i}`, schema));
    return { id: `m${i}`, name: `m${i}`, dataStore: await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer) };
  }));
  const { content, stats } = new MergedExporter(inputs).export({ schema, ...options });
  const guids = new Map<string, string>();
  const homes = new Map<string, string>();
  const containments: Array<readonly string[]> = [];
  let storeys = 0, buildings = 0;
  for (const line of new TextDecoder().decode(content).split('\n')) {
    const record = readStepSlots(line);
    if (!record) continue;
    guids.set(line.slice(0, line.indexOf('=')), record.slots[0].slice(1, -1));
    if (record.type === 'IFCBUILDINGSTOREY') storeys++;
    if (record.type === 'IFCBUILDING' || record.type === 'IFCBRIDGE') buildings++;
    if (record.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') containments.push(record.slots);
  }
  for (const slots of containments) {
    for (const wall of slots[4].slice(1, -1).split(',')) homes.set(guids.get(wall)!, slots[5]);
  }
  return { homes, storeys, buildings, warnings: stats.warnings };
}

async function expectMatches(
  models: [Model, Model], options: Partial<MergeExportOptions>, matches: Case['matches'], schema: NonNullable<Case['schema']> = 'IFC4', moved: string[] = [], written?: number,
): Promise<void> {
  const [first, later] = models.map(storeysOf);
  expect(Object.keys(matches).sort(), 'every later storey has an expectation').toEqual(later.map(s => s.key).sort());
  const { homes, storeys, buildings, warnings } = await storeyOfWalls(models, schema, options);
  const homeOf = (s: { key: string }) => homes.get(guid(`w${s.key}`));
  // Each first-model storey and each unmatched later one is a storey of its own.
  const own = [...first, ...later.filter(s => matches[s.key] === null)];
  expect(new Set(own.map(homeOf)).size, 'storeys with a wall of their own').toBe(own.length);
  expect(storeys, 'storeys written').toBe(own.length);
  const ends = Object.fromEntries(later.map(s => [s.key, first.find(f => homeOf(f) === homeOf(s))?.key ?? null]));
  expect(ends).toEqual(matches);
  if (written !== undefined) expect(buildings, 'buildings written').toBe(written);
  const listed = moved.length ? [`${moved.length} storey(s) were merged into a storey of the first model at another height, and their elements are now listed there: ${moved.join('; ')}.`] : [];
  expect(warnings.filter(w => w.includes('at another height'))).toEqual(listed);
}

describe('merged storey-matching parity vectors', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThan(0));
  for (const c of cases) it(c.name, () => expectMatches(c.models, c.options ?? {}, c.matches, c.schema, c.moved, c.buildings));

  // Not a vector: the Rust merge federates a model in another unit.
  it('normalize compares heights in metres across units', () => expectMatches([
    { unit: '$', buildings: [{ key: 'A', name: 'H', storeys: [{ key: 'Aeg', name: 'EG', elevation: '450.' }, { key: 'Aog', name: '1.OG', elevation: '453.' }] }] },
    { unit: '.MILLI.', buildings: [{ key: 'P', name: 'H', storeys: [{ key: 'Pl1', name: 'Level 1', elevation: '453300.' }] }] },
  ], { unitReconciliation: 'normalize' }, { Pl1: 'Aog' }, 'IFC4', ['"Level 1" (453.3 m) into "1.OG" (453 m)']));

  // Not a vector: only this side read `1.E400` as Infinity, within 1 % of which every height lies (Rust: #7678).
  it('a first-model storey at 1.E400 takes no storey by height', () => expectMatches([
    { unit: '$', buildings: [{ key: 'A', name: 'H', storeys: [{ key: 'Ahi', name: 'Huge', elevation: '1.E400' }, { key: 'Aeg', name: 'EG', elevation: '3.' }] }] },
    { unit: '$', buildings: [{ key: 'P', name: 'H', storeys: [{ key: 'Pl1', name: 'Level 1', elevation: '3.' }, { key: 'Pl9', name: 'Level 9', elevation: '90.' }] }] },
  ], {}, { Pl1: 'Aeg', Pl9: null }));
});
