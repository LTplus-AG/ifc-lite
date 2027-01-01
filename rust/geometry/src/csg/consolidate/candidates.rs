// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Emit complete candidates and apply the established mesh-quality preference.
use super::{
    buckets::Buckets,
    complete_conformed_candidate,
    conform::{
        build_seam_map, conform_plans, count_open_boundary_edges_at, dropped_needles, emit_plans_tracked,
        retry_conformed,
    },
    count_open_boundary_edges, count_spike_triangles,
    plans::Planned,
    source_boundary,
    source_corners,
    supported_cells,
};
use crate::math::tol::PHYSICAL_WELD_M;
use crate::mesh::Mesh;
use crate::mesh_check::{edge_multiplicity_defects, unpaired_edges};
use nalgebra::Vector3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PhysicalCleanupScore {
    strict_closed: bool,
    exact: usize,
    welded: usize,
}

#[inline]
fn should_adopt_physical_retry(raw: PhysicalCleanupScore, cand: PhysicalCleanupScore) -> bool {
    !raw.strict_closed
        && raw.welded > 0
        && cand.welded < raw.welded
        && cand.exact <= raw.exact
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn raw_welded_closed(mesh: &Mesh, length_unit_scale: f64) -> bool {
    let eps = (f64::from(PHYSICAL_WELD_M) / length_unit_scale) as f32;
    if !eps.is_finite() || eps <= 0.0 {
        return false;
    }
    let welded = mesh.welded_by_position(eps);
    if welded.indices.is_empty() {
        return false;
    }
    let ledger = crate::mesh_check::EdgeLedger::build(
        &welded,
        crate::mesh_check::VertexKey::Index,
        crate::mesh_check::Degenerate::SkipTriangle,
    );
    !ledger.is_empty() && ledger.undirected_defects() == 0
}

/// Only for a raw mesh that is closed at 10 µm. The next cut sees its exact
/// coordinates, not that weld, so either every raw edge pairs exactly (triangles
/// with two equal corners aside), or the mesh is still 10 µm closed after physical
/// cleanup. With neither, the seam can stay open after the next cut where the
/// consolidated mesh closes: the openings of `841_house_stack_overflow.ifc`
/// #2152, alternate triangulation. A torn raw mesh is not held to this: the merged
/// mesh it replaces is open too, so the next cut gets the less torn of two open
/// operands, not an open one for a closed one ([`adopt_welded_closed_raw`]).
fn rescue_stays_closed(raw: &Mesh, cleaned: PhysicalCleanupScore) -> bool {
    cleaned.welded == 0 || unpaired_edges(raw) == 0
}

/// When conform, source-boundary, and retry all leave a faceted boolean operand
/// torn, keep a raw mesh with fewer 1 mm-grid open edges if it also survives
/// physical cleanup with strictly fewer defects (e.g. tall slender mitred steel
/// sections whose real flange/web faces exceed the 50:1 spike ratio in
/// `prefer_raw_if_cleaner`). A raw mesh that is 10 µm-welded closed must hold
/// [`rescue_stays_closed`] as well. One that is torn itself must at least halve the
/// open edges, or its needles are not worth it, and have no more edges with over
/// two uses, which the next cut could not take as a solid (#14933). Purely
/// axis-aligned hosts keep consolidation so intermediate cuts do not carry raw
/// needles into later boolean steps (#8051).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn adopt_welded_closed_raw(
    raw: &Mesh,
    output: &Mesh,
    buckets: &Buckets,
    supported: &supported_cells::Supported,
    length_unit_scale: f64,
) -> Option<Mesh> {
    if !supported.folded_buckets.is_empty()
        || crate::resource::is_stopped()
        || (output.indices.len() == raw.indices.len() && output.indices == raw.indices)
        || !is_faceted_buckets(buckets)
    {
        return None;
    }
    let (raw_open, output_open) = (count_open_boundary_edges(raw), count_open_boundary_edges(output));
    if raw_open >= output_open { return None; }
    let raw_closed = raw_welded_closed(raw, length_unit_scale);
    let over_used = |mesh| edge_multiplicity_defects(mesh).over_used;
    if !raw_closed && (2 * raw_open > output_open || over_used(raw) > over_used(output)) {
        return None;
    }
    let out_score = physical_cleanup_defects(output, length_unit_scale, true);
    if out_score.strict_closed || out_score.welded == 0 || crate::resource::is_stopped() {
        return None;
    }
    let raw_score = physical_cleanup_defects(raw, length_unit_scale, false);
    (!crate::resource::is_stopped()
        && should_adopt_physical_retry(out_score, raw_score)
        && (!raw_closed || rescue_stays_closed(raw, raw_score)))
    .then(|| raw.clone())
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn physical_cleanup_defects(
    mesh: &Mesh,
    length_unit_scale: f64,
    short_circuit_strict_closed: bool,
) -> PhysicalCleanupScore {
    #[cfg(test)]
    tests::notify_physical_score();
    let mut physical = mesh.clone();
    crate::router::processing::scale_positions(&mut physical, length_unit_scale);
    physical.clean_degenerate_by_splits();
    let strict_closed = crate::exact_topology::strict_closed_mesh(&physical);
    if short_circuit_strict_closed && strict_closed {
        return PhysicalCleanupScore { strict_closed: true, exact: 0, welded: 0 };
    }
    let exact = if strict_closed {
        0
    } else {
        let exact_ledger = crate::mesh_check::EdgeLedger::build(
            &physical,
            crate::mesh_check::VertexKey::BitsZeroFolded,
            crate::mesh_check::Degenerate::SkipEdge,
        );
        if exact_ledger.is_empty() {
            usize::MAX
        } else {
            exact_ledger.undirected_defects()
        }
    };
    let welded_mesh = physical.welded_by_position(PHYSICAL_WELD_M);
    let welded = if welded_mesh.indices.is_empty() {
        usize::MAX
    } else {
        let ledger = crate::mesh_check::EdgeLedger::build(
            &welded_mesh,
            crate::mesh_check::VertexKey::Index,
            crate::mesh_check::Degenerate::SkipTriangle,
        );
        if ledger.is_empty() {
            usize::MAX
        } else {
            ledger.undirected_defects()
        }
    };
    PhysicalCleanupScore { strict_closed, exact, welded }
}

// Phase C — today's output first. An already-watertight host pays nothing for
// the conform: phase B and the second triangulation are pure cost when there
// is no tear to close, and the accept bar below would reject them anyway.
//
// The bar is ALL-OR-NOTHING, and that is measured, not cautious: on the #098
// reveal wall conforming lowers the per-cut open-edge count on EVERY one of the
// seven sequential cuts (227 -> 144 on the last), yet each partially-conformed
// intermediate feeds the next kernel cut and the FINAL wall came out at 282
// unpaired edges against 42 for today's output. A partial conform trades a
// T-junction for a subdivided edge whose true neighbour across it did NOT get
// the same vertex; only a fully-closed host proves every insertion landed on a
// real seam. With the bar at zero that wall improves to 22 and dental_clinic
// #217 goes watertight (6 -> 0).
//
// Measured on the 0.1 mm grid, not the 1 mm default: a chorded seam deviates by
// ~µm, merges away at 1 mm, and would read as "closed" — which accepts a
// conform that is in fact still torn (that is exactly the 282 above).
// The seam map is built ONLY when today's output is torn. Recording every
// bucket's kept corners unconditionally cost +61% geometry time on
// ISSUE_129 (1014 -> 1634 ms) for a map that ~85% of hosts never consult.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn emit(
    raw_input: Option<&Mesh>,
    planned: &mut Planned,
    buckets: &Buckets,
    supported: &supported_cells::Supported,
    allow_needle_retry: bool,
    length_unit_scale: f64,
) -> Option<Mesh> {
    let Planned { plans, supported_bids, retained_cells, dropped, retried } = planned;
    let (mut output, base_complete, mut dropped_flags) = emit_plans_tracked(plans, false);
    supported_cells::append_mesh(&mut output, retained_cells);
    // A region that failed to triangulate is skipped, so an incomplete baseline
    // can be missing a whole closed component while still reading as watertight.
    // Consolidation's standing contract is "never worse than the raw kernel
    // output", so hand back the raw mesh rather than a known-lossy consolidation.
    if !base_complete {
        return None;
    }
    let mut ran_prefer_raw = false;
    if count_open_boundary_edges_at(&output, 1.0e4) > 0 {
        let mut accepted = false;
        let seam = build_seam_map(plans);
        if conform_plans(plans, &seam) {
            // Preserve the original edges of retained cells and healthy folds.
            for plan in plans.iter_mut() {
                if supported_bids.contains(&plan.bid) { plan.raw_conformed = None; }
            }
            // `complete` is part of the bar, not a detail: a region that fails
            // to triangulate is skipped, and if it was its own closed component
            // the remainder still balances — so a watertight-LOOKING candidate
            // can be missing a whole surface. Reject unless every region landed.
            let raw_conformed = plans.iter().any(|plan| plan.raw_conformed.is_some());
            let (mut candidate, complete, d) = emit_plans_tracked(plans, true);
            dropped_flags |= d;
            supported_cells::append_mesh(&mut candidate, retained_cells);
            if let Some(candidate) =
                complete_conformed_candidate(candidate, complete, raw_conformed)
            {
                output = candidate;
                accepted = true;
            } else if raw_conformed {
                // Preserve the established region-only conform when a new raw
                // split does not pair exactly. This is the #3913 N-ary sweep
                // safety valve: raw additions may improve the 0.1 mm metric
                // while introducing an exact-coordinate tear.
                for plan in plans.iter_mut() {
                    plan.raw_conformed = None;
                }
                let (mut candidate, complete, d) = emit_plans_tracked(plans, true);
                dropped_flags |= d;
                supported_cells::append_mesh(&mut candidate, retained_cells);
                if let Some(candidate) =
                    complete_conformed_candidate(candidate, complete, false)
                {
                    output = candidate;
                    accepted = true;
                }
            }
        }
        let conformed = accepted;
        // The established retries keep their output. Only a failed conform
        // tries the certified original source-boundary partition.
        if !accepted {
            // Looked at again once a result is adopted: see `needle_gaps`.
            *dropped = dropped_needles(plans);
            if let Some(candidate) = source_boundary::build(plans, buckets) {
                let source_indices = candidate.indices.clone();
                if let Some(candidate) = complete_conformed_candidate(candidate, true, true) {
                    // Cleanup must not erase a certified boundary or a whole
                    // closed component while leaving the remainder paired, nor
                    // re-split it: the bar's sliver repair keeps the count.
                    if candidate.indices == source_indices
                        && crate::exact_topology::strict_closed_mesh(&candidate)
                        && super::preservation::public_weld_closed(&candidate)
                        && !supported_cells::has_uncertified_needle(&candidate, supported)
                    {
                        output = candidate;
                        accepted = true;
                    }
                }
            }
        }
        output = source_corners::reseat(output, plans, buckets, conformed);
        // Only when the entire established pipeline (ordinary conform,
        // source-boundary partition, and raw-if-cleaner) still leaves open
        // boundary edges — or returns a raw mesh whose physical-scale cleanup
        // opens 10 µm-welded defects that retry strictly reduces — does the
        // #14833 retry run.
        if !accepted
            && allow_needle_retry
            && supported_bids.is_empty()
            && !crate::resource::is_stopped()
        {
            let mut raw_closed = false;
            if let Some(raw) = raw_input {
                if !output.is_empty() {
                    output = prefer_raw_if_cleaner(raw, output, buckets, supported);
                }
                ran_prefer_raw = true;
                raw_closed = crate::exact_topology::strict_closed_mesh(&output);
            }
            if !raw_closed {
                if let Some(candidate) = retry_conformed(plans, &seam, dropped_flags) {
                    output = candidate;
                    *retried = true;
                } else if let Some(raw) = raw_input {
                    if let Some(cleaner_raw) = adopt_welded_closed_raw(
                        raw, &output, buckets, supported, length_unit_scale,
                    ) {
                        output = cleaner_raw;
                    }
                }
            } else {
                let raw_score = physical_cleanup_defects(&output, length_unit_scale, true);
                if !raw_score.strict_closed && raw_score.welded > 0 && !crate::resource::is_stopped()
                {
                    if let Some(candidate) = retry_conformed(plans, &seam, dropped_flags) {
                        #[cfg(test)]
                        tests::notify_after_retry();
                        if !crate::resource::is_stopped() {
                            let cand_score =
                                physical_cleanup_defects(&candidate, length_unit_scale, false);
                            if !crate::resource::is_stopped()
                                && should_adopt_physical_retry(raw_score, cand_score)
                            {
                                output = candidate;
                                *retried = true;
                            }
                        }
                    }
                }
            }
        }
    } else {
        output = source_corners::reseat(output, plans, buckets, false);
    }
    if !ran_prefer_raw && !output.is_empty() {
        if let Some(raw) = raw_input {
            output = prefer_raw_if_cleaner(raw, output, buckets, supported);
        }
    }
    Some(output)
}

// WATERTIGHTNESS GUARD (curved / opening-dense wall hairline cracks). The
// per-bucket re-triangulation above treats each coplanar plane bucket
// independently. Where a FLAT bucket's boundary runs along a faceted surface
// — an opening reveal, a cap, the rim of a curved or offset-jittered wall —
// the i_overlay union + collinear simplify chords that boundary, dropping the
// facet-boundary vertices the abutting buckets keep. The result is open
// boundary edges + T-junctions at the cut seam that the raw kernel output
// (which is watertight) did NOT have = the white horizontal hairlines that
// shimmer under DoubleSide. Detect it directly and pick the better mesh by
// (open edges + spike triangles): when consolidation introduced open edges
// and the raw mesh is the cleaner one overall, return raw. A curved/offset-
// jittered host's raw is watertight and well-formed (raw wins -> crack gone);
// a host whose raw carries needle fans consolidation exists to merge keeps the
// consolidated mesh. Watertight, spike-free hosts (the overwhelming majority,
// incl. #780 bath and ordinary flat walls) have cons_open == 0 and return
// immediately -> byte-identical, determinism snapshots unmoved. The exact
// kernel (and `indirect_sign_manifest`) is untouched; this only repairs what
// the post-kernel consolidation drops.
// Cheap geometric pre-filter so the per-host open-edge scan (its hashmap is
// the WASM load cost, not the rare fallback) stays OFF the hot path for the
// ~13k ordinary box-like walls. A host can only have a chorded seam if it is
// FACETED: either NON-ORTHOGONAL plane pairs (a curved wall, a sloped gable
// roof clip — neither parallel nor perpendicular) or many PARALLEL offset
// buckets per normal direction (an f32-jittered opening-dense wall like the
// curved reception counter, distinct_normals=5 / 168 planes). A box wall has
// only axis-aligned planes and consolidates watertight -> skipped.
fn is_faceted_buckets(buckets: &Buckets) -> bool {
    let mut bnorms: Vec<Vector3<f64>> = Vec::new();
    for tris in buckets.values() {
        if let Some(t0) = tris.first() {
            if !bnorms.iter().any(|m| m.dot(&t0.normal).abs() > 0.99999) {
                bnorms.push(t0.normal);
            }
        }
    }
    let nonorthogonal = (0..bnorms.len()).any(|i| {
        ((i + 1)..bnorms.len()).any(|j| {
            let d = bnorms[i].dot(&bnorms[j]).abs();
            d > 0.01 && d < 0.9999 // angle in (~0.8°, ~89.4°)
        })
    });
    let offset_jittered = buckets.len() > 4 * bnorms.len().max(1);
    nonorthogonal || offset_jittered
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn prefer_raw_if_cleaner(
    mesh: &Mesh, mut output: Mesh, buckets: &Buckets, supported: &supported_cells::Supported,
) -> Mesh {
    if is_faceted_buckets(buckets) {
        let cons_open = count_open_boundary_edges(&output);
        if cons_open > 0 {
            // Invariant: `mesh` is kernel output (every `consolidate` caller is
            // pub(crate) and passes tris_to_mesh / union output), so its indices
            // are in range; the counters index unchecked (#7677, KERNEL-28).
            let raw_bad = count_open_boundary_edges(mesh) + count_spike_triangles(mesh);
            let cons_bad = cons_open + count_spike_triangles(&output);
            // Healthy fold retention cannot make quality preference restore
            // unrelated needles, including in its thin-cell-empty baseline.
            // Without a retained fold, keep the existing thin-cell policy.
            if raw_bad < cons_bad && (supported.folded_buckets.is_empty()
                || !supported_cells::has_uncertified_needle(mesh, supported)) {
                output = mesh.clone(); // Preserve all raw metadata and plane tags.
            }
        }
    }
    output
}

#[cfg(test)]
#[path = "candidates_tests.rs"]
mod tests;
