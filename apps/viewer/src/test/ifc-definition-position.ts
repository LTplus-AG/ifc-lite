/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a product's origin lands on the map by the IFC definition, worked out from the STEP text alone. It shares no
 * code with our reader or exporter, so a mistake both make cannot hide here (#14602). It reads only what the
 * georeference fixtures use: one conversion, metre or foot length units, IfcLocalPlacement with IfcAxis2Placement3D.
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

const PREFIX: Record<string, number> = { $: 1, '.MILLI.': 1e-3, '.CENTI.': 1e-2, '.DECI.': 1e-1, '.KILO.': 1e3 };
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

  const conversion = only(['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED']);
  const [, crs, eastings, northings, height, abscissa, ordinate, scaleArg, ...factors] = conversion.args;
  const mapUnit = get(crs).args[6];
  const map = mapUnit === '$' ? project : metres(mapUnit); // absent MapUnit: the project unit
  const scale = scaleArg === '$' ? 1 : Number(scaleArg); // absent Scale: 1
  const [fx, fy, fz] = factors.length ? factors.map(Number) : [1, 1, 1];
  const [a, o] = abscissa === '$' || ordinate === '$' ? [1, 0] : [Number(abscissa), Number(ordinate)];
  const n = Math.hypot(a, o);
  const [x, y, z] = [point[0] * scale * fx, point[1] * scale * fy, point[2] * scale * fz];
  return [
    (Number(eastings) + (x * a - y * o) / n) * map,
    (Number(northings) + (x * o + y * a) / n) * map,
    (Number(height) + z) * map,
  ];
}
