// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::broadphase::tris_aabb;
use super::super::interner::{Interner, Vid};
use super::super::near_band::NearBand;
use super::super::rational::point_of;
use super::classify::{
    boolean_vids, boolean_vids_components, cross3, dot3, rotate_min_first, sub_f64, to_f64_pt,
    BComponents,
};
use super::ray_parity::{exact_seg_touches_tri, operand_extent, point_inside, ray_dir};
use super::{arrange, arrange_many, Arrangement, BoolOp, Tri};
use num_traits::ToPrimitive;

/// `∪ meshes` as a watertight triangle list — the N-ary union.
///
/// Computed in ONE conforming arrangement ([`arrange_many`]), so it never re-meshes
/// an intermediate union (which is what makes left-deep pairwise accumulation tear
/// along coplanar seams shared by 3+ operands — the #960 segmented-roof cutters).
///
/// A sub-triangle of mesh `k` is on `∂(∪meshes)` iff its OUTER side (`+n`) lies
/// outside every other mesh. Identical co-oriented faces shared by several meshes
/// (e.g. duplicated cutter prisms) are kept once, owned by the LOWEST mesh index.
///
/// Returns `(union, conforming)`. `conforming == false` ⇒ the N-way arrangement
/// left an unrecovered constraint ([`super::MultiArrangement::unrecovered`]): some
/// sub-triangle STRADDLES another operand's boundary and its centroid
/// classification is unreliable, so the union may be TORN. This is the SAME
/// non-conformity condition [`difference_all`] HARD-REJECTS — surfaced here as a
/// signal a torn union is distinct from an EMPTY one, where before it was
/// silently discarded (`arrange_many`'s `_unrecovered`) and indistinguishable.
///
/// Unlike `difference_all`, the union still RETURNS its best-effort triangles even
/// when `!conforming`: its sole caller (the #960 segmented-roof cutter-union via
/// [`crate::kernel::mesh_bridge::union_many`]) verifies the DOWNSTREAM subtract,
/// and the exact batched union — even a technically torn one — is a strictly
/// better cutter than the sequential fallback, which reintroduces the seam sliver
/// #960 eliminated (House.ifc wall #4148: exact union → correct 8984 mm; the
/// sequential fallback → a 9850 mm full-height sliver). A caller WITHOUT its own
/// output verification must treat `!conforming` as "do not trust; fall back."
///
/// An exhausted exact-work budget returns no triangles and `conforming ==
/// false`, as [`boolean_with_conformity`] does: the arrangement stopped
/// intersecting at the trip, so its sub-triangles straddle seams it never cut
/// and no classification of them is a union (#14048).
pub fn union_all(meshes: &[&[Tri]]) -> (Vec<Tri>, bool) {
    if meshes.is_empty() {
        return (Vec::new(), true);
    }
    if meshes.len() == 1 {
        return (meshes[0].to_vec(), true);
    }
    use rustc_hash::FxHashMap;
    let arr = arrange_many(meshes);
    if super::super::budget::tripped() {
        return (Vec::new(), false);
    }
    let conforming = arr.unrecovered == 0;
    let exts: Vec<f64> = meshes.iter().map(|m| operand_extent(m)).collect();
    // Each mesh's exact bounding box, hoisted once instead of having
    // `point_inside` rescan `meshes[m]` on every OTHER mesh's sub-triangle probe
    // against it below (an O(N) rescan repeated per-probe, not just per-mesh).
    let aabbs: Vec<_> = meshes.iter().map(|m| tris_aabb(m)).collect();
    let mut f64_cache: Vec<Option<[f64; 3]>> = vec![None; arr.interner.len()];
    let bands: Vec<_> = meshes.iter().map(|m| NearBand::from_tris(m)).collect();
    // Owner map: oriented (winding-preserving) Vid key → lowest mesh index that
    // KEEPS that face. A later mesh's identical co-oriented copy is dropped.
    let mut owner: FxHashMap<[Vid; 3], usize> = FxHashMap::default();
    // First pass: decide keep per sub-triangle (boundary of the union), recording
    // the canonical owner of each kept oriented face.
    let mut keep: Vec<Vec<bool>> = Vec::with_capacity(meshes.len());
    for (k, sub) in arr.subtris.iter().enumerate() {
        let mut kk = Vec::with_capacity(sub.len());
        for &tri in sub {
            let p0 = point_via_interner_cached(&arr.interner, tri[0], &mut f64_cache);
            let p1 = point_via_interner_cached(&arr.interner, tri[1], &mut f64_cache);
            let p2 = point_via_interner_cached(&arr.interner, tri[2], &mut f64_cache);
            let c = [
                (p0[0] + p1[0] + p2[0]) / 3.0,
                (p0[1] + p1[1] + p2[1]) / 3.0,
                (p0[2] + p1[2] + p2[2]) / 3.0,
            ];
            let n = cross3(sub_f64(p1, p0), sub_f64(p2, p0));
            // on the union boundary iff the outer side, just past the face along
            // +n, is outside ALL other meshes. Far from the origin this step can
            // cross a real gap into the next mesh, so the face also stays where the
            // way out is free of that mesh for one near-coplanar band: a wider gap
            // is real. The band is the pair's own, so no third mesh widens it.
            let step = exts[k] * (1.0 / 1_048_576.0);
            let outer = offset_point(c, n, step);
            let on_boundary = (0..meshes.len()).filter(|&m| m != k).all(|m| {
                let holds = |p| {
                    ray_may_hit_aabb(p, exts[m], aabbs[m]) && point_inside(p, meshes[m], exts[m], aabbs[m])
                };
                !holds(outer) || {
                    // A face without area has no way out. Only a safeguard: its band
                    // would be infinite or not a number, so never below the step.
                    let nn = dot3(n, n);
                    nn > 0.0 && {
                        let band = (bands[k].with(&bands[m]).scaled_band2(n, nn) / nn).sqrt();
                        let near = offset_point(c, n, band);
                        band < step && !holds(c) && !meshes[m].iter().any(|t| exact_seg_touches_tri(c, near, t))
                    }
                }
            });
            let mut keep_this = on_boundary;
            if keep_this {
                let key = rotate_min_first(tri);
                match owner.get(&key) {
                    Some(&o) if o != k => keep_this = false, // duplicate; earlier mesh owns it
                    _ => {
                        owner.entry(key).or_insert(k);
                    }
                }
            }
            kk.push(keep_this);
        }
        keep.push(kk);
    }
    // Materialize kept sub-triangles to f64.
    let mut out = Vec::new();
    for (k, sub) in arr.subtris.iter().enumerate() {
        for (t, &tri) in sub.iter().enumerate() {
            if keep[k][t] {
                out.push([
                    point_via_interner_cached(&arr.interner, tri[0], &mut f64_cache),
                    point_via_interner_cached(&arr.interner, tri[1], &mut f64_cache),
                    point_via_interner_cached(&arr.interner, tri[2], &mut f64_cache),
                ]);
            }
        }
    }
    if conforming {
        if let Some(repaired) = super::box_union::repair(meshes, &aabbs, &out) {
            return (repaired, true);
        }
    }
    (out, conforming)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn ray_may_hit_aabb(p: [f64; 3], far_l: f64, (lo, hi): ([f64; 3], [f64; 3])) -> bool {
    let dir = ray_dir();
    let q = [p[0] + dir[0] * far_l, p[1] + dir[1] * far_l, p[2] + dir[2] * far_l];
    let pad = crate::math::tol::COARSE_DIRECTION_MIN_LEN + far_l * crate::math::tol::POINT_COINCIDENT_EPS;
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    for i in 0..3 {
        let li = lo[i] - pad;
        let hi_i = hi[i] + pad;
        let d = q[i] - p[i];
        if d == 0.0 {
            if p[i] < li || p[i] > hi_i { return false; }
            continue;
        }
        let (a, b) = ((li - p[i]) / d, (hi_i - p[i]) / d);
        let (a, b) = if a <= b { (a, b) } else { (b, a) };
        t0 = t0.max(a);
        t1 = t1.min(b);
        if t0 > t1 { return false; }
    }
    true
}

/// Step `step·n̂` off `c` along the unit-normalised `dir`. Deterministic FMA-free
/// f64 (mirrors [`solid_side`]'s probe).
fn offset_point(c: [f64; 3], dir: [f64; 3], step: f64) -> [f64; 3] {
    let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if len == 0.0 {
        return c;
    }
    [
        c[0] + dir[0] / len * step,
        c[1] + dir[1] / len * step,
        c[2] + dir[2] / len * step,
    ]
}

#[cfg_attr(not(target_arch = "wasm32"), inline)] #[cfg_attr(target_arch = "wasm32", inline(never))]
fn point_via_interner_cached(it: &Interner, v: Vid, cache: &mut [Option<[f64; 3]>]) -> [f64; 3] {
    let pt = it.get(v);
    if let super::super::ImplicitPoint::Explicit(p) = *pt {
        // The integer and rational paths materialize explicit zero as +0.0.
        return p.map(|coordinate| coordinate + 0.0);
    }
    let idx = v as usize;
    if let Some(p) = cache[idx] {
        return p;
    }
    // Cache the same quotient as the original union path. A cached lambda
    // has a canonical positive denominator, which can change the sign of zero.
    let p = super::super::fixed::point_to_f64(pt).unwrap_or_else(|| {
        let q = point_of(pt);
        // `point_of` never divides by zero, and a finite ratio always converts.
        [q[0].to_f64().unwrap(), q[1].to_f64().unwrap(), q[2].to_f64().unwrap()]
    });
    cache[idx] = Some(p);
    p
}

/// Compute the boolean `op` of operand meshes `a` and `b`, materialised to f64
/// triangles. `A−B = (A outside B) ∪ flip(B inside A)`;
/// `A∪B = (A outside B) ∪ (B outside A)`; `A∩B = (A inside B) ∪ (B inside A)`.
///
/// This deliberately does NOT gate on `Arrangement::unrecovered` the way
/// [`difference_all`] does — see [`boolean_with_conformity`], which computes
/// the identical result and additionally surfaces that signal for callers
/// that want it (diagnostics; issue #3353's classification-level tear).
///
/// An operand past [`super::MAX_OPERAND_COORD`] (or non-finite) is refused:
/// the result is empty and [`boolean_with_conformity`] reports `false`
/// (#7677). Never a wrong solid.
///
/// An exhausted exact-work budget also returns no triangles. Callers must start
/// their operation with [`crate::kernel::budget::begin`] and check
/// [`crate::kernel::budget::tripped`] immediately afterward, before interpreting
/// an empty result or starting another operation. [`boolean_with_conformity`]
/// additionally reports `false` for a budget failure; its status also includes
/// unrecovered constraints, which this raw entry deliberately permits.
pub fn boolean(a: &[Tri], b: &[Tri], op: BoolOp) -> Vec<Tri> {
    boolean_with_conformity(a, b, op).0
}

/// Like [`boolean`], but also reports whether the pairwise arrangement
/// conformed (`Arrangement::unrecovered == 0`) and classification completed
/// within its exact-work budget. `boolean()` computes the same triangles and
/// discards this signal. Unrecovered constraints retain the historical lenient
/// behavior; an exhausted classification emits no partial faces and must not
/// be mistaken for a genuine conforming empty result.
pub fn boolean_with_conformity(a: &[Tri], b: &[Tri], op: BoolOp) -> (Vec<Tri>, bool) {
    let arr = arrange(a, b);
    let conforming = arr.unrecovered == 0;
    let vids = boolean_vids(&arr, a, b, op);
    (vids_to_tris(&arr, vids), conforming && !super::super::budget::tripped())
}

/// `a − (∪ comps)` for PAIRWISE-DISJOINT, per-component-closed, OUTWARD-wound
/// cutter components, computed in ONE conforming arrangement (disjoint-cutter
/// batching).
///
/// Soundness: `arrange` only intersects A×B pairs, and disjoint B components
/// have no B×B intersections to miss; classification decomposes per component
/// (`BComponents`). The #2176 lesson is a PRECONDITION here: every component
/// must be closed and outward-wound on its own — the caller (`mesh_bridge::
/// subtract_many`) orients each component before concatenation, and the router
/// only admits per-component-watertight cutters to a batch.
///
/// vs. sequential per-cutter subtraction this avoids re-arranging the (growing)
/// host once per cutter — each intermediate round-trip through f32 + the snap
/// grid re-jitters carve vertices off shared planes, so cut N+1 re-cracks what
/// cut N reconciled (many-void walls' compounding open edges) — and is
/// ~N× cheaper on N box cutters.
///
/// Also returns `None` if classification exhausts the exact-work budget.
/// Returns `(difference, changed)`, the same shape as [`union_all`]'s
/// `(union, conforming)`. `changed == false` means no cutter reaches the solid
/// `a` bounds (every A sub-triangle kept, no B sub-triangle kept): the
/// triangles are `a` re-tessellated, not a cut.
pub fn difference_all(a: &[Tri], comps: &[&[Tri]]) -> Option<(Vec<Tri>, bool)> {
    if comps.is_empty() {
        return Some((a.to_vec(), false));
    }
    difference_capped(a, a.len(), comps)
}

/// Like [`difference_all`] but WITHOUT the conformity gate — returns the batched
/// difference even when an unrecovered constraint leaves it non-conforming. The
/// exact batched topology is cleaner than the sequential re-jitter on dense
/// faceted-reveal walls (issue #098), but its centroid classification can
/// over/under-cut volume, so the caller (`subtract_many`) VERIFIES the removed
/// volume against a sequential reference before trusting it. The second
/// element is the same `changed` bit [`difference_all`] returns. On a pair the
/// admission check refuses it returns empty with `changed == false`; callers
/// must check conformity (see [`difference_all_lenient_with_conformity`]).
pub fn difference_all_lenient(a: &[Tri], comps: &[&[Tri]]) -> (Vec<Tri>, bool) {
    let (tris, changed, _) = difference_all_lenient_with_conformity(a, comps);
    (tris, changed)
}

/// [`difference_all_lenient`] plus whether the arrangement CONFORMED
/// (`unrecovered == 0`) and classification completed within its budget.
/// A non-conforming `changed == false` is not proof
/// that no cutter reaches `a`: straddling sub-triangles can be misclassified
/// (#5362 review), so a caller must not read it as "disjoint".
pub fn difference_all_lenient_with_conformity(a: &[Tri], comps: &[&[Tri]]) -> (Vec<Tri>, bool, bool) {
    if comps.is_empty() { return (a.to_vec(), false, true); }
    let arr = super::binary::arrange_components(a, comps);
    let (tris, changed) = classify_difference(&arr, a, comps);
    (tris, changed, arr.unrecovered == 0 && !super::super::budget::tripped())
}

/// [`difference_all`] for an operand whose surface can be open: `a` is its `owned`
/// triangles followed by the caps that close it, if any. The caps decide what is inside
/// and end the cutter faces where the solid ends, but none of them is returned,
/// so the result is open where the operand was.
pub(crate) fn difference_capped(a: &[Tri], owned: usize, comps: &[&[Tri]]) -> Option<(Vec<Tri>, bool)> {
    let arr = super::binary::arrange_capped(a, owned, comps);
    // Hard conformity gate (unlike the binary `boolean`'s graceful degrade):
    // an unrecovered constraint means some sub-triangle STRADDLES a cutter
    // boundary and its centroid classification can silently over/under-cut
    // (the #559171 batched-door family: the jamb never carved into the back
    // face ⇒ −0.43 m³ and an open rim). The caller (`subtract_many`) then either
    // accepts the volume-safe lenient batch or falls back to sequential.
    if arr.unrecovered > 0 {
        return None;
    }
    let result = classify_difference(&arr, a, comps);
    (!super::super::budget::tripped()).then_some(result)
}

/// The shared tail of [`difference_all`] and [`difference_all_lenient`]:
/// classify `a − ∪comps` over `arr` and return `(triangles, changed)`.
fn classify_difference(arr: &Arrangement, a: &[Tri], comps: &[&[Tri]]) -> (Vec<Tri>, bool) {
    let bc = BComponents::new(comps);
    let (vids, changed) = boolean_vids_components(arr, a, &bc, BoolOp::Difference);
    (vids_to_tris(arr, vids), changed)
}

/// Classified Vid triangles back to f64 coordinates.
fn vids_to_tris(arr: &Arrangement, vids: Vec<[Vid; 3]>) -> Vec<Tri> {
    vids.into_iter()
        .map(|t| [to_f64_pt(arr, t[0]), to_f64_pt(arr, t[1]), to_f64_pt(arr, t[2])])
        .collect()
}

/// Topology fingerprint of a boolean result: each oriented Vid triangle rotated
/// min-first (canonical start vertex, winding preserved), the list sorted,
/// FNV-1a-hashed. Platform-stable — Vids are deterministic symbolic identities
/// and the ray-cast classification is FMA-free f64.
pub fn boolean_topology_hash(a: &[Tri], b: &[Tri], op: BoolOp) -> u64 {
    let arr = arrange(a, b);
    let mut tris: Vec<[Vid; 3]> =
        boolean_vids(&arr, a, b, op).into_iter().map(rotate_min_first).collect();
    tris.sort_unstable();
    let mut h = ifc_lite_core::hash::Fnv1a64::new();
    for t in tris {
        for v in t {
            h.mix_word(v as u64);
        }
    }
    h.finish()
}

/// Axis-aligned box `[lo,hi]` as 12 outward-wound triangles.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn box_mesh(lo: [f64; 3], hi: [f64; 3]) -> Vec<Tri> {
    let p = [
        [lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]],
        [lo[0], lo[1], hi[2]], [hi[0], lo[1], hi[2]], [hi[0], hi[1], hi[2]], [lo[0], hi[1], hi[2]],
    ];
    let idx = [
        [0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7],
        [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5],
        [0, 1, 5], [0, 5, 4], [3, 7, 6], [3, 6, 2],
    ];
    idx.iter().map(|f| [p[f[0]], p[f[1]], p[f[2]]]).collect()
}

/// Axis-aligned cube `[lo,hi]³`.
pub fn cube_mesh(lo: f64, hi: f64) -> Vec<Tri> {
    box_mesh([lo, lo, lo], [hi, hi, hi])
}

/// Cross-platform full-boolean determinism manifest: `cube[0,2]³ − cube[1,3]³`.
pub fn boolean_manifest() -> u64 {
    boolean_topology_hash(&cube_mesh(0.0, 2.0), &cube_mesh(1.0, 3.0), BoolOp::Difference)
}
