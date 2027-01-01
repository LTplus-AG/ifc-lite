// SPDX-License-Identifier: MPL-2.0
//! Produce an element again with shared corners if it is left open by gaps of a
//! rounding step, and take that result if it closes them (#14824).
use super::session_protocol::WorkError;
use super::*;
use ifc_lite_geometry::{closes_gaps, has_rounding_gaps, ElementPart};

/// `produce` the element on `router`; where that leaves such gaps, once more on a router
/// that shares corners. An element without them costs one look at its triangles.
pub(super) fn closing_gaps(
    decoder: &mut EntityDecoder,
    router: &GeometryRouter,
    produce: impl Fn(&mut EntityDecoder, &GeometryRouter) -> Result<StyledProduction, WorkError>,
) -> Result<StyledProduction, WorkError> {
    let first = produce(decoder, router)?;
    // An occurrence takes its shape from another element.
    if !first.occurrences.is_empty() || !has_rounding_gaps(&parts(&first)) {
        return Ok(first);
    }
    let Some(sharing) = router.sharing_corners() else { return Ok(first) };
    let second = produce(decoder, &sharing)?;
    let better = !ifc_lite_geometry::resource::is_stopped()
        && second.occurrences.is_empty()
        && failures(&second) <= failures(&first)
        && same_parts(&first, &second)
        && closes_gaps(&parts(&first), &parts(&second));
    Ok(if better { second } else { first })
}

/// How many cuts failed.
fn failures(output: &StyledProduction) -> u64 {
    let of_items = output.failed_items.items.iter().map(ifc_lite_geometry::ItemFailures::total);
    of_items.chain(output.rest.csg_failures.values().map(|records| records.len() as u64)).sum()
}

fn parts(output: &StyledProduction) -> Vec<ElementPart<'_>> {
    let meshes = output.meshes.iter().map(|m| &m.mesh);
    meshes.map(|m| ElementPart { positions: &m.positions, indices: &m.indices, origin: m.origin }).collect()
}

/// Whether the meshes stand for the same items, layers and styles, in the same order.
fn same_parts(first: &StyledProduction, second: &StyledProduction) -> bool {
    let key = |m: &ProducedMesh| (m.mesh.geometry_item_id, m.mesh.material_id, m.mesh.geometry_class, m.style);
    first.meshes.iter().map(key).eq(second.meshes.iter().map(key))
}
