// SPDX-License-Identifier: MPL-2.0

//! Placement fields shared by strict alignment validation and planar sampling.
//! Keep the authored attributes so validation can distinguish an omitted
//! direction from a malformed one while the sampler can default its heading.

use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Point3;

pub(crate) struct SegmentPlacement<'a> {
    pub(crate) dimension: usize,
    pub(crate) location: Option<u32>,
    pub(crate) ref_direction: Option<&'a AttributeValue>,
    pub(crate) axis: Option<&'a AttributeValue>,
}

impl<'a> SegmentPlacement<'a> {
    pub(crate) fn read(placement: &'a DecodedEntity) -> Option<Self> {
        let (dimension, direction, axis) = match placement.ifc_type {
            IfcType::IfcAxis2Placement2D => (2, slot::IfcAxis2Placement2D::REF_DIRECTION, None),
            IfcType::IfcAxis2Placement3D => (
                3,
                slot::IfcAxis2Placement3D::REF_DIRECTION,
                placement.attr(slot::IfcAxis2Placement3D::AXIS),
            ),
            _ => return None,
        };
        Some(Self {
            dimension,
            location: placement.ref_at(slot::IfcPlacement::LOCATION),
            ref_direction: placement.attr(direction),
            axis,
        })
    }

    /// The planar sampler reads XY heading and leaves tilt checks to validation.
    pub(super) fn origin_and_heading(
        &self,
        decoder: &mut EntityDecoder,
    ) -> Option<(Point3<f64>, f64)> {
        // The tolerant reader accepts lists from unchecked references. Use
        // the generated indices without assuming that a leaf has the right type.
        let loc = decoder.decode_by_id(self.location?).ok()?;
        let mut coords = loc
            .list_at(slot::IfcCartesianPoint::COORDINATES.index())?
            .iter();
        let origin = Point3::new(
            coords.next()?.as_float()?,
            coords
                .next()
                .and_then(AttributeValue::as_float)
                .unwrap_or(0.0),
            coords
                .next()
                .and_then(AttributeValue::as_float)
                .unwrap_or(0.0),
        );
        let direction = self
            .ref_direction
            .and_then(AttributeValue::as_entity_ref)
            .and_then(|id| decoder.decode_by_id(id).ok());
        let heading = match direction {
            Some(dir) => {
                let mut ratios = dir
                    .list_at(slot::IfcDirection::DIRECTION_RATIOS.index())?
                    .iter();
                let dx = ratios.next()?.as_float()?;
                let dy = ratios
                    .next()
                    .and_then(AttributeValue::as_float)
                    .unwrap_or(0.0);
                dy.atan2(dx)
            }
            None => 0.0,
        };
        Some((origin, heading))
    }
}
