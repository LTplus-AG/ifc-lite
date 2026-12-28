/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Property sets, units, ports, materials, classification and libraries of an IFCX export. */

import { describe, expect, it } from 'vitest';
import type { ExportIssue, IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { baked, model, moved, node, PROJECT, readBack, rows, TETRAHEDRON, type Definition, type NodeOptions, type ReadEntity, type ReadModel } from './__test__/ifcx-models.oracle.js';
import { exportParametricIfcx } from './export-parametric-ifcx.js';

const SCHEMAS = ['IFC4', 'IFC4X3'] as const;
type Schema = (typeof SCHEMAS)[number];
const LONG = 'x'.repeat(256);

/** `V1` and `V2` are valves of the type `valveType`, `W` is a wall without one. */
interface Options {
  className?: string;
  inputs?: Record<string, unknown>;
  properties?: Record<string, unknown>;
  representations?: object[];
  type?: NodeOptions['attributes'];
  typeInherits?: Record<string, string>;
  v1?: NodeOptions;
  v2?: NodeOptions;
  wall?: NodeOptions;
  ports?: Record<string, unknown>;
  /** Of `V2`, else those of `V1`. */
  otherPorts?: Record<string, unknown>;
  nodes?: IfcxNode[];
}

function plant({ className = 'IfcValve', inputs = {}, properties, representations, type, typeInherits, v1, v2, wall, ports, otherPorts = ports, nodes = [] }: Options): IfcxFile {
  const edge = `${className[3].toLowerCase()}${className.slice(4)}Type`;
  const definition: Definition = { id: 'example.org/thing', version: '1.0.0', inputs, properties, representations };
  const occurrence = (path: string, options: NodeOptions = {}): IfcxNode =>
    node(path, className, { mesh: !options.children, ...options, inherits: { [edge]: 'valveType', ...options.inherits } });
  const file = baked(model([
    node(PROJECT, 'IfcProject', { children: { Level: 'storey' } }), node('storey', 'IfcBuildingStorey', { children: { V1: 'v1', V2: 'v2', W: 'w' } }),
    occurrence('v1', v1), occurrence('v2', v2), node('w', 'IfcWall', wall),
    node('valveType', className, { inherits: typeInherits, attributes: { 'bsi::ifc::prop::TypeName': 'T', ...type } }), ...nodes,
  ]), { valveType: definition }, { ...(ports && { v1: ports }), ...(otherPorts && { v2: otherPorts }) });
  // As a file has it, without members that are undefined.
  return JSON.parse(JSON.stringify(file)) as IfcxFile;
}

interface Exported extends ReadModel {
  content: string;
  issues: ExportIssue[];
  named(type: string, name: string): ReadEntity;
  /** Sets by name of a type or an occurrence, each with its properties by name as `[entity, ...values]`. */
  sets(entity: ReadEntity): Record<string, Record<string, unknown[]>>;
}

async function exported(file: IfcxFile, schema: Schema = 'IFC4'): Promise<Exported> {
  const { content, issues } = await exportParametricIfcx([file], { schema });
  const read = await readBack(content);
  const sets = (entity: ReadEntity): ReturnType<Exported['sets']> => {
    const own = entity.type.endsWith('TYPE') ? (entity.attributes[5] ?? []) as number[]
      : read.of('IfcRelDefinesByProperties').filter(({ attributes }) => (attributes[4] as number[]).includes(entity.id)).map(({ attributes }) => attributes[5]);
    return Object.fromEntries(own.map(id => read.get(id)).map(({ attributes }) => [attributes[2], Object.fromEntries((attributes[4] as number[]).map(id => read.get(id)).map(
      ({ type, attributes: [name, , ...values] }) => [name, [type.replace('IFCPROPERTY', ''), ...values.filter(value => value !== null && value !== undefined)]]))]));
  };
  const named = (type: string, name: string): ReadEntity => {
    const found = read.of(type).filter(({ attributes }) => attributes[2] === name);
    if (found.length !== 1) throw new Error(`${found.length} ${type} named ${name}`);
    return found[0];
  };
  return { ...read, content, issues, sets, named };
}
const messages = ({ issues }: Exported, path: string): string[] => issues.filter(issue => issue.path === path).map(({ effect, message }) => `${effect}: ${message}`);
const dropped = ({ issues }: Exported): string[] => issues.filter(({ effect }) => effect === 'dropped').map(({ path, code }) => `${path} ${code}`);
const names = (file: ReadModel, ...types: string[]): unknown[] => types.flatMap(type => file.of(type).map(({ attributes }) => attributes[2]));
const VALUES = 'IfcxParam_Values';
const input = (key: string): string => `ifcxparam::value::org.example::thing::${key}`;

describe('values', () => {
  it.each(SCHEMAS)('writes each value type with its IFC measure and gives the project its unit in %s', async schema => {
    const kinds = {
      length: 'IFCLENGTHMEASURE', angle: 'IFCPLANEANGLEMEASURE', area: 'IFCAREAMEASURE', volume: 'IFCVOLUMEMEASURE', mass: 'IFCMASSMEASURE',
      power: 'IFCPOWERMEASURE', temperatureDifference: 'IFCTHERMODYNAMICTEMPERATUREMEASURE', pressure: 'IFCPRESSUREMEASURE', time: 'IFCTIMEMEASURE',
      voltage: 'IFCELECTRICVOLTAGEMEASURE', current: 'IFCELECTRICCURRENTMEASURE', volumetricFlow: 'IFCVOLUMETRICFLOWRATEMEASURE', dimensionless: 'IFCREAL',
    };
    const file = await exported(plant({
      inputs: {
        ...Object.fromEntries(Object.keys(kinds).map(type => [type, { type }])), count: { type: 'integer' }, on: { type: 'boolean' }, note: { type: 'string' },
        size: { type: { enum: ['s', 'm'] } },
      },
      type: { ...Object.fromEntries(Object.keys(kinds).map(type => [input(type), 2])), [input('count')]: 3, [input('on')]: true, [input('note')]: 'n', [input('size')]: 'm' },
    }), schema);
    expect(file.issues).toEqual([]);
    expect(file.sets(file.named('IfcValveType', 'T'))[VALUES]).toEqual({
      ...Object.fromEntries(Object.entries(kinds).map(([type, measure]) => [type, ['SINGLEVALUE', [measure, 2]]])),
      count: ['SINGLEVALUE', ['IFCINTEGER', 3]], on: ['SINGLEVALUE', ['IFCBOOLEAN', expect.anything()]],
      note: ['SINGLEVALUE', ['IFCLABEL', 'n']], size: ['SINGLEVALUE', ['IFCLABEL', 'm']],
    });
    expect(file.content).toMatch(/'on',\$,IFCBOOLEAN\(\.T\.\)/);
    expect(file.content).toMatch(/'length',\$,IFCLENGTHMEASURE\(2\.\)/);
    const units = (file.of('IfcUnitAssignment')[0].attributes[0] as number[]).map(id => file.get(id));
    expect(units.map(({ type, attributes }) => (type === 'IFCSIUNIT' ? attributes.slice(1).join(' ') : `${type} ${String(attributes[1])}`).replaceAll('.', ''))).toEqual([
      'LENGTHUNIT  METRE', 'PLANEANGLEUNIT  RADIAN', 'AREAUNIT  SQUARE_METRE', 'VOLUMEUNIT  CUBIC_METRE', 'MASSUNIT KILO GRAM', 'POWERUNIT  WATT',
      'THERMODYNAMICTEMPERATUREUNIT  KELVIN', 'PRESSUREUNIT  PASCAL', 'ELECTRICVOLTAGEUNIT  VOLT', 'ELECTRICCURRENTUNIT  AMPERE', 'TIMEUNIT  SECOND',
      'IFCDERIVEDUNIT VOLUMETRICFLOWRATEUNIT',
    ]);
    const flow = file.of('IfcDerivedUnitElement').map(({ attributes: [unit, exponent] }) => [String(file.get(unit).attributes[3]).replaceAll('.', ''), exponent]);
    expect(flow).toEqual([['CUBIC_METRE', 1], ['SECOND', -1]]);
  });

  it('gives a file only the units its values need', async () => {
    const file = await exported(plant({ inputs: { mass: { type: 'mass' } }, type: { [input('mass')]: 2 } }));
    expect(file.of('IfcSIUnit').map(({ attributes }) => String(attributes[1]).replaceAll('.', ''))).toEqual(['LENGTHUNIT', 'PLANEANGLEUNIT', 'AREAUNIT', 'VOLUMEUNIT', 'MASSUNIT']);
  });

  it('writes a type value on the type, and an instance value on each occurrence', async () => {
    const file = await exported(plant({
      inputs: { width: { type: 'length', default: { q: '600', u: 'mm' } }, turn: { type: 'angle', scope: 'instance', default: { q: '90', u: 'deg' } } },
      properties: { 'org.example::prop::Width': { op: 'ref', args: ['width'] }, 'org.example::prop::Half': { op: '/', args: [{ op: 'ref', args: ['width'] }, { op: 'lit', args: [2] }] } },
      type: { 'org.example::prop::Width': 0.6, 'org.example::prop::Half': 0.3 }, v1: { attributes: { [input('turn')]: 1 } },
    }));
    expect(file.issues).toEqual([]);
    // An output that is one input is a name of it, not a second value.
    expect(file.sets(file.named('IfcValveType', 'T'))).toEqual({ [VALUES]: { Width: ['SINGLEVALUE', ['IFCLENGTHMEASURE', 0.6]], Half: ['SINGLEVALUE', ['IFCLENGTHMEASURE', 0.3]] } });
    expect(file.sets(file.named('IfcValve', 'V1'))).toEqual({ [VALUES]: { turn: ['SINGLEVALUE', ['IFCPLANEANGLEMEASURE', 1]] } });
    expect(file.sets(file.named('IfcValve', 'V2'))).toEqual({ [VALUES]: { turn: ['SINGLEVALUE', ['IFCPLANEANGLEMEASURE', Math.PI / 2]] } });
  });

  it('types the property of a plain element by its JSON value, and a long string as text', async () => {
    const file = await exported(plant({ wall: { attributes: { 'org.example::prop::A': 1.5, 'org.example::prop::B': false, 'org.example::prop::C': 'é', 'org.example::prop::D': LONG, 'org.example::prop::E': { a: 1 } } } }));
    expect(file.sets(file.named('IfcWall', 'W'))[VALUES]).toEqual({
      A: ['SINGLEVALUE', ['IFCREAL', 1.5]], B: ['SINGLEVALUE', ['IFCBOOLEAN', expect.anything()]], C: ['SINGLEVALUE', ['IFCLABEL', 'é']], D: ['SINGLEVALUE', ['IFCTEXT', LONG]],
    });
    expect(file.content).toContain("'C',$,IFCLABEL('\\X2\\00E9\\X0\\')");
    expect(messages(file, 'w')).toEqual(['loss: org.example::prop::E has no IFC type']);
  });

  it('drops an entity with two values of one name, and what depends on it', async () => {
    const two = { 'org.example::prop::Size': 1, 'net.example::prop::Size': 2 };
    const wall = await exported(plant({ wall: { attributes: two } }));
    expect(dropped(wall)).toEqual(['w value']);
    expect(messages(wall, 'w')[0]).toMatch(/net\.example::prop::Size and org\.example::prop::Size are both named Size/);
    // One name in two Unicode forms, which the file has in one.
    const forms = await exported(plant({ wall: { attributes: { 'a::prop::\u00e9': 1, 'b::prop::e\u0301': 2 } } }));
    expect(dropped(forms)).toEqual(['w value']);
    const type = await exported(plant({ type: two }));
    expect(dropped(type)).toEqual(['valveType value', 'v1 typeNotWritten', 'v2 typeNotWritten']);
    expect(names(type, 'IfcWall', 'IfcValve', 'IfcValveType')).toEqual(['W']);
  });
});

describe('standard property sets', () => {
  const inSet = (set: string, name: string, type: unknown = 'length', more: object = {}) => ({ type, ifcProperty: { set, name }, ...more });
  const only = async (declaration: object, value: unknown, options: Options = {}, schema: Schema = 'IFC4'): Promise<{ sets: ReturnType<Exported['sets']>; losses: string[] }> => {
    const file = await exported(plant({ inputs: { a: declaration }, ...options, type: { [input('a')]: value, ...options.type } }), schema);
    const [type] = file.of(`${options.className ?? 'IfcValve'}Type`);
    return { sets: file.sets(type), losses: messages(file, 'valveType').filter(message => !message.includes('unresolved')) };
  };

  it('writes a value into the property that its definition names, with the data type of the standard', async () => {
    expect(await only(inSet('Pset_ValveTypeCommon', 'Size'), 0.025)).toEqual({ sets: { Pset_ValveTypeCommon: { Size: ['SINGLEVALUE', ['IFCPOSITIVELENGTHMEASURE', 0.025]] } }, losses: [] });
  });

  it.each([
    ['a value outside the data type', inSet('Pset_ValveTypeCommon', 'Size'), 0, {}, /IfcPositiveLengthMeasure does not take 0/],
    ['another kind of value', inSet('Pset_ValveTypeCommon', 'Size', 'mass'), 1, {}, /its type does not take the value/],
    ['a property the set has not', inSet('Pset_ValveTypeCommon', 'Colour'), 1, {}, /IFC4 has no such property/],
    ['a set the schema has not', inSet('Pset_None', 'Size'), 1, {}, /IFC4 has no such property/],
    ['a set of another class', inSet('Pset_SanitaryTerminalTypeCommon', 'NominalLength'), 1, {}, /the set is not for IfcValve/],
    ['a set of another predefined type', inSet('Pset_ValveTypeGasTap', 'HasHoseUnion', 'boolean'), true, {}, /the set is not for IfcValve$/],
    ['a set for occurrences', inSet('Pset_TankOccurrence', 'HasLadder', 'boolean'), true, { className: 'IfcTank' }, /the set is not for a type/],
    ['a name the object prototype has', inSet('toString', 'constructor'), 1, {}, /IFC4 has no such property/],
  ] as const)('keeps %s in the set of the export, and says why', async (_, declaration, value, options, why) => {
    const { sets, losses } = await only(declaration, value, options);
    expect(Object.keys(sets)).toEqual([VALUES]);
    expect(Object.keys(sets[VALUES])).toEqual(['a']);
    expect(losses).toEqual([expect.stringMatching(why)]);
  });

  it('writes a set of one predefined type for that type', async () => {
    const { sets, losses } = await only(inSet('Pset_ValveTypeGasTap', 'HasHoseUnion', 'boolean'), true, { type: { 'ifcxparam::ifc': { type: { PredefinedType: 'GASTAP' } } } });
    expect([Object.keys(sets), losses]).toEqual([['Pset_ValveTypeGasTap'], []]);
  });

  it('writes a member of a standard enumeration, and nothing else', async () => {
    const status = inSet('Pset_WallCommon', 'Status', 'string');
    const wall = async (value: string) => {
      const file = await exported(plant({ className: 'IfcWall', inputs: { a: status }, type: { [input('a')]: value } }));
      return [file.sets(file.named('IfcWallType', 'T')), messages(file, 'valveType')];
    };
    expect(await wall('NEW')).toEqual([{ Pset_WallCommon: { Status: ['ENUMERATEDVALUE', [['IFCLABEL', 'NEW']]] } }, []]);
    expect(await wall('newish')).toEqual([{ [VALUES]: { a: ['SINGLEVALUE', ['IFCLABEL', 'newish']] } }, [expect.stringMatching(/newish is none of its values/)]]);
  });

  it('writes one value of a bounded property as its set point, and no bound alone', async () => {
    const range = (part?: string) => only(inSet('Pset_ElectricalDeviceCommon', 'RatedCurrent', 'current', { part }), 16);
    const { sets } = await range();
    expect(sets.Pset_ElectricalDeviceCommon.RatedCurrent[0]).toBe('BOUNDEDVALUE');
    const file = await exported(plant({ inputs: { a: inSet('Pset_ElectricalDeviceCommon', 'RatedCurrent', 'current') }, type: { [input('a')]: 16 } }));
    expect(file.content).toContain("=IFCPROPERTYBOUNDEDVALUE('RatedCurrent',$,$,$,$,IFCELECTRICCURRENTMEASURE(16.));");
    const max = await range('max');
    expect([Object.keys(max.sets), max.losses]).toEqual([[VALUES], [expect.stringMatching(/the value is its max alone/)]]);
  });

  it('gives a standard property to the first value that takes it', async () => {
    const size = inSet('Pset_ValveTypeCommon', 'Size');
    const file = await exported(plant({ inputs: { a: size, b: size }, type: { [input('a')]: 1, [input('b')]: 2 } }));
    expect(file.sets(file.named('IfcValveType', 'T'))).toEqual({
      Pset_ValveTypeCommon: { Size: ['SINGLEVALUE', ['IFCPOSITIVELENGTHMEASURE', 1]] }, [VALUES]: { b: ['SINGLEVALUE', ['IFCLENGTHMEASURE', 2]] },
    });
    expect(messages(file, 'valveType')).toEqual([expect.stringMatching(/b is not written as Pset_ValveTypeCommon\.Size: another value has it/)]);
  });
});

describe('catalogue entry', () => {
  const entry = { manufacturer: 'M', uri: 'https://example.org/p', articleNumber: 'A-1', gtin: '95', status: 'active', validFrom: '2026-01-01', text: { en: 'Valve', de: 'Ventil' } };

  it.each([['IFC4', 'IFCLABEL'], ['IFC4X3', 'IFCURIREFERENCE']] as const)('writes the fields and the manufacturer set in %s', async (schema, uri) => {
    const file = await exported(plant({ type: { 'ifcxparam::catalog': entry, 'ifcxparam::row': 'DN25' } }), schema);
    const type = file.named('IfcValveType', 'T');
    expect(type.attributes[7]).toBe('A-1');
    expect(file.sets(type)).toEqual({
      IfcxParam_Catalog: {
        Manufacturer: ['SINGLEVALUE', ['IFCLABEL', 'M']], DefinitionURI: ['SINGLEVALUE', [uri, 'https://example.org/p']], ArticleNumber: ['SINGLEVALUE', ['IFCIDENTIFIER', 'A-1']],
        GTIN: ['SINGLEVALUE', ['IFCIDENTIFIER', '95']], Status: ['SINGLEVALUE', ['IFCLABEL', 'active']], ValidFrom: ['SINGLEVALUE', ['IFCDATE', '2026-01-01']],
        CatalogText: ['TABLEVALUE', [['IFCLABEL', 'de'], ['IFCLABEL', 'en']], [['IFCTEXT', 'Ventil'], ['IFCTEXT', 'Valve']]],
      },
      Pset_ManufacturerTypeInformation: {
        Manufacturer: ['SINGLEVALUE', ['IFCLABEL', 'M']], ArticleNumber: ['SINGLEVALUE', ['IFCIDENTIFIER', 'A-1']],
        GlobalTradeItemNumber: ['SINGLEVALUE', ['IFCIDENTIFIER', '95']], ModelLabel: ['SINGLEVALUE', ['IFCLABEL', 'DN25']],
      },
    });
  });

  it.each(SCHEMAS)('keeps overlength manufacturer fields in the custom set and reports them in %s', async schema => {
    const catalog = { ...entry, manufacturer: LONG, gtin: LONG, accessories: { clip: { gtin: LONG } } };
    const file = await exported(plant({ type: { 'ifcxparam::catalog': catalog, 'ifcxparam::row': LONG } }), schema);
    const sets = file.sets(file.named('IfcValveType', 'T'));
    expect(sets.Pset_ManufacturerTypeInformation).toEqual({ ArticleNumber: ['SINGLEVALUE', ['IFCIDENTIFIER', 'A-1']] });
    const text = ['SINGLEVALUE', ['IFCTEXT', LONG]];
    expect(sets.IfcxParam_Catalog).toMatchObject({ Manufacturer: text, GTIN: text, ModelLabel: text });
    const accessory = file.sets(file.named('IfcDiscreteAccessoryType', 'clip'));
    expect(accessory.Pset_ManufacturerTypeInformation).toBeUndefined();
    expect(accessory.IfcxParam_Catalog).toMatchObject({ Manufacturer: text, GTIN: text });
    const losses = messages(file, 'valveType').filter(message => message.includes('exceeds 255'));
    expect(losses).toHaveLength(5);
    expect(losses.filter(message => message.includes('Accessory clip'))).toHaveLength(2);
  });

  it('writes an accessory as a type with one part at each occurrence', async () => {
    const file = await exported(plant({ type: { 'ifcxparam::catalog': { ...entry, accessories: { key: { articleNumber: 'K-1' }, 'a/b': { articleNumber: 'no' } } } } }));
    const type = file.named('IfcDiscreteAccessoryType', 'key');
    expect(type.attributes[7]).toBe('K-1');
    expect(Object.keys(file.sets(type))).toEqual(['IfcxParam_Catalog', 'Pset_ManufacturerTypeInformation']);
    const parts = file.of('IfcDiscreteAccessory');
    expect(parts).toHaveLength(2);
    expect(new Set(parts.map(({ attributes }) => attributes[0])).size).toBe(2);
    const typed = file.of('IfcRelDefinesByType').find(({ attributes }) => attributes[5] === type.id)!;
    expect(typed.attributes[4]).toEqual(parts.map(({ id }) => id));
    expect(messages(file, 'valveType').filter(message => message.includes('a/b'))).toHaveLength(1);
  });
});

describe('ports', () => {
  const frame = { origin: [0, 1, 2], axis: [0, 0, 1], refDirection: [1, 0, 0] };
  const port = (more: object = {}) => ({ domain: 'PIPE', flow: 'SOURCE', size: 0.025, frame, ...more });
  const axes = (file: Exported, at: ReadEntity): unknown[] => {
    const [parent, placement] = file.get(at.attributes[5]).attributes;
    return [parent ? 'placed' : null, ...file.get(placement).attributes.map(id => file.get(id).attributes[0])];
  };
  const nested = (file: Exported, name: string, type = 'IfcValve'): unknown[] => file.of('IfcRelNests')
    .filter(({ attributes }) => attributes[4] === file.named(type, name).id).flatMap(({ attributes }) => (attributes[5] as number[]).map(id => file.get(id).attributes[2]));

  it.each(SCHEMAS)('nests a port in each occurrence and in the type that they share in %s', async schema => {
    const file = await exported(plant({ ports: { out: port({ system: 'DOMESTICCOLDWATER', code: '1', nominalSize: 'DN25', connectionTypes: ['https://example.org/c'] }), in: port({ flow: 'SINK' }) } }), schema);
    expect(file.issues).toEqual([]);
    for (const [name, type] of [['V1', 'IfcValve'], ['V2', 'IfcValve'], ['T', 'IfcValveType']]) expect(nested(file, name, type)).toEqual(['in', 'out']);
    expect(new Set(file.of('IfcDistributionPort').map(({ attributes }) => attributes[0])).size).toBe(6);
    const [inlet, outlet] = file.of('IfcDistributionPort');
    expect(axes(file, inlet)).toEqual([null, [0, 1, 2], [0, 0, -1], [-1, 0, 0]]);
    expect(outlet.attributes.slice(7).map(String).join().replaceAll('.', '')).toBe('SOURCE,PIPE,DOMESTICCOLDWATER');
    expect(axes(file, outlet)).toEqual([null, [0, 1, 2], [0, 0, 1], [1, 0, 0]]);
    expect(axes(file, file.of('IfcDistributionPort')[2])[0]).toBe('placed');
    expect(file.sets(outlet).IfcxParam_Port).toEqual({
      Code: ['SINGLEVALUE', ['IFCIDENTIFIER', '1']], ConnectionTypes: ['LISTVALUE', [[schema === 'IFC4' ? 'IFCLABEL' : 'IFCURIREFERENCE', 'https://example.org/c']]],
      NominalSize: ['SINGLEVALUE', ['IFCLABEL', 'DN25']], Size: ['SINGLEVALUE', ['IFCPOSITIVELENGTHMEASURE', 0.025]],
    });
  });

  /** Of a rectangular port: its local Y, the direction of its height, is -x. */
  const outward = { origin: [0, 1, 2], axis: [0, 0, 1], refDirection: [0, 1, 0] };
  const duct = (flow: string, at: object = outward) => port({ domain: 'DUCT', flow, size: 0.4, height: 0.2, frame: at });

  it.each([
    ['SOURCE', '0,0,1', '0,1,0', '0,0,-1', '0,1,0'],
    ['SINK', '0,0,-1', '0,-1,0', '0,0,1', '0,-1,0'],
    ['SOURCEANDSINK', '0,0,1', '0,1,0', '0,0,-1', '0,1,0'],
  ])('writes the placement of a %s port, and of one in a mirrored occurrence', async (flow, axis, refDirection, mirroredAxis, mirroredRefDirection) => {
    const file = await exported(plant({ ports: { p: duct(flow) }, v2: { transform: rows([1, 0, 0], [0, 1, 0], [0, 0, -1], [0, 0, 0]) } }));
    expect(file.of('IfcDistributionPort').map(at => axes(file, at).map(String))).toEqual([
      ['placed', '0,1,2', axis, refDirection], ['placed', '0,1,-2', mirroredAxis, mirroredRefDirection],
    ]);
  });

  const pairs = SCHEMAS.flatMap(schema => [false, true].map(mirrored => ({ schema, mirrored })));
  it.each(pairs)('aligns joined SOURCE and SINK placements in $schema (mirrored SINK: $mirrored)', async ({ schema, mirrored }) => {
    // The two ports face each other after the occurrence transform, sharing the same local Y.
    const facing = {
      origin: [0, 1, mirrored ? -2 : 2], axis: [0, 0, mirrored ? 1 : -1], refDirection: [0, -1, 0],
    };
    const file = await exported(plant({
      ports: { p: duct('SOURCE') }, otherPorts: { p: duct('SINK', facing) },
      v2: mirrored ? { transform: rows([1, 0, 0], [0, 1, 0], [0, 0, -1], [0, 0, 0]) } : {},
    }), schema);
    const expected = ['placed', outward.origin, outward.axis, outward.refDirection];
    expect(file.of('IfcDistributionPort').map(at => axes(file, at))).toEqual([expected, expected]);
  });

  it('gives a type no ports that one occurrence has otherwise, or that one mirrors', async () => {
    const other = await exported(plant({ ports: { p: port() }, otherPorts: { p: port({ size: 0.05 }) } }));
    expect([nested(other, 'V1'), nested(other, 'V2'), nested(other, 'T', 'IfcValveType')]).toEqual([['p'], ['p'], []]);
    const mirrored = await exported(plant({ ports: { p: port() }, v2: { transform: rows([1, 0, 0], [0, 1, 0], [0, 0, -1], [0, 0, 0]) } }));
    expect(nested(mirrored, 'T', 'IfcValveType')).toEqual([]);
    // The placement of the mirrored valve has z the other way round, so the port has it too.
    const [, second] = mirrored.of('IfcDistributionPort');
    expect(axes(mirrored, second).map(String)).toEqual(['placed', '0,1,-2', '0,0,-1', '1,0,0']);
  });

  it('writes the values of a cable port with their units', async () => {
    const file = await exported(plant({ ports: { p: port({ domain: 'CABLE', size: undefined, voltage: 230, voltageType: 'AC', phases: 3, crossSection: 2.5e-6 }) } }));
    expect(file.sets(file.of('IfcDistributionPort')[0]).IfcxParam_Port).toEqual({
      Voltage: ['SINGLEVALUE', ['IFCELECTRICVOLTAGEMEASURE', 230]], VoltageType: ['SINGLEVALUE', ['IFCLABEL', 'AC']],
      Phases: ['SINGLEVALUE', ['IFCINTEGER', 3]], CrossSection: ['SINGLEVALUE', ['IFCAREAMEASURE', 2.5e-6]],
    });
    expect(file.content).toContain('.ELECTRICVOLTAGEUNIT.');
  });

  it('leaves out a port whose system the schema has not, and names it', async () => {
    const ports = { p: port({ system: 'MOBILENETWORK' }), q: port() };
    const file = await exported(plant({ ports }));
    expect(nested(file, 'V1')).toEqual(['q']);
    expect(messages(file, 'v1')).toEqual(['loss: Port p is not written, since IFC4 has no MOBILENETWORK for it']);
    expect(nested(await exported(plant({ ports }), 'IFC4X3'), 'V1')).toEqual(['p', 'q']);
  });

  it('withholds the ports of a record without their digest, or with another', async () => {
    for (const [digest, why] of [[undefined, /no digest/], ['sha256-0', /do not match/]] as const) {
      const file = plant({ ports: { p: port() } });
      (file.data.find(({ path }) => path === 'v1')!.attributes!['ifcxparam::derived'] as Record<string, unknown>).portsDigest = digest;
      const read = await exported(file);
      expect(names(read, 'IfcValve')).toEqual(['V1', 'V2']);
      expect([nested(read, 'V1'), nested(read, 'V2')]).toEqual([[], ['p']]);
      expect(messages(read, 'v1')).toEqual([expect.stringMatching(why)]);
    }
  });
});

describe('materials', () => {
  const material = (path: string, code: string | undefined, uri?: string): IfcxNode => node(path, undefined, { attributes: { 'bsi::ifc::material': { code, uri } } });
  const steel = material('steel', 'STEEL', 'https://example.org/steel');
  const brass = material('brass', 'BRASS');
  /** Names of the materials of an entity, by part for a constituent set. */
  const madeOf = (file: Exported, type: string, name: string): unknown => {
    const { id } = file.named(type, name);
    const [relation, ...others] = file.of('IfcRelAssociatesMaterial').filter(({ attributes }) => (attributes[4] as number[]).includes(id));
    expect(others).toEqual([]);
    if (!relation) return undefined;
    const used = file.get(relation.attributes[5]);
    if (used.type === 'IFCMATERIAL') return used.attributes[0];
    return Object.fromEntries((used.attributes[2] as number[]).map(item => file.get(item).attributes).map(([part, , of]) => [part, file.get(of).attributes[0]]));
  };
  /** An occurrence with a body in parts, each made of the named material. */
  const inParts = (parts: Record<string, string | undefined>, inherits?: Record<string, string>): NodeOptions =>
    ({ children: Object.fromEntries(Object.keys(parts).map(part => [`Body.${part}`, `mesh-${part}`])), inherits });
  const meshes = (parts: Record<string, string | undefined>): IfcxNode[] => Object.entries(parts).map(([part, made], i) =>
    node(`mesh-${part}`, undefined, { inherits: made ? { material: made } : undefined, attributes: { 'usd::usdgeom::mesh': { ...TETRAHEDRON, points: TETRAHEDRON.points.map(([x, y, z]) => [x + 5 * i, y, z]) } } }));
  const partsModel = (parts: Record<string, string | undefined>, options: Options = {}): IfcxFile =>
    plant({ ...options, v1: inParts(parts, options.v1?.inherits), v2: inParts(parts), nodes: [...meshes(parts), steel, brass] });

  it('writes a shared material once, with its library entry, on the type that all occurrences have it from', async () => {
    const file = await exported(plant({ typeInherits: { material: 'steel' }, wall: { inherits: { material: 'steel' } }, nodes: [steel] }));
    expect(file.issues).toEqual([]);
    expect(file.of('IfcMaterial')).toHaveLength(1);
    expect(['T', 'V1', 'V2'].map(name => madeOf(file, name === 'T' ? 'IfcValveType' : 'IfcValve', name))).toEqual(['STEEL', undefined, undefined]);
    expect(madeOf(file, 'IfcWall', 'W')).toBe('STEEL');
    const [link] = file.of('IfcExternalReferenceRelationship');
    expect(file.get(link.attributes[2]).attributes.slice(0, 2)).toEqual(['https://example.org/steel', 'STEEL']);
  });

  it('writes the material of an occurrence that differs from its type, and reports the edge of the type', async () => {
    const file = await exported(plant({ typeInherits: { material: 'steel' }, v2: { inherits: { material: 'brass' } }, nodes: [steel, brass] }));
    expect([madeOf(file, 'IfcValveType', 'T'), madeOf(file, 'IfcValve', 'V1'), madeOf(file, 'IfcValve', 'V2')]).toEqual([undefined, 'STEEL', 'BRASS']);
    expect(messages(file, 'valveType')).toEqual([expect.stringMatching(/loss: Its material STEEL is not written/)]);
  });

  it('writes the parts of a body as constituents, and reports the material edges they replace', async () => {
    const file = await exported(partsModel({ seat: 'brass', shell: 'steel' }, { typeInherits: { material: 'steel' }, v1: { inherits: { material: 'brass' } } }));
    expect(madeOf(file, 'IfcValveType', 'T')).toEqual({ seat: 'BRASS', shell: 'STEEL' });
    expect(messages(file, 'v1')).toEqual([expect.stringMatching(/loss: Its material BRASS is not written, since its parts/)]);
    expect(messages(file, 'valveType')).toEqual([expect.stringMatching(/loss: Its material STEEL is not written/)]);
  });

  it('reports a part without a material beside others that have one', async () => {
    const file = await exported(partsModel({ seat: undefined, shell: 'steel' }));
    expect(madeOf(file, 'IfcValveType', 'T')).toEqual({ shell: 'STEEL' });
    expect(file.issues.map(({ message }) => message)).toContainEqual(expect.stringMatching(/seat names no material/));
  });

  it('gives a part that the file names no material for none, and not that of its element or type', async () => {
    // Only a solid with a material is in a part, so each has one of its own.
    const file = await exported(partsModel({ a: undefined, b: undefined }, { typeInherits: { material: 'steel' }, v1: { inherits: { material: 'brass' } } }));
    expect(file.of('IfcRelAssociatesMaterial')).toEqual([]);
    expect(messages(file, 'v1')).toEqual([expect.stringMatching(/loss: Its material BRASS is not written, since its parts/)]);
    expect(file.issues.map(({ message }) => message)).toEqual(expect.arrayContaining(['a', 'b'].map(part => expect.stringMatching(`^Body.${part} gets no material`))));
  });

  it('gives a body in one piece the material of its element unless its solids have their own', async () => {
    const made = async (...ops: object[]) => {
      const file = await exported(plant({ inputs: { made: { type: 'material' } }, representations: [{ identifier: 'Body', ops }], v1: { mesh: true, inherits: { material: 'steel' } }, nodes: [steel] }));
      return [madeOf(file, 'IfcValve', 'V1'), file.issues.map(({ message }) => message).filter(message => message.startsWith('Body'))];
    };
    expect(await made({ op: 'block' })).toEqual(['STEEL', []]);
    expect(await made({ op: 'block', material: { op: 'ref', args: ['made'] } })).toEqual([undefined, [expect.stringMatching(/^Body gets no material/)]]);
    expect(await made({ op: 'use', id: 'child' })).toEqual(['STEEL', [expect.stringMatching(/^Body may have the material of a child/)]]);
  });

  it('gives a body of the default material no other one when the file has no node for that default', async () => {
    const made = { type: 'material', default: { uri: 'https://example.org/materials/STONEWARE' } };
    const body = { identifier: 'Body', ops: [{ op: 'block', material: { op: 'ref', args: ['made'] } }] };
    const file = await exported(plant({ inputs: { made }, representations: [body], v1: { mesh: true, inherits: { material: 'steel' } }, nodes: [steel] }));
    expect(madeOf(file, 'IfcValve', 'V1')).toBeUndefined();
    expect(file.of('IfcRelAssociatesMaterial')).toEqual([]);
    expect(file.issues.map(({ message }) => message)).toEqual(expect.arrayContaining([expect.stringMatching(/^Body gets no material/), expect.stringMatching(/^Its material STEEL is not written/)]));
  });

  it('says that IFC has no name for a part of a window', async () => {
    const file = await exported(partsModel({ Glazing: 'steel', handle: 'brass' }, { className: 'IfcWindow' }));
    expect(file.issues.map(({ message }) => message).filter(message => message.includes('window or door'))).toEqual([expect.stringMatching(/part handle/)]);
  });

  it('names each material that nothing is made of, and one without a code', async () => {
    const file = await exported(plant({ wall: { inherits: { material: 'none' } }, nodes: [steel, material('none', undefined)] }));
    expect(file.of('IfcMaterial')).toEqual([]);
    expect(file.issues.map(({ path, effect }) => `${path} ${effect}`).sort()).toEqual(['none loss', 'steel loss', 'w loss']);
  });
});

describe('classification and library', () => {
  it('shares a system and an entry between types, and keeps two editions apart', async () => {
    const entry = { system: 'ETIM', version: '9', code: 'EC1', uri: 'https://example.org/EC1' };
    const file = await exported(plant({ type: { 'ifcxparam::classification': [entry, { ...entry, version: '10' }, entry, { code: 'no system' }] } }));
    expect(file.of('IfcClassification').map(({ attributes }) => attributes.slice(1, 4))).toEqual([['9', null, 'ETIM'], ['10', null, 'ETIM']]);
    expect(file.of('IfcClassificationReference').map(({ attributes }) => [...attributes.slice(0, 2), file.get(attributes[3] as number).attributes[1]])).toEqual([
      ['https://example.org/EC1', 'EC1', '9'], ['https://example.org/EC1', 'EC1', '10'],
    ]);
    expect(file.of('IfcRelAssociatesClassification')).toHaveLength(3);
    expect(messages(file, 'valveType')).toContainEqual('loss: Classification 3 names no system or no code');
  });

  it('refers to the pinned definition by id, digest and the address in the catalogue entry', async () => {
    const library = async (type?: Options['type']) => {
      const file = await exported(plant({ inputs: {}, type }));
      const [relation] = file.of('IfcRelAssociatesLibrary');
      expect(relation.attributes[4]).toEqual([file.named('IfcValveType', 'T').id]);
      return file.get(relation.attributes[5]).attributes.slice(0, 4);
    };
    expect(await library()).toEqual([null, 'example.org/thing@1.0.0', null, expect.stringMatching(/^sha256-[0-9a-f]{64}$/)]);
    expect((await library({ 'ifcxparam::catalog': { uri: 'https://example.org/p' } }))[0]).toBe('https://example.org/p');
  });
});

describe('an error in one entity', () => {
  const longMaterial = node('long', undefined, { attributes: { 'bsi::ifc::material': { code: LONG } } });
  const frame = { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] };
  const port = { domain: 'PIPE', flow: 'SOURCE', size: 1, frame };

  it.each<[string, Options, string[]]>([
    ['a port id', { ports: { [LONG]: port }, otherPorts: { p: port } }, ['v1 stringLength']],
    ['the material of an occurrence', { v1: { inherits: { material: 'long' } }, nodes: [longMaterial] }, ['v1 stringLength']],
    ['the material of a type', { typeInherits: { material: 'long' }, nodes: [longMaterial] }, ['valveType stringLength', 'v1 typeNotWritten', 'v2 typeNotWritten']],
    ['the material of a plain element', { wall: { inherits: { material: 'long' } }, nodes: [longMaterial] }, ['w stringLength']],
    ['an article number', { type: { 'ifcxparam::catalog': { articleNumber: LONG } } }, ['valveType stringLength', 'v1 typeNotWritten', 'v2 typeNotWritten']],
    ['an accessory', { type: { 'ifcxparam::catalog': { accessories: { [LONG]: {} } } } }, ['valveType stringLength', 'v1 typeNotWritten', 'v2 typeNotWritten']],
    ['a classification', { type: { 'ifcxparam::classification': [{ system: 'S', code: LONG }] } }, ['valveType stringLength', 'v1 typeNotWritten', 'v2 typeNotWritten']],
    ['the name of a property', { wall: { attributes: { [`org.example::prop::${LONG}`]: 1 } } }, ['w stringLength']],
  ])('drops what has %s that is too long, and writes the rest', async (_, options, expected) => {
    for (const schema of SCHEMAS) {
      const file = await exported(plant(options), schema);
      expect(dropped(file)).toEqual(expected);
      const gone = new Set(expected.map(entry => entry.split(' ')[0]));
      expect(names(file, 'IfcValve', 'IfcValveType', 'IfcWall')).toEqual([['v1', 'V1'], ['v2', 'V2'], ['valveType', 'T'], ['w', 'W']].filter(([path]) => !gone.has(path)).map(([, name]) => name));
      expect(file.content).not.toContain(LONG);
      expect(file.issues.filter(({ effect, message }) => effect === 'dropped' && !message)).toEqual([]);
    }
  });

  it('drops what a dropped element hosts, and gives the type what the rest have', async () => {
    const file = await exported(plant({
      v1: { inherits: { material: 'long' }, children: { Handle: 'handle' }, mesh: true }, typeInherits: { material: 'steel' },
      nodes: [longMaterial, node('steel', undefined, { attributes: { 'bsi::ifc::material': { code: 'STEEL' } } }), node('handle', 'IfcDiscreteAccessory', { transform: moved(1, 0, 0) })],
    }));
    expect(dropped(file)).toEqual(['v1 stringLength', 'handle notInProject']);
    expect(file.of('IfcRelDefinesByType').map(({ attributes }) => attributes[4])).toEqual([[file.named('IfcValve', 'V2').id]]);
    const typeRel = file.of('IfcRelAssociatesMaterial').filter(({ attributes }) => (attributes[4] as number[]).includes(file.named('IfcValveType', 'T').id));
    expect(typeRel).toHaveLength(1);
    expect(file.get(typeRel[0].attributes[5]).attributes[0]).toBe('STEEL');
    expect(messages(file, 'valveType')).toEqual([]);
  });

  it('recomputes a type material after its occurrences are dropped with their host', async () => {
    const copper = node('copper', undefined, { attributes: { 'bsi::ifc::material': { code: 'COPPER' } } });
    const ceramic = node('ceramic', undefined, { attributes: { 'bsi::ifc::material': { code: 'CERAMIC' } } });
    const hosted = (typeMaterial: string) => baked(model([
      node(PROJECT, 'IfcProject', { children: { Level: 'storey' } }),
      node('storey', 'IfcBuildingStorey', { children: { Host: 'host' } }),
      node('host', 'IfcWall', { mesh: true, inherits: { material: 'long' }, children: { V: 'v' } }),
      node('v', 'IfcValve', { mesh: true, inherits: { valveType: 'valveType', material: 'ceramic' } }),
      node('valveType', 'IfcValve', { inherits: { material: typeMaterial }, attributes: { 'bsi::ifc::prop::TypeName': 'T' } }),
      longMaterial, copper, ceramic,
    ]), { valveType: { id: 'example.org/thing', version: '1.0.0', inputs: {} } });

    const kept = await exported(hosted('copper'));
    expect(dropped(kept)).toEqual(['host stringLength', 'v notInProject']);
    const [rel] = kept.of('IfcRelAssociatesMaterial');
    expect(rel.attributes[4]).toEqual([kept.named('IfcValveType', 'T').id]);
    expect(kept.get(rel.attributes[5]).attributes[0]).toBe('COPPER');
    expect(messages(kept, 'valveType')).toEqual([]);

    const gone = await exported(hosted('long'));
    expect(dropped(gone)).toEqual(['host stringLength', 'v notInProject', 'valveType stringLength']);
    expect(gone.of('IfcValveType')).toEqual([]);
    expect(gone.content).not.toContain(LONG);
  });

  it('emits no loss reports for occurrences or types dropped during material checks', async () => {
    const file = await exported(plant({
      v1: { inherits: { material: 'long' }, attributes: { 'ifcxparam::ifc': { occurrence: { UnknownAttr: 'x' } } } },
      ports: { p: { ...port, system: 'MOBILENETWORK' } }, otherPorts: { p: port },
      nodes: [longMaterial],
    }));
    expect(dropped(file)).toEqual(['v1 stringLength']);
    expect(file.issues.filter(({ path }) => path === 'v1').map(({ effect }) => effect)).toEqual(['dropped']);

    const badType = await exported(plant({
      inputs: { size: { type: 'length', ifcProperty: { set: 'Pset_ValveTypeCommon', name: 'Size' } } },
      type: { [input('size')]: 0 },
      typeInherits: { material: 'long' },
      v1: { attributes: { 'ifcxparam::ifc': { occurrence: { UnknownAttr: 'x' } } } },
      nodes: [longMaterial],
    }));
    expect(dropped(badType)).toEqual(['valveType stringLength', 'v1 typeNotWritten', 'v2 typeNotWritten']);
    for (const path of ['valveType', 'v1', 'v2']) {
      expect(badType.issues.filter(issue => issue.path === path).map(({ effect }) => effect)).toEqual(['dropped']);
    }
  });
});
