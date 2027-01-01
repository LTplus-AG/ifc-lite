// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reads each placement that can decide the mesh frame in the units of its
//! own `IfcProject` (#14634, #13918). One home for the native pipeline, the
//! browser pre-passes and the overlays, so all three pick the same offset.
//! [`with_project_routers`] gives the same routers to the readers that place
//! elements without meshing them: drawing profiles, data rows and exports.

use crate::project_units::ProjectUnitPlan;
use ifc_lite_core::{EntityDecoder, RtcVerdict, UnitScales};
use ifc_lite_geometry::{GeometryRouter, RouterConfig};
use std::cell::Cell;

/// An auxiliary router at the geometry scale, refused with the length unit, so
/// no site or building placement it resolves reads file units as metres (#7678).
pub(crate) fn unit_router(units: &UnitScales) -> GeometryRouter {
    let mut router = GeometryRouter::from_config(RouterConfig {
        unit_scale: units.geometry_length_scale(),
        ..Default::default()
    });
    if units.length_unit_refused.is_some() {
        router.refuse_length_unit();
    }
    router
}

/// The offset of the whole file `content`, `router` being that of class 0 and
/// `decoder` seeded to match. A uniform plan runs the one-scale detector.
pub(crate) fn detect_rtc_offset_for_file(
    units: &ProjectUnitPlan,
    router: &GeometryRouter,
    content: &[u8],
    decoder: &mut EntityDecoder<'_>,
) -> Option<RtcVerdict> {
    if units.is_uniform() {
        return router.detect_rtc_offset_for_file(content, decoder);
    }
    let routers = UnitRouters::new(units, router);
    let spans = &mut GeometryRouter::file_geometry_spans(content);
    let detected = routers.detect_rtc_offset(content, spans, decoder);
    routers.finish(decoder);
    detected
}

/// Run `read` with the routers of the projects in `content`. A file with one
/// set of units gets one router and no ownership scan. `decoder` is given back
/// with the scales of the first project.
#[doc(hidden)]
pub fn with_project_routers<'c, R>(
    content: &[u8],
    decoder: &mut EntityDecoder<'c>,
    read: impl FnOnce(&UnitRouters<'_>, &mut EntityDecoder<'c>) -> R,
) -> R {
    let first_scales = crate::prepass::resolve_unit_scales(content, None, decoder);
    let units = ProjectUnitPlan::from_decoder(content, &first_scales, decoder);
    let first = unit_router(&first_scales);
    let routers = UnitRouters::new(&units, &first);
    let result = read(&routers, decoder);
    routers.finish(decoder);
    result
}

/// One auxiliary router per unit class. A uniform plan builds none beyond the
/// caller's own and never re-seeds the decoder.
#[doc(hidden)]
pub struct UnitRouters<'a> {
    units: &'a ProjectUnitPlan,
    first: &'a GeometryRouter,
    /// Routers of classes `1..`, in class order.
    later: Vec<GeometryRouter>,
    /// The class whose scales the decoder holds. The unit phase seeds class 0.
    seeded: Cell<usize>,
}

impl<'a> UnitRouters<'a> {
    /// `first` is the router of class 0.
    pub(crate) fn new(units: &'a ProjectUnitPlan, first: &'a GeometryRouter) -> Self {
        // Not drained: they mesh nothing, like the auxiliary router itself.
        let later = (1..units.class_count())
            .map(|class| unit_router(units.scales_for_class(class)))
            .collect();
        Self {
            units,
            first,
            later,
            seeded: Cell::new(0),
        }
    }

    pub fn units(&self) -> &ProjectUnitPlan {
        self.units
    }

    /// The router of class 0.
    pub(crate) fn first(&self) -> &GeometryRouter {
        self.first
    }

    /// The router of the project that owns `entity_id`, with `decoder` seeded
    /// to match. `None` when that project's length unit is refused: its
    /// numbers are no evidence of a position in metres.
    pub fn of(
        &self,
        entity_id: u32,
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<&GeometryRouter> {
        let class = self.units.class_for(entity_id);
        let router = if class == 0 {
            self.first
        } else {
            &self.later[class - 1]
        };
        if router.length_unit_refused() {
            return None;
        }
        self.seed(class, decoder);
        Some(router)
    }

    /// The offset of a file whose projects use different units. `spans` are
    /// its geometry records `(id, start, end)` in file order; each is read in
    /// the units of its own project, and refused projects give no sample.
    #[inline(never)]
    pub(crate) fn detect_rtc_offset(
        &self,
        content: &[u8],
        spans: &mut dyn Iterator<Item = (u32, usize, usize)>,
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<RtcVerdict> {
        let sampled =
            GeometryRouter::detect_rtc_offset_by_project(spans, decoder, &mut |id, decoder| {
                self.of(id, decoder)
            });
        // The bounds fallback reads raw points, which name no project: it can
        // only answer when one scale holds for all of them.
        sampled.or_else(|| {
            let scale = self.units.shared_length_scale()?;
            ifc_lite_core::scan_placement_bounds(content, scale).rtc_offset(scale)
        })
    }

    /// Give `decoder` back the scales of class 0, which later phases expect.
    pub(crate) fn finish(self, decoder: &mut EntityDecoder<'_>) {
        self.seed(0, decoder);
    }

    /// Seeding new scales drops the decoder's placement cache, so only a
    /// change of class does it.
    fn seed(&self, class: usize, decoder: &mut EntityDecoder<'_>) {
        if self.seeded.replace(class) != class {
            let scales = self.units.scales_for_class(class);
            decoder.seed_unit_scales(
                scales.geometry_length_scale(),
                scales.plane_angle_to_radians,
            );
        }
    }
}
