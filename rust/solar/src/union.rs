// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type Point = [f64; 2];
const MAX_RETAINED_POLYGONS: usize = 64;
const MAX_RETAINED_POINTS: usize = 32;

fn side(a: Point, b: Point, p: Point) -> f64 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

fn signed_area(poly: &[Point]) -> f64 {
    poly.get(1..)
        .into_iter()
        .flat_map(|rest| rest.windows(2))
        .map(|edge| side(poly[0], edge[0], edge[1]))
        .sum::<f64>()
        * 0.5
}

fn clip(poly: &[Point], distance: impl Fn(Point) -> f64, result: &mut Vec<Point>) {
    result.clear();
    let Some(&last) = poly.last() else {
        return;
    };
    let mut prev = last;
    let mut from = distance(prev);
    for &point in poly {
        let to = distance(point);
        if (from < 0.0 && to > 0.0) || (from > 0.0 && to < 0.0) {
            let t = from / (from - to);
            result.push(std::array::from_fn(|i| prev[i] + (point[i] - prev[i]) * t));
        }
        if to >= 0.0 {
            result.push(point);
        }
        prev = point;
        from = to;
    }
}

fn recycle(pool: &mut Vec<Vec<Point>>, mut polygon: Vec<Point>) {
    if pool.len() < MAX_RETAINED_POLYGONS && (1..=MAX_RETAINED_POINTS).contains(&polygon.capacity()) {
        polygon.clear();
        pool.push(polygon);
    }
}

fn edges(poly: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    poly.iter()
        .copied()
        .zip(poly.iter().copied().cycle().skip(1))
        .filter(|(a, b)| a != b)
}

/// Accumulates the area of a union of convex polygons in either winding.
/// The callback charges the caller's work budget before processing each fragment.
#[derive(Default)]
pub(crate) struct ConvexUnion {
    pieces: Vec<Vec<Point>>,
    pending: Vec<Vec<Point>>,
    remainder: Vec<Vec<Point>>,
    pool: Vec<Vec<Point>>,
    // Only the first three rectangle passes write here. Each pass emits at
    // most two vertices per input vertex, starting with three vertices.
    clip: [Vec<Point>; 2],
    area: f64,
}

impl ConvexUnion {
    pub(crate) fn clear(&mut self) {
        for piece in self.pieces.drain(..) {
            recycle(&mut self.pool, piece);
        }
        // A dense cell can grow all three lists while it is active. Release
        // large list allocations and keep only bounded scratch for later cells.
        for list in [&mut self.pieces, &mut self.pending, &mut self.remainder] {
            if list.capacity() > MAX_RETAINED_POLYGONS {
                *list = Vec::new();
            }
        }
        self.area = 0.0;
    }

    pub(crate) fn add_rect(
        &mut self,
        triangle: &[Point; 3],
        min: Point,
        max: Point,
        spend: impl FnMut(usize) -> Result<(), String>,
    ) -> Result<(), String> {
        let [first, second] = &mut self.clip;
        clip(triangle, |p| p[0] - min[0], first);
        clip(first, |p| max[0] - p[0], second);
        clip(second, |p| p[1] - min[1], first);
        let mut polygon = self.pool.pop().unwrap_or_default();
        clip(first, |p| max[1] - p[1], &mut polygon);

        let area = signed_area(&polygon);
        if area == 0.0 {
            recycle(&mut self.pool, polygon);
            return Ok(());
        }
        if area < 0.0 {
            polygon.reverse();
        }
        self.pending.push(polygon);
        let result = self.subtract_covered(spend);
        if result.is_err() {
            self.pending.clear();
            self.remainder.clear();
        }
        result
    }

    fn subtract_covered(
        &mut self,
        mut spend: impl FnMut(usize) -> Result<(), String>,
    ) -> Result<(), String> {
        for covered in &self.pieces {
            for piece in self.pending.drain(..) {
                // A supporting edge that leaves the entire piece outside also
                // handles the common case of triangles sharing only a boundary.
                spend(covered.len().saturating_mul(piece.len()))?;
                if edges(covered).any(|(a, b)| piece.iter().all(|&p| side(a, b, p) <= 0.0))
                    || edges(&piece).any(|(a, b)| covered.iter().all(|&p| side(a, b, p) <= 0.0))
                {
                    self.remainder.push(piece);
                    continue;
                }

                // Peel off the part outside each half-plane. The part that
                // survives every inside cut is already represented in the union.
                let mut inside = piece;
                for (a, b) in edges(covered) {
                    spend(inside.len())?;
                    let mut outside = self.pool.pop().unwrap_or_default();
                    clip(&inside, |p| -side(a, b, p), &mut outside);
                    if signed_area(&outside) > 0.0 {
                        self.remainder.push(outside);
                    } else {
                        recycle(&mut self.pool, outside);
                    }
                    let mut clipped = self.pool.pop().unwrap_or_default();
                    clip(&inside, |p| side(a, b, p), &mut clipped);
                    recycle(&mut self.pool, inside);
                    inside = clipped;
                    if inside.len() < 3 {
                        break;
                    }
                }
                recycle(&mut self.pool, inside);
            }
            std::mem::swap(&mut self.pending, &mut self.remainder);
            if self.pending.is_empty() {
                break;
            }
        }
        self.area += self.pending.iter().map(|piece| signed_area(piece)).sum::<f64>();
        self.pieces.append(&mut self.pending);
        Ok(())
    }

    pub(crate) fn area(&self) -> f64 {
        self.area
    }
}
