/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Values, ports, materials and classification that an exporter reads from a composed file.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComposedNode, IfcxFile, IfcxNode } from '../types.js';
import { embeddedDefinitionReader } from './embedded-definitions.js';
import { readExportScene } from './export-scene.js';
import type { ExportIssue, ExportPort, ExportValue } from './export-scene-types.js';
import { readValues, valueContext } from './export-values.js';
import { kindOfExpression } from './expression-type.js';
import { sha256Digest } from './inputs-hash.js';
import { jcsCanonicalBytes, jcsCanonicalString } from './jcs.js';
import { occurrenceInputs } from './stored-inputs.js';
import { quantityLiteral } from './value-types.js';

const KEY = 'org.example::thing';
const digestOf = (value: unknown): string => sha256Digest(jcsCanonicalBytes(value));
const ref = (name: string) => ({ op: 'ref', args: [name] });
const lit = (...args: unknown[]) => ({ op: 'lit', args });

interface Given {
  inputs?: Record<string, unknown>;
  properties?: Record<string, unknown>;
  derived?: Record<string, unknown>;
  tables?: Record<string, unknown>;
  type?: Record<string, unknown>;
  occurrence?: Record<string, unknown>;
  nodes?: IfcxNode[];
  record?: Record<string, unknown>;
  pinned?: boolean;
  /** Edges of the type, and of the occurrence beside that to the type. */
  typeInherits?: Record<string, string>;
  inherits?: Record<string, string>;
  /** What the hash of the record covers besides the values of the type and the occurrence. */
  base?: Record<string, unknown>;
  /** Name of the edge to the type. */
  edge?: string;
  language?: string;
}

/** Valves with their type, whose definition the file holds unless `pinned` is false. */
function read({
  inputs = {}, properties, derived, tables, type, occurrence, nodes = [], record, pinned = true, typeInherits, inherits, base, edge = 'valveType', language,
}: Given) {
  const definition = JSON.parse(JSON.stringify({ id: 'example.org/thing', version: '1.0.0', language, inputs, properties, derived, tables })) as Record<string, unknown>;
  const digest = digestOf(definition);
  const pin = { definition: 'example.org/thing@1.0.0', digest };
  const hashed = Object.fromEntries(Object.entries({ 'ifcxparam::ref': pin, ...type, ...base, ...occurrence }).filter(([key, stored]) => stored !== undefined && /^ifcxparam::(ref$|row$|value::|slot::)/.test(key)));
  const inputsHash = digestOf({ v: 'ifcx-param-inputs/1', attributes: hashed });
  const classOf = (code: string) => ({ 'bsi::ifc::class': { code } });
  const file: IfcxFile = {
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
    data: [
      { path: 'project', children: { V: 'v', ...(pinned && { [`definition:${digest.slice(7)}`]: 'doc' }) }, attributes: classOf('IfcProject') },
      { path: 'v', inherits: { [edge]: 't', ...inherits }, attributes: { ...classOf('IfcValve'), ...occurrence, 'ifcxparam::derived': {
        language: 'ifcx-param/1.0', inputsHash, outputDigest: {}, ...record } } },
      { path: 't', inherits: typeInherits, attributes: { ...classOf('IfcValve'), 'ifcxparam::ref': pin, ...type } },
      ...(pinned ? [{ path: 'doc', attributes: { 'ifcxparam::definition': jcsCanonicalString(definition) } }] : []), ...nodes,
    ],
  };
  const scene = readExportScene([file]);
  // The current IFC writer separately lists the data it cannot emit yet. Check the reader diagnostics here.
  const issues = (path: string): string[] => scene.issues.filter((issue: ExportIssue) => issue.path === path && !issue.message.startsWith('Not written: ')).map(({ message }) => message);
  return { type: scene.types[0], element: scene.elements[0], issues, scene };
}
const brief = (values: ExportValue[]) => values.map(({ kind, value, names }) => [names.join(), kind, value]);
const value = (name: string): string => `ifcxparam::value::${KEY}::${name}`;

it('reads each input by its declared type, after defaults, on the node that holds it', () => {
  const { type, element, issues } = read({
    inputs: {
      width: { type: 'length', default: { q: '600', u: 'mm' } }, turn: { type: 'angle', scope: 'instance', default: { q: '-90', u: 'deg' } },
      count: { type: 'integer' }, size: { type: { enum: ['s', 'm'] }, default: { enum: 'size', member: 'm' } }, tap: { type: 'length', default: null }, open: { type: 'boolean', default: false },
    },
    type: { [value('count')]: 3 }, occurrence: { [value('turn')]: 2 },
  });
  assert.deepEqual(brief(type.values), [['count', 'integer', 3], ['open', 'boolean', false], ['size', 'enum', 'm'], ['width', 'length', 0.6]]);
  assert.deepEqual(brief(element.values), [['turn', 'angle', 2]]);
  assert.deepEqual([issues('t'), issues('v')], [[], []]);
});

it('reports an input whose value is not of its type, and a stored one that the definition has not', () => {
  const { type, issues } = read({ inputs: { count: { type: 'integer' }, odd: { type: 'later' } }, type: { [value('count')]: 1.5, [value('odd')]: 1, [value('gone')]: 1 } });
  assert.deepEqual(type.values, []);
  assert.deepEqual(issues('t').map(message => /count|odd|gone/.exec(message)?.[0]).sort(), ['count', 'gone', 'odd']);
});

it('rejects a quantity default whose unit dimension disagrees with the declared input type', () => {
  const { type, issues } = read({
    inputs: {
      ImpellerDiameter: { type: 'length', default: { q: '2', u: 'kg' } },
      count: { type: 'integer', default: { q: '2', u: 'm' } },
      ratio: { type: 'dimensionless', default: { q: '2', u: '1' } },
      flow: { type: 'volumetricFlow', default: { q: '3600', u: 'l/h' } },
    },
  });
  assert.deepEqual(brief(type.values), [['flow', 'volumetricFlow', 0.001], ['ratio', 'dimensionless', 2]]);
  assert.deepEqual(issues('t'), ['The default of ImpellerDiameter cannot be read', 'The default of count cannot be read']);
});

it('reads a material as its code and a slot as the definition in it', () => {
  const material = (path: string, code: string, uri: string): IfcxNode => ({ path, attributes: { 'bsi::ifc::material': { code, uri } } });
  const { type, issues } = read({
    inputs: { made: { type: 'material' }, lost: { type: 'material' }, handle: { type: { slot: 'x' } }, bare: { type: { slot: 'x' } } },
    type: {
      [value('made')]: { ref: 'steel' }, [value('lost')]: { ref: 'none' },
      [`ifcxparam::slot::${KEY}::handle`]: { definition: 'example.org/lever@1.0.0' }, [`ifcxparam::slot::${KEY}::bare`]: {},
    },
    nodes: [material('steel', 'STEEL', 'a'), material('other', 'STEEL', 'b')],
  });
  assert.deepEqual(brief(type.values), [['handle', 'reference', 'example.org/lever@1.0.0'], ['made', 'reference', 'STEEL']]);
  assert.match(issues('t').join('\n'), /bare names no definition[^]*lost names a material that the file does not hold[^]*made is written as STEEL, and another/);
});

it('types an output by its expression, and names an input by the output that repeats it', () => {
  const { type, issues } = read({
    inputs: { width: { type: 'length' }, depth: { type: 'length' } }, derived: { front: { type: 'area', expr: lit(1) } },
    properties: {
      'a::prop::Width': { expr: ref('width'), ifcProperty: { set: 'Pset_X', name: 'W' } }, 'a::prop::Area': { op: '*', args: [ref('width'), ref('depth')] },
      'a::prop::Front': ref('front'), 'a::prop::Label': { op: 'concat', args: [] }, 'a::prop::Wide': { op: '>', args: [ref('width'), ref('depth')] },
    },
    type: { [value('width')]: 2, [value('depth')]: 3, 'a::prop::Width': 2, 'a::prop::Area': 6, 'a::prop::Front': 1, 'a::prop::Label': 'x', 'a::prop::Wide': false, 'b::prop::Own': 4 },
  });
  assert.deepEqual(brief(type.values), [
    ['depth', 'length', 3], ['Width', 'length', 2], ['Area', 'area', 6], ['Front', 'area', 1], ['Label', 'string', 'x'], ['Wide', 'boolean', false], ['Own', 'dimensionless', 4],
  ]);
  assert.deepEqual(type.values[1].standard, [{ source: 'a::prop::Width', set: 'Pset_X', name: 'W' }]);
  assert.deepEqual(issues('t'), []);
});

it('still validates a ref-alias property when its stored value differs or the input is absent', () => {
  const wrong = read({
    inputs: { width: { type: 'length' } },
    properties: { 'a::prop::Width': ref('width') },
    type: { [value('width')]: 2, 'a::prop::Width': 'two' },
  });
  assert.deepEqual(brief(wrong.type.values), [['width', 'length', 2]]);
  assert.deepEqual(wrong.issues('t'), ['a::prop::Width is no length']);

  const diverged = read({
    inputs: { width: { type: 'length' } },
    properties: { 'a::prop::Width': ref('width') },
    type: { [value('width')]: 2, 'a::prop::Width': 5 },
  });
  assert.deepEqual(brief(diverged.type.values), [['width', 'length', 2], ['Width', 'length', 5]]);
  assert.deepEqual(diverged.issues('t'), []);

  const absent = read({
    inputs: { width: { type: 'length' } },
    properties: { 'a::prop::Width': ref('width') },
    type: { 'a::prop::Width': 'bad' },
  });
  assert.deepEqual(absent.type.values, []);
  assert.deepEqual(absent.issues('t'), ['a::prop::Width is no length']);
});

it('stops a node with a dimension that has no measure, and falls back to the JSON value for an unknown operator', () => {
  const { type } = read({ inputs: { width: { type: 'length' } }, properties: { 'a::prop::Odd': { op: 'pow', args: [ref('width'), lit(5)] } }, type: { [value('width')]: 1, 'a::prop::Odd': 1 } });
  assert.match(type.fault!.message, /a::prop::Odd has a dimension without an IFC measure/);
  const later = read({ properties: { 'a::prop::New': { op: 'later', args: [] } }, type: { 'a::prop::New': 1 } });
  assert.deepEqual([brief(later.type.values), later.issues('t').length], [[['New', 'dimensionless', 1]], 1]);
});

it('reads values by their JSON type when the definition is not in the file, and says so', () => {
  const { type, issues } = read({ inputs: { width: { type: 'length' } }, type: { [value('width')]: 2, 'a::prop::List': [1], 'a::prop::Huge': Infinity }, pinned: false });
  assert.deepEqual(brief(type.values), [['width', 'dimensionless', 2]]);
  assert.equal(issues('t').filter(message => message.includes('a::prop::List')).length, 1);
  assert.equal(issues('t').filter(message => message.includes('a::prop::Huge')).length, 1);
});

it('takes neither inputs nor properties from a type that is not its own, and properties from any other node', () => {
  const nodeWith = (path: string, attributes: Record<string, unknown>, more: Partial<IfcxNode> = {}): IfcxNode => ({ path, attributes, ...more });
  const file: IfcxFile = {
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
    data: [
      nodeWith('project', { 'bsi::ifc::class': { code: 'IfcProject' } }, { children: { W: 'w', W2: 'w2' } }),
      nodeWith('w', { 'bsi::ifc::class': { code: 'IfcWallStandardCase' }, 'a::prop::Own': 1 }, { inherits: { wallType: 't', common: 'c' } }),
      nodeWith('w2', { 'bsi::ifc::class': { code: 'IfcWallStandardCase' }, 'a::prop::Own': 1 }, { inherits: { common: 'c', wallType: 't' } }),
      nodeWith('t', { 'bsi::ifc::class': { code: 'IfcWall' }, 'ifcxparam::ref': { definition: 'example.org/thing@1.0.0', digest: 'x' }, [value('width')]: 1, 'a::prop::Other': 1, 'a::prop::Shared': 10 }),
      nodeWith('c', { 'a::prop::Common': 1, 'a::prop::Shared': 20, [value('depth')]: 1 }),
    ],
  };
  const { elements: [wall, wall2], issues } = readExportScene([file]);
  assert.deepEqual([wall.values.map(({ source, value: v }) => [source, v]), wall.library, wall.typePath], [
    [['a::prop::Common', 1], ['a::prop::Own', 1], ['a::prop::Shared', 20]], undefined, undefined,
  ]);
  assert.deepEqual(wall2.values.map(({ source, value: v }) => [source, v]), [['a::prop::Common', 1], ['a::prop::Own', 1]]);
  assert.ok(issues.some(({ path, effect, message }) => path === 'w' && effect === 'loss' && message.includes('wallType, common')));
});

it('visits each operand once in a chain of products', () => {
  let expression: unknown = ref('length');
  const factors = 32;
  for (let i = 0; i < factors; i++) expression = { op: '*', args: [expression, ref('factor')] };
  let visits = 0;
  const kind = kindOfExpression(expression, {
    declared(name) {
      assert.ok(++visits <= factors + 1, 'a product operand was revisited');
      return name === 'length' ? 'length' : 'dimensionless';
    },
    column: () => undefined,
  });
  assert.equal(kind, 'length');
  assert.equal(visits, factors + 1);
});

it('tells the kind of an expression', () => {
  const types: Record<string, unknown> = { l: 'length', a: 'area', n: 'integer', r: 'dimensionless', s: 'string', t: 'time', e: { enum: ['x'] } };
  const kind = (expression: unknown) => kindOfExpression(expression, { declared: name => types[name], column: (table, column) => (table === 'dn' && column === 'od' ? 'length' : undefined) });
  const op = (name: string, ...args: unknown[]) => ({ op: name, args });
  const cases: [unknown, unknown][] = [
    [ref('l'), 'length'], [ref('e'), 'enum'], [ref('gone'), undefined], [lit(2), 'integer'], [lit('x'), 'string'], [lit(1, { m: 1 }), 'length'], [lit(1, { m: 4 }), { dimension: { m: 4 } }],
    [op('*', ref('l'), ref('l')), 'area'], [op('*', ref('a'), ref('l')), 'volume'], [op('/', ref('l'), ref('l')), 'dimensionless'], [op('*', ref('n'), lit(2)), 'integer'],
    [op('/', ref('n'), lit(2)), 'dimensionless'], [op('+', ref('l'), ref('l')), 'length'], [op('+', ref('n'), ref('r')), 'dimensionless'], [op('+', ref('l'), ref('s')), undefined],
    [op('sqrt', ref('a')), 'length'], [op('pow', ref('l'), lit(3)), 'volume'], [op('round', ref('r')), 'integer'], [op('neg', ref('l')), 'length'],
    [op('atan2', ref('l'), ref('l')), 'angle'], [op('sin', ref('l')), 'dimensionless'], [op('if', ref('b'), ref('l'), ref('l')), 'length'], [op('format', ref('l')), 'string'],
    [op('lookup', op('table', 'dn'), ref('n'), op('column', 'od')), 'length'], [op('/', op('*', ref('a'), ref('l')), ref('t')), 'volumetricFlow'], [undefined, undefined],
  ];
  for (const [expression, expected] of cases) assert.deepEqual(kind(expression), expected, JSON.stringify(expression));
});

it('reads a quantity literal as the nearest double', () => {
  assert.equal(quantityLiteral({ q: '0.3', u: 'm' }), 0.3);
  assert.equal(quantityLiteral({ q: '32', u: 'mm' }, 'length'), 0.032);
  assert.equal(quantityLiteral({ q: '-90', u: 'deg' }, 'angle'), -Math.PI / 2);
  assert.equal(quantityLiteral({ q: `1${'0'.repeat(309)}`, u: 'deg' }, 'angle'), 1.7453292519943295e+307);
  assert.equal(quantityLiteral({ q: '2', u: 'kg' }, 'length'), undefined);
  assert.equal(quantityLiteral({ q: '-90', u: 'deg' }, 'length'), undefined);
  for (const bad of [{ q: '1', u: 'furlong' }, { q: '1e3', u: 'm' }, { q: 1, u: 'm' }, { q: '1' }, 'x', undefined]) assert.equal(quantityLiteral(bad), undefined);
});

const frame = { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] };
const pipe = { domain: 'PIPE', flow: 'SINK', size: 0.02, frame };
const cable = { domain: 'CABLE', flow: 'SOURCE', frame };
const readPorts = (ports: unknown, digest: unknown = digestOf({ v: 'ifcx-param-ports/1', ports })): [ExportPort[], string[]] => {
  const { element, issues } = read({ record: { ports, portsDigest: digest } });
  assert.equal(element.fault, undefined);
  return [element.ports, issues('v')];
};

it('reads ports that have their digest, sorted by id', () => {
  const [ports, issues] = readPorts({ b: { ...pipe, system: 'GAS', connectionTypes: ['x'] }, a: { ...cable, phases: 3, voltage: 400, voltageType: 'AC' } });
  assert.deepEqual(ports.map(({ id, domain, system, size, phases, connectionTypes }) => [id, domain, system, size, phases, connectionTypes]), [
    ['a', 'CABLE', undefined, undefined, 3, []], ['b', 'PIPE', 'GAS', 0.02, undefined, ['x']],
  ]);
  assert.deepEqual([issues, readPorts({})], [[], [[], []]]);
});

it('gives no ports when one is not valid or the digest does not match, and says which', () => {
  const { size, ...unsized } = pipe;
  assert.equal(size, 0.02);
  const faulty: [Record<string, unknown>, RegExp][] = [
    [{ ...pipe, frame: { ...frame, axis: [0, 0, 0] } }, /frame of port p/], [{ ...pipe, frame: { ...frame, axis: [1, 0, 0] } }, /frame of port p/], [{ ...pipe, frame: { ...frame, extra: 1 } }, /frame of port p/],
    [unsized, /size of port p/], [{ ...pipe, size: 0 }, /size of port p/], [{ ...pipe, flow: 'BOTH' }, /flow of port p/], [{ ...pipe, domain: 'ROAD' }, /domain of port p/],
    [{ ...pipe, voltage: 1 }, /voltage of port p/], [{ ...cable, height: 1 }, /size of port p/], [{ ...cable, phases: 4 }, /phases of port p/], [{ ...cable, voltageType: 'XC' }, /voltageType of port p/],
    [{ ...pipe, colour: 'red' }, /colour of port p/], [{ ...pipe, code: 1 }, /code of port p/], [{ ...pipe, connectionTypes: [1] }, /connectionTypes of port p/],
    [{ ...pipe, system: '' }, /system of port p/], [{ ...pipe, system: 'BOGUS' }, /system of port p/],
  ];
  for (const [port, expected] of faulty) {
    const [ports, issues] = readPorts({ a: pipe, p: port });
    assert.deepEqual(ports, []);
    assert.equal(issues.length, 1);
    assert.match(issues[0], expected);
  }
  assert.match(readPorts({ p: 1 })[1][0], /port p cannot be read/);
  assert.match(readPorts([])[1][0], /cannot be read/);
  assert.match(readPorts({ p: pipe }, null)[1][0], /do not match/);
  assert.match(readPorts({ p: pipe }, 'sha256-0')[1][0], /do not match/);
  // Such a string has no canonical form, so it has no digest either.
  assert.match(readPorts({ p: { ...pipe, code: 'a\ud800' } }, 'sha256-0')[1][0], /do not match/);
  const later = read({ record: { ports: { p: pipe }, portsDigest: digestOf({ v: 'ifcx-param-ports/1', ports: { p: pipe } }), language: 'ifcx-param/9.0' } });
  assert.deepEqual(later.element.ports, []);
  assert.match(later.issues('v')[0], /release/);
  assert.match(readPorts(undefined, 'sha256-0')[1][0], /cannot be read/);
  const { element, issues } = read({ record: { ports: { p: pipe } } });
  assert.deepEqual(element.ports, []);
  assert.match(issues('v')[0], /no digest/);
  assert.deepEqual(readPorts({ 'a/b': pipe, c: pipe })[0].map(({ id }) => id), ['c']);
});

it('counts only the node that states a material, and not what is made of it', () => {
  const { scene, type } = read({ nodes: [{ path: 'm', attributes: { 'bsi::ifc::material': { code: 'STEEL', uri: 'u' } } }] });
  assert.deepEqual([[...scene.materials], type.material], [[['m', { path: 'm', code: 'STEEL', uri: 'u' }]], undefined]);
  const file = (inherits: Record<string, string>): IfcxFile => ({
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
    data: [
      { path: 'project', children: { W: 'w' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject' } } },
      { path: 'w', inherits, attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } }, { path: 'm', attributes: { 'bsi::ifc::material': { code: 'STEEL' } } },
    ],
  });
  const wall = readExportScene([file({ material: 'm' })]);
  assert.deepEqual([[...wall.materials.keys()], wall.elements[0].material], [['m'], 'm']);
});

describe('stored inputs, by the resolution table', () => {
  const turn = { type: 'length', scope: 'instance', default: { q: '1', u: 'm' } };
  const width = { type: 'length', default: { q: '600', u: 'mm' } };

  it('reads an instance input from the occurrence, then from the type node, then its default', () => {
    const from = (type?: number, own?: number) => {
      const { type: { values }, element, issues } = read({
        inputs: { turn }, type: type === undefined ? {} : { [value('turn')]: type }, occurrence: own === undefined ? {} : { [value('turn')]: own },
      });
      assert.deepEqual([values, element.fault], [[], undefined]);
      return [brief(element.values), issues('t').length];
    };
    assert.deepEqual(from(0.25), [[['turn', 'length', 0.25]], 0]);
    assert.deepEqual(from(undefined, 0.5), [[['turn', 'length', 0.5]], 0]);
    assert.deepEqual(from(), [[['turn', 'length', 1]], 0]);
    // The value on the type is nobody's then, and the report names it.
    assert.deepEqual(from(0.25, 0.5), [[['turn', 'length', 0.5]], 1]);
    const { default: _, ...open } = turn;
    assert.deepEqual(brief(read({ inputs: { turn: open }, type: { [value('turn')]: 0.25 } }).element.values), [['turn', 'length', 0.25]]);
  });

  it('reads what a type node has from another node', () => {
    const { type, element, issues } = read({
      inputs: { width, turn }, typeInherits: { base: 'b' }, base: { [value('width')]: 0.7, [value('turn')]: 0.25 },
      nodes: [{ path: 'b', attributes: { [value('width')]: 0.7, [value('turn')]: 0.25 } }],
    });
    assert.deepEqual([brief(type.values), brief(element.values), element.fault], [[['width', 'length', 0.7]], [['turn', 'length', 0.25]], undefined]);
    assert.ok(!issues('t').some(message => message.includes('no such input')));
  });

  it('writes no type for which two edges give one input', () => {
    const base = (path: string, stored: number): IfcxNode => ({ path, attributes: { [value('width')]: stored } });
    const { type, element } = read({ inputs: { width }, typeInherits: { base: 'b', other: 'c' }, nodes: [base('b', 0.7), base('c', 0.8)] });
    assert.match(type.fault!.message, /inheritsConflict/);
    assert.match(element.fault!.message, /inheritsConflict/);
  });

  it('writes no occurrence whose values as they are read do not give the hash of its record', () => {
    const { element } = read({ inputs: { turn }, type: { [value('turn')]: 0.25 }, record: { inputsHash: digestOf({ v: 'ifcx-param-inputs/1', attributes: {} }) } });
    assert.match(element.fault!.message, /inputs have changed/);
    // An edge that is not to the type gives no input, so a record that was made with one does not fit.
    const likes = (hashed?: Record<string, unknown>) =>
      read({ inputs: { turn }, inherits: { like: 'l' }, base: hashed, nodes: [{ path: 'l', attributes: { [value('turn')]: 0.25 } }] }).element;
    assert.deepEqual([brief(likes().values), likes().fault], [[['turn', 'length', 1]], undefined]);
    assert.match(likes({ [value('turn')]: 0.25 }).fault!.message, /inputs have changed/);
  });

  it('gives an occurrence whose definition comes through another edge all inputs from its own keys', () => {
    const { element, issues } = read({ inputs: { width, turn }, edge: 'like', type: { [value('width')]: 0.7 }, base: { [value('width')]: undefined }, occurrence: { [value('turn')]: 0.5 } });
    assert.deepEqual([brief(element.values), element.fault, element.typePath, element.library], [[['turn', 'length', 0.5], ['width', 'length', 0.6]], undefined, undefined, undefined]);
    assert.ok(issues('v').some(message => message.includes('like')));
  });

  it('reads a definition of a later minor release, and none of another major one', () => {
    const values = (language: string) => brief(read({ inputs: { width }, type: { [value('width')]: 0.7 }, language }).type.values);
    assert.deepEqual([values('ifcx-param/1.2'), values('ifcx-param/2.0')], [[['width', 'length', 0.7]], [['width', 'dimensionless', 0.7]]]);
  });

  it('looks through the file for materials once, however many values name one', () => {
    let scans = 0;
    class Counted extends Map<string, ComposedNode> {
      override values() {
        scans++;
        return super.values();
      }
    }
    const nodeOf = (path: string, attributes: Record<string, unknown>): ComposedNode => ({ path, attributes: new Map(Object.entries(attributes)), children: new Map() });
    const ids = Array.from({ length: 20 }, (_, i) => `made${i}`);
    const occurrence = nodeOf('v', Object.fromEntries(ids.map(id => [value(id), { ref: 'steel' }])));
    const composed = new Counted([['v', occurrence], ['steel', nodeOf('steel', { 'bsi::ifc::material': { code: 'STEEL', uri: 'a' } })]]);
    const definition = {
      id: 'example.org/thing', version: '1.0.0', inputs: Object.fromEntries(ids.map(id => [id, { type: 'material', scope: 'instance' }])), language: undefined,
      interface: undefined, representations: undefined, elementOps: new Set<string>(), uri: undefined, derived: undefined, properties: undefined, tables: undefined, columns: undefined,
    };
    const { values } = readValues({ node: occurrence, inputs: occurrenceInputs(occurrence, undefined) }, definition, ['instance'], valueContext(composed, embeddedDefinitionReader(new Map())), assert.fail);
    assert.deepEqual([values.map(made => made.value), scans], [ids.map(() => 'STEEL'), 1]);
  });
});

it('names each member of a catalogue entry, a classification and a material that it cannot read', () => {
  const { type, issues, scene } = read({
    type: {
      'ifcxparam::catalog': {
        articleNumber: 42, gtin: '123', text: { en: 5, de: 'Ventil' }, disclaimer: 'none', package: 'p', digest: 'd', later: 1,
        accessories: { seal: { articleNumber: 7, gtin: 'g', count: 2, text: { en: 'Seal' } } },
      },
      'ifcxparam::classification': [{ system: 'S', code: 'C', version: 3, uri: 5, later: 1 }, { system: 4, code: 'C' }],
    },
    nodes: [{ path: 'm', attributes: { 'bsi::ifc::material': { code: 'STEEL', uri: 5, later: 1 } } }],
  });
  assert.deepEqual([type.catalog.articleNumber, type.catalog.gtin, type.catalog.text], [undefined, '123', [['de', 'Ventil']]]);
  assert.deepEqual(type.catalog.accessories, [{ id: 'seal', articleNumber: undefined, gtin: 'g', text: [['en', 'Seal']] }]);
  assert.deepEqual(type.classifications, [{ index: 0, system: 'S', code: 'C', version: undefined, uri: undefined }]);
  assert.deepEqual(issues('t'), [
    'Not written of accessory seal: articleNumber, count', 'Not written of the catalog entry: articleNumber, disclaimer, later, text en',
    'Not written of classification 0: later, uri, version', 'Classification 1 names no system or no code',
  ]);
  assert.deepEqual([issues('m'), scene.materials.get('m')], [['Not written of the material: later, uri'], { path: 'm', code: 'STEEL', uri: undefined }]);
  assert.deepEqual(read({ type: { 'ifcxparam::catalog': { accessories: ['x'] } } }).issues('t'), ['Not written of the catalog entry: accessories']);
});
