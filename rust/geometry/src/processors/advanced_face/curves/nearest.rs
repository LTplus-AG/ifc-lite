// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a B-spline passes a point, or comes closest to it (#14574).
//!
//! Each knot span is one Bézier piece, and a piece lies within the hull of its
//! control points, weights included. That bounds how near it can come without
//! relying on samples or slopes: a piece that cannot come nearer than the
//! nearest place seen is left out, any other is halved until it is one place.

use std::cmp::Ordering;

/// A control point relative to the point searched for, and its weight. No weight
/// at all is a point that adds nothing.
pub(super) type Control = ([f64; 3], f64);

/// Work units, about one weighted mean of two points each, one search may take.
/// It stops there with the nearest place found so far, so its cost stays small at
/// any degree and count `parse_bspline_curve` admits. A cubic span takes at
/// most some thousands, so ordinary curves are searched whole.
pub(super) const MAX_WORK: u64 = 40_000_000;

/// A piece this small, relative to the farthest control point of its span, is one
/// place, unless it may still pass the point between its ends.
const PLACE_REL: f64 = 1e-14;

/// Places whose distances differ by less than this share are equally near. It
/// ends the search along an arc around the point.
const EQUAL_REL: f64 = 1e-9;

/// A number of zero or more as `digits * 2^power`, `digits` in `1..2` or zero.
/// Weights, knot shares and distances may be any size: as plain numbers their
/// products could vanish, and with them the ratio between two light points or
/// the whole length of a small span.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
struct Wide {
    // First, as the larger power is the larger number.
    power: i32,
    digits: f64,
}

/// Below and above every other number.
const ZERO: Wide = Wide { power: -(1 << 20), digits: 0.0 };
const ENDLESS: Wide = Wide { power: 1 << 20, digits: 1.0 };

impl Wide {
    /// `value * 2^power`. Anything not above zero is zero.
    fn new(value: f64, power: i32) -> Self {
        if value > 0.0 && value < f64::MIN_POSITIVE {
            return Self::new(value * power_of_two(64), power - 64);
        }
        if value > 0.0 {
            let bits = value.to_bits();
            let digits = f64::from_bits((bits & ((1 << 52) - 1)) | 1.0_f64.to_bits());
            Self { power: power + (bits >> 52) as i32 - 1023, digits }
        } else {
            ZERO
        }
    }

    fn is_zero(self) -> bool {
        self.digits == 0.0
    }

    fn times(self, factor: f64) -> Self {
        Self::new(self.digits * factor, self.power)
    }

    fn over(self, other: Self) -> Self {
        Self::new(self.digits / other.digits, self.power - other.power)
    }

    fn plus(self, other: Self) -> Self {
        let top = self.power.max(other.power);
        let sum = self.digits * power_of_two(self.power - top) + other.digits * power_of_two(other.power - top);
        Self::new(sum, top)
    }

    /// The difference, zero where `other` is larger.
    fn minus(self, other: Self) -> Self {
        if other >= self {
            return ZERO;
        }
        Self::new(self.digits - other.digits * power_of_two(other.power - self.power), self.power)
    }
}

/// `2^power` for powers up to 1023, zero where that is below the normal numbers.
fn power_of_two(power: i32) -> f64 {
    if power < -1022 { 0.0 } else { f64::from_bits(((power + 1023) as u64) << 52) }
}

/// How much two neighbours count at a place between them.
type Shares = (Wide, Wide);

/// A place and its weight. The two stay apart: their product would lose a light
/// point beside a heavy one.
#[derive(Clone, Copy)]
struct Weighted {
    at: [f64; 3],
    weight: Wide,
    /// How far rounding may have moved it. A given point is exact.
    error: f64,
}

/// The control points of one knot span, enlarged by `2^raised`.
struct Span {
    points: Vec<Weighted>,
    raised: i32,
    /// How far apart two places in it still are one.
    place: f64,
}

/// One piece of the curve between two parameters.
struct Piece {
    from: f64,
    to: f64,
    points: Vec<Weighted>,
}

/// The parameter where the curve comes nearest to the point searched for, the
/// first of equally near places, and whether the search was cut short with
/// places left that may be nearer. `spans` are the knot spans to search.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn nearest_place(
    degree: usize,
    points: &[Control],
    knots: &[f64],
    spans: &[usize],
    work: u64,
) -> Option<(f64, bool)> {
    let own = |k: usize| span_points(&points[k - degree..=k]);
    let bounds: Vec<Wide> = spans.iter().map(|&k| own(k)).map(|own| own.lower_bound(&own.points)).collect();
    let nearest = (0..spans.len()).min_by(|&a, &b| bounds[a].partial_cmp(&bounds[b]).unwrap_or(Ordering::Equal))?;
    let start = (knots[degree], ENDLESS);
    let mut search = Search { work, reached: start, best: start, end: f64::NAN, place: ZERO, limit: ENDLESS, finished: true };
    // The most promising span first, only for how near the curve comes. Then
    // every span in the curve's order, so the first of equal places is kept.
    search.span(&own(spans[nearest]), knots, spans[nearest]);
    (search.best, search.end, search.limit) = (start, f64::NAN, ENDLESS);
    for (&k, &bound) in spans.iter().zip(&bounds) {
        let own = own(k);
        if !search.left_out(knots[k], bound, own.size(own.place)) {
            search.span(&own, knots, k);
        }
    }
    let best = if !search.finished && search.reached.1 < search.best.1 { search.reached } else { search.best };
    Some((best.0, !search.finished))
}

/// Small spans are enlarged, which is exact and keeps their coordinates away from
/// the smallest numbers. Others stay as they are, and so do small coordinates
/// beside large ones.
fn span_points(own: &[Control]) -> Span {
    let farthest = own.iter().flat_map(|(at, _)| at).map(|c| c.abs()).filter(|c| c.is_finite()).fold(0.0, f64::max);
    let raised = (-Wide::new(farthest, 0).power).clamp(0, 1000);
    let factor = power_of_two(raised);
    let points = own.iter().map(|&(at, weight)| Weighted { at: at.map(|c| c * factor), weight: Wide::new(weight, 0), error: 0.0 }).collect();
    Span { points, raised, place: PLACE_REL * (farthest * factor) }
}

impl Span {
    /// A distance within the enlarged span as it is on the curve.
    fn size(&self, distance: f64) -> Wide {
        Wide::new(distance, -self.raised)
    }

    fn length(&self, v: [f64; 3]) -> Wide {
        let largest = v[0].abs().max(v[1].abs()).max(v[2].abs());
        if largest > 0.0 { self.size(largest).times(squares(v.map(|c| c / largest)).sqrt()) } else { ZERO }
    }

    fn distance(&self, point: &Weighted) -> Wide {
        let known = !point.weight.is_zero() && point.at.iter().all(|c| c.is_finite());
        if known { self.length(point.at) } else { ENDLESS }
    }

    /// No point of the piece is nearer: its hull lies beyond a plane across the
    /// way to the middle control point, and outside their box. Zero where the
    /// numbers do not tell.
    fn lower_bound(&self, points: &[Weighted]) -> Wide {
        let middle = points[points.len() / 2].at;
        let largest = middle[0].abs().max(middle[1].abs()).max(middle[2].abs());
        let along = middle.map(|c| c / largest);
        let along = along.map(|c| c / squares(along).sqrt());
        let mut plane = f64::INFINITY;
        let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for at in hull(points) {
            if !at.iter().all(|c| c.is_finite()) {
                return ZERO;
            }
            plane = plane.min((0..3).map(|i| at[i] * along[i]).sum());
            for i in 0..3 {
                low[i] = low[i].min(at[i]);
                high[i] = high[i].max(at[i]);
            }
        }
        let outside = self.length(std::array::from_fn(|i| low[i].max(-high[i]).max(0.0)));
        let beyond = if largest > 0.0 && plane.is_finite() { self.size(plane) } else { ZERO };
        if beyond > outside { beyond } else { outside }
    }

    /// How near the straight way from `a` to `b` comes. In the smallest pieces that
    /// is the curve between two neighbouring parameters.
    fn passed(&self, a: &Weighted, b: &Weighted) -> Wide {
        let largest = a.at.iter().chain(&b.at).fold(0.0_f64, |largest, c| largest.max(c.abs()));
        if largest == 0.0 || !largest.is_finite() {
            return if largest == 0.0 { ZERO } else { ENDLESS };
        }
        let (a, b) = (a.at.map(|c| c / largest), b.at.map(|c| c / largest));
        let way: [f64; 3] = std::array::from_fn(|i| b[i] - a[i]);
        let along = -(a[0] * way[0] + a[1] * way[1] + a[2] * way[2]) / squares(way);
        let along = if along > 0.0 { along.min(1.0) } else { 0.0 };
        self.length(std::array::from_fn(|i| (a[i] + along * way[i]) * largest))
    }

    fn one_place(&self, points: &[Weighted]) -> bool {
        let first = hull(points).next().unwrap_or_default();
        hull(points).all(|at| (0..3).all(|i| (at[i] - first[i]).abs() <= self.place))
    }
}

struct Search {
    work: u64,
    /// The nearest parameter seen on the way, and its distance.
    reached: (f64, Wide),
    /// The first of the nearest places, and its distance.
    best: (f64, Wide),
    /// Where the piece that gave `best` ends.
    end: f64,
    /// How small a distance there still is the point itself.
    place: Wide,
    /// What is no nearer than this is no nearer than `best`, or equally near. It
    /// follows from the piece of `best` alone: elsewhere on the curve a smaller
    /// distance, however little smaller, may be the point itself.
    limit: Wide,
    finished: bool,
}

impl Search {
    /// A piece starting at `from` and nowhere nearer than `bound` cannot change
    /// the result, in a span where `place` is one place. One that goes on from a
    /// place on the point still can: the point itself is often a knot, which is
    /// then met exactly.
    fn left_out(&self, from: f64, bound: Wide, place: Wide) -> bool {
        if self.best.1 <= self.place && from == self.end {
            return bound >= self.best.1;
        }
        bound >= self.limit || bound > self.reached.1.times(1.0 + EQUAL_REL).plus(place)
    }

    /// Take `found` in a piece up to `end`, after which only what is nearer
    /// than `limit` counts. Two pieces may meet in the same
    /// place: then the curve passes in either.
    fn keep(&mut self, found: (f64, Wide), end: f64, limit: Wide, place: Wide) {
        let same = found.0 == self.best.0 && self.limit < limit;
        self.limit = if same { self.limit } else { limit };
        (self.best, self.end, self.place) = (found, end, place);
    }

    /// Take the work of one step, or end the search.
    fn spend(&mut self, work: usize) -> bool {
        let enough = self.finished && self.work >= work as u64;
        if enough {
            self.work -= work as u64;
        }
        self.finished = enough;
        enough
    }

    fn span(&mut self, own: &Span, knots: &[f64], k: usize) {
        let (degree, place) = (own.points.len() - 1, own.size(own.place));
        if !self.spend((degree + 1) * (degree * (degree + 1) / 2 + 1)) {
            return;
        }
        let shares = span_shares(knots, k, degree);
        let points = (0..=degree).map(|j| blossom(&own.points, &shares, j)).collect();
        let mut pending = vec![Piece { from: knots[k], to: knots[k + 1], points }];
        while let Some(piece) = pending.pop() {
            let (first, last) = (own.distance(&piece.points[0]), own.distance(&piece.points[degree]));
            let (nearer, error) = if last < first {
                ((piece.to, last), piece.points[degree].error)
            } else {
                ((piece.from, first), piece.points[0].error)
            };
            if nearer.1 < self.reached.1 {
                self.reached = nearer;
            }
            let bound = own.lower_bound(&piece.points);
            if self.left_out(piece.from, bound, place) {
                continue;
            }
            let mid = f64::midpoint(piece.from, piece.to);
            // What is one place in a large span may still pass the point between its
            // ends, nearer than a place in a small span. Then it is halved further.
            let settled = own.one_place(&piece.points) && bound >= nearer.1.times(1.0 - EQUAL_REL);
            if mid <= piece.from || mid >= piece.to || settled {
                if nearer.1 < self.best.1 || (nearer.0 == self.best.0 && piece.from == self.end) {
                    let passed = own.passed(&piece.points[0], &piece.points[degree]);
                    let passed = if passed < nearer.1 { passed } else { nearer.1 };
                    let limit = passed.times(1.0 - EQUAL_REL).minus(own.size(error));
                    self.keep(nearer, piece.to, limit, place);
                }
                continue;
            }
            if !self.spend(degree * (degree + 1) / 2 + 2 * (degree + 1)) {
                return;
            }
            let (left, right) = split(piece.points, &between(mid, piece.from, piece.to));
            pending.push(Piece { from: mid, to: piece.to, points: right });
            pending.push(Piece { from: piece.from, to: mid, points: left });
        }
    }
}

/// The shares of `low` and `high` in a `t` between them, however far apart they
/// are. Each comes from its own difference: one less the other would round a
/// small share away.
fn between(t: f64, low: f64, high: f64) -> Shares {
    let scale = if (high - low).is_finite() { 1.0 } else { 0.5 };
    let gap = |from: f64, to: f64| Wide::new(to * scale - from * scale, 0);
    let whole = gap(low, high);
    (gap(t, high).over(whole), gap(low, t).over(whole))
}

/// The shares every step of `blossom` takes in the knot span `k`, for its start
/// and for its end: `degree + 1` per level, the first `level` of them unused.
fn span_shares(knots: &[f64], k: usize, degree: usize) -> [Vec<Shares>; 2] {
    [knots[k], knots[k + 1]].map(|t| {
        let steps = (1..=degree).flat_map(|level| (0..=degree).map(move |i| (level, i)));
        steps.map(|(level, i)| between(t, knots[(k + i).saturating_sub(degree)], knots[k + 1 + i.max(level) - level])).collect()
    })
}

/// The point between `a` and `b` at their shares, by their weights.
fn mean(a: &Weighted, b: &Weighted, shares: &Shares) -> Weighted {
    let (before, after) = (a.weight.digits * shares.0.digits, b.weight.digits * shares.1.digits);
    let (power, other) = (a.weight.power + shares.0.power, b.weight.power + shares.1.power);
    if after == 0.0 {
        return Weighted { weight: Wide::new(before, power), ..*a };
    }
    if before == 0.0 {
        return Weighted { weight: Wide::new(after, other), ..*b };
    }
    let top = power.max(other);
    let (before, after) = (before * power_of_two(power - top), after * power_of_two(other - top));
    let weight = before + after;
    let (first, second) = (before / weight, after / weight);
    let sum = |v: &[f64; 3]| v[0].abs() + v[1].abs() + v[2].abs();
    // A few roundings of the shares, the products and the sum.
    let error = (a.error + 4.0 * f64::EPSILON * sum(&a.at)) * first + (b.error + 4.0 * f64::EPSILON * sum(&b.at)) * second;
    Weighted { at: std::array::from_fn(|i| a.at[i] * first + b.at[i] * second), weight: Wide::new(weight, top), error }
}

/// Bézier control point `j` of a knot span: the curve's blossom at the span's
/// start `degree - j` times and its end `j` times.
fn blossom(own: &[Weighted], shares: &[Vec<Shares>; 2], j: usize) -> Weighted {
    let degree = own.len() - 1;
    let mut row = own.to_vec();
    for level in 1..=degree {
        let shares = &shares[usize::from(level <= j)][(level - 1) * (degree + 1)..];
        for i in (level..=degree).rev() {
            row[i] = mean(&row[i - 1], &row[i], &shares[i]);
        }
    }
    row[degree]
}

/// The piece's parts before and after the place with these `shares` (de
/// Casteljau). A rounded middle parameter is not quite half way where only few fit.
fn split(mut points: Vec<Weighted>, shares: &Shares) -> (Vec<Weighted>, Vec<Weighted>) {
    let mut left = Vec::with_capacity(points.len());
    for level in 0..points.len() {
        left.push(points[0]);
        for i in 0..points.len() - 1 - level {
            points[i] = mean(&points[i], &points[i + 1], shares);
        }
    }
    (left, points)
}

fn squares(v: [f64; 3]) -> f64 {
    v[0] * v[0] + v[1] * v[1] + v[2] * v[2]
}

/// The places of the points that add to the piece, which lies in their hull.
fn hull(points: &[Weighted]) -> impl Iterator<Item = [f64; 3]> + '_ {
    points.iter().filter(|point| !point.weight.is_zero()).map(|point| point.at)
}

#[cfg(test)]
#[path = "nearest_tests.rs"]
mod tests;
