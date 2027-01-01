// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! After the last chunk: drain the collectors into `GeometryDiagnostics`,
//! resolve the don't-bake occurrences into instance records, read the
//! georeferencing and assemble the [`ProcessingResult`].

use super::diagnostics;
use super::pass::{cancelled, PassContext, Passed};
use super::phase_marks::{mark, Clock, Mark};
use super::resolve::Times;
use super::{instancing, ProcessingRequest, ProcessingResult, ProcessingSink};
use crate::georeferencing::{Georeferencing, GeoreferencingUnits};
use crate::style::ModelFinishes;
use crate::types::mesh::MeshData;
use crate::types::response::{CoordinateInfo, ModelMetadata, ProcessingStats};
use std::time::Duration;

#[path = "finalize_dispose.rs"]
mod dispose;
use dispose::{extract_and_dispose, DisposeBag, FinalizedFacts};

/// Count recovered meshes and announce the final batches at cancellation boundaries.
fn emit_final_batches(
    req: &ProcessingRequest,
    sink: &mut dyn ProcessingSink,
    finishes: Option<ModelFinishes<'_>>,
    recovered: &[MeshData],
    recovered_styles: &[crate::element::StyleSource],
    instance_styles: &[crate::element::StyleSource],
    progress: (usize, usize),
) -> (usize, usize, usize) {
    let mut counts = (0, 0, 0);
    if !recovered.is_empty() {
        counts.0 = recovered.len();
        counts.1 = recovered.iter().map(|mesh| mesh.vertex_count()).sum::<usize>();
        counts.2 = recovered.iter().map(|mesh| mesh.triangle_count()).sum::<usize>();
        if !cancelled(req) {
            super::pass_finishes::emit_finishes(sink, finishes.as_ref(), recovered_styles);
            sink.on_batch(recovered, progress.0, progress.1);
        }
    }
    if let Some(finishes) = finishes.as_ref().filter(|_| !instance_styles.is_empty() && !cancelled(req)) {
        let values: Vec<_> = instance_styles
            .iter()
            .map(|&style| finishes.finish_for_source(style))
            .collect();
        sink.on_instance_finishes(&values);
    }
    counts
}

fn record_geometry_span(
    geometry_span: &tracing::Span,
    total_meshes: usize,
    total_triangles: usize,
    backstop_dropped: u64,
    total_csg_failures: usize,
    geometry_time: Duration,
) {
    geometry_span.record("mesh_count", total_meshes as u64);
    geometry_span.record("triangle_count", total_triangles as u64);
    geometry_span.record("backstop_count", backstop_dropped);
    geometry_span.record("total_csg_failures", total_csg_failures as u64);
    geometry_span.record("phase_ms", geometry_time.as_millis() as u64);
}


fn record_pipeline_timing(
    total_start: Clock,
    pipeline_span: &tracing::Span,
    total_jobs: usize,
    _times: &Times,
    _geometry_time: Duration,
) -> Duration {
    let total_time = mark(Mark::TotalEnd, total_start.elapsed());
    #[cfg(feature = "probe-phase-timings")]
    super::probe_phase_timings::record(_times, _geometry_time, total_time);
    pipeline_span.record("element_count", total_jobs as u64);
    pipeline_span.record("total_ms", total_time.as_millis() as u64);
    total_time
}

/// `metadata` with the georeference, and the units of the later project it may
/// belong to (#14634).
fn with_georeferencing(mut metadata: ModelMetadata, read: Option<(Georeferencing, GeoreferencingUnits)>) -> ModelMetadata {
    let (georeferencing, units) = read.unzip();
    let units = units.unwrap_or_default();
    metadata.georeferencing = georeferencing;
    metadata.georeferencing_length_unit_scale = units.length_unit_scale;
    metadata.georeferencing_units_refused = units.refused;
    metadata
}

pub(super) fn finish(
    content: &[u8],
    req: &ProcessingRequest,
    passed: Passed<'_>,
    total_start: Clock,
    pipeline_span: &tracing::Span,
    sink: &mut dyn ProcessingSink,
) -> ProcessingResult {
    let Passed {
        facts,
        mut decoder,
        ctx,
        mut meshes,
        finishes,
        processed_jobs,
        total_jobs,
        mut total_meshes,
        mut total_vertices,
        mut total_triangles,
        deferred_style_refusals,
        geometry_time,
        geometry_span,
        spent: _spent,
    } = passed;
    let PassContext {
        diag, raw_instance_collector, unjoined, mapped_item_cache, item_dedup_cache, brep_signature_cache,
        entity_index, unit_scale, rtc_offset, worker_point_caches, worker_decoder_caches,
        run, geometry_style_index, skipped_entity_ids, material_layers: ctx_material_layers,
        instancing_plan, indexed_colour_split_ids, ..
    } = ctx;

    let csg_failures = diag.csg_failures.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner());
    let (total_csg_failures, products_with_failures) = (csg_failures.total(), csg_failures.products());
    let backstop_dropped = diag.backstop.into_inner();
    let refused_prepass_records =
        diagnostics::distinct_refusals(&decoder, deferred_style_refusals, &facts.unit_scales);
    // #3421/#3752: refused, not wrapped; surfaced below via GeometryDiagnostics.
    let oversized_ref_drops = diag.oversized_ref_drops.into_inner();
    let point_cache_hits = diag.point_cache_hits.into_inner();
    let point_cache_misses = diag.point_cache_misses.into_inner();
    let faceted_brep_time_ms = diag.faceted_brep_ns.into_inner() / 1_000_000;
    csg_failures.warn();

    let geometry_diagnostics =
        tracing::debug_span!(target: "ifc_lite_processing::processor", "collate_diagnostics")
            .in_scope(|| {
                diagnostics::collate(
                    diag.budget_refusals,
                    diag.classification,
                    diag.host_diags,
                    diag.rect_fast,
                    diag.unsupported_items,
                    &csg_failures,
                    oversized_ref_drops,
                )
            });

    // #1623 Phase 2: resolve the don't-bake occurrences into InstanceRecords against
    // the retained template meshes (min-id occurrence per source). Empty on the flat
    // path (no armed plan => no occurrences collected). `meshes` is only appended to
    // (orphan recovery), so the flat output stays byte-identical.
    let first_recovered = meshes.len();
    let (instances, instance_styles, recovered_styles) = instancing::finalize_joined_instances(
        raw_instance_collector
            .into_inner()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        &mut meshes,
        &unjoined.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()),
        &mapped_item_cache,
        [rtc_offset.0, rtc_offset.1, rtc_offset.2],
    );
    let (mesh_count, vertex_count, triangle_count) =
        emit_final_batches(req, sink, finishes, &meshes[first_recovered..], &recovered_styles, &instance_styles, (processed_jobs, total_jobs));
    total_meshes += mesh_count;
    total_vertices += vertex_count;
    total_triangles += triangle_count;

    record_geometry_span(&geometry_span, total_meshes, total_triangles, backstop_dropped, total_csg_failures, geometry_time);

    let total_time = record_pipeline_timing(total_start, pipeline_span, total_jobs, &facts.times, geometry_time);
    tracing::info!(target: "ifc_lite_processing::processor",
        meshes = meshes.len(),
        instances = instances.len(),
        vertices = total_vertices,
        triangles = total_triangles,
        backstop_count = backstop_dropped,
        geometry_time_ms = geometry_time.as_millis(),
        total_time_ms = total_time.as_millis(),
        "Geometry processing complete"
    );

    let mut unit_meta = diagnostics::unit_metadata(&facts.unit_scales, unit_scale);
    super::unit_meta::fill_declared_units(
        &mut unit_meta,
        &mut decoder,
        &facts.georeferencing_candidates,
        req.is_cancelled(),
    );
    let bag = DisposeBag {
        decoder, item_dedup_cache, mapped_item_cache, brep_signature_cache,
        worker_point_caches, worker_decoder_caches, spent: _spent,
        ctx_heavy: (run, geometry_style_index, skipped_entity_ids, ctx_material_layers, instancing_plan, indexed_colour_split_ids),
    };
    let FinalizedFacts {
        schema_version, total_entities, geometry_entity_count, refused_unit_jobs,
        site_transform, building_transform, frame, times, georeferencing,
    } = extract_and_dispose(content, facts, entity_index, bag);
    let unit_meta = with_georeferencing(unit_meta, georeferencing);

    ProcessingResult {
        meshes,
        instances,
        mesh_coordinate_space: frame.coordinate_space(),
        frame,
        site_transform,
        building_transform,
        metadata: ModelMetadata {
            schema_version,
            entity_count: total_entities,
            geometry_entity_count,
            coordinate_info: CoordinateInfo {
                origin_shift: [rtc_offset.0, rtc_offset.1, rtc_offset.2],
                is_geo_referenced: frame.needs_shift(),
            },
            ..unit_meta
        },
        stats: ProcessingStats {
            total_meshes,
            total_vertices,
            total_triangles,
            parse_time_ms: times.parse.as_millis() as u64,
            entity_scan_time_ms: times.entity_scan.as_millis() as u64,
            lookup_time_ms: times.lookup.as_millis() as u64,
            preprocess_time_ms: times.preprocess.as_millis() as u64,
            geometry_time_ms: geometry_time.as_millis() as u64,
            total_time_ms: total_time.as_millis() as u64,
            from_cache: false,
            total_csg_failures: total_csg_failures as u64,
            products_with_failures,
            degenerate_triangles_dropped: backstop_dropped,
            refused_input_elements: diag.refused_input.into_inner() + refused_unit_jobs,
            refused_prepass_records,
            point_cache_hits,
            point_cache_misses,
            faceted_brep_time_ms,
            geometry_diagnostics,
        },
    }
}
