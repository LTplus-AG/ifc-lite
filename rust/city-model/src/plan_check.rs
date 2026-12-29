// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The checks that emitted f32 geometry has to pass in a flat projection: rings
//! keep their gaps and areas, and triangles do not lie on top of each other.
//! `ifc-lite-context` compiles this same file, so it uses only `std`.

pub(crate) type P2 = [f64; 2];

/// Narrowest gap that rounding may leave, in units of the largest movement.
/// Rounding then changes no gap by more than a few percent.
const MIN_GAP: f64 = 50.0;

/// A detail whose whole outline is shorter than this share of its ring, along
/// each axis, is too small to see on that ring: a 0.1 mm bevel on a building.
const INVISIBLE_DETAIL: f64 = 1e-5;

/// Largest change of a ring's area. Gaps of `MIN_GAP` stay below it.
const RING_AREA_TOLERANCE: f64 = 5e-2;

/// Relative size of f64 noise in a source coordinate difference.
const NOISE: f64 = 1e-12;

/// Smallest movement to reckon with, as a share of the shape's extent. Far above
/// f64 noise and far below any detail, also on an axis that rounding left alone.
const LEAST_MOVEMENT: f64 = 1e-9;

/// Candidate pairs to test for one shape, under a second of work.
pub(crate) const MAX_TESTS: usize = 50_000_000;

/// The shape needs more memory or work to check than the limits allow.
#[derive(Debug)]
pub(crate) struct TooLarge;

pub(crate) fn cross(o: P2, a: P2, b: P2) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

pub(crate) fn bounds(points: impl IntoIterator<Item = P2>) -> [f64; 4] {
    let empty = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    points.into_iter().fold(empty, |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])])
}

/// What to measure each axis of a shape in: how far rounding moved it there.
pub(crate) fn units(points: impl IntoIterator<Item = P2>, moved: P2) -> P2 {
    let all = bounds(points);
    [0, 1].map(|k| moved[k].max((all[k + 2] - all[k]) * LEAST_MOVEMENT).max(f64::MIN_POSITIVE))
}

/// A uniform grid of bins over boxes, so that only neighbours are compared.
pub(crate) struct Bins {
    min: P2,
    per_unit: P2,
    pub(crate) size: usize,
    /// Where each bin starts in `items`, plus the end.
    start: Vec<u32>,
    items: Vec<u32>,
}

impl Bins {
    pub(crate) fn new(count: usize, box_of: impl Fn(usize) -> [f64; 4], max_bytes: usize) -> Result<Self, TooLarge> {
        u32::try_from(count).map_err(|_| TooLarge)?;
        let all = (0..count).map(&box_of).fold(bounds([]), |a, b| {
            [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
        });
        let size = ((count as f64).sqrt().ceil() as usize).clamp(1, 2048);
        let per_unit = [0, 1].map(|k| {
            let extent = all[k + 2] - all[k];
            if extent > 0.0 { size as f64 / extent } else { 0.0 }
        });
        let mut bins = Self { min: [all[0], all[1]], per_unit, size, start: Vec::new(), items: Vec::new() };
        // Offsets are u32 even on native hosts. Budget in slots before summing
        // so neither the entry count nor the byte conversion can wrap on wasm32.
        let offsets = size * size + 1;
        let capacity = (max_bytes / size_of::<u32>()).checked_sub(offsets).ok_or(TooLarge)?.min(u32::MAX as usize);
        let mut entries = 0usize;
        for i in 0..count {
            entries = entries.checked_add(bins.cells(box_of(i)).count()).ok_or(TooLarge)?;
            if entries > capacity {
                return Err(TooLarge);
            }
        }
        let mut start = vec![0u32; offsets];
        for i in 0..count {
            for cell in bins.cells(box_of(i)) {
                start[cell] += 1;
            }
        }
        // Running ends, which the filling below turns into starts.
        let mut end = 0;
        for s in &mut start {
            end += *s;
            *s = end;
        }
        let mut items = vec![0u32; entries];
        for i in 0..count {
            for cell in bins.cells(box_of(i)) {
                start[cell] -= 1;
                items[start[cell] as usize] = i as u32;
            }
        }
        bins.start = start;
        bins.items = items;
        Ok(bins)
    }

    pub(crate) fn cells(&self, b: [f64; 4]) -> impl Iterator<Item = usize> + use<> {
        let index = |v: f64, k: usize| (((v - self.min[k]) * self.per_unit[k]).max(0.0) as usize).min(self.size - 1);
        let (x0, y0, x1, y1) = (index(b[0], 0), index(b[1], 1), index(b[2], 0), index(b[3], 1));
        let size = self.size;
        (y0..=y1).flat_map(move |y| (x0..=x1).map(move |x| y * size + x))
    }

    pub(crate) fn at(&self, cell: usize) -> &[u32] {
        &self.items[self.start[cell] as usize..self.start[cell + 1] as usize]
    }

    /// Charge the entire cell before `first_overlap` compares any pair of it.
    pub(crate) fn candidates(&self, cell: usize, remaining: &mut usize) -> Result<&[u32], TooLarge> {
        let items = self.at(cell);
        // Use the wasm32 width on every target. Overflow is already above MAX_TESTS.
        let n = u32::try_from(items.len()).map_err(|_| TooLarge)?;
        let cost = (n.checked_mul(n).ok_or(TooLarge)? / 2) as usize;
        *remaining = remaining.checked_sub(cost).ok_or(TooLarge)?;
        Ok(items)
    }
}

/// Whether two triangles share more than a strip `tolerance` wide. Triangles
/// that meet along an edge or in a corner do not.
pub(crate) fn overlap(a: &[P2; 3], b: &[P2; 3], tolerance: f64) -> bool {
    // Two triangles are apart exactly when one edge has the whole other
    // triangle on its outer side.
    let separates = |t: &[P2; 3], other: &[P2; 3]| {
        let side = cross(t[0], t[1], t[2]).signum();
        (0..3).any(|i| {
            let (u, v) = (t[i], t[(i + 1) % 3]);
            let limit = tolerance * (v[0] - u[0]).hypot(v[1] - u[1]);
            other.iter().all(|&p| side * cross(u, v, p) <= limit)
        })
    };
    !separates(a, b) && !separates(b, a)
}

/// Whether a triangle is no wider than `tolerance`.
fn narrow(t: &[P2; 3], tolerance: f64) -> bool {
    let edge = |i: usize| (t[(i + 1) % 3][0] - t[i][0]).hypot(t[(i + 1) % 3][1] - t[i][1]);
    cross(t[0], t[1], t[2]).abs() <= tolerance * edge(0).max(edge(1)).max(edge(2))
}

/// The first two triangles that cover the same ground by more than a strip
/// `tolerance` wide. Triangles narrower than that cover none.
pub(crate) fn first_overlap(
    count: usize,
    triangle: impl Fn(usize) -> [P2; 3],
    tolerance: f64,
    max_bytes: usize,
) -> Result<Option<(usize, usize)>, TooLarge> {
    let all = bounds((0..count).flat_map(&triangle));
    let tolerance = tolerance.max(NOISE * (all[2] - all[0]).max(all[3] - all[1]));
    let bins = Bins::new(count, |i| bounds(triangle(i)), max_bytes)?;
    let mut remaining = MAX_TESTS;
    for cell in 0..bins.size * bins.size {
        let items = bins.candidates(cell, &mut remaining)?;
        for (k, &i) in items.iter().enumerate() {
            let a = triangle(i as usize);
            if narrow(&a, tolerance) {
                continue;
            }
            if let Some(&j) = items[k + 1..].iter().find(|&&j| {
                let b = triangle(j as usize);
                !narrow(&b, tolerance) && overlap(&a, &b, tolerance)
            }) {
                return Ok(Some((i as usize, j as usize)));
            }
        }
    }
    Ok(None)
}

/// Whether a lattice certainly covers no ground twice. Read in the directions of
/// its average cell, every cell of a real survey grid steps forward, and a map
/// that always steps forward never returns to the same place. `false` only says
/// that the triangles have to be compared.
pub(crate) fn steps_forward(width: usize, height: usize, at: impl Fn(usize) -> P2) -> bool {
    let sub = |a: P2, b: P2| [a[0] - b[0], a[1] - b[1]];
    let last = width * height - 1;
    let mean = |a: P2, b: P2, steps: usize| [0, 1].map(|k| (a[k] + b[k]) / (2 * steps) as f64);
    let u = mean(sub(at(width - 1), at(0)), sub(at(last), at(last + 1 - width)), width - 1);
    let v = mean(sub(at(last + 1 - width), at(0)), sub(at(last), at(width - 1)), height - 1);
    let det = u[0] * v[1] - u[1] * v[0];
    if det == 0.0 || !det.is_finite() {
        return false;
    }
    let local = |d: P2| [(d[0] * v[1] - d[1] * v[0]) / det, (u[0] * d[1] - u[1] * d[0]) / det];
    let forward = |along: P2, down: P2| {
        let (c, r) = (local(along), local(down));
        let mixed = c[1] + r[0];
        c[0] > 0.0 && r[1] > 0.0 && 4.0 * c[0] * r[1] > mixed * mixed * (1.0 + 1e-9)
    };
    (0..height - 1).all(|row| {
        (0..width - 1).all(|col| {
            let i = row * width + col;
            let [a, b, c, d] = [at(i), at(i + 1), at(i + width), at(i + width + 1)];
            forward(sub(b, a), sub(c, a)) && forward(sub(d, c), sub(d, b))
        })
    })
}

/// Whether rounded rings still show what the source rings show. `moved` is the
/// largest movement along each axis, and everything is measured in it. The axes
/// may therefore have different units, such as degrees and metres.
///
/// A ring may lose a detail that is invisible on that ring. It may not lose its
/// own area, a slit, or the distance to another ring.
pub(crate) fn rings_hold(source: &[Vec<P2>], rounded: &[Vec<P2>], moved: P2, max_bytes: usize) -> Result<bool, TooLarge> {
    if moved == [0.0; 2] {
        return Ok(true);
    }
    let all = bounds(source.iter().flatten().copied());
    let unit = units(source.iter().flatten().copied(), moved);
    let scaled = |rings: &[Vec<P2>]| -> Vec<Vec<P2>> {
        rings.iter().map(|r| r.iter().map(|p| [0, 1].map(|k| (p[k] - all[k]) / unit[k])).collect()).collect()
    };
    let (source, rounded) = (scaled(source), scaled(rounded));
    let area = |r: &[P2]| (0..r.len()).map(|i| cross(r[0], r[i], r[(i + 1) % r.len()])).sum::<f64>() / 2.0;
    // Distance along each ring up to every vertex, and around it at the end. Kept
    // per axis, so that a wall's height does not make its plan detail look small.
    let walked: Vec<Vec<P2>> = source
        .iter()
        .map(|r| {
            let mut sum = [0.0; 2];
            std::iter::once(sum)
                .chain((0..r.len()).map(|i| {
                    let (a, b) = (r[i], r[(i + 1) % r.len()]);
                    sum = [0, 1].map(|k| sum[k] + (b[k] - a[k]).abs());
                    sum
                }))
                .collect()
        })
        .collect();
    for ((before, after), walked) in source.iter().zip(&rounded).zip(&walked) {
        let (was, is) = (area(before), area(after));
        let around = walked[before.len()];
        let flat = was.abs() <= NOISE * around[0] * around[1];
        if !flat && (is - was).abs() > RING_AREA_TOLERANCE * was.abs() {
            return Ok(false);
        }
    }
    let edges: Vec<(usize, usize)> =
        source.iter().enumerate().flat_map(|(r, ring)| (0..ring.len()).map(move |i| (r, i))).collect();
    let ends = |e: usize| {
        let (r, i) = edges[e];
        (source[r][i], source[r][(i + 1) % source[r].len()])
    };
    let bins = Bins::new(edges.len(), |e| bounds([ends(e).0, ends(e).1]), max_bytes)?;
    let touching = NOISE * source.iter().flatten().flatten().copied().fold(0.0, f64::max);
    let mut tests = 0usize;
    for &(ring, at) in &edges {
        let p = source[ring][at];
        for cell in bins.cells([p[0] - MIN_GAP, p[1] - MIN_GAP, p[0] + MIN_GAP, p[1] + MIN_GAP]) {
            tests += bins.at(cell).len();
            if tests > MAX_TESTS {
                return Err(TooLarge);
            }
            for &e in bins.at(cell) {
                let (a, b) = ends(e as usize);
                if p == a || p == b {
                    continue;
                }
                let (d, q) = ([b[0] - a[0], b[1] - a[1]], [p[0] - a[0], p[1] - a[1]]);
                let length = d[0].hypot(d[1]);
                let t = if length > 0.0 { ((q[0] * d[0] + q[1] * d[1]) / (length * length)).clamp(0.0, 1.0) } else { 0.0 };
                let gap = (q[0] - d[0] * t).hypot(q[1] - d[1] * t);
                // Parts that touch in the source stay touching.
                if gap >= MIN_GAP || gap <= touching {
                    continue;
                }
                let (other, i) = edges[e as usize];
                let walked = &walked[ring];
                let around = walked[source[ring].len()];
                let invisible = |back: bool| {
                    (0..2).all(|k| {
                        let between = (walked[at][k] - walked[i][k] - d[k].abs() * t).abs();
                        (if back { around[k] - between } else { between }) <= INVISIBLE_DETAIL * around[k]
                    })
                };
                if other != ring || !(invisible(false) || invisible(true)) {
                    return Ok(false);
                }
            }
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BYTES: usize = 1 << 26;

    /// #14219: 65,536 full-grid boxes need 2^32 entries on a 256 by 256 grid.
    /// Stop sizing at the memory limit, before the sum could wrap on wasm32.
    #[test]
    fn full_grid_stops_at_the_index_budget() {
        const N: usize = 65_536;
        let calls = std::cell::Cell::new(0);
        let boxes = |_| {
            calls.set(calls.get() + 1);
            // One pass for the extent, then at most 256 boxes fill 64 MiB.
            assert!(calls.get() <= N + 256, "continued after exhausting index budget");
            [0.0, 0.0, 1.0, 1.0]
        };
        assert!(Bins::new(N, boxes, BYTES).is_err());
    }

    #[test]
    fn triangles_that_only_touch_do_not_overlap() {
        let square: [[P2; 3]; 3] = [
            [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]],
            [[1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            [[0.0, 0.0], [1.0, 0.0], [0.5, -1.0]],
        ];
        assert!(first_overlap(3, |i| square[i], 0.0, BYTES).unwrap().is_none());
        for extra in [square[0], [[0.2, 0.2], [0.3, 0.2], [0.2, 0.3]], [[-1.0, 0.4], [2.0, 0.4], [2.0, 0.5]]] {
            let all = [square[0], square[1], square[2], extra];
            assert!(first_overlap(4, |i| all[i], 0.0, BYTES).unwrap().is_some());
        }
        assert!(first_overlap(3, |i| square[i], 0.0, 8).is_err());
    }

    #[test]
    fn a_strip_within_the_tolerance_is_not_an_overlap() {
        let pair = [[[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]], [[0.0, 0.001], [1.0, 0.001], [0.5, -1.0]]];
        assert!(first_overlap(2, |i| pair[i], 0.01, BYTES).unwrap().is_none());
        assert!(first_overlap(2, |i| pair[i], 0.0001, BYTES).unwrap().is_some());
        // A sliver inside a triangle is one too, whichever of them comes first.
        let sliver = [[[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]], [[0.1, 0.1], [0.4, 0.1], [0.1, 0.105]]];
        for order in [[0, 1], [1, 0]] {
            assert!(first_overlap(2, |i| sliver[order[i]], 0.01, BYTES).unwrap().is_none());
            assert!(first_overlap(2, |i| sliver[order[i]], 0.0001, BYTES).unwrap().is_some());
        }
    }

    #[test]
    fn only_a_lattice_that_steps_forward_is_certain() {
        let polar = |turn: f64| {
            move |i: usize| {
                let angle = turn.to_radians() * (i / 2) as f64 / 5.0;
                let radius = 1.0 + (i % 2) as f64;
                [radius * angle.cos(), radius * angle.sin()]
            }
        };
        assert!(steps_forward(2, 6, polar(60.0)));
        assert!(!steps_forward(2, 6, polar(450.0)));
    }

    #[test]
    fn a_ring_may_lose_a_bevel_but_not_a_slit_or_a_hole() {
        let outline = |width: f64, depth: f64| {
            vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [5.0 + width, 10.0], [5.0, 10.0 - depth], [5.0, 10.0], [0.0, 10.0]]
        };
        let held = |rings: &[Vec<P2>], moved: f64| rings_hold(rings, rings, [moved; 2], BYTES).unwrap();
        assert!(held(&[outline(1e-2, 5.0)], 1e-5));
        assert!(!held(&[outline(1e-2, 5.0)], 1e-3));
        assert!(held(&[outline(1e-5, 1e-5)], 1e-5));
        // Heights that round exactly do not hide a slit in the other axis.
        let slit = [outline(1e-2, 5.0)];
        assert!(!rings_hold(&slit, &slit, [1e-3, 0.0], BYTES).unwrap());
        assert!(rings_hold(&slit, &slit, [0.0, 1e-3], BYTES).unwrap());
        let hole = |size: f64| vec![[2.0, 2.0], [2.0, 2.0 + size], [2.0 + size, 2.0]];
        assert!(held(&[outline(1e-5, 1e-5), hole(1.0)], 1e-5));
        assert!(!held(&[outline(1e-5, 1e-5), hole(1e-5)], 1e-5));
    }
}
