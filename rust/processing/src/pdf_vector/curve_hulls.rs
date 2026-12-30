// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Sufficient, deliberately conservative original-curve simplicity certificate.
use super::flatten::charge;
use ifc_lite_geometry::{
    kernel::{predicates::orient2d, DropAxis, ImplicitPoint, Sign},
    Ring2D,
};
pub(super) fn sign(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> Sign {
    let explicit = |p: [f64; 2]| ImplicitPoint::Explicit([p[0], p[1], 0.]);
    orient2d(&explicit(a), &explicit(b), &explicit(c), DropAxis::Z)
}
pub(super) fn convex(controls: &[[f64; 2]], remaining: &mut u64) -> Result<(), String> {
    charge(remaining, (controls.len() as u64).pow(2))?;
    let mut winding = Sign::Zero;
    for i in 0..controls.len() {
        let a = controls[i];
        let b = controls[(i + 1) % controls.len()];
        if a == b {
            continue;
        }
        for &p in controls {
            let s = sign(a, b, p);
            if s == Sign::Zero {
                continue;
            }
            if winding != Sign::Zero && winding != s {
                return Err("PDF Bezier piece requires a convex control polygon".into());
            }
            winding = s;
        }
    }
    if winding == Sign::Zero {
        let [a, .., b] = controls else {
            return Err("PDF Bezier control polygon has too few points".into());
        };
        let axis = usize::from((b[1] - a[1]).abs() > (b[0] - a[0]).abs());
        let ordered = a != b
            && controls.windows(2).all(|p| {
                if b[axis] > a[axis] {
                    p[0][axis] <= p[1][axis]
                } else {
                    p[0][axis] >= p[1][axis]
                }
            });
        if !ordered {
            return Err("PDF Bezier control polygon is collapsed or backtracks on a line".into());
        }
    }
    Ok(())
}
/// Which sides of the directed line `p -> q` a set of points occupies.
#[derive(Clone, Copy)]
struct Sides {
    negative: bool,
    zero: bool,
    positive: bool,
}
impl Sides {
    fn of<'a>(p: [f64; 2], q: [f64; 2], points: impl IntoIterator<Item = &'a [f64; 2]>) -> Self {
        let mut sides = Sides { negative: false, zero: false, positive: false };
        for x in points {
            match sign(p, q, *x) {
                Sign::Negative => sides.negative = true,
                Sign::Zero => sides.zero = true,
                Sign::Positive => sides.positive = true,
            }
        }
        sides
    }
    fn all_strictly(self, s: Sign) -> bool {
        !self.zero && if s == Sign::Negative { !self.positive } else { !self.negative }
    }
}
fn strictly_separated(a: &Ring2D, b: &Ring2D) -> bool {
    let bounds = |ring: &Ring2D| {
        ring.iter().fold(
            [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ],
            |[x0, y0, x1, y1], p| [x0.min(p[0]), y0.min(p[1]), x1.max(p[0]), y1.max(p[1])],
        )
    };
    let (aa, bb) = (bounds(a), bounds(b));
    if aa[2] < bb[0] || bb[2] < aa[0] || aa[3] < bb[1] || bb[3] < aa[1] {
        return true;
    }
    for hull in [a, b] {
        for i in 0..hull.len() {
            for j in i + 1..hull.len() {
                let p = hull[i];
                let q = hull[j];
                if p == q {
                    continue;
                }
                let (aa, bb) = (Sides::of(p, q, a), Sides::of(p, q, b));
                for (near, far) in [(aa, bb), (bb, aa)] {
                    if (!near.negative && far.all_strictly(Sign::Negative))
                        || (!near.positive && far.all_strictly(Sign::Positive))
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}
fn shared_endpoint_only(a: &Ring2D, b: &Ring2D, p: [f64; 2]) -> bool {
    let aa = || a.iter().filter(move |q| **q != p);
    let bb = || b.iter().filter(move |q| **q != p);
    if aa().next().is_none() || bb().next().is_none() {
        return false;
    }
    let separates = |d: [f64; 2]| {
        let q = [p[0] + d[0], p[1] + d[1]];
        if p == q || q.iter().any(|v| !v.is_finite()) {
            return false;
        }
        let (sa, sb) = (Sides::of(p, q, aa()), Sides::of(p, q, bb()));
        (sa.all_strictly(Sign::Positive) && sb.all_strictly(Sign::Negative))
            || (sa.all_strictly(Sign::Negative) && sb.all_strictly(Sign::Positive))
    };
    for q in aa().chain(bb()) {
        if separates([p[1] - q[1], q[0] - p[0]]) {
            return true;
        }
    }
    for x in aa() {
        for y in bb() {
            let u = [x[0] - p[0], x[1] - p[1]];
            let v = [y[0] - p[0], y[1] - p[1]];
            let un = u[0].hypot(u[1]);
            let vn = v[0].hypot(v[1]);
            if separates([u[0] / un + v[0] / vn, u[1] / un + v[1] / vn]) {
                return true;
            }
        }
    }
    false
}
// Two pieces may bound a lens (or a curve and its closing chord). Bernstein
// weights are positive inside (0,1): one strictly sided control and no control
// across the chord proves the curve interior cannot touch that chord.
fn shared_chord(a: &[[f64; 2]], b: &[[f64; 2]]) -> bool {
    let ([p, a_mid @ .., q], [r, b_mid @ .., s]) = (a, b) else {
        return false;
    };
    if p != s || q != r || p == q {
        return false;
    }
    let side = |interior: &[[f64; 2]]| {
        let mut result = Sign::Zero;
        for x in interior {
            let s = sign(*p, *q, *x);
            if s == Sign::Zero {
                continue;
            }
            if result != Sign::Zero && result != s {
                return None;
            }
            result = s;
        }
        Some(result)
    };
    match (side(a_mid), side(b_mid)) {
        (Some(x), Some(y)) => x != y,
        _ => false,
    }
}
/// Each curve is inside its convex control hull. Strict separation therefore
/// proves different original pieces cannot meet, except at a declared adjacent
/// endpoint. Candidate lines may miss a possible separator; that only refuses.
pub(super) fn qualify(pieces: &[Ring2D], remaining: &mut u64) -> Result<(), String> {
    charge(remaining, (pieces.len() as u64).pow(2) * 256)?;
    for i in 0..pieces.len() {
        for j in i + 1..pieces.len() {
            let a = &pieces[i];
            let b = &pieces[j];
            let adjacent = if j == i + 1 && a.last() == b.first() {
                a.last().copied()
            } else if i == 0 && j + 1 == pieces.len() && b.last() == a.first() {
                a.first().copied()
            } else {
                None
            };
            let valid = (pieces.len() == 2 && shared_chord(a, b))
                || adjacent.map_or_else(
                    || strictly_separated(a, b),
                    |p| shared_endpoint_only(a, b, p),
                );
            if !valid {
                return Err("PDF curved control hulls have unresolved contact or overlap; no partial geometry".into());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "curve_hulls_tests.rs"]
mod tests;
