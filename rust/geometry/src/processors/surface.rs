// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! SurfaceOfLinearExtrusion processor - surface sweep geometry.

use crate::{Mesh, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::Matrix4;

use crate::placement::Axis2Placement;
use crate::router::GeometryProcessor;

#[path = "surface_plan.rs"]
pub(crate) mod plan;

/// SurfaceOfLinearExtrusion processor
/// Handles IfcSurfaceOfLinearExtrusion - surface created by sweeping a curve along a direction
pub struct SurfaceOfLinearExtrusionProcessor;

#[path = "curve_walk.rs"]
mod curve_walk;
mod profile_curve;
#[cfg(test)]
use crate::Point2;
#[cfg(test)]
use curve_walk::{CurveWalk, MAX_CURVE_NODES};

impl SurfaceOfLinearExtrusionProcessor {
    pub fn new() -> Self {
        Self
    }

    pub(crate) fn lower(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc_file_units: Option<(f64, f64, f64)>,
    ) -> Result<plan::LinearExtrusionSurfacePlan> {
        plan::lower(entity, decoder, quality, rtc_file_units)
    }
}

impl GeometryProcessor for SurfaceOfLinearExtrusionProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        Some(self.lower(entity, decoder, quality, rtc_file_units).map(|plan| crate::program::OwnedConstructor::new(Constructor::LinearExtrusionSurface(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
    ) -> Result<Mesh> {
        Self::process_rebased(entity, decoder, quality, None)
    }

    /// Rebase by `rtc_file_units` in f64, after Position and before the f32
    /// narrowing, as every raw-coordinate processor does (#7688, the RTC half
    /// of #7678 PROC-S23).
    fn process_in_rtc_frame(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
        rtc_file_units: (f64, f64, f64),
    ) -> Option<Result<Mesh>> {
        Some(Self::process_rebased(entity, decoder, quality, Some(rtc_file_units)))
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcSurfaceOfLinearExtrusion]
    }
}

impl SurfaceOfLinearExtrusionProcessor {
    /// The first swept vertex (file units, the item's own frame): Position
    /// applied to the first curve point. The router's raw-coordinate RTC
    /// probe reads it, so a national-grid surface is rebased before narrowing.
    /// Any IfcSweptSurface: a revolution's generator lies on it at angle 0.
    pub(crate) fn first_vertex(
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let curve_id = entity.get(slot::IfcSweptSurface::SWEPT_CURVE.index())?.as_entity_ref()?;
        let position = Self::position_transform(entity, decoder).ok()?;
        let first = *Self::get_profile_curve_points(curve_id, decoder).ok()?.first()?;
        let p = position.transform_point(&Point3::new(first.x, first.y, 0.0));
        Some((p.x, p.y, p.z))
    }

    fn position_transform(
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Matrix4<f64>> {
        match entity
            .get(slot::IfcSweptSurface::POSITION.index())
            .and_then(|attr| attr.as_entity_ref()) {
            Some(pos_id) => Ok(Axis2Placement::read_id(pos_id, decoder)?.matrix()),
            None => Ok(Matrix4::identity()),
        }
    }

    fn process_rebased(
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc_file_units: Option<(f64, f64, f64)>,
    ) -> Result<Mesh> {
        Ok(Self::new().lower(entity, decoder, quality, rtc_file_units)?.evaluate())
    }
}

impl Default for SurfaceOfLinearExtrusionProcessor {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
#[path = "surface_cycle_tests.rs"]
mod surface_cycle_tests;
