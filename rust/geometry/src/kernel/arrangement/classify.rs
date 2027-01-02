// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#[cfg(test)]
use super::super::broadphase::Aabb;
use super::super::interner::Vid;
use super::super::predicates::orient2d_any;
use super::super::rational::point_of;
use super::super::{DropAxis, ImplicitPoint, Sign};
use super::coincident::coincident_planes;
use super::ray_parity::operand_extent;
#[cfg(test)]
use super::ray_parity::{exact_seg_hits_tri, point_inside, ray_dir, sound_far};
use super::{Arrangement, BoolOp, Tri};
use num_traits::ToPrimitive;
#[path = "closed_source.rs"]
mod closed_source;
pub(super) use closed_source::strict_closed;
mod components;
pub(super) use components::BComponents;
#[path = "finite_patch.rs"]
mod finite_patch;
mod interface;
use interface::{on_interface_keep, opposed_difference_uses_volume, point_inside_bvh};
#[path = "classify_ray_bvh.rs"]
mod ray_bvh;
#[path = "classify_surface.rs"]
mod surface;
use surface::{surface_normal_near_a, BoundaryCentroid};

// --- winding classification + boolean extraction --------------------------

pub(super) fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
pub(super) fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn e(p: [f64; 3]) -> ImplicitPoint {
    ImplicitPoint::Explicit(p)
}

pub(super) fn to_f64_pt(arr: &Arrangement, v: Vid) -> [f64; 3] {
    let pt = arr.interner.get(v);
    if let ImplicitPoint::Explicit(p) = *pt {
        // The integer and rational paths materialize explicit zero as +0.0.
        return p.map(|coordinate| coordinate + 0.0);
    }
    let idx = v as usize;
    if let Some(Some(p)) = arr.f64_cache.borrow().get(idx).copied() {
        return p;
    }
    // Reuse the interner's already-cached I512 lambda (computed once at intern time)
    // rather than re-deriving it at I1024 in `point_to_f64`; fall to the from-scratch
    // fixed-width path on a cache miss (overflow), then to exact BigRational `point_of`
    // for off-grid points. All three yield the identical f64.
    let p = arr
        .interner
        .lam(v)
        .as_ref()
        .and_then(super::super::fixed::point_to_f64_from_lam)
        .or_else(|| super::super::fixed::point_to_f64(pt))
        .unwrap_or_else(|| {
            let q = point_of(pt);
            // `point_of` never divides by zero, and a finite ratio always converts.
            [q[0].to_f64().unwrap(), q[1].to_f64().unwrap(), q[2].to_f64().unwrap()]
        });
    if let Some(slot) = arr.f64_cache.borrow_mut().get_mut(idx) {
        *slot = Some(p);
    }
    p
}

pub(super) fn sub_f64(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[cfg(test)]
fn centroid(arr: &Arrangement, tri: [Vid; 3]) -> [f64; 3] {
    centroid_of_points(tri.map(|v| to_f64_pt(arr, v)))
}

fn centroid_of_points(c: [[f64; 3]; 3]) -> [f64; 3] {
    [
        (c[0][0] + c[1][0] + c[2][0]) / 3.0,
        (c[0][1] + c[1][1] + c[2][1]) / 3.0,
        (c[0][2] + c[1][2] + c[2][2]) / 3.0,
    ]
}

fn tri_normal([a, b, c]: [[f64; 3]; 3]) -> [f64; 3] {
    cross3(sub_f64(b, a), sub_f64(c, a))
}

fn drop_axis_of(n: [f64; 3]) -> DropAxis {
    let an = [n[0].abs(), n[1].abs(), n[2].abs()];
    if an[0] >= an[1] && an[0] >= an[2] {
        DropAxis::X
    } else if an[1] >= an[2] {
        DropAxis::Y
    } else {
        DropAxis::Z
    }
}

/// The boolean result as ORIENTED Vid triangles.
///
/// A sub-triangle's centroid is classified against the OTHER operand in one of
/// three regimes:
/// 1. **On a coincident SHARED face** (`on_surface_normal` finds a covering,
///    coplanar triangle of the other operand): classify by NORMAL AGREEMENT —
///    keep the A-copy for a co-oriented face on a union/intersection, or an
///    opposite face on a difference; drop the B-copy (dedup). This is the
///    original exact handling and is unchanged.
/// 2. **On a shared INTERFACE plane WITHOUT a coincident face** (the segmented-
///    roof seam end-regions, #960 — the other solid abuts via a NON-coplanar
///    face, so regime 1 misses it and the on-plane ray-cast is undefined):
///    classify by the other solid's presence on the `−n` (inner) side, probed an
///    infinitesimal step off the plane (`solid_side`). This is the fix: such a
///    sub-triangle is an interior interface for union (drop) but was previously
///    mis-routed to the undefined ray-cast and wrongly kept.
/// 3. **Strictly off any shared plane**: the exact centroid ray-cast, as before.
///
/// For union/intersection, a co-oriented DUPLICATE face (same patch, same winding
/// — e.g. unioning identical/overlapping coplanar solids) survives regime 1's
/// keep test on BOTH operands; because the arrangement conforms over one interner
/// it is the SAME oriented Vid triangle on both, so the B-copy is dropped when its
/// rotation-canonical key already appears among the kept A-copies. (A back-to-back
/// interface shares the unordered vertex set but has OPPOSITE winding, so it never
/// collides; both its copies are dissolved by regime 2.)
pub(super) fn boolean_vids(arr: &Arrangement, a: &[Tri], b: &[Tri], op: BoolOp) -> Vec<[Vid; 3]> {
    boolean_vids_components(arr, a, &BComponents::new(&[b]), op).0
}

/// [`boolean_vids`] with the B operand as pairwise-disjoint closed components
/// (see [`BComponents`]). For a single component this is verdict-identical to
/// the historical binary classifier — the AABB gates are pure prefilters — so
/// the pinned boolean manifest is unperturbed.
///
/// Returns `(tris, changed)`. `changed == false` means no A sub-triangle was
/// dropped and no B sub-triangle kept: the result is operand A re-tessellated
/// along the arrangement, bounding the same solid.
pub(super) fn boolean_vids_components(
    arr: &Arrangement,
    a: &[Tri],
    bc: &BComponents,
    op: BoolOp,
) -> (Vec<[Vid; 3]>, bool) {
    use std::collections::HashSet;
    let ext_a = operand_extent(a);
    let a_closed = std::cell::OnceCell::new();
    let a_adjacency = std::cell::OnceCell::new();
    // One BVH over operand A, reused for every B-face inside/outside ray-cast AND
    // coincident/near-surface probe below (the dominant O(|tris_b|·|a|) scans on
    // boolean-heavy meshes). `a_band` (hoisted) feeds the near-surface band.
    let bvh_a = super::super::broadphase::Bvh::build(a);
    // Reuse the box the BVH build already computed, rather than rescanning `a` per
    // coplanar-parent B triangle. `unwrap_or` matters only for an empty `a`, where
    // the box is never read.
    let a_aabb = bvh_a.root_aabb().unwrap_or(([0.0; 3], [0.0; 3]));
    let mut scratch: Vec<u32> = Vec::new();
    let dedup = matches!(op, BoolOp::Union | BoolOp::Intersection);
    let mut a_kept: HashSet<[Vid; 3]> = HashSet::new();
    let mut out = Vec::new();
    for (i, &tri) in arr.tris_a[..arr.owned_a].iter().enumerate() {
        if super::super::budget::tripped() { return (Vec::new(), true); }
        let own_pts = tri.map(|v| to_f64_pt(arr, v));
        let c = centroid_of_points(own_pts);
        let n_own = tri_normal(own_pts);
        let cop_parent = arr.coplanar_a.get(i).copied().unwrap_or(false);
        let keep;
        // regime 1: coincident shared face → classify by normal agreement. Tried
        // EXACT first, then the snap-band-flush analogue (`near_on_surface_normal`)
        // which catches a face left a few µm off a TILTED shared plane by per-axis
        // import snapping (the #1007 flush roof-opening cap). The near test is
        // ungated on the parent flag (like the exact one) because a coincident-
        // shared-face DROP/keep is unconditionally correct.
        //
        // Both tests LOCATE the candidate face from the CENTROID; whether the
        // sub-triangle actually LIES ON it is `coincident_planes` (#4439): its own
        // plane must be near-parallel to the face. Without that, a sub-triangle
        // that merely hugs the intersection LINE of two transversal faces — a
        // needle inside a thin notch (#4439), or one that retriangulation left
        // degenerate onto the line (#3353's `sweep_261`) — sat within the band of
        // the other operand's plane and was decided by the sign of a dot product
        // that a perpendicular or near-collinear pair does not pin down,
        // overriding a ray-cast that already had it right. The per-triangle
        // regime table and the measured parent-level fix shapes (all rejected
        // for regressing 20+ golden census hosts) are in
        // `issue_3353_vid_census_tests.rs`.
        let own_exact = tri.map(|v| arr.interner.get(v));
        if let Some(n_other) = bc.surface_normal(c, n_own, &own_pts, own_exact, &arr.bands) {
            let co_oriented = dot3(n_own, n_other) > 0.0;
            let use_volume = opposed_difference_uses_volume(op, n_own, n_other,
                || bc.only_opposed(c, n_own, &own_pts, own_exact, &arr.bands)
                    && *a_closed.get_or_init(|| strict_closed(a)) && bc.all_closed(),
                || bc.on_boundary(arr, tri));
            if super::super::budget::tripped() { return (Vec::new(), true); }
            keep = if use_volume { !bc.inside(c) } else { match op {
                BoolOp::Union | BoolOp::Intersection => co_oriented,
                BoolOp::Difference => !co_oriented,
            }};
        } else if let Some(k) = cop_parent
            .then(|| bc.interface_keep(arr, tri, c, n_own, op)).flatten()
        {
            keep = k;
        } else {
            // regime 3: strictly off-plane → centroid ray-cast (original)
            if super::super::budget::tripped() { return (Vec::new(), true); }
            let inside_b = bc.inside(c);
            keep = match op {
                BoolOp::Intersection => inside_b,
                _ => !inside_b,
            };
        }
        if keep {
            if dedup {
                a_kept.insert(rotate_min_first(tri));
            }
            out.push(tri);
        }
    }
    let a_kept_count = out.len();
    for (i, &tri) in arr.tris_b.iter().enumerate() {
        if super::super::budget::tripped() { return (Vec::new(), true); }
        // dedup a true co-oriented duplicate of a kept A face (keep the A-copy)
        if dedup && a_kept.contains(&rotate_min_first(tri)) {
            continue;
        }
        let own_pts = tri.map(|v| to_f64_pt(arr, v));
        let c = centroid_of_points(own_pts);
        let n_own = tri_normal(own_pts);
        let cop_parent = arr.coplanar_b.get(i).copied().unwrap_or(false);
        // A coincident-shared B face is dropped (the A-copy is the kept one). Tried
        // EXACT first, then the snap-band-flush analogue — ungated, because a B cap
        // fully CONTAINED in a larger host face has NO coplanar constraint of its
        // own (the host imposes none on it) so `coplanar_b` is unset for it, yet it
        // is still a coincident shared face that must drop (the #1007 flush roof cap
        // — without the near drop here it survives and bridges the opening).
        let own_exact = tri.map(|v| arr.interner.get(v));
        let use_volume = if let Some((n_other, only_opposed)) = surface_normal_near_a(
            c, n_own, &own_pts, own_exact, a, &bvh_a, &arr.bands[arr.component_b[i]], &mut scratch, &a_adjacency,
        ) {
            let use_volume = opposed_difference_uses_volume(op, n_own, n_other,
                || only_opposed && *a_closed.get_or_init(|| strict_closed(a)) && bc.all_closed(), ||
                BoundaryCentroid::new(arr, tri).is_some_and(|centroid| centroid.on_surface(a)));
            if super::super::budget::tripped() { return (Vec::new(), true); }
            if !use_volume {
                continue; // actual shared B-copy: the A-copy owns this boundary
            }
            true
        } else { false };
        if cop_parent && !use_volume {
            if let Some(keep) = on_interface_keep(arr, tri, (c, n_own), a, ext_a, a_aabb, op) {
                // regime 2 for B (coplanar-overlap parent only).
                if keep {
                    let flip = matches!(op, BoolOp::Difference);
                    out.push(if flip { [tri[0], tri[2], tri[1]] } else { tri });
                }
                continue;
            }
        }
        if super::super::budget::tripped() { return (Vec::new(), true); }
        let inside_a = point_inside_bvh(c, a, &bvh_a, ext_a, &mut scratch);
        let (keep, flip) = match op {
            BoolOp::Difference => (inside_a, true),
            BoolOp::Union => (!inside_a, false),
            BoolOp::Intersection => (inside_a, false),
        };
        if keep {
            out.push(if flip { [tri[0], tri[2], tri[1]] } else { tri });
        }
    }
    let changed = a_kept_count != arr.owned_a || out.len() != a_kept_count;
    (out, changed)
}

#[inline]
pub(super) fn rotate_min_first(t: [Vid; 3]) -> [Vid; 3] {
    // `0..3` is never empty.
    let i = (0..3).min_by_key(|&k| t[k]).unwrap();
    [t[i], t[(i + 1) % 3], t[(i + 2) % 3]]
}

#[cfg(test)]
#[path = "classify_tests.rs"]
mod classify_tests;
#[cfg(test)]
#[path = "classify_bvh_tests.rs"]
mod classify_bvh_tests;

#[cfg(test)]
#[path = "issue_3353_vid_census_tests.rs"]
mod issue_3353_vid_census_tests;

#[cfg(test)]
#[path = "classify_boundary_tests.rs"]
mod classify_boundary_tests;
