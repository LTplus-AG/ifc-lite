// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type Point = [f64; 2];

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

fn clip(poly: &[Point], distance: impl Fn(Point) -> f64) -> Vec<Point> {
    let mut result = Vec::new();
    let Some(&last) = poly.last() else {
        return result;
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
    result
}

pub(crate) fn clip_rect(poly: &[Point], min: Point, max: Point) -> Vec<Point> {
    let poly = clip(poly, |p| p[0] - min[0]);
    let poly = clip(&poly, |p| max[0] - p[0]);
    let poly = clip(&poly, |p| p[1] - min[1]);
    clip(&poly, |p| max[1] - p[1])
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
    area: f64,
}

impl ConvexUnion {
    pub(crate) fn add(
        &mut self,
        mut polygon: Vec<Point>,
        mut spend: impl FnMut(usize) -> Result<(), String>,
    ) -> Result<(), String> {
        let area = signed_area(&polygon);
        if area == 0.0 {
            return Ok(());
        }
        if area < 0.0 {
            polygon.reverse();
        }
        let mut pending = vec![polygon];
        for covered in &self.pieces {
            let mut remainder = Vec::new();
            for piece in pending {
                // A supporting edge that leaves the entire piece outside also
                // handles the common case of triangles sharing only a boundary.
                spend(covered.len().saturating_mul(piece.len()))?;
                if edges(covered).any(|(a, b)| piece.iter().all(|&p| side(a, b, p) <= 0.0))
                    || edges(&piece).any(|(a, b)| covered.iter().all(|&p| side(a, b, p) <= 0.0))
                {
                    remainder.push(piece);
                    continue;
                }

                // Peel off the part outside each half-plane. The part that
                // survives every inside cut is already represented in the union.
                let mut inside = piece;
                for (a, b) in edges(covered) {
                    spend(inside.len())?;
                    let outside = clip(&inside, |p| -side(a, b, p));
                    if signed_area(&outside) > 0.0 {
                        remainder.push(outside);
                    }
                    inside = clip(&inside, |p| side(a, b, p));
                    if inside.len() < 3 {
                        break;
                    }
                }
            }
            pending = remainder;
            if pending.is_empty() {
                break;
            }
        }
        self.area += pending.iter().map(|piece| signed_area(piece)).sum::<f64>();
        self.pieces.extend(pending);
        Ok(())
    }

    pub(crate) fn area(&self) -> f64 {
        self.area
    }
}
