// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reads each placement that can decide the mesh frame in the units of its
//! own `IfcProject` (#14634, #13918).

use super::diagnostics::unit_router;
use crate::project_units::ProjectUnitPlan;
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;
use std::cell::Cell;

/// One auxiliary router per unit class. A uniform plan builds none beyond the
/// caller's own and never re-seeds the decoder.
pub(super) struct UnitRouters<'a> {
    units: &'a ProjectUnitPlan,
    first: &'a GeometryRouter,
    /// Routers of classes `1..`, in class order.
    later: Vec<GeometryRouter>,
    /// The class whose scales the decoder holds. The unit phase seeds class 0.
    seeded: Cell<usize>,
}

impl<'a> UnitRouters<'a> {
    /// `first` is the router of class 0.
    pub(super) fn new(units: &'a ProjectUnitPlan, first: &'a GeometryRouter) -> Self {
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

    pub(super) fn units(&self) -> &ProjectUnitPlan {
        self.units
    }

    /// The router of class 0.
    pub(super) fn first(&self) -> &GeometryRouter {
        self.first
    }

    /// The router of the project that owns `entity_id`, with `decoder` seeded
    /// to match. `None` when that project's length unit is refused: its
    /// numbers are no evidence of a position in metres.
    pub(super) fn of(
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

    /// Give `decoder` back the scales of class 0, which later phases expect.
    pub(super) fn finish(self, decoder: &mut EntityDecoder<'_>) {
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
