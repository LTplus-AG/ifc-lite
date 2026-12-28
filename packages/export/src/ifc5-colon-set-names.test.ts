/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15608: `Rate` in the set `Cost:` and `:Rate` in the set `Cost` are two values in an IFCX file. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { composeIfcx, parseIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { bytesOf, guid, readIfcx, viewOf } from './__fixtures__/ifcx-property-model.js';
import { Ifc5Exporter, exportIfcxToStep } from './ifc5-exporter.js';
import { tryRestoreIfcxFromStep } from './ifc5-ifcx-restore.js';

const V5A = 'bsi::ifc::v5a::';
const all = { onlyKnownProperties: false, onlyTreeEntities: false, includeGeometry: false } as const;
type Sets = Record<string, Record<string, unknown>>;

const parseStep = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(bytesOf(text), { disableWorkerScan: true });
const wallOf = ({ entities }: Pick<IfcDataStore, 'entities'>): number => Array.from(entities.expressId).find((id) => entities.getName(id) === 'wall')!;

/** One wall with these sets, whose members are the records `member` gives, numbered from 1. */
function step(sets: Record<string, string[]>, member: (name: string, n: number) => string, set: (name: string, id: number, members: string) => string): Promise<IfcDataStore> {
  let n = 0;
  const records = Object.entries(sets).flatMap(([setName, names], s) => {
    const members = names.map((name) => `#${100 + ++n}=${member(name, n)};`);
    const ids = members.map((line) => line.slice(0, line.indexOf('='))).join(',');
    return [...members, `#${40 + 2 * s}=${set(setName, 40 + 2 * s, ids)};`,
      `#${41 + 2 * s}=IFCRELDEFINESBYPROPERTIES('${guid(41 + 2 * s)}',$,$,$,(#20),#${40 + 2 * s});`];
  });
  return parseStep(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid(20)}',$,'wall',$,$,$,$,$,$);
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`);
}
const properties = (sets: Record<string, string[]>): Promise<IfcDataStore> => step(sets,
  (name, n) => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL('v${n}'),$)`,
  (name, id, members) => `IFCPROPERTYSET('${guid(id)}',$,'${name}',$,(${members}))`);
const quantities = (sets: Record<string, string[]>): Promise<IfcDataStore> => step(sets,
  (name, n) => `IFCQUANTITYCOUNT('${name}',$,$,${n}.,$)`,
  (name, id, members) => `IFCELEMENTQUANTITY('${guid(id)}',$,'${name}',$,$,(${members}))`);

/** The set-qualified keys of the wall in the written file. */
const keys = (content: string): string[] => (JSON.parse(content) as IfcxFile).data
  .flatMap(({ attributes }) => Object.keys(attributes ?? {})).filter((key) => key.startsWith(V5A)).map((key) => key.slice(V5A.length)).sort();

/** What a reader of the file finds in the sets `Cost` and `Cost:` of the wall. */
async function readBack(content: string, table: 'properties' | 'quantities' = 'properties'): Promise<Sets> {
  const store = await parseIfcx(bytesOf(content));
  const wall = wallOf(store);
  const rows: [string, [string, unknown][]][] = table === 'properties'
    ? store.properties.getForEntity(wall).map((set) => [set.name, set.properties.map(({ name, value }) => [name, value])])
    : store.quantities.getForEntity(wall).map((set) => [set.name, set.quantities.map(({ name, value }) => [name, value])]);
  return Object.fromEntries(rows.filter(([name]) => name.startsWith('Cost')).map(([name, members]) => [name, Object.fromEntries(members)]));
}

const BOTH = { 'Cost:': ['Rate', ':Rate'], Cost: ['Rate', ':Rate'] };
/** `Cost:` is written without its colon, after a leading `::`. A room snapshot writes the same keys. */
const BOTH_KEYS = ['::Cost::Rate', '::Cost:::Rate', 'Cost::Rate', 'Cost:::Rate'].sort();

describe('export of STEP to IFCX', () => {
  it('keeps the properties of both sets', async () => {
    const { content } = new Ifc5Exporter(await properties(BOTH)).export(all);
    expect(keys(content)).toEqual(BOTH_KEYS);
    expect(await readBack(content)).toEqual({ 'Cost:': { Rate: 'v1', ':Rate': 'v2' }, Cost: { Rate: 'v3', ':Rate': 'v4' } });
  });

  it('keeps the quantities of both sets and leaves none out', async () => {
    const { content, stats } = new Ifc5Exporter(await quantities(BOTH)).export(all);
    expect(stats.quantitiesLeftOut).toEqual([]);
    expect(keys(content)).toEqual(BOTH_KEYS);
    expect(await readBack(content, 'quantities')).toEqual({ 'Cost:': { Rate: 1, ':Rate': 2 }, Cost: { Rate: 3, ':Rate': 4 } });
  });

  it('writes every set name that does not end in a colon as before', async () => {
    const { content } = new Ifc5Exporter(await properties({ Pset_WallCommon: ['FireRating'], 'Co:st': ['Ra:te:'], ':Cost': [':Rate'] })).export(all);
    expect(keys(content)).toEqual(['Pset_WallCommon::FireRating', 'Co:st::Ra:te:', ':Cost:::Rate'].sort());
  });
});

/** As a room snapshot writes `Rate` of `Cost:` and `:Rate` of `Cost`. */
const SNAPSHOT = {
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
  data: [
    { path: 'p', children: { w: 'w' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject' }, 'bsi::ifc::prop::Name': 'P' } },
    { path: 'w', attributes: {
      'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'wall',
      [`${V5A}::Cost::Rate`]: { type: 'IfcLabel', value: 'old' }, [`${V5A}Cost:::Rate`]: { type: 'IfcLabel', value: 'other' },
    } },
  ],
} as unknown as IfcxFile;

describe('a room snapshot saved as STEP, edited and saved as IFCX again', () => {
  async function restored(edit: (view: MutablePropertyView, wall: number) => void): Promise<Sets> {
    const store = await parseStep(new TextDecoder().decode(exportIfcxToStep(JSON.stringify(SNAPSHOT)).content));
    const view = viewOf(store);
    edit(view, wallOf(store));
    const result = tryRestoreIfcxFromStep(store, view, { preserveStep: true, applyMutations: true });
    expect(result, 'the document is restored, not exported anew').toBeDefined();
    return readBack(result!.content);
  }

  it('an edit in one set replaces its value and leaves the other set alone', async () => {
    expect(await restored(() => {})).toEqual({ 'Cost:': { Rate: 'old' }, Cost: { ':Rate': 'other' } });
    expect(await restored((view, wall) => view.setProperty(wall, 'Cost:', 'Rate', 'new', PropertyValueType.Label)))
      .toEqual({ 'Cost:': { Rate: 'new' }, Cost: { ':Rate': 'other' } });
    expect(await restored((view, wall) => view.setProperty(wall, 'Cost', ':Rate', 'new', PropertyValueType.Label)))
      .toEqual({ 'Cost:': { Rate: 'old' }, Cost: { ':Rate': 'new' } });
  });

  it('a deleted set takes only its own members with it', async () => {
    expect(await restored((view, wall) => view.deletePropertySet(wall, 'Cost:'))).toEqual({ Cost: { ':Rate': 'other' } });
    expect(await restored((view, wall) => view.deletePropertySet(wall, 'Cost'))).toEqual({ 'Cost:': { Rate: 'old' } });
  });
});

it('a changes-only file with an edit in `Cost:` replaces that value in its source', async () => {
  const store = await readIfcx(JSON.stringify(SNAPSHOT)), view = viewOf(store), wall = wallOf(store);
  view.setOnDemandExtractor((id) => store.properties!.getForEntity(id));
  view.setProperty(wall, 'Cost:', 'Rate', 'new', PropertyValueType.Label);
  const changes = JSON.parse(new Ifc5Exporter(store, undefined, view).export({ ...all, changesOnly: true }).content) as IfcxFile;
  const attributes = composeIfcx({ ...SNAPSHOT, data: [...SNAPSHOT.data, ...changes.data] }).get('w')!.attributes;
  const value = (key: string): unknown => (attributes.get(V5A + key) as { value?: unknown } | undefined)?.value;
  expect([value('::Cost::Rate'), value('Cost:::Rate')]).toEqual(['new', 'other']);
});
