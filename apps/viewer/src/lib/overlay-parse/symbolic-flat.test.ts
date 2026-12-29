/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';

import type { SymbolicRepresentationCollection } from '@ifc-lite/wasm';
import { collectFlatSymbolic } from './symbolic-flat.js';
import { buildParseResult } from './symbolic-parse.js';

/**
 * Unit cover for the WASM→worker seam (#2183). The golden-digest test proves
 * the composed parse still produces byte-identical output; this proves the
 * three things that test cannot reach with real fixtures:
 *
 *   1. the type filter moved into the flatten drops exactly what the old
 *      main-side walk dropped,
 *   2. every handle is freed even when the walk throws mid-item, and
 *   3. the flat struct survives a structured clone, so running it in a worker
 *      does not change the assembled ParseResult (NaN sentinel included).
 */

interface FreeTracked {
  freed: boolean;
  free(): void;
}

function tracked<T extends object>(fields: T): T & FreeTracked {
  return {
    ...fields,
    freed: false,
    free(this: FreeTracked) {
      this.freed = true;
    },
  };
}

function poly(ifcType: string, expressId: number, worldY: number, points: number[], repIdentifier?: string) {
  return tracked({
    ifcType,
    repIdentifier,
    expressId,
    worldY,
    isClosed: false,
    points: Float32Array.from(points),
    pointCount: points.length / 2,
  });
}

function fill(ifcType: string, expressId: number, worldY: number, angleSecondary: number, over: Record<string, unknown> = {}) {
  return tracked({
    ifcType,
    expressId,
    worldY,
    points: Float32Array.from([0, 0, 1, 0, 1, 1]),
    holesOffsets: Uint32Array.from([3]),
    fillR: 0.25,
    fillG: 0.5,
    fillB: 0.75,
    fillA: 1,
    hasHatching: true,
    hatchSpacing: 0.1,
    hatchAngle: 0.7853981633974483,
    hatchAngleSecondary: angleSecondary,
    hatchLineWidth: 0.002,
    hasSolid: false,
    ...over,
  });
}

function text(ifcType: string, expressId: number, worldY: number, content: string) {
  return tracked({
    ifcType,
    expressId,
    worldY,
    content,
    alignment: 'center',
    x: 0,
    y: 0,
    dirX: 1,
    dirY: 0,
    height: 0.18,
    targetPx: 12,
    colorR: 0,
    colorG: 0,
    colorB: 0,
    colorA: 1,
  });
}

/** Minimal stand-in for the wasm-bindgen collection handle. */
function makeCollection(items: {
  polylines?: unknown[];
  circles?: unknown[];
  texts?: unknown[];
  fills?: unknown[];
}): SymbolicRepresentationCollection {
  const polylines = items.polylines ?? [];
  const circles = items.circles ?? [];
  const texts = items.texts ?? [];
  const fills = items.fills ?? [];
  return {
    polylineCount: polylines.length,
    circleCount: circles.length,
    textCount: texts.length,
    fillCount: fills.length,
    getPolyline: (i: number) => polylines[i],
    getCircle: (i: number) => circles[i],
    getText: (i: number) => texts[i],
    getFill: (i: number) => fills[i],
  } as unknown as SymbolicRepresentationCollection;
}

describe('collectFlatSymbolic', () => {
  it('keeps only IfcAnnotation / IfcGridAxis, and frees every handle it took', () => {
    const kept = poly('IfcAnnotation', 11, 3, [0, 0, 1, 1]);
    const dropped = poly('IfcWall', 12, 3, [0, 0, 2, 2]);
    const grid = poly('IfcGridAxis', 13, 3, [0, 0, 3, 3]);

    const flat = collectFlatSymbolic(makeCollection({ polylines: [kept, dropped, grid] }));

    assert.deepStrictEqual([...flat.polyOwner], [11, 13]);
    assert.deepStrictEqual([...flat.polyPoints], [0, 0, 1, 1, 0, 0, 3, 3]);
    assert.deepStrictEqual([...flat.polyStart], [0, 2, 4]);
    assert.deepStrictEqual(
      [...flat.polyType].map((t) => flat.typeNames[t]),
      ['IfcAnnotation', 'IfcGridAxis'],
    );
    // The filtered-out handle is still fetched, so it must still be freed.
    for (const handle of [kept, dropped, grid]) assert.strictEqual(handle.freed, true);
  });

  // The 2D drawing asks for `'all'` (#2183): it draws the symbolic
  // representation of every product, not just annotations and grid axes. The
  // default must stay `'overlay'`, or the golden digests move.
  it('keeps every type under mode "all", and defaults to "overlay"', () => {
    const items = () => [
      poly('IfcAnnotation', 41, 3, [0, 0, 1, 1]),
      poly('IfcWall', 42, 3, [0, 0, 2, 2]),
      poly('IfcGridAxis', 43, 3, [0, 0, 3, 3]),
      poly('IfcFurniture', 44, 3, [0, 0, 4, 4]),
    ];

    const all = collectFlatSymbolic(makeCollection({ polylines: items() }), 'all');
    assert.deepStrictEqual([...all.polyOwner], [41, 42, 43, 44]);
    assert.deepStrictEqual(
      [...all.polyType].map((t) => all.typeNames[t]),
      ['IfcAnnotation', 'IfcWall', 'IfcGridAxis', 'IfcFurniture'],
    );

    const explicit = collectFlatSymbolic(makeCollection({ polylines: items() }), 'overlay');
    const byDefault = collectFlatSymbolic(makeCollection({ polylines: items() }));
    assert.deepStrictEqual([...byDefault.polyOwner], [41, 43]);
    assert.deepStrictEqual(byDefault, explicit, 'the default must BE overlay mode');
  });

  // A product's Axis polyline is a construction centre line. The drawing swaps
  // the section cut of every entity that has a symbolic line for that line, so
  // a wall carrying an Axis representation (every Bonsai / Revit wall) would
  // lose its outline and hatch. IfcGridAxis is Axis-identified too and stays.
  it('drops a product Axis item of every kind under mode "all", keeps plan symbols and grid axes (#12671)', () => {
    const axisArc = tracked({
      ifcType: 'IfcWall', repIdentifier: 'Axis', expressId: 55, worldY: 3,
      centerX: 0, centerY: 0, radius: 1, startAngle: 0, endAngle: 1, isFullCircle: false,
    });
    const gridArc = tracked({
      ifcType: 'IfcGridAxis', repIdentifier: 'Axis', expressId: 56, worldY: 3,
      centerX: 0, centerY: 0, radius: 1, startAngle: 0, endAngle: 1, isFullCircle: false,
    });
    const flat = collectFlatSymbolic(
      makeCollection({
        polylines: [
          poly('IfcWall', 51, 3, [0, 0, 2, 2], 'Axis'),
          poly('IfcWall', 52, 3, [0, 0, 2, 2], 'FootPrint'),
          poly('IfcGridAxis', 53, 3, [0, 0, 3, 3], 'Axis'),
          poly('IfcDoor', 54, 3, [0, 0, 1, 1]),
        ],
        circles: [axisArc, gridArc],
        texts: [{ ...text('IfcWall', 57, 3, 'axis'), repIdentifier: 'Axis' }, text('IfcWall', 58, 3, 'tag')],
        fills: [{ ...fill('IfcWall', 59, 3, 0), repIdentifier: 'Axis' }, fill('IfcWall', 60, 3, 0)],
      }),
      'all',
    );
    assert.deepStrictEqual([...flat.polyOwner], [52, 53, 54]);
    assert.deepStrictEqual([...flat.circleOwner], [56]);
    assert.deepStrictEqual([...flat.textOwner], [58]);
    assert.deepStrictEqual([...flat.fillOwner], [60]);
    assert.strictEqual(axisArc.freed, true);
  });

  it('frees the in-hand handle when the walk throws mid-item', () => {
    const ok = poly('IfcAnnotation', 21, 3, [0, 0, 1, 1]);
    // Built literally rather than through `tracked`, whose spread would
    // trigger the throwing getter at construction time.
    const exploding = {
      ifcType: 'IfcAnnotation',
      expressId: 22,
      isClosed: false,
      points: Float32Array.from([0, 0]),
      pointCount: 1,
      freed: false,
      get worldY(): number {
        throw new Error('wasm getter blew up');
      },
      free(this: FreeTracked) {
        this.freed = true;
      },
    };

    assert.throws(
      () => collectFlatSymbolic(makeCollection({ polylines: [ok, exploding] })),
      /wasm getter blew up/,
    );
    assert.strictEqual(ok.freed, true);
    assert.strictEqual(exploding.freed, true);
  });

  it('preserves a fill points allocation failure when free also throws (#14132)', () => {
    const failure = new RangeError('fill points allocation failed');
    let releases = 0;
    const item = {
      ...fill('IfcAnnotation', 42, 3, 0),
      get points(): Float32Array { throw failure; },
      free() { releases++; throw new Error('fill still borrowed'); },
    };
    assert.throws(() => collectFlatSymbolic(makeCollection({ fills: [item] })), error => error === failure);
    assert.strictEqual(releases, 1);
  });

  it('surfaces a release error on a filtered symbolic item (#14132)', () => {
    const item = poly('IfcWall', 43, 3, [0, 0, 1, 1]);
    const failure = new Error('polyline release failed');
    item.free = () => { throw failure; };
    assert.throws(() => collectFlatSymbolic(makeCollection({ polylines: [item] })), error => error === failure);
  });

  it('survives a structured clone: same ParseResult either side of the boundary', () => {
    const flat = collectFlatSymbolic(
      makeCollection({
        polylines: [poly('IfcAnnotation', 31, 3.5, [0, 0, 1, 1, 2, 0])],
        fills: [
          // NaN secondary angle = "no cross-hatch"; must still become null.
          fill('IfcAnnotation', 32, 3.5, Number.NaN),
          // NaN worldY = genuinely unresolvable elevation (issue #2256's
          // `Transform2D::unresolved()` sentinel), not "elevation 0" — this
          // must still fall back to the storey table.
          fill('IfcGridAxis', 33, Number.NaN, 1.25),
        ],
      }),
    );

    const hierarchy = { storeyElevations: new Map([[9, 7]]), elementToStorey: new Map([[33, 9]]) };
    const direct = buildParseResult(flat, hierarchy);
    const viaWorker = buildParseResult(structuredClone(flat), hierarchy);

    assert.deepStrictEqual(viaWorker, direct);
    // `assert.equal` is loose, so `undefined == null` — reach the hatching
    // explicitly first, or a missing bucket would pass the null assertion.
    const annotationHatch = direct.byStorey.get(3500)?.fills[0]?.hatching;
    assert.ok(annotationHatch, 'annotation fill bucketed at worldY 3.5');
    assert.strictEqual(annotationHatch.angleSecondary, null);
    // Non-finite (unresolvable) worldY falls back to the storey table
    // (elevation 7 → bucket key 7000) — the BOUNDING CONTROL for #2256:
    // trusting every worldY, not just finite ones, would wrongly bucket
    // this at key 0 (Math.round(NaN * 1000) is NaN, not 0) instead of
    // falling back.
    const gridHatch = direct.gridByStorey.get(7000)?.fills[0]?.hatching;
    assert.ok(gridHatch, 'grid fill bucketed via the storey-elevation fallback');
    assert.strictEqual(gridHatch.angleSecondary, 1.25);
  });

  // #12726: the wire says whether a fill is hatched, an authored solid colour
  // or unstyled; black is not a stand-in for "unstyled".
  it('carries the fill style kind through the flat flags', () => {
    const flat = collectFlatSymbolic(
      makeCollection({
        fills: [
          fill('IfcAnnotation', 41, 3.5, Number.NaN),
          fill('IfcAnnotation', 42, 3.5, Number.NaN, { hasHatching: false, hasSolid: true, fillR: 0, fillG: 0, fillB: 0 }),
          fill('IfcAnnotation', 43, 3.5, Number.NaN, { hasHatching: false, hasSolid: false, fillR: 0, fillG: 0, fillB: 0 }),
        ],
      }),
    );
    const kinds = buildParseResult(flat, {}).byStorey.get(3500)?.fills.map((f) => [f.ownerId, f.styleKind]);
    assert.deepStrictEqual(kinds, [[41, 'hatch'], [42, 'solid'], [43, 'none']]);
  });

  // Issue #2256: worldY === 0 is a legitimate elevation (a ground floor is
  // commonly at Y=0), not a signal that the elevation could not be
  // resolved. Previously `primitiveWorldY !== 0` sent every such annotation
  // to the storey-table fallback; with no resolvable storey (the
  // 3DEXPERIENCE / IfcPlusPlus exports this priority order was written
  // for) it then landed in the loose bucket instead of its own storey.
  it('buckets an annotation at worldY exactly 0 by its own elevation, not the loose bucket, even with no resolvable storey', () => {
    const flat = collectFlatSymbolic(
      makeCollection({
        polylines: [poly('IfcAnnotation', 71, 0, [0, 0, 1, 1])],
      }),
    );
    // No spatial hierarchy at all — mirrors the "SpatialHierarchyBuilder
    // reports no storeys found" scenario from the issue.
    const hierarchy = { storeyElevations: new Map(), elementToStorey: new Map() };

    const result = buildParseResult(flat, hierarchy);

    assert.strictEqual(result.loose.length, 0, 'must not fall through to the loose bucket');
    const bucket = result.byStorey.get(0);
    assert.ok(bucket, 'worldY 0 must bucket at key 0');
    assert.strictEqual(bucket?.storeyElevation, 0);
    assert.strictEqual(bucket?.lines.length, 1);
  });
});

/**
 * The Rust extractor decodes annotation text at the parse boundary
 * (`AttributeValue::from_token` → `decode_ifc_string`, #2394), so this side
 * must NOT decode again. Correct decoding is not idempotent: it collapses `\\`
 * a second time. Making the decoder idempotent instead is not an option — it
 * would have to treat an authored, still-doubled `\\` and an already-decoded
 * `\` alike, which is exactly the ambiguity #2323 removed.
 */
describe('buildParseResult text content', () => {
  const flatFor = (content: string) =>
    collectFlatSymbolic(makeCollection({ texts: [text('IfcAnnotation', 51, 3, content)] }));
  const firstText = (content: string) =>
    buildParseResult(flatFor(content), {}).byStorey.get(3000)?.texts[0];

  it('renders an already-decoded label verbatim, adjacent backslashes included', () => {
    // The authored UNC path `\\server\share`, as the parse path stores it.
    const label = '\\\\server\\share';
    assert.strictEqual(firstText(label)?.content, label);
  });

  it('does not re-run the STEP decoder over the label', () => {
    // A literal that still looks like a directive is text, not an escape: the
    // producer already resolved every real directive.
    assert.strictEqual(firstText('caf\\X2\\00E9\\X0\\')?.content, 'caf\\X2\\00E9\\X0\\');
    // BOUNDING CONTROL: real non-ASCII content still crosses intact, so a
    // "fix" that dropped or mangled the content would not pass here.
    assert.strictEqual(firstText('café')?.content, 'café');
  });

  it('still splits multi-line labels', () => {
    const both = buildParseResult(flatFor('A\nB'), {}).byStorey.get(3000)?.texts;
    assert.deepStrictEqual(both?.map((t) => t.content), ['A', 'B']);
  });
});
