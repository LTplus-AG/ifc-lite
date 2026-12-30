// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Post-scan event order: entity-index, styles, columns, first wave, affinity,
//! type-library tail. Complete is emitted by the sequencer after diagnostics.
use super::prepass_key_plan::KeyPlanning;
use super::prepass_scan::ScannedPrepass;
use crate::api::IfcAPI;
use ifc_lite_core::EntityDecoder;
use js_sys::Function;
use wasm_bindgen::prelude::*;

/// Jobs in the pre-pass's first `jobs` chunk, spread by id for first paint.
pub(super) const FIRST_WAVE_JOBS: usize = 1024;

pub(super) fn emit_scanned(
    api: &IfcAPI,
    content: &[u8],
    on_event: &Function,
    chunk_size: usize,
    skip_type_geometry: bool,
    scan: ScannedPrepass,
) -> Result<u32, JsValue> {
    let ScannedPrepass {
        index: entity_index_arc,
        mut discovery,
        plane_angle_to_radians,
        first_scales,
        oversized_id_count,
        malformed_record_found,
        external_styles,
    } = scan;
    let buffered_jobs = &discovery.buffered_jobs;
    let mut total_jobs = discovery.total_jobs;
    let have_prebuilt = external_styles;
    {
        let mut slot = api
            .content
            .cached_entity_index
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *slot = Some(entity_index_arc.clone());
    }
    let index_for_export = entity_index_arc.clone();

    if !have_prebuilt {
        let ids_arr = js_sys::Uint32Array::from(index_for_export.ids());
        let starts_arr = js_sys::Uint32Array::from(index_for_export.starts());
        let lengths_arr = js_sys::Uint32Array::from(index_for_export.lengths());
        let index_event = js_sys::Object::new();
        crate::api::set_js_prop(&index_event, "type", &"entity-index".into());
        crate::api::set_js_prop(&index_event, "ids", &ids_arr);
        crate::api::set_js_prop(&index_event, "starts", &starts_arr);
        crate::api::set_js_prop(&index_event, "lengths", &lengths_arr);
        crate::api::set_js_prop(
            &index_event,
            "oversizedIdCount",
            &(oversized_id_count as f64).into(),
        ); // #3395: the parser worker sees only these columns
        crate::api::set_js_prop(
            &index_event,
            "malformedRecordFound",
            &malformed_record_found.into(),
        ); // #3695
        crate::js_catch::call1(on_event, &JsValue::NULL, &index_event.into())?;
    }

    if let Some(facts) = discovery.sparse.take() {
        super::sparse_emit::emit_sparse_facts(on_event, content, &entity_index_arc, &facts)?;
    }

    let mut decoder = EntityDecoder::with_arc_columnar_index(content, entity_index_arc.clone())
        .with_strict_reals(); // #7678
    decoder.seed_unit_scales(1.0, plane_angle_to_radians);
    if !external_styles {
        let resolved = ifc_lite_processing::prepass::resolve_prepass(
            &discovery.prepass_spans,
            &mut decoder,
            ifc_lite_processing::prepass::ResolveOptions {
                collect_indexed_colour_full: false,
                defer_attached_styles: false,
            },
        );
        let geometry_finishes = ifc_lite_processing::prepass::resolve_geometry_finishes(
            &discovery.prepass_spans.styled_items,
            &mut decoder,
        );
        let styles_event =
            super::prepass_styles::styles_payload(&resolved, &geometry_finishes, &mut decoder);
        crate::api::set_js_prop(&styles_event, "type", &"styles".into());
        crate::js_catch::call1(on_event, &JsValue::NULL, &styles_event.into())?;
    }

    let want_types = !skip_type_geometry
        && !discovery.type_candidate_spans.is_empty()
        && ifc_lite_core::find_keyword(content, b"IFCREPRESENTATIONMAP").is_some();
    let planning = KeyPlanning::decide(api.global_key_planning(), buffered_jobs.len());
    let mut type_plan = super::prepass_columns::emit_columns(
        api,
        on_event,
        content,
        &discovery,
        &mut decoder,
        planning == KeyPlanning::Capped,
    )?;
    if discovery.project_ids.len() > 1 {
        let unit_plan = ifc_lite_processing::project_units::ProjectUnitPlan::resolve(
            content,
            &discovery.project_ids,
            &first_scales,
            &mut decoder,
        );
        if let Some(units) = unit_plan.wire_columns(buffered_jobs, &discovery.type_candidate_spans) {
            let ev = js_sys::Object::new();
            crate::api::set_js_prop(&ev, "type", &"project-units".into());
            crate::api::set_js_prop(&ev, "jobIds", &js_sys::Uint32Array::from(units.job_ids.as_slice()));
            crate::api::set_js_prop(&ev, "jobClasses", &js_sys::Uint32Array::from(units.job_classes.as_slice()));
            crate::api::set_js_prop(&ev, "lengthScales", &js_sys::Float64Array::from(units.length_scales.as_slice()));
            crate::api::set_js_prop(&ev, "planeAngles", &js_sys::Float64Array::from(units.plane_angles.as_slice()));
            crate::js_catch::call1(on_event, &JsValue::NULL, &ev.into())?;
        }
    }
    super::prepass_key_plan::emit_prepass_jobs(
        on_event,
        content,
        &entity_index_arc,
        buffered_jobs,
        &discovery.prepass_spans.void_rels,
        chunk_size,
        FIRST_WAVE_JOBS,
        planning,
    )?;

    // Release occurrence payloads before the type-library tail, as before.
    discovery.buffered_jobs.clear();

    if want_types {
        let omitted = type_plan.decode_products_reporting(content, &discovery.type_candidate_spans, &mut decoder);
        api.note_omitted_type_records(&omitted);
        let type_jobs = type_plan.jobs();
        if !type_jobs.is_empty() {
            total_jobs += type_jobs.len() as u32;
            let type_affinity: Vec<u32> = type_jobs.iter().map(|&(id, ..)| id).collect();
            // Under key planning every `jobs` event carries a plan column; type geometry is never planned.
            let unplanned = (planning == KeyPlanning::Planned).then(|| vec![super::global_key_plan::KEY_PLAN_NONE; type_jobs.len()]);
            super::prepass_events::emit_jobs_chunk(on_event, &type_jobs, &type_affinity, unplanned.as_deref())?;
        }
    }

    api.collect_pipeline_refusals(&decoder);
    Ok(total_jobs)
}
