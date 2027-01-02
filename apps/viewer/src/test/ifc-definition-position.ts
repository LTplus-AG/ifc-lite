/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a product's origin lands on the map by the IFC definition, worked out from the STEP text alone. It shares no
 * code with our reader or exporter, so a mistake both make cannot hide here (#14602). It reads only what the
 * georeference fixtures use: one conversion, SI or conversion-based length units, IfcLocalPlacement with IfcAxis2Placement3D.
 * {@link propertySetPosition} is the same for a reader that knows only the `ePSet_` property sets.
 */

type Point = [number, number, number];

function records(text: string): Map<string, { type: string; args: string[] }> {
  const out = new Map<string, { type: string; args: string[] }>();
  for (const [, id, type, body] of text.matchAll(/^(#\d+)\s*=\s*(\w+)\s*\((.*)\)\s*;\s*$/gm)) {
    const args = [''];
    let depth = 0, quoted = false;
    for (const char of body) {
      if (char === "'") quoted = !quoted;
      if (!quoted && char === '(') depth++;
      if (!quoted && char === ')') depth--;
      if (!quoted && depth === 0 && char === ',') args.push('');
      else args[args.length - 1] += char;
    }
    out.set(id, { type, args: args.map((arg) => arg.trim()) });
  }
  return out;
}

const PREFIX: Record<string, number> = { $: 1, '.MILLI.': 1e-3, '.CENTI.': 1e-2, '.DECI.': 1e-1, '.KILO.': 1e3, '.DECA.': 1e1, '.HECTO.': 1e2, '.MICRO.': 1e-6 };
const unit = (v: Point): Point => { const n = Math.hypot(...v); return [v[0] / n, v[1] / n, v[2] / n]; };
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The Scale of the file's one map conversion as the text spells it: `0.001`, `1.`, `$`. */
export function rawMapConversionScale(text: string): string {
  const found = [...records(text).values()].filter((record) => /^IFCMAPCONVERSION(SCALED)?$/.test(record.type));
  if (found.length !== 1) throw new Error(`expected one map conversion, found ${found.length}`);
  return found[0].args[7];
}

/** Eastings, Northings and height in metres of the origin of the first `productType` record. */
export function ifcDefinitionPosition(text: string, productType = 'IFCBUILDINGELEMENTPROXY'): Point {
  const { get, only, metres, project, point } = productOrigin(text, productType);
  const conversion = only(['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED']);
  const [, crs, eastings, northings, height, abscissa, ordinate, scale, ...factors] = conversion.args;
  const mapUnit = get(crs).args[6];
  const number = (arg: string | undefined) => arg === undefined || arg === '$' ? undefined : Number(arg);
  return onTheMap(point, {
    offsets: [Number(eastings), Number(northings), Number(height)], abscissa: number(abscissa), ordinate: number(ordinate),
    scale: number(scale), factors: factors.map(Number),
  }, mapUnit === '$' ? project : metres(mapUnit)); // absent MapUnit: the project unit
}

/** Metres per unit of the `MapUnit` labels the fixtures use, stated here on purpose instead of read from our table. */
const LABELS: Record<string, number> = {
  METRE: 1, MILLIMETRE: 0.001, KILOMETRE: 1000, FOOT: 0.3048, INCH: 0.0254, 'US SURVEY FOOT': 1200 / 3937, "CLARKE''S LINK": 0.201166195164,
};

/** The property values of the file's `ePSet_` sets, by property name, as the text spells them. */
export function propertySetValues(text: string): Map<string, string> {
  const all = records(text), out = new Map<string, string>();
  for (const { type, args } of all.values()) {
    if (type !== 'IFCPROPERTYSET' || !/^'ePSet_(MapConversion(Scaled)?|ProjectedCRS)'$/i.test(args[2])) continue;
    for (const id of args[4].replace(/[()]/g, '').split(',')) {
      const [name, , value] = all.get(id)!.args;
      if (value !== '$') out.set(name.slice(1, -1), /^\w+\((.*)\)$/.exec(value)![1].replace(/^'|'$/g, ''));
    }
  }
  return out;
}

/** {@link ifcDefinitionPosition} for a reader that takes the georeference from the property sets, not the records. */
export function propertySetPosition(text: string, productType = 'IFCBUILDINGELEMENTPROXY'): Point {
  const { project, point } = productOrigin(text, productType), values = propertySetValues(text);
  const number = (name: string) => values.has(name) ? Number(values.get(name)) : undefined;
  const label = values.get('MapUnit');
  if (label !== undefined && LABELS[label] === undefined) throw new Error(`no metres for the MapUnit label ${label}`);
  return onTheMap(point, {
    offsets: [number('Eastings') ?? 0, number('Northings') ?? 0, number('OrthogonalHeight') ?? 0],
    abscissa: number('XAxisAbscissa'), ordinate: number('XAxisOrdinate'), scale: number('Scale'),
    factors: values.has('FactorX') ? ['FactorX', 'FactorY', 'FactorZ'].map((name) => Number(values.get(name))) : [],
  }, label === undefined ? project : LABELS[label]);
}

interface Conversion { offsets: Point; abscissa?: number; ordinate?: number; scale?: number; factors: number[] }

function onTheMap(point: Point, { offsets, abscissa, ordinate, scale = 1, factors }: Conversion, map: number): Point {
  const [fx, fy, fz] = factors.length ? factors : [1, 1, 1];
  const [a, o] = abscissa === undefined || ordinate === undefined ? [1, 0] : [abscissa, ordinate];
  const n = Math.hypot(a, o);
  const [x, y, z] = [point[0] * scale * fx, point[1] * scale * fy, point[2] * scale * fz];
  return [(offsets[0] + (x * a - y * o) / n) * map, (offsets[1] + (x * o + y * a) / n) * map, (offsets[2] + z) * map];
}

/** The origin of the first `productType` record in project units, and what the callers need to read around it. */
function productOrigin(text: string, productType: string) {
  const all = records(text);
  const get = (id: string) => { const found = all.get(id); if (!found) throw new Error(`no record ${id}`); return found; };
  const only = (types: string[]) => {
    const found = [...all.values()].filter((record) => types.includes(record.type));
    if (found.length !== 1) throw new Error(`expected one ${types.join('/')}, found ${found.length}`);
    return found[0];
  };
  const triple = (id: string): Point => {
    const [x, y, z = 0] = get(id).args[0].replace(/[()]/g, '').split(',').map(Number);
    return [x, y, z];
  };
  const metres = (id: string): number => {
    const { type, args } = get(id);
    if (type === 'IFCSIUNIT') return PREFIX[args[2]];
    const measure = get(args[3]).args; // IfcConversionBasedUnit.ConversionFactor
    return Number(/\(([^)]*)\)/.exec(measure[0])?.[1]) * metres(measure[1]);
  };
  const project = metres(only(['IFCUNITASSIGNMENT']).args[0].replace(/[()]/g, '').split(',')
    .find((id) => get(id).args[1] === '.LENGTHUNIT.') ?? '');

  // The product's origin in project units, through its placement chain.
  let point: Point = [0, 0, 0];
  for (let placement = [...all.values()].find((record) => record.type === productType)?.args[5] ?? '$'; placement !== '$';) {
    const { args: [parent, relative] } = get(placement);
    const { args: [location, axis, refDirection] } = get(relative);
    const z = axis === '$' ? [0, 0, 1] as Point : unit(triple(axis));
    const ref = refDirection === '$' ? [1, 0, 0] as Point : unit(triple(refDirection));
    const y = unit(cross(z, ref)), x = cross(y, z), at = triple(location), p = point;
    point = [0, 1, 2].map((i) => at[i] + p[0] * x[i] + p[1] * y[i] + p[2] * z[i]) as Point;
    placement = parent;
  }

  return { get, only, metres, project, point };
}
