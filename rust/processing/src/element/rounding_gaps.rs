// SPDX-License-Identifier: MPL-2.0
//! Close the gaps of a finished element whose faces store one corner twice (#14824).
use super::*;
use ifc_lite_geometry::{join_rounding_gaps, ElementPart};

pub(super) fn close(mut output: StyledProduction) -> StyledProduction {
    // With an occurrence, a part of the element is stored with another one.
    if !output.occurrences.is_empty() {
        return output;
    }
    let parts: Vec<_> = (output.meshes.iter().map(|m| &m.mesh))
        .map(|m| ElementPart { positions: &m.positions, indices: &m.indices, origin: m.origin })
        .collect();
    if let Some(joined) = join_rounding_gaps(&parts) {
        for (part, (positions, indices)) in output.meshes.iter_mut().zip(joined) {
            (part.mesh.positions, part.mesh.indices) = (positions, indices);
        }
    }
    output
}
