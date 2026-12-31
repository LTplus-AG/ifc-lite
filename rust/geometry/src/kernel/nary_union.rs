// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared N-ary arrangement and an explicit coordinate-preserving candidate.

use super::{mesh_to_tris, orient_outward, tris_to_mesh, SNAP_GRID};
use crate::csg::ClippingProcessor;
use crate::kernel::{
    arrangement::{union_all, Tri},
    budget,
    plane_weld::promote_operands_mutually,
};
use crate::math::tol::F32_ULP_REL;
use crate::mesh_check::directed_closed;
use crate::Mesh;

/// Retain the existing mutually reconciled N-ary union. Cutter consumers
/// validate this result before deciding whether another candidate is needed.
pub fn union_many(meshes: &[&Mesh]) -> Mesh {
    arrange(meshes, true, false).unwrap_or_default()
}

/// [`union_many`], or `None` if its reconciliation moves a corner too far
/// ([`moved_too_far`]) in every order it tries. It puts a corner on any near plane of
/// another operand, up to eight grid steps away, so a real corner beside such a plane
/// can end up in the wrong place (#14824).
pub(crate) fn union_many_unshifted(meshes: &[&Mesh]) -> Option<Mesh> {
    arrange(meshes, true, true)
}

/// Whether a corner moved farther than twice what rounding can put between two faces
/// authored flush. Per axis that is one grid step and one f32 step at the corner's
/// distance from the origin, half of each from either operand; here it is taken along
/// the direction of the move, as `NearBand` does.
fn moved_too_far(from: &[f64; 3], to: &[f64; 3]) -> bool {
    let (mut squared, mut rounding) = (0.0, 0.0);
    for (a, b) in from.iter().zip(to) {
        let d = (b - a).abs();
        squared += d * d;
        rounding += d * (SNAP_GRID + a.abs() * F32_ULP_REL);
    }
    squared > 2.0 * rounding
}

/// Omit cross-operand promotion, preserving the supplied coordinates apart
/// from the kernel's existing snap and f32 emission. Used only by consumers
/// that validate the union through their actual subtraction (#3925).
pub(crate) fn union_many_preserving_coordinates(meshes: &[&Mesh]) -> Mesh {
    arrange(meshes, false, false).unwrap_or_default()
}

/// #3917: only a 3-operand union has a measured order-dependence (the
/// #3916-committed 882-configuration sweep is 7x7 corners x 3 `dz` x 6
/// orderings of exactly 3 operands; #3917's traced mechanism is specific to
/// `promote_operands_mutually` welding a THIRD operand against two already
/// reconciled with each other). Retrying every ordering is only attempted at
/// this exact N, so a 2- or 4+-operand union is completely unaffected by this
/// function existing.
const REORDER_SEARCH_OPERAND_COUNT: usize = 3;

/// #3917: cap the retry search to operand sets this small (total triangles
/// across all 3 operands), so a large real N-ary cutter union never pays for
/// up to 5 extra `arrange` attempts. `1_536` is generously above the 12
/// triangles-per-box, 36-triangle-total pinned #3913/#3917 fixture this
/// mechanism targets (simple box/prism cutters), while still bounding the
/// worst case: a large union already costs more than this search is worth,
/// and #3917's own measurements never exercised operands anywhere near this
/// size.
const MAX_REORDER_SEARCH_TRIS: usize = 1_536;

/// All 6 permutations of 3 array POSITIONS, applied to whatever order the
/// caller supplied. Because permuting a caller's own 3-element array through
/// every bijection of its OWN positions reaches every arrangement of the 3
/// physical operands regardless of what the caller's original order was
/// (permutation composition over a fixed 3-element set is the same group
/// whichever element you start from), this set is the caller-order-agnostic
/// version of `kernel::issue_3913_sweep_tests::ORDERINGS` — same 6 orderings,
/// expressed relative to the input array rather than to a fixed physical
/// labelling.
const REORDER_POSITIONS: [[usize; 3]; 6] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
];

/// #3917: whether `mesh`, taken through the SAME `consolidate_coplanar` pass
/// every real `union_many` caller already applies (`mesh_bridge_tests`'s own
/// module doc names `consolidate_coplanar(union_many(..))` as the standing
/// combination; `coaxial_union3d.rs` and `coaxial_union.rs` both call it
/// immediately after `union_many`), comes back closed.
///
/// This is NOT redundant with checking `mesh` itself: #3914's investigation
/// on this exact code path measured a raw `union_many` output that was
/// already closed (0 unmatched edges) and had `consolidate_coplanar`
/// introduce the tear — plane-bucket boundary straddle, a different
/// mechanism to this issue's, but the SAME lesson: whether a candidate
/// ordering is actually good is only decidable after the same
/// post-processing a real caller runs, not on the raw kernel output alone.
///
/// SCALE (#4744): this runs `consolidate_coplanar` at the metre default, while a
/// FILE-UNIT caller (`processors/boolean`) consolidates at the model's length
/// unit, so on a millimetre file the ring-noise width gate is inert here and
/// live there. The disagreement can only pick a worse ORDERING — production
/// still consolidates at the caller's scale, and its accept gates still run — so
/// it is recorded rather than fixed in the PR that made the gate physical.
fn survives_consolidation_closed(mesh: &Mesh) -> bool {
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.union_closure_checks = c.union_closure_checks.saturating_add(1));
    if mesh.is_empty() {
        return false;
    }
    let consolidated = ClippingProcessor::consolidate_coplanar(mesh.clone());
    let closed = !consolidated.is_empty() && directed_closed(&consolidated);
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.union_closure_passes = c.union_closure_passes.saturating_add(u64::from(closed)));
    closed
}

fn arrange(meshes: &[&Mesh], reconcile: bool, unshifted: bool) -> Option<Mesh> {
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| {
        if reconcile { c.union_calls_by_arity[meshes.len().min(4)] = c.union_calls_by_arity[meshes.len().min(4)].saturating_add(1); }
        else { c.coordinate_preserving_unions = c.coordinate_preserving_unions.saturating_add(1); }
    });
    // One public union is one budgeted boolean operation. Retries below are
    // candidates for that same operation, so they must share its counter.
    budget::begin();
    if budget::tripped() {
        return Some(Mesh::new());
    }
    let out = attempt(meshes, reconcile, unshifted);
    if budget::tripped() {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.union_initial_budget_trips = c.union_initial_budget_trips.saturating_add(1));
        return out;
    }
    if !reconcile || meshes.len() != REORDER_SEARCH_OPERAND_COUNT {
        return out;
    }
    let total_tris: usize = meshes.iter().map(|m| m.indices.len() / 3).sum();
    if total_tris > MAX_REORDER_SEARCH_TRIS {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.union_triangle_cap_exclusions = c.union_triangle_cap_exclusions.saturating_add(1));
        return out;
    }
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.union_retry_eligible = c.union_retry_eligible.saturating_add(1));
    // #3917: `promote_operands_mutually` walks operands in ARRAY order, and
    // which operand is welded first decides which pair of planes reconcile
    // before the third is touched (see that function's doc) — so which
    // physical operand the CALLER placed at index 0 can be the difference
    // between a closed union and a torn one, even though a closed result is
    // reachable for the same 3 physical operands under a different order.
    // Exhaustive measurement on issue #3917 ruled out replacing the walk
    // order with any single geometric sort key (position, centroid,
    // AABB-overlap, degree, centroid distance): every key tried either fails
    // to reproduce the ordering that reconciles a given configuration, or
    // reaches determinism only by giving up quality the current order
    // occasionally achieves. So this does not try to PREDICT the right
    // order — it recognises the wrong one the same way #3440's prism-cut
    // self-check already does in production (`directed_closed`, the
    // DIRECTED quantized closed-surface audit — strictly stronger than an
    // undirected 2-manifold check), and only then retries.
    //
    // Left untouched when `out` is already closed: this changes NOTHING for
    // a configuration this code already gets right (the #3916 sweep's other
    // 746 of 882 configurations included), so it carries none of the
    // triangulation-invariance / golden-fixture risk a change that always
    // re-picks among candidates would.
    if out.as_ref().is_some_and(survives_consolidation_closed) {
        return out;
    }
    for order in REORDER_POSITIONS.into_iter().skip(1) {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.union_retries = c.union_retries.saturating_add(1));
        let permuted = [meshes[order[0]], meshes[order[1]], meshes[order[2]]];
        let candidate = attempt(&permuted, reconcile, unshifted);
        if candidate.as_ref().is_some_and(survives_consolidation_closed) {
            #[cfg(feature = "opening-perf-trace")]
            crate::opening_perf_trace::record(|c| c.union_retry_successes = c.union_retry_successes.saturating_add(1));
            return candidate;
        }
    }
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.union_retries_exhausted = c.union_retries_exhausted.saturating_add(1));
    // No ordering of these 3 operands reconciles: the tear is not an
    // ordering artefact (#3917's own diagnosis found orderings that DO
    // reconcile this issue's pinned fixtures; a configuration where none of
    // the 6 does is outside what this function can fix). Return the
    // caller's own order, unchanged, exactly as before this function
    // existed.
    out
}

#[cfg(test)]
fn arrange_once(meshes: &[&Mesh], reconcile: bool) -> Mesh {
    attempt(meshes, reconcile, false).unwrap_or_default()
}

/// One order of the operands. `None` only if `unshifted` and a corner moved too far.
fn attempt(meshes: &[&Mesh], reconcile: bool, unshifted: bool) -> Option<Mesh> {
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| {
        c.union_arrangements = c.union_arrangements.saturating_add(1);
        c.union_operand_triangles = c.union_operand_triangles.saturating_add(meshes.iter().fold(0u64, |n, m| n.saturating_add(m.triangle_count() as u64)));
    });
    if budget::tripped() {
        return Some(Mesh::new());
    }
    let mut operands: Vec<Vec<Tri>> = meshes.iter().map(|m| mesh_to_tris(m)).collect();
    if reconcile {
        let before = unshifted.then(|| operands.clone());
        promote_operands_mutually(&mut operands);
        if let Some(before) = before {
            if before.iter().flatten().flatten().zip(operands.iter().flatten().flatten()).any(|(a, b)| moved_too_far(a, b)) {
                return None;
            }
        }
    }
    let operands: Vec<Vec<Tri>> = operands.into_iter().map(orient_outward).collect();
    let refs: Vec<&[Tri]> = operands.iter().map(Vec::as_slice).collect();
    let (out, _) = union_all(&refs);
    Some(if budget::tripped() { Mesh::new() } else { tris_to_mesh(&out) })
}

#[cfg(test)]
#[path = "nary_union_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "nary_union_shift_tests.rs"]
mod shift_tests;
