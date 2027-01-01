// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Protect strictly paired seams on small changed openings (#14980).

use super::ClippingProcessor;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

/// The current host and changed batch supply geometric evidence. The
/// whole live group sets the work limit, including for a short final batch.
#[derive(Clone, Copy)]
pub(super) struct Pairing<'a> {
    pub(super) host: &'a Mesh,
    pub(super) cutters: &'a [&'a Mesh],
    pub(super) live: usize,
}

impl Pairing<'_> {
    /// Whether this one arrangement changed the host and took every live
    /// cutter. A miss has no cutters, and a longer group comes in chunks.
    pub(super) fn is_whole_group(&self) -> bool {
        self.cutters.len() == self.live
    }
}

/// A pocket leaves cutter vertices in the result. A through-cut whose
/// corners all lie beyond the host must keep consolidation's removal of
/// needle triangles (#1007) and redundant mitre vertices (#4692). This is
/// only a scope check. Coincidence alone says nothing about edge pairing.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn retains_corner(raw: &Mesh, batch: Pairing<'_>) -> bool {
    use crate::kernel::{broadphase::tris_aabb, mesh_bridge::mesh_to_tris};
    use rustc_hash::FxHashSet;

    // The caller's exact audit has already certified the raw buffer and indices.
    let (points, _) = raw.positions.as_chunks::<3>();
    let key = VertexKey::BitsZeroFolded;
    let vertices: FxHashSet<_> = raw.indices.iter()
        .filter_map(|&i| key.point(points[i as usize]))
        .collect();
    // A changed batch proves removal by at least one member. A tangent
    // companion can still share a host corner (#4692). Require positive
    // overlap of the referenced, snapped bounds before giving it credit.
    let (lo, hi) = tris_aabb(&mesh_to_tris(batch.host));
    batch.cutters.iter().any(|cutter| {
        let tris = mesh_to_tris(cutter);
        let (a, b) = tris_aabb(&tris);
        if (0..3).any(|k| a[k].max(lo[k]) >= b[k].min(hi[k])) {
            return false;
        }
        let retained = |p: &[f64; 3]| {
            key.point(p.map(|x| x as f32)).is_some_and(|k| vertices.contains(&k))
        };
        // A cavity retains *all* its corners (#14976). Inside the host's
        // bounds, require evidence of a cut through the skin too. An intact
        // inner shell stays with the normal merge and post-cut seam repair.
        let mut corners = tris.iter().flatten();
        corners.clone().any(retained)
            && (!(0..3).all(|k| lo[k] < a[k] && b[k] < hi[k]) || !corners.all(retained))
    })
}

impl ClippingProcessor {
    /// One share per live cutter, capped at eight (6,144 edge uses per
    /// ledger). A single cut still stops at 256 triangles. Corner and host
    /// bounds only walk indexed triangles from this arrangement.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn loses_pairing(&self, raw: &Mesh, merged: &Mesh, batch: Pairing<'_>) -> bool {
        let limit = 256 * batch.live.min(8);
        let cutters = batch.cutters;
        let bounded = |m: &Mesh| m.indices.len() <= 3 * limit && m.positions.len() <= 9 * limit;
        !cutters.is_empty() && bounded(merged) && bounded(raw)
            && batch.host.indices.len() <= 3 * limit
            && cutters.iter().try_fold(3 * limit, |left, m| left.checked_sub(m.indices.len())).is_some()
            && self.exact_pairing(merged) == Some(false)
            && self.exact_pairing(raw) == Some(true)
            && retains_corner(raw, batch)
    }

    /// None means the walk cannot certify either result. Reject collapsed
    /// and collinear triangles before interpreting any edge multiplicity.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn exact_pairing(&self, mesh: &Mesh) -> Option<bool> {
        let (points, tail) = mesh.positions.as_chunks::<3>();
        let (tris, rest) = mesh.indices.as_chunks::<3>();
        if points.is_empty() || tris.is_empty() || !tail.is_empty() || !rest.is_empty()
            || mesh.normals.len() != mesh.positions.len() || !self.validate_mesh(mesh)
            || !mesh.origin.iter().all(|x| x.is_finite())
        {
            return None;
        }
        for tri in tris {
            let [a, b, c] = tri.map(|i| points[i as usize].map(f64::from));
            if crate::math::v3::tri_normal(a, b, c) == [0.0; 3] {
                return None;
            }
        }
        let paired = |key| {
            let edges = EdgeLedger::build(mesh, key, Degenerate::Reject);
            (!edges.rejected() && !edges.is_empty()).then(|| edges.strictly_paired())
        };
        if !paired(VertexKey::Bits)? {
            return Some(false);
        }
        // Folding can only merge keys when an axis contains both signs of zero.
        let mut signs = [0u8; 3];
        for point in points {
            for (mask, &x) in signs.iter_mut().zip(point) {
                if x == 0.0 {
                    *mask |= if x.is_sign_negative() { 2 } else { 1 };
                    if *mask == 3 {
                        return paired(VertexKey::BitsZeroFolded);
                    }
                }
            }
        }
        Some(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::{BoolFailureReason, BoolOp};
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    fn batch<'a>(host: &'a Mesh, cutters: &'a [&'a Mesh]) -> Pairing<'a> {
        Pairing { host, cutters, live: cutters.len() }
    }
    fn block() -> Mesh { tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3])) }
    fn refused_block() -> Mesh { let mut m = block(); m.positions[0] = f32::NAN; m }
    fn reasons(c: &ClippingProcessor) -> Vec<BoolFailureReason> {
        c.take_failures().into_iter().map(|f| f.reason).collect()
    }

    /// One copy of one corner moves 10 µm. The grid still closes (#14980).
    fn split_block() -> Mesh {
        let mut mesh = block();
        mesh.positions[0] = 0.000_01;
        mesh
    }

    #[test]
    fn a_changed_opening_keeps_exact_pairing_when_the_grid_hides_a_split_14980() {
        let clipper = ClippingProcessor::new();
        let merged = split_block();
        assert!(clipper.closed_or_hairline(&merged));
        for key in [VertexKey::Bits, VertexKey::BitsZeroFolded] {
            assert!(!EdgeLedger::build(&merged, key, Degenerate::Reject).strictly_paired());
        }
        let candidates = clipper.opening_candidates(block(), merged, batch(&block(), &[&block()]), false);
        assert!(candidates.spare.as_ref().is_some_and(|mesh| clipper.closed_or_hairline(mesh)));
        let Ok((kept, closed)) = clipper.first_accepted(candidates) else {
            panic!("the closed kernel block passes the cut gates");
        };
        assert_eq!(closed, Some(true));
        assert_eq!(kept.positions, block().positions);
        assert!(reasons(&clipper).is_empty());
    }

    #[test]
    fn a_refused_primary_keeps_the_closed_spares_verdict_and_earlier_failures_14980() {
        let clipper = ClippingProcessor::new();
        let earlier = BoolFailureReason::EmptyOperand;
        clipper.record_failure(BoolOp::Difference, earlier.clone());
        let mut candidates = clipper.opening_candidates(block(), split_block(), batch(&block(), &[&block()]), false);
        // Force refusal after selection to exercise rollback with all feature sets.
        candidates.cut.positions[0] = f32::NAN;
        let Ok((kept, closed)) = clipper.first_accepted(candidates) else {
            panic!("the split has no overused edges and passes the closure audit");
        };
        assert_eq!(kept.positions, split_block().positions);
        assert_eq!(closed, Some(true));
        clipper.record_known_tear(BoolOp::Difference, &kept, closed);
        assert_eq!(reasons(&clipper), vec![earlier]);
    }

    #[test]
    fn healthy_merges_and_retessellated_misses_keep_their_priority_14980() {
        let clipper = ClippingProcessor::new();
        assert!(clipper.opening_candidates(block(), block(), batch(&block(), &[&block()]), false).spare.is_none());
        let miss = clipper.opening_candidates(block(), split_block(), batch(&block(), &[]), false);
        assert!(miss.spare.is_none());
        assert_eq!(miss.cut.positions, split_block().positions);
    }

    #[test]
    fn neither_folded_only_nor_raw_only_pairing_can_replace_the_merge_14980() {
        let clipper = ClippingProcessor::new();
        let mut split_zero = block();
        split_zero.positions[0] = -0.0;
        // Two closed blocks meet along the Z edge only after zero folding.
        let mut touching = box_mesh([0.0; 3], [1.0; 3]);
        touching.extend(box_mesh([-1.0, -1.0, 0.0], [-0.0, -0.0, 1.0]));
        for (raw, bits_paired) in [(split_zero, false), (tris_to_mesh(&touching), true)] {
            let paired = |key| EdgeLedger::build(&raw, key, Degenerate::Reject).strictly_paired();
            assert_eq!(paired(VertexKey::Bits), bits_paired);
            assert_eq!(paired(VertexKey::BitsZeroFolded), !bits_paired);
            assert!(clipper.closed_or_hairline(&raw));
            assert!(clipper.opening_candidates(raw, split_block(), batch(&block(), &[&block()]), false).spare.is_none());
        }
    }

    #[test]
    fn balanced_overuse_is_a_loss_but_cannot_certify_the_original_cut_14980() {
        let clipper = ClippingProcessor::new();
        let mut tris = box_mesh([0.0; 3], [1.0; 3]);
        tris.extend_from_within(..);
        let doubled = tris_to_mesh(&tris);
        assert!(clipper.closed_or_hairline(&doubled));
        assert!(clipper.loses_pairing(&block(), &doubled, batch(&block(), &[&block()])));
        assert!(!clipper.loses_pairing(&doubled, &split_block(), batch(&block(), &[&block()])));
    }

    #[test]
    fn uncertain_meshes_do_not_establish_pairing_or_its_loss_14980() {
        let clipper = ClippingProcessor::new();
        let mut partial_face = block();
        partial_face.indices.pop();
        let mut partial_vertex = block();
        partial_vertex.positions.pop();
        let mut bad_index = block();
        bad_index.indices[0] = u32::MAX;
        let mut collapsed = split_block();
        collapsed.indices[1] = collapsed.indices[0];
        let mut collinear = block();
        collinear.positions[..9].copy_from_slice(&[0., 0., 0., 1., 0., 0., 2., 0., 0.]);
        for uncertain in [Mesh::new(), refused_block(), partial_face, partial_vertex, bad_index, collapsed, collinear] {
            assert_eq!(clipper.exact_pairing(&uncertain), None);
            assert!(!clipper.loses_pairing(&block(), &uncertain, batch(&block(), &[&block()])));
            assert!(!clipper.loses_pairing(&uncertain, &split_block(), batch(&block(), &[&block()])));
        }
    }

    fn separated_blocks() -> Mesh {
        let mut tris = Vec::new();
        for i in 0..22 {
            let x = f64::from(i) * 2.0;
            tris.extend(box_mesh([x, 0., 0.], [x + 1., 1., 1.]));
        }
        tris_to_mesh(&tris)
    }

    #[test]
    fn beyond_the_pairing_budget_the_grid_decision_stands_14980() {
        let clipper = ClippingProcessor::new();
        let raw = separated_blocks();
        assert!(raw.triangle_count() > 256);
        assert!(clipper.closed_or_hairline(&raw));
        assert!(clipper.opening_candidates(raw.clone(), split_block(), batch(&block(), &[&block()]), false).spare.is_none());
        // The large-shell audit from #15111 still catches this exact seam.
        assert!(clipper.opening_candidates(raw, split_block(), batch(&block(), &[&block()]), true).spare.is_some());
    }

    #[test]
    fn exact_pairing_cannot_bypass_the_caller_unit_closure_check_14980() {
        let clipper = ClippingProcessor::with_unit_scale(0.001);
        // 0.01 mm in file units. No triangle survives the 0.1 mm grid.
        let tiny = tris_to_mesh(&box_mesh([0.0; 3], [0.01; 3]));
        assert_eq!(clipper.exact_pairing(&tiny), Some(true));
        assert!(!clipper.closed_or_hairline(&tiny));
        let candidates = clipper.opening_candidates(tiny, split_block(), batch(&block(), &[&block()]), false);
        assert!(candidates.spare.is_none());
        assert_eq!(candidates.cut.positions, split_block().positions);
    }

    #[cfg(feature = "csg_manifold_gate")]
    #[test]
    fn a_spares_distinct_gate_refusal_does_not_replace_the_primary_reason_14980() {
        use crate::csg::GroupReject;
        let clipper = ClippingProcessor::new();
        let earlier = BoolFailureReason::EmptyOperand;
        clipper.record_failure(BoolOp::Difference, earlier.clone());
        let mut tris = box_mesh([0.0; 3], [1.0; 3]);
        tris.extend_from_within(..);
        let mut candidates = clipper.opening_candidates(block(), tris_to_mesh(&tris), batch(&block(), &[&block()]), false);
        assert!(candidates.spare.is_some());
        candidates.cut.positions[0] = f32::NAN;
        assert!(matches!(clipper.first_accepted(candidates), Err(GroupReject::InvalidOutput)));
        assert_eq!(reasons(&clipper), vec![earlier, BoolFailureReason::KernelOutputInvalid]);
    }

    #[test]
    fn an_unreferenced_corner_cannot_displace_a_through_cut_merge_14980() {
        let clipper = ClippingProcessor::new();
        let mut cutter = tris_to_mesh(&box_mesh([0., 0., -1.], [1., 1., 2.]));
        cutter.positions.extend([0., 0., 0.]);
        cutter.normals.extend([0., 0., 1.]);
        let merged = split_block();
        let candidates = clipper.opening_candidates(block(), merged.clone(), batch(&block(), &[&cutter]), false);
        assert!(candidates.spare.is_none());
        assert_eq!(candidates.cut.positions, merged.positions);
    }

    #[test]
    fn a_batch_checks_the_whole_cut_but_still_needs_a_paired_source_14980() {
        let clipper = ClippingProcessor::new();
        let raw = separated_blocks();
        let mut torn = raw.clone();
        torn.positions[0] += f32::EPSILON;
        let first = block();
        let last = tris_to_mesh(&box_mesh([42., 0., 0.], [43., 1., 1.]));
        assert!(!clipper.loses_pairing(&raw, &torn, batch(&block(), &[&first])));
        assert!(clipper.loses_pairing(&raw, &torn, batch(&block(), &[&first, &last])));
        assert!(!clipper.loses_pairing(&torn, &split_block(), batch(&block(), &[&first, &last])));
    }

    /// A through-cut changes the batch. A second box touches only the host
    /// origin, so that shared vertex must not undo the merge (#4692, #14980).
    #[test]
    fn a_tangent_companion_does_not_supply_a_pocket_corner_14980() {
        let clipper = ClippingProcessor::new();
        let host = block();
        let through = tris_to_mesh(&box_mesh([0.25, 0.25, -1.], [0.75, 0.75, 2.]));
        let mut tangent = tris_to_mesh(&box_mesh([-1.; 3], [0.; 3]));
        // An unused position must not turn the point touch into volume overlap.
        tangent.positions.extend([0.125; 3]);
        tangent.normals.extend([0., 0., 1.]);
        for cutters in [[&through, &tangent], [&tangent, &through]] {
            let merged = split_block();
            let candidates = clipper.opening_candidates(
                host.clone(), merged.clone(), batch(&host, &cutters), false,
            );
            assert!(candidates.spare.is_none());
            assert_eq!(candidates.cut.positions, merged.positions);
        }
    }

    #[test]
    fn the_seventeenth_pocket_keeps_the_group_pairing_budget_14980() {
        use crate::csg::GroupCut;
        use crate::kernel::mesh_bridge::{mesh_to_tris, SNAP_GRID};
        use crate::kernel::signed_volume::signed_volume_of;

        let clipper = ClippingProcessor::new();
        let host = tris_to_mesh(&box_mesh([0.; 3], [35., 3., 2.]));
        let pockets: Vec<_> = (0..17).map(|i| {
            let x = 1. + 2. * f64::from(i);
            tris_to_mesh(&box_mesh([x, 1., 1.], [x + 1., 2., 3.]))
        }).collect();
        let live: Vec<_> = pockets.iter().collect();
        let GroupCut::Cut(cut) = clipper.subtract_mesh_many(&host, &live) else {
            panic!("all seventeen pockets intersect the slab");
        };
        // Each floor and rim adds eight vertices to a closed genus-zero shell.
        assert!(cut.triangle_count() >= 12 + 16 * 17);
        assert_eq!(clipper.exact_pairing(&cut), Some(true));
        let tris = mesh_to_tris(&cut);
        assert!((signed_volume_of(&tris) - 193.).abs() < 0.000_001);

        // Expose the limit even if consolidation happens to preserve every
        // seam here. Split one corner copy by a single kernel cell.
        let mut torn = tris_to_mesh(&tris);
        torn.positions[0] += SNAP_GRID as f32;
        assert_eq!(clipper.exact_pairing(&torn), Some(false));
        let tail = batch(&host, &live[16..]);
        assert!(!clipper.loses_pairing(&cut, &torn, tail));
        let group = Pairing { live: live.len(), ..tail };
        assert!(clipper.loses_pairing(&cut, &torn, group));
    }

    /// Only a changed cut that took the whole group is made a second time in an
    /// open host (#14572). A miss and one chunk of a longer group are not.
    #[test]
    fn only_a_changed_cut_of_the_whole_group_can_be_made_again_14980() {
        let (host, cutter) = (block(), block());
        let cutters = [&cutter];
        assert!(batch(&host, &cutters).is_whole_group());
        assert!(!Pairing { host: &host, cutters: &[], live: 1 }.is_whole_group());
        assert!(!Pairing { host: &host, cutters: &cutters, live: 17 }.is_whole_group());
    }

    /// The cavity below a shallow roof keeps the consolidation policy of
    /// #14976. A shared corner alone cannot distinguish it from a pocket.
    #[test]
    fn a_complete_inner_shell_is_not_a_pocket_14980() {
        let clipper = ClippingProcessor::new();
        let host = block();
        let mut cavity = box_mesh([0.25; 3], [0.75; 3]);
        let cutter = tris_to_mesh(&cavity);
        for tri in &mut cavity {
            tri.swap(0, 1);
        }
        let mut shell = box_mesh([0.0; 3], [1.0; 3]);
        shell.extend(cavity);
        let raw = tris_to_mesh(&shell);
        let mut merged = raw.clone();
        merged.positions[0] += f32::EPSILON;
        assert_eq!(clipper.exact_pairing(&raw), Some(true));
        assert_eq!(clipper.exact_pairing(&merged), Some(false));
        assert!(clipper.closed_or_hairline(&merged));
        let candidates = clipper.opening_candidates(raw, merged.clone(), batch(&host, &[&cutter]), false);
        assert!(candidates.spare.is_none());
        assert_eq!(candidates.cut.positions, merged.positions);
    }
}
