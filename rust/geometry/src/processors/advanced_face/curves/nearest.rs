// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a B-spline passes a point, or comes closest to it (#14574).
//!
//! Each knot span is one Bézier piece, and a piece lies within the hull of its
//! control points, weights included. That bounds how near it can come without
//! sampling. Bound the continuous curve even between adjacent f64 parameters.
//! A completed result is within REL times the minimum distance plus ABS times
//! the largest absolute target-relative coordinate of the winning span. The
//! latter covers arithmetic and snapping back to a representable parameter.
//! Compare resolved upper bounds in curve order, keeping the first within
//! REL/2 of the best distance. Refuse if the winning pass
//! cannot be represented to this accuracy. This is a distance guarantee, not
//! a bound on parameter error or on the separate tessellation evaluator.

#[path = "nearest_math.rs"]
mod math;
use math::{blossom, pow2, span_shares, split, Shares, Weighted};

const REL: f64 = 1e-9;
const ABS: f64 = 1e-12;
/// Bound the explicit stack even during sub-ulp refinement.
const MAX_PENDING: usize = 4096;

/// A control point relative to the point searched for, and its weight.
pub(super) type Control = ([f64; 3], f64);

/// Work is charged before blossom extraction and every subdivision, including
/// those between adjacent parameters. The caller must refuse a capped result.
pub(super) const MAX_WORK: u64 = 40_000_000;

/// A number of zero or more as `digits * 2^power`, `digits` in `1..2` or zero.
/// Compare distances from differently scaled spans without losing tiny ones.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
struct Wide {
    // First, as the larger power is the larger number.
    power: i32,
    digits: f64,
}

/// Below and above every other number.
const ZERO: Wide = Wide {
    power: -(1 << 20),
    digits: 0.0,
};
const ENDLESS: Wide = Wide {
    power: 1 << 20,
    digits: 1.0,
};

impl Wide {
    /// `value * 2^power`. Anything not above zero is zero.
    fn new(value: f64, power: i32) -> Self {
        if value > 0.0 && value < f64::MIN_POSITIVE {
            return Self::new(value * pow2(64), power - 64);
        }
        if value > 0.0 {
            let bits = value.to_bits();
            let digits = f64::from_bits((bits & ((1 << 52) - 1)) | 1.0_f64.to_bits());
            Self {
                power: power + (bits >> 52) as i32 - 1023,
                digits,
            }
        } else {
            ZERO
        }
    }

    fn times(self, factor: f64) -> Self {
        Self::new(self.digits * factor, self.power)
    }

    fn plus(self, other: Self) -> Self {
        let top = self.power.max(other.power);
        let sum = self.digits * pow2(self.power - top) + other.digits * pow2(other.power - top);
        Self::new(sum, top)
    }
}

type Box3 = [(f64, f64); 3];

fn norm(v: [f64; 3]) -> f64 {
    let top = v.into_iter().map(f64::abs).fold(0.0, f64::max);
    if top == 0.0 {
        return 0.0;
    }
    top * v.map(|x| (x / top).powi(2)).iter().sum::<f64>().sqrt()
}

fn upper(p: Box3) -> f64 {
    let d = norm(p.map(|(a, b)| a.abs().max(b.abs())));
    if d == 0.0 {
        0.0
    } else {
        (d * (1.0 + 16.0 * f64::EPSILON)).next_up()
    }
}

/// Bound the hull by its box and a supporting plane. The direction can be
/// arbitrary. Inflate its norm and round each projected interval down.
fn lower(boxes: &[Box3]) -> f64 {
    let direction = boxes[boxes.len() / 2].map(|(a, b)| a.midpoint(b));
    let size = norm(direction);
    let normal = direction.map(|v| if size.is_normal() { v / size } else { 0.0 });
    let mut plane = f64::INFINITY;
    let mut bounds = [(f64::INFINITY, f64::NEG_INFINITY); 3];
    for p in boxes {
        let mut dot = 0.0;
        for i in 0..3 {
            let (a, b) = p[i];
            bounds[i].0 = bounds[i].0.min(a);
            bounds[i].1 = bounds[i].1.max(b);
            dot = (dot + (normal[i] * if normal[i] >= 0.0 { a } else { b }).next_down()).next_down();
        }
        plane = plane.min(dot);
    }
    let outside = norm(bounds.map(|(a, b)| a.max(-b).max(0.0)));
    (outside.max(plane) * (1.0 - 32.0 * f64::EPSILON)).next_down().max(0.0)
}

/// Opposite signs prove an actual crossing only if the other coordinates
/// vanish throughout the piece. This also works at high-multiplicity roots.
fn crosses_axis(boxes: &[Box3]) -> bool {
    (0..3).any(|axis| {
        let (a, b) = (boxes[0][axis], boxes[boxes.len() - 1][axis]);
        let opposite = (a.1 < 0.0 && b.0 > 0.0) || (a.0 > 0.0 && b.1 < 0.0);
        opposite && (0..3).all(|i| i == axis || boxes.iter().all(|p| p[i] == (0.0, 0.0)))
    })
}

#[derive(Clone, Copy)]
struct Sample {
    t: f64,
    distance: Wide,
}

struct Piece {
    from: f64,
    to: f64,
    points: Vec<Weighted>,
    // Below one ulp the two real endpoints stay fixed. Subdivide the actual
    // curve for comparison, but only these endpoints can be returned.
    snap: Option<Sample>,
}

struct Search {
    work: u64,
    reached: Sample,
    // Any evaluated point gives an upper bound for pruning. Only a
    // resolved piece can supply the parameter returned to the caller.
    seen: Wide,
    chosen: Wide,
    best: Option<Sample>,
    // Bounds on the minimum over the entire curve, including unsnapped points.
    lower: Wide,
    upper: Wide,
    allowance: Wide,
}

impl Search {
    fn spend(&mut self, work: usize) -> bool {
        if self.work < work as u64 {
            return false;
        }
        self.work -= work as u64;
        true
    }

    fn span(&mut self, controls: &[Control], knots: &[f64], k: usize) -> bool {
        let degree = controls.len() - 1;
        let far = controls.iter().flat_map(|(p, _)| p).map(|c| c.abs()).fold(0.0, f64::max);
        let raised = (-Wide::new(far, 0).power).clamp(0, 1000);
        let scale = pow2(raised);
        let distance = |v| Wide::new(v, -raised);
        let own: Vec<_> = controls
            .iter()
            .map(|&(p, w)| Weighted::new(p.map(|x| x * scale), w))
            .collect();
        let mut boxes: Vec<_> = own.iter().map(|p| p.project()).collect();
        if distance(lower(&boxes)) > self.upper {
            return true;
        }
        let triangle = degree * (degree + 1) / 2;
        if !self.spend((degree + 1) * (triangle + 1)) {
            return false;
        }
        let shares = span_shares(knots, k, degree);
        let points = (0..=degree).map(|j| blossom(&own, &shares, j)).collect();
        let mut pending = vec![Piece {
            from: knots[k],
            to: knots[k + 1],
            points,
            snap: None,
        }];
        while let Some(piece) = pending.pop() {
            boxes.clear();
            boxes.extend(piece.points.iter().map(|p| p.project()));
            let bound = distance(lower(&boxes));
            // The right child can set a tighter radius before the left has
            // been resolved. Keep potentially tied earlier pieces in play.
            if bound > self.seen.times(1.0 + REL) || bound > self.upper {
                if bound < self.lower {
                    self.lower = bound;
                }
                continue;
            }
            let (first, last) = (upper(boxes[0]), upper(boxes[degree]));
            let (t, near, endpoint) = if last < first {
                (piece.to, last, boxes[degree])
            } else {
                (piece.from, first, boxes[0])
            };
            let high = distance(near);
            if high < self.seen {
                self.seen = high;
            }
            let crossing = bound == ZERO && crosses_axis(&boxes);
            let sample = piece.snap.unwrap_or(Sample { t, distance: high });
            if sample.distance < self.reached.distance {
                self.reached = sample;
            }

            // An uncertainty interval is not evidence of a crossing. Keep
            // its lower bound for the final check, never as a pruning radius.
            let noise = norm(endpoint.map(|(a, b)| b - a));
            // Stop when further refinement can save at most a quarter of
            // the tolerance or the uncertainty of the endpoint. In the
            // latter case the final distance check can still reject it.
            let resolved = high <= bound.times(1.0 + REL * 0.25).plus(distance(noise * 2.0));
            // A hit at the right endpoint may be a second visit. Look
            // inside unless the preceding controls exclude an earlier zero.
            let revisit = bound == ZERO && first > last && !crossing && piece.snap.is_none() && lower(&boxes[..degree]) <= near;
            if resolved && !revisit {
                let high = if crossing { ZERO } else { high };
                if bound < self.lower {
                    self.lower = bound;
                }
                if self.chosen > high.times(1.0 + REL * 0.5) {
                    self.chosen = high;
                    self.best = Some(sample);
                    self.allowance = Wide::new(far, 0).times(ABS);
                }
                if high < self.upper {
                    self.upper = high;
                }
                if self.upper == ZERO {
                    return true;
                }
                continue;
            }
            if pending.len() >= MAX_PENDING || !self.spend(triangle + 2 * (degree + 1)) {
                return false;
            }
            let mid = piece.from.midpoint(piece.to);
            let adjacent = mid == piece.from || mid == piece.to;
            let (shares, snap) = if adjacent {
                (Shares::HALF, Some(sample))
            } else {
                (Shares::between(mid, piece.from, piece.to), None)
            };
            let (left, right) = split(piece.points, &shares);
            pending.push(Piece {
                from: if adjacent { piece.from } else { mid },
                to: piece.to,
                points: right,
                snap,
            });
            pending.push(Piece {
                from: piece.from,
                to: if adjacent { piece.to } else { mid },
                points: left,
                snap,
            });
        }
        true
    }
}

/// Degrees 1..=64, finite target-relative coordinates up to MAX/3, finite
/// positive weights and finite nondecreasing knots with interior multiplicity
/// at most the degree. All positive spans must be included. None means refusal.
/// The second result flag reports exhaustion, never a usable trim.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn nearest_place(degree: usize, points: &[Control], knots: &[f64], spans: &[usize], work: u64) -> Option<(f64, bool)> {
    if !(1..=64).contains(&degree)
        || points.len() <= degree
        || knots.len() != points.len() + degree + 1
        || points
            .iter()
            .any(|(p, w)| !w.is_finite() || *w <= 0.0 || p.iter().any(|c| !c.is_finite() || c.abs() > f64::MAX / 3.0))
        || knots.iter().any(|k| !k.is_finite())
        || knots.windows(2).any(|w| w[0] > w[1])
    {
        return None;
    }
    // Never certify a partial domain, a discontinuity, or a span at an
    // invalid index. Zero-width intervals at repeated knots carry no curve.
    let mut active = spans.iter().copied().peekable();
    for k in degree..points.len() {
        if knots[k] < knots[k + 1] {
            if k > degree && knots[k] == knots[k - degree] {
                return None;
            }
            if active.next() != Some(k) {
                return None;
            }
        } else if active.peek() == Some(&k) {
            active.next();
        }
    }
    if active.next().is_some() {
        return None;
    }
    let mut search = Search {
        work,
        chosen: ENDLESS,
        seen: ENDLESS,
        reached: Sample {
            t: knots[degree],
            distance: ENDLESS,
        },
        best: None,
        lower: ENDLESS,
        upper: ENDLESS,
        allowance: ZERO,
    };
    for &k in spans {
        if knots[k] == knots[k + 1] {
            continue;
        }
        if !search.span(&points[k - degree..=k], knots, k) {
            return Some((search.reached.t, true));
        }
        if search.upper == ZERO {
            break;
        }
    }
    let best = search.best?;
    (best.distance <= search.lower.times(1.0 + REL).plus(search.allowance)).then_some((best.t, false))
}

#[cfg(test)]
#[path = "nearest_tests.rs"]
mod tests;
