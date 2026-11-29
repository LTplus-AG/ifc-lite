// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Point inversion on an admitted B-spline surface: the `(u, v)` whose
//! surface point is nearest a face-loop point, found by damped Gauss-Newton
//! from a seed. Plain `f64` arithmetic in a fixed order, no trigonometry and
//! no hashing, so native and wasm32 invert to the same bits.

use super::bspline_plan::BSplinePlan;
use crate::math::tol;
use crate::Point3;
use nalgebra::Vector3;

/// Gauss-Newton steps per seed. A seed on the right patch converges in a
/// handful; more only polishes a point already within tolerance.
const MAX_ITERATIONS: usize = 32;
/// Halvings of a step that does not reduce the distance before giving up.
const MAX_HALVINGS: usize = 12;
const DIFFERENCE_STEP: f64 = tol::BSPLINE_INVERT_DIFFERENCE_STEP;
const STEP_CONVERGED: f64 = tol::BSPLINE_INVERT_STEP_CONVERGED;

/// A sampled B-spline surface with the facts about its domain that the trim
/// needs: its seed grid, which directions close on themselves, and which
/// domain edges collapse to one point (poles).
pub(super) struct Sampler<'a> {
    plan: &'a BSplinePlan,
    pub(super) u_range: (f64, f64),
    pub(super) v_range: (f64, f64),
    /// Seed grid: `(u, v, point)` over the whole domain, row-major in u.
    seeds: Vec<(f64, f64, Point3<f64>)>,
    /// The surface's own size: the diagonal of its seed grid's box.
    pub(super) size: f64,
    /// Two surface points this close are one point (a seam or a pole).
    pub(super) coincident: f64,
    /// Whether `S(u_min, v) = S(u_max, v)` (and the same for v) along the grid.
    pub(super) closed: (bool, bool),
    /// Whether the domain edges `v = v_min`, `v = v_max`, `u = u_min`,
    /// `u = u_max` each map to a single point, in that order.
    pub(super) poles: [bool; 4],
}

impl<'a> Sampler<'a> {
    /// The sampler of `plan`, or `None` when the plan has no usable domain.
    pub(super) fn new(plan: &'a BSplinePlan) -> Option<Self> {
        let (u0, u1, v0, v1) = plan.domain()?;
        if !(u0.is_finite() && u1.is_finite() && v0.is_finite() && v1.is_finite() && u1 > u0 && v1 > v0) {
            return None;
        }
        let (nu, nv) = plan.segments();
        let (nu, nv) = (nu.max(1), nv.max(1));
        let mut seeds = Vec::with_capacity((nu + 1) * (nv + 1));
        for i in 0..=nu {
            let u = u0 + (u1 - u0) * (i as f64 / nu as f64);
            for j in 0..=nv {
                let v = v0 + (v1 - v0) * (j as f64 / nv as f64);
                seeds.push((u, v, plan.point(u, v)));
            }
        }
        let first = seeds[0].2.coords;
        let (lo, hi) = seeds.iter().fold((first, first), |(lo, hi), s| (lo.inf(&s.2.coords), hi.sup(&s.2.coords)));
        let size = (hi - lo).norm();
        if !size.is_finite() || size == 0.0 {
            return None;
        }
        let at = |i: usize, j: usize| seeds[i * (nv + 1) + j].2;
        // The evaluator holds the upper end `PARAM_END_MARGIN` inside the
        // domain, so `S(u_max)` sits that far along the surface from the
        // true end; coincidence allows for it.
        let tight = size * (tol::BSPLINE_TRIM_COINCIDENT_REL + 10.0 * tol::PARAM_END_MARGIN / (u1 - u0).min(v1 - v0));
        let same = |a: Point3<f64>, b: Point3<f64>| (a - b).norm() <= tight;
        let closed = (
            (0..=nv).all(|j| same(at(0, j), at(nu, j))),
            (0..=nu).all(|i| same(at(i, 0), at(i, nv))),
        );
        let poles = [
            (0..=nu).all(|i| same(at(i, 0), at(0, 0))),
            (0..=nu).all(|i| same(at(i, nv), at(0, nv))),
            (0..=nv).all(|j| same(at(0, j), at(0, 0))),
            (0..=nv).all(|j| same(at(nu, j), at(nu, 0))),
        ];
        Some(Self { plan, u_range: (u0, u1), v_range: (v0, v1), seeds, size, coincident: tight, closed, poles })
    }

    /// The surface point at `(u, v)`; a u (or v) outside a closed direction's
    /// domain wraps back into it.
    pub(super) fn point(&self, u: f64, v: f64) -> Point3<f64> {
        let wrap = |t: f64, (lo, hi): (f64, f64), closed: bool| {
            if closed && !(lo..=hi).contains(&t) {
                lo + (t - lo).rem_euclid(hi - lo)
            } else {
                t
            }
        };
        self.plan.point(wrap(u, self.u_range, self.closed.0), wrap(v, self.v_range, self.closed.1))
    }

    /// The seed grid point nearest `target` (the first of equals).
    fn nearest_seed(&self, target: &Point3<f64>) -> (f64, f64) {
        let mut best = (self.seeds[0].0, self.seeds[0].1);
        let mut best_d = f64::INFINITY;
        for &(u, v, p) in &self.seeds {
            let d = (p - target).norm_squared();
            if d < best_d {
                best_d = d;
                best = (u, v);
            }
        }
        best
    }

    /// The `(u, v)` nearest `target` and its distance, from the better of
    /// `previous` (the last loop point's parameters, so a loop stays on one
    /// patch) and the nearest grid seed. `close` is the distance below which
    /// the previous seed is trusted without trying the grid.
    pub(super) fn invert(&self, target: &Point3<f64>, previous: Option<(f64, f64)>, close: f64) -> (f64, f64, f64) {
        let from_previous = previous.map(|seed| self.descend(target, seed));
        if let Some(found) = from_previous {
            if found.2 <= close {
                return found;
            }
        }
        let from_grid = self.descend(target, self.nearest_seed(target));
        match from_previous {
            Some(found) if found.2 <= from_grid.2 => found,
            _ => from_grid,
        }
    }

    /// Damped Gauss-Newton on `|S(u, v) - target|^2` inside the domain.
    fn descend(&self, target: &Point3<f64>, (mut u, mut v): (f64, f64)) -> (f64, f64, f64) {
        // The evaluator holds a parameter off its domain end by
        // `PARAM_END_MARGIN`; descending inside that same range keeps every
        // difference below a real one.
        let (u0, u1) = self.u_range;
        let (v0, v1) = self.v_range;
        let (u1, v1) = ((u1 - tol::PARAM_END_MARGIN).max(u0), (v1 - tol::PARAM_END_MARGIN).max(v0));
        let (hu, hv) = ((u1 - u0) * DIFFERENCE_STEP, (v1 - v0) * DIFFERENCE_STEP);
        if hu <= 0.0 || hv <= 0.0 {
            return (u, v, (self.plan.point(u, v) - target).norm());
        }
        (u, v) = (u.clamp(u0, u1), v.clamp(v0, v1));
        let mut point = self.plan.point(u, v);
        let mut distance = (point - target).norm_squared();
        for _ in 0..MAX_ITERATIONS {
            if distance == 0.0 {
                break;
            }
            let su = self.partial(u, v, hu, u1, point, true);
            let sv = self.partial(u, v, hv, v1, point, false);
            let r = point - target;
            let (a, b, c) = (su.dot(&su), su.dot(&sv), sv.dot(&sv));
            let (gu, gv) = (su.dot(&r), sv.dot(&r));
            let det = a * c - b * b;
            let (du, dv) = if det > tol::BSPLINE_TRIM_DEGENERATE_REL * a * c && det > 0.0 {
                ((b * gv - c * gu) / det, (b * gu - a * gv) / det)
            } else if c > a && c > 0.0 {
                // A pole or a fold: move along the direction that still moves.
                (0.0, -gv / c)
            } else if a > 0.0 {
                (-gu / a, 0.0)
            } else {
                break;
            };
            let mut scale = 1.0;
            let mut stepped = None;
            for _ in 0..MAX_HALVINGS {
                let nu = (u + du * scale).clamp(u0, u1);
                let nv = (v + dv * scale).clamp(v0, v1);
                let next = self.plan.point(nu, nv);
                let next_distance = (next - target).norm_squared();
                if next_distance < distance {
                    stepped = Some((nu, nv, next, next_distance));
                    break;
                }
                scale *= 0.5;
            }
            let Some((nu, nv, next, next_distance)) = stepped else { break };
            let small = (nu - u).abs() <= (u1 - u0) * STEP_CONVERGED && (nv - v).abs() <= (v1 - v0) * STEP_CONVERGED;
            (u, v, point, distance) = (nu, nv, next, next_distance);
            if small {
                break;
            }
        }
        (u, v, distance.sqrt())
    }

    /// One-sided difference along u (`along_u`) or v, stepping inward at the
    /// domain's upper end.
    fn partial(&self, u: f64, v: f64, h: f64, hi: f64, at: Point3<f64>, along_u: bool) -> Vector3<f64> {
        let t = if along_u { u } else { v };
        let step = if t + h <= hi { h } else { -h };
        let moved = if along_u { self.plan.point(u + step, v) } else { self.plan.point(u, v + step) };
        (moved - at) / step
    }
}
