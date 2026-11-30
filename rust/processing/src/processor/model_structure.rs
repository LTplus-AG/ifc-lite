// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `Features::model_structure`: the building storeys and material
//! associations of one pass, read from its own scan and index.
//!
//! [`ModelStructure`] travels through
//! [`ProcessingSink::on_model_structure`](super::ProcessingSink::on_model_structure)
//! rather than on [`ProcessingResult`](super::ProcessingResult): the result is
//! a struct callers can build literally, so a new field on it is a Rust major.

use super::entity_index::ProcessingIndex;
use crate::data_model::{extract_materials_from_spans, MaterialAssociation};
use crate::prepass::UnitScales;
use ifc_lite_core::slot::IfcBuildingStorey as Slots;
use ifc_lite_core::{optional_text, DecodedEntity, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;

/// What [`Features::model_structure`](super::Features::model_structure) adds
/// to a pass.
#[non_exhaustive]
#[derive(Debug, Clone, Default)]
pub struct ModelStructure {
    /// Every `IfcBuildingStorey` record that decodes, in file order.
    pub storeys: Vec<BuildingStorey>,
    /// `IfcRelAssociatesMaterial`, one row per related element per material,
    /// layer, constituent or profile: the rows of
    /// [`DataModel::materials`](crate::data_model::DataModel::materials).
    /// Material layer sets are the rows whose `kind` is `"IfcMaterialLayerSet"`.
    /// Layer thickness is in metres at the pass's one length unit; a federated
    /// file whose projects declare different length units differs from the
    /// data model, which resolves a unit per project.
    pub materials: Vec<MaterialAssociation>,
    /// Set when the material rows passed their size budget (elements x
    /// layers, see `DataModel::refused`); `materials` is then empty.
    pub materials_refused: Option<String>,
}

/// One `IfcBuildingStorey`.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq)]
pub struct BuildingStorey {
    /// Express id of the storey.
    pub express_id: u32,
    /// `GlobalId`.
    pub global_id: Option<String>,
    /// `Name`, trimmed; `None` when absent or blank.
    pub name: Option<String>,
    /// `Elevation` in metres, as authored. `None` when the file leaves it
    /// unset. Under a refused length unit
    /// ([`ModelMetadata::length_unit_refused`](crate::ModelMetadata::length_unit_refused))
    /// it carries the data path's value, as the data model and the material
    /// thicknesses do; [`extract_elevation_if_storey`](crate::data_model::extract_elevation_if_storey)
    /// is the data model's reading, which then falls back to the placement.
    pub elevation: Option<f64>,
    /// Z of the storey's resolved `ObjectPlacement` origin, in metres, in
    /// the frame of [`ProcessingResult::site_transform`](super::ProcessingResult::site_transform):
    /// the file's world coordinates, before any origin shift of the meshes.
    /// `None` when the storey has no placement, it does not resolve, or the
    /// length unit is refused.
    pub placement_z: Option<f64>,
}

/// Build the structure. Records are read on a fresh decoder over the pass's
/// index, with the data path's lossless reals, dropped afterwards; the
/// placements resolve through the pass's `router` and `decoder`, as the
/// site and building placements do.
pub(super) fn collect(
    content: &[u8],
    index: &ProcessingIndex,
    storey_spans: &[(u32, usize, usize)],
    material_spans: &[(u32, usize, usize)],
    decoder: &mut EntityDecoder<'_>,
    router: &GeometryRouter,
    units: &UnitScales,
) -> ModelStructure {
    let mut data = index.decoder(content);
    let storeys = storey_spans
        .iter()
        // A storey a later record of the same id shadows (#7682) is not the
        // record the id names, nor one the data model reports. Starts only:
        // two records cannot share one, and an injected index may end a span
        // differently.
        .filter(|&&(id, start, _)| index.span(id).is_some_and(|(at, _)| at == start))
        .filter_map(|&(_, start, end)| {
            // At its own bytes, never through the id cache, as in
            // `material_rows::association_rows`.
            let entity = data.decode_at_uncached(start, end).ok()?;
            // An absent ObjectPlacement would resolve to the identity; that
            // is no placement, not one at Z = 0. Column-major: Z is element 14.
            let placement_z = entity
                .get_ref(Slots::OBJECT_PLACEMENT.index())
                .and_then(|_| router.resolve_scaled_placement(&entity, decoder).ok())
                .map(|matrix| matrix[14]);
            Some(storey(&entity, units.length_unit_scale, placement_z))
        })
        .collect();
    let (materials, materials_refused) =
        match extract_materials_from_spans(material_spans, content.len(), &mut data, units.length_unit_scale) {
            Ok(rows) => (rows, None),
            Err(reason) => (Vec::new(), Some(reason)),
        };
    ModelStructure { storeys, materials, materials_refused }
}

fn storey(entity: &DecodedEntity, length_unit_scale: f64, placement_z: Option<f64>) -> BuildingStorey {
    let text = |index| optional_text(entity.get_string(index)).map(str::to_owned);
    BuildingStorey {
        express_id: entity.id,
        global_id: text(Slots::GLOBAL_ID.index()),
        name: text(Slots::NAME.index()),
        elevation: entity.get_float(Slots::ELEVATION.index()).map(|raw| raw * length_unit_scale),
        placement_z,
    }
}
