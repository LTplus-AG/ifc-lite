// SPDX-License-Identifier: MPL-2.0
//! Per-job browser admission, type plan and canonical owned production.
use super::batch_output::ElementMeshOutput;
use super::batch_prepare::BatchSetup;
use super::style_finishes::BatchFinishes;
use crate::api::styling::resolve_element_style;
use crate::api::IfcAPI;
use ifc_lite_processing::element::{produce_element_meshes_owned_styled, ElementJobKind, ElementMeshJob, StyleSource};
use rustc_hash::FxHashMap;

#[derive(Default)]
pub(super) struct BatchState {
    pub outputs: Vec<ElementMeshOutput>,
    pub csg_failures: FxHashMap<u32, Vec<ifc_lite_geometry::BoolFailure>>,
    /// What the products' boolean items lost, counted apart from the records.
    pub failed_items: ifc_lite_geometry::ItemFailureCounts,
    pub elements: u64,
    pub backstop: u64,
    pub refused: u64,
    /// Each don't-bake occurrence with the source of its colour (#10698).
    pub occurrences: Vec<(ifc_lite_processing::RawInstanceOccurrence, StyleSource)>,
    /// The mapped shapes of templates that joining changed (#14824).
    pub unjoined: Vec<ifc_lite_processing::element::Unjoined>,
    /// Opt-in compact `IFGP` binary GPU parametric descriptors emitted this batch.
    pub gpu_parametric: ifc_lite_geometry::GpuParametricWriter,
    /// Only carriers that surface `takeGpuParametric()` (`MeshCollection`, `PartitionedBatch`)
    /// may divert elements to GPU parametric descriptors.
    pub allow_gpu_parametric: bool,
}
impl IfcAPI {
    pub(super) fn produce_batch_element(
        &self,
        content: &[u8],
        chunk: &[u32],
        setup: &mut BatchSetup<'_>,
        batch_finishes: &mut BatchFinishes<'_>,
        state: &mut BatchState,
    ) {
        let geometry_styles = &setup.style_maps.0;
        let id = chunk[0];
        let start = chunk[1] as usize;
        let end = chunk[2] as usize;

        if setup.parts_to_skip.contains(&id) {
            return;
        }

        let span = ifc_lite_processing::execution::JobSpan { id, start, end };
        let Ok(entity) = ifc_lite_processing::execution::decode_job(
            &mut setup.decoder,
            span,
            ifc_lite_processing::execution::SchedulerPolicy::PerBatch,
        ) else {
            self.record_input_refusals(&setup.decoder, false);
            return;
        };
        // Not every dropped keyword reaches production: the four arms with
        // `has_geometry: false` are refused by `has_geometry_by_name` in all
        // three element producers. #3187 traces the type-geometry gate that
        // would make THREE of the four eligible -- eligible, not certain.
        let ifc_type = ifc_lite_processing::execution::job_type(&entity, content, span, None);

        // The wire's slot 6 is RepresentationMaps on type products and
        // Representation on occurrences. Use the named index without a typed
        // entity assertion: source-keyword recovery also supports legacy types.
        let is_type_product = ifc_type.is_subtype_of(ifc_lite_core::IfcType::IfcTypeProduct);
        let representation_slot = if is_type_product {
            ifc_lite_core::slot::IfcTypeProduct::REPRESENTATION_MAPS.index()
        } else {
            ifc_lite_core::slot::IfcProduct::REPRESENTATION.index()
        };
        // The element colour and its source, from one walk (#10698).
        let element_style = if !geometry_styles.is_empty()
            && entity
                .get(representation_slot)
                .map(|a| !a.is_null())
                .unwrap_or(false)
        {
            resolve_element_style(&entity, geometry_styles, &mut setup.decoder)
        } else {
            None
        };
        let element_color = element_style.map(|(color, _)| color);
        let element_source = element_style.map_or(StyleSource::Unstyled, |(_, source)| source);

        let kind = if is_type_product {
            let rep_map_ids = ifc_lite_processing::discovery::record_refs_at(
                content.get(start..end).unwrap_or_default(),
                ifc_lite_core::slot::IfcTypeProduct::REPRESENTATION_MAPS.index(),
            );
            if rep_map_ids.is_empty() {
                self.record_input_refusals(&setup.decoder, setup.router.length_unit_refused());
                return;
            }
            let type_plan = self.get_or_build_type_geometry_plan(content, &mut setup.decoder);
            let rep_maps = type_plan.body_maps_for(id, &rep_map_ids, &mut setup.decoder);
            if rep_maps.is_empty() {
                self.record_input_refusals(&setup.decoder, setup.router.length_unit_refused());
                return;
            }
            ElementJobKind::TypeProduct { rep_maps }
        } else {
            if self.try_emit_gpu_parametric(
                id,
                &ifc_type,
                &entity,
                element_color,
                element_source,
                setup,
                batch_finishes,
                state,
            ) {
                return;
            }
            ElementJobKind::Product
        };

        #[cfg(test)]
        super::batch::parity::record_job(id, &kind);
        let produced = produce_element_meshes_owned_styled(
            &ElementMeshJob {
                id,
                ifc_type,
                entity: &entity,
                kind,
                element_color,
                metadata: None,
            },
            element_source,
            &setup.ctx,
            &setup.opts,
            &mut setup.decoder,
            &setup.router,
        );
        let Ok(mut produced) = produced else {
            self.record_input_refusals(&setup.decoder, setup.router.length_unit_refused());
            state.refused += 1;
            return;
        };
        state.failed_items.add(id, &produced.take_failed_items());
        state.unjoined.extend(produced.take_unjoined());
        // One source per mesh and per occurrence, in their order.
        let (produced, mesh_styles, occurrence_styles) = produced.into_parts();

        for (product_id, fails) in produced.csg_failures {
            state
                .csg_failures
                .entry(product_id)
                .or_default()
                .extend(fails);
        }
        state.elements += 1;
        state.backstop += produced.degenerate_triangles_dropped;
        if !produced.instance_occurrences.is_empty() {
            state.occurrences.extend(produced.instance_occurrences.into_iter().zip(occurrence_styles));
        }
        state.outputs.push(ElementMeshOutput {
            id,
            finishes: batch_finishes.for_sources(&mesh_styles),
            styles: mesh_styles.iter().map(|source| source.style().unwrap_or(0)).collect(),
            meshes: produced.meshes,
            geometry_hash: produced.geometry_hash,
            geometry_aabb: produced.geometry_aabb,
            geometry_volume: produced.geometry_volume,
            geometry_closure_bits: produced.geometry_closure.map_or(0, |c| c.bits()),
        });
        self.record_input_refusals(&setup.decoder, setup.router.length_unit_refused());
    }

    #[inline(never)]
    #[allow(clippy::too_many_arguments)]
    fn try_emit_gpu_parametric(
        &self,
        id: u32,
        ifc_type: &ifc_lite_core::IfcType,
        entity: &ifc_lite_core::DecodedEntity,
        element_color: Option<[f32; 4]>,
        element_source: StyleSource,
        setup: &mut BatchSetup<'_>,
        batch_finishes: &BatchFinishes<'_>,
        state: &mut BatchState,
    ) -> bool {
        use ifc_lite_core::IfcType;
        if !state.allow_gpu_parametric
            || ifc_type.is_subtype_of(IfcType::IfcOpeningElement)
            || super::batch_partition::is_class_toggled(ifc_type.name())
            || matches!(
                ifc_type,
                IfcType::IfcAlignment | IfcType::IfcWindow | IfcType::IfcDoor
            )
            || setup.router.is_material_layer_sliceable(id)
        {
            return false;
        }
        let material_colors = match setup.element_material_colors.get(&id).map(Vec::as_slice) {
            None => None,
            Some(colors @ [_]) => Some(colors),
            // The CPU advances its material cursor per emitted submesh. A
            // descriptor can cover several submeshes, so keep that choice on CPU.
            Some(_) => return false,
        };
        let has_openings = setup.void_index.get(&id).is_some_and(|openings| {
            openings
                .iter()
                .any(|&oid| setup.router.opening_requires_subtraction(oid, &mut setup.decoder))
        });
        if has_openings {
            return false;
        }
        let fallback_color = element_color
            .unwrap_or_else(|| ifc_lite_processing::style::default_color_for_type(ifc_type.clone()).to_array());
        let style_info = &setup.style_maps.1;
        let textures = &setup.texture_index;
        let indexed_colors = &setup.indexed_colour_full;
        let emitted = setup.router.try_extract_gpu_parametric_element_styled(
            entity,
            &mut setup.decoder,
            &|item_id| {
                let mut idx = 0usize;
                let direct = style_info.get(&item_id).map(|info| info.color);
                let color = ifc_lite_processing::style::resolve_submesh_color(direct, material_colors, &mut idx, fallback_color);
                let source = if direct.is_some() {
                    StyleSource::Style(item_id)
                } else if material_colors.is_some() {
                    StyleSource::Unstyled
                } else {
                    element_source
                };
                let finish = batch_finishes.for_source(source)
                    .map(|f| [f.metallic.unwrap_or(f32::NAN), f.roughness.unwrap_or(f32::NAN)]);
                (color, finish)
            },
            &|item_id| textures.contains_key(&item_id) || indexed_colors.contains_key(&item_id),
            &mut state.gpu_parametric,
        );
        if emitted {
            state.elements += 1;
            self.record_input_refusals(&setup.decoder, setup.router.length_unit_refused());
        }
        emitted
    }
}
