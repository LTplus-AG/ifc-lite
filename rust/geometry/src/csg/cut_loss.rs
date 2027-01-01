// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What merging the coplanar faces of a cut can cost it: a thin strip
//! (#14763), or a seam that only looks closed on the 0.1 mm grid (#15111).

use super::ClippingProcessor;
use crate::mesh::Mesh;

impl ClippingProcessor {
    /// A dropped sub-200 µm strip can pass the hairline tolerance while still
    /// losing measurable surface area or enclosed volume (#14763). A collinear
    /// T-junction preserves both, so only real geometry loss escalates.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn hairline_loses_geometry(raw: &Mesh, merged: &Mesh) -> bool {
        use crate::mesh_check::{signed_volume_about, surface_area, volume_reference};

        const MAX_RELATIVE_DRIFT: f64 = 1.0e-5;
        let Some(raw_area) = surface_area(raw) else { return false; };
        let Some(merged_area) = surface_area(merged) else { return true; };
        if raw_area > 0.0 && (merged_area - raw_area).abs() > MAX_RELATIVE_DRIFT * raw_area {
            return true;
        }
        let origin = volume_reference(raw);
        let raw_vol = signed_volume_about(raw, &origin);
        let merged_vol = signed_volume_about(merged, &origin);
        !raw_vol.is_finite()
            || !merged_vol.is_finite()
            || (merged_vol - raw_vol).abs() > MAX_RELATIVE_DRIFT * raw_vol.abs()
    }

    /// A merged seam can balance at 0.1 mm yet split again on the next
    /// kernel snap. Require an actual imbalance even after folding signed
    /// zero, then certify the raw triangles and their bit-exact seams.
    pub(super) fn opens_shell(raw: &Mesh, merged: &Mesh) -> bool {
        use crate::mesh_check::{directed_closed_exact, Degenerate, EdgeLedger, VertexKey};

        let torn = {
            let edges = EdgeLedger::build(merged, VertexKey::BitsZeroFolded, Degenerate::Reject);
            !edges.rejected() && !edges.directed_closed()
        };
        torn && crate::exact_topology::strict_closed_mesh(raw) && directed_closed_exact(raw)
    }
}
