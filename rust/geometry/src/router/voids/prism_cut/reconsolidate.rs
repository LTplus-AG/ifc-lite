// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Consolidation of the analytic cut, with one welded retry when it opens a
//! cut that went in closed.
//!
//! The cut derives a crossing once per host triangle, so two host triangles
//! that meet at a point can leave two copies of it a few micrometres apart.
//! Where the host itself arrives with a sub-grid sliver missing (boolean
//! operands are cleaned by index only), the two copies bound a slit that runs
//! the height of a face. The consolidation's union then sees two regions that
//! touch at a point, keeps one copy as a corner of each, and the face across
//! the edge keeps neither: T-junctions a millimetre from the corner, on a cut
//! that read closed before.
//!
//! [`dedup_cut_vertices`] is the weld that reconciles those copies. It runs
//! after consolidation, in the finalizer, which is too late for this case.
//! Running it first on every cut moves two dozen hosts and costs one of them
//! a percent of its volume, so it stays where it is and is brought forward
//! only here: the consolidated cut is open, the raw one was not, and the
//! retry is kept only if it comes back strictly closed with the raw cut's
//! volume.
//!
//! When the retry is not kept either, the cut is kept as it was made, provided
//! it still finishes closed. Consolidation saves triangles; it is not allowed
//! to cost a closed cut. Without that the opening went on to the exact kernel
//! with the uncut host, which left a clipped wall torn
//! (`FM_ARC_DigitalHub` #138037: 9 open edges).

use super::checks::result_volume_within_bounds;
use super::{dedup_cut_vertices, finish_cut_verdict};
use crate::csg::{ClippingProcessor, ConsolidationBoundary, ConsolidationOutcome};
use crate::mesh::Mesh;
use crate::mesh_check::{ClosureVerdict, Degenerate, EdgeLedger, VertexKey};

/// Open edges on a 1 mm grid: coarser than the spread between the per-bucket
/// copies of one vertex, far finer than a real crack. A triangle the grid
/// collapses is skipped, not counted as open.
pub(in crate::router::voids) fn open_edges(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::GridMul(1.0e3), Degenerate::SkipTriangle).unbalanced().count()
}

/// Consolidate `cut`, the raw analytic cut of `host`, and audit the result.
/// `raw` rebuilds the cut as it was handed in; it is called only when the
/// consolidated mesh is open, and is the result when no consolidation of it
/// stays closed.
pub(super) fn consolidate(
    cut: Mesh,
    host: &Mesh,
    final_cut: bool,
    raw: impl FnOnce() -> Mesh,
) -> (ConsolidationOutcome, ClosureVerdict) {
    let first = ClippingProcessor::consolidate_prism_cut(cut, host);
    let verdict = ClosureVerdict::for_mesh(&first.mesh);
    // In a local frame, leave hairlines to #5739 and partial cuts to the
    // residual route (#15331). A welded intermediate can tear on the next
    // cut. Only recover a non-emittable final cut here (#14763).
    if verdict.is_directed_closed()
        || (host.origin != [0.0; 3] && (!final_cut || verdict.closed_enough_to_emit()))
        || open_edges(&first.mesh) == 0
        || crate::resource::is_stopped()
    {
        return (first, verdict);
    }
    let raw = raw();
    if crate::resource::is_stopped() || open_edges(&raw) != 0 {
        return (first, verdict);
    }
    let retry = ClippingProcessor::consolidate_prism_cut(dedup_cut_vertices(&raw, host), host);
    if crate::resource::is_stopped() { return (first, verdict); }
    // Strictly closed, not just closed on the 1 mm grid, and the same solid:
    // with no cutter volume to spend, the bound allows quantization only.
    let retried = ClosureVerdict::for_mesh(&retry.mesh);
    if retried.is_directed_closed() && result_volume_within_bounds(&raw, &retry.mesh, 0.0) {
        return if crate::resource::is_stopped() { (first, verdict) } else { (retry, retried) };
    }
    if crate::resource::is_stopped() { return (first, verdict); }
    // Neither consolidation kept the cut closed; keep raw only if it finishes
    // strictly closed on both grids, carrying no remote repair.
    let boundary = ConsolidationBoundary::Established;
    let finishes_closed = finish_cut_verdict(raw.clone(), host, boundary)
        .is_some_and(|(finished, directed)| directed && open_edges(&finished) == 0);
    if crate::resource::is_stopped() || !finishes_closed {
        return (first, verdict);
    }
    let raw_verdict = ClosureVerdict::for_mesh(&raw);
    if crate::resource::is_stopped() { return (first, verdict); }
    (ConsolidationOutcome { mesh: raw, boundary }, raw_verdict)
}

/// Raw-cut fallback after consolidation and `#5739` seam repair left an
/// unresolved open cut (1 mm or 0.1 mm for local-frame; 0.1 mm with 0 open at
/// 1 mm for world-frame). Enforces [`consolidate`]'s strict raw verdict,
/// `is_stopped`, host frame, and `Err(4)` rejection.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn recover_local_raw(
    out: Mesh,
    unresolved: bool,
    host: &Mesh,
    raw: impl FnOnce() -> Mesh,
    refine_boxes: &[([f64; 3], [f64; 3])],
    final_cut: bool,
) -> Result<(Mesh, bool), usize> {
    if !unresolved {
        return Ok((out, unresolved));
    }
    crate::progress::tick();
    if crate::resource::is_stopped() {
        return Ok((out, unresolved));
    }
    let needs_recovery = if host.origin == [0.0; 3] {
        open_edges(&out) == 0 && !ClosureVerdict::for_mesh(&out).is_directed_closed()
    } else {
        open_edges(&out) > 0 || !ClosureVerdict::for_mesh(&out).is_directed_closed()
    };
    if !needs_recovery || crate::resource::is_stopped() {
        return Ok((out, unresolved));
    }
    let raw = raw();
    if crate::resource::is_stopped() || open_edges(&raw) != 0 {
        return Ok((out, unresolved));
    }
    let raw_verdict = ClosureVerdict::for_mesh(&raw);
    if crate::resource::is_stopped() {
        return Ok((out, unresolved));
    }
    if raw_verdict.closed_enough_to_emit() {
        let measurable = super::checks::consolidated_change_is_measurable(host, &raw);
        if crate::resource::is_stopped() {
            return Ok((out, unresolved));
        }
        if !measurable {
            return Err(4);
        }
    }
    let boundary = ConsolidationBoundary::Established;
    let Some((pre_finished, pre_directed)) = finish_cut_verdict(raw.clone(), host, boundary) else {
        return Ok((out, unresolved));
    };
    if crate::resource::is_stopped() || !pre_directed || open_edges(&pre_finished) != 0 {
        return Ok((out, unresolved));
    }
    let finished = if final_cut && raw_verdict.is_directed_closed() {
        if crate::resource::is_stopped() {
            return Ok((out, unresolved));
        }
        let refined = super::rim_refine::canonicalize_rim_vertices(raw, refine_boxes, boundary);
        if crate::resource::is_stopped() {
            return Ok((out, unresolved));
        }
        let Some((refined_finished, refined_directed)) =
            finish_cut_verdict(refined, host, boundary)
        else {
            return Ok((out, unresolved));
        };
        if crate::resource::is_stopped() || !refined_directed || open_edges(&refined_finished) != 0 {
            return Ok((out, unresolved));
        }
        refined_finished
    } else {
        pre_finished
    };
    if crate::resource::is_stopped() {
        return Ok((out, unresolved));
    }
    let measurable = super::checks::consolidated_change_is_measurable(host, &finished);
    if crate::resource::is_stopped() {
        return Ok((out, unresolved));
    }
    if !measurable {
        return Err(4);
    }
    Ok((finished, false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    #[test]
    fn a_cut_that_consolidates_closed_is_never_rebuilt() {
        let cube = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        let (outcome, verdict) = consolidate(cube.clone(), &cube, true, || panic!("the raw cut is not needed"));
        assert!(verdict.is_directed_closed());
        assert_eq!(outcome.mesh.triangle_count(), 12);
    }

    #[test]
    fn a_cut_that_went_in_open_keeps_the_established_result() {
        // A cube missing one face: open before and after consolidation.
        let mut open = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        open.indices.truncate(open.indices.len() - 6);
        let expected = ClippingProcessor::consolidate_prism_cut(open.clone(), &open).mesh;
        let (outcome, verdict) = consolidate(open.clone(), &open, true, || open.clone());
        assert!(!verdict.is_directed_closed());
        assert_eq!(outcome.mesh.positions, expected.positions);
        assert_eq!(outcome.mesh.indices, expected.indices);
    }

    #[test] // #14763
    fn consolidate_recovers_non_emittable_local_frame_cut() {
        use crate::resource::with_cancellation;
        use std::sync::{atomic::{AtomicBool, Ordering}, Arc};

        let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        (host.origin, host.rtc_applied) = ([1.5, 0.0, 1.5], true);
        let mut raw = tris_to_mesh(&box_mesh([0.0; 3], [0.5, 1.0, 1.0]));
        (raw.origin, raw.rtc_applied) = (host.origin, true);
        let mut open = raw.clone();
        open.indices.truncate(open.indices.len() - 6);
        let (_, partial) = consolidate(open.clone(), &host, false, || panic!("residual cut pending"));
        assert!(!partial.closed_enough_to_emit());
        let (_, v) = with_cancellation(Some(Arc::new(AtomicBool::new(true))), || {
            consolidate(open.clone(), &host, true, || panic!("cancelled"))
        });
        assert!(!v.is_directed_closed());
        let (mid, raw_mid) = (Arc::new(AtomicBool::new(false)), raw.clone());
        let hook = Arc::clone(&mid);
        let (mid_out, mid_v) = with_cancellation(Some(Arc::clone(&mid)), || {
            consolidate(open.clone(), &host, true, move || { hook.store(true, Ordering::Release); raw_mid })
        });
        assert!(mid.load(Ordering::Acquire) && !mid_v.is_directed_closed() && open_edges(&mid_out.mesh) > 0);
        let (out, verdict) = consolidate(open, &host, true, || raw.clone());
        assert!(verdict.is_directed_closed() && open_edges(&out.mesh) == 0);
        assert_eq!((out.mesh.origin, out.mesh.rtc_applied), (host.origin, true));
    }

    #[test] // #14763
    fn recover_local_raw_only_fires_after_failed_local_seam_repair_with_1mm_opening() {
        let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        host.origin = [1.5, 0.0, 1.5];
        let mut open = host.clone();
        open.indices.truncate(open.indices.len() - 6);

        let (m, u) = recover_local_raw(open.clone(), false, &host, || panic!("resolved"), &[], true).unwrap();
        assert!(!u && m.indices == open.indices);

        let world_host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        let (m, u) = recover_local_raw(open.clone(), true, &world_host, || panic!("world"), &[], true).unwrap();
        assert!(u && m.indices == open.indices);

        let (m, u) = recover_local_raw(host.clone(), true, &host, || panic!("closed 1mm"), &[], true).unwrap();
        assert!(u && m.indices == host.indices);
    }

    #[test] // #14763
    fn recover_local_raw_preserves_cancellation_rejection_and_frame() {
        use crate::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits};

        let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        host.origin = [1.5, 0.0, 1.5];
        host.rtc_applied = true;
        let mut open = host.clone();
        open.indices.truncate(open.indices.len() - 6);

        let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
        account.cancel();
        let (cancelled, u) = account
            .scope(|| recover_local_raw(open.clone(), true, &host, || panic!("cancelled"), &[], true))
            .unwrap();
        assert!(u && cancelled.indices == open.indices);

        let (still_open, u) =
            recover_local_raw(open.clone(), true, &host, || open.clone(), &[], true).unwrap();
        assert!(u && still_open.indices == open.indices);

        assert_eq!(
            recover_local_raw(open.clone(), true, &host, || host.clone(), &[], true).err(),
            Some(4),
        );

        let mut cut_raw = tris_to_mesh(&box_mesh([0.0; 3], [0.5, 1.0, 1.0]));
        cut_raw.origin = host.origin;
        cut_raw.rtc_applied = true;
        let (recovered, u) =
            recover_local_raw(open, true, &host, || cut_raw.clone(), &[], true).unwrap();
        assert!(!u);
        assert_eq!(recovered.origin, [1.5, 0.0, 1.5]);
        assert!(recovered.rtc_applied);
        assert_eq!(open_edges(&recovered), 0);
        assert!(ClosureVerdict::for_mesh(&recovered).is_directed_closed());
    }

    #[test] // #14763
    fn recover_local_raw_skips_raw_when_request_token_preset() {
        use crate::resource::with_cancellation;
        use std::sync::{atomic::AtomicBool, Arc};

        let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        host.origin = [1.5, 0.0, 1.5];
        host.rtc_applied = true;
        let mut open = host.clone();
        open.indices.truncate(open.indices.len() - 6);

        let token = Arc::new(AtomicBool::new(true));
        let (returned, u) = with_cancellation(Some(token), || {
            recover_local_raw(
                open.clone(),
                true,
                &host,
                || panic!("raw must not run when request cancellation token is already set"),
                &[],
                false,
            )
        })
        .unwrap();
        assert!(u);
        assert_eq!(returned.positions, open.positions);
        assert_eq!(returned.indices, open.indices);
    }

    #[test] // #14763
    fn recover_local_raw_stops_after_raw_when_request_token_set() {
        use crate::resource::with_cancellation;
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };

        let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        host.origin = [1.5, 0.0, 1.5];
        host.rtc_applied = true;
        let mut open = host.clone();
        open.indices.truncate(open.indices.len() - 6);

        let mut cut_raw = tris_to_mesh(&box_mesh([0.0; 3], [0.5, 1.0, 1.0]));
        cut_raw.origin = host.origin;
        cut_raw.rtc_applied = true;

        let token = Arc::new(AtomicBool::new(false));
        let hook = Arc::clone(&token);
        let (returned, u) = with_cancellation(Some(Arc::clone(&token)), || {
            recover_local_raw(
                open.clone(),
                true,
                &host,
                move || {
                    hook.store(true, Ordering::Release);
                    cut_raw
                },
                &[],
                false,
            )
        })
        .unwrap();
        assert!(token.load(Ordering::Acquire));
        assert!(u);
        assert_eq!(returned.positions, open.positions);
        assert_eq!(returned.indices, open.indices);
    }

    #[test] // #14763
    fn recover_local_raw_recovers_submillimetre_open_cut_inside_single_1mm_cell() {
        // Offset one triangle corner by 200 um: invisible to the 1 mm grid
        // (`open_edges == 0`) yet open on the 0.1 mm `ClosureVerdict` grid,
        // matching both `ISSUE_098 #1017574` (local) and same-1 mm-cell stubs
        // (world & local).
        for (origin, rtc_applied) in [([1.5, 0.0, 1.5], true), ([0.0; 3], false)] {
            let mut host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
            host.origin = origin;
            host.rtc_applied = rtc_applied;

            let mut cut_raw = tris_to_mesh(&box_mesh([0.0; 3], [0.5, 1.0, 1.0]));
            cut_raw.origin = origin;
            cut_raw.rtc_applied = rtc_applied;

            let mut slit = cut_raw.clone();
            let v0 = slit.indices[0] as usize;
            let p = [
                slit.positions[v0 * 3] + 2.0e-4,
                slit.positions[v0 * 3 + 1],
                slit.positions[v0 * 3 + 2],
            ];
            let new_idx = (slit.positions.len() / 3) as u32;
            slit.positions.extend_from_slice(&p);
            if !slit.normals.is_empty() {
                let n = [
                    slit.normals[v0 * 3],
                    slit.normals[v0 * 3 + 1],
                    slit.normals[v0 * 3 + 2],
                ];
                slit.normals.extend_from_slice(&n);
            }
            slit.indices[0] = new_idx;

            assert_eq!(open_edges(&slit), 0);
            assert!(!ClosureVerdict::for_mesh(&slit).is_directed_closed());

            let (recovered, u) =
                recover_local_raw(slit, true, &host, || cut_raw.clone(), &[], true).unwrap();
            assert!(!u);
            assert_eq!(recovered.origin, origin);
            assert_eq!(recovered.rtc_applied, rtc_applied);
            assert_eq!(open_edges(&recovered), 0);
            assert!(ClosureVerdict::for_mesh(&recovered).is_directed_closed());
        }
    }
}
