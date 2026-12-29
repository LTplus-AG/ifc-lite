// SPDX-License-Identifier: MPL-2.0
use ifc_lite_processing::ProcessingResult;
use ifc_lite_testkit::mesh::signed_volume;

/// Signed contributions can cancel across submeshes. Take the magnitude only after summing.
pub fn volume(result: &ProcessingResult, id: u32) -> f64 {
    let mut parts = result.meshes.iter().filter(|m| m.express_id == id).peekable();
    assert!(parts.peek().is_some(), "missing #{id}");
    parts.map(|m| signed_volume(&m.positions, &m.indices)).sum::<f64>().abs()
}
