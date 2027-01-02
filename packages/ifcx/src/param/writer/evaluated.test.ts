/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  applyParamDraftOps, ParamDraftError, parseFederatedIfcx, parseIfcx, viewParamDraft,
  type ParamDiagnostic, type ParamDraftContent, type ParamDraftOp, type ParamDraftResult, type ParamWriterHost,
} from '../../index.js';
import { ATTR, type IfcxFile, type IfcxNode } from '../../types.js';
import { paramRecord } from '../inputs-hash.js';
import { jcsCanonicalString } from '../jcs.js';
import { documentDigest, embeddedDocument, ifcClass, materialNode } from './nodes.js';
import { schemasFor } from './schemas.js';

const OAK = 'https://example.org/materials/OAK';
const ref = (name: string) => ({ op: 'ref', args: [name] });
const shelf = {
  id: 'example.org/test/shelf', version: '1.0.0', language: 'ifcx-param/1.0', class: 'IfcFurniture', kind: 'definition',
  manufacturer: 'Example Ltd', uri: 'https://example.org/shelf.json', disclaimer: { en: 'Planning only.' },
  inputs: {
    depth: { type: 'length', default: { q: '400', u: 'mm' } },
    finish: { type: 'material', default: { uri: OAK } },
    width: { type: 'length', scope: 'instance', default: { q: '600', u: 'mm' } },
    note: { type: 'string', scope: 'instance', optional: true },
  },
  properties: { 'org.example::prop::Width': { expr: ref('width'), displayUnit: 'mm' }, 'org.example::prop::Kind': { expr: { op: 'lit', args: ['shelf'] } } },
  ifc: { type: { ObjectType: { op: 'lit', args: ['SHELF'] } } },
  representations: [{ identifier: 'Body', ops: [] }],
};
const SHELF = jcsCanonicalString(shelf);
const NAME = 'example.org/test/shelf@1.0.0';
const key = (id: string) => `ifcxparam::value::org.example::test.shelf::${id}`;
const definition = embeddedDocument(SHELF);

const layer = (data: IfcxNode[]): IfcxFile => ({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'test', timestamp: '2026-01-01T00:00:00Z' }, imports: [], schemas: {}, data,
});

/** A project with two storeys, a wall on the first, and the definition of a shelf. */
const base = layer([
  { path: 'project', attributes: { [ATTR.CLASS]: ifcClass('IfcProject') }, children: { Ground: 'ground', First: 'first', [definition.name]: definition.node.path } },
  definition.node,
  { path: 'ground', attributes: { [ATTR.CLASS]: ifcClass('IfcBuildingStorey') }, children: { Wall: 'wall' } },
  { path: 'first', attributes: { [ATTR.CLASS]: ifcClass('IfcBuildingStorey') } },
  { path: 'wall', attributes: { [ATTR.CLASS]: ifcClass('IfcWall') } },
]);

/** Evaluates a shelf to a triangle as wide and as deep as it is, and keeps the values it was asked for. */
function fakeHost(extra: Partial<ParamWriterHost> = {}) {
  const asked: Record<string, unknown>[] = [];
  let released = 0;
  const known = (values: Readonly<Record<string, unknown>>) => ({ depth: 0.4, width: 0.6, ...values });
  const sourceHash = (values: Readonly<Record<string, unknown>>) => documentDigest(jcsCanonicalString(known(values)));
  const host: ParamWriterHost = {
    id: 'fake@1.0.0',
    evaluator: {
      async evaluate({ valuesJson }) {
        const { width, depth, finish } = known(JSON.parse(valuesJson) as Record<string, unknown>) as { width: number; depth: number; finish?: unknown };
        return {
          status: 'ok', sourceHash: sourceHash(JSON.parse(valuesJson) as Record<string, unknown>), records: { representations: { Body: [{ material: finish }] } },
          meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, width, 0, 0, 0, depth, 0]), indices: new Uint32Array([0, 1, 2]) }],
        };
      },
      release() { released++; },
    },
    async values({ values }) {
      asked.push(values);
      const all = known(values);
      if (Number(all.width) > 2) return { status: 'failed', code: 'range', message: 'range at #/inputs/width' };
      return { status: 'ok', sourceHash: sourceHash(values), derived: {}, properties: { 'org.example::prop::Width': all.width, 'org.example::prop::Kind': 'shelf' } };
    },
    ...extra,
  };
  return { host, asked, released: () => released };
}

const apply = (content: Partial<ParamDraftContent>, ops: ParamDraftOp[], host = fakeHost().host) => applyParamDraftOps({ stack: [base], ...content }, ops, host);
const nodeOf = ({ nodes }: ParamDraftResult, path: string) => nodes.find((node) => node.path === path);
const refused = (index: number, message: RegExp) => (error: unknown) => {
  assert.ok(error instanceof ParamDraftError, String(error));
  assert.equal(error.index, index);
  assert.match(error.message, message);
  return true;
};

/** The stack with its draft as a reader of layers sees it. Every stored bake has to be the one its values give. */
async function read(result: ParamDraftResult, stack = [base]) {
  const diagnostics: ParamDiagnostic[] = [];
  const files = [...stack, { ...layer(result.layer), schemas: result.schemas }];
  const model = await parseFederatedIfcx(files.map((file, index) => ({ name: `layer ${index}`, buffer: new TextEncoder().encode(JSON.stringify(file)).buffer as ArrayBuffer })), {
    onParamDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });
  assert.deepEqual(diagnostics.filter(({ message }) => message !== 'Stored bake matches its stamps and was not evaluated'), []);
  /** Corners of what a path draws: how far it reaches along x and y. */
  const drawn = (path: string) => model.meshes.filter((mesh) => mesh.expressId === model.pathToId.get(path)).map(({ positions }) =>
    [0, 1, 2].map((axis) => Math.round(Math.max(...[...positions].filter((_, i) => i % 3 === axis)) * 1000) / 1000));
  return { model, drawn };
}

const PLACE: ParamDraftOp = { op: 'place', path: 'shelf-1', storey: 'ground', definition: NAME, position: [10, 0, 0], inputs: { width: { q: '900', u: 'mm' }, depth: 0.5 }, name: 'Shelf' };

it('ifcx-param#95 places an occurrence with its type, its values, its bake and what they were made from', async () => {
  const fake = fakeHost();
  const result = await apply({}, [PLACE], fake.host);
  const { type } = result.applied[0];
  assert.deepEqual(result.applied, [{ op: 'place', path: 'shelf-1', type }]);
  const node = nodeOf(result, 'shelf-1')!;
  assert.deepEqual(node.inherits, { furnitureType: type });
  const { 'ifcxparam::derived': derived, ...attributes } = node.attributes!;
  assert.deepEqual(attributes, {
    [ATTR.CLASS]: ifcClass('IfcFurniture'), 'bsi::ifc::prop::Name': 'Shelf', [key('width')]: 0.9, 'org.example::prop::Width': 0.9,
    [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [10, 0, 0, 1]] },
  });
  assert.deepEqual(Object.keys(derived as object).sort(), ['bakeProfileDigest', 'dependencies', 'evaluator', 'inputsHash', 'language', 'outputDigest', 'sourceHash']);
  const oak = nodeOf(result, type!)!.attributes![key('finish')] as { ref: string };
  assert.deepEqual(nodeOf(result, type!)!.attributes, {
    [ATTR.CLASS]: ifcClass('IfcFurniture'), 'ifcxparam::ref': { definition: NAME, digest: documentDigest(SHELF) },
    'ifcxparam::catalog': { manufacturer: 'Example Ltd', uri: 'https://example.org/shelf.json', disclaimer: { en: 'Planning only.' } },
    'ifcxparam::ifc': { type: { ObjectType: 'SHELF' } }, [key('depth')]: 0.5, [key('finish')]: oak,
    'org.example::prop::Width': 0.6, 'org.example::prop::Kind': 'shelf',
  });
  assert.deepEqual(nodeOf(result, oak.ref)!.attributes, { [ATTR.MATERIAL]: { code: 'OAK', uri: OAK } });
  assert.deepEqual(nodeOf(result, node.children!.Body!)!.inherits, { material: oak.ref });
  assert.deepEqual(nodeOf(result, 'ground')!.children, { Shelf: 'shelf-1' });
  assert.deepEqual(nodeOf(result, 'project'), { path: 'project', attributes: { 'ifcxparam::bakeProfile': { representations: ['Body'] } } });
  assert.deepEqual([result.removed, fake.released() > 0], [[], true]);
  const stated = new Set(result.nodes.flatMap((each) => Object.keys(each.attributes ?? {})));
  assert.deepEqual(new Set(Object.keys(result.schemas)), stated);
  assert.deepEqual(result.schemas, schemasFor(stated, result.schemas));
  const { drawn } = await read(result);
  assert.equal(drawn('shelf-1')[0][0], 10.9);
});

it('ifcx-param#95 a second occurrence with the same values shares the type, and the bake of its shape', async () => {
  const result = await apply({}, [PLACE, { ...PLACE, path: 'shelf-2', position: [20, 0, 0], rotation: 90 }, { ...PLACE, path: 'shelf-3', inputs: { width: 0.9 } }]);
  const [one, two, three] = result.applied.map(({ type }) => type);
  assert.equal(one, two);
  assert.notEqual(one, three);
  const body = (path: string) => nodeOf(result, path)!.children!.Body;
  assert.equal(body('shelf-1'), body('shelf-2'));
  assert.deepEqual(nodeOf(result, 'shelf-2')!.attributes![ATTR.TRANSFORM], { transform: [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [20, 0, 0, 1]] });
  assert.deepEqual(nodeOf(result, 'ground')!.children, { Shelf: 'shelf-1', Shelf_2: 'shelf-2', Shelf_3: 'shelf-3' });
  // Another occurrence of the type states what is its own, and no value of the type.
  const more = await apply({ draft: result.layer }, [{ op: 'place', path: 'shelf-4', storey: 'first', type: one, position: [0, 0, 0] }]);
  assert.equal(Object.keys(nodeOf(more, 'shelf-4')!.attributes!).some((name) => name.startsWith('ifcxparam::value')), false);
  await read(more);
  await assert.rejects(apply({ draft: result.layer }, [{ op: 'place', storey: 'first', type: one, position: [0, 0, 0], inputs: { depth: 1 } }]), refused(0, /depth belongs to the type/));
});

it('ifcx-param#95 text is evaluated and stored in NFC, however it was typed', async () => {
  const fake = fakeHost();
  const placed = await apply({}, [{ ...PLACE, inputs: { note: 'Rene\u0301' } }], fake.host);
  assert.equal(nodeOf(placed, 'shelf-1')!.attributes![key('note')], 'Ren\u00e9');
  const changed = await apply({ draft: placed.layer }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { note: 'Zoe\u0308' } }], fake.host);
  assert.equal(nodeOf(changed, 'shelf-1')!.attributes![key('note')], 'Zo\u00eb');
  assert.deepEqual(new Set(fake.asked.map(({ note }) => note).filter((note) => note !== undefined)), new Set(['Ren\u00e9', 'Zo\u00eb']));
});

it('ifcx-param#95 one material typed in two ways is one node, and names are in NFC', async () => {
  const uri = 'https://example.org/materials/M\u00fcller';
  const place = (path: string, typed: string): ParamDraftOp => ({ ...PLACE, path, name: 'Mo\u0308bel', inputs: { finish: { uri: typed } } });
  const result = await apply({}, [place('one', uri), place('two', uri.normalize('NFD'))]);
  const materials = (nodes: ParamDraftResult['nodes']) => nodes.flatMap(({ attributes }) => attributes?.[ATTR.MATERIAL] ?? []);
  assert.deepEqual(materials(result.nodes), [{ code: 'M\u00fcller', uri }]);
  assert.equal(result.applied[0].type, result.applied[1].type);
  assert.deepEqual(nodeOf(result, 'ground')!.children, { 'M\u00f6bel': 'one', 'M\u00f6bel_2': 'two' });
  assert.equal(nodeOf(result, 'two')!.attributes!['bsi::ifc::prop::Name'], 'M\u00f6bel');
  const file = layer([...base.data, { path: 'old', attributes: { [ATTR.MATERIAL]: { code: 'M', uri: uri.normalize('NFD') } } }]);
  assert.deepEqual(materials((await apply({ stack: [file] }, [place('one', uri)])).nodes), []);
});

it('ifcx-param#95 moves without an evaluation, and changes values with one', async () => {
  const placed = await apply({}, [{ ...PLACE, rotation: 90 }]);
  const fake = fakeHost();
  const moved = await apply({ draft: placed.layer }, [{ op: 'move', path: 'shelf-1', position: [1, 2, 0], storey: 'first' }], fake.host);
  assert.deepEqual(fake.asked, []);
  assert.deepEqual(moved.nodes, [
    { path: 'ground', children: { Shelf: null } }, { path: 'first', children: { Shelf: 'shelf-1' } },
    { path: 'shelf-1', attributes: { [ATTR.TRANSFORM]: { transform: [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [1, 2, 0, 1]] } } },
  ]);
  const before = nodeOf(placed, 'shelf-1')!.children!.Body!;
  const wide = await apply({ draft: moved.layer }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: 1.2 } }]);
  const { children, attributes } = nodeOf(wide, 'shelf-1')!;
  assert.deepEqual([attributes![key('width')], attributes!['org.example::prop::Width']], [1.2, 1.2]);
  assert.notEqual(children!.Body, before);
  assert.deepEqual(wide.removed, [before], 'the draft held the old shape for this occurrence alone');
  await read(wide);
  const unset = await apply({ draft: wide.layer }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: null } }]);
  assert.equal(nodeOf(unset, 'shelf-1')!.attributes![key('width')], null);
  assert.equal(unset.layer.find(({ path }) => path === 'shelf-1')!.attributes![key('width')], undefined);
  await read(unset);
});

it('ifcx-param#95 a draft over a file that has the occurrence states only what it changes', async () => {
  const published = await apply({}, [PLACE, { ...PLACE, path: 'shelf-2', name: 'Other' }]);
  const stack = [base, { ...layer(published.layer), schemas: published.schemas }];
  const wide = await apply({ stack }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: 1.2 } }]);
  assert.deepEqual([wide.removed, wide.schemas], [[], {}], 'the old shape stays in its layer');
  assert.deepEqual(wide.nodes.map(({ path }) => path).sort(), ['shelf-1', nodeOf(wide, 'shelf-1')!.children!.Body!].sort());
  assert.deepEqual(Object.keys(nodeOf(wide, 'shelf-1')!.attributes!).sort(), ['ifcxparam::derived', key('width'), 'org.example::prop::Width'].sort());
  const { drawn, model } = await read(wide, stack);
  assert.deepEqual([drawn('shelf-1').length, drawn('shelf-1')[0][0], drawn('shelf-2')[0][0]], [1, 11.2, 10.9]);
  assert.equal(model.meshes.length, 2, 'a shape no occurrence shows any more is not drawn');
  // A layer cannot take the value back, so the default is stated.
  const unset = await apply({ stack }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: null } }]);
  assert.equal(nodeOf(unset, 'shelf-1')!.attributes![key('width')], 0.6);
  // Both show one baked node. Deleting one leaves the other its shape.
  const deleted = await apply({ stack }, [{ op: 'delete', path: 'shelf-1' }]);
  assert.deepEqual(deleted.nodes, [{ path: 'shelf-1', attributes: { 'ifclite::deleted': true }, children: { Body: null } }]);
  const rest = await read(deleted, stack);
  assert.deepEqual([rest.drawn('shelf-1'), rest.drawn('shelf-2').length], [[], 1]);
});

it('ifcx-param#95 reserves base paths omitted from a full draft snapshot', async () => {
  const path = 'old-shelf';
  for (const attributes of [{ 'ifclite::deleted': true }, { 'bsi::ifc::class': { code: 'IfcFurniture' } }]) {
    const stack = [{ ...base, data: [...base.data, { path, attributes }] }];
    await assert.rejects(() => apply({ stack, state: base }, [{ ...PLACE, path }]), refused(0, /cannot be the path/));
  }
});

it('ifcx-param#95 deleting what the draft placed leaves nothing of it', async () => {
  const placed = await apply({}, [PLACE]);
  const { nodes, removed, layer: left } = await apply({ draft: placed.layer }, [{ op: 'delete', path: 'shelf-1' }]);
  assert.deepEqual(removed.sort(), ['shelf-1', nodeOf(placed, 'shelf-1')!.children!.Body!].sort());
  assert.deepEqual(nodes, [{ path: 'ground', children: { Shelf: null } }]);
  assert.equal(left.some(({ path }) => path === 'shelf-1' || path === 'ground'), false);
});

it('ifcx-param#95 takes a definition the file does not have, and embeds it once', async () => {
  const other = jcsCanonicalString({ ...shelf, version: '2.0.0' });
  const { host } = fakeHost({ canonical: async (given) => { assert.deepEqual(given, { form: 'source' }); return { status: 'ok', json: other }; } });
  const op: ParamDraftOp = { ...PLACE, definition: { form: 'source' } };
  const result = await apply({}, [op, { ...op, path: 'shelf-2' }], host);
  const { name, node } = embeddedDocument(other);
  assert.deepEqual(nodeOf(result, 'project')!.children, { [name]: node.path });
  assert.deepEqual(result.nodes.filter(({ attributes }) => attributes?.['ifcxparam::definition']), [node]);
  assert.equal(result.applied[0].type, result.applied[1].type);
  await read(result);
});

it('ifcx-param#95 applies all operations or none, and says which one failed and why', async () => {
  const move: ParamDraftOp = { op: 'move', path: 'shelf-1', position: [0, 0, 0] };
  for (const [ops, index, message] of [
    [[PLACE, { op: 'set_inputs', path: 'shelf-1', inputs: { width: 3 } }], 1, /shelf-1 cannot be evaluated: range at/],
    [[PLACE, { op: 'set_inputs', path: 'shelf-1', inputs: { height: 1 } }], 1, /no input height\. Its inputs are depth, finish, note, width/],
    [[{ ...PLACE, inputs: { finish: { ref: 'wall' } } }], 0, /wall is not a material/],
    [[PLACE, { op: 'set_inputs', path: 'shelf-1', inputs: { width: 'wide' } }], 1, /The value of width is not one of its type/],
    [[{ ...PLACE, storey: 'wall' }], 0, /wall is not a storey/],
    [[{ ...PLACE, path: 'wall' }], 0, /wall cannot be the path of a new object/],
    [[{ ...PLACE, position: [0, Number.NaN, 0] }], 0, /three numbers/],
    [[{ ...PLACE, type: 'wall' }], 0, /either a type or a definition/],
    [[{ ...PLACE, definition: 'example.org/test/shelf@9.0.0' }], 0, /does not contain the definition/],
    [[{ ...PLACE, definition: undefined, type: 'wall' }], 0, /wall is placed/],
    [[move], 0, /shelf-1 is not in the draft/],
    [[{ ...move, path: 'wall' }], 0, /wall is not a placed parametric object/],
    [[PLACE, { op: 'delete', path: 'shelf-1' }, move], 2, /shelf-1 is not in the draft/],
  ] as [ParamDraftOp[], number, RegExp][]) await assert.rejects(apply({}, ops), refused(index, message));
});

it('ifcx-param#95 writes nothing when the evaluator and the kernel do not agree, or draw nothing', async () => {
  const good = fakeHost().host;
  const evaluator = (change: object): ParamWriterHost => ({
    ...good, evaluator: { async evaluate(request) {
      const result = await good.evaluator.evaluate(request);
      return { ...result, ...change };
    } },
  });
  await assert.rejects(apply({}, [PLACE], evaluator({ bakeProfileDigest: documentDigest('different') })), refused(0, /different bake profile/));
  await assert.rejects(apply({}, [PLACE], evaluator({ sourceHash: documentDigest('other') })), refused(0, /one release of ifcx-param/));
  await assert.rejects(apply({}, [PLACE], evaluator({ meshes: [], records: {} })), refused(0, /no visible body/));
  await assert.rejects(apply({}, [PLACE], evaluator({ status: 'pending', message: 'fuel', code: 'limitFuel' })), refused(0, /within the limits/));
});

it('ifcx-param#95 shows what can be placed and where, and the objects of a draft as a file of their own', async () => {
  const at = (x: number, z: number) => ({ [ATTR.TRANSFORM]: { transform: [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [x, 0, z, 1]] } });
  const raised = layer([{ path: 'project', children: { Site: 'site', Ground: null, First: null } },
    { path: 'site', attributes: { [ATTR.CLASS]: ifcClass('IfcSite'), ...at(100, 0) }, children: { Ground: 'ground', First: 'first' } },
    { path: 'first', attributes: at(0, 3) }]);
  const stack = [base, raised];
  const first = { ...PLACE, storey: 'first', rotation: 30 };
  const draft = await apply({ stack }, [first, { ...PLACE, path: 'gone' }, { op: 'delete', path: 'gone' }]);
  const { storeys, types, definitions, objects, file } = viewParamDraft({ stack, draft: draft.layer }, ['shelf-1', 'gone']);
  assert.deepEqual(storeys.map(({ path, name, transform }) => [path, name, transform[3]]), [['ground', 'Ground', [100, 0, 0, 1]], ['first', 'First', [100, 0, 3, 1]]]);
  assert.deepEqual(storeys[1].transform[0].map(Math.round), [-1, 0, 0, 0], 'two quarter turns');
  const { type } = draft.applied[0];
  assert.deepEqual([types, definitions], [[{ path: type, name: null, definition: NAME }], [NAME]]);
  assert.deepEqual(objects, [
    { path: 'shelf-1', name: 'Shelf', isNew: true, deleted: false, type, storey: 'first', position: [10, 0, 0], rotation: 30 },
    { path: 'gone', name: null, isNew: true, deleted: true, position: [0, 0, 0] },
  ]);
  const small = await parseIfcx(new TextEncoder().encode(JSON.stringify(file)).buffer as ArrayBuffer, { retainParametric: true });
  assert.equal(small.pathToId.has('wall'), false);
  assert.deepEqual([small.meshes.length, small.parametric!.expressIds.has(small.pathToId.get('shelf-1')!)], [1, true]);
  const whole = await read(draft, stack);
  const [own] = whole.model.meshes;
  assert.deepEqual([[...small.meshes[0].positions], small.meshes[0].color], [[...own.positions], own.color], 'drawn as in the whole model');
});

it('ifcx-param#95 stamps package pins by table name and leaves catalog-only dependencies empty', async () => {
  const digest = documentDigest('dimension data');
  const dims = { package: 'example.org/test/dimensions@1.0.0', digest };
  const sizes = { catalog: 'example.org/test/sizes', mustMatchRow: true };
  const { host } = fakeHost({ canonical: async doc => ({ status: 'ok', json: jcsCanonicalString(doc) }) });
  const place = (tables: object) => apply({}, [{ ...PLACE, definition: { ...shelf, version: '2.0.0', tables } }], host);
  for (const [tables, expected] of [[{ sizes }, {}], [{ dims, sizes }, { dims: digest }]] as const) {
    const result = await place(tables);
    const stamp = paramRecord(nodeOf(result, 'shelf-1')?.attributes?.['ifcxparam::derived']);
    assert.deepEqual(paramRecord(stamp?.dependencies)?.packages, expected);
    await read(result);
  }
  await assert.rejects(place({ dims: { ...dims, digest: 'bad' } }), refused(0, /Invalid package pin for table dims/));
});

it('ifcx-param#95 a rebake cannot redirect an alias to a different shape', async () => {
  const placed = await apply({}, [PLACE]);
  const stack = [base, layer(placed.layer), layer([{ path: 'wall', children: { Proxy: 'ground/Shelf/Body' } }])];
  const before = JSON.stringify(stack);
  await assert.rejects(apply({ stack }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: 1 } }]),
    refused(0, /change the reference wall\/Proxy/));
  assert.equal(JSON.stringify(stack), before);
});

it('ifcx-param#95 refuses stale results after each evaluator and stops before the next one', async () => {
  for (const stop of ['canonical', 'type', 'values', 'geometry']) {
    let current = true;
    const stages: string[] = [];
    const fake = fakeHost();
    const finish = (stage: string) => {
      stages.push(stage);
      if (stage === stop) current = false;
    };
    const host: ParamWriterHost = {
      ...fake.host,
      async canonical(doc) {
        finish('canonical');
        return { status: 'ok', json: jcsCanonicalString(doc) };
      },
      async values(request) {
        const result = await fake.host.values(request);
        finish(fake.asked.length === 1 ? 'type' : 'values');
        return result;
      },
      evaluator: {
        ...fake.host.evaluator,
        async evaluate(request) {
          const result = await fake.host.evaluator.evaluate(request);
          finish('geometry');
          return result;
        },
      },
    };
    await assert.rejects(apply({ isCurrent: () => current }, [{ ...PLACE, definition: shelf }], host),
      (error: unknown) => error instanceof ParamDraftError && error.code === 'stale' && error.index === 0);
    assert.equal(stages.at(-1), stop);
    if (stop === 'geometry') assert.ok(fake.released() > 0);
  }
  await assert.rejects(applyParamDraftOps({ stack: [base] }, [PLACE]), refused(0, /requires a parametric evaluator/));
});

it('ifcx-param#95 refuses to reuse a shape whose marker survived an edit to the mesh', async () => {
  const placed = await apply({}, [PLACE]);
  const path = nodeOf(placed, 'shelf-1')!.children!.Body!;
  const changed = layer([{ path, attributes: { [ATTR.MESH]: { faceVertexIndices: [], points: [] } } }]);
  const stack = [base, layer(placed.layer), changed];
  await assert.rejects(apply({ stack }, [{ ...PLACE, path: 'shelf-2' }]), refused(0, /geometry path is already taken/));
});

it('ifcx-param#95 a full-state reset removes the input opinion and bakes the default', async () => {
  const placed = await apply({}, [PLACE]);
  const mask = { path: 'shelf-1', attributes: { [key('width')]: null } };
  for (const draft of [placed.layer, [...placed.layer, mask]]) {
    const state = layer([...base.data, ...draft]);
    const result = await apply({ state }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: null } }]);
    const attrs = nodeOf(result, 'shelf-1')!.attributes!;
    assert.equal(attrs[key('width')], null, 'the caller must delete even a previously null opinion');
    assert.equal(attrs['org.example::prop::Width'], 0.6);
    assert.deepEqual(result.layer, []);
  }
  assert.equal(nodeOf(placed, 'shelf-1')!.attributes![key('width')], 0.9);
});

it('ifcx-param#95 changing width preserves an inherited instance material', async () => {
  const inputs = { ...shelf.inputs, finish: { ...shelf.inputs.finish, scope: 'instance' } };
  const { host } = fakeHost({ canonical: async doc => ({ status: 'ok', json: jcsCanonicalString(doc) }) });
  const placed = await apply({}, [{ ...PLACE, definition: { ...shelf, version: '2.0.0', inputs } }], host);
  const walnut = materialNode('https://example.org/materials/WALNUT');
  const type = placed.applied[0].type!;
  delete placed.layer.find(node => node.path === 'shelf-1')!.attributes![key('finish')];
  const draft = [...placed.layer, walnut, { path: type, attributes: { [key('finish')]: { ref: walnut.path } } }];
  const result = await apply({ draft }, [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: 1.1 } }]);
  const edited = nodeOf(result, 'shelf-1')!;
  assert.equal(edited.attributes![key('finish')], undefined);
  assert.equal(nodeOf(result, edited.children!.Body!)!.inherits!.material, walnut.path);
  await read(result);
});

it('ifcx-param#95 refuses to reuse baked geometry with an unrecorded mesh descendant', async () => {
  const placed = await apply({}, [PLACE]);
  const path = nodeOf(placed, 'shelf-1')!.children!.Body!;
  const mesh = nodeOf(placed, path)!.attributes![ATTR.MESH];
  const extra = layer([{ path, children: { Detail: 'detail' } }, { path: 'detail', attributes: { [ATTR.MESH]: mesh } }]);
  const stack = [base, layer(placed.layer), extra];
  await assert.rejects(apply({ stack }, [{ ...PLACE, path: 'shelf-2' }]),
    (error: unknown) => error instanceof ParamDraftError && error.code === 'outputDigest');
});

// #15905: the writer must not return attributes that disagree with the reader's effective schemas.
it('validates the strongest schema and leaves compatible metadata in place', async () => {
  const kind = 'org.example::prop::Kind';
  const incompatible = layer([]);
  incompatible.schemas[kind] = { value: { dataType: 'Real' } };
  const compatible = layer([]);
  compatible.schemas[kind] = { uri: 'https://example.org/kind', value: { dataType: 'String', optional: true } };
  const original = structuredClone(compatible);
  const result = await apply({ stack: [base, incompatible, compatible] }, [PLACE]);
  assert.equal(Object.hasOwn(result.schemas, kind), false);
  assert.deepEqual(compatible, original);
  const badTransform = layer([]);
  badTransform.schemas[ATTR.TRANSFORM] = { value: { dataType: 'String' } };
  await assert.rejects(apply({ stack: [base, layer(result.layer), badTransform] },
    [{ op: 'move', path: 'shelf-1', position: [1, 2, 3] }]), refused(0, /usd::xformop/));
  await assert.rejects(apply({ stack: [base, compatible, incompatible] }, [PLACE]), refused(0, /org.example::prop::Kind/));
});

it('refuses conflicting input and property schemas within the effective draft', async () => {
  const state = layer(base.data);
  state.schemas[key('width')] = { value: { dataType: 'Real', quantityKind: 'Area' } };
  await assert.rejects(apply({ state }, [PLACE]), refused(0, /width/));
  const { host } = fakeHost();
  const ops: ParamDraftOp[] = [PLACE, { op: 'set_inputs', path: 'shelf-1', inputs: { width: 1 } }];
  await assert.rejects(apply({}, ops, {
    ...host,
    async values(request) {
      const result = await host.values(request);
      if (result.status !== 'ok' || request.values.width !== 1) return result;
      return { ...result, properties: { ...result.properties, 'org.example::prop::Width': 'wide' } };
    },
  }), refused(1, /org.example::prop::Width/));
});

it('reports the failing operation for a rejected evaluator and malformed geometry', async () => {
  const { host } = fakeHost();
  const placed = await apply({}, [PLACE]);
  const stack = [base, layer(placed.layer)];
  const before = JSON.stringify(stack);
  const ops: ParamDraftOp[] = [
    { op: 'move', path: 'shelf-1', position: [2, 3, 4] },
    { op: 'set_inputs', path: 'shelf-1', inputs: { width: 1 } },
  ];
  await assert.rejects(apply({ stack }, ops, { ...host, async values() { throw new Error('host offline'); } }),
    refused(1, /host offline/));
  await assert.rejects(apply({ stack }, ops, {
    ...host, evaluator: { async evaluate(request) {
      const result = await host.evaluator.evaluate(request);
      if (result.status !== 'ok') return result;
      return { ...result, meshes: [...result.meshes, ...result.meshes] };
    } },
  }), refused(1, /Invalid IFCX evaluator mesh/));
  assert.equal(JSON.stringify(stack), before);
});

it('removes stack-stated opinions from full state while an overlay still needs a fallback', async () => {
  const placed = await apply({}, [{ ...PLACE, inputs: { width: 0.9, note: 'draft' } }]);
  const stack = [base, layer(placed.layer)];
  const state = layer([...base.data, ...placed.layer]);
  const reset = (inputs: Record<string, null>): ParamDraftOp => ({ op: 'set_inputs', path: 'shelf-1', inputs });
  const result = await apply({ stack, state }, [reset({ width: null, note: null })]);
  const attrs = nodeOf(result, 'shelf-1')!.attributes!;
  assert.equal(attrs[key('width')], null);
  assert.equal(attrs[key('note')], null);
  assert.equal(attrs['org.example::prop::Width'], 0.6);
  assert.deepEqual(result.layer, []);
  await assert.rejects(apply({ stack }, [reset({ note: null })]), refused(0, /no default/));
  const overlay = await apply({ stack }, [reset({ width: null })]);
  assert.equal(nodeOf(overlay, 'shelf-1')!.attributes![key('width')], 0.6);
});

it('keeps an earlier quantity kind across an unspecified unit in the same batch (#15905)', async () => {
  const { host } = fakeHost({ canonical: async doc => ({ status: 'ok', json: jcsCanonicalString(doc) }) });
  const width = 'org.example::prop::Width';
  const place = (id: string, unit?: string): ParamDraftOp => ({
    ...PLACE, path: id, definition: {
      ...shelf, id: 'example.org/test/' + id,
      properties: { ...shelf.properties, [width]: { expr: ref('width'), ...(unit && { displayUnit: unit }) } },
    },
  });
  const ops = [place('firstShelf', 'mm'), place('secondShelf')];
  await assert.rejects(apply({}, [...ops, place('thirdShelf', 'm2')], host), refused(2, /org.example::prop::Width/));
  const result = await apply({}, ops, host);
  assert.equal(result.schemas[width].value.quantityKind, 'Length');
});

it('indexes release failures without masking an earlier failure or stale revision (#15905)', async () => {
  const { host } = fakeHost();
  const evaluator = { ...host.evaluator, release() { throw new Error('release failed'); } };
  const ops: ParamDraftOp[] = [PLACE, { op: 'set_inputs', path: 'shelf-1', inputs: { width: 1 } }];
  await assert.rejects(apply({}, ops, { ...host, evaluator }), refused(1, /release failed/));
  let current = true;
  await assert.rejects(apply({ isCurrent: () => current }, ops, {
    ...host, evaluator, async values(request) {
      if (request.values.width === 1) current = false;
      return host.values(request);
    },
  }), (error: unknown) => error instanceof ParamDraftError && error.code === 'stale' && error.index === 1);
  await assert.rejects(apply({}, [PLACE, { op: 'delete', path: 'missing' }], { ...host, evaluator }),
    refused(1, /missing/));
});

it('checks evaluated properties against fixed schemas even without a stack declaration (#15905)', async () => {
  const name = 'bsi::ifc::prop::Name';
  const { host } = fakeHost();
  const place = (value: number | boolean | string) => apply({}, [PLACE], {
    ...host,
    async values(request) {
      const result = await host.values(request);
      if (result.status !== 'ok') return result;
      return { ...result, properties: { ...result.properties, [name]: value } };
    },
  });
  for (const value of [42, false]) {
    await assert.rejects(place(value), (error: unknown) => error instanceof ParamDraftError
      && error.index === 0 && error.code === 'conflict' && error.message.includes(name));
  }
  const result = await place('Shelf type');
  assert.equal(nodeOf(result, result.applied[0].type!)!.attributes![name], 'Shelf type');
  assert.equal(result.schemas[name].value.dataType, 'String');
});
