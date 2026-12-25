/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15251: an opening is as deep as the wall where it goes, not as the box around the whole wall. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { hostSection, SECTION_REFUSAL, wallSectionAcross, type PlanRing } from './wall-section.js';
import { addHostedElementInStore } from './hosted-element.js';
import { editHostedElementInStore } from './hosted-element-edit.js';
import { placedBodyExtent, resolveHostAnchor } from './resolve-host.js';

type P = [number, number];
const box = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const scaled = (rings: readonly PlanRing[], k: number): P[][] => rings.map((ring) => ring.map(([x, y]) => [x * k, y * k]));
const arc = (y0: number): P[] => Array.from({ length: 21 }, (_, i) => [i / 2, y0 + 1.2 * Math.sin((Math.PI * i) / 20)]);

/** Walls 10 m long and 0.2 m thick, y 0 to 0.2, unless their name says otherwise. */
const PLAIN = box(0, 0, 10, 0.2);
const L: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]];
const L_OTHER_SIDE: P[] = [[0, -2], [0.2, -2], [0.2, 0], [10, 0], [10, 0.2], [0, 0.2]];
const T: P[] = [[0, 0], [10, 0], [10, 0.2], [6.2, 0.2], [6.2, 2], [6, 2], [6, 0.2], [0, 0.2]];
const C: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [8, 2], [8, 2.2], [0, 2.2]];
const STEP: P[] = [[0, 0], [10, 0], [10, 0.4], [6, 0.4], [6, 0.2], [0, 0.2]];
const MITRED: P[] = [[0, 0], [10, 0], [9.8, 0.2], [0.2, 0.2]];
const CURVED: P[] = [...arc(0), ...arc(0.2).reverse()];
const LAYERS = [box(0, 0, 10, 0.1), box(0, 0.15, 10, 0.3)];

describe('wallSectionAcross (#15251)', () => {
  const cases: [name: string, rings: P[][], from: number, to: number, expected: unknown][] = [
    ['a plain wall', [PLAIN], 2, 3, [0, 0.2]],
    ['a plain wall, over its end', [PLAIN], -0.5, 0.5, [0, 0.2]],
    ['a mitred wall, clear of the mitre', [MITRED], 2, 3, [0, 0.2]],
    ['a mitred wall, at the mitre', [MITRED], 0, 1, [0, 0.2]],
    ['a layered wall with a cavity', LAYERS, 2, 3, [0, 0.3]],
    ['a layered wall whose layers end one after another, at the end', [box(0, 0, 10, 0.1), box(0.2, 0.1, 10, 0.3)], 0, 1, [0, 0.3]],
    ['an L, clear of the leg', [L], 2, 3, [0, 0.2]],
    ['an L with the leg to the other side', [L_OTHER_SIDE], 2, 3, [0, 0.2]],
    ['an L, up to the leg exactly', [L], 0.2, 1.1, [0, 0.2]],
    ['an L, partly on the leg', [L], 0.1, 1, 'uneven'],
    ['an L, a window narrower than the leg, on it', [L], 0.05, 0.15, 'uneven'],
    ['a T, clear of the leg', [T], 2, 3, [0, 0.2]],
    ['a T, across the leg', [T], 5.5, 6.5, 'uneven'],
    ['a T, a window narrower than the leg, on it', [T], 6.05, 6.15, 'uneven'],
    ['a C, with the second leg in line', [C], 3, 4, 'split'],
    ['a C, beyond the second leg', [C], 8.5, 9.5, [0, 0.2]],
    ['a stepped wall, on the thin part', [STEP], 2, 3, [0, 0.2]],
    ['a stepped wall, on the thick part', [STEP], 7, 8, [0, 0.4]],
    ['a stepped wall, across the step', [STEP], 5.5, 6.5, 'uneven'],
    ['nothing beside the wall', [PLAIN], 12, 13, null],
    ['no outline', [], 2, 3, null],
  ];
  for (const [name, rings, from, to, expected] of cases) for (const [unit, metre] of [['m', 1], ['mm', 1000]] as const) {
    it(`${name} (${unit})`, () => {
      const section = wallSectionAcross(scaled(rings, metre), from * metre, to * metre, metre);
      if (!Array.isArray(expected)) { expect(section).toBe(expected); return; }
      expect(section).toHaveLength(2);
      expected.forEach((y, i) => expect((section as readonly number[])[i] / metre).toBeCloseTo(y, 5));
    });
  }

  it('a curved wall is as deep as its arc over the opening', () => {
    const section = wallSectionAcross([CURVED], 2, 3, 1) as readonly number[];
    expect(section[0]).toBeCloseTo(1.2 * Math.sin(0.2 * Math.PI), 5);
    expect(section[1]).toBeCloseTo(0.2 + 1.2 * Math.sin(0.3 * Math.PI), 5);
  });

  it('an outline of thousands of points is left to the bounds', () => {
    const top = Array.from({ length: 2100 }, (_, i): P => [10 - i / 210, 0.2]);
    expect(wallSectionAcross([[[0, 0], [10, 0], ...top]], 2, 3, 1)).toBeNull();
  });
});

describe('hostSection (#15251)', () => {
  const hostBounds = { min: [0, 0, 0] as const, max: [10, 0.2, 3] as const };
  it('is exactly the bounds in a plain wall, and without an outline', () => {
    const drifted = PLAIN.map(([x, y]): P => [x, y + 1e-9]);
    expect(hostSection({ hostBounds, hostOutlines: [drifted], lengthUnitScale: 1 } as never, 2, 3)).toEqual([0, 0.2]);
    expect(hostSection({ hostBounds, lengthUnitScale: 1 } as never, 2, 3)).toEqual([0, 0.2]);
  });
  it('is null where the body cannot be read', () => {
    expect(hostSection({ hostBounds: null, lengthUnitScale: 1 } as never, 2, 3)).toBeNull();
  });
});

const WALL = 1222;
/** The sample's wall, without its own openings, with this outline in plan. */
async function session(outline: P[], change: (step: string) => string = (step) => step) {
  const source = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'latin1');
  const points = [...outline, outline[0]].map(([x, y]) => `(${x.toFixed(6)},${y.toFixed(6)})`).join(',');
  const step = change(source.replace(/^#1252=.*$/m, `#1252=IFCCARTESIANPOINTLIST2D((${points}));`).replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, ''));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  return { store, view, editor: new StoreEditor(store, view) };
}
type Session = Awaited<ReturnType<typeof session>>;
const place = ({ store, editor }: Session, kind: 'door' | 'window' | 'opening', Offset: number, more = {}) =>
  addHostedElementInStore(store, editor, WALL, { kind, params: { Offset, Sill: 0, Width: 0.9, Height: 2, ...more } } as never);

describe('doors, windows and openings in walls that are not a box (#15251)', () => {
  const shapes: [string, P[], at: number, wall: P][] = [
    ['plain', PLAIN, 3, [0, 0.2]], ['L', L, 3, [0, 0.2]], ['L, other side', L_OTHER_SIDE, 3, [0, 0.2]], ['T', T, 3, [0, 0.2]],
    ['stepped, thin part', STEP, 3, [0, 0.2]], ['stepped, thick part', STEP, 8, [0, 0.4]],
  ];
  for (const [name, outline, at, [lo, hi]] of shapes) for (const kind of ['door', 'window', 'opening'] as const) {
    it(`${name}: the ${kind} cuts the wall there, and stands in its middle`, async () => {
      const s = await session(outline);
      const placed = place(s, kind, at);
      const cut = placedBodyExtent(s.store, placed.openingId, s.view)!;
      expect(cut.min[1]).toBeCloseTo(lo - 0.05, 6);
      expect(cut.max[1]).toBeCloseTo(hi + 0.05, 6);
      if (kind === 'opening') return;
      const fill = placedBodyExtent(s.store, placed.expressId, s.view)!; // in the opening's frame, whose Z runs along the cut
      expect(cut.max[1] - (fill.min[2] + fill.max[2]) / 2).toBeCloseTo((lo + hi) / 2, 6);
    });
  }

  it('refuses a leg, a corner, a step and a second leg in line, and writes nothing', async () => {
    for (const [outline, at, why] of [[L, 0.5, 'uneven'], [T, 6.1, 'uneven'], [STEP, 6, 'uneven'], [C, 3, 'split']] as const) {
      const s = await session(outline);
      for (const kind of ['door', 'window', 'opening'] as const) expect(() => place(s, kind, at)).toThrow(SECTION_REFUSAL[why]);
      expect(s.view.getNewEntities()).toEqual([]);
      expect(s.view.getMutations()).toEqual([]);
    }
  });

  it('measures an explicit CutDepth against the wall there', async () => {
    const s = await session(L);
    expect(() => place(s, 'opening', 3, { CutDepth: 0.15 })).toThrow(/shallower/);
    const placed = place(s, 'opening', 3, { CutDepth: 0.25 });
    expect(placedBodyExtent(s.store, placed.openingId, s.view)!.max[1]).toBeCloseTo(0.225, 6);
  });

  it('keeps the bounds of a wall drawn in elevation, whose outline in plan is not known', async () => {
    // The outline as the wall's side view, extruded across it.
    const s = await session([[0, 0], [10, 0], [10, 3], [0, 3]], (step) => step
      .replace(/^#1259=.*$/m, '#1259=IFCAXIS2PLACEMENT3D(#1256,#99990001,#1258);\n#99990001=IFCDIRECTION((0.,-1.,0.));')
      .replace(/^#1260=.*$/m, '#1260=IFCEXTRUDEDAREASOLID(#1255,#1259,#1254,0.2);'));
    const host = resolveHostAnchor(s.store, WALL, s.view);
    expect(host.hostOutlines).toBeUndefined();
    expect(host.hostBounds!.max[1] - host.hostBounds!.min[1]).toBeCloseTo(0.2, 9);
    const cut = placedBodyExtent(s.store, place(s, 'door', 3).openingId, s.view)!;
    expect(cut.max[1] - cut.min[1]).toBeCloseTo(0.3, 6);
  });

  it('moves and widens a door along the wall, but not onto a leg', async () => {
    const s = await session(L);
    const { expressId, openingId } = place(s, 'door', 3);
    editHostedElementInStore(s.store, s.editor, expressId, { Offset: 4 });
    const moved = placedBodyExtent(s.store, openingId, s.view);
    expect(moved!.min[0]).toBeCloseTo(3.55, 6);
    expect(() => editHostedElementInStore(s.store, s.editor, expressId, { Offset: 0.5 })).toThrow(SECTION_REFUSAL.uneven);
    expect(() => editHostedElementInStore(s.store, s.editor, expressId, { OverallWidth: 7.9 })).toThrow(SECTION_REFUSAL.uneven);
    expect(placedBodyExtent(s.store, openingId, s.view)).toEqual(moved);
  });

  it('still edits a door that already stands across a leg', async () => {
    const s = await session(PLAIN);
    const { expressId, openingId } = place(s, 'door', 0.5);
    // The wall gets its leg after the door: the cut is too shallow for it.
    s.editor.setPositionalAttribute(1252, 0, [...L, L[0]]);
    expect(resolveHostAnchor(s.store, WALL, s.view).hostBounds!.max[1]).toBeCloseTo(2, 6);
    editHostedElementInStore(s.store, s.editor, expressId, { Offset: 0.6 });
    expect(placedBodyExtent(s.store, openingId, s.view)!.min[0]).toBeCloseTo(0.15, 6);
  });
});
