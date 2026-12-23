// SPDX-License-Identifier: MPL-2.0

//! Strict sweep reads for the re-extrusion probe: any unreadable value
//! defers to the exact kernel. The direction-only probe also reports resource
//! stops and tolerates a bad position, so it keeps its own decoder policy.

use crate::placement::Axis2Placement;
use crate::Vector3;
use ifc_lite_core::{slot::IfcExtrudedAreaSolid, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

/// A missing optional placement is identity. An unreadable explicit frame
/// must send the opening to the exact kernel.
pub(super) fn position(solid: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<Matrix4<f64>> {
    match solid.attr(IfcExtrudedAreaSolid::POSITION) {
        Some(attr) if !attr.is_null() => {
            let placement = decoder.resolve_ref(attr).ok()??;
            Some(Axis2Placement::read_3d(&placement, decoder).ok()?.matrix())
        }
        _ => Some(Matrix4::identity()),
    }
}

pub(super) fn direction(
    solid: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<Vector3<f64>> {
    let attr = solid.attr(IfcExtrudedAreaSolid::EXTRUDED_DIRECTION)?;
    let direction = decoder.resolve_ref(attr).ok()??;
    EntityDecoder::direction3_of(&direction).map(Vector3::from)
}
