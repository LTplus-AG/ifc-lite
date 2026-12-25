/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14805: an IFCX file puts the model where its source puts it. The proof is the position of points: with the formula of
 * IFC over the source's own values, and with the same formula over the file read back with our reader.
 */

import { describe, expect, it } from 'vitest';
import type { GeometryResult } from '@ifc-lite/geometry';
import { ATTR } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, extractGeoreferencingOnDemand, IfcParser, parseIfcx, type IfcDataStore, type MapConversion } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

const IN_METRES = { m: 1, mm: 0.001, ft: 0.3048, usft: 1200 / 3937 } as const;
type Unit = keyof typeof IN_METRES;
const UNIT_REF: Record<Unit, string> = { m: '#30', mm: '#31', ft: '#32', usft: '#33' };

interface Spec { unit?: Unit; crs?: string; operation?: string; schema?: string; more?: string }
const CRS = (mapUnit: string, name = "'EPSG:2056'") => `IFCPROJECTEDCRS(${name},$,$,$,$,$,${mapUnit})`;
const CONVERSION = 'IFCMAPCONVERSION(#20,#40,2600000.,1200000.,450.,$,$,$)';

const step = ({ unit = 'm', crs = CRS('#30'), operation = CONVERSION, schema = 'IFC4', more = '' }: Spec): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,(#20),#29);
#2=IFCSITE('0Site00000000000000002',$,'Site',$,$,$,$,$,$,(47,22,0),(8,32,0),400.,$,$);
#3=IFCRELAGGREGATES('0Rel000000000000000003',$,$,$,#1,(#2));
#4=IFCWALL('0Wall00000000000000004',$,'Wall',$,$,$,$,$,$);
#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000005',$,$,$,(#4),#2);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#22,$);
#21=IFCCARTESIANPOINT((0.,0.,0.));
#22=IFCAXIS2PLACEMENT3D(#21,$,$);
#29=IFCUNITASSIGNMENT((${UNIT_REF[unit]}));
#30=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#32=IFCCONVERSIONBASEDUNIT(#34,.LENGTHUNIT.,'FOOT',#35);
#33=IFCCONVERSIONBASEDUNIT(#34,.LENGTHUNIT.,'US SURVEY FOOT',#36);
#34=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#35=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#30);
#36=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${1200 / 3937}),#30);
${crs ? `#40=${crs};` : ''}
${operation ? `#41=${operation};` : ''}
${more}
ENDSEC;
END-ISO-10303-21;`;

const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const load = (spec: Spec): Promise<IfcDataStore> => new IfcParser().parseColumnar(bytesOf(step(spec)), { disableWorkerScan: true });

type Point = readonly [number, number, number];
/** The map coordinates of a point: Scale, rotation, then the offsets, as IfcMapConversion says. */
function onMap([x, y, z]: Point, map: Pick<MapConversion, 'eastings' | 'northings' | 'orthogonalHeight' | 'xAxisAbscissa' | 'xAxisOrdinate' | 'scale'>): Point {
  const { xAxisAbscissa: a = 1, xAxisOrdinate: o = 0, scale = 1 } = map;
  const [cos, sin] = [a / Math.hypot(a, o), o / Math.hypot(a, o)];
  return [scale * (x * cos - y * sin) + map.eastings, scale * (x * sin + y * cos) + map.northings, scale * z + map.orthogonalHeight];
}
const times = (point: Point, factor: number): Point => [point[0] * factor, point[1] * factor, point[2] * factor];

/** Points of the model in metres; the wall has them in the exported file. */
const POINTS: readonly Point[] = [[0, 0, 0], [12.5, 3.25, 2.875], [-840.125, 1290.5, 31], [4000.75, -2500.5, -12.25]];

/** The viewer's mesh of the points: Y up, and in a render frame shifted by `shift`. */
function geometry(shift: Point = [0, 0, 0]): GeometryResult {
  const positions = POINTS.flatMap(([x, y, z]) => [x - shift[0], z - shift[2], -(y - shift[1])]);
  const zero = { x: 0, y: 0, z: 0 }, bounds = { min: zero, max: zero };
  return {
    meshes: [{ expressId: 4, positions: new Float32Array(positions), indices: new Uint32Array([0, 1, 2, 1, 2, 3]), normals: new Float32Array(12), color: [1, 1, 1, 1] }],
    totalTriangles: 2, totalVertices: 4,
    coordinateInfo: { originShift: { x: shift[0], y: shift[2], z: -shift[1] }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: true },
  } as unknown as GeometryResult;
}

function write(store: IfcDataStore, options: Ifc5ExportOptions = {}, view?: MutablePropertyView, meshes?: GeometryResult) {
  const { content, stats } = new Ifc5Exporter(store, meshes, view).export(options);
  return { content, leftOut: stats.georeferencingLeftOut };
}
/** What our reader makes of the file. It throws on a value it refuses. */
const read = async (content: string) => buildIfcxDataStore(await parseIfcx(bytesOf(content)), bytesOf(content)).georeferencing ?? undefined;

/** IFC2X3, whose georeferencing is in property sets of the site. */
const PROPERTY_SETS: Spec = { schema: 'IFC2X3', unit: 'mm', crs: '', operation: '', more: `#50=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600123456.),$);
#51=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200654321.),$);
#52=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(451250.),$);
#53=IFCPROPERTYSET('0Pset00000000000000053',$,'ePset_MapConversion',$,(#50,#51,#52));
#54=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000054',$,$,$,(#2),#53);
#55=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#56=IFCPROPERTYSET('0Pset00000000000000056',$,'ePset_ProjectedCRS',$,(#55));
#57=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000057',$,$,$,(#2),#56);` };

interface Case extends Spec { name: string; map: Parameters<typeof onMap>[1]; mapUnit: Unit; pointsIn: Unit; expectScale: number }
const turned = { xAxisAbscissa: Math.cos(0.4), xAxisOrdinate: Math.sin(0.4) };
const conversion = (map: Case['map'], type = 'IFCMAPCONVERSION', factors = ''): string =>
  `${type}(#20,#40,${[map.eastings, map.northings, map.orthogonalHeight, map.xAxisAbscissa, map.xAxisOrdinate, map.scale]
    .map((value) => (value === undefined ? '$' : Number.isInteger(value) ? `${value}.` : value)).join(',')}${factors})`;
const swiss = { eastings: 2600123.456, northings: 1200654.321, orthogonalHeight: 451.25 };
const CASES: Case[] = [
  { name: 'metres', unit: 'm', pointsIn: 'm', mapUnit: 'm', map: { ...swiss, ...turned, scale: 1 }, expectScale: 1 },
  { name: 'millimetres on a metre map', unit: 'mm', pointsIn: 'mm', mapUnit: 'm', map: { ...swiss, ...turned, scale: 0.001 }, expectScale: 1 },
  { name: 'millimetres on a metre map with a grid scale', unit: 'mm', pointsIn: 'mm', mapUnit: 'm', map: { ...swiss, ...turned, scale: 0.0009996 }, expectScale: 0.9996 },
  { name: 'metres with a grid scale', unit: 'm', pointsIn: 'm', mapUnit: 'm', map: { ...swiss, ...turned, scale: 1.00012 }, expectScale: 1.00012 },
  { name: 'millimetres on a millimetre map', unit: 'mm', pointsIn: 'mm', mapUnit: 'mm', map: { eastings: 2600123456, northings: 1200654321, orthogonalHeight: 451250, ...turned, scale: 1 }, expectScale: 1 },
  { name: 'feet on a foot map', unit: 'ft', pointsIn: 'ft', mapUnit: 'ft', map: { eastings: 1640419.947, northings: 4593175.853, orthogonalHeight: 1480.5, ...turned, scale: 1 }, expectScale: 1 },
  { name: 'feet on a metre map', unit: 'ft', pointsIn: 'ft', mapUnit: 'm', map: { ...swiss, ...turned, scale: 0.3048 }, expectScale: 1 },
  { name: 'metres on a US survey foot map', unit: 'm', pointsIn: 'm', mapUnit: 'usft', map: { eastings: 1640416.667, northings: 4593175.123, orthogonalHeight: 1480.5, ...turned, scale: 3937 / 1200 }, expectScale: 1 },
  // As the viewer reads them: an unset Scale beside different units is no factor, and without a map unit the offsets are metres.
  { name: 'millimetres on a metre map without a Scale', unit: 'mm', pointsIn: 'm', mapUnit: 'm', map: { ...swiss, ...turned }, expectScale: 1 },
  { name: 'millimetres without a map unit', unit: 'mm', crs: CRS('$'), pointsIn: 'mm', mapUnit: 'm', map: { ...swiss, ...turned, scale: 0.001 }, expectScale: 1 },
  { name: 'a scaled conversion with equal factors', schema: 'IFC4X3', unit: 'mm', pointsIn: 'm', mapUnit: 'm', map: { ...swiss, ...turned, scale: 1.0002 },
    operation: conversion({ ...swiss, ...turned, scale: 0.0010002 }, 'IFCMAPCONVERSIONSCALED', ',1.,1.,1.'), expectScale: 1.0002 },
  { name: 'a pure translation', schema: 'IFC4X3', unit: 'm', pointsIn: 'm', mapUnit: 'm', map: { ...swiss },
    operation: `IFCRIGIDOPERATION(#20,#40,IFCLENGTHMEASURE(${swiss.eastings}),IFCLENGTHMEASURE(${swiss.northings}),${swiss.orthogonalHeight})`, expectScale: 1 },
];

describe('an IFCX file keeps the place of the model on the map (#14805)', () => {
  it.each(CASES)('$name', async ({ map, mapUnit, pointsIn, expectScale, ...spec }) => {
    const store = await load({ crs: CRS(UNIT_REF[mapUnit]), operation: conversion(map), ...spec });
    const { content, leftOut } = write(store, {}, undefined, geometry());
    expect(leftOut).toEqual([]);
    const file = await read(content);
    expect(file?.projectedCRS).toMatchObject({ name: 'EPSG:2056', mapUnitScale: 1 });
    expect(Math.abs(file!.mapConversion!.scale! / expectScale - 1)).toBeLessThan(1e-12);
    for (const point of POINTS) {
      const source = times(onMap(times(point, 1 / IN_METRES[pointsIn]), map), IN_METRES[mapUnit]);
      const target = onMap(point, file!.mapConversion!);
      for (const axis of [0, 1, 2]) expect(Math.abs(target[axis] - source[axis])).toBeLessThan(1e-5);
    }
  });

  it('counts the shift of the render frame once', async () => {
    const store = await load({});
    const [near, far] = [geometry(), geometry([4000, -2000, 8])].map((meshes) => JSON.parse(write(store, {}, undefined, meshes).content));
    const points = (file: { data: Array<{ attributes?: Record<string, unknown> }> }) =>
      file.data.flatMap(({ attributes }) => (attributes?.[ATTR.MESH] as { points: number[][] } | undefined)?.points ?? []);
    points(far).forEach((point, i) => point.forEach((value, axis) => expect(Math.abs(value - POINTS[i][axis])).toBeLessThan(1e-3)));
    expect(points(far)).toHaveLength(points(near).length);
    expect((await read(JSON.stringify(far)))?.mapConversion).toEqual((await read(JSON.stringify(near)))?.mapConversion);
    expect((await read(JSON.stringify(far)))?.mapConversion).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: 450 });
  });

  it('reads the offsets of IFC2X3 property sets in the project unit', async () => {
    const { content } = write(await load(PROPERTY_SETS));
    const map = (await read(content))!.mapConversion!;
    expect(map.eastings).toBeCloseTo(2600123.456, 6);
    expect(map.northings).toBeCloseTo(1200654.321, 6);
    expect(map.orthogonalHeight).toBeCloseTo(451.25, 6);
    expect(map.scale).toBeCloseTo(1, 12);
  });
});

describe('a rotation of which only one value is stated (#14849)', () => {
  it.each([{ xAxisAbscissa: -1 }, { xAxisAbscissa: 0.6 }, { xAxisOrdinate: 1 }])('%j is no rotation, and an edit of the other value completes it', async (axis) => {
    const store = await load({ operation: conversion({ ...swiss, ...axis }) });
    expect((await read(write(store).content))?.mapConversion).toMatchObject({ ...swiss, xAxisAbscissa: 1, xAxisOrdinate: 0 });
    const other = axis.xAxisOrdinate === undefined ? { xAxisOrdinate: 0.8 } : { xAxisAbscissa: 0 };
    const map = (await read(write(store, { georefMutations: { mapConversion: other } }).content))!.mapConversion!;
    const stated = { xAxisAbscissa: 0, xAxisOrdinate: 0, ...axis, ...other };
    expect(Math.atan2(map.xAxisOrdinate!, map.xAxisAbscissa!)).toBeCloseTo(Math.atan2(stated.xAxisOrdinate, stated.xAxisAbscissa), 12);
  });
});

describe('edits are merged over the source (#14805)', () => {
  const georefMutations = { projectedCRS: { name: 'EPSG:25832' }, mapConversion: { eastings: 500000 } };
  it('writes the edited values beside the ones of the source', async () => {
    const file = await read(write(await load({}), { georefMutations }).content);
    expect(file?.projectedCRS?.name).toBe('EPSG:25832');
    expect(file?.mapConversion).toMatchObject({ eastings: 500000, northings: 1200000, orthogonalHeight: 450 });
  });
  it('writes the source alone when edits are not to be applied', async () => {
    const file = await read(write(await load({}), { georefMutations, applyMutations: false }).content);
    expect(file?.projectedCRS?.name).toBe('EPSG:2056');
    expect(file?.mapConversion?.eastings).toBe(2600000);
  });
  it('converts from an edited map unit', async () => {
    const edits = { projectedCRS: { mapUnit: 'MILLIMETRE' }, mapConversion: { eastings: 2600000123, northings: 1200000000, orthogonalHeight: 450000, scale: 1000 } };
    const file = await read(write(await load({}), { georefMutations: edits }).content);
    expect(file?.mapConversion).toMatchObject({ scale: 1, orthogonalHeight: 450 });
    expect(file?.mapConversion?.eastings).toBeCloseTo(2600000.123, 6);
  });
  it('makes a complete georeferencing where the source has none', async () => {
    const mapConversion = { eastings: 1, northings: 2, orthogonalHeight: 3 };
    const store = await load({ crs: '', operation: '' });
    expect(write(store).leftOut).toEqual([]);
    const file = await read(write(store, { georefMutations: { projectedCRS: { name: 'EPSG:2056' }, mapConversion } }).content);
    expect(file?.mapConversion).toMatchObject({ ...mapConversion, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 });
  });
  it('fills in no coordinate that only the position of the site has', async () => {
    const store = await load({ crs: '', operation: '' });
    const { content, leftOut } = write(store, { georefMutations: { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1, northings: 2 } } });
    expect(await read(content)).toBeUndefined();
    expect(leftOut).toEqual([{ reason: 'incomplete', attributes: ['OrthogonalHeight'] }]);
  });
  it('reports an edited attribute the format has no place for, and only an edited one', async () => {
    const store = await load({ crs: "IFCPROJECTEDCRS('EPSG:2056','Swiss','CH1903+','LN02','CH1903+ / LV95',$,#30)" });
    expect(write(store).leftOut).toEqual([]);
    const { content, leftOut } = write(store, { georefMutations: { projectedCRS: { description: 'Swiss', verticalDatum: 'EPSG:5729' } } });
    expect(leftOut).toEqual([{ reason: 'notCarried', attributes: ['VerticalDatum'] }]);
    expect((await read(content))?.projectedCRS?.name).toBe('EPSG:2056');
  });
});

const GEOGRAPHIC: Spec = { schema: 'IFC4X3', crs: "IFCGEOGRAPHICCRS('EPSG:4326',$,$,$,$,$)", operation: 'IFCRIGIDOPERATION(#20,#40,IFCPLANEANGLEMEASURE(8.5),IFCPLANEANGLEMEASURE(47.3),400.)' };

describe('what the format cannot hold is left out and named (#14805)', () => {
  const swissCrs = CRS('#30');
  const CASES: Array<[name: string, spec: Spec, edits: Ifc5ExportOptions['georefMutations'], leftOut: object]> = [
    ['no EPSG code', { crs: CRS('#30', "'LV95'") }, undefined, { reason: 'epsgCode', attributes: ['Name'], value: 'LV95' }],
    ['two EPSG codes', { crs: CRS('#30', "'EPSG:2056+EPSG:5728'") }, undefined, { reason: 'epsgCode', attributes: ['Name'], value: 'EPSG:2056+EPSG:5728' }],
    ['a compound code', { crs: CRS('#30', "'EPSG:2056+5728'") }, undefined, { reason: 'epsgCode', attributes: ['Name'], value: 'EPSG:2056+5728' }],
    ['a compound code with spaces', {}, { projectedCRS: { name: 'EPSG:2056 + 5728' } }, { reason: 'epsgCode', attributes: ['Name'], value: 'EPSG:2056 + 5728' }],
    ['a second code after a slash', {}, { projectedCRS: { name: 'EPSG:2056/5728' } }, { reason: 'epsgCode', attributes: ['Name'], value: 'EPSG:2056/5728' }],
    ['a height system behind the code', {}, { projectedCRS: { name: 'EPSG:2056+LN02' } }, { reason: 'epsgCode', attributes: ['Name'], value: 'EPSG:2056+LN02' }],
    ['a version before the code', {}, { projectedCRS: { name: 'urn:ogc:def:crs:EPSG:9.8.15:2056' } }, { reason: 'epsgCode', attributes: ['Name'], value: 'urn:ogc:def:crs:EPSG:9.8.15:2056' }],
    ['a cleared name', {}, { projectedCRS: { name: '' } }, { reason: 'epsgCode', attributes: ['Name'], value: '' }],
    ['no conversion', { operation: '' }, undefined, { reason: 'incomplete', attributes: ['IfcMapConversion'] }],
    ['unset coordinates', { operation: 'IFCMAPCONVERSION(#20,#40,$,1200000.,$,$,$,$)' }, undefined, { reason: 'incomplete', attributes: ['Eastings', 'OrthogonalHeight'] }],
    ['a map unit no one knows', {}, { projectedCRS: { mapUnit: 'CUBIT' } }, { reason: 'mapUnit', attributes: ['MapUnit'], value: 'CUBIT' }],
    ['a map unit the parser cannot read', { crs: CRS('#60'), more: "#60=IFCCONTEXTDEPENDENTUNIT(#34,.LENGTHUNIT.,'CUBIT');" }, undefined, { reason: 'mapUnit', attributes: ['MapUnit'] }],
    ['different factors', { schema: 'IFC4X3', operation: 'IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,1.,1.,2.)' }, undefined, { reason: 'factors', attributes: ['FactorX', 'FactorY', 'FactorZ'] }],
    ['a factor of zero', { schema: 'IFC4X3', operation: 'IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,0.,1.,1.)' }, undefined, { reason: 'invalid', attributes: ['FactorX'] }],
    ['a factor of zero in the property sets', { ...PROPERTY_SETS, more: PROPERTY_SETS.more!.replace('(#50,#51,#52)', '(#50,#51,#52,#58)').concat("\n#58=IFCPROPERTYSINGLEVALUE('FactorZ',$,IFCREAL(0.),$);") }, undefined, { reason: 'invalid', attributes: ['FactorZ'] }],
    ['an edited factor of zero', { schema: 'IFC4X3', operation: 'IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,1.,1.,1.)' }, { mapConversion: { factorY: 0 } }, { reason: 'invalid', attributes: ['FactorY'] }],
    ['a Scale of zero', {}, { mapConversion: { scale: 0 } }, { reason: 'invalid', attributes: ['Scale'] }],
    ['a negative Scale', {}, { mapConversion: { scale: -1 } }, { reason: 'invalid', attributes: ['Scale'] }],
    ['a zero axis', {}, { mapConversion: { xAxisAbscissa: 0, xAxisOrdinate: 0 } }, { reason: 'invalid', attributes: ['XAxisAbscissa', 'XAxisOrdinate'] }],
    ['a value that is no number', {}, { mapConversion: { eastings: Number.NaN } }, { reason: 'invalid', attributes: ['Eastings'] }],
    ['a geographic system', GEOGRAPHIC, undefined, { reason: 'geographic', attributes: ['Name'], value: 'EPSG:4326' }],
    ['a geographic system under another name', GEOGRAPHIC, { projectedCRS: { name: 'EPSG:2056' } }, { reason: 'geographic', attributes: ['Eastings', 'Northings', 'OrthogonalHeight'] }],
    ['a geographic system with one projected coordinate', GEOGRAPHIC, { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, orthogonalHeight: 450 } }, { reason: 'geographic', attributes: ['Northings'] }],
    ['a geographic system whose height has a unit of its own', GEOGRAPHIC, { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000 } }, { reason: 'geographic', attributes: ['OrthogonalHeight'] }],
    ['a geographic system with projected coordinates', GEOGRAPHIC, { mapConversion: { eastings: 2600000, northings: 1200000 } }, { reason: 'geographic', attributes: ['Name'], value: 'EPSG:4326' }],
  ];
  it.each(CASES)('%s', async (_name, spec, georefMutations, leftOut) => {
    const written = write(await load({ crs: swissCrs, ...spec }), { georefMutations });
    expect(written.leftOut).toEqual([leftOut]);
    expect(await read(written.content)).toBeUndefined();
    expect(written.content).not.toContain('ifclite::georeference');
  });

  it.each([
    ['an attribute', (view: MutablePropertyView) => { view.setAttribute(41, 'Eastings', '5'); }],
    ['a deletion', (view: MutablePropertyView) => { view.deleteEntity(41); }],
    ['a map unit', (view: MutablePropertyView) => { view.setPositionalAttribute(40, 6, '#31'); }],
    ['a new record', (view: MutablePropertyView) => { view.createEntity('IFCMAPCONVERSION', ['#20', '#40', 1, 2, 3, null, null, null]); }],
  ])('names a record of the georeferencing that was edited itself: %s', async (_name, edit) => {
    const store = await load({});
    const view = new MutablePropertyView(store.properties, 'm');
    view.setExpressIdWatermark(100);
    edit(view);
    const written = write(store, {}, view);
    expect(written.leftOut).toEqual([{ reason: 'recordEdits', attributes: [] }]);
    expect(await read(written.content)).toBeUndefined();
    expect((await read(write(store, { applyMutations: false }, view).content))?.mapConversion?.eastings).toBe(2600000);
  });

  it.each([
    ['a value of the session', (view: MutablePropertyView) => { view.setProperty(2, 'ePset_MapConversion', 'Eastings', 5); }, true],
    ['the record of a value', (view: MutablePropertyView) => { view.setPositionalAttribute(50, 2, 5); }, true],
    ['another property', (view: MutablePropertyView) => { view.setProperty(2, 'Pset_SiteCommon', 'Reference', 'x'); }, false],
  ])('names an edit of the property sets of IFC2X3: %s', async (_name, edit, named) => {
    const store = await load(PROPERTY_SETS);
    const view = new MutablePropertyView(store.properties, 'm');
    edit(view);
    expect(write(store, {}, view).leftOut).toEqual(named ? [{ reason: 'recordEdits', attributes: [] }] : []);
  });

  it('finds the code in a name that says more', async () => {
    const store = await load({ crs: CRS('#30', "'CH1903+ / LV95 (epsg:2056)'") });
    expect((await read(write(store).content))?.projectedCRS?.name).toBe('EPSG:2056');
  });

  it.each(["'EPSG:2056 (CH1903+)'", "'CH1903+ / LV95+LN02 (EPSG:2056)'", "'urn:ogc:def:crs:EPSG::2056'"])('finds the code in %s', async (name) => {
    expect((await read(write(await load({ crs: CRS('#30', name) })).content))?.projectedCRS?.name).toBe('EPSG:2056');
  });

  it.each([
    ['its position were edited', GEOGRAPHIC, 450],
    ['its coordinates were edited, at height 0 in any unit', { ...GEOGRAPHIC, operation: GEOGRAPHIC.operation!.replace('400.', '0.') }, undefined],
  ])('writes a geographic source once its name and %s', async (_name, spec, orthogonalHeight) => {
    const georefMutations = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight } };
    const { content, leftOut } = write(await load(spec), { georefMutations });
    expect(leftOut).toEqual([]);
    expect((await read(content))?.mapConversion).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: orthogonalHeight ?? 0 });
  });

  it('writes a renamed geographic source when the old height number is explicitly confirmed (#15192)', async () => {
    const store = await load(GEOGRAPHIC);
    const base = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 400 } };
    expect(write(store, { georefMutations: base }).leftOut).toEqual([{ reason: 'geographic', attributes: ['OrthogonalHeight'] }]);
    const confirmed = write(store, { georefMutations: { ...base, explicitMapConversion: ['orthogonalHeight'] } });
    expect(confirmed.leftOut).toEqual([]);
    expect((await read(confirmed.content))?.mapConversion).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: 400 });
  });

  it('writes a factor of zero that was edited to 1', async () => {
    const store = await load({ schema: 'IFC4X3', operation: 'IFCMAPCONVERSIONSCALED(#20,#40,1.,2.,3.,1.,0.,1.,0.,1.,1.)' });
    expect(extractGeoreferencingOnDemand(store)?.mapConversion?.factorX).toBeUndefined(); // the viewer places it as before
    const { content, leftOut } = write(store, { georefMutations: { mapConversion: { factorX: 1 } } });
    expect(leftOut).toEqual([]);
    expect((await read(content))?.mapConversion?.scale).toBe(1);
  });

  it('writes nothing about the position of the site, which is no map conversion', async () => {
    const store = await load({ crs: '', operation: '' });
    expect(extractGeoreferencingOnDemand(store)?.source).toBe('siteLocation');
    expect(write(store).leftOut).toEqual([]);
    expect(await read(write(store).content)).toBeUndefined();
  });

  it.each([
    ['mapConversion', 'IfcMapConversion'],
    ['projectedCRS', 'IfcProjectedCRS'],
  ] as const)('does not resurrect %s from sourceGeoreferencing when a room snapshot omits it (#14805)', async (omitted, expectedAttr) => {
    const store = await load({});
    const source = extractGeoreferencingOnDemand(store)!;
    store.sourceGeoreferencing = source;
    store.georeferencing = omitted === 'mapConversion'
      ? { hasGeoreference: true, projectedCRS: { ...source.projectedCRS!, id: 0 } }
      : { hasGeoreference: true, mapConversion: { ...source.mapConversion!, id: 0, sourceCRS: 0, targetCRS: 0 } };

    // Full export: must not fill the omitted component from sourceGeoreferencing.
    const full = write(store);
    expect(await read(full.content)).toBeUndefined();
    expect(full.leftOut).toEqual([{ reason: 'incomplete', attributes: [expectedAttr] }]);

    // Changes-only export: clears the source georeference with null and reports the missing component.
    const delta = write(store, { changesOnly: true, isolatedEntityIds: new Set() });
    const parsedDelta = JSON.parse(delta.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    expect(parsedDelta.data.some(({ attributes }) => attributes?.['ifclite::georeference::v1'] === null)).toBe(true);
    expect(delta.leftOut).toEqual([{ reason: 'incomplete', attributes: [expectedAttr] }]);

    // applyMutations: false still exports what the file itself states.
    const sourceOnly = write(store, { applyMutations: false });
    expect((await read(sourceOnly.content))?.mapConversion?.eastings).toBe(2600000);
    expect(sourceOnly.leftOut).toEqual([]);
  });

  it('refuses retained geographic coordinates when a room omits projectedCRS without restoring it (#14805)', async () => {
    const store = await load(GEOGRAPHIC);
    const source = extractGeoreferencingOnDemand(store)!;
    store.sourceGeoreferencing = source;
    store.georeferencing = { hasGeoreference: true, mapConversion: { ...source.mapConversion!, id: 0, sourceCRS: 0, targetCRS: 0 } };

    // Without edits, the omitted CRS stays absent (not restored).
    const untouched = write(store);
    expect(await read(untouched.content)).toBeUndefined();
    expect(untouched.leftOut).toEqual([{ reason: 'incomplete', attributes: ['IfcProjectedCRS'] }]);

    // Name-only edit must not export retained degree coordinates (8.5, 47.3, 400) as metres (full & changes-only).
    for (const changesOnly of [false, true]) {
      const nameOnly = write(store, { georefMutations: { projectedCRS: { name: 'EPSG:2056' } }, ...(changesOnly ? { changesOnly, isolatedEntityIds: new Set() } : {}) });
      expect(await read(nameOnly.content)).toBeUndefined();
      expect(nameOnly.leftOut).toEqual([{ reason: 'geographic', attributes: ['Eastings', 'Northings', 'OrthogonalHeight'] }]);
      if (changesOnly) {
        const data = (JSON.parse(nameOnly.content) as { data: Array<{ attributes?: Record<string, unknown> }> }).data;
        expect(data.some(({ attributes }) => attributes?.['ifclite::georeference::v1'] === null)).toBe(true);
      }
    }

    // Partial coordinate edit (Eastings only) still refuses remaining degree Northings and stale height.
    const partial = write(store, { georefMutations: { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000 } } });
    expect(await read(partial.content)).toBeUndefined();
    expect(partial.leftOut).toEqual([{ reason: 'geographic', attributes: ['Northings', 'OrthogonalHeight'] }]);

    // Complete projected coordinates alongside Name succeed.
    const complete = write(store, {
      georefMutations: {
        projectedCRS: { name: 'EPSG:2056' },
        mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 450 },
      },
    });
    expect(complete.leftOut).toEqual([]);
    expect((await read(complete.content))?.mapConversion).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: 450 });

    // Zero-height control: height 0 is 0 in any unit, so Name + Eastings + Northings suffice.
    const zeroStore = await load({ ...GEOGRAPHIC, operation: GEOGRAPHIC.operation!.replace('400.', '0.') });
    const zeroSource = extractGeoreferencingOnDemand(zeroStore)!;
    zeroStore.sourceGeoreferencing = zeroSource;
    zeroStore.georeferencing = { hasGeoreference: true, mapConversion: { ...zeroSource.mapConversion!, id: 0, sourceCRS: 0, targetCRS: 0 } };
    const zeroHeight = write(zeroStore, {
      georefMutations: { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2600000, northings: 1200000 } },
    });
    expect(zeroHeight.leftOut).toEqual([]);
    expect((await read(zeroHeight.content))?.mapConversion).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: 0 });
  });
});
