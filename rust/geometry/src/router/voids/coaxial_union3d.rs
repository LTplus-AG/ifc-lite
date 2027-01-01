// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded candidate selection for the 3D opening-union consumer (#3925).

use super::{mesh_is_closed_exact, UnionCand};
use super::super::admission::accept_cut;
use super::super::sweep::mesh_to_keep;
use crate::{ClippingProcessor, GeometryRouter, Mesh};

/// Run a speculative cut and, unless it is kept, discard the failures it
/// recorded. The cluster then falls back to the sequential exact path, which
/// records its own; a refused attempt's failures reached `post::finish` as
/// phantoms and blocked the cut cache (#14048).
pub(super) fn rolled_back(clipper: &ClippingProcessor, attempt: impl FnOnce() -> bool) -> bool {
    let checkpoint = clipper.failure_count();
    let kept = attempt();
    if !kept {
        clipper.truncate_failures(checkpoint);
    }
    kept
}

pub(super) fn subtract(
    result: &mut Mesh,
    cands: &[UnionCand],
    members: &[usize],
    tri_before: usize,
    clipper: &ClippingProcessor,
) -> bool {
    rolled_back(clipper, || subtract_union(result, cands, members, tri_before, clipper))
}

fn subtract_union(
    result: &mut Mesh,
    cands: &[UnionCand],
    members: &[usize],
    tri_before: usize,
    clipper: &ClippingProcessor,
) -> bool {
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.coaxial_union_attempts = c.coaxial_union_attempts.saturating_add(1));
    let extended: Vec<Mesh> = members
        .iter()
        .map(|&m| {
            GeometryRouter::extend_opening_mesh_through_host(&cands[m].mesh, result, cands[m].dir)
        })
        .collect();
    let refs: Vec<&Mesh> = extended.iter().collect();
    // Preserve the existing accepted union: choosing an unpromoted candidate
    // first changes valid large-model cuts. Only an unusable union gets a retry.
    // One is also unusable if its reconciliation moved a corner too far (#14824).
    // If the retry fails too, the exact cuts take the openings one by one.
    let usable = |union: Mesh| {
        let union = ClippingProcessor::consolidate_coplanar(union);
        (!union.is_empty() && mesh_is_closed_exact(&union)).then_some(union)
    };
    // Off unless corners are shared: until then a moved corner is not looked at.
    let promoted = if crate::csg::shared_corners::enabled() {
        crate::kernel::mesh_bridge::union_many_unshifted(&refs)
    } else {
        Some(crate::kernel::mesh_bridge::union_many(&refs))
    };
    let mut union = promoted.and_then(usable);
    if union.is_none() {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.coaxial_promoted_refusals = c.coaxial_promoted_refusals.saturating_add(1));
        // Never conceal an exhausted operation behind another candidate.
        if crate::kernel::budget::tripped() {
            return false;
        }
        union = usable(crate::kernel::mesh_bridge::union_many_preserving_coordinates(&refs));
    }
    let Some(union) = union else {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.coaxial_preserving_refusals = c.coaxial_preserving_refusals.saturating_add(1));
        return false;
    };
    let Some(cut) = mesh_to_keep(clipper.subtract_mesh(result, &union), result) else {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.coaxial_subtract_refusals = c.coaxial_subtract_refusals.saturating_add(1));
        return false;
    };
    let accepted = accept_cut(result, cut, tri_before, f64::INFINITY);
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.coaxial_commits = c.coaxial_commits.saturating_add(u64::from(accepted)));
    accepted
}

/// Most alignment work one cluster's fuse may need, in triangles visited.
///
/// `union_many` first aligns every operand with all the others
/// (`plane_weld::promote_operands_mutually`), which no exact-work budget
/// counts. The limit is just above the largest synthetic cluster measured to
/// merge well: 96 round openings at two depths need 2.04 million, and without
/// the merge their slab is left with open edges. The reduced slab part of
/// #14136 needs 123 million, for a union that then tripped its budget and was
/// discarded. The largest fuse kept in any local model needs about 2 400.
const MAX_FUSE_WORK: usize = 1 << 21;

/// Whether aligning `operands` meshes of `tris` triangles in total costs more
/// than a fuse is worth, so the cluster belongs to the exact path.
///
/// One alignment pass visits all other triangles once per operand to index
/// them, and once per vertex to scan them; a scan visit measured two to three
/// orders cheaper, hence the divisor. A count, not a clock: native == wasm.
pub(super) fn too_large_to_fuse(operands: usize, tris: usize) -> bool {
    tris.saturating_mul(operands.saturating_add(tris / 256)) > MAX_FUSE_WORK
}
