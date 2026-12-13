/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';

/** CCW axis-aligned rectangle as a flat ring. */
function rectCcw(x0, y0, x1, y1) {
  return [x0, y0, x1, y0, x1, y1, x0, y1];
}

/** Covered area read back ACROSS the boundary: sum of signed ring areas. */
function coveredArea(set) {
  const coords = set.coords();
  const lengths = set.ringLengths();
  let at = 0;
  let total = 0;
  for (const n of lengths) {
    let a = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      a += coords[(at + i) * 2] * coords[(at + j) * 2 + 1]
        - coords[(at + j) * 2] * coords[(at + i) * 2 + 1];
    }
    total += a / 2;
    at += n;
  }
  return total;
}

/** A box mesh as flat f64 positions + indices. */
function boxMesh(x0, y0, z0, x1, y1, z1) {
  const positions = Float64Array.from([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = Uint32Array.from([
    0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
  ]);
  return { positions, indices };
}

/**
 * 2D boolean contour sets (#1863) and splitMeshByZones (#2508) across the
 * real WASM boundary.
 */
export function run2dAndZoneContracts({
  Contours2D,
  union2d,
  difference2d,
  intersection2d,
  resolve2d,
  meshOutline2d,
  splitMeshByZones,
  test,
}) {
  console.log('\n📋 2D boolean contour sets');

  function contours(...rings) {
    const coords = Float64Array.from(rings.flat());
    const lengths = Uint32Array.from(rings.map((r) => r.length / 2));
    return new Contours2D(coords, lengths);
  }

  test('Contours2D rejects coords that disagree with ringLengths', () => {
    assert.throws(
      () => new Contours2D(Float64Array.from(rectCcw(0, 0, 1, 1)), Uint32Array.from([5])),
      /ringLengths/,
      'a length mismatch must throw, not silently truncate the ring',
    );
  });

  test('the constructor drops degenerate rings so accessors stay consistent', () => {
    const coords = Float64Array.from([
      0, 0, 1, 0,
      ...rectCcw(0, 0, 1, 1),
    ]);
    const set = new Contours2D(coords, Uint32Array.from([2, 4]));
    try {
      assert.equal(set.ringCount, 1, 'the 2-vertex ring must be dropped');
      assert.equal(set.isEmpty, false);
      assert.ok(Math.abs(coveredArea(set) - 1) < 1e-9);
    } finally {
      set.free();
    }

    const empty = new Contours2D(Float64Array.from([0, 0, 1, 0]), Uint32Array.from([2]));
    try {
      assert.equal(empty.ringCount, 0, 'an all-degenerate set holds no rings');
      assert.equal(empty.isEmpty, true, 'isEmpty must agree with the dropped ring');
      assert.equal(empty.bounds(), undefined, 'bounds() must agree with isEmpty');
    } finally {
      empty.free();
    }

    const collinear = new Contours2D(
      Float64Array.from([0, 0, 1, 0, 2, 0]),
      Uint32Array.from([3]),
    );
    try {
      assert.equal(collinear.ringCount, 0, 'a zero-area ring must be dropped');
      assert.equal(collinear.isEmpty, true);
      assert.equal(collinear.bounds(), undefined, 'bounds() must not span a dropped ring');
    } finally {
      collinear.free();
    }
  });

  test('coords/ringLengths round-trip the constructor across the boundary', () => {
    const ring = rectCcw(0, 0, 2, 3);
    const set = contours(ring);
    try {
      assert.deepEqual(Array.from(set.coords()), ring);
      assert.deepEqual(Array.from(set.ringLengths()), [4]);
      assert.equal(set.ringCount, 1);
      assert.equal(set.isEmpty, false);
      assert.equal(set.shapeCount, 0);
    } finally {
      set.free();
    }
  });

  test('difference2d keeps every disjoint island', () => {
    const bar = contours(rectCcw(0, 0, 10, 1));
    const cutter = contours(rectCcw(4, -1, 6, 2));
    const out = difference2d(bar, cutter);
    try {
      assert.equal(out.shapeCount, 2, 'both remnants must survive');
      assert.deepEqual(Array.from(out.shapeOffsets()), [0, 1]);
      assert.ok(Math.abs(coveredArea(out) - 8) < 1e-9, `area ${coveredArea(out)}`);
    } finally {
      out.free();
      cutter.free();
      bar.free();
    }
  });

  test('difference2d punches a hole and reports the holed shape as one region', () => {
    const outer = contours(rectCcw(0, 0, 10, 10));
    const inner = contours(rectCcw(4, 4, 6, 6));
    const holed = difference2d(outer, inner);
    try {
      assert.equal(holed.shapeCount, 1);
      assert.equal(holed.ringCount, 2, 'outer boundary + hole');
      assert.deepEqual(Array.from(holed.shapeOffsets()), [0]);
      assert.ok(Math.abs(coveredArea(holed) - 96) < 1e-9, `area ${coveredArea(holed)}`);
      const bounds = holed.bounds();
      assert.deepEqual(Array.from(bounds), [0, 0, 10, 10]);
      assert.deepEqual(Array.from(holed.ring(0)), Array.from(holed.coords()).slice(0, 8));
      assert.equal(holed.ring(2), undefined, 'out-of-range ring index');
    } finally {
      holed.free();
      inner.free();
      outer.free();
    }
  });

  test('intersection2d clips to the shared region', () => {
    const a = contours(rectCcw(0, 0, 2, 2));
    const b = contours(rectCcw(1, 1, 3, 3));
    const out = intersection2d(a, b);
    try {
      assert.equal(out.shapeCount, 1);
      assert.ok(Math.abs(coveredArea(out) - 1) < 1e-9);
    } finally {
      out.free();
      b.free();
      a.free();
    }
  });

  test('an empty operand has a defined answer, not a crash', () => {
    const a = contours(rectCcw(0, 0, 1, 1));
    const empty = new Contours2D(new Float64Array(), new Uint32Array());
    const u = union2d(empty, a);
    const d = difference2d(empty, a);
    const i = intersection2d(a, empty);
    try {
      assert.equal(empty.isEmpty, true);
      assert.equal(empty.bounds(), undefined);
      assert.ok(Math.abs(coveredArea(u) - 1) < 1e-9, 'union with empty is identity');
      assert.equal(d.isEmpty, true, 'nothing minus something is nothing');
      assert.equal(i.isEmpty, true, 'intersection with empty is empty');
    } finally {
      i.free();
      d.free();
      u.free();
      empty.free();
      a.free();
    }
  });

  test('Contours2D.fromMeshOutline feeds a real meshOutline2d result into a boolean', () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const indices = Uint32Array.from([0, 1, 2, 0, 2, 3]);
    const outline = meshOutline2d(positions, indices, 2, false);
    assert.ok(outline, 'meshOutline2d must produce a footprint');

    const adopted = Contours2D.fromMeshOutline(outline);
    const resolved = resolve2d(adopted);
    const cutter = contours(rectCcw(0.25, -1, 0.75, 2));
    const cut = difference2d(adopted, cutter);
    try {
      assert.equal(adopted.ringCount, outline.contourCount, 'every ring must be adopted');
      assert.ok(Math.abs(coveredArea(resolved) - 1) < 1e-6, 'outline area survives adoption');
      assert.equal(cut.shapeCount, 2, 'the strip splits the footprint in two');
      assert.ok(Math.abs(coveredArea(cut) - 0.5) < 1e-6, `area ${coveredArea(cut)}`);
    } finally {
      cut.free();
      cutter.free();
      resolved.free();
      adopted.free();
      outline.free();
    }
  });

  test('operations return new handles and leave their operands usable', () => {
    const a = contours(rectCcw(0, 0, 2, 2));
    const b = contours(rectCcw(1, 1, 3, 3));
    const first = union2d(a, b);
    first.free();
    const second = union2d(a, b);
    try {
      assert.ok(Math.abs(coveredArea(second) - 7) < 1e-9, 'operands survive an op + free');
      assert.ok(Math.abs(coveredArea(a) - 4) < 1e-9, 'union2d must not mutate its subject');
    } finally {
      second.free();
      b.free();
      a.free();
    }
  });

  // ===== splitMeshByZones across the real WASM boundary (#2508) =====
  test('splitMeshByZones cuts a wall at a known fraction and the pieces add up', () => {
    const { positions, indices } = boxMesh(0, 0, 0, 6, 1, 1);
    const zones = Float64Array.from([
      0.5, 0.5, 0.5, 3, 4, 4, 0,
      4.5, 0.5, 0.5, 5, 4, 4, 0,
    ]);
    const split = splitMeshByZones(positions, indices, zones);
    try {
      assert.ok(Math.abs(split.wholeVolume - 6) < 1e-9, `whole volume ${split.wholeVolume}`);
      assert.ok(split.sumErrorRel < 1e-9, `pieces do not sum to the whole: ${split.sumErrorRel}`);
      const byZone = new Map();
      for (let i = 0; i < split.pieceCount; i++) {
        const piece = split.piece(i);
        try {
          byZone.set(piece.zoneIndex, piece.volume);
          assert.ok(piece.positions.length > 0 && piece.indices.length > 0, 'piece has geometry');
        } finally {
          piece.free();
        }
      }
      assert.ok(Math.abs(byZone.get(0) - 2) < 1e-9, `zone 0 got ${byZone.get(0)}`);
      assert.ok(Math.abs(byZone.get(1) - 4) < 1e-9, `zone 1 got ${byZone.get(1)}`);
    } finally {
      split.free();
    }
  });

  test('splitMeshByZones keeps an element no zone reaches, as the remainder', () => {
    const { positions, indices } = boxMesh(0, 0, 0, 6, 1, 1);
    const zones = Float64Array.from([100, 0, 0, 2, 2, 2, 0]);
    const split = splitMeshByZones(positions, indices, zones);
    try {
      assert.equal(split.pieceCount, 1);
      const piece = split.piece(0);
      try {
        assert.equal(piece.zoneIndex, -1);
        assert.ok(Math.abs(piece.volume - 6) < 1e-9);
      } finally {
        piece.free();
      }
    } finally {
      split.free();
    }
  });

  test('splitMeshByZones cuts by a prism footprint, not by its bounding box', () => {
    const { positions, indices } = boxMesh(0, 0, 0, 6, 1, 1);
    const zones = Float64Array.from([3, 0.5, 0.5, 6, 4, 1, 0]);
    const split = splitMeshByZones(
      positions,
      indices,
      zones,
      Float64Array.from([0, 0, 6, 0, 0, 1]),
      Uint32Array.from([3]),
    );
    try {
      const piece = split.piece(0);
      try {
        assert.equal(piece.zoneIndex, 0);
        assert.ok(Math.abs(piece.volume - 3) < 1e-6, `prism piece is ${piece.volume} m3, expected 3`);
      } finally {
        piece.free();
      }
      assert.ok(split.sumErrorRel < 1e-9, `sum error ${split.sumErrorRel}`);
    } finally {
      split.free();
    }
  });
}
