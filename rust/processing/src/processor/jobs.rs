// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-entity geometry job execution.
//!
//! [`run_job`] is the body of the parallel pass's `map` closure: one job = one
//! product, meshed on a fresh router with the worker's warm CartesianPoint and
//! placement and representation-context caches moved in and back out. Everything it reads is the shared
//! [`PassContext`]; everything it reports goes to `ctx.diag`.
//! `build_color_updates_for_jobs` backfills deferred/orphan-type colours.

use super::color_layer::resolve_element_color_for_product_definition_shape;
use super::entity_index::ProcessingIndex;
use super::job::EntityJob;
use super::pass::PassContext;
use crate::style::GeometryStyleInfo;
use ifc_lite_core::decoder::RepresentationContextCache;
use ifc_lite_core::{slot, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, RouterConfig};
use rustc_hash::FxHashMap;

/// Per-rayon-worker CartesianPoint caches: one `FxHashMap` behind a `Mutex` per
/// worker thread, indexed by `rayon::current_thread_index()`.
pub(super) type WorkerPointCaches = Vec<std::sync::Mutex<FxHashMap<u32, (f64, f64, f64)>>>;

/// Model-scoped placement and representation-context caches, indexed by
/// worker like [`WorkerPointCaches`].
pub(super) type WorkerDecoderCaches<'c> = Vec<std::sync::Mutex<DecoderCaches<'c>>>;

#[derive(Default)]
pub(super) struct DecoderCaches<'c> {
    placements: FxHashMap<u32, [f64; 16]>,
    linear_bases: FxHashMap<u32, std::sync::Arc<dyn std::any::Any + Send + Sync>>,
    contexts: RepresentationContextCache<'c>,
}

/// One persistent CartesianPoint cache per rayon worker thread, indexed by
/// `rayon::current_thread_index()`.
///
/// The former per-chunk `map_init(FxHashMap::default, ...)` reallocated a fresh
/// cache for every worker AND every throughput chunk, and rayon's fine job
/// splitting fragmented it further, so a shared steel point list got re-parsed
/// once per split/chunk under real parallel execution (case-047/048). This store
/// lives across the WHOLE chunk loop, so each shared point is parsed at most once
/// per worker thread for the entire model. Each `Mutex` is only ever locked by the
/// one worker that owns that index (thread indices are unique per pool worker), so
/// no other thread contends for it. The cache is pure memoization of deterministic
/// coordinates, so meshes stay byte-identical (`mesh_determinism` no-diff).
///
/// The per-job body still moves its worker's slot into a local decoder and back,
/// so `WorkerCacheGuard` below is still required to survive a `decode_at` error —
/// and here it matters MORE than under the old per-chunk `map_init`: dropping a
/// persistent slot cold-starts that worker for the whole model, not just a chunk.
pub(super) fn new_worker_point_caches() -> WorkerPointCaches {
    (0..rayon::current_num_threads().max(1))
        .map(|_| std::sync::Mutex::new(FxHashMap::default()))
        .collect()
}

/// One persistent placement-transform cache per rayon worker thread, sized and
/// indexed identically to [`new_worker_point_caches`]. Storey/building
/// placements shared by thousands of elements are composed at most once per
/// worker thread for the whole model instead of re-resolving the placement chain
/// per element. Pure memoization of a deterministic composition, so meshes stay
/// byte-identical (`mesh_determinism` no-diff). Each slot is only ever locked by
/// the one worker that owns that index; see the `try_lock` note at the call site.
pub(super) fn new_worker_decoder_caches<'c>() -> WorkerDecoderCaches<'c> {
    (0..rayon::current_num_threads().max(1))
        .map(|_| std::sync::Mutex::new(DecoderCaches::default()))
        .collect()
}

/// RAII guard that returns a worker's warm CartesianPoint cache to its slot on
/// EVERY exit path — the normal return, the `decode_at` error early-return, and
/// a panic. Without it, a decode failure would drop `local_decoder` (holding the
/// worker's whole accumulated cache) before the write-back, cold-starting every
/// later element that worker runs and silently defeating the hoist.
/// `Deref`/`DerefMut` expose the wrapped decoder so call sites are unchanged.
struct WorkerCacheGuard<'c, 's> {
    decoder: EntityDecoder<'c>,
    slot: &'s mut FxHashMap<u32, (f64, f64, f64)>,
    decoder_slot: &'s mut DecoderCaches<'c>,
}

impl<'c, 's> WorkerCacheGuard<'c, 's> {
    fn new(
        mut decoder: EntityDecoder<'c>,
        slot: &'s mut FxHashMap<u32, (f64, f64, f64)>,
        decoder_slot: &'s mut DecoderCaches<'c>,
    ) -> Self {
        decoder.set_point_cache(std::mem::take(slot));
        decoder.set_placement_transform_cache(std::mem::take(&mut decoder_slot.placements));
        decoder.set_linear_basis_cache(std::mem::take(&mut decoder_slot.linear_bases));
        decoder.borrow_representation_context_cache(&mut decoder_slot.contexts);
        Self { decoder, slot, decoder_slot }
    }
}

impl Drop for WorkerCacheGuard<'_, '_> {
    fn drop(&mut self) {
        // Cheap: moves the map header (now warmer), not its entries.
        *self.slot = self.decoder.take_point_cache();
        self.decoder_slot.placements = self.decoder.take_placement_transform_cache();
        self.decoder_slot.linear_bases = self.decoder.take_linear_basis_cache();
        self.decoder.return_representation_context_cache(&mut self.decoder_slot.contexts);
    }
}

impl<'c> std::ops::Deref for WorkerCacheGuard<'c, '_> {
    type Target = EntityDecoder<'c>;
    fn deref(&self) -> &Self::Target {
        &self.decoder
    }
}

impl std::ops::DerefMut for WorkerCacheGuard<'_, '_> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.decoder
    }
}

pub(super) type ConverterJobOutput = (Vec<crate::element::ProducedMesh>, Vec<(crate::RawInstanceOccurrence, crate::element::StyleSource)>);

/// Mesh one job on the calling rayon worker, borrowing that worker's persistent
/// caches by thread index so a shared point list is parsed once per worker for
/// the whole model, not per chunk/part. `.map`/`.flatten_iter()` at the call
/// site keeps the former `flat_map_iter` order; the caches are pure
/// memoization, so meshes are byte-identical.
pub(super) fn run_job(job: &EntityJob, ctx: &PassContext<'_>) -> Vec<crate::element::ProducedMesh> {
    run_job_inner(job, ctx, true, false).0
}
pub(super) fn run_job_for_converter(job: &EntityJob, ctx: &PassContext<'_>, allow_instancing: bool) -> ConverterJobOutput {
    run_job_inner(job, ctx, allow_instancing, true)
}
fn run_job_inner(job: &EntityJob, ctx: &PassContext<'_>, allow_instancing: bool, return_occurrences: bool) -> ConverterJobOutput {
    // A job runs here under whatever lexical resource state this thread
    // already carries: a stolen job inside another caller's scope, or a worker
    // still in a stopped terminal domain, is refused or degraded by it without
    // a fresh `resource::stop`. Record it so the pass is never cached.
    if ifc_lite_geometry::resource::ambient_scope_active() {
        ctx.foreign_resource_scope.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    let run = || {
        with_worker_caches(&ctx.worker_point_caches, &ctx.worker_decoder_caches, |points, decoder| {
            mesh_job(job, ctx, points, decoder, allow_instancing, return_occurrences)
        })
    };
    // Request cancellation reaches the worker explicitly: a job not yet started
    // is skipped, and one already meshing stops at its product's resource checkpoints.
    if ctx.cancel.as_ref().is_some_and(|cancel| cancel.load(std::sync::atomic::Ordering::Acquire)) {
        return (Vec::new(), Vec::new());
    }
    ifc_lite_geometry::resource::with_cancellation(ctx.cancel.clone(), run)
}

fn with_worker_caches<'c, T>(
    point_caches: &WorkerPointCaches,
    decoder_caches: &WorkerDecoderCaches<'c>,
    run: impl FnOnce(&mut FxHashMap<u32, (f64, f64, f64)>, &mut DecoderCaches<'c>) -> T,
) -> T {
    let widx = rayon::current_thread_index().unwrap_or(0) % point_caches.len();
    // `try_lock`, not `lock`: faceted-brep triangulation nests a rayon
    // `par_iter`, so a worker blocked at that nested join can work-steal
    // another element job onto its OWN thread index and re-enter here.
    // `lock()` on the non-reentrant `Mutex` this thread already holds
    // would self-deadlock (regression from the persistent per-worker
    // cache). Each slot is a thread's own index, so `try_lock` only ever
    // fails on that re-entrant steal; the re-entered job uses a throwaway
    // cache instead. Output is byte-identical: the cache is pure
    // memoization of deterministic coordinates, so a miss just re-decodes.
    let mut fallback_cache = FxHashMap::default();
    let mut slot_guard = point_caches[widx].try_lock().ok();
    let worker_point_cache: &mut FxHashMap<u32, (f64, f64, f64)> = match slot_guard.as_deref_mut() {
        Some(cache) => cache,
        None => &mut fallback_cache,
    };
    // Decoder cache slot: the same `try_lock` discipline as
    // the point cache above (#1587). On a re-entrant steal we fall back to a
    // throwaway cache; output stays byte-identical since the cache is pure
    // memoization of a deterministic composition.
    let mut fallback_decoder_cache = DecoderCaches::default();
    let mut decoder_slot_guard = decoder_caches[widx].try_lock().ok();
    let worker_decoder_cache = decoder_slot_guard.as_deref_mut().unwrap_or(&mut fallback_decoder_cache);
    run(worker_point_cache, worker_decoder_cache)
}

/// The per-job router: a fresh one at the pass scale, armed with the model-wide
/// caches (content dedup #1109, brep signatures, IfcMappedItem sources #1623)
/// and, when enabled, the #1623 Phase 2 don't-bake plan and the cut cache.
fn job_router(ctx: &PassContext<'_>, allow_instancing: bool) -> GeometryRouter {
    let mut router = crate::execution::build_router(
        RouterConfig {
            unit_scale: ctx.unit_scale,
            tessellation_quality: ctx.quality,
            rtc_offset: ctx.rtc_offset,
            ..RouterConfig::default()
        },
        crate::execution::SchedulerPolicy::PerJob,
        crate::execution::RouterCaches {
            items: ctx.item_dedup_cache.clone(),
            brep_signatures: ctx.brep_signature_cache.clone(),
            mapped_items: ctx.mapped_item_cache.clone(),
        },
        ctx.material_layers.clone(),
        ctx.instancing_plan.as_ref().filter(|_| allow_instancing),
        ctx.indexed_colour_split_ids.as_ref().filter(|_| allow_instancing),
    );
    // A job already inside a resource scope (stolen into another caller's, or
    // in a stopped terminal domain) can be degraded by it: keep its cuts out of
    // the shared cells (see `run_job`).
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(cache) = ctx.cut_cache.as_ref().filter(|_| !ifc_lite_geometry::resource::ambient_scope_active()) {
        router.enable_cut_cache(cache.clone());
    }
    if ctx.reference_openings {
        router.set_reference_openings(true);
    }
    router
}

fn mesh_job<'c>(
    job: &EntityJob, ctx: &PassContext<'c>,
    worker_point_cache: &mut FxHashMap<u32, (f64, f64, f64)>,
    worker_decoder_cache: &mut DecoderCaches<'c>,
    allow_instancing: bool, return_occurrences: bool,
) -> ConverterJobOutput {
    if ctx.skipped_entity_ids.contains(&job.id) {
        return (Vec::new(), Vec::new());
    }

    let mut local_decoder = ctx.entity_index.decoder(ctx.content).with_strict_reals(); // #7678
    // Seed the unit scales so each fresh decoder skips the O(file) IFCPROJECT scan.
    local_decoder.seed_unit_scales(ctx.unit_scale, ctx.seed_plane_angle_to_radians);
    let mut decoder = WorkerCacheGuard::new(local_decoder, worker_point_cache, worker_decoder_cache);

    let span = crate::execution::JobSpan { id: job.id, start: job.start, end: job.end };
    let entity = match crate::execution::decode_job(&mut decoder, span, crate::execution::SchedulerPolicy::PerJob) {
        Ok(entity) => entity,
        Err(_) => {
            ctx.diag.note_refused_input(decoder.refused_records() > 0);
            return (Vec::new(), Vec::new());
        }
    };

    let local_router = job_router(ctx, allow_instancing);
    let metadata = crate::element::ElementMeshMetadata {
        global_id: job.global_id.clone(),
        name: job.name.clone(),
        presentation_layer: job.presentation_layer.clone(),
        space_zone_properties: job.space_zone_properties.clone(),
    };
    // #957: the scan loop plans type geometry with `SuppressInstanced` (see
    // `plan_type_geometry`), so a synthetic job's map always renders as an
    // orphan: geometry_class 1.
    let kind = match job.representation_map_id {
        Some(rep_map_id) => crate::element::ElementJobKind::TypeProduct {
            rep_maps: vec![(rep_map_id, 1)],
        },
        None => crate::element::ElementJobKind::Product,
    };
    // Per-part faceted-brep phase timing (observability only; Instant traps on
    // wasm32), attributed by `note_point_cache` to parts that touched the point
    // cache (i.e. faceted breps).
    #[cfg(all(feature = "observability", not(target_arch = "wasm32")))]
    let brep_timer = std::time::Instant::now();

    let produced = crate::element::produce_element_meshes_owned_styled(
        &crate::element::ElementMeshJob {
            id: job.id,
            ifc_type: crate::execution::job_type(&entity, ctx.content, span, Some(&job.ifc_type)),
            entity: &entity,
            kind,
            element_color: Some(job.element_color),
            metadata: Some(&metadata),
        },
        // Decided with `element_color` by the appearance step (#10698).
        job.element_style,
        ctx.run.context(),
        // Geometry hashing is a viewer diff feature: off on the native path.
        &crate::element::MeshProductionOptions::default(),
        // Deref-coerces &mut WorkerCacheGuard -> &mut EntityDecoder.
        &mut decoder,
        &local_router,
    );
    // The run never invalidates its own model; it refuses only if a callback
    // replaced the decoder or held an owner. Then it publishes nothing.
    let Ok(mut produced) = produced else {
        let _: Vec<crate::element::ProducedMesh> = super::run_snapshot::refused_by_context();
        return (Vec::new(), Vec::new());
    };
    let failed_items = produced.take_failed_items();
    // `into_parts` gives one source per mesh, in order; they are paired again
    // below once the diagnostics have read the plain output.
    let (mut produced, mut mesh_styles, occurrence_styles) = produced.into_parts();
    let dropped = ctx.drop_non_finite && drop_non_finite(&mut produced.meshes, &mut mesh_styles);

    // The warm cache is moved back to the worker by `WorkerCacheGuard::drop`, on
    // every exit path.
    ctx.diag
        .drain_job(job.id, &local_router, &produced, !failed_items.is_empty(), dropped || decoder.refused_records() > 0);

    ctx.diag.note_point_cache(
        job.id,
        decoder.point_cache_stats(),
        #[cfg(all(feature = "observability", not(target_arch = "wasm32")))]
        brep_timer,
    );
    ctx.diag
        .absorb_produced(job.id, produced.degenerate_triangles_dropped, produced.csg_failures, &failed_items);
    ctx.diag.drain_router(&local_router);

    // #1623 Phase 2: hand this element's don't-bake occurrences to the shared
    // collector (resolved into InstanceRecords later; empty on the flat path).
    let occurrences = if return_occurrences {
        produced.instance_occurrences.into_iter().zip(occurrence_styles).collect()
    } else {
        if !produced.instance_occurrences.is_empty() {
            if let Ok(mut acc) = ctx.raw_instance_collector.lock() {
                acc.extend(produced.instance_occurrences.into_iter().zip(occurrence_styles));
            }
        }
        Vec::new()
    };
    (produced.meshes.into_iter().zip(mesh_styles).map(|(mesh, style)| crate::element::ProducedMesh { mesh, style }).collect(), occurrences)
}

/// Remove the meshes no `f32` vertex buffer holds, each with its style.
/// Returns whether there were any. A vertex stands at `origin + position`: a
/// mesh with its own origin has small positions wherever it is.
fn drop_non_finite(meshes: &mut Vec<crate::MeshData>, styles: &mut Vec<crate::element::StyleSource>) -> bool {
    let in_range = |m: &crate::MeshData| {
        m.positions.chunks(3).all(|p| p.iter().zip(m.origin).all(|(&p, o)| ((o + f64::from(p)) as f32).is_finite()))
    };
    let finite: Vec<bool> = meshes.iter().map(in_range).collect();
    let (mut mesh, mut style) = (finite.iter(), finite.iter());
    meshes.retain(|_| mesh.next() == Some(&true));
    styles.retain(|_| style.next() == Some(&true));
    finite.contains(&false)
}

pub(super) fn build_color_updates_for_jobs(
    jobs: &[EntityJob],
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    content: &[u8],
    entity_index: &ProcessingIndex,
    refused: &mut Vec<u32>,
) -> Vec<(u32, [f32; 4])> {
    let mut decoder = entity_index.decoder(content).with_strict_reals();
    let mut updates: Vec<(u32, [f32; 4])> = Vec::new();
    let operand_styles = crate::element::BooleanOperandStyles::default();

    for job in jobs {
        // #957: synthetic type-only-geometry jobs resolve their colour from the
        // RepresentationMap (a type has no IfcProductDefinitionShape), so the
        // product-definition path below never corrects them. Backfill them here
        // or a deferred IfcStyledItem (fast_first_batch) leaves the orphan type
        // geometry stuck at its fallback colour.
        if let Some(rep_map_id) = job.representation_map_id {
            if let Some(color) = crate::element::resolve_color_for_representation_map(
                rep_map_id,
                geometry_styles,
                &mut decoder,
            ) {
                if color != job.element_color {
                    updates.push((job.id, color));
                }
            }
            continue;
        }
        let Ok(entity) = decoder.decode_at_uncached(job.start, job.end) else {
            continue;
        };
        let Some(product_definition_shape_id) = entity.get_ref(slot::IfcProduct::REPRESENTATION.index()) else {
            continue;
        };
        // The element-level walk ignores operand styles so they cannot reach a
        // sibling item; the item path still colours a boolean by its styled
        // FirstOperand, which one element-wide update can follow only when
        // every drawn item agrees.
        let Some(color) = resolve_element_color_for_product_definition_shape(
            product_definition_shape_id,
            geometry_styles,
            &mut decoder,
        )
        .or_else(|| crate::element::drawn_items_color(&entity, geometry_styles, &operand_styles, &mut decoder))
        else {
            continue;
        };
        if color != job.element_color {
            updates.push((job.id, color));
        }
    }
    refused.extend(decoder.refused_record_ids()); // counted once, in `refused_prepass_records`
    updates
}

#[cfg(test)]
#[path = "jobs_tests.rs"]
mod tests;
