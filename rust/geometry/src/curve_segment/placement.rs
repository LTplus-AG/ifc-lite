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

    /// The planar sampler uses the horizontal heading. The first coordinate and
    /// ratio must be numbers, missing later ones read as 0, and an omitted or
    /// unresolvable reference direction means +X. The leaf records are read by
    /// index because a sloppy file may point these references at any type.
    /// This deliberately departs from the canonical-leaf rule in rust/AGENTS.md
    /// (no component defaults) to keep main's sampling of sloppy exporter
    /// files; making it strict needs its own change with real-model evidence.
    pub(super) fn origin_and_heading(
        &self,
        decoder: &mut EntityDecoder,
    ) -> Option<(Point3<f64>, f64)> {
        let location = decoder.decode_by_id(self.location()?).ok()?;
        let c = location.list_at(slot::IfcCartesianPoint::COORDINATES.index())?;
        let origin = Point3::new(
            c.first()?.as_float()?,
            number_or_zero(c, 1),
            number_or_zero(c, 2),
        );
        let direction = self
            .placement
            .ref_at(self.direction_slot)
            .and_then(|id| decoder.decode_by_id(id).ok());
        let heading = match direction {
            Some(direction) => {
                let r = direction.list_at(slot::IfcDirection::DIRECTION_RATIOS.index())?;
                number_or_zero(r, 1).atan2(r.first()?.as_float()?)
            }
            None => 0.0,
        };
        Some((origin, heading))
    }
}

fn number_or_zero(values: &[AttributeValue], i: usize) -> f64 {
    values.get(i).and_then(AttributeValue::as_float).unwrap_or(0.0)
}
