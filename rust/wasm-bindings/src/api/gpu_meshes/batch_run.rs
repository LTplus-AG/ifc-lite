// SPDX-License-Identifier: MPL-2.0
//! Serial browser batch scheduling; one decoder/router and owned snapshot.
use super::style_finishes::BatchFinishes;
use crate::api::IfcAPI;
impl IfcAPI {
    /// Shared core for both batch outputs: run the canonical per-element
    /// producer over `jobs_flat` (setup + loop + CSG/layer diagnostics),
    /// returning each element's meshes (instance metadata intact) + geometry
    /// hash. `process_geometry_batch` (→ MeshCollection, flat) and
    /// `process_geometry_batch_instanced` (→ IFNS shard) both call this so the
    /// hot path is written once. The web path stays serial (no rayon in wasm);
    /// the entity-index Arc, warm router, and per-worker style/void/material
    /// caches are reused exactly as before.
    pub(super) fn produce_batch(
        &self,
        content: &[u8],
        wire: &super::batch_wire::BatchWire<'_>,
        arm_instancing: bool,
    ) -> super::batch_output::BatchOutput {
        let plan = self.governing_global_plan(arm_instancing, wire.needs_shift);
        self.produce_batch_planned(content, wire, arm_instancing, plan.as_ref(), false).0
    }

    /// [`Self::produce_batch`] under the global instance plan `plan` governs it
    /// with, read once by the caller so the partition keys what the setup armed.
    pub(super) fn produce_batch_planned(
        &self,
        content: &[u8],
        wire: &super::batch_wire::BatchWire<'_>,
        arm_instancing: bool,
        plan: Option<&super::global_plan::SharedGlobalPlan>,
        allow_gpu_parametric: bool,
    ) -> super::batch_output::BatchOutputWithGpu {
        let super::batch_wire::BatchWire {
            jobs_flat,
            style_ids,
            rtc_x,
            rtc_y,
            rtc_z,
            needs_shift,
            ..
        } = *wire;
        // Batch wall-clock for the PipelineDiagnostics channel. std::time::Instant
        // traps on wasm32, so the host clock is the JS one there (two Date.now()
        // reads per batch — negligible, always on); see `batch_host`.
        let batch_clock = super::batch_host::BatchClock::start();

        let mut setup = self.prepare_batch(content, wire, arm_instancing, plan);
        // Keep owners outside the mutable setup borrow used by the element loop.
        let style_maps = std::sync::Arc::clone(&setup.style_maps);
        let installed_finishes = self.style_finishes_for(style_ids);
        let mut batch_finishes = BatchFinishes::new(installed_finishes.as_deref(), &style_maps.0);
        let gpu_settings = if allow_gpu_parametric { self.gpu_parametric.load(std::sync::atomic::Ordering::Relaxed) } else { 0 };
        let class_mask = gpu_settings & ifc_lite_geometry::GpuParametricWriter::ALL_CLASSES;
        let defer_fingerprints = (gpu_settings & super::batch::DEFER_GPU_FINGERPRINTS) != 0;
        let mut state = super::batch_element::BatchState {
            outputs: Vec::with_capacity(jobs_flat.len() / 3),
            allow_gpu_parametric: class_mask != 0 && (defer_fingerprints || setup.opts.geometry_hash.is_none()),
            gpu_parametric: ifc_lite_geometry::GpuParametricWriter::with_class_mask(class_mask),
            ..Default::default()
        };
        self.collect_pipeline_refusals(&setup.decoder);
        for chunk in jobs_flat.chunks_exact(3) {
            let group = setup.unit_group(chunk[0]);
            let done = state.outputs.len();
            setup.exchange_units(group);
            self.produce_batch_element(content, chunk, &mut setup, &mut batch_finishes, &mut state);
            setup.exchange_units(group);
            if let Some(group) = group {
                let meshes = state.outputs[done..].iter_mut().flat_map(|output| output.meshes.iter_mut());
                ifc_lite_processing::project_units::separate_shapes(meshes, group);
            }
        }

        let super::batch_element::BatchState {
            mut outputs,
            csg_failures: batch_csg_failures,
            failed_items,
            elements: batch_elements,
            backstop: batch_backstop,
            refused: batch_refused,
            occurrences: all_occurrences,
            gpu_parametric,
            ..
        } = state;
        let super::batch_prepare::BatchSetup {
            decoder,
            router,
            units,
            mapped_item_cache,
            ctx: _context,
            ..
        } = setup;
        // Surface refused products and the opening / CSG diagnostics. The
        // viewer's large-file path goes processAdaptive -> processParallel ->
        // Web Workers -> `processGeometryBatch`, so the logs must fire here.
        crate::api::warn_refused_products(batch_refused);
        // One router, and one more per other pair of units (#14634).
        let lanes = units.map_or_else(Vec::new, |units| units.lanes);
        let routers: Vec<_> = std::iter::once(&router).chain(lanes.iter().map(|(_, router)| router)).collect();
        let csg_diag = crate::api::drain_and_log_csg_diagnostics(&routers, batch_csg_failures, &failed_items);

        // Layered-wall slicing diagnostics (#563), from this batch's one drain.
        for router in routers {
            super::batch_host::log_layers(&router.take_layer_slice_diag());
        }

        // #1623 Phase 3: resolve the batch's don't-bake occurrences into shard
        // instances (kept) + recovered flat meshes (sub-threshold / ineligible
        // template). Build the per-rep template facts from the retained instanceable
        // meshes (batch-local mode materialized one template per source), then split.
        // Empty (unarmed / no occurrences) ⇒ nothing changes, byte-identical output.
        let shard_occurrences = super::batch_recovery::recover(
            &mut outputs,
            all_occurrences,
            &mapped_item_cache,
            if needs_shift {
                [rtc_x, rtc_y, rtc_z]
            } else {
                [0.0; 3]
            },
            &batch_finishes,
        );

        // Fold this batch into the per-worker PipelineDiagnostics accumulator
        // (read by JS via getPipelineDiagnostics). Counts + two Date.now()
        // reads — cheap enough to stay on the normal load path unconditionally.
        let batch_meshes: u64 = outputs.iter().map(|o| o.meshes.len() as u64).sum();
        let batch_triangles: u64 = outputs
            .iter()
            .flat_map(|o| o.meshes.iter())
            .map(|m| (m.indices.len() / 3) as u64)
            .sum();
        let batch_ms = batch_clock.elapsed_ms();
        // The batch reuses ONE decoder across every element (the point cache is
        // already hoisted here), so its cumulative point-cache stats ARE this
        // batch's faceted-brep memoization tally.
        let (mut point_cache_hits, mut point_cache_misses) = decoder.point_cache_stats();
        self.collect_pipeline_refusals(&decoder);
        for (decoder, _) in &lanes {
            let (hits, misses) = decoder.point_cache_stats();
            point_cache_hits += hits;
            point_cache_misses += misses;
            self.collect_pipeline_refusals(decoder);
        }
        self.record_pipeline_batch(
            batch_elements,
            batch_meshes,
            batch_triangles,
            batch_backstop,
            point_cache_hits,
            point_cache_misses,
            batch_ms,
            &csg_diag,
        );

        ((outputs, csg_diag, shard_occurrences), gpu_parametric.into_bytes())
    }
}
