// SPDX-License-Identifier: MPL-2.0
//! The decoder and router of each product, in the units of its own project.
//!
//! An ordinary file has one pair of them. A file whose projects differ in their
//! units has one more per other pair of units (#14634). Both keep what they
//! resolved in metres, so products of two units never share one.
use super::*;
use ifc_lite_core::{ProjectUnitMap, SourceBundle, UnitScales};
use ifc_lite_geometry::MaterialLayerIndex;

pub(super) type Lane<'s> = (EntityDecoder<'s>, GeometryRouter);

pub(super) struct UnitLanes<'s> {
    source: &'s Arc<SourceBundle>,
    layers: Arc<MaterialLayerIndex>,
    /// The first project's units, and those of every product without a group.
    first: Lane<'s>,
    units: Option<ProjectUnitMap>,
    /// Parallel to [`ProjectUnitMap::groups`], built when a product needs it.
    others: Vec<Option<Lane<'s>>>,
}

impl<'s> UnitLanes<'s> {
    /// `decoder` is a strict one of `source`; `projects` are the file's in file order.
    pub(super) fn new(source: &'s Arc<SourceBundle>, projects: &[u32], mut decoder: EntityDecoder<'s>) -> Self {
        let units = ProjectUnitMap::resolve(source.bytes(), projects, &mut decoder);
        let mut router = GeometryRouter::with_units(source.bytes(), &mut decoder);
        let layers = Arc::new(MaterialLayerIndex::from_content(source.bytes(), &mut decoder));
        router.set_material_layer_index(Arc::clone(&layers));
        let groups = units.as_ref().map_or(0, |units| units.groups().len());
        let others = std::iter::repeat_with(|| None).take(groups).collect();
        Self { source, layers, first: (decoder, router), units, others }
    }

    /// What `product` is read with.
    pub(super) fn of(&mut self, product: u32) -> &mut Lane<'s> {
        let Some((units, group)) = self.units.as_ref().and_then(|units| Some((units, units.group_of(product)?))) else {
            return &mut self.first;
        };
        self.others[group].get_or_insert_with(|| lane(self.source, &units.groups()[group], &self.layers))
    }
}

fn lane<'s>(source: &'s Arc<SourceBundle>, units: &UnitScales, layers: &Arc<MaterialLayerIndex>) -> Lane<'s> {
    let mut router = GeometryRouter::for_units(units);
    router.set_material_layer_index(Arc::clone(layers));
    (source.decoder_in_units(units).with_strict_reals(), router)
}

#[cfg(test)]
#[path = "unit_lanes_tests.rs"]
mod tests;
