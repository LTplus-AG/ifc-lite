/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15254: in a wall stored as a mesh, too, an opening is as deep as the wall where it goes. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { hostSection, SECTION_REFUSAL } from './wall-section.js';
import { addHostedElementInStore, type HostedElementInStoreSpec } from './hosted-element.js';
import { placedBodyExtent, resolveHostAnchor } from './resolve-host.js';

type P = [number, number];
type P3 = [number, number, number];
/** A closed surface: each face is the loop around it, then those around its holes, as positions in `points`. */
interface Mesh { points: P3[]; faces: number[][][] }

const HEIGHT = 3;
/** Walls 10 m long and 0.2 m thick, y 0 to 0.2, unless their name says otherwise. */
const PLAIN: P[] = [[0, 0], [10, 0], [10, 0.2], [0, 0.2]];
const L: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]];
const L_OTHER_SIDE: P[] = [[0, -2], [0.2, -2], [0.2, 0], [10, 0], [10, 0.2], [0, 0.2]];
const T: P[] = [[0, 0], [10, 0], [10, 0.2], [6.2, 0.2], [6.2, 2], [6, 2], [6, 0.2], [0, 0.2]];
const C: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [8, 2], [8, 2.2], [0, 2.2]];
const STEP: P[] = [[0, 0], [10, 0], [10, 0.4], [6, 0.4], [6, 0.2], [0, 0.2]];
const bow = (y0: number): P[] => Array.from({ length: 21 }, (_, i) => [i / 2, y0 + 1.2 * Math.sin((Math.PI * i) / 20)]);
const CURVED: P[] = [...bow(0), ...bow(0.2).reverse()];

const turn = ([ax, ay]: P, [bx, by]: P, [cx, cy]: P): number => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
/** The triangles of a ring that runs to the left, as positions in it. */
function ears(ring: P[]): number[][] {
  const left = ring.map((_, i) => i), triangles: number[][] = [];
  while (left.length > 3) {
    const at = left.findIndex((b, i) => {
      const a = left.at(i - 1)!, c = left[(i + 1) % left.length];
      return turn(ring[a], ring[b], ring[c]) > 1e-12 && left.every((p) => [a, b, c].includes(p)
        || Math.min(turn(ring[a], ring[b], ring[p]), turn(ring[b], ring[c], ring[p]), turn(ring[c], ring[a], ring[p])) < 0);
    });
    triangles.push([left.at(at - 1)!, left[at], left[(at + 1) % left.length]]);
    left.splice(at, 1);
  }
  return [...triangles, left];
}
/** `ring` from the floor to `top`, its top and bottom in `caps`. */
function prism(ring: P[], caps: number[][], top = HEIGHT): Mesh {
  const n = ring.length;
  return {
    points: [0, top].flatMap((z) => ring.map(([x, y]): P3 => [x, y, z])),
    faces: [
      ...caps.map((cap) => [[...cap].reverse()]), ...caps.map((cap) => [cap.map((i) => i + n)]),
      ...ring.map((_, i) => [[i, (i + 1) % n, ((i + 1) % n) + n, i + n]]),
    ],
  };
}
const polygons = (ring: P[]): Mesh => prism(ring, [ring.map((_, i) => i)]);
const triangles = (ring: P[]): Mesh => split(prism(ring, ears(ring)));
/** The same mesh with every face cut into triangles from its first corner. */
const split = ({ points, faces }: Mesh): Mesh => ({ points, faces: faces.flatMap(([loop]) => loop.slice(2).map((c, i) => [[loop[0], loop[i + 1], c]])) });
/** The same mesh with one more point in the middle of its top, which `ring` surrounds. */
function withMiddle(ring: P[], middle: P): Mesh {
  const { points, faces } = polygons(ring), n = ring.length;
  return split({ points: [...points, [...middle, HEIGHT]], faces: [...faces.filter((_, i) => i !== 1), ...ring.map((_, i) => [[n + i, n + ((i + 1) % n), 2 * n]])] });
}
/** A wall whose long sides are its first and `back` one, with a window from x = 5 to 6 and z = 1 to 2 through them. */
function withWindow(ring: P[], back: number): Mesh {
  const { points, faces } = polygons(ring), first = points.length;
  const hole = [0, 0.2].flatMap((y) => ([[5, 1], [6, 1], [6, 2], [5, 2]] as P[]).map(([x, z]): P3 => [x, y, z]));
  const cut = faces.map((face, i) => (i === 2 ? [...face, [0, 1, 2, 3].map((k) => first + k)] : i === 2 + back ? [...face, [4, 5, 6, 7].map((k) => first + k)] : face));
  // Sill, side, lintel, side: each faces into the window.
  return { points: [...points, ...hole], faces: [...cut, ...[0, 1, 2, 3].map((k) => [[k, (k + 1) % 4, ((k + 1) % 4) + 4, k + 4].map((i) => first + i)])] };
}
/** Two pieces of a wall, one lower than the other, with nothing between them. */
function heightStep(): Mesh {
  // Left of x = 6 the wall is 3 m high, right of it 2 m.
  const points: P3[] = [
    [0, 0, 0], [6, 0, 0], [10, 0, 0], [10, 0.4, 0], [6, 0.4, 0], [6, 0.2, 0], [0, 0.2, 0],
    [0, 0, 3], [6, 0, 3], [6, 0.2, 3], [0, 0.2, 3], [6, 0, 2], [10, 0, 2], [10, 0.4, 2], [6, 0.4, 2], [6, 0.2, 2],
  ];
  const faces = [[6, 5, 4, 3, 2, 1, 0], [7, 8, 9, 10], [11, 12, 13, 14, 15], [0, 1, 11, 8, 7], [1, 2, 12, 11], [2, 3, 13, 12],
    [3, 4, 14, 13], [4, 5, 15, 14], [5, 6, 10, 9, 15], [6, 0, 7, 10], [8, 11, 15, 9]];
  return { points, faces: faces.map((face) => [face]) };
}

/** Two meshes as one, each with its own points. */
const together = (a: Mesh, b: Mesh): Mesh => ({
  points: [...a.points, ...b.points], faces: [...a.faces, ...b.faces.map((face) => face.map((loop) => loop.map((i) => i + a.points.length)))],
});
/** The mesh with every face there twice, once each way round. */
const bothWays = ({ points, faces }: Mesh): Mesh => ({ points, faces: faces.flatMap(([loop]) => [[loop], [[...loop].reverse()]]) });
const LEG: P[] = [[2, 0.1], [2.2, 0.1], [2.2, 2], [2, 2]];
/** The same leg and wall with a corner where the one crosses the face of the other. */
const LEG_SPLIT: P[] = [[2, 0.1], [2.2, 0.1], [2.2, 0.2], [2.2, 2], [2, 2], [2, 0.2]];
const PLAIN_SPLIT: P[] = [[0, 0], [10, 0], [10, 0.2], [2.2, 0.2], [2, 0.2], [0, 0.2]];
/** A prism from `low` to `high` instead of from the floor to the top. */
const between = ({ points, faces }: Mesh, low: number, high: number): Mesh => ({ points: points.map(([x, y, z]): P3 => [x, y, z > 0 ? high : low]), faces });
/** A sheet without thickness that stands upright from y = 0.1 to 2 and z = 1 to 2, away from the wall. */
const SHEET: Mesh = { points: [[2, 0.1, 1], [2, 2, 1], [2, 2, 2], [2, 0.1, 2]], faces: [[[0, 1, 2]], [[0, 2, 3]], [[3, 2, 1, 0]]] };
/** A plain wall with such a sheet on its side, from y = 0.2 to 2. One more point on the edge between them gives each face an edge of its own. */
function withSheet(): Mesh {
  const { points, faces } = polygons([[0, 0], [10, 0], [10, 0.2], [2, 0.2], [0, 0.2]]);
  return {
    points: [...points, [2, 2, 0], [2, 2, HEIGHT], [2, 0.2, 1.5]],
    faces: [...faces.map((face, i) => (i === 5 ? [[3, 4, 9, 8, 12]] : face)), [[8, 3, 10, 11]], [[3, 12, 8, 11, 10]]],
  };
}
/** An L-shaped prism, its long side in so many pieces at the top that `count` points surround it there, but in one piece at the bottom. */
function fineTop(count: number): Mesh {
  const bottom = L.map(([x, y]): P3 => [x, y, 0]), more = count - L.length;
  const top = [L[0], ...Array.from({ length: more }, (_, i): P => [(10 * (i + 1)) / (more + 1), 0]), ...L.slice(1)].map(([x, y]): P3 => [x, y, HEIGHT]);
  const above = (i: number) => 6 + (i % 6 === 0 ? 0 : (i % 6) + more);
  return {
    points: [...bottom, ...top],
    faces: [[[5, 4, 3, 2, 1, 0]], [top.map((_, i) => 6 + i)], [[0, 1, ...Array.from({ length: more + 2 }, (_, i) => 6 + more + 1 - i)]],
      ...[1, 2, 3, 4, 5].map((i) => [[i, (i + 1) % 6, above(i + 1), above(i)]])],
  };
}
/** A round column with `n` sides. */
const round = (n: number): Mesh => polygons(Array.from({ length: n }, (_, i): P => [0.4 * Math.cos((2 * Math.PI * i) / n), 0.4 * Math.sin((2 * Math.PI * i) / n)]));
/** The section of a wall in `[a, z]`, from `side(a, 0)` to `side(a, 1)`. */
function drawn(section: P[], side: (a: number, end: number) => P): Mesh {
  const n = section.length;
  return { points: [0, 1].flatMap((end) => section.map(([a, z]): P3 => [...side(a, end), z])), faces: [[section.map((_, i) => i)], [section.map((_, i) => i + n).reverse()], ...section.map((_, i) => [[i, i + n, ((i + 1) % n) + n, (i + 1) % n]])] };
}
/** A plain wall `length` long whose underside steps up and down between `pieces` pieces: 4 level edges for each, and 4 at the top. */
const notched = (pieces: number, length = 10): Mesh => drawn(
  [...Array.from({ length: pieces }, (_, i): P[] => [[(length * i) / pieces, i % 2], [(length * (i + 1)) / pieces, i % 2]]).flat(), [length, HEIGHT], [0, HEIGHT]], (x, end) => [x, end * 0.2]);

const WALL = 1222;
const real = (v: number): string => v.toFixed(9);
/** The records of `mesh` in place of the wall's solid, #1260. */
function records({ points, faces }: Mesh, polygonal: boolean): string {
  const list = `#99990001=IFCCARTESIANPOINTLIST3D((${points.map((p) => `(${p.map(real).join(',')})`).join(',')}));`;
  const indices = (loop: number[]) => `(${loop.map((i) => i + 1).join(',')})`;
  if (!polygonal) return `#1260=IFCTRIANGULATEDFACESET(#99990001,$,.T.,(${faces.map(([loop]) => indices(loop)).join(',')}),$);\n${list}`;
  return [`#1260=IFCPOLYGONALFACESET(#99990001,.T.,(${faces.map((_, i) => `#${99990002 + i}`).join(',')}),$);`, list,
    ...faces.map(([outer, ...holes], i) => `#${99990002 + i}=${holes.length
      ? `IFCINDEXEDPOLYGONALFACEWITHVOIDS(${indices(outer)},(${holes.map(indices).join(',')}))` : `IFCINDEXEDPOLYGONALFACE(${indices(outer)})`};`)].join('\n');
}
/** The sample's wall, without its own openings, with this mesh for a body. */
async function session(mesh: Mesh, polygonal = false, change: (step: string) => string = (step) => step) {
  const source = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'latin1');
  const step = change(source.replace(/^#1260=.*$/m, () => records(mesh, polygonal)).replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, ''));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  return { store, view, editor: new StoreEditor(store, view) };
}
type Session = Awaited<ReturnType<typeof session>>;
/** The wall's mesh `count` times, each through its own IfcMappedItem and `apart` further along the wall. */
const copies = (count: number, apart: number) => (step: string): string => {
  const each = Array.from({ length: count }, (_, i) => [99980010 + 3 * i, 99980011 + 3 * i, 99980012 + 3 * i, i * apart] as const);
  return step.replace("'SweptSolid',(#1260))", () => `'MappedRepresentation',(${each.map(([, , item]) => `#${item}`).join(',')}))`).replace(/^#1260=/m, () => [
    '#99980001=IFCCARTESIANPOINT((0.,0.,0.));', '#99980002=IFCAXIS2PLACEMENT3D(#99980001,$,$);',
    "#99980003=IFCSHAPEREPRESENTATION(#15,'Body','Tessellation',(#1260));", '#99980004=IFCREPRESENTATIONMAP(#99980002,#99980003);',
    ...each.map(([at, by, item, x]) => `#${at}=IFCCARTESIANPOINT((${real(x)},0.,0.));\n#${by}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#${at},1.,$);\n#${item}=IFCMAPPEDITEM(#99980004,#${by});`),
    '#1260=',
  ].join('\n'));
};
function place({ store, editor }: Session, kind: HostedElementInStoreSpec['kind'], Offset: number) {
  const spec: HostedElementInStoreSpec = { kind, params: { Offset, Sill: 0, Width: 0.9, Height: 2 } };
  return addHostedElementInStore(store, editor, WALL, spec);
}
/** From where to where across the wall a door at `at` is cut, without the 5 cm it is longer on each side. */
function cutAt(s: Session, at: number): number[] {
  const cut = placedBodyExtent(s.store, place(s, 'door', at).openingId, s.view)!;
  return [cut.min[1] + 0.05, cut.max[1] - 0.05].map((v) => Number(v.toFixed(6)) + 0);
}
const anchorOf = (s: Session) => resolveHostAnchor(s.store, WALL, s.view);

describe('doors, windows and openings in walls stored as meshes (#15254)', () => {
  const shapes: [string, P[], at: number, wall: P][] = [
    ['plain', PLAIN, 3, [0, 0.2]], ['L', L, 3, [0, 0.2]], ['L, other side', L_OTHER_SIDE, 3, [0, 0.2]], ['T', T, 3, [0, 0.2]],
    ['stepped, thin part', STEP, 3, [0, 0.2]], ['stepped, thick part', STEP, 8, [0, 0.4]],
  ];
  for (const [form, polygonal] of [['triangles', false], ['polygons', true]] as const) for (const [name, ring, at, [lo, hi]] of shapes) {
    it(`${name}, in ${form}: each kind cuts the wall there and stands in its middle`, async () => {
      for (const kind of ['door', 'window', 'opening'] as const) {
        const s = await session(polygonal ? polygons(ring) : triangles(ring), polygonal);
        const placed = place(s, kind, at);
        const cut = placedBodyExtent(s.store, placed.openingId, s.view)!;
        expect(cut.min[1]).toBeCloseTo(lo - 0.05, 6);
        expect(cut.max[1]).toBeCloseTo(hi + 0.05, 6);
        if (kind === 'opening') continue;
        const fill = placedBodyExtent(s.store, placed.expressId, s.view)!; // in the opening's frame, whose Z runs along the cut
        expect(cut.max[1] - (fill.min[2] + fill.max[2]) / 2).toBeCloseTo((lo + hi) / 2, 6);
      }
    });
  }

  it('curved: the cut follows the wall, not the box around it', async () => {
    const [lo, hi] = cutAt(await session(triangles(CURVED)), 2.5);
    const face = (x: number) => 1.2 * Math.sin((Math.PI * x) / 10);
    expect(lo).toBeCloseTo(face(2.05), 1);
    expect(hi).toBeCloseTo(face(2.95) + 0.2, 1);
  });

  it('refuses a leg, a corner, a step and a second leg in line, and writes nothing', async () => {
    for (const [ring, at, why] of [[L, 0.5, 'uneven'], [T, 6.1, 'uneven'], [STEP, 6, 'uneven'], [C, 3, 'split']] as const) {
      const s = await session(triangles(ring));
      for (const kind of ['door', 'window', 'opening'] as const) expect(() => place(s, kind, at)).toThrow(SECTION_REFUSAL[why]);
      expect(s.view.getNewEntities()).toEqual([]);
      expect(s.view.getMutations()).toEqual([]);
    }
  });

  it('a point in the middle of the top is not a corner of the wall', async () => {
    const s = await session(withMiddle(PLAIN, [5, 0.1]));
    expect(anchorOf(s).hostOutlines).toHaveLength(1);
    expect(anchorOf(s).hostOutlines![0]).toHaveLength(4);
    for (const at of [0.5, 5, 9.5]) expect(hostSection(anchorOf(s), at - 0.45, at + 0.45)).toEqual([0, 0.2]);
  });

  it('a window that is already in the mesh changes neither a plain nor an L-shaped wall', async () => {
    const plain = await session(withWindow(PLAIN, 2), true);
    expect(anchorOf(plain).hostOutlines).toHaveLength(1);
    expect(cutAt(plain, 3)).toEqual([0, 0.2]);
    const shaped = await session(withWindow(L, 2), true);
    expect(cutAt(shaped, 3)).toEqual([0, 0.2]);
    expect(() => place(shaped, 'door', 0.5)).toThrow(SECTION_REFUSAL.uneven);
  });

  it('a wall whose top is at two heights has the outline of both parts', async () => {
    const s = await session(heightStep(), true);
    expect(cutAt(s, 3)).toEqual([0, 0.2]);
    expect(cutAt(s, 8)).toEqual([0, 0.4]);
    expect(() => place(s, 'door', 6)).toThrow(SECTION_REFUSAL.uneven);
  });

  it('two parts in one mesh that stand side by side have the outline of both', async () => {
    const s = await session(together(polygons(PLAIN), polygons([[6, 0.2], [6.2, 0.2], [6.2, 2], [6, 2]])), true);
    expect(cutAt(s, 3)).toEqual([0, 0.2]);
    expect(() => place(s, 'door', 6.1)).toThrow(SECTION_REFUSAL.uneven);
  });

  it('a leg that only touches the wall, at another height, is a second outline', async () => {
    const s = await session(together(polygons(PLAIN), between(polygons([[2, 0.2], [2.2, 0.2], [2.2, 2], [2, 2]]), 1, 2)), true);
    expect(anchorOf(s).hostOutlines).toHaveLength(2);
    expect(cutAt(s, 6)).toEqual([0, 0.2]);
  });

  it('a sliver in the top of such a wall is part of it', async () => {
    const s = await session(together(withMiddle(PLAIN, [5, 0.000006]), between(polygons([[2, 0.2], [2.2, 0.2], [2.2, 2], [2, 2]]), 1, 2)), true);
    expect(anchorOf(s).hostOutlines).toHaveLength(2);
    expect(cutAt(s, 6)).toEqual([0, 0.2]);
  });

  it('a plinth under a wall that is wider at its top is part of the wall', async () => {
    const section: P[] = [[0, 0], [0, 3], [0.4, 3], [0.4, 2.5], [0.3, 2.5], [0.3, 1], [0.5, 1], [0.5, 0]];
    expect(cutAt(await session(drawn(section, (y, end) => [end * 10, y]), true), 3)).toEqual([0, 0.5]);
  });

  // The points that are too many are used by no face.
  const withPoints = (own: Mesh, count: number): Mesh => ({ points: [...own.points, ...Array.from({ length: count - own.points.length }, (): P3 => [0.1, 0.1, 1])], faces: own.faces });

  describe('reads only so much of one wall, however many meshes it has', () => {
    const limits: [string, Mesh, count: number, apart: number, read: boolean][] = [
      ['outlines with 2,000 points together', round(1000), 2, 1, true],
      ['outlines with 2,002 points together', round(1001), 2, 1, false],
      ['25 columns with 1,990 sides', round(1990), 25, 1, false],
      ['4,000 level edges', notched(999), 1, 0, true],
      ['4,004 level edges', notched(1000), 1, 0, false],
      ['4,000 level edges together', notched(499, 5), 2, 5, true],
      ['4,008 level edges together', notched(500, 5), 2, 5, false],
      ['20,000 points together', withPoints(polygons(PLAIN), 10_000), 2, 10, true],
      ['20,002 points together', withPoints(polygons(PLAIN), 10_001), 2, 10, false],
    ];
    for (const [name, mesh, count, apart, read] of limits) it(`${name}: ${read ? 'outlines' : 'bounds'}`, async () => {
      const anchor = anchorOf(await session(mesh, true, copies(count, apart)));
      expect(anchor.hostBounds).not.toBeNull();
      expect(anchor.hostOutlines?.length).toBe(read ? count : undefined);
    });
  });

  it('counts the points of outlines that lie over each other once for each', async () => {
    const stacked = (count: number) => together(between(fineTop(count), 0, 1), between(fineTop(count), 2, 3));
    const read = await session(stacked(1000), true);
    expect(anchorOf(read).hostOutlines?.map((ring) => ring.length)).toEqual([1000, 1000]);
    expect(cutAt(read, 3)).toEqual([0, 0.2]);
    const s = await session(stacked(1001), true);
    expect(anchorOf(s).hostOutlines).toBeUndefined();
    expect(cutAt(s, 3)).toEqual([0, 2]);
  });

  it('reads a mesh with 20,000 points, and keeps the bounds of one with more', async () => {
    const own = polygons(L);
    expect(cutAt(await session(withPoints(own, 20_000), true), 3)).toEqual([0, 0.2]);
    const s = await session(withPoints(own, 20_001), true);
    expect(anchorOf(s).hostOutlines).toBeUndefined();
    expect(cutAt(s, 3)).toEqual([0, 2]);
  });

  describe('reads the same wall however the mesh is written', () => {
    const own = triangles(L);
    const variants: [string, Mesh, ((step: string) => string)?][] = [
      ['with its own points for every face', {
        points: own.faces.flatMap(([loop]) => loop.map((i) => own.points[i])), faces: own.faces.map((_, i) => [[3 * i, 3 * i + 1, 3 * i + 2]]),
      }],
      ['with points that differ by rounding', {
        points: own.faces.flatMap(([loop], f) => loop.map((i): P3 => [own.points[i][0] + (f % 3) * 1e-8, own.points[i][1], own.points[i][2]])),
        faces: own.faces.map((_, i) => [[3 * i, 3 * i + 1, 3 * i + 2]]),
      }],
      ['inside out', { points: own.points, faces: own.faces.map(([loop]) => [[...loop].reverse()]) }],
      ['with renumbered points', { points: [[5, 5, 1], ...own.points], faces: own.faces },
        (step) => step.replace(/^(#1260=.*),\$\);$/m, `$1,(${own.points.map((_, i) => i + 2).join(',')}));`)],
      ['with the normals of the first release of IFC4', own, (step) => step.replace(/^(#1260=.*),\$\);$/m, `$1,(${own.faces.map(() => '(1,1,1)').join(',')}));`)],
    ];
    for (const [name, mesh, change] of variants) it(name, async () => {
      expect(cutAt(await session(mesh, false, change), 3)).toEqual([0, 0.2]);
    });

    it('in millimetres', async () => {
      const mesh = { points: own.points.map((p) => p.map((v) => v * 1000) as P3), faces: own.faces };
      const s = await session(mesh, false, (step) => step.replace('.LENGTHUNIT.,$,', '.LENGTHUNIT.,.MILLI.,'));
      expect(anchorOf(s).lengthUnitScale).toBe(0.001);
      expect(hostSection(anchorOf(s), 2550, 3450)).toEqual([0, 200]);
    });
  });

  describe('keeps the bounds of the body where the outline is not certain', () => {
    const { points, faces } = polygons(L);
    const lean = points.map(([x, y, z]): P3 => [x, z > 0 && y === 2 ? 1.5 : y, z]);
    const unsafe: [string, Mesh][] = [
      ['open at the bottom', { points, faces: faces.slice(1) }],
      ['open at a side', { points, faces: faces.slice(0, -1) }],
      ['one face the wrong way round', { points, faces: [[[...faces[0][0]].reverse()], ...faces.slice(1)] }],
      ['a slanted side', { points: lean, faces }],
      ['a slanted top', { points: points.map(([x, y, z]): P3 => [x, y, z && 3 + x / 10]), faces }],
      ['open at the bottom, with every face there both ways round', bothWays({ points, faces: faces.slice(1) })],
      ['closed, with every face there both ways round', bothWays({ points, faces })],
      ['every face there twice', { points, faces: [...faces, ...faces] }],
      ['a sheet without thickness beside a closed wall', together(polygons(PLAIN), {
        points: LEG.map(([x, y]): P3 => [x, y, 1]), faces: [[[0, 1, 2]], [[0, 2, 3]], [[3, 2, 1, 0]]],
      })],
      ['an upright sheet without thickness beside a closed wall', together(polygons(PLAIN), SHEET)],
      ['an upright sheet without thickness on the side of a wall', withSheet()],
      ['two boxes with an edge and a part of a face in common', together(polygons(PLAIN), polygons([[0, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]]))],
      ['two boxes that run through each other', together(polygons(PLAIN), polygons(LEG))],
      ['two boxes of different heights that run through each other', together(polygons(PLAIN), prism(LEG, [[0, 1, 2, 3]], 2.5))],
      ['a leg through the wall at another height, with corners on its face', together(polygons(PLAIN), between(polygons(LEG_SPLIT), 1, 2))],
      ['the same with the corners on the wall', together(polygons(PLAIN_SPLIT), between(polygons(LEG), 1, 2))],
      ['the same with the corners on both', together(polygons(PLAIN_SPLIT), between(polygons(LEG_SPLIT), 1, 2))],
      ['a face with a point that is not there', { points, faces: [...faces, [[0, 1, 99]]] }],
    ];
    for (const [name, mesh] of unsafe) it(name, async () => {
      const s = await session(mesh, true);
      expect(anchorOf(s).hostOutlines).toBeUndefined();
      expect(cutAt(s, 3)).toEqual([0, 2]);
    });

    it('a shaft through the wall', async () => {
      const outer = polygons([[0, 0], [10, 0], [10, 1], [0, 1]]), inner = polygons([[4, 0.4], [5, 0.4], [5, 0.6], [4, 0.6]]);
      const shift = (loop: number[]) => loop.map((i) => i + 8);
      const mesh: Mesh = {
        points: [...outer.points, ...inner.points],
        faces: [...outer.faces.map((face, i) => (i < 2 ? [face[0], shift(inner.faces[i][0]).reverse()] : face)),
          ...inner.faces.slice(2).map(([loop]) => [shift(loop).reverse()])],
      };
      const s = await session(mesh, true);
      expect(anchorOf(s).hostOutlines).toBeUndefined();
      expect(cutAt(s, 2)).toEqual([0, 1]);
    });
  });
});
