// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a grid axis that bends crosses another one (#15595). Straight axes
//! never come here: `grid` intersects those as two lines.

use crate::math::tol;
use crate::{Point2, Point3, Vector2};

/// Most pairs of segments compared for one intersection: a full circle against
/// thousands of points. Past it the intersection is refused, not guessed.
const MAX_SEGMENT_PAIRS: usize = 1 << 20;

/// One straight piece, with a unit direction. A `length` that is not positive
/// marks a piece the offset has used up.
struct Segment {
    start: Point2<f64>,
    dir: Vector2<f64>,
    length: f64,
}

/// The pieces of one axis, in the axis' own sense.
pub(super) struct Course {
    segments: Vec<Segment>,
    /// The axis ends where it starts, so it has no ends to run on from.
    closed: bool,
}

/// Where two axes cross, and the direction of the first one there.
pub(super) struct Crossing {
    pub(super) point: Point2<f64>,
    pub(super) tangent: Vector2<f64>,
}

/// The axes cross more than once. IfcGrid calls such a grid invalid, and
/// nothing in the file says which crossing is meant.
struct Ambiguous;

/// Whether every point lies on the line from the first point along `chord`.
pub(super) fn is_straight(points: &[Point3<f64>], chord: Vector2<f64>) -> bool {
    let Some(start) = points.first() else { return false };
    let limit = tol::ANGLE_EPS * chord.norm_squared();
    points.iter().all(|p| chord.perp(&Vector2::new(p.x - start.x, p.y - start.y)).abs() <= limit)
}

impl Course {
    /// `None` when fewer than two distinct points remain, or when a piece is
    /// too long to measure.
    pub(super) fn new(points: impl IntoIterator<Item = Point2<f64>>) -> Option<Self> {
        let mut points = points.into_iter();
        let first = points.next()?;
        let mut last = first;
        let mut segments = Vec::new();
        for point in points {
            let step = point - last;
            let length = step.norm();
            if !length.is_finite() {
                return None;
            }
            if length < tol::LENGTH_ZERO_EPS {
                continue;
            }
            segments.push(Segment { start: last, dir: step / length, length });
            last = point;
        }
        let closed = segments.len() > 2 && (last - first).norm() < tol::LENGTH_ZERO_EPS;
        (!segments.is_empty()).then_some(Self { segments, closed })
    }

    /// The course moved `by` to its left. Neighbouring pieces keep meeting, at
    /// the mitre point. `None` where the axis turns straight back on itself.
    pub(super) fn offset(mut self, by: f64) -> Option<Self> {
        if by == 0.0 {
            return Some(self);
        }
        let count = self.segments.len();
        let mut corners = Vec::with_capacity(count + 1);
        for i in 0..=count {
            let before = match i {
                0 if self.closed => self.segments.last(),
                0 => None,
                _ => self.segments.get(i - 1),
            };
            let after = match self.segments.get(i) {
                None if self.closed => self.segments.first(),
                next => next,
            };
            let corner = match (self.segments.get(i), before) {
                (Some(next), _) => next.start,
                (None, Some(last)) => last.start + last.dir * last.length,
                (None, None) => return None,
            };
            let shift = match (before, after) {
                (Some(a), Some(b)) => mitre(a.dir, b.dir)?,
                (Some(end), None) | (None, Some(end)) => left(end.dir),
                (None, None) => return None,
            };
            corners.push(corner + shift * by);
        }
        for (segment, ends) in self.segments.iter_mut().zip(corners.windows(2)) {
            segment.start = ends[0];
            segment.length = (ends[1] - ends[0]).dot(&segment.dir);
        }
        Some(self)
    }

    /// The part of piece `i` that counts, as distances from its start.
    /// `extended` lets the two end pieces of an open course run on.
    fn range(&self, i: usize, extended: bool) -> (f64, f64) {
        let length = self.segments[i].length;
        let slack = tol::PARAM_EPS * length;
        let runs_on = extended && !self.closed;
        let from = if runs_on && i == 0 { f64::NEG_INFINITY } else { -slack };
        let to = if runs_on && i + 1 == self.segments.len() { f64::INFINITY } else { length + slack };
        (from, to)
    }

    /// Whether two pieces are the same one or share a corner.
    fn touch(&self, a: usize, b: usize) -> bool {
        let apart = a.abs_diff(b);
        apart <= 1 || (self.closed && apart + 1 == self.segments.len())
    }
}

/// The one point where the axes cross: along their drawn length if they do
/// there, else with their ends run on straight, as two straight axes are read.
/// `None` when they never cross, or cross more than once.
pub(super) fn crossing(first: &Course, second: &Course) -> Option<Crossing> {
    if first.segments.len().saturating_mul(second.segments.len()) > MAX_SEGMENT_PAIRS {
        return None;
    }
    match only_crossing(first, second, false) {
        Ok(None) => only_crossing(first, second, true).ok().flatten(),
        found => found.ok().flatten(),
    }
}

fn only_crossing(first: &Course, second: &Course, extended: bool) -> Result<Option<Crossing>, Ambiguous> {
    let mut found: Option<(usize, usize, Crossing)> = None;
    for (i, a) in first.segments.iter().enumerate().filter(|(_, a)| a.length > 0.0) {
        let (a_from, a_to) = first.range(i, extended);
        for (j, b) in second.segments.iter().enumerate().filter(|(_, b)| b.length > 0.0) {
            let sine = a.dir.perp(&b.dir);
            if sine.abs() < tol::PARALLEL_EPS {
                continue;
            }
            let gap = b.start - a.start;
            let (along_a, along_b) = (gap.perp(&b.dir) / sine, gap.perp(&a.dir) / sine);
            let (b_from, b_to) = second.range(j, extended);
            if !(along_a >= a_from && along_a <= a_to && along_b >= b_from && along_b <= b_to) {
                continue;
            }
            let point = a.start + a.dir * along_a;
            match &found {
                None => found = Some((i, j, Crossing { point, tangent: a.dir })),
                // A crossing at a corner is met once per piece that ends there.
                Some((at_i, at_j, met)) => {
                    let same = tol::CURVE_JUNCTION_EPS * a.length.max(b.length);
                    let at_corner = first.touch(*at_i, i) && second.touch(*at_j, j);
                    if !(at_corner && (point - met.point).norm() <= same) {
                        return Err(Ambiguous);
                    }
                }
            }
        }
    }
    Ok(found.map(|(_, _, crossing)| crossing))
}

/// The unit normal 90 degrees anti-clockwise from a unit direction.
fn left(dir: Vector2<f64>) -> Vector2<f64> {
    Vector2::new(-dir.y, dir.x)
}

/// How far a corner moves when both its pieces move one unit to their left.
fn mitre(before: Vector2<f64>, after: Vector2<f64>) -> Option<Vector2<f64>> {
    let opening = 1.0 + before.dot(&after);
    (opening > tol::ANGLE_EPS).then(|| (left(before) + left(after)) / opening)
}
