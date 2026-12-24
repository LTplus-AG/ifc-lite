// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The routers of a reader that goes through a whole file with one decoder,
//! when the file's projects differ in their units (#14634).

use ifc_lite_core::{EntityDecoder, ProjectUnitMap};

use super::GeometryRouter;

/// One router per pair of units in the file, and the one decoder kept in the
/// units of the element being read. Without a [`ProjectUnitMap`], as for every
/// ordinary file, it hands out the first router and leaves the decoder alone.
pub struct ProjectRouters<'r> {
    first: &'r GeometryRouter,
    units: Option<&'r ProjectUnitMap>,
    /// Parallel to [`ProjectUnitMap::groups`], built when an element needs it:
    /// a file may hold many more units than the reader meets.
    others: Vec<Option<GeometryRouter>>,
    /// The scales the decoder came with.
    own: (f64, f64),
    entered: Option<usize>,
}

impl<'r> ProjectRouters<'r> {
    /// `first` and `decoder` hold the units of the file's first project.
    pub fn new(first: &'r GeometryRouter, units: Option<&'r ProjectUnitMap>, decoder: &mut EntityDecoder) -> Self {
        let own = units.map_or((1.0, 1.0), |_| (decoder.length_unit_scale(), decoder.plane_angle_to_radians()));
        let others = units.map_or(0, |units| units.groups().len());
        Self { first, units, others: std::iter::repeat_with(|| None).take(others).collect(), own, entered: None }
    }

    /// The router to read element `id` with, and `decoder` set to the same
    /// units. The router refuses when the element's length unit does.
    pub fn enter(&mut self, id: u32, decoder: &mut EntityDecoder) -> &GeometryRouter {
        self.switch(self.units.and_then(|units| units.group_of(id)), decoder);
        self.current()
    }

    /// The router of the element entered last.
    pub fn current(&self) -> &GeometryRouter {
        self.entered.and_then(|group| self.others[group].as_ref()).unwrap_or(self.first)
    }

    /// The unit group of the element entered last, as
    /// [`ProjectUnitMap::group_of`] gives it.
    pub fn group(&self) -> Option<usize> {
        self.entered
    }

    /// Hand `decoder` back with the scales it came with.
    pub fn leave(&mut self, decoder: &mut EntityDecoder) {
        self.switch(None, decoder);
    }

    /// Seeding drops what the decoder derived in the other units, so it is done
    /// only where the units change.
    fn switch(&mut self, group: Option<usize>, decoder: &mut EntityDecoder) {
        if group == self.entered {
            return;
        }
        match self.units.zip(group) {
            Some((units, group)) => {
                let scales = &units.groups()[group];
                scales.seed(decoder);
                self.others[group].get_or_insert_with(|| GeometryRouter::for_units(scales));
            }
            None => decoder.seed_unit_scales(self.own.0, self.own.1),
        }
        self.entered = group;
    }
}
