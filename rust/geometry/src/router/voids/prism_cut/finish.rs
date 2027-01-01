// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Final hygiene, ulp welding, and closure audit for analytic cuts.

use super::{dedup_cut_vertices, ClosureVerdict, Mesh};
use crate::csg::ConsolidationBoundary;
use crate::exact_topology::strict_closed_mesh;
#[cfg(test)]
use crate::exact_topology::kernel_grid;
#[cfg(test)]
use super::closed_enough_to_emit;

/// Canonicalization must retain the adopted remote repair's certificate.
/// The established coarser probes can miss collapsed faces, so verify that
/// cleanup still leaves the resulting mesh closed.
pub(super) fn can_adopt_refinement(boundary: ConsolidationBoundary, refined: &Mesh) -> bool {
    if !super::directed_closed(refined) || !boundary.accepts(refined) {
        return false;
    }
    let cleaned = |clean: fn(&mut Mesh)| {
        let mut probe = refined.clone();
        clean(&mut probe);
        probe
    };
    // The finalizer tries its sliver repair only on a result the index-only
    // cleanup leaves hairline closed, so the repair counts only then. These
    // probes skip the finalizer's weld: a bar no looser than the one before,
    // not a prediction of the finish.
    let by_index = cleaned(Mesh::clean_degenerate);
    super::directed_closed(&by_index)
        || (super::closed_enough_to_emit(&by_index)
            && super::directed_closed(&cleaned(Mesh::clean_degenerate_by_splits_deep)))
}

/// A seam repair may replace the audited mesh only if it retains its certificate.
pub(super) fn adopt_seam_closure(current: Mesh, closed: Option<Mesh>, boundary: ConsolidationBoundary) -> Mesh {
    match closed {
        Some(candidate) if boundary.accepts(&candidate) => candidate,
        _ => current,
    }
}

/// [`finish_cut_verdict`], but the `last` cut of a host may keep its slivers.
///
/// Where a face is thinner than the cleanup's grid, cleaning leaves a gap that
/// no repair closes, and the closure grid can miss it. If the cut was strictly
/// closed as it was made, it is returned like that (#14343): not cleaned, and
/// not welded either, since a sliver's corner could pull a point of another
/// part onto itself. The cleanup of the finished cut leaves such a mesh alone.
/// With openings left the exact kernel and its post passes come next, and those
/// move points too, so there every cut is finished as before.
pub(super) fn finish_prism_cut(
    candidate: Mesh,
    host: &Mesh,
    boundary: ConsolidationBoundary,
    last: bool,
) -> Option<(Mesh, bool)> {
    let whole = (last && candidate.needs_degenerate_cleanup()).then(|| candidate.clone());
    let (finished, directed) = finish_cut_verdict(candidate, host, boundary)?;
    match whole {
        Some(whole) if !strict_closed_mesh(&finished) && strict_closed_mesh(&whole) && boundary.accepts(&whole) => {
            Some((whole, true))
        }
        _ => Some((finished, directed)),
    }
}

/// Return an audited cut, preferring the fully hygienic fixed point.
///
/// Cleaning must precede the ulp weld: a removable sliver must not seed the
/// weld pool and choose the surviving seam coordinate (#4754). The weld can in
/// turn collapse a previously valid triangle, so clean again and repeat only
/// while cleaning makes strict triangle-count progress. If hygiene opens a
/// surface, preserve the established compatibility result (the original
/// candidate welded once) provided that exact returned mesh passes closure.
#[cfg(test)]
pub(in crate::router::voids) fn finish_cut(candidate: Mesh, host: &Mesh) -> Option<Mesh> {
    finish_cut_verdict(candidate, host, ConsolidationBoundary::Established).map(|(mesh, _)| mesh)
}

/// [`finish_cut`], also returning whether the returned mesh is strictly
/// directed-closed (from the same closure walk, not a second one).
pub(in crate::router::voids) fn finish_cut_verdict(
    candidate: Mesh,
    host: &Mesh,
    boundary: ConsolidationBoundary,
) -> Option<(Mesh, bool)> {
    // Only adopted remote repairs carry the stronger kernel-grid contract.
    // Keep ordinary prism hygiene unchanged (#7633).
    let preserve_grid_closure = boundary == ConsolidationBoundary::CertifiedRemote;
    let mut hygienic = candidate.clone();
    let before = hygienic.indices.len();
    hygienic.clean_degenerate();
    if hygienic.indices.len() > before || !hygienic.indices.len().is_multiple_of(3) {
        return None;
    }
    hygienic = dedup_cut_vertices(&hygienic, host);

    loop {
        crate::progress::tick();
        let before = hygienic.indices.len();
        hygienic.clean_degenerate();
        let after = hygienic.indices.len();
        if after > before || !after.is_multiple_of(3) {
            return None;
        }
        if after == before {
            break;
        }
        hygienic = dedup_cut_vertices(&hygienic, host);
    }
    let verdict = ClosureVerdict::for_mesh(&hygienic);
    if verdict.closed_enough_to_emit()
        && boundary.accepts(&hygienic)
    {
        // Nothing dropped, nothing to repair: the two cleanups then agree.
        if !verdict.is_directed_closed() && hygienic.indices.len() != candidate.indices.len() {
            if let Some(repaired) = repaired_finish(&candidate, host, boundary) {
                return Some((repaired, true));
            }
        }
        return Some((hygienic, verdict.is_directed_closed()));
    }

    let compatibility = dedup_cut_vertices(&candidate, host);
    let verdict = ClosureVerdict::for_mesh(&compatibility);
    if verdict.closed_enough_to_emit()
        && boundary.accepts(&compatibility)
    {
        return Some((compatibility, verdict.is_directed_closed()));
    }
    // Neither normalization may degrade a certified boundary. Retaining the
    // unchanged candidate still requires the established emission contract.
    if !preserve_grid_closure { return None; }
    let original = ClosureVerdict::for_mesh(&candidate);
    original.closed_enough_to_emit()
        .then(|| (candidate, original.is_directed_closed()))
}

/// The candidate cleaned the way void output is: each dropped sliver's apex
/// is put back into the triangle across its long edge (#5313). Returned only
/// when that leaves the cut strictly closed.
///
/// The index-only cleanup above opens a T-junction wherever a dropped sliver
/// was the only triangle joining its apex to the edge it lies on. A cutter
/// face flush with a host face produces exactly that: the cutter is held in
/// f64 and the host in f32, so the two planes sit up to half an f32 step
/// apart and the cut bridges the gap with zero-area triangles.
fn repaired_finish(candidate: &Mesh, host: &Mesh, boundary: ConsolidationBoundary) -> Option<Mesh> {
    let mut repaired = candidate.clone();
    // More than one round only when the weld flattens a triangle that was
    // valid before it.
    for _ in 0..REPAIR_ROUNDS {
        crate::progress::tick();
        repaired.clean_degenerate_by_splits_deep();
        repaired = dedup_cut_vertices(&repaired, host);
        if !repaired.needs_degenerate_cleanup() {
            break;
        }
    }
    (repaired.indices.len().is_multiple_of(3)
        && !repaired.needs_degenerate_cleanup()
        && super::directed_closed(&repaired)
        && boundary.accepts(&repaired))
    .then_some(repaired)
}

/// Clean-then-weld rounds the repaired finish may take. One is the norm.
const REPAIR_ROUNDS: usize = 5;

#[cfg(test)]
#[path = "finish_tests.rs"]
mod tests;
