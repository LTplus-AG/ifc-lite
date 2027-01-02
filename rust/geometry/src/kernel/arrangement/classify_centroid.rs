// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact arranged-triangle boundary centroid incidence (#7292).

use super::super::{cross3, drop_axis_of, e, orient2d_any, sub_f64, Sign, Tri};
use crate::kernel::broadphase::{Aabb, Bvh};
use crate::kernel::predicates::orient3d_explicit;
use crate::kernel::{budget, ImplicitPoint};

/// Finite opposite-side probes can straddle a nearby distinct boundary.
/// Use the actual arranged triangle's exact centroid: rounding its three
/// materialized f64 coordinates can move a legitimate centroid off its plane.
pub(in super::super) struct BoundaryCentroid<'a> {
    interner: &'a crate::kernel::interner::Interner,
    vids: [super::super::Vid; 3],
    source: [&'a ImplicitPoint; 3],
    interval: Option<crate::kernel::interval::IvLam>,
    exact_charged: std::cell::Cell<bool>,
    pub(super) point: std::cell::OnceCell<[num_rational::BigRational; 3]>,
}

impl<'a> BoundaryCentroid<'a> {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in super::super) fn new(arr: &'a super::super::Arrangement, tri: [super::super::Vid; 3]) -> Option<Self> {
        if budget::tripped() { return None; }
        Some(Self {
            interner: &arr.interner,
            vids: tri,
            source: tri.map(|v| arr.interner.get(v)),
            interval: centroid_interval(tri.map(|v| *arr.interner.lam_iv(v))),
            exact_charged: std::cell::Cell::new(false),
            point: std::cell::OnceCell::new(),
        })
    }

    pub(in super::super) fn outside_aabb(&self, aabb: &([f64; 3], [f64; 3])) -> bool {
        self.interval.as_ref().is_some_and(|c| centroid_outside_aabb(c, aabb))
    }

    fn charge_centroid_once(&self) -> bool {
        if budget::tripped() { return false; }
        if !self.exact_charged.replace(true) {
            budget::note_escalation();
            if budget::tripped() { return false; }
        }
        true
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn exact_point(&self) -> Option<&[num_rational::BigRational; 3]> {
        use crate::kernel::rational::ops::{add, over};
        if budget::tripped() { return None; }
        if self.point.get().is_none() {
            // Charge actual exact centroid construction once. An interval
            // rejection needs neither rational coordinates nor an escalation.
            if !self.charge_centroid_once() { return None; }
            self.point.get_or_init(|| {
                let p = self.source.map(crate::kernel::rational::point_of);
                let three = num_rational::BigRational::from_integer(3.into());
                over(&std::array::from_fn(|k| add(&add(&p[0][k], &p[1][k]), &p[2][k])), &three)
            });
        }
        self.point.get()
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in super::super) fn on_surface(&self, others: &[Tri]) -> bool {
        self.on_any(others, None)
    }

    /// [`Self::on_surface`] over the triangles that `tree` finds near the centroid. Each
    /// leaf of `tree` is the box of its triangle in `others`, or a larger one.
    ///
    /// The answer and the charged units are those of the scan by construction:
    /// - a triangle that is left out has its box apart from [`search_box`], so
    ///   `centroid_outside_bounds` rejects it, before anything is charged;
    /// - the others come in the order of the scan, so the same one is the first hit, and
    ///   a limit ends the search at the same unit.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in super::super) fn on_surface_in(&self, others: &[Tri], tree: &Bvh) -> bool {
        let near = self.interval.as_ref().filter(|_| others.len() > super::super::ray_bvh::FEW_FACES)
            .and_then(|c| search_box(c, tree));
        let Some(near) = near else { return self.on_surface(others) };
        let mut hits = Vec::new();
        tree.query(&near, &mut hits);
        hits.sort_unstable();
        self.on_any(others, Some(&hits))
    }

    /// Whether one of `others` has the centroid, or one of those that are `picked` from them.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn on_any(&self, others: &[Tri], picked: Option<&[u32]>) -> bool {
        use crate::kernel::rational::{orient2d_exact_pt, orient3d_exact_pt};
        for n in 0..picked.map_or(others.len(), <[u32]>::len) {
            let t = &others[picked.map_or(n, |p| p[n] as usize)];
            if budget::tripped() { return false; }
            if self.interval.as_ref().is_some_and(|c| {
                centroid_outside_bounds(c, t)
                    || centroid_plane_sign(c, t).is_some_and(|s| s != Sign::Zero)
            }) {
                continue;
            }
            let n = cross3(sub_f64(t[1], t[0]), sub_f64(t[2], t[0]));
            let axis = drop_axis_of(n);
            let winding = orient2d_any(&e(t[0]), &e(t[1]), &e(t[2]), axis);
            if winding == Sign::Zero { continue; }
            // Sound interval 2D edge filter: a definite opposite-side sign
            // rejects outside coplanar triangles without BigRational work.
            let mut all_strictly_inside = false;
            if let Some(c) = self.interval.as_ref() {
                let opp = winding.flip();
                let mut strict = true;
                let mut outside = false;
                for i in 0..3 {
                    match centroid_edge_sign(c, t[i], t[(i + 1) % 3], axis) {
                        Some(s) if s == opp => { outside = true; break; }
                        Some(s) if s == winding => {}
                        _ => strict = false,
                    }
                }
                if outside { continue; }
                all_strictly_inside = strict;
            }
            // Affine plane check on the three arranged vertices avoids BigRational
            // whenever all three lie on `t`'s plane (the coplanar hit majority)
            // or all three lie strictly on one side of it.
            let v_signs = [
                vertex_plane_sign(self.interner, self.vids[0], t),
                vertex_plane_sign(self.interner, self.vids[1], t),
                vertex_plane_sign(self.interner, self.vids[2], t),
            ];
            if matches!(
                v_signs,
                [Some(Sign::Positive), Some(Sign::Positive), Some(Sign::Positive)]
                    | [Some(Sign::Negative), Some(Sign::Negative), Some(Sign::Negative)]
            ) {
                continue;
            }
            let all_on_plane = matches!(v_signs, [Some(Sign::Zero), Some(Sign::Zero), Some(Sign::Zero)]);
            if all_on_plane && all_strictly_inside {
                if !self.charge_centroid_once() { return false; }
                budget::note_escalation();
                if budget::tripped() { return false; }
                for _ in 0..3 {
                    budget::note_escalation();
                    if budget::tripped() { return false; }
                }
                return true;
            }
            let Some(point) = self.exact_point() else { return false; };
            budget::note_escalation();
            if budget::tripped() { return false; }
            if !all_on_plane && orient3d_exact_pt(point, t[0], t[1], t[2]) != Sign::Zero {
                continue;
            }
            let mut inside = true;
            for i in 0..3 {
                budget::note_escalation();
                if budget::tripped() { return false; }
                if orient2d_exact_pt(point, t[i], t[(i + 1) % 3], axis) == winding.flip() {
                    inside = false;
                    break;
                }
            }
            if inside { return true; }
        }
        false
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn vertex_plane_sign(
    interner: &crate::kernel::interner::Interner,
    v: super::super::Vid,
    t: &Tri,
) -> Option<Sign> {
    if let ImplicitPoint::Explicit(p) = interner.get(v) {
        let s = orient3d_explicit(*p, t[0], t[1], t[2]);
        if s != Sign::Zero {
            return Some(s);
        }
        // `orient3d_explicit` (Shewchuk f64 expansion) can underflow to 0.0
        // when triple products fall below subnormal f64; only certify Zero via
        // exact integer arithmetic (`fixed`), otherwise return None so the
        // caller runs `orient3d_exact_pt`.
        return interner
            .lam(v)
            .as_ref()
            .and_then(|lam| crate::kernel::fixed::indirect_orient3d_from_lam(lam, t[0], t[1], t[2]));
    }
    let iv = interner.lam_iv(v);
    if let Some(s) = crate::kernel::interval::indirect_orient3d(&iv.0, iv.1, t[0], t[1], t[2]) {
        return Some(s);
    }
    interner
        .lam(v)
        .as_ref()
        .and_then(|lam| crate::kernel::fixed::indirect_orient3d_from_lam(lam, t[0], t[1], t[2]))
}

fn finite_interval(i: crate::kernel::interval::RnInterval) -> Option<crate::kernel::interval::RnInterval> {
    (i.lo.is_finite() && i.hi.is_finite() && i.lo <= i.hi).then_some(i)
}

/// Homogeneous centroid: sum(lambda_i * d_j * d_k) / (3*d0*d1*d2).
/// Every operation rounds outward; no materialized f64 point is averaged.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn centroid_interval(points: [crate::kernel::interval::IvLam; 3]) -> Option<crate::kernel::interval::IvLam> {
    use crate::kernel::interval::RnInterval;
    for (lambda, d) in points {
        for i in lambda { finite_interval(i)?; }
        finite_interval(d)?;
        if !matches!(d.sign(), Some(Sign::Positive | Sign::Negative)) { return None; }
    }
    let weights = [
        finite_interval(points[1].1.mul(points[2].1))?,
        finite_interval(points[0].1.mul(points[2].1))?,
        finite_interval(points[0].1.mul(points[1].1))?,
    ];
    let d = finite_interval(finite_interval(points[0].1.mul(weights[0]))?.mul(RnInterval::point(3.0)))?;
    if !matches!(d.sign(), Some(Sign::Positive | Sign::Negative)) { return None; }
    let mut lambda = [RnInterval::point(0.0); 3];
    for k in 0..3 {
        let terms = [
            finite_interval(points[0].0[k].mul(weights[0]))?,
            finite_interval(points[1].0[k].mul(weights[1]))?,
            finite_interval(points[2].0[k].mul(weights[2]))?,
        ];
        lambda[k] = finite_interval(finite_interval(terms[0].add(terms[1]))?.add(terms[2]))?;
    }
    Some((lambda, d))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn centroid_outside_aabb(c: &crate::kernel::interval::IvLam, aabb: &([f64; 3], [f64; 3])) -> bool {
    use crate::kernel::interval::RnInterval;
    let Some(denominator) = c.1.sign().filter(|s| *s != Sign::Zero) else { return false; };
    if finite_interval(c.1).is_none() { return false; }
    for k in 0..3 {
        if finite_interval(c.0[k]).is_none() || !aabb.0[k].is_finite() || !aabb.1[k].is_finite() { continue; }
        let compare = |bound| {
            let product = finite_interval(c.1.mul(RnInterval::point(bound)))?;
            let difference = finite_interval(c.0[k].sub(product))?;
            Some(crate::kernel::assemble_sign(difference.sign()?, &[denominator]))
        };
        if compare(aabb.0[k]) == Some(Sign::Negative) || compare(aabb.1[k]) == Some(Sign::Positive) {
            return true;
        }
    }
    false
}

/// A box such that `centroid_outside_bounds` rejects every triangle of `tree` apart
/// from it. `None` if that is not certain.
///
/// With the centroid at `lambda / d`, the rejection of a triangle that ends at `v`
/// needs the sign of `lambda - d * v` from intervals. `v` is at least `MARGIN / 2`
/// times `m` away from every quotient of their ends, where `m` is at least `reach`
/// and so at least `|v|`. So for both ends of `d` the difference is at least
/// `2^-41 * |d| * m`, and rounding takes at most `2^-51 * |d| * m` of it. The two
/// conditions keep each step from overflowing, which would decline the sign, and the
/// difference from being so small that underflow matters.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn search_box((lambda, d): &crate::kernel::interval::IvLam, tree: &Bvh) -> Option<Aabb> {
    const MARGIN: f64 = 1.0 / 1_099_511_627_776.0; // 2^-40
    let (lo, hi) = tree.root_aabb()?;
    let reach = lo.iter().chain(&hi).fold(0.0f64, |m, v| m.max(v.abs()));
    let (d_min, d_max) = (d.lo.abs().min(d.hi.abs()), d.lo.abs().max(d.hi.abs()));
    let largest = lambda.iter().fold(reach * d_max, |m, l| m.max(l.lo.abs()).max(l.hi.abs()));
    if !((4.0 * largest).is_finite() && reach * MARGIN * d_min >= f64::MIN_POSITIVE) { return None; }
    let mut near = ([0.0; 3], [0.0; 3]);
    for (k, lambda) in lambda.iter().enumerate() {
        let (a, b) = crate::kernel::arrangement::mixed::coordinate(*lambda, *d)?;
        let margin = MARGIN * reach.max(a.abs()).max(b.abs());
        (near.0[k], near.1[k]) = (a - margin, b + margin);
    }
    Some(near)
}

/// A strict homogeneous coordinate comparison can reject remote coplanar
/// triangles too. Uncertainty retains the candidate; there is no division,
/// rounded centroid, padding, or geometric tolerance in this AABB query.
pub(super) fn centroid_outside_bounds(c: &crate::kernel::interval::IvLam, t: &Tri) -> bool {
    if t.iter().flatten().any(|v| !v.is_finite()) {
        return false;
    }
    let lo = std::array::from_fn(|k| t[0][k].min(t[1][k]).min(t[2][k]));
    let hi = std::array::from_fn(|k| t[0][k].max(t[1][k]).max(t[2][k]));
    centroid_outside_aabb(c, &(lo, hi))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn centroid_plane_sign(c: &crate::kernel::interval::IvLam, t: &Tri) -> Option<Sign> {
    // The shared determinant includes products up to degree four in these
    // inputs. 64*m^4 bounds every intermediate (m>=1); if that bound overflows,
    // decline the filter rather than risk an infinity/NaN endpoint operation.
    if !matches!(c.1.sign(), Some(Sign::Positive | Sign::Negative)) { return None; }
    let mut m = 1.0_f64;
    for i in c.0.into_iter().chain([c.1]) {
        finite_interval(i)?;
        m = m.max(i.lo.abs()).max(i.hi.abs());
    }
    for p in t { for &v in p { if !v.is_finite() { return None; } m = m.max(v.abs()); } }
    let square = m * m;
    if !(64.0 * square * square).is_finite() { return None; }
    crate::kernel::interval::indirect_orient3d(&c.0, c.1, t[0], t[1], t[2])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn centroid_edge_sign(
    c: &crate::kernel::interval::IvLam,
    b: [f64; 3],
    d: [f64; 3],
    axis: crate::kernel::DropAxis,
) -> Option<Sign> {
    if !matches!(c.1.sign(), Some(Sign::Positive | Sign::Negative)) { return None; }
    let mut m = 1.0_f64;
    for i in c.0.into_iter().chain([c.1]) {
        finite_interval(i)?;
        m = m.max(i.lo.abs()).max(i.hi.abs());
    }
    for p in [b, d] { for &v in &p { if !v.is_finite() { return None; } m = m.max(v.abs()); } }
    if !(16.0 * m * m * m).is_finite() { return None; }
    crate::kernel::interval::indirect_orient2d(&c.0, c.1, b, d, axis)
}

#[cfg(test)]
#[path = "classify_search_box_tests.rs"]
mod search_box_tests;
