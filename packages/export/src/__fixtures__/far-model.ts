/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walls far from the origin, and where a STEP text puts them (#16107).
 *
 * The reader is text and arithmetic only: it must not share the engine, the
 * parser or the frame helpers with the code whose output it checks.
 */

export type Point = [number, number, number];

export interface FarProject {
  /** Site placement in metres. */
  site: Point;
  /** Metres per length unit: 1 or 0.001. */
  unit?: 1 | 0.001;
  /** Axis and RefDirection of the site placement. */
  axes?: [Point, Point];
  /** Wall placements relative to the site, in metres. */
  walls: Point[];
  /** Offset of the walls' geometry from their own placement, in metres. */
  body?: Point;
}

/** Express id of wall `w` of project `p`. */
export const wallId = (p: number, w: number): number => (p + 1) * 1000 + 100 + w * 10;

const text = (values: readonly number[]): string => values.map((v) => (Number.isInteger(v) ? `${v}.` : `${v}`)).join(',');
const guid = (id: number): string => `0far${String(id).padStart(18, '0')}`;

/** An IFC4 file with one project per entry, each with a site and walls of 4 x 0.5 x 3 m. */
export function farModel(projects: readonly FarProject[]): Uint8Array {
  const data = projects.flatMap(({ site, unit = 1, axes, walls, body = [0, 0, 0] }, p) => {
    const b = (p + 1) * 1000;
    const len = (metres: readonly number[]): string => text(metres.map((v) => Number((v / unit).toFixed(6))));
    return [
      `#${b}=IFCPROJECT('${guid(b)}',$,'P${p}',$,$,$,$,(#${b + 3}),#${b + 1});`,
      `#${b + 1}=IFCUNITASSIGNMENT((#${b + 2}));`,
      `#${b + 2}=IFCSIUNIT(*,.LENGTHUNIT.,${unit === 1 ? '$' : '.MILLI.'},.METRE.);`,
      `#${b + 3}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#${b + 4},$);`,
      `#${b + 4}=IFCAXIS2PLACEMENT3D(#${b + 5},$,$);`,
      `#${b + 5}=IFCCARTESIANPOINT((0.,0.,0.));`,
      `#${b + 6}=IFCCARTESIANPOINT((${len(site)}));`,
      ...(axes ? axes.map((d, i) => `#${b + 7 + i}=IFCDIRECTION((${text(d)}));`) : []),
      `#${b + 9}=IFCAXIS2PLACEMENT3D(#${b + 6},${axes ? `#${b + 7},#${b + 8}` : '$,$'});`,
      `#${b + 10}=IFCLOCALPLACEMENT($,#${b + 9});`,
      `#${b + 11}=IFCSITE('${guid(b + 11)}',$,'S${p}',$,$,#${b + 10},$,$,.ELEMENT.,$,$,$,$,$);`,
      `#${b + 12}=IFCRELAGGREGATES('${guid(b + 12)}',$,$,$,#${b},(#${b + 11}));`,
      `#${b + 13}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(b + 13)}',$,$,$,(${walls.map((_, w) => `#${wallId(p, w)}`).join(',')}),#${b + 11});`,
      `#${b + 14}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${len([4])},${len([0.5])});`,
      `#${b + 15}=IFCDIRECTION((0.,0.,1.));`,
      `#${b + 16}=IFCCARTESIANPOINT((${len(body)}));`,
      `#${b + 17}=IFCAXIS2PLACEMENT3D(#${b + 16},$,$);`,
      ...walls.flatMap((at, w) => {
        const n = wallId(p, w);
        return [
          `#${n}=IFCWALL('${guid(n)}',$,'W${w}',$,$,#${n + 3},#${n + 4},$,$);`,
          `#${n + 1}=IFCCARTESIANPOINT((${len(at)}));`,
          `#${n + 2}=IFCAXIS2PLACEMENT3D(#${n + 1},$,$);`,
          `#${n + 3}=IFCLOCALPLACEMENT(#${b + 10},#${n + 2});`,
          `#${n + 4}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${n + 5}));`,
          `#${n + 5}=IFCSHAPEREPRESENTATION(#${b + 3},'Body','SweptSolid',(#${n + 6}));`,
          `#${n + 6}=IFCEXTRUDEDAREASOLID(#${b + 14},#${b + 17},#${b + 15},${len([3])});`,
        ];
      }),
    ];
  });
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('far.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${data.join('\n')}
ENDSEC;
END-ISO-10303-21;
`);
}

type Arg = string | Arg[];

/** Arguments of every record, split at their commas; lists become arrays. */
function records(step: string): Map<number, { type: string; args: Arg[] }> {
  const all = new Map<number, { type: string; args: Arg[] }>();
  for (const [, id, type, body] of step.matchAll(/^#(\d+)\s*=\s*(\w+)\s*\((.*)\);\s*$/gm)) {
    const root: Arg[] = [];
    const open: Arg[][] = [root];
    for (const [token] of body.matchAll(/'(?:[^']|'')*'|[()]|[^(),\s]+/g)) {
      if (token === '(') {
        const list: Arg[] = [];
        open[open.length - 1].push(list);
        open.push(list);
      } else if (token === ')') open.pop();
      else open[open.length - 1].push(token);
    }
    all.set(Number(id), { type, args: root });
  }
  return all;
}

const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unitVector = (v: Point): Point => v.map((c) => c / Math.hypot(...v)) as Point;

/** World positions in metres of every vertex of product `id`, from the STEP text alone. */
export function stepVertices(step: string | Uint8Array, id: number, unit = 1): Point[] {
  const all = records(typeof step === 'string' ? step : new TextDecoder().decode(step));
  const at = (ref: Arg) => {
    const record = all.get(Number(String(ref).slice(1)));
    if (!record) throw new Error(`STEP text has no record ${String(ref)}`);
    return record;
  };
  const numbers = (ref: Arg): Point => (at(ref).args[0] as string[]).map(Number) as Point;
  const place = (axis: Arg, points: Point[]): Point[] => {
    const [location, axisRef, refDirection] = at(axis).args;
    const o = numbers(location);
    const z = axisRef === '$' ? [0, 0, 1] as Point : unitVector(numbers(axisRef));
    const r = refDirection === '$' ? [1, 0, 0] as Point : numbers(refDirection);
    const y = unitVector(cross(z, r));
    const x = cross(y, z);
    return points.map((p) => [0, 1, 2].map((k) => o[k] + x[k] * p[0] + y[k] * p[1] + z[k] * p[2]) as Point);
  };

  const product = at(`#${id}`).args;
  const [shape] = at(product[6]).args[2] as Arg[];
  const items = at(shape).args[3] as Arg[];
  let points = items.flatMap((ref): Point[] => {
    const { type, args } = at(ref);
    if (type === 'IFCTRIANGULATEDFACESET') return (at(args[0]).args[0] as string[][]).map((p) => p.map(Number) as Point);
    if (type !== 'IFCEXTRUDEDAREASOLID') throw new Error(`unexpected item ${type}`);
    const [w, d] = at(args[0]).args.slice(3).map(Number);
    const corners = [-w / 2, w / 2].flatMap((x) => [-d / 2, d / 2].flatMap((y) => [0, Number(args[3])].map((z): Point => [x, y, z])));
    return place(args[1], corners);
  });
  for (let placement: Arg = product[5]; placement !== '$'; placement = at(placement).args[0]) {
    points = place(at(placement).args[1], points);
  }
  return points.map((p) => p.map((v) => v * unit) as Point);
}

/** Largest distance in metres from a vertex of either set to the nearest one of the other. */
export function largestGap(a: readonly Point[], b: readonly Point[]): number {
  const oneWay = (from: readonly Point[], to: readonly Point[]) =>
    Math.max(...from.map((p) => Math.min(...to.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))));
  return Math.max(oneWay(a, b), oneWay(b, a));
}

export const isReplaced = (step: string | Uint8Array, id: number): boolean => {
  const all = records(typeof step === 'string' ? step : new TextDecoder().decode(step));
  const at = (ref: Arg) => all.get(Number(String(ref).slice(1)))!.args;
  return ((at((at(at(`#${id}`)[6])[2] as Arg[])[0]))[3] as string[])
    .every((item) => all.get(Number(item.slice(1)))!.type === 'IFCTRIANGULATEDFACESET');
};
