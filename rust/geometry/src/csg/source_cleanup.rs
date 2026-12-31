// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether an unmerged boolean cut stays closed through the source cleanup
//! that follows the scaling to metres (#8051, #14933).

use super::ClippingProcessor;
use crate::mesh::Mesh;
use crate::mesh_check::{ClosureVerdict, Degenerate, EdgeLedger, VertexKey, MAX_UNMATCHED};

impl ClippingProcessor {
    /// The raw operand can feed another subtraction, so require one use
    /// each way at exact corners. Signed closure alone cancels four uses.
    pub(super) fn stays_closed(&self, cut: &Mesh, merged: &Mesh) -> bool {
        let exact = |mesh: &Mesh| {
            EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject)
        };
        let edges = exact(cut);
        if edges.is_empty() || !edges.strictly_paired() {
            return false;
        }

        // Scale to metres before checking slivers and emit closure; cleanup runs only when needed.
        let physical = |mesh: &Mesh| {
            let mut scaled = mesh.clone();
            crate::router::processing::scale_positions(&mut scaled, self.length_unit_scale);
            if scaled.needs_degenerate_cleanup() {
                scaled.clean_degenerate_exact_indexed();
            }
            scaled
        };
        let cleaned = physical(cut);
        if !ClosureVerdict::for_mesh(&cleaned).closed_enough_to_emit() {
            return false;
        }
        let after = exact(&cleaned);
        if after.rejected() || after.is_empty() || !after.each_direction_once() {
            return false;
        }
        // A flush arc can lose sub-grid slivers to cleanup. Apply the
        // hairline budget even to seams hidden by welding, and never add
        // unmatched uses compared with the result we would have emitted.
        let open = after.unbalanced().count();
        if open == 0 {
            // Dropping an entire disconnected shell leaves no open edges.
            return cleaned.indices.len() == cut.indices.len();
        }
        if open > MAX_UNMATCHED {
            return false;
        }
        // Certify isolated slivers, not two close loops left by losing
        // a whole band. On a paired source, each deleted triangle exposes
        // at most three edges. Equality proves that no two deleted faces
        // shared an edge. This argument needs the actual scaled keys and
        // deletion alone (no triangles introduced by a seam repair).
        if cut.indices.len().checked_sub(cleaned.indices.len()) != Some(open) {
            return false;
        }
        let mut source = cut.indices.chunks_exact(3);
        if !cleaned.indices.chunks_exact(3).all(|kept| source.any(|tri| tri == kept)) {
            return false;
        }
        if self.length_unit_scale != 1.0 && !EdgeLedger::build_raw(
            &cleaned.positions, &cut.indices, VertexKey::BitsZeroFolded, Degenerate::Reject,
        ).strictly_paired() {
            return false;
        }
        let baseline = exact(&physical(merged));
        !baseline.rejected() && open as i64 <= baseline.unbalanced().map(|(_, _, n)| n).sum()
    }
}
