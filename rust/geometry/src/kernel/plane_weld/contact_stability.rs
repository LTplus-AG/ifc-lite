// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sufficient initial-foot contact escape from the existing uncertainty body.
//! This NEW admission restriction is not an intersection-error, intent or
//! composed Boolean theorem. The caller retains every old transversal premise.
use super::{axis_rescue::AxisPlane, selection::Face, NearBand, Tri};
use crate::kernel::{
    budget, near_band::vertex_bits, tritri::exact_symbolic_point, ImplicitPoint,
};
use num_rational::BigRational as R;
use num_traits::{Signed, Zero};
type V = [R; 3];
fn vector(p: [f64; 3]) -> Option<V> {
    Some([R::from_float(p[0])?, R::from_float(p[1])?, R::from_float(p[2])?])
}
fn sub(a: &V, b: &V) -> V { std::array::from_fn(|k| &a[k] - &b[k]) }
fn dot(a: &V, b: &V) -> R { (0..3).map(|k| &a[k] * &b[k]).sum() }
struct Body { noise: V, floor: R }
impl Body {
    fn new(band: &NearBand) -> Option<Self> {
        let (extent, scale, floor) = band.uncertainty_basis();
        let extent = vector(extent)?;
        let scale = R::from_float(scale)?;
        let floor = R::from_float(floor)?;
        if scale.is_negative() || floor.is_negative() || extent.iter().any(Signed::is_negative) { return None; }
        Some(Self { noise: extent.map(|x| x * &scale), floor })
    }
}

fn crossing(a: &V, b: &V, da: &R, db: &R) -> V {
    let t = da / (da - db);
    std::array::from_fn(|k| &a[k] + (&b[k] - &a[k]) * &t)
}

/// The caller has established a strict crossing of a finite host face. Moving
/// the start onto that plane replaces the edge's contact by the proposed foot.
/// Use #7292's exact support test on that edge alone so a triangulation
/// diagonal in the same source triangle cannot supply a spurious escape.
pub(super) fn edge_contact_escapes(
    start: [f64; 3], end: [f64; 3], axis: usize, value: f64, band: &NearBand,
) -> bool {
    budget::note_escalation();
    if budget::tripped() { return true; }
    let (Some(mut foot), Some(b), Some(plane), Some(body)) =
        (vector(start), vector(end), R::from_float(value), Body::new(band))
    else { return true; };
    let da = &foot[axis] - &plane;
    let db = &b[axis] - &plane;
    let old = crossing(&foot, &b, &da, &db);
    foot[axis] = plane;
    endpoint_escapes(&old, &[foot], &body)
}

/// A finite host-clipped section, parameterized from zero to one.
struct Section {
    start: V,
    direction: V,
    length2: R,
    body: Body,
}

impl Section {
    /// Each accepted parameter pairs an old point with a point on a finite
    /// proposed section. The ball and the noise box are both inside the
    /// convex uncertainty body, so interpolation covers the interval between
    /// any two accepted pairs. A failed witness never extends coverage.
    fn interval(&self, points: &[V]) -> Option<(R, R)> {
        let one = R::from_integer(1.into());
        let project = |p: &V| dot(&sub(p, &self.start), &self.direction) / &self.length2;
        let mut lo = one.clone();
        let mut hi = R::zero();
        let mut include = |t: R, p: &V| {
            let delta: V = std::array::from_fn(|k| &self.start[k] + &self.direction[k] * &t - &p[k]);
            if dot(&delta, &delta) <= &self.body.floor * &self.body.floor
                || (0..3).all(|k| delta[k].abs() <= self.body.noise[k])
            {
                if t < lo { lo = t.clone(); }
                if t > hi { hi = t; }
            }
        };
        for p in points {
            include(project(p).max(R::zero()).min(one.clone()), p);
        }
        // A proposed segment may extend past either or both host endpoints.
        if let [p, q] = points {
            let (a, b) = (project(p), project(q));
            if a != b {
                for t in [R::zero(), one.clone()] {
                    let u = (&t - &a) / (&b - &a);
                    if u >= R::zero() && u <= one {
                        let at = std::array::from_fn(|k| &p[k] + (&q[k] - &p[k]) * &u);
                        include(t, &at);
                    }
                }
            }
        }
        (lo <= hi).then_some((lo, hi))
    }
}

/// Follow the original section across paired planar diagonals only. A neighbor
/// can replace a lost piece only where its proposed finite section covers it.
/// Require a gap-free union, including both ends of the host-clipped segment.
pub(super) fn section_escapes(
    section: &[ImplicitPoint; 2], source: &Tri, propose: &impl Fn(Tri) -> Tri,
    axis: usize, value: f64, edges: &super::finite::Edges, band: &NearBand,
    spend: &mut impl FnMut(usize) -> bool,
) -> bool {
    use super::separate_incidence::key;
    budget::note_escalation();
    if budget::tripped() { return true; }
    let (Some(body), Some(start), Some(end), Some(plane)) = (
        Body::new(band), exact_symbolic_point(&section[0]), exact_symbolic_point(&section[1]),
        R::from_float(value),
    ) else { return true; };
    let direction = sub(&end, &start);
    let length2 = dot(&direction, &direction);
    if length2.is_zero() { return true; }
    let old = Section { start, direction, length2, body };
    let one = R::from_integer(1.into());
    let mut pending = vec![*source];
    let mut seen = rustc_hash::FxHashSet::default();
    let mut intervals = Vec::new();
    while let Some(t) = pending.pop() {
        if !spend(4) { return true; }
        let mut id = t.map(|p| key(&p));
        id.sort_unstable();
        if !seen.insert(id) { continue; }
        budget::note_escalation();
        if budget::tripped() { return true; }
        let [Some(a), Some(b), Some(c)] = propose(t).map(vector) else { return true; };
        if let Some(points) = contact(&[a, b, c], axis, &plane) {
            if let Some((lo, hi)) = old.interval(&points) {
                if lo.is_zero() && hi == one { return false; }
                intervals.push((lo, hi));
            }
        }
        for i in 0..3 {
            let (a, b) = (t[i], t[(i + 1) % 3]);
            if a[axis].min(b[axis]) < value && value < a[axis].max(b[axis]) {
                if let Some(next) = edges.across_diagonal(a, b, t[(i + 2) % 3]) {
                    pending.push(next);
                }
            }
        }
    }
    intervals.sort_unstable();
    let mut covered = R::zero();
    for (lo, hi) in intervals {
        if lo > covered { return true; }
        covered = covered.max(hi);
    }
    covered < one
}

/// Exact finite source-triangle/axis-plane contact. Only Point/Segment is
/// supported; a coplanar triangle or an empty contact stays undecided.
fn contact(source: &[V; 3], axis: usize, value: &R) -> Option<Vec<V>> {
    let distances: [R; 3] = std::array::from_fn(|i| &source[i][axis] - value);
    if distances.iter().all(Zero::is_zero) { return None; }
    let mut points = Vec::with_capacity(2);
    for i in 0..3 {
        let j = (i + 1) % 3;
        let mut insert = |p: V| { if !points.contains(&p) { points.push(p); } };
        if distances[i].is_zero() { insert(source[i].clone()); }
        if (&distances[i] * &distances[j]).is_negative() {
            insert(crossing(&source[i], &source[j], &distances[i], &distances[j]));
        }
    }
    (points.len() == 1 || points.len() == 2).then_some(points)
}

/// Closest-point normal provides a SUFFICIENT separating support direction.
/// False is undecided, not a certificate of inclusion for an anisotropic body.
fn endpoint_escapes(p: &V, other: &[V], body: &Body) -> bool {
    let q = if other.len() == 1 { other[0].clone() } else {
        let edge = sub(&other[1], &other[0]);
        let length2 = dot(&edge, &edge);
        if length2.is_zero() { return false; }
        let t = (dot(&sub(p, &other[0]), &edge) / length2).max(R::zero()).min(R::from_integer(1.into()));
        std::array::from_fn(|k| &other[0][k] + &edge[k] * &t)
    };
    let d = sub(p, &q);
    let nn = dot(&d, &d);
    if nn.is_zero() { return false; }
    let projected: R = (0..3).map(|k| d[k].abs() * &body.noise[k]).sum();
    let support2 = (&body.floor * &body.floor * &nn).max(&projected * &projected);
    &nn * &nn > support2
}
fn either_direction_escapes(a: &[V], b: &[V], body: &Body) -> bool {
    a.iter().any(|p| endpoint_escapes(p, b, body)) || b.iter().any(|p| endpoint_escapes(p, a, body))
}

#[cold]
#[inline(never)]
pub(super) fn escapes_original_contact(
    source: &Tri, original: [f64; 3], initial_foot: [f64; 3], face: &Face, band: &NearBand,
) -> bool {
    if budget::tripped() || !source.iter().flatten().chain(original.iter()).chain(initial_foot.iter()).all(|x| x.is_finite()) { return false; }
    let Some(plane) = AxisPlane::new(face.t, face.band2) else { return false; };
    let (axis, value) = plane.axis_value();
    if initial_foot[axis] != value || (0..3).any(|k| k != axis && initial_foot[k].to_bits() != original[k].to_bits()) { return false; }
    let matches: Vec<usize> = (0..3).filter(|&i| vertex_bits(&source[i]) == vertex_bits(&original)).collect();
    if matches.len() != 1 { return false; }
    // Charge this bounded exact query under existing caps. No counter resets,
    // new public mode or unbounded exact escalation is introduced.
    budget::note_escalation();
    if budget::tripped() { return false; }
    let Some(body) = Body::new(band) else { return false; };
    let Some(value) = R::from_float(value) else { return false; };
    let Some(a) = vector(source[0]) else { return false; };
    let Some(b) = vector(source[1]) else { return false; };
    let Some(c) = vector(source[2]) else { return false; };
    let source = [a,b,c];
    let distances: [R;3] = std::array::from_fn(|i| &source[i][axis] - &value);
    if !distances.iter().any(Signed::is_positive) || !distances.iter().any(Signed::is_negative) { return false; }
    let Some(old) = contact(&source, axis, &value).filter(|c| c.len() == 2) else { return false; };
    let mut changed = source;
    let Some(foot) = vector(initial_foot) else { return false; };
    changed[matches[0]] = foot;
    let Some(new) = contact(&changed, axis, &value) else { return false; };
    either_direction_escapes(&old, &new, &body) && !budget::tripped()
}

#[cfg(test)]
#[path = "contact_stability_tests.rs"]
mod tests;
