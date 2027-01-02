// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Single-cutter subtraction and intersection on the exact kernel.

use super::opening_pairing::Pairing;
use super::{record_csg_op, BoolFailureReason, BoolOp, ClippingProcessor, GroupCut, GroupReject};
use crate::error::Result;
use crate::mesh::Mesh;
use crate::mesh_check::{signed_volume_about, volume_reference};

impl ClippingProcessor {
    /// Check if two meshes' bounding boxes overlap
    pub(super) fn bounds_overlap(host_mesh: &Mesh, opening_mesh: &Mesh) -> bool {
        let (host_min, host_max) = host_mesh.bounds();
        let (open_min, open_max) = opening_mesh.bounds();

        // Issue #977: this runs on the *un-inflated* cutter, before
        // `manifold_kernel::difference` inflates it. A recess whose cut face is
        // exactly flush with a host face touches the host's AABB right at the
        // boundary; strict `<`/`>` would classify it as non-overlapping and drop
        // the cut before inflation ever runs. Use inclusive `<=`/`>=` with a small
        // *relative* epsilon (scaled to the operands, so it is unit-robust across
        // mm/m models) to keep flush cutters in play without admitting genuinely
        // disjoint operands.
        let span = (host_max.x - host_min.x)
            .max(host_max.y - host_min.y)
            .max(host_max.z - host_min.z)
            .max(open_max.x - open_min.x)
            .max(open_max.y - open_min.y)
            .max(open_max.z - open_min.z);
        let eps = span * 1e-6;

        let overlap_x = open_min.x - eps <= host_max.x && open_max.x + eps >= host_min.x;
        let overlap_y = open_min.y - eps <= host_max.y && open_max.y + eps >= host_min.y;
        let overlap_z = open_min.z - eps <= host_max.z && open_max.z + eps >= host_min.z;

        overlap_x && overlap_y && overlap_z
    }

    /// Whether `cutter` provably shares no more than a face with `host`, so that the cut
    /// would hand back the same solid. A full arrangement over that face removes nothing
    /// but can use up the work limit of the element, and the cutters after it then fail.
    ///
    /// On some axis the cutter's box has to end where the host's begins, or begin where it
    /// ends. That is compared exactly, as the operands came: no tolerance, and not on the
    /// kernel's grid, where an overlap below half a step would read as contact. An operand
    /// that is flat on the axis has no inside there. One that is far enough away for
    /// [`Self::bounds_overlap`] is not a contact but a miss, and is recorded as that.
    ///
    /// The host has to be closed and face outwards. The kernel turns an inverted host and
    /// re-tessellates an open one, and both can matter to what follows.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn only_touches(host: &Mesh, cutter: &Mesh) -> bool {
        let (host_min, host_max) = host.bounds();
        let (cut_min, cut_max) = cutter.bounds();
        (0..3).any(|k| {
            host_min[k] < host_max[k]
                && cut_min[k] < cut_max[k]
                && (cut_min[k] >= host_max[k] || cut_max[k] <= host_min[k])
        }) && Self::bounds_overlap(host, cutter)
            && crate::exact_topology::strict_closed_mesh(host)
            && signed_volume_about(host, &volume_reference(host)) > 0.0
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn subtract_single(&self, host_mesh: &Mesh, opening_mesh: &Mesh, opening: bool) -> GroupCut {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.single_subtract_calls = c.single_subtract_calls.saturating_add(1));
        record_csg_op(0, host_mesh.triangle_count(), opening_mesh.triangle_count());
        if host_mesh.is_empty() {
            return GroupCut::Rejected(GroupReject::EmptyHost);
        }
        if opening_mesh.is_empty() {
            self.record_failure(BoolOp::Difference, BoolFailureReason::EmptyOperand);
            return GroupCut::Rejected(GroupReject::NoOverlap);
        }
        if !Self::bounds_overlap(host_mesh, opening_mesh) {
            self.record_failure(BoolOp::Difference, BoolFailureReason::NoBoundsOverlap);
            return GroupCut::Rejected(GroupReject::NoOverlap);
        }

        // Pure-Rust exact mesh-arrangement kernel, with consolidate_coplanar
        // merging per-face fragments to match Manifold's clean output.
        //
        // NB: the kernel output itself is the watertightness bar — the
        // crack-family fix lives upstream (`promote_cutter_verts_onto_host_faces`'s
        // exact-plane lift). `consolidate_coplanar` can still re-open a closed
        // cut along a µm-offset plane pair (each bucket earcuts independently,
        // breaking the shared boundary chain). The cut then stays as the
        // kernel made it (`consolidate_cut`, #14698, #14933), with the thin
        // fragments merging would have removed (`csg_quality_regression`).
        crate::kernel::budget::begin();
        let (raw, changed, conforming) =
            crate::kernel::mesh_bridge::subtract_with_change(host_mesh, opening_mesh, opening);
        // Deterministic escalation guardrail (#1109): if the exact predicate
        // cascade escalated past the per-boolean budget, the cut bailed mid-
        // arrangement. Discard the partial result (its `changed` bit too) and
        // reject, so the void router's #635 AABB box-cut fallback fires. The
        // trip point is a pure function of the snapped operands, so server
        // (native) and client (wasm) degrade the SAME element identically.
        if crate::kernel::budget::tripped() {
            if opening {
                self.note_work_refusal();
            }
            self.record_failure(
                BoolOp::Difference,
                BoolFailureReason::OperandTooLarge {
                    polys_a: host_mesh.triangle_count(),
                    polys_b: opening_mesh.triangle_count(),
                },
            );
            return GroupCut::Rejected(GroupReject::BudgetTripped);
        }
        let cutters: &[&Mesh] = if changed { std::slice::from_ref(&opening_mesh) } else { &[] };
        let batch = Pairing { host: host_mesh, cutters, live: 1 };
        let (result, closed) = match self.accept_cut(raw, opening, batch, false) {
            Ok(accepted) => accepted,
            Err(refused) => return GroupCut::Rejected(refused),
        };
        self.record_known_tear(BoolOp::Difference, &result, closed);
        if changed {
            #[cfg(feature = "opening-perf-trace")]
            crate::opening_perf_trace::record(|c| c.single_changed_results = c.single_changed_results.saturating_add(1));
            GroupCut::Cut(result)
        } else if !conforming && result.triangle_count() == host_mesh.triangle_count() {
            // A non-conforming "no change" is not proof the cutter misses the
            // host (straddling sub-triangles can be misclassified), so it is
            // not reported as a `Retessellated` miss, which callers read as
            // disjoint (#5362). A same-count re-tessellation would be
            // discarded anyway (`mesh_to_keep`), so this only keeps the #635
            // fallback armed for it, as before #5362.
            GroupCut::Rejected(GroupReject::Nonconforming)
        } else {
            #[cfg(feature = "opening-perf-trace")]
            crate::opening_perf_trace::record(|c| {
                c.single_retessellated_results = c.single_retessellated_results.saturating_add(1);
                c.single_retessellated_input_triangles = c.single_retessellated_input_triangles.saturating_add(host_mesh.triangle_count() as u64);
                c.single_retessellated_output_triangles = c.single_retessellated_output_triangles.saturating_add(result.triangle_count() as u64);
            });
            GroupCut::Retessellated(result)
        }
    }

    /// Intersect two meshes using CSG boolean operations on the pure-Rust
    /// exact kernel.
    ///
    /// Returns the intersection of two meshes (the volume where both
    /// overlap).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn intersection_mesh(&self, mesh_a: &Mesh, mesh_b: &Mesh) -> Result<Mesh> {
        record_csg_op(2, mesh_a.triangle_count(), mesh_b.triangle_count());
        if mesh_a.is_empty() || mesh_b.is_empty() {
            return Ok(Mesh::new());
        }

        // Pure-Rust exact kernel. An empty result is legitimate
        // (disjoint operands → empty intersection).
        let result = self.consolidate(crate::kernel::mesh_bridge::intersection(mesh_a, mesh_b));
        if !result.is_empty() && !self.validate_mesh(&result) {
            self.record_failure(BoolOp::Intersection, BoolFailureReason::KernelOutputInvalid);
            return Ok(Mesh::new());
        }
        if self.accept_gates_reject(BoolOp::Intersection, &result) {
            return Ok(Mesh::new());
        }
        Ok(result).inspect(|m| self.record_topology_tear(BoolOp::Intersection, m))
    }
}

#[cfg(test)]
#[path = "touching_operand_tests.rs"]
mod touching_tests;
