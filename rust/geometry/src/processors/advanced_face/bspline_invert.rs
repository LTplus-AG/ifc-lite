// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Point inversion on an admitted B-spline surface: the `(u, v)` whose
//! surface point is nearest a face-loop point, found by damped Gauss-Newton
//! on the span evaluator's analytic partials (`bspline_span.rs`). Every
//! evaluation is charged to a deterministic work count, so a hostile net
//! stops at the same point on every target. Plain `f64` arithmetic in a
//! fixed order, no trigonometry and no hashing, so native and wasm32 invert
//! to the same bits.

use super::bspline_budget::MAX_BSPLINE_SURFACE_SAMPLE_WORK;
use super::bspline_plan::BSplinePlan;
use super::bspline_span::{Jet, SpanSurface};
use crate::math::tol;
use crate::Point3;
use std::cell::Cell;

/// Gauss-Newton steps per seed. A seed on the right patch converges in a
/// handful; more only polishes a point already within tolerance.
const MAX_ITERATIONS: usize = 32;
/// Halvings of a step that does not reduce the distance before giving up.
const MAX_HALVINGS: usize = 12;
/// Seeds descended from when the previous loop point's parameters do not
/// hold, of each kind: the nearest local minima of the distance over the seed
/// grid (one per sheet the target may be near) and the nearest grid points.
const MAX_SEEDS: usize = 4;

/// A sampled B-spline surface with the facts about its domain that the trim
/// needs: its seed grid, which directions close on themselves, and which
/// domain edges collapse to one point (poles).
pub(super) struct Sampler<'a> {
    net: SpanSurface<'a>,
    pub(super) u_range: (f64, f64),
    pub(super) v_range: (f64, f64),
    /// Seed grid points, row-major in u, `(nu + 1) x (nv + 1)`.
    seeds: Vec<Point3<f64>>,
    /// The sample grid's `(nu, nv)` segments, at least one each.
    pub(super) grid: (usize, usize),
    /// The surface's own size: the diagonal of its seed grid's box.
    pub(super) size: f64,
    /// Two surface points this close are one point (a seam or a pole).
    pub(super) coincident: f64,
    /// Whether `S(u_min, v) = S(u_max, v)` (and the same for v) along the grid.
    pub(super) closed: (bool, bool),
    /// Whether the domain edges `v = v_min`, `v = v_max`, `u = u_min`,
    /// `u = u_max` each map to a single point, in that order.
    pub(super) poles: [bool; 4],
    /// Work units charged so far against [`MAX_BSPLINE_SURFACE_SAMPLE_WORK`].
    work: Cell<u64>,
}

/// Where a loop point inverts to.
pub(super) enum Inversion {
    Found(f64, f64),
    /// Farther from the surface than the loops allow.
    Off,
    /// On two sheets of the surface and no previous point to choose by.
    Ambiguous,
}

/// Distances an inversion is judged by, in model units.
pub(super) struct Reach {
    /// A point farther than this from the surface is not on it.
    pub(super) off: f64,
    /// A point this close to the surface is on it: a descent from the
    /// previous point's parameters that ends this close (and is not held at
    /// a seam) is kept, and two sheets this close are both candidates.
    pub(super) on: f64,
    /// A descent from the previous point that ends this close is kept
    /// whatever the parameters do.
    pub(super) exact: f64,
}

struct Descent {
    u: f64,
    v: f64,
    distance: f64,
}

impl<'a> Sampler<'a> {
    /// The sampler of `plan`, or `None` when the plan has no usable domain or
    /// its net is not one the span evaluator can index.
    pub(super) fn new(plan: &'a BSplinePlan) -> Option<Self> {
        let (u0, u1, v0, v1) = plan.domain()?;
        if !(u0.is_finite() && u1.is_finite() && v0.is_finite() && v1.is_finite() && u1 > u0 && v1 > v0) {
            return None;
        }
        let net = plan.net()?;
        let (nu, nv) = plan.segments();
        let (nu, nv) = (nu.max(1), nv.max(1));
        let mut sampler = Self {
            net,
            u_range: (u0, u1),
            v_range: (v0, v1),
            seeds: Vec::new(),
            grid: (nu, nv),
            size: 0.0,
            coincident: 0.0,
            closed: (false, false),
            poles: [false; 4],
            work: Cell::new(0),
        };
        let us: Vec<f64> = (0..=nu).map(|i| u0 + (u1 - u0) * (i as f64 / nu as f64)).collect();
        let vs: Vec<f64> = (0..=nv).map(|j| v0 + (v1 - v0) * (j as f64 / nv as f64)).collect();
        sampler.seeds = sampler.charged_grid(&us, &vs);
        let first = sampler.seeds[0].coords;
        let (lo, hi) = sampler.seeds.iter().fold((first, first), |(lo, hi), s| (lo.inf(&s.coords), hi.sup(&s.coords)));
        let size = (hi - lo).norm();
        if !size.is_finite() || size == 0.0 {
            return None;
        }
        let tight = size * tol::BSPLINE_TRIM_COINCIDENT_REL;
        let at = |i: usize, j: usize| sampler.seeds[i * (nv + 1) + j];
        let same = |a: Point3<f64>, b: Point3<f64>| (a - b).norm() <= tight;
        sampler.closed = (
            (0..=nv).all(|j| same(at(0, j), at(nu, j))),
            (0..=nu).all(|i| same(at(i, 0), at(i, nv))),
        );
        sampler.poles = [
            (0..=nu).all(|i| same(at(i, 0), at(0, 0))),
            (0..=nu).all(|i| same(at(i, nv), at(0, nv))),
            (0..=nv).all(|j| same(at(0, j), at(0, 0))),
            (0..=nv).all(|j| same(at(nu, j), at(nu, 0))),
        ];
        (sampler.size, sampler.coincident) = (size, tight);
        Some(sampler)
    }

    /// Charge `units` of work; false once the face's budget is spent.
    pub(super) fn charge(&self, units: u64) -> bool {
        self.work.set(self.work.get().saturating_add(units));
        !self.exhausted()
    }

    pub(super) fn exhausted(&self) -> bool {
        self.work.get() > MAX_BSPLINE_SURFACE_SAMPLE_WORK
    }

    fn jet(&self, u: f64, v: f64) -> Jet {
        self.charge(self.net.evaluation_work());
        let jet = self.net.jet(u, v);
        if jet.twice {
            self.charge(self.net.second_sum_work());
        }
        jet
    }

    fn charged_grid(&self, us: &[f64], vs: &[f64]) -> Vec<Point3<f64>> {
        self.charge((us.len() * vs.len()) as u64 * self.net.evaluation_work());
        let (points, twice) = self.net.grid(us, vs);
        self.charge(twice * self.net.second_sum_work());
        points
    }

    /// `t` moved by whole periods into the domain of a closed direction.
    fn wrap(t: f64, (lo, hi): (f64, f64), closed: bool) -> f64 {
        if closed && !(lo..=hi).contains(&t) {
            lo + (t - lo).rem_euclid(hi - lo)
        } else {
            t.clamp(lo, hi)
        }
    }

    /// The surface point at `(u, v)`; a u (or v) outside a closed direction's
    /// domain wraps back into it.
    pub(super) fn point(&self, u: f64, v: f64) -> Point3<f64> {
        self.jet(Self::wrap(u, self.u_range, self.closed.0), Self::wrap(v, self.v_range, self.closed.1)).point
    }

    /// The surface points at every `(us[i], vs[j])`, row-major in u, one
    /// basis per row and column; a parameter outside a closed direction's
    /// domain wraps back into it.
    pub(super) fn grid(&self, us: &[f64], vs: &[f64]) -> Vec<Point3<f64>> {
        let us: Vec<f64> = us.iter().map(|&u| Self::wrap(u, self.u_range, self.closed.0)).collect();
        let vs: Vec<f64> = vs.iter().map(|&v| Self::wrap(v, self.v_range, self.closed.1)).collect();
        self.charged_grid(&us, &vs)
    }

    /// The `(u, v)` nearest `target`. A descent from `previous` (the last
    /// loop point's parameters, so a loop stays on its sheet) is kept when it
    /// lands on the surface; otherwise the nearest local minima of the seed
    /// grid are descended from too and the nearest result wins, unless
    /// another sheet is as near, which the previous point then decides.
    pub(super) fn invert(&self, target: &Point3<f64>, previous: Option<(f64, f64)>, reach: &Reach) -> Inversion {
        let from_previous = previous.map(|seed| self.descend(target, seed));
        if let Some(found) = &from_previous {
            if found.distance <= reach.exact || (found.distance <= reach.on && !self.held_at_seam(found)) {
                return Inversion::Found(found.u, found.v);
            }
        }
        let mut found: Vec<Descent> = from_previous.into_iter().collect();
        // A spent budget discards the face's trim, so stop descending at once.
        for seed in self.seed_minima(target) {
            if self.exhausted() {
                return Inversion::Off;
            }
            found.push(self.descend(target, seed));
        }
        found.retain(|d| d.distance <= reach.off);
        found.sort_by(|a, b| a.distance.total_cmp(&b.distance));
        let Some(best) = found.first() else { return Inversion::Off };
        let near = reach.on.max(4.0 * best.distance);
        let rivals: Vec<&Descent> = found[1..].iter().filter(|d| d.distance <= near && self.apart(target, best, d, reach.on)).collect();
        if rivals.is_empty() {
            return Inversion::Found(best.u, best.v);
        }
        let Some((pu, pv)) = previous else { return Inversion::Ambiguous };
        let pick = std::iter::once(best).chain(rivals).min_by(|a, b| {
            self.parameter_distance((pu, pv), (a.u, a.v)).total_cmp(&self.parameter_distance((pu, pv), (b.u, b.v)))
        });
        pick.map_or(Inversion::Ambiguous, |d| Inversion::Found(d.u, d.v))
    }

    /// Whether a descent stopped on the domain edge of a closed direction,
    /// where the nearest point may lie across the seam.
    fn held_at_seam(&self, d: &Descent) -> bool {
        let (u0, u1) = self.u_range;
        let (v0, v1) = self.v_range;
        (self.closed.0 && (d.u <= u0 || d.u >= u1)) || (self.closed.1 && (d.v <= v0 || d.v >= v1))
    }

    /// Parameter distance as fractions of each axis' domain, across the seam
    /// of a closed direction.
    fn parameter_distance(&self, a: (f64, f64), b: (f64, f64)) -> f64 {
        let axis = |x: f64, y: f64, (lo, hi): (f64, f64), closed: bool| {
            let mut d = (x - y) / (hi - lo);
            if closed {
                d -= d.round();
            }
            d * d
        };
        (axis(a.0, b.0, self.u_range, self.closed.0) + axis(a.1, b.1, self.v_range, self.closed.1)).sqrt()
    }

    /// Whether `a` and `b` lie on different sheets: the surface between their
    /// parameters leaves the target, so they are not one point found twice.
    fn apart(&self, target: &Point3<f64>, a: &Descent, b: &Descent, on: f64) -> bool {
        let half = |x: f64, y: f64, (lo, hi): (f64, f64), closed: bool| {
            let mut d = y - x;
            if closed {
                d -= (d / (hi - lo)).round() * (hi - lo);
            }
            x + d * 0.5
        };
        let mid = self.point(half(a.u, b.u, self.u_range, self.closed.0), half(a.v, b.v, self.v_range, self.closed.1));
        (mid - target).norm() > on.max(a.distance.max(b.distance) * 2.0)
    }

    /// Seeds to descend from: the seed grid's local minima of distance to
    /// `target`, nearest first, and the nearest grid points themselves, at
    /// most [`MAX_SEEDS`] of each. A fold narrower than a grid cell has no
    /// minimum of its own on the grid; one of the nearest points lies on it.
    fn seed_minima(&self, target: &Point3<f64>) -> Vec<(f64, f64)> {
        let (nu, nv) = self.grid;
        self.charge(self.seeds.len() as u64 * 10);
        let distance: Vec<f64> = self.seeds.iter().map(|p| (p - target).norm_squared()).collect();
        let at = |i: usize, j: usize| distance[i * (nv + 1) + j];
        // The least `MAX_SEEDS` of each kind, in order, kept as the grid is
        // walked. Cells are distinct, so the order is total and the same
        // seeds come out whatever the walk.
        let order = |a: &(f64, usize, usize), b: &(f64, usize, usize)| a.0.total_cmp(&b.0).then((a.1, a.2).cmp(&(b.1, b.2)));
        let keep = |least: &mut Vec<(f64, usize, usize)>, key: (f64, usize, usize)| {
            let index = least.partition_point(|k| order(k, &key).is_lt());
            if index < MAX_SEEDS {
                least.insert(index, key);
                least.truncate(MAX_SEEDS);
            }
        };
        let mut nearest = Vec::with_capacity(MAX_SEEDS + 1);
        let mut minima = Vec::with_capacity(MAX_SEEDS + 1);
        for i in 0..=nu {
            for j in 0..=nv {
                let d = at(i, j);
                keep(&mut nearest, (d, i, j));
                let lowest = (i.saturating_sub(1)..=(i + 1).min(nu))
                    .all(|a| (j.saturating_sub(1)..=(j + 1).min(nv)).all(|b| at(a, b) >= d));
                if lowest {
                    keep(&mut minima, (d, i, j));
                }
            }
        }
        let mut cells: Vec<(usize, usize)> = Vec::with_capacity(2 * MAX_SEEDS);
        for (_, i, j) in minima.into_iter().chain(nearest) {
            if !cells.contains(&(i, j)) {
                cells.push((i, j));
            }
        }
        let (u0, u1) = self.u_range;
        let (v0, v1) = self.v_range;
        cells.into_iter().map(|(i, j)| (u0 + (u1 - u0) * (i as f64 / nu as f64), v0 + (v1 - v0) * (j as f64 / nv as f64))).collect()
    }

    /// Damped Gauss-Newton on `|S(u, v) - target|^2` inside the domain.
    fn descend(&self, target: &Point3<f64>, (u, v): (f64, f64)) -> Descent {
        let (u0, u1) = self.u_range;
        let (v0, v1) = self.v_range;
        let (mut u, mut v) = (u.clamp(u0, u1), v.clamp(v0, v1));
        let mut jet = self.jet(u, v);
        let mut distance = (jet.point - target).norm_squared();
        for _ in 0..MAX_ITERATIONS {
            if distance == 0.0 || self.exhausted() {
                break;
            }
            let (su, sv) = (jet.su, jet.sv);
            let r = jet.point - target;
            let (a, b, c) = (su.dot(&su), su.dot(&sv), sv.dot(&sv));
            let (gu, gv) = (su.dot(&r), sv.dot(&r));
            let det = a * c - b * b;
            let (du, dv) = if det > tol::BSPLINE_INVERT_SINGULAR_REL * a * c && det > 0.0 {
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
                if self.exhausted() {
                    break;
                }
                let nu = (u + du * scale).clamp(u0, u1);
                let nv = (v + dv * scale).clamp(v0, v1);
                let next = self.jet(nu, nv);
                let next_distance = (next.point - target).norm_squared();
                if next_distance < distance {
                    stepped = Some((nu, nv, next, next_distance));
                    break;
                }
                scale *= 0.5;
            }
            let Some((nu, nv, next, next_distance)) = stepped else { break };
            let small = (nu - u).abs() <= (u1 - u0) * tol::BSPLINE_INVERT_STEP_CONVERGED
                && (nv - v).abs() <= (v1 - v0) * tol::BSPLINE_INVERT_STEP_CONVERGED;
            (u, v, jet, distance) = (nu, nv, next, next_distance);
            if small {
                break;
            }
        }
        Descent { u, v, distance: distance.sqrt() }
    }
}

#[cfg(test)]
mod tests {
    use super::super::bspline_plan::lower_bspline;
    use super::*;
    use ifc_lite_core::EntityDecoder;

    /// A quarter cylinder with these weights on its three rows.
    fn quarter_cylinder(weights: [f64; 3]) -> BSplinePlan {
        let mut decoder = EntityDecoder::new(
            "#1=IFCCARTESIANPOINT((1.,0.,0.));\n#2=IFCCARTESIANPOINT((1.,0.,1.));\n#3=IFCCARTESIANPOINT((1.,1.,0.));\n\
#4=IFCCARTESIANPOINT((1.,1.,1.));\n#5=IFCCARTESIANPOINT((0.,1.,0.));\n#6=IFCCARTESIANPOINT((0.,1.,1.));\n\
#10=IFCBSPLINESURFACEWITHKNOTS(2,1,((#1,#2),(#3,#4),(#5,#6)),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n",
        );
        let surface = decoder.decode_by_id(10).expect("the surface decodes");
        let weights = Some(weights.map(|w| vec![w; 2]).to_vec());
        lower_bspline(&surface, &mut decoder, weights, crate::TessellationQuality::Medium, (0.0, 0.0, 0.0)).expect("the surface reads")
    }

    /// A second sum costs several evaluations and is charged as such, or a file
    /// could multiply the work its trims are allowed. Ordinary weights pay nothing.
    #[test]
    fn a_second_sum_is_charged_to_the_work_budget_14225() {
        let spent = |scale: f64| {
            let plan = quarter_cylinder([scale, std::f64::consts::FRAC_1_SQRT_2 * scale, scale]);
            let sampler = Sampler::new(&plan).expect("the surface samples");
            let seeds = sampler.work.get();
            sampler.point(0.3, 0.5);
            (seeds, sampler.work.get() - seeds)
        };
        let (one, (nu, nv)) = (quarter_cylinder([1.0; 3]).net().unwrap().evaluation_work(), quarter_cylinder([1.0; 3]).segments());
        let grid = ((nu + 1) * (nv + 1)) as u64;
        assert_eq!(spent(1.0), (grid * one, one));
        assert_eq!(spent(2f64.powi(-1000)), (11 * grid * one, 11 * one));
    }
}
