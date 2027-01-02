/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14805: which node of an IFCX file carries the georeferencing, alone, laid over its source, restored, and beside STEP provenance. */

import { describe, expect, it } from 'vitest';
import { IFCX_GEOREFERENCE, parseFederatedIfcx, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, extractGeoreferencingOnDemand, extractPropertiesOnDemand, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { exportIfcxToStep, Ifc5Exporter } from './ifc5-exporter.js';
import { tryRestoreIfcxFromStep } from './ifc5-ifcx-restore.js';
import { writeIfc5Georeference } from './ifc5-georeference-nodes.js';
import type { Ifc5ExportOptions, IfcxNodeOutput } from './ifc5-types.js';

const PROJECT = '0Project00000000000001', SITE = '0Site00000000000000002', WALL = '0Wall00000000000000004';
const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${PROJECT}',$,'Project',$,$,$,$,(#20),#29);
#2=IFCSITE('${SITE}',$,'Site',$,$,$,$,$,$,$,$,$,$,$);
#3=IFCRELAGGREGATES('0Rel000000000000000003',$,$,$,#1,(#2));
#4=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);
#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000005',$,$,$,(#4),#2);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#22,$);
#21=IFCCARTESIANPOINT((0.,0.,0.));
#22=IFCAXIS2PLACEMENT3D(#21,$,$);
#29=IFCUNITASSIGNMENT((#30));
#30=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#30);
#41=IFCMAPCONVERSION(#20,#40,2600000.,1200000.,450.,1.,0.,1.);
ENDSEC;
END-ISO-10303-21;`;
const UNPLACED = STEP.replace(/#4[01]=.*\n/g, '');

const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const fromStep = (text = STEP): Promise<IfcDataStore> => new IfcParser().parseColumnar(bytesOf(text), { disableWorkerScan: true });
const fromIfcx = async (text: string): Promise<IfcDataStore> => {
  const buffer = bytesOf(text);
  return buildIfcxDataStore(await parseIfcx(buffer), buffer);
};
const write = (store: IfcDataStore, options: Ifc5ExportOptions = {}, view?: MutablePropertyView) => new Ifc5Exporter(store, null, view).export(options);
const nodesOf = (content: string): IfcxNode[] => (JSON.parse(content) as IfcxFile).data;
const carriers = (content: string): string[] => nodesOf(content).filter(({ attributes }) => attributes?.[IFCX_GEOREFERENCE]).map(({ path }) => path);
/** The georeferencing of the files laid over each other, the last on top. Our reader throws on two different ones. */
async function eastings(...layers: string[]): Promise<number | undefined> {
  const files = layers.map((text, i) => ({ buffer: bytesOf(text), name: `${i}` }));
  return (await parseFederatedIfcx(files)).georeferencing?.IfcMapConversion.Eastings;
}
const tree = async (...layers: string[]): Promise<string[]> => {
  const { entities } = await parseFederatedIfcx(layers.map((text, i) => ({ buffer: bytesOf(text), name: `${i}` })));
  return Array.from(entities.expressId, (id) => entities.getGlobalId(id)).sort();
};
const georefMutations = { mapConversion: { eastings: 2600500 } };
const only = (...ids: number[]): Ifc5ExportOptions => ({ visibleOnly: true, isolatedEntityIds: new Set(ids) });

describe.each(['IFC4', 'IFC5', 'IFC5_DEV'])('existing map conversion in %s STEP (#15314)', schema => {
  const load = () => fromStep(STEP.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`));
  const changes = { changesOnly: true, isolatedEntityIds: new Set<number>() };

  it('writes edited Eastings in a full file and as a change over the source', async () => {
    const store = await load();
    const source = write(store).content;
    expect(await eastings(source)).toBe(2600000);
    expect(await eastings(write(store, { georefMutations }).content)).toBe(2600500);
    expect(await eastings(source, write(store, { ...changes, georefMutations }).content)).toBe(2600500);
  });

  it('reports a direct record edit instead of silently writing the old Eastings', async () => {
    const store = await load();
    const view = new MutablePropertyView(store.properties, 'm');
    view.setAttribute(41, 'Eastings', '2600500');
    const full = write(store, {}, view);
    const delta = write(store, changes, view);
    expect(await eastings(write(store, { applyMutations: false }, view).content)).toBe(2600000);
    expect.soft({ eastings: await eastings(full.content), leftOut: full.stats.georeferencingLeftOut }).toEqual({
      eastings: undefined, leftOut: [{ reason: 'recordEdits', attributes: [] }],
    });
    expect.soft(carriers(delta.content)).toEqual([]);
    expect.soft(delta.stats.georeferencingLeftOut).toEqual([{ reason: 'recordEdits', attributes: [] }]);
  });
});

describe('the node that carries the georeferencing (#14805)', () => {
  it('is the project', async () => {
    const { content } = write(await fromStep());
    expect(carriers(content)).toEqual([PROJECT]);
    expect(Object.keys((JSON.parse(content) as IfcxFile).schemas)).toContain(IFCX_GEOREFERENCE);
  });

  it('has nothing else when a filter keeps the project out, and is no element of the file', async () => {
    const store = await fromStep();
    const { content } = write(store, only(4));
    expect(nodesOf(content).filter(({ path }) => path === PROJECT)).toEqual([{ path: PROJECT, attributes: { [IFCX_GEOREFERENCE]: expect.anything() } }]);
    expect(await eastings(content)).toBe(2600000);
    const without = write(await fromStep(UNPLACED), only(4)).content;
    expect(await tree(content)).toEqual(await tree(without));
    const [placed, plain] = [await fromIfcx(content), await fromIfcx(without)];
    expect(placed.spatialHierarchy?.project).toEqual(plain.spatialHierarchy?.project);
  });

  it('is the root of the document in a model without a project', async () => {
    const { content } = write(await fromStep(STEP.replace(/#[135]=.*\n/g, '')));
    expect(carriers(content)).toEqual(['00000000-0000-4000-8000-000000000000']);
    expect(await eastings(content)).toBe(2600000);
  });

  it('is on the path of the file and not on that of the room', async () => {
    const store = await fromStep(STEP.replaceAll(PROJECT, `/m1/${PROJECT}`));
    for (const options of [{}, only(4), { ...only(), visibleOnly: false, changesOnly: true, georefMutations }]) {
      expect(carriers(write(store, { ...options, stripPathPrefix: '/m1' }).content)).toEqual([`/${PROJECT}`]);
    }
  });
});

describe('an IFCX source with the georeferencing on another node (#14805)', () => {
  const full = async (move: (nodes: IfcxNode[]) => void): Promise<string> => {
    const file = JSON.parse(write(await fromStep()).content) as IfcxFile;
    move(file.data);
    return JSON.stringify(file);
  };
  const take = (nodes: IfcxNode[]): unknown => {
    const attributes = nodes.find(({ path }) => path === PROJECT)!.attributes!;
    const value = attributes[IFCX_GEOREFERENCE];
    delete attributes[IFCX_GEOREFERENCE];
    return value;
  };
  const onSite = (nodes: IfcxNode[]): void => { const value = take(nodes); nodes.find(({ path }) => path === SITE)!.attributes![IFCX_GEOREFERENCE] = value; };
  const onOwnNode = (nodes: IfcxNode[]): void => { nodes.push({ path: 'place', attributes: { [IFCX_GEOREFERENCE]: take(nodes) } }); };
  const onType = (nodes: IfcxNode[]): void => {
    nodes.push({ path: 'type', attributes: { [IFCX_GEOREFERENCE]: take(nodes) } });
    nodes.find(({ path }) => path === WALL)!.inherits = { type: 'type' };
  };

  it.each([['the site', onSite], ['a node of its own', onOwnNode], ['a node the wall inherits from', onType]])('%s keeps it, also with an edit laid over the source', async (_name, move) => {
    const source = await full(move);
    const store = await fromIfcx(source);
    const before = carriers(source);
    const again = write(store).content;
    expect(carriers(again)).toEqual(expect.arrayContaining(before));
    expect(await eastings(again)).toBe(2600000);
    expect(await eastings(write(store, { georefMutations }).content)).toBe(2600500);
    const layer = write(store, { changesOnly: true, isolatedEntityIds: new Set(), georefMutations }).content;
    expect(await eastings(source, layer)).toBe(2600500);
    expect(await eastings(again, layer)).toBe(2600500);
    expect(await tree(source, layer)).toEqual(await tree(source));
  });

  it('follows the element when its GlobalId was edited, and goes to the project when it was deleted', async () => {
    const store = await fromIfcx(await full(onSite));
    const site = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === SITE)!;
    const renamed = new MutablePropertyView(store.properties, 'm');
    renamed.setAttribute(site, 'GlobalId', '0Other000000000000000X');
    expect(carriers(write(store, {}, renamed).content)).toEqual(['0Other000000000000000X']);
    const deleted = new MutablePropertyView(store.properties, 'm');
    deleted.deleteEntity(site);
    expect(carriers(write(store, {}, deleted).content)).toEqual([PROJECT]);
  });
});

describe('a changes-only file (#14805)', () => {
  const changes = (options: Ifc5ExportOptions = {}): Ifc5ExportOptions => ({ changesOnly: true, isolatedEntityIds: new Set(), ...options });

  it('replaces the value of its source, also when that is the only edit', async () => {
    const store = await fromStep();
    const source = write(store).content, layer = write(store, changes({ georefMutations })).content;
    expect(nodesOf(layer)).toEqual([{ path: PROJECT, attributes: { [IFCX_GEOREFERENCE]: expect.anything() } }]);
    expect(await eastings(source, layer)).toBe(2600500);
    expect(await tree(source, layer)).toEqual(await tree(source));
  });
  it('holds it beside another changed element, and the project gets no other change', async () => {
    const store = await fromStep();
    const view = new MutablePropertyView(store.properties, 'm');
    view.setAttribute(4, 'Name', 'New');
    const source = write(store).content, layer = write(store, changes({ isolatedEntityIds: new Set([4]), georefMutations }), view).content;
    expect(nodesOf(layer).map(({ path }) => path).sort()).toEqual([PROJECT, WALL]);
    expect(await eastings(source, layer)).toBe(2600500);
    expect(await tree(source, layer)).toEqual(await tree(source));
  });
  // A slot from before #14966 leaves a slash in front of each path, one that keeps the paths of its file does not.
  it.each([['/m1', '/'], ['/m1/', '']])('replaces the value in the file of a room, whose own paths have the slot of the model: %s', async (stripPathPrefix, before) => {
    const inRoom = write(await fromStep(STEP.replace(/'(0(?:Project|Site|Wall)\d+)'/g, "'/m1/$1'"))).content;
    const store = await fromIfcx(inRoom);
    const original = write(await fromStep(STEP.replace(/'(0(?:Project|Site|Wall)\d+)'/g, `'${before}$1'`))).content;
    expect(extractGeoreferencingOnDemand(store)?.ifcxPaths).toEqual([`/m1/${PROJECT}`]);
    const source = write(store, { stripPathPrefix }).content, layer = write(store, changes({ georefMutations, stripPathPrefix })).content;
    expect([carriers(source), carriers(layer)]).toEqual([[before + PROJECT], [before + PROJECT]]);
    for (const file of [source, original]) {
      expect(await eastings(file, layer)).toBe(2600500);
      expect(await tree(file, layer)).toEqual(await tree(file));
    }
  });
  it('gives a source without georeferencing one', async () => {
    const store = await fromStep(UNPLACED);
    const edits = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } };
    expect(await eastings(write(store).content, write(store, changes({ georefMutations: edits })).content)).toBe(1);
  });
  it.each([['', STEP], ['without a GlobalId', STEP.replace(`'${PROJECT}'`, '$')]])('replaces the value on a project %s that the session deleted', async (_name, text) => {
    const store = await fromStep(text);
    const view = new MutablePropertyView(store.properties, 'm');
    view.setExpressIdWatermark(100);
    view.deleteEntity(1);
    view.createEntity('IFCPROJECT', ['0Other000000000000000X', null, 'Other', null, null, null, null, null, null]);
    const source = write(store).content, layer = write(store, changes({ georefMutations }), view).content;
    expect(carriers(layer)).toEqual(carriers(source));
    expect(await eastings(source, layer)).toBe(2600500);
  });
  it('holds and names nothing when no edit changes the georeferencing', async () => {
    const store = await fromStep();
    for (const mapConversion of [undefined, { eastings: 2600000, northings: 1200000 }]) {
      const { content, stats } = write(store, changes({ georefMutations: { mapConversion } }));
      expect(nodesOf(content)).toEqual([]);
      expect(stats.georeferencingLeftOut).toEqual([]);
    }
  });
  it('takes the value away when a shared room cleared it, and puts a new one in its place', async () => {
    const source = JSON.parse(write(await fromStep()).content) as IfcxFile;
    const project = source.data.find(({ path }) => path === PROJECT)!, site = source.data.find(({ path }) => path === SITE)!;
    site.attributes![IFCX_GEOREFERENCE] = project.attributes![IFCX_GEOREFERENCE];
    delete project.attributes![IFCX_GEOREFERENCE];
    const store = await fromIfcx(JSON.stringify(source));
    store.sourceGeoreferencing = extractGeoreferencingOnDemand(store);
    store.georeferencing = null;
    expect(carriers(write(store).content)).toEqual([]);
    expect(await eastings(write(store, { applyMutations: false }).content)).toBe(2600000); // what the file itself states
    const cleared = write(store, changes()).content;
    expect(nodesOf(cleared)).toEqual([{ path: SITE, attributes: { [IFCX_GEOREFERENCE]: null } }]);
    expect(await eastings(JSON.stringify(source), cleared)).toBeUndefined();
    const again = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } };
    expect(await eastings(JSON.stringify(source), write(store, changes({ georefMutations: again })).content)).toBe(1);
    // Half a position is not completed with the old one.
    const { content, stats } = write(store, { georefMutations: { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1 } } });
    expect(carriers(content)).toEqual([]);
    expect(stats.georeferencingLeftOut).toEqual([{ reason: 'incomplete', attributes: ['Northings', 'OrthogonalHeight'] }]);
  });
  it('names an edit the file cannot hold, and leaves the source as it is', async () => {
    const store = await fromStep();
    const { content, stats } = write(store, changes({ georefMutations: { projectedCRS: { name: 'LV95' } } }));
    expect(nodesOf(content)).toEqual([]);
    expect(stats.georeferencingLeftOut).toEqual([{ reason: 'epsgCode', attributes: ['Name'], value: 'LV95' }]);
  });
});

it('looks for the nodes that carry it once, however many inherit it (#14805)', async () => {
  const store = await fromStep(), paths = Array.from({ length: 300 }, (_, i) => `node-${i}`);
  store.georeferencing = { ...extractGeoreferencingOnDemand(store)!, ifcxPaths: paths };
  let reads = 0;
  const nodes = paths.map((path): IfcxNodeOutput => ({ get path() { reads++; return path; } }));
  writeIfc5Georeference(store, null, {}, [], { pathOf: new Map(), rootPath: 'root' }, nodes);
  expect(nodes.every(({ attributes }) => attributes?.[IFCX_GEOREFERENCE])).toBe(true);
  expect(reads).toBeLessThanOrEqual(4 * paths.length);
});

describe('STEP provenance (#14805)', () => {
  it('holds the edited value too, so that the way back to STEP does not lose it', async () => {
    const { content } = write(await fromStep(), { preserveStep: true, georefMutations });
    expect(carriers(content)).toEqual([PROJECT]);
    expect(await eastings(content)).toBe(2600500);
    const back = await fromStep(new TextDecoder().decode(exportIfcxToStep(content).content));
    expect(extractGeoreferencingOnDemand(back)?.mapConversion).toMatchObject({ eastings: 2600500, northings: 1200000, orthogonalHeight: 450 });
    const source = write(await fromStep(), { preserveStep: true, georefMutations, applyMutations: false }).content;
    expect(await eastings(source)).toBe(2600000);
    expect(source).toContain('2600000.,1200000.');
  });

  /** An IFCX file as STEP and back, which restores the document. */
  const restore = async (options: Ifc5ExportOptions, carrier: string | null = PROJECT, deleted: string[] = []) => {
    const file = { header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: '2026-01-01T00:00:00Z' }, imports: [], schemas: {}, data: [
      { path: PROJECT, children: { Site: SITE }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: 'u' }, 'bsi::ifc::prop::Name': 'Project' } },
      { path: SITE, attributes: { 'bsi::ifc::class': { code: 'IfcSite', uri: 'u' }, 'bsi::ifc::prop::Name': 'Site' } },
    ] as IfcxNode[] };
    if (carrier) file.data.find(({ path }) => path === carrier)!.attributes![IFCX_GEOREFERENCE] = {
      IfcProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' },
      IfcMapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 450, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 },
    };
    const store = await fromStep(new TextDecoder().decode(exportIfcxToStep(JSON.stringify(file)).content));
    const view = new MutablePropertyView(store.properties, 'm');
    for (const globalId of deleted) view.deleteEntity(Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === globalId)!);
    const { content, stats } = write(store, { preserveStep: true, ...options }, view);
    expect(nodesOf(content).slice(0, 2)).toEqual(file.data); // restored, not converted again
    return { content, stats, file };
  };
  it('a restored document stays as it was without an edit', async () => {
    for (const options of [{}, { georefMutations, applyMutations: false }, { georefMutations: { mapConversion: { eastings: 2600000 } } }]) {
      const { content, file } = await restore(options);
      expect(JSON.parse(content)).toEqual(file);
    }
  });
  it.each([PROJECT, SITE])('a restored document has the edited value on the node of the source: %s', async (carrier) => {
    const { content } = await restore({ georefMutations }, carrier);
    expect(new Set(carriers(content))).toEqual(new Set([carrier]));
    expect(await eastings(content)).toBe(2600500);
  });
  it('a restored document without georeferencing gets it on the project', async () => {
    const edits = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } };
    const { content } = await restore({ georefMutations: edits }, null);
    expect(carriers(content)).toEqual([PROJECT]);
    expect(await eastings(content)).toBe(1);
  });
  it('a restored document loses the old value when the edited one cannot be held, and names it', async () => {
    const { content, stats } = await restore({ georefMutations: { projectedCRS: { name: 'LV95' } } });
    expect(await eastings(content)).toBeUndefined();
    expect(stats.georeferencingLeftOut).toEqual([{ reason: 'epsgCode', attributes: ['Name'], value: 'LV95' }]);
  });
  // A reader drops a deleted node with all below it, and the georeferencing on it.
  it.each([['edited', georefMutations, 2600500], ['not edited', undefined, 2600000]])('a restored document whose carrier was deleted has it on the project: %s', async (_, edits, expected) => {
    const { content, stats } = await restore({ georefMutations: edits }, SITE, [SITE]);
    expect(await eastings(content)).toBe(expected);
    expect(await tree(content)).toEqual([PROJECT]);
    expect(stats.georeferencingLeftOut).toEqual([]);
  });
  it('a restored document whose project was deleted has it on a node of its own', async () => {
    for (const carrier of [PROJECT, SITE]) {
      const { content } = await restore({ georefMutations }, carrier, [PROJECT]);
      expect(await eastings(content)).toBe(2600500);
    }
  });
  it('a restored document has the deleted carrier when the edits are not applied', async () => {
    const { content, file } = await restore({ georefMutations, applyMutations: false }, SITE, [SITE]);
    expect(JSON.parse(content)).toEqual(file);
  });

  /** The digits of an integer beyond 2^53 (#14585) and the georeferencing, each with what is said about it. */
  const BIG = '1234567890123456789', SET = 'Pset_Own';
  const edits = { mapConversion: { eastings: 2600500 }, projectedCRS: { description: 'LV95' } };
  const editSession = (store: IfcDataStore): MutablePropertyView => {
    const view = new MutablePropertyView(store.properties, 'm');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    const wall = [...store.entities.expressId].find((id) => store.entities.getName(id) === 'Wall')!;
    view.setProperty(wall, SET, 'Rounded', Number(BIG), PropertyValueType.Integer);
    return view;
  };
  const expectBoth = async ({ content, stats }: ReturnType<typeof write>) => {
    expect(content).toContain(`"bsi::ifc::prop::NumberOfStoreys": ${BIG}`); // a bare number, which JSON.stringify would round
    expect(await eastings(content)).toBe(2600500);
    expect(Object.keys((JSON.parse(content) as IfcxFile).schemas)).toContain(IFCX_GEOREFERENCE);
    expect(stats.roundedIntegers).toContainEqual(expect.objectContaining({ psetName: SET, propertyName: 'Rounded', valueLost: true }));
    expect(stats.georeferencingLeftOut).toEqual([{ reason: 'notCarried', attributes: ['Description'] }]);
  };
  const WITH_BIG = STEP.replace('#20=', `#6=IFCPROPERTYSINGLEVALUE('NumberOfStoreys',$,IFCINTEGER(${BIG}),$);
#7=IFCPROPERTYSET('0Pset0000000000000007',$,'${SET}',$,(#6));
#8=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000008',$,$,$,(#4),#7);
#20=`);
  it('a file has a large integer with all digits and the edited georeferencing', async () => {
    const store = await fromStep(WITH_BIG);
    await expectBoth(write(store, { onlyKnownProperties: false, georefMutations: edits }, editSession(store)));
  });
  it('a restored document has a large integer with all digits and the edited georeferencing', async () => {
    const document = write(await fromStep(WITH_BIG), { onlyKnownProperties: false }).content;
    const store = await fromStep(new TextDecoder().decode(exportIfcxToStep(document).content));
    const restored = tryRestoreIfcxFromStep(store, editSession(store), { preserveStep: true, georefMutations: edits });
    expect(restored).toBeDefined();
    await expectBoth(restored!);
  });
});
