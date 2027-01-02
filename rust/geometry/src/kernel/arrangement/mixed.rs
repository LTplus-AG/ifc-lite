// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Complete raw/cop and cop/cop crossings using original supporting planes.
//! Existing raw/raw construction and ordering run first, unchanged. Invalid
//! support metadata is never used to manufacture a projected-only triple point.
use super::*;
use crate::kernel::{budget, interval, predicates::orient3d};
use num_traits::Zero;
use std::cmp::Ordering;
#[path = "mixed_broadphase.rs"]
mod broadphase;
pub(super) use broadphase::{coordinate, Candidates};

pub(super) struct Supported {
    pub constraint: Constraint,
    pub support: Tri,
}
struct Validated {
    lambda: (interval::IvLam, interval::IvLam),
    valid: bool,
}
pub(super) struct Built {
    pub constraints: Vec<Vec<Constraint>>,
    segments: Vec<Vec<Supported>>,
    validated: Vec<Option<Vec<Option<Validated>>>>,
}
fn charge() -> bool {
    if budget::tripped() { return false; }
    budget::note_escalation();
    !budget::tripped()
}
fn finite(p: &ImplicitPoint) -> bool {
    let f = |p: &[f64; 3]| p.iter().all(|v| v.is_finite());
    match p {
        ImplicitPoint::Explicit(p) => f(p),
        ImplicitPoint::Lpi(l) => [l.p,l.q,l.r,l.s,l.t].iter().all(f),
        ImplicitPoint::Tpi(t) => t.planes.iter().flatten().all(f),
    }
}
fn defined(p: &ImplicitPoint, lambda: &interval::IvLam) -> bool {
    if !finite(p) { return false; }
    if matches!(p, ImplicitPoint::Explicit(_)) { return true; }
    match lambda.1.sign() {
        Some(Sign::Positive | Sign::Negative) => true,
        Some(Sign::Zero) => false,
        None => charge() && !crate::kernel::rational::lambda_of(p).1.is_zero(),
    }
}
/// Whether `p` is level with all three corners of `t`.
fn level_with(p: &[f64; 3], t: &Tri) -> bool {
    (0..3).any(|k| t.iter().all(|corner| corner[k] == p[k]))
}
/// Whether an implicit `p` is on the plane of `t` by the way it is made: as a point of a
/// line that is in that plane, or as a point of that plane itself. If the point or the
/// plane is undefined, the determinant is zero too, and the cascade says the same.
fn made_on(p: &ImplicitPoint, t: &Tri) -> bool {
    let given_on = |p: &[f64; 3]| t.contains(p) || level_with(p, t);
    let same_plane = |plane: &Tri| plane.iter().all(|corner| t.contains(corner));
    match p {
        ImplicitPoint::Explicit(_) => false,
        ImplicitPoint::Lpi(l) => same_plane(&[l.r, l.s, l.t]) || (given_on(&l.p) && given_on(&l.q)),
        ImplicitPoint::Tpi(x) => x.planes.iter().any(same_plane),
    }
}
fn on_plane(p: &ImplicitPoint, t: &Tri) -> bool {
    if let ImplicitPoint::Explicit(p) = p {
        // Given points charge nothing either way. Level, every product of the expansion has
        // a factor of zero. At a corner it is exact where no product can underflow.
        let exact = |p: &[f64; 3]| p.iter().all(|v| *v == 0.0 || v.abs() >= f64::EPSILON);
        if level_with(p, t) || (t.contains(p) && t.iter().all(exact)) { return true; }
    } else if made_on(p, t) {
        // No interval certifies a zero, so the cascade would charge its one unit here, and
        // then compute it.
        budget::note_escalation();
        return true;
    }
    orient3d(p, &ImplicitPoint::Explicit(t[0]), &ImplicitPoint::Explicit(t[1]),
        &ImplicitPoint::Explicit(t[2])) == Sign::Zero
}
fn on_plane_cached(p: &ImplicitPoint, lam: &interval::IvLam, t: &Tri) -> bool {
    #[cfg(test)]
    tests::CACHED_PLANE_CHECKS.set(tests::CACHED_PLANE_CHECKS.get() + 1);
    if let Some(s) = interval::indirect_orient3d(&lam.0, lam.1, t[0], t[1], t[2]) {
        return s == Sign::Zero;
    }
    on_plane(p, t)
}
fn validate_one(t: &Tri, s: &Supported) -> Option<Validated> {
    if !charge() { return None; }
    let c = &s.constraint;
    let finite = finite(&c.a) && finite(&c.b)
        && t.iter().chain(s.support.iter()).flatten().all(|v| v.is_finite());
    let lambda = if finite {
        (interval::ilambda_cached(&c.a), interval::ilambda_cached(&c.b))
    } else {
        let zero = interval::ilambda_cached(&ImplicitPoint::Explicit([0.;3]));
        (zero, zero)
    };
    let valid = finite && defined(&c.a, &lambda.0) && defined(&c.b, &lambda.1)
        && projection_axis(t).is_some() && projection_axis(&s.support).is_some()
        // Not `on_plane_cached`: a valid endpoint IS on the plane, and an
        // interval filter cannot certify a zero sign, so its tier only added
        // work before this same `on_plane` (#14233). It pays off where most
        // points are off the plane (`propagate_prepared`).
        && on_plane(&c.a, t) && on_plane(&c.b, t)
        && on_plane(&c.a, &s.support) && on_plane(&c.b, &s.support)
        && t.iter().any(|p| !on_plane(&ImplicitPoint::Explicit(*p), &s.support));
    Some(Validated { lambda, valid })
}
#[cfg(test)]
fn validate(t: &Tri, segments: &[Supported]) -> Vec<Validated> {
    let mut out = Vec::new();
    for s in segments {
        let Some(validated) = validate_one(t, s) else { break; };
        out.push(validated);
    }
    out
}

// Share this function item with raw splitting so both stable sorts instantiate
// the same exact comparator, including its predicate-budget side effects.
pub(super) fn order(p: &ImplicitPoint, q: &ImplicitPoint) -> Ordering {
    match cmp_lex(p, q) {
        Sign::Negative => Ordering::Less, Sign::Positive => Ordering::Greater, Sign::Zero => Ordering::Equal,
    }
}
/// Points beside the lambdas cached for them, compared by index: each
/// comparison the sort links is then one small call in the engine.
struct CachedPoints<'a> {
    points: &'a [ImplicitPoint],
    lams: &'a [interval::IvLam],
    fixed: &'a [std::cell::OnceCell<Option<crate::kernel::fixed::Lam>>],
}
impl CachedPoints<'_> {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn cmp(&self, a: usize, b: usize) -> Ordering {
        let (p, piv, pfix) = (&self.points[a], &self.lams[a], &self.fixed[a]);
        let (q, qiv, qfix) = (&self.points[b], &self.lams[b], &self.fixed[b]);
        let s = interval::cmp_lex_from_lam_iv(piv, qiv)
            .or_else(|| {
                budget::note_escalation();
                let lp = pfix.get_or_init(|| crate::kernel::fixed::cached_lambda(p));
                let lq = qfix.get_or_init(|| crate::kernel::fixed::cached_lambda(q));
                match (lp.as_ref(), lq.as_ref()) {
                    (Some(a), Some(b)) => crate::kernel::fixed::cmp_lex_from_lam(a, b)
                        .or_else(|| crate::kernel::fixed::cmp_lex(p, q)),
                    _ => crate::kernel::fixed::cmp_lex(p, q),
                }
            })
            .unwrap_or_else(|| crate::kernel::rational::cmp_lex(p, q));
        match s {
            Sign::Negative => Ordering::Less, Sign::Positive => Ordering::Greater, Sign::Zero => Ordering::Equal,
        }
    }
}
fn cmp_lam_iv_or_order(p: &ImplicitPoint, piv: &interval::IvLam, q: &ImplicitPoint, qiv: &interval::IvLam) -> Ordering {
    if let Some(s) = interval::cmp_lex_from_lam_iv(piv, qiv) {
        return match s {
            Sign::Negative => Ordering::Less, Sign::Positive => Ordering::Greater, Sign::Zero => Ordering::Equal,
        };
    }
    order(p, q)
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn canonical_cached(points: &mut Vec<ImplicitPoint>) -> Option<Vec<interval::IvLam>> {
    if !charge() { return None; }
    let n = points.len();
    if n <= 1 {
        return Some(points.iter().map(interval::ilambda_cached).collect());
    }
    let lams: Vec<interval::IvLam> = points.iter().map(interval::ilambda_cached).collect();
    let fixed: Vec<std::cell::OnceCell<Option<crate::kernel::fixed::Lam>>> =
        (0..n).map(|_| std::cell::OnceCell::new()).collect();
    let mut idx: Vec<usize> = (0..n).collect();
    // Stable index sort using cached interval/fixed lambdas preserves the exact
    // total order and escalation discipline without recomputing TPI lambdas O(n log n) times.
    let cached = CachedPoints { points: points.as_slice(), lams: &lams, fixed: &fixed };
    idx.sort_by(|&a, &b| cached.cmp(a, b));
    if budget::tripped() { return None; }
    idx.dedup_by(|&mut a, &mut b| cached.cmp(a, b) == Ordering::Equal);
    if budget::tripped() { return None; }
    let mut old_pts: Vec<Option<ImplicitPoint>> = points.drain(..).map(Some).collect();
    let mut out_lams = Vec::with_capacity(idx.len());
    for i in idx {
        points.push(old_pts[i].take().expect("unique index"));
        out_lams.push(lams[i]);
    }
    Some(out_lams)
}
fn canonical(points: &mut Vec<ImplicitPoint>) -> bool {
    canonical_cached(points).is_some()
}

/// Validate each spatially candidate support at most once, before crossing
/// predicates. No cop constraints means the legacy raw/raw path incurs no
/// additional predicates.
/// `has_coplanar` covers ALL operands, not just these carriers: a crossing on
/// another operand can require propagation into a locally raw-only seam.
pub(super) fn build(tris: &[Tri], raw: &[Vec<RawSeg>], cop: &[Vec<SupportedClip>],
    generated: &mut Vec<ImplicitPoint>, has_coplanar: bool) -> Built {
    let mut out = Built { constraints: Vec::new(), segments: Vec::new(), validated: Vec::new() };
    for (i,t) in tris.iter().enumerate() {
        if budget::tripped() { break; }
        let mut segments = split_crossings(t, &raw[i]);
        if !has_coplanar {
            // No operand can generate a mixed crossing. Consume the unchanged
            // raw/raw splitter output without cloning it for unused supports.
            debug_assert!(cop[i].is_empty());
            out.constraints.push(segments.into_iter().map(|s| s.constraint).collect());
            continue;
        }
        let raw_count = segments.len();
        segments.extend(cop[i].iter().map(|c| Supported {
            constraint: Constraint { a:c.a.clone(), b:c.b.clone() }, support:c.support,
        }));
        let mut constraints = Vec::new();
        let mut checked = None;
        if cop[i].is_empty() {
            constraints.extend(segments.iter().map(|s| s.constraint.clone()));
        } else if let Some((axis,_)) = projection_axis(t) {
            let mut valid: Vec<Option<Validated>> = (0..segments.len()).map(|_| None).collect();
            let mut splits = vec![Vec::new(); segments.len()];
            // Interval boxes need no exact predicates. Unknown or undefined
            // endpoint intervals retain candidates for full support validation.
            let candidates = broadphase::Candidates::unvalidated(&segments);
            for k in 0..segments.len() {
                for l in candidates.after(k) {
                    if k < raw_count && l < raw_count { continue; }
                    if !charge() { break; }
                    if valid[k].is_none() { valid[k] = validate_one(t, &segments[k]); }
                    if budget::tripped() { break; }
                    if valid[l].is_none() { valid[l] = validate_one(t, &segments[l]); }
                    if budget::tripped() { break; }
                    let (Some(a), Some(b)) = (&valid[k], &valid[l]) else { continue; };
                    if !a.valid || !b.valid { continue; }
                    let ca = &segments[k].constraint; let cb = &segments[l].constraint;
                    if segments_cross((&a.lambda.0,&ca.a), (&a.lambda.1,&ca.b),
                        (&b.lambda.0,&cb.a), (&b.lambda.1,&cb.b),axis) {
                        // Valid endpoints on BOTH original supporting planes,
                        // proper crossing on t: these three planes are independent.
                        let p = ImplicitPoint::Tpi(Tpi { planes:[*t,segments[k].support,segments[l].support] });
                        splits[k].push(p.clone()); splits[l].push(p.clone()); generated.push(p);
                    }
                }
                if budget::tripped() { break; }
            }
            for (s,mut split) in segments.iter().zip(splits) {
                if budget::tripped() { break; }
                if split.is_empty() { constraints.push(s.constraint.clone()); continue; }
                split.push(s.constraint.a.clone()); split.push(s.constraint.b.clone());
                if !canonical(&mut split) { break; }
                constraints.extend(split.windows(2).map(|w| Constraint { a:w[0].clone(),b:w[1].clone() }));
            }
            checked = Some(valid);
        } else {
            constraints.extend(segments.iter().map(|s| s.constraint.clone()));
        }
        out.constraints.push(constraints); out.segments.push(segments); out.validated.push(checked);
    }
    out
}

/// Canonicalized generated crossing set shared across every operand in an
/// arrangement so N-ary unions sort and build its broadphase once, not N times.
pub(super) struct PreparedGenerated {
    points: Vec<ImplicitPoint>,
    lambdas: Vec<interval::IvLam>,
    boxes: Vec<Option<crate::kernel::broadphase::Aabb>>,
    candidates: broadphase::Candidates,
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn prepare_generated(generated: &[ImplicitPoint]) -> Option<PreparedGenerated> {
    if generated.is_empty() || budget::tripped() { return None; }
    let mut points = generated.to_vec();
    let lambdas = canonical_cached(&mut points)?;
    let boxes: Vec<Option<crate::kernel::broadphase::Aabb>> = points
        .iter()
        .zip(&lambdas)
        .map(|(p, l)| broadphase::Candidates::point_box(p, l))
        .collect();
    let candidates = broadphase::Candidates::from_point_boxes(boxes.clone());
    Some(PreparedGenerated { points, lambdas, boxes, candidates })
}

/// A crossing generated on B may lie on A's existing seam too. Explicitly pass
/// that exact point to every supported constraint that contains it, BEFORE any
/// carrier is retriangulated. A shared interner alone does not split A's seam.
#[cfg(test)]
pub(super) fn propagate(tris: &[Tri], built: &mut Built, generated: &[ImplicitPoint],
    points: &mut [Vec<ImplicitPoint>]) {
    let Some(prepared) = prepare_generated(generated) else { return; };
    propagate_prepared(tris, built, &prepared, points);
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn propagate_prepared(tris: &[Tri], built: &mut Built, prepared: &PreparedGenerated,
    points: &mut [Vec<ImplicitPoint>]) {
    if prepared.points.is_empty() || budget::tripped() { return; }
    for (i,t) in tris.iter().enumerate().take(built.segments.len()) {
        if budget::tripped() { break; }
        if built.segments[i].is_empty() { continue; }
        // Bounds use the actual seams, including raw-only seams. Carrier AABBs
        // cannot cull these points: finite cop clips can extend beyond them.
        // Unknown endpoint intervals keep all candidates and exact validation.
        // The seam tree is built only for a carrier some point can reach: a
        // distant carrier used to build one per call and throw it away (#14048).
        let boxes = broadphase::Candidates::segment_boxes(&built.segments[i]);
        let point_indices = prepared.candidates.overlapping(broadphase::Candidates::bounds_of(&boxes));
        if point_indices.is_empty() { continue; }
        let candidates = broadphase::Candidates::from_point_boxes(boxes);
        let Some((axis,_)) = projection_axis(t) else { continue; };
        let valid = built.validated[i].get_or_insert_with(||
            (0..built.segments[i].len()).map(|_| None).collect());
        let before = points[i].len();
        for j in point_indices {
            let p = &prepared.points[j];
            let lam = &prepared.lambdas[j];
            let segment_indices = candidates.overlapping(prepared.boxes[j]);
            if segment_indices.is_empty() { continue; }
            if !charge() { break; }
            if !on_plane_cached(p, lam, t) { continue; }
            for k in segment_indices {
                if valid[k].is_none() {
                    valid[k] = validate_one(t, &built.segments[i][k]);
                }
                if budget::tripped() { break; }
                let Some(s) = valid[k].as_ref().filter(|s| s.valid) else { continue; };
                if !charge() { break; }
                let c = &built.segments[i][k].constraint;
                if orient2d_end((&s.lambda.0,&c.a),(&s.lambda.1,&c.b),(lam,p),axis) == Sign::Zero {
                    let ((a, al), (b, bl)) = if cmp_lam_iv_or_order(&c.a, &s.lambda.0, &c.b, &s.lambda.1) == Ordering::Greater {
                        ((&c.b, &s.lambda.1), (&c.a, &s.lambda.0))
                    } else {
                        ((&c.a, &s.lambda.0), (&c.b, &s.lambda.1))
                    };
                    if cmp_lam_iv_or_order(a, al, p, lam) != Ordering::Greater
                        && cmp_lam_iv_or_order(p, lam, b, bl) != Ordering::Greater
                    {
                        points[i].push(p.clone()); break;
                    }
                }
            }
        }
        if points[i].len() != before && !budget::tripped() { let _ = canonical(&mut points[i]); }
    }
}

#[cfg(test)]
#[path = "mixed_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "mixed_lazy_tests.rs"]
mod lazy_tests;

#[cfg(test)]
#[path = "mixed_short_ways_tests.rs"]
mod short_ways_tests;
