// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Mapped sources of a file whose projects differ in units (#14634).
//!
//! A source mesh has the length and plane-angle unit it was read in baked in, and
//! a [`SharedMappedItemCache`] is keyed by the map's id alone. So every unit class
//! has a cache of its own, and a router reads and fills the one of its product's
//! project. An occurrence's `rep_identity` names the class as well as the map.
//!
//! **Register the classes once, before any job starts.** A class's number is its
//! place in the list, never the order in which parallel jobs meet it, so the
//! identities are the same in every run. A file with one set of units needs none
//! of this: a plain shared cache is class 0, whose identities are the bare ids.

use super::{GeometryRouter, SharedMappedItemCache};
use crate::{Error, Result};
use ifc_lite_core::project_units::UnitScales;
use ifc_lite_core::EntityDecoder;

/// Where the class starts in a `rep_identity`: past the map id's 32 bits and the
/// bits next to it that finalize may use, and below the tag of a direct solid.
const CLASS_SHIFT: u32 = 96;

/// The shared source cache of one unit class. Clones share the cache.
#[derive(Debug, Clone)]
pub struct MappedSourceClass {
    number: u32,
    length: u64,
    angle: u64,
    cache: SharedMappedItemCache,
}

impl MappedSourceClass {
    /// One empty cache per set of scales, in the order given: that of
    /// [`ifc_lite_core::ProjectScopes::classes`], whose `class_of` is then an index
    /// into the result. Without any scales, one class in metres and radians.
    pub fn register(classes: &[UnitScales]) -> Vec<Self> {
        let default = [UnitScales::default()];
        let classes = if classes.is_empty() { default.as_slice() } else { classes };
        (0..).zip(classes).map(|(number, units)| Self {
            number,
            length: units.geometry_length_scale().to_bits(),
            angle: units.plane_angle_to_radians.to_bits(),
            cache: GeometryRouter::new_mapped_item_cache(),
        }).collect()
    }

    /// The sources meshed in this class, by `IfcRepresentationMap` id.
    pub fn cache(&self) -> &SharedMappedItemCache {
        &self.cache
    }
}

impl GeometryRouter {
    /// Share mapped sources within one unit class, in place of
    /// [`Self::enable_shared_mapped_item_cache`]. The router's length scale and
    /// both scales seeded on every decoder must be those of the class: the router
    /// scales the mesh, but curves are sampled by the decoder's length. A mapped item
    /// read in other units, or through an unseeded decoder, is an error: its mesh
    /// would be served to products it is wrong for.
    pub fn enable_mapped_source_class(&mut self, class: &MappedSourceClass) {
        self.enable_shared_mapped_item_cache(class.cache.clone());
        self.mapped_source_class = Some(class.clone());
    }

    /// Check a mapped item's units before its source is looked up. Without a class
    /// the router's own cache drops what it holds when the seeded angle changes; an
    /// unseeded decoder, whose angle is not known here, never shares with a seeded one.
    pub(super) fn admit_mapped_units(&self, decoder: &EntityDecoder) -> Result<()> {
        let angle = decoder.seeded_plane_angle().map(f64::to_bits);
        let Some(class) = &self.mapped_source_class else {
            if self.mapped_item_angle.replace(angle) != angle {
                self.mapped_item_cache.borrow_mut().clear();
            }
            return Ok(());
        };
        // Only a seeded decoder has an angle here, and then the cached length is the seeded one.
        let length = angle.and(decoder.cached_unit_scales()).map(|(length, _)| length.to_bits());
        let same_length = self.unit_scale().to_bits() == class.length && length == Some(class.length);
        if same_length && angle == Some(class.angle) {
            return Ok(());
        }
        Err(Error::geometry(format!("mapped item read in other units than unit class {}", class.number)))
    }

    /// Whether mapped sources are read in the file's first units.
    pub(super) fn in_first_mapped_class(&self) -> bool {
        self.mapped_source_class.as_ref().is_none_or(|class| class.number == 0)
    }

    /// The identity shared by the occurrences of one map in one unit class.
    pub(super) fn mapped_rep_identity(&self, source_id: u32) -> u128 {
        let class = self.mapped_source_class.as_ref().map_or(0, |class| class.number);
        (u128::from(class) << CLASS_SHIFT) | u128::from(source_id)
    }
}

#[cfg(test)]
#[path = "mapped_source_class_tests.rs"]
mod tests;
