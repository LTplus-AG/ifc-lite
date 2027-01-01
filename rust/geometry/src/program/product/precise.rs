// SPDX-License-Identifier: MPL-2.0
//! Recover authored coordinates only for one direct face set. A mapped or
//! merged body need not have a unique source for each object-space point.
use super::{Body, Prepared, ProductControl, ProductItems, SourceHygiene};
use crate::router::transforms::{ObjectPlacement, SourcePoints};
use crate::{GeometryRouter, Result};
use ifc_lite_core::{slot, EntityDecoder, IfcType};

pub(super) fn direct_coordinates(plan: &ProductItems, router: &GeometryRouter) -> Option<u32> {
    let mut items = plan.representations.iter().flat_map(|(_, items)| items);
    let item = items.next()?;
    if items.next().is_some() {
        return None;
    }
    let coordinates = match item.ifc_type {
        IfcType::IfcPolygonalFaceSet => item.attr(slot::IfcPolygonalFaceSet::COORDINATES),
        IfcType::IfcTriangulatedFaceSet | IfcType::IfcTriangulatedIrregularNetwork => {
            item.attr(slot::IfcTriangulatedFaceSet::COORDINATES)
        }
        _ => None,
    }?
    .as_entity_ref()?;
    // A registered processor owns its own object-space coordinates.
    (router.processor_origin(&item.ifc_type) == Some(crate::router::ProcessorOrigin::Builtin))
        .then_some(coordinates)
}

impl ProductControl<'_> {
    pub(super) fn product_placement(
        &self,
        router: &GeometryRouter,
        decoder: &mut EntityDecoder,
    ) -> Result<ObjectPlacement> {
        let mut placement = router.resolve_object_placement(self.element, decoder)?;
        if let (Some(id), Body::Prepared(body)) = (self.direct_coordinates, &self.body) {
            let mesh = match body.as_ref() {
                Prepared::Merged {
                    primary,
                    hygiene: SourceHygiene::Watertight,
                    ..
                } => &primary.mesh,
                Prepared::Styled(parts, SourceHygiene::Watertight) if parts.len() == 1 => {
                    &parts.parts[0].sub.mesh
                }
                _ => return Ok(placement),
            };
            placement.source = SourcePoints::capture(mesh, router, decoder, id);
        }
        Ok(placement)
    }
}
