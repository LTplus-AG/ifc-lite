// SPDX-License-Identifier: MPL-2.0

//! Placement fields shared by strict alignment validation and planar sampling.
//! Keep the authored attributes so validation can distinguish an omitted
//! direction from a malformed one while the sampler can default its heading.

use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Point3;

pub(crate) struct SegmentPlacement<'a> {
    pub(crate) dimension: usize,
    placement: &'a DecodedEntity,
    direction_slot: usize,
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
            placement,
            direction_slot: direction.index(),
            axis,
        })
    }

    pub(crate) fn location(&self) -> Option<u32> {
        self.placement.ref_at(slot::IfcPlacement::LOCATION.index())
    }

    pub(crate) fn ref_direction(&self) -> Option<&'a AttributeValue> {
        self.placement.attr(self.direction_slot)
    }

    /// The planar sampler uses the horizontal heading. An omitted reference
    /// direction means +X. An invalid leaf invalidates the entire placement.
    pub(super) fn origin_and_heading(
        &self,
        decoder: &mut EntityDecoder,
    ) -> Option<(Point3<f64>, f64)> {
        let origin = decoder
            .point3_at(self.placement, slot::IfcPlacement::LOCATION.index())
            .ok()??;
        let heading = match decoder
            .direction3_at(self.placement, self.direction_slot)
            .ok()?
        {
            Some([dx, dy, _]) => dy.atan2(dx),
            None => 0.0,
        };
        Some((Point3::from(origin), heading))
    }
}
