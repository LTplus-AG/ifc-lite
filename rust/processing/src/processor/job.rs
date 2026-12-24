// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One geometry job and the metadata phase that fills it in.
//!
//! The scan schedules an [`EntityJob`] per product with only its type default
//! colour. Before a chunk is meshed, [`EntityJob::set_identity`] reads the
//! GlobalId, Name and `IfcProductDefinitionShape` reference, and
//! [`AppearanceResolver::resolve`] turns that reference into the element colour
//! and presentation layer. The native pass runs the first step on all threads,
//! together with reading the records the second one walks, runs the second
//! serially, and lends the same records to the worker that meshes the product
//! (`read_ahead`). The wasm32 build runs both steps serially.
//! Each step has one body, whichever scheduler calls it.

use crate::style::GeometryStyleInfo;
use ifc_lite_core::{slot, DecodedEntity, IfcType};
use rustc_hash::FxHashMap;

use super::color_layer::{
    resolve_element_style_for_product_definition_shape,
    resolve_presentation_layer_for_product_definition_shape,
};

/// Job for processing a single entity.
pub(super) struct EntityJob {
    pub(super) id: u32,
    pub(super) ifc_type: IfcType,
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) product_definition_shape_id: Option<u32>,
    pub(super) element_color: [f32; 4],
    /// Where `element_color` came from, decided with it (#10698).
    pub(super) element_style: crate::element::StyleSource,
    /// What the element step stamps on every mesh, lent to it as it is.
    pub(super) metadata: crate::element::ElementMeshMetadata,
    /// Set for synthetic type-only-geometry jobs (#957): the `IfcRepresentationMap`
    /// id to render directly (baking its MappingOrigin) instead of walking the
    /// element's `IfcProductDefinitionShape`. `None` for ordinary product jobs.
    pub(super) representation_map_id: Option<u32>,
    /// The records of this product the metadata step read, until it is meshed.
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) records: read_ahead::JobRecords,
}

impl EntityJob {
    /// Whether the identity step still has to run for this job.
    pub(super) fn needs_identity(&self) -> bool {
        self.metadata.global_id.is_none()
            && self.metadata.name.is_none()
            && self.product_definition_shape_id.is_none()
    }

    /// Identity step: GlobalId, Name and the `IfcProductDefinitionShape` reference
    /// of the decoded product record.
    pub(super) fn set_identity(&mut self, entity: &DecodedEntity) {
        self.metadata.global_id = normalize_optional_string(entity.get_string(slot::IfcProduct::GLOBAL_ID.index()));
        self.metadata.name = normalize_optional_string(entity.get_string(slot::IfcProduct::NAME.index()));
        self.product_definition_shape_id = entity.get_ref(slot::IfcProduct::REPRESENTATION.index());
    }
}

pub(super) fn normalize_optional_string(raw: Option<&str>) -> Option<String> {
    ifc_lite_core::optional_text(raw).map(str::to_owned)
}

/// Scheduling weight for `fast_first_batch`: cheap, high-yield classes first.
pub(super) fn geometry_priority_score(ifc_type: &IfcType) -> u8 {
    match ifc_type {
        IfcType::IfcWall | IfcType::IfcWallStandardCase => 100,
        IfcType::IfcSlab => 95,
        IfcType::IfcColumn => 90,
        IfcType::IfcBeam => 85,
        IfcType::IfcRoof => 80,
        IfcType::IfcStair | IfcType::IfcStairFlight => 75,
        IfcType::IfcCurtainWall => 70,
        IfcType::IfcFooting | IfcType::IfcPile => 65,
        IfcType::IfcDoor | IfcType::IfcWindow => 30,
        IfcType::IfcFurnishingElement => 10,
        _ => 50,
    }
}

/// Appearance step: the element colour and presentation layer behind a job's
/// `IfcProductDefinitionShape`, with the per-shape caches that make the second
/// and later elements of a shared shape a lookup.
pub(super) struct AppearanceResolver {
    /// Material-chain fallback colour per element (#407).
    pub(super) element_material_color: FxHashMap<u32, [f32; 4]>,
    pub(super) layer_by_assigned_representation: FxHashMap<u32, String>,
    pub(super) include_presentation_layers: bool,
    color_by_shape: FxHashMap<u32, Option<([f32; 4], u32)>>,
    layer_by_shape: FxHashMap<u32, Option<String>>,
    layer_by_representation: FxHashMap<u32, Option<String>>,
}

impl AppearanceResolver {
    pub(super) fn new(
        element_material_color: FxHashMap<u32, [f32; 4]>,
        layer_by_assigned_representation: FxHashMap<u32, String>,
        include_presentation_layers: bool,
    ) -> Self {
        Self {
            element_material_color,
            layer_by_assigned_representation,
            include_presentation_layers,
            color_by_shape: FxHashMap::default(),
            layer_by_shape: FxHashMap::default(),
            layer_by_representation: FxHashMap::default(),
        }
    }

    /// Fill in `job`'s colour and layer. `styles` is the style index in force
    /// for this chunk: the deferred replay swaps it after the first batch, and
    /// the per-shape caches deliberately keep what earlier chunks resolved.
    pub(super) fn resolve(
        &mut self,
        job: &mut EntityJob,
        styles: &FxHashMap<u32, GeometryStyleInfo>,
        decoder: &mut ifc_lite_core::EntityDecoder,
    ) {
        let Some(shape_id) = job.product_definition_shape_id else {
            return;
        };
        let resolved_color = self.color_by_shape.entry(shape_id).or_insert_with(|| {
            resolve_element_style_for_product_definition_shape(shape_id, styles, decoder)
        });
        if let Some((color, source)) = resolved_color {
            job.element_color = *color;
            job.element_style = crate::element::StyleSource::Style(*source);
        } else if let Some(color) = self.element_material_color.get(&job.id) {
            // No direct/indexed geometry style: inherit the material appearance (#407).
            job.element_color = *color;
            job.element_style = crate::element::StyleSource::Unstyled;
        }
        if self.include_presentation_layers {
            let assigned = &self.layer_by_assigned_representation;
            let by_representation = &mut self.layer_by_representation;
            let resolved_layer = self.layer_by_shape.entry(shape_id).or_insert_with(|| {
                resolve_presentation_layer_for_product_definition_shape(
                    shape_id,
                    assigned,
                    by_representation,
                    decoder,
                )
            });
            job.metadata.presentation_layer = resolved_layer.clone();
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[path = "job_read_ahead.rs"]
mod read_ahead;

#[cfg(target_arch = "wasm32")]
impl EntityJob {
    /// The browser build keeps no records with a job.
    pub(super) fn lend_records(&self, _decoder: &mut ifc_lite_core::EntityDecoder) -> Option<DecodedEntity> {
        None
    }
}

/// Drop the records of meshed jobs, on all threads.
pub(super) fn release_records(jobs: &mut [EntityJob]) {
    #[cfg(not(target_arch = "wasm32"))]
    read_ahead::release(jobs);
    #[cfg(target_arch = "wasm32")]
    let _ = jobs;
}

#[cfg(test)]
#[path = "job_appearance_tests.rs"]
mod tests;
