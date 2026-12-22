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

interface Storey { key: string; guid?: string; name: string; elevation: string }
interface Building { key: string; guid?: string; name: string; storeys: Storey[] }
interface Model { unit: string; buildings: Building[]; storeys?: Storey[] }
interface Case {
  name: string;
  options?: Pick<MergeExportOptions, 'mergeBuildings' | 'mergeStoreys'>;
  models: [Model, Model];
  matches: Record<string, string | null>;
}

// NOT guarded by existsSync: a missing fixture means the pin is not enforced.
const cases: Case[] = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../rust/export/tests/fixtures/merged_storey_match_vectors.json', import.meta.url)), 'utf8',
)).cases;

const guid = (key: string) => key.padEnd(22, '0');
const guidOf = (container: { key: string; guid?: string }) => guid(container.guid ?? container.key);
const storeysOf = (model: Model) => [...model.buildings.flatMap(b => b.storeys), ...(model.storeys ?? [])];

function render(model: Model, tag: string): string {
  const lines: string[] = [];
  const add = (record: string) => { lines.push(`#${lines.length + 1}=${record};`); return `#${lines.length}`; };
  const aggregate = (parent: string, children: string[]) => {
    if (children.length) add(`IFCRELAGGREGATES('${guid(`${tag}r${lines.length}`)}',$,$,$,${parent},(${children.join(',')}))`);
  };
  const storey = (s: Storey) => {
    const ref = add(`IFCBUILDINGSTOREY('${guidOf(s)}',$,'${s.name}',$,$,$,$,$,.ELEMENT.,${s.elevation})`);
    const wall = add(`IFCWALL('${guid(`w${s.key}`)}',$,'W',$,$,$,$,$,$)`);
    add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`c${s.key}`)}',$,$,$,(${wall}),${ref})`);
    return ref;
  };
  const units = add(`IFCUNITASSIGNMENT((${add(`IFCSIUNIT(*,.LENGTHUNIT.,${model.unit},.METRE.)`)}))`);
  const project = add(`IFCPROJECT('${guid(`${tag}p`)}',$,'P',$,$,$,$,$,${units})`);
  const site = add(`IFCSITE('${guid(`${tag}s`)}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$)`);
  aggregate(project, [site]);
  aggregate(site, model.buildings.map(b => {
    const ref = add(`IFCBUILDING('${guidOf(b)}',$,'${b.name}',$,$,$,$,$,.ELEMENT.,$,$,$)`);
    aggregate(ref, b.storeys.map(storey));
    return ref;
  }));
  (model.storeys ?? []).forEach(storey);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

/** Merge the models; the GlobalId of the storey each wall ends up in, by the wall's. */
async function storeyOfWalls(models: Model[], options: Partial<MergeExportOptions>): Promise<{ homes: Map<string, string>; storeys: number }> {
  const inputs: MergeModelInput[] = await Promise.all(models.map(async (model, i) => {
    const bytes = new TextEncoder().encode(render(model, `m${i}`));
    return { id: `m${i}`, name: `m${i}`, dataStore: await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer) };
  }));
  const { content } = new MergedExporter(inputs).export({ schema: 'IFC4', ...options });
  const guids = new Map<string, string>();
  const homes = new Map<string, string>();
  const containments: Array<readonly string[]> = [];
  let storeys = 0;
  for (const line of new TextDecoder().decode(content).split('\n')) {
    const record = readStepSlots(line);
    if (!record) continue;
    guids.set(line.slice(0, line.indexOf('=')), record.slots[0].slice(1, -1));
    if (record.type === 'IFCBUILDINGSTOREY') storeys++;
    if (record.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') containments.push(record.slots);
  }
  for (const slots of containments) {
    for (const wall of slots[4].slice(1, -1).split(',')) homes.set(guids.get(wall)!, guids.get(slots[5])!);
  }
  return { homes, storeys };
}

async function expectMatches(models: [Model, Model], options: Partial<MergeExportOptions>, matches: Case['matches']): Promise<void> {
  const [first, later] = models.map(storeysOf);
  expect(Object.keys(matches).sort(), 'every later storey has an expectation').toEqual(later.map(s => s.key).sort());
  const { homes, storeys } = await storeyOfWalls(models, options);
  for (const s of first) expect(homes.get(guid(`w${s.key}`)), s.key).toBe(guidOf(s));
  for (const s of later) {
    const match = first.find(f => f.key === matches[s.key]);
    expect(homes.get(guid(`w${s.key}`)), s.key).toBe(guidOf(match ?? s));
  }
  expect(storeys, 'storeys written').toBe(first.length + Object.values(matches).filter(m => m === null).length);
}

describe('merged storey-matching parity vectors', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThan(0));
  for (const c of cases) it(c.name, () => expectMatches(c.models, c.options ?? {}, c.matches));

  // Not a vector: the Rust merge federates a model in another unit.
  it('normalize compares heights in metres across units', () => expectMatches([
    { unit: '$', buildings: [{ key: 'A', name: 'H', storeys: [{ key: 'Aeg', name: 'EG', elevation: '450.' }, { key: 'Aog', name: '1.OG', elevation: '453.' }] }] },
    { unit: '.MILLI.', buildings: [{ key: 'P', name: 'H', storeys: [{ key: 'Pl1', name: 'Level 1', elevation: '453300.' }] }] },
  ], { unitReconciliation: 'normalize' }, { Pl1: 'Aog' }));
});
