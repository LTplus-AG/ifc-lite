/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14869: every element of the source is in the IFCX file or named in the result, wherever it hangs. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { parseFederatedIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

const ROOT = '00000000-0000-4000-8000-000000000000';
const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;

// --- Sources -----------------------------------------------------------------
type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3_ADD2';
const rooted = (id: number, type: string, name: string, count: number): string =>
  `#${id}=${type}('${guid(id)}',$,'${name}'${',$'.repeat(count - 3)});`;
const wall = (id: number, name: string, schema: Schema): string => rooted(id, 'IFCWALL', name, schema === 'IFC2X3' ? 8 : 9);
const rel = (id: number, type: string, first: string, second: string): string => `#${id}=${type}('${guid(id)}',$,$,$,${first},${second});`;
const aggregates = (id: number, parent: number, ...children: number[]): string => rel(id, 'IFCRELAGGREGATES', `#${parent}`, `(${children.map((c) => `#${c}`)})`);
const contains = (id: number, parent: number, ...children: number[]): string =>
  rel(id, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `(${children.map((c) => `#${c}`)})`, `#${parent}`);

async function step(schema: Schema, ...records: string[]): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${rooted(1, 'IFCPROJECT', 'Project', 9)}
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

interface Node { path: string; children?: Record<string, string>; attributes?: Record<string, unknown> }
async function ifcx(data: Node[]): Promise<IfcDataStore> {
  return readIfcx(JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {}, data }));
}
async function readIfcx(text: string): Promise<IfcDataStore> {
  const buffer = new TextEncoder().encode(text).buffer as ArrayBuffer;
  return buildIfcxDataStore(await parseIfcx(buffer), buffer);
}
const node = (name: string, code: string, ...children: string[]): Node => ({
  path: name, children: Object.fromEntries(children.map((child) => [child, child])),
  attributes: { 'bsi::ifc::class': { code, uri: 'x' }, 'bsi::ifc::prop::Name': name },
});

const everyPlace = (schema: Schema): Promise<IfcDataStore> => step(schema,
  rooted(2, 'IFCSITE', 'site', 14), rooted(3, 'IFCBUILDING', 'building', 12), rooted(4, 'IFCBUILDINGSTOREY', 'storey', 10), rooted(5, 'IFCSPACE', 'space', 11),
  aggregates(11, 1, 2, 24), aggregates(12, 2, 3), aggregates(13, 3, 4), aggregates(14, 4, 5),
  wall(20, 'onSite', schema), wall(21, 'onBuilding', schema), wall(22, 'onStorey', schema), wall(23, 'inSpace', schema), wall(24, 'onProject', schema),
  wall(26, 'loose', schema), rooted(27, 'IFCELEMENTASSEMBLY', 'assembly', 10), wall(28, 'part', schema), wall(29, 'loosePart', schema),
  rooted(30, 'IFCELEMENTASSEMBLY', 'looseAssembly', 10), rooted(31, 'IFCOPENINGELEMENT', 'opening', schema === 'IFC2X3' ? 8 : 9),
  rooted(32, 'IFCDOOR', 'doorInOpening', schema === 'IFC2X3' ? 10 : 13), rooted(33, 'IFCGROUP', 'group', 5), rooted(34, 'IFCSPACE', 'looseSpace', 11),
  rooted(35, 'IFCWALLTYPE', 'wallType', 10),
  contains(40, 2, 20), contains(41, 3, 21), contains(42, 4, 22, 27), contains(43, 5, 23), aggregates(46, 27, 28), aggregates(47, 30, 29),
  rel(48, 'IFCRELVOIDSELEMENT', '#22', '#31'), rel(49, 'IFCRELFILLSELEMENT', '#31', '#32'));
const PLACES = {
  site: 'Project', building: 'site', storey: 'building', space: 'storey', onSite: 'site', onBuilding: 'building', onStorey: 'storey', inSpace: 'space',
  onProject: 'Project', assembly: 'storey', part: 'assembly', loose: null, looseAssembly: null, loosePart: 'looseAssembly',
  doorInOpening: null, group: null, looseSpace: null, Project: null,
};
const OPENING = [{ entityId: 31, type: 'IFCOPENINGELEMENT', name: 'opening', reason: 'opening' }];

interface Case { name: string; store: () => Promise<IfcDataStore>; parents: Record<string, string | null>; leftOut?: object[]; classes?: Record<string, string> }
const cases: Case[] = [
  ...(['IFC2X3', 'IFC4', 'IFC4X3_ADD2'] as const).map((schema): Case => ({
    name: `${schema}: every place an element can hang`, store: () => everyPlace(schema), parents: PLACES, leftOut: OPENING,
  })),
  { name: 'IFC4: walls without any relation', store: () => step('IFC4', wall(20, 'a', 'IFC4'), wall(21, 'b', 'IFC4')), parents: { Project: null, a: null, b: null } },
  { name: 'IFC4: a class outside the type enum', store: () => step('IFC4', rooted(20, 'IFCVIRTUALELEMENT', 'virtual', 8)), parents: { Project: null, virtual: null }, classes: { virtual: 'IfcVirtualElement' } },
  { name: 'IFC4X3: a bridge',
    store: () => step('IFC4X3_ADD2', rooted(2, 'IFCBRIDGE', 'bridge', 10), rooted(3, 'IFCBRIDGEPART', 'deck', 11), wall(20, 'onBridge', 'IFC4X3_ADD2'), wall(21, 'onDeck', 'IFC4X3_ADD2'),
      aggregates(11, 1, 2), aggregates(12, 2, 3), contains(13, 2, 20), contains(14, 3, 21)),
    parents: { Project: null, bridge: 'Project', deck: 'bridge', onBridge: 'bridge', onDeck: 'deck' } },
  { name: 'IFC4: a loop of assemblies',
    store: () => step('IFC4', ...['a', 'b', 'c'].map((name, i) => rooted(20 + i, 'IFCELEMENTASSEMBLY', name, 10)), wall(23, 'part', 'IFC4'),
      aggregates(30, 20, 21), aggregates(31, 21, 22), aggregates(32, 22, 20, 23)),
    parents: { Project: null, b: null, c: 'b', a: 'c', part: 'c' } },
  { name: 'IFC4: two walls with one GlobalId', store: () => step('IFC4', wall(20, 'a', 'IFC4'), wall(21, 'b', 'IFC4').replace(guid(21), guid(20))), parents: { Project: null, a: null, b: null } },
  { name: 'IFCX: every place an element can hang',
    store: () => ifcx([node('Project', 'IfcProject', 'site', 'onProject'), node('site', 'IfcSite', 'building', 'onSite'), node('building', 'IfcBuilding', 'storey', 'onBuilding'),
      node('storey', 'IfcBuildingStorey', 'space', 'onStorey', 'assembly', 'xform'), node('space', 'IfcSpace', 'inSpace'), node('assembly', 'IfcElementAssembly', 'part'),
      { path: 'xform', children: { below: 'belowTransform' } }, node('looseAssembly', 'IfcElementAssembly', 'loosePart'), node('vendor', 'VendorThing'),
      ...['onSite', 'onBuilding', 'onStorey', 'inSpace', 'onProject', 'part', 'loosePart', 'loose', 'belowTransform'].map((name) => node(name, 'IfcWall'))]),
    parents: { Project: null, site: 'Project', building: 'site', storey: 'building', space: 'storey', onSite: 'site', onBuilding: 'building', onStorey: 'storey', inSpace: 'space',
      onProject: 'Project', assembly: 'storey', part: 'assembly', belowTransform: 'storey', looseAssembly: null, loosePart: 'looseAssembly', loose: null, vendor: null } },
  { name: 'IFCX: an opening in a wall, and a space boundary below a space',
    store: () => ifcx([node('Project', 'IfcProject', 'space', 'wall'), node('space', 'IfcSpace', 'boundary'), node('boundary', 'IfcRelSpaceBoundary2ndLevel'),
      node('wall', 'IfcWall', 'hole'), node('hole', 'IfcOpeningElement', 'door'), node('door', 'IfcDoor')]),
    parents: { Project: null, space: 'Project', wall: 'Project', door: 'wall' }, leftOut: [{ type: 'IFCOPENINGELEMENT', name: 'hole', reason: 'opening' }] },
  { name: 'IFCX: a bridge',
    store: () => ifcx([node('Project', 'IfcProject', 'bridge'), node('bridge', 'IfcBridge', 'deck', 'onBridge'), node('deck', 'IfcBridgePart', 'onDeck'), node('onBridge', 'IfcWall'), node('onDeck', 'IfcWall')]),
    parents: { Project: null, bridge: 'Project', deck: 'bridge', onBridge: 'bridge', onDeck: 'deck' } },
];

// --- The exported file, read again ---------------------------------------------
const idOf = (store: IfcDataStore, name: string): number =>
  Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === name) ?? -1;

/** An edit session, whose new entities get ids the model does not use. */
function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties, 'm');
  view.setExpressIdWatermark(Array.from(store.entities.expressId).reduce((a, b) => Math.max(a, b), 100));
  return view;
}

function parentsOf(store: Pick<IfcDataStore, 'entities' | 'relationships'>): Record<string, string | null> {
  const ids = Array.from(store.entities.expressId).slice(0, store.entities.count);
  return Object.fromEntries(ids.map((id) => {
    const found = [RelationshipType.ContainsElements, RelationshipType.Aggregates].flatMap((type) => store.relationships.getRelated(id, type, 'inverse'));
    expect(found.length, 'each element has at most one parent').toBeLessThanOrEqual(1);
    return [store.entities.getName(id), found.length ? store.entities.getName(found[0]) : null];
  }));
}

async function readBack(content: string): Promise<{ parents: Record<string, string | null>; classes: Record<string, string>; shapes: Record<string, unknown> }> {
  const store = await readIfcx(content);
  const ids = Array.from(store.entities.expressId).slice(0, store.entities.count);
  const data = (JSON.parse(content) as { data: Node[] }).data;
  const named = data.filter((n) => n.attributes?.['bsi::ifc::class']);
  expect(named.length, 'each element is written once').toBe(ids.length);
  // The root node lists what has no parent, so a reader that walks from there finds every element.
  const reached = new Set<string>();
  const walk = (path: string): void => {
    if (reached.has(path)) return;
    reached.add(path);
    for (const n of data) if (n.path === path) Object.values(n.children ?? {}).forEach(walk);
  };
  walk(ROOT);
  expect(named.filter((n) => !reached.has(n.path)).map((n) => n.path)).toEqual([]);
  return {
    parents: parentsOf(store),
    classes: Object.fromEntries(ids.map((id) => [store.entities.getName(id), store.entities.getTypeName(id)])),
    shapes: Object.fromEntries(named.map((n) => [n.attributes!['bsi::ifc::prop::Name'], (n.attributes!['usd::usdgeom::mesh'] as { points?: number[][] })?.points?.[1]?.[0]])),
  };
}

/** `changes` laid over `source`: every parent, and what the root node lists. */
async function laidOver(source: string, changes: string): Promise<{ parents: Record<string, string | null>; root: string[] }> {
  const layer = (text: string, name: string) => ({ name, buffer: new TextEncoder().encode(text).buffer as ArrayBuffer });
  const model = await parseFederatedIfcx([layer(source, 'source.ifcx'), layer(changes, 'changes.ifcx')]);
  const root: Record<string, string | null> = {};
  for (const text of [source, changes]) for (const n of (JSON.parse(text) as { data: Node[] }).data) if (n.path === ROOT) Object.assign(root, n.children);
  return { parents: parentsOf(model), root: Object.values(root).filter((path): path is string => path !== null).sort() };
}

const geometryFor = (ids: number[]): GeometryResult => ({
  meshes: ids.map((id) => ({
    expressId: id, positions: new Float32Array([0, 0, 0, id, 0, 0, 0, 1, 0]), normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]), color: [1, 0, 0, 1],
  }) as unknown as MeshData),
}) as unknown as GeometryResult;

describe('IFC5 export writes or names every element (#14869)', () => {
  for (const { name, store: open, parents, leftOut = [], classes = {} } of cases) {
    const written = Object.keys(parents);

    it(`${name}: full export`, async () => {
      const store = await open();
      const ids = written.map((n) => idOf(store, n));
      const { content, stats } = new Ifc5Exporter(store, geometryFor(ids)).export();
      const file = await readBack(content);
      expect(file.parents).toEqual(parents);
      expect(file.classes).toEqual({ ...Object.fromEntries(written.map((n, i) => [n, store.entities.getTypeName(ids[i])])), ...classes });
      expect(file.shapes).toEqual(Object.fromEntries(written.map((n, i) => [n, ids[i]])));
      expect(stats.leftOutElements).toMatchObject(leftOut);
      expect(stats.leftOutElements).toHaveLength(leftOut.length);
    });

    it(`${name}: changes only`, async () => {
      const store = await open();
      for (const changed of written) {
        const id = idOf(store, changed);
        const view = viewOf(store);
        view.setAttribute(id, 'Description', 'edited');
        const { content, stats } = new Ifc5Exporter(store, null, view).export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([id]) });
        expect(parentsOf(await readIfcx(content))).toEqual({ [changed]: null });
        // Laid over the model it changes nothing but the element.
        const source = new Ifc5Exporter(await open()).export().content;
        expect(await laidOver(source, content), changed).toEqual(await laidOver(source, source));
        expect(content).toContain('"edited"');
        expect(stats.leftOutElements).toEqual([]);
      }
    });
  }

  it('changes only: an edited opening and an edited type are named, other left out elements are not', async () => {
    const store = await everyPlace('IFC4');
    const options: Ifc5ExportOptions = { visibleOnly: true, isolatedEntityIds: new Set([31, 35]) };
    const hostExcludedOpening = [{ ...OPENING[0], reason: 'host-excluded' as const }];
    const type = { entityId: 35, type: 'IFCWALLTYPE', name: 'wallType' };
    expect(new Ifc5Exporter(store).export(options).stats.leftOutElements).toEqual([...hostExcludedOpening, { ...type, reason: 'type' }]);
    const view = viewOf(store);
    view.setProperty(35, 'Pset_WallCommon', 'Reference', 'W-01');
    expect(new Ifc5Exporter(store, null, view).export(options).stats.leftOutElements).toEqual([...hostExcludedOpening, { ...type, reason: 'changed-type' }]);
    expect(new Ifc5Exporter(store, null, view).export({}).stats.leftOutElements).toEqual([...OPENING, { ...type, reason: 'changed-type' }]);
    expect(new Ifc5Exporter(store, null, view).export({ applyMutations: false }).stats.leftOutElements).toEqual(OPENING);
    expect(new Ifc5Exporter(store).export({ visibleOnly: true, isolatedEntityIds: new Set([20]) }).stats.leftOutElements).toEqual([]);
  });

  it('elements named alike, and one named like a renamed one, are all listed under their parent', async () => {
    const store = await step('IFC4', wall(20, 'wall', 'IFC4'), wall(21, 'wall', 'IFC4'), wall(22, 'wall_20', 'IFC4'));
    const root = (JSON.parse(new Ifc5Exporter(store).export().content) as { data: Node[] }).data.find((n) => n.path === ROOT);
    expect(Object.values(root!.children!).sort()).toEqual([1, 20, 21, 22].map(guid).sort());
  });

  describe('edits of an IFCX model', () => {
    const open = (): Promise<IfcDataStore> => ifcx([
      node('Project', 'IfcProject', 'one', 'two'), node('one', 'IfcBridge', 'moved', 'stays'), node('two', 'IfcBridge'),
      ...['moved', 'stays'].map((name) => node(name, 'IfcWall')),
    ]);

    it('a deleted element does not come back, and its relation number deletes no other relation', async () => {
      const store = await open();
      for (const gone of ['Project', 'one', 'two', 'moved', 'stays']) {
        const view = viewOf(store);
        view.deleteEntity(idOf(store, gone));
        const { parents } = await readBack(new Ifc5Exporter(store, null, view).export().content);
        const all: Record<string, string | null> = { Project: null, one: 'Project', two: 'Project', moved: 'one', stays: 'one' };
        const above = all[gone];
        delete all[gone];
        for (const child of Object.keys(all)) if (all[child] === gone) all[child] = above;
        expect(parents, `without ${gone}`).toEqual(all);
      }
    });

    it('an element moved by a new relation leaves its old parent', async () => {
      const store = await open();
      const view = viewOf(store);
      view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(9), null, null, null, [`#${idOf(store, 'moved')}`], `#${idOf(store, 'two')}`]);
      expect((await readBack(new Ifc5Exporter(store, null, view).export().content)).parents)
        .toEqual({ Project: null, one: 'Project', two: 'Project', moved: 'two', stays: 'one' });
    });
  });

  it('IFCX: a wall that bounds a space keeps its place in the storey, and the space its wall', async () => {
    const store = await ifcx([node('Project', 'IfcProject', 'storey'), node('storey', 'IfcBuildingStorey', 'space', 'wall'), node('space', 'IfcSpace', 'boundary', 'inside'),
      node('wall', 'IfcWall'), node('inside', 'IfcFurniture'),
      { path: 'boundary', attributes: { 'bsi::ifc::spaceBoundary': { relatedelement: { ref: 'wall' }, relatingspace: { ref: 'space' } } } }]);
    const { content } = new Ifc5Exporter(store).export();
    const again = await readIfcx(content);
    expect(parentsOf(again)).toEqual({ Project: null, storey: 'Project', space: 'storey', wall: 'storey', inside: 'space' });
    const ofSpace = (from: IfcDataStore): string[] => from.spatialHierarchy!.bySpace.get(idOf(from, 'space'))!.map((id) => from.entities.getName(id)).sort();
    expect(ofSpace(store)).toEqual(['inside', 'wall']);
    expect(ofSpace(again)).toEqual(['inside', 'wall']);
    expect(content.match(/bsi::ifc::spaceBoundary/g)).toHaveLength(1); // what is in the space is no boundary of it
    expect(new Ifc5Exporter(again).export().content.match(/bsi::ifc::spaceBoundary/g)).toHaveLength(1);
  });

  it.each([
    ['nothing moved', null, null, { wall: 'storey', part: 'assembly', chair: 'space', other: 'storey' }, ['wall']],
    ['the wall moved into the space', 'wall', 'space', { wall: 'space' }, []],
    ['the wall moved into an assembly in the space', 'wall', 'assembly', { wall: 'assembly' }, []],
    ['the wall moved to another storey still bounds the space', 'wall', 'upper', { wall: 'upper' }, ['wall']],
    ['the chair moved out of the space does not bound it', 'chair', 'storey', { chair: 'storey' }, ['wall']],
    ['the assembly moved out of the space, its part neither', 'assembly', 'storey', { assembly: 'storey', part: 'assembly' }, ['wall']],
  ] as [string, string | null, string | null, Record<string, string>, string[]][])('IFCX: space boundaries when %s', async (_name, moved, target, places, bounding) => {
    const store = await ifcx([node('Project', 'IfcProject', 'storey', 'upper'), node('storey', 'IfcBuildingStorey', 'space', 'wall', 'other'), node('upper', 'IfcBuildingStorey'),
      node('space', 'IfcSpace', 'boundary', 'chair', 'assembly'), node('assembly', 'IfcElementAssembly', 'part'),
      node('wall', 'IfcWall'), node('other', 'IfcWall'), node('part', 'IfcMember'), node('chair', 'IfcFurniture'),
      { path: 'boundary', attributes: { 'bsi::ifc::spaceBoundary': { relatedelement: { ref: 'wall' }, relatingspace: { ref: 'space' } } } }]);
    const view = viewOf(store);
    if (moved) view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(9), null, null, null, [`#${idOf(store, moved)}`], `#${idOf(store, target!)}`]);
    const { content } = new Ifc5Exporter(store, null, view).export();
    expect(parentsOf(await readIfcx(content))).toMatchObject(places);
    const stated = (JSON.parse(content) as { data: Node[] }).data.map((entry) => entry.attributes?.['bsi::ifc::spaceBoundary'] as { relatedelement: { ref: string } } | undefined);
    expect(stated.flatMap((boundary) => boundary?.relatedelement.ref ?? [])).toEqual(bounding);
  });

  it('param-slice.ifcx: both elements are written, and their parametric data is reported', async () => {
    const store = await readIfcx(readFileSync(new URL('../../../apps/viewer/public/samples/param-slice.ifcx', import.meta.url), 'utf8'));
    const { content, stats } = new Ifc5Exporter(store).export();
    const file = await readBack(content);
    expect(file.classes).toMatchObject({ basin: 'IfcSanitaryTerminal', handle: 'IfcDiscreteAccessory' });
    expect(file.parents).toEqual({ IfcProject: null, basin: 'IfcProject', handle: 'IfcProject' }); // the project has no name: the reader shows its class
    expect(content).not.toContain('"bsi::ifc::prop::Name": "IfcProject"');
    expect(stats.leftOutElements).toEqual([]);
    expect(stats.parametricDataLeftOut.map((element) => element.name).sort()).toEqual(['basin', 'handle']);
  });

  describe('a changes-only file is laid over its source', () => {
    const changes = (store: IfcDataStore, view: MutablePropertyView, ...ids: number[]): string =>
      new Ifc5Exporter(store, null, view).export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set(ids) }).content;

    it('an edited wall does not push out a loose one of the same name', async () => {
      const source = new Ifc5Exporter(await step('IFC4', rooted(2, 'IFCSITE', 'site', 14), aggregates(11, 1, 2), wall(20, 'Wall', 'IFC4'), contains(12, 2, 20),
        wall(21, 'Wall', 'IFC4'))).export().content;
      const store = await readIfcx(source);
      const inSite = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
      const view = viewOf(store);
      view.setAttribute(inSite, 'Description', 'edited');
      const file = changes(store, view, inSite);
      expect((await laidOver(source, file)).root).toEqual([guid(1), guid(21)].sort());
      expect(file).not.toContain('"children"');
    });

    it.each(['IFCX', 'IFC4'] as const)('%s: a new element and a moved one get their place, nothing else does', async (from) => {
      const source4 = await step('IFC4', rooted(2, 'IFCSITE', 'one', 14), rooted(3, 'IFCSITE', 'two', 14), aggregates(11, 1, 2, 3),
        wall(20, 'moved', 'IFC4'), wall(21, 'stays', 'IFC4'), wall(22, 'loose', 'IFC4'), contains(12, 2, 20), contains(13, 2, 21));
      const source = new Ifc5Exporter(source4).export().content;
      const store = from === 'IFC4' ? source4 : await readIfcx(source);
      const view = viewOf(store);
      const ids: number[] = [];
      for (const [i, name] of ['moved', 'loose'].entries()) {
        view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(90 + i), null, null, null, [`#${idOf(store, name)}`], `#${idOf(store, 'two')}`]);
        ids.push(idOf(store, name));
      }
      if (from === 'IFC4') view.deleteEntity(12);
      const added = view.createEntity('IFCWALL', [guid(95), null, 'added', null, null, null, null, null, null]).expressId;
      view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(96), null, null, null, [`#${added}`], `#${idOf(store, 'one')}`]);
      const { parents, root } = await laidOver(source, changes(store, view, added, ...ids));
      expect(parents).toEqual({ Project: null, one: 'Project', two: 'Project', moved: 'two', stays: 'one', loose: 'two', added: 'one' });
      expect(root).toEqual([guid(1)]);
    });
  });

  it('IFCX without any tree: the first container assigned in the session is kept', async () => {
    const store = await ifcx([node('Project', 'IfcProject'), node('site', 'IfcSite'), node('wall', 'IfcWall')]);
    const view = viewOf(store);
    view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(9), null, null, null, [`#${idOf(store, 'wall')}`], `#${idOf(store, 'site')}`]);
    expect((await readBack(new Ifc5Exporter(store, null, view).export().content)).parents).toEqual({ Project: null, site: null, wall: 'site' });
  });

  it('a path belongs to one element: a deleted twin keeps its own, and the root and generated ones are not taken', async () => {
    const paths = (content: string): Record<string, string> => Object.fromEntries((JSON.parse(content) as { data: Node[] }).data
      .filter((n) => n.attributes?.['bsi::ifc::class']).map((n) => [n.attributes!['bsi::ifc::prop::Name'], n.path]));
    const twins = await step('IFC4', wall(20, 'a', 'IFC4'), wall(21, 'b', 'IFC4').replace(guid(21), guid(20)));
    const view = viewOf(twins);
    view.deleteEntity(20);
    expect(paths(new Ifc5Exporter(twins, null, view).export().content).b).toBe(paths(new Ifc5Exporter(twins).export().content).b);
    // One wall sits at the path of the root node, another at the one generated for the second twin.
    const generated = '00000000-0000-4000-8000-000000000015';
    const store = await step('IFC4', wall(20, 'a', 'IFC4'), wall(21, 'b', 'IFC4').replace(guid(21), guid(20)),
      wall(22, 'atRoot', 'IFC4').replace(guid(22), ROOT), wall(23, 'atGenerated', 'IFC4').replace(guid(23), generated));
    const { content } = new Ifc5Exporter(store).export();
    const { data } = JSON.parse(content) as { data: Node[] };
    expect(new Set(data.map((n) => n.path)).size).toBe(data.length);
    expect(paths(content)).toMatchObject({ a: guid(20), atRoot: ROOT, atGenerated: generated });
  });

  it('IFCX: a project at the path of the root node keeps it, and the root node takes another', async () => {
    const at = (path: string, entry: Node): Node => ({ ...entry, path });
    const store = await ifcx([at(ROOT, node('Project', 'IfcProject', 'site')), node('site', 'IfcSite', 'wall'), node('wall', 'IfcWall'), node('loose', 'IfcWall')]);
    const { content } = new Ifc5Exporter(store).export();
    const { data } = JSON.parse(content) as { data: Node[] };
    expect(new Set(data.map((n) => n.path)).size).toBe(data.length);
    expect(data.find((n) => n.path === ROOT)!.attributes!['bsi::ifc::prop::Name']).toBe('Project');
    expect(Object.values(data[0].children!).sort()).toEqual([ROOT, 'loose']);
    expect(parentsOf(await readIfcx(content))).toEqual({ Project: null, site: 'Project', wall: 'site', loose: null });
  });

  it('an element named __proto__ is listed under its parent', async () => {
    const store = await step('IFC4', wall(20, '__proto__', 'IFC4'));
    const root = (JSON.parse(new Ifc5Exporter(store).export().content) as { data: Node[] }).data.find((n) => n.path === ROOT)!;
    expect(Object.values(root.children!)).toContain(guid(20));
  });

  it('parametric data: inherited from the type counts, removed by a later record does not', async () => {
    const wallOf = (name: string, more: object = {}): Node => ({ ...node(name, 'IfcWall'), ...more });
    const store = await ifcx([node('Project', 'IfcProject', 'inherits', 'removed', 'own', 'plain'),
      { path: 'type', attributes: { 'ifcxparam::ref': 'x' } }, wallOf('inherits', { inherits: { type: 'type' } }),
      wallOf('plain'), wallOf('removed'), wallOf('own'),
      { path: 'removed', attributes: { 'ifcxparam::ref': 'x' } }, { path: 'removed', attributes: { 'ifcxparam::ref': null } }, { path: 'own', attributes: { 'ifcxparam::ref': 'x' } }]);
    const view = viewOf(store);
    view.setAttribute(idOf(store, 'own'), 'GlobalId', guid(5));
    expect(new Ifc5Exporter(store, null, view).export().stats.parametricDataLeftOut.map(({ name }) => name).sort()).toEqual(['inherits', 'own']);
  });
});
