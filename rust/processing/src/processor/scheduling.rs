// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rayon task granularity for the element loop in `process`.

use super::{
    job::EntityJob,
    jobs::{run_job, run_job_for_converter},
    pass::PassContext,
    request::ProcessingRequest,
    sink::{JobConverter, JobMesh, JobOutput},
};
use crate::mesh_frame::MeshCoordinateSpace;
use crate::style::SpecularMaterial;
use crate::types::mesh::MeshData;
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::any::Any;
use std::sync::Arc;

/// High tag bit identifying direct-solid `rep_identity` values in `item_dedup_cache`.
const DIRECT_SOLID_TAG: u128 = 1u128 << 127;

/// Arm the #1623 don't-bake plan. With a converter, every copy of a repeated
/// mapped source becomes an occurrence (template id `0` matches no entity), so
/// hiding the lowest id never breaks the rest. `SiteLocal` stays flat as before.
pub(super) fn build_instancing_plan(
    req: &ProcessingRequest,
    coord_space: MeshCoordinateSpace,
    mapped_item_plan: FxHashMap<u32, (u32, u32)>,
    has_converter: bool,
) -> Option<ifc_lite_geometry::MappedInstancePlan> {
    (req.instancing && (req.retain_meshes || has_converter) && coord_space != MeshCoordinateSpace::SiteLocal)
        .then(|| {
            Arc::new(
                mapped_item_plan
                    .into_iter()
                    .filter(|(_, (count, _))| *count >= 2)
                    .map(|(id, (count, template))| (id, (count, if has_converter { 0 } else { template })))
                    .collect::<FxHashMap<u32, (u32, u32)>>(),
            )
        })
}

pub(super) struct ConvertedChunk {
    pub(super) items: Vec<Box<dyn Any + Send>>,
    pub(super) meshes: usize,
    pub(super) vertices: usize,
    pub(super) triangles: usize,
}

struct ConvertedJob {
    item: Option<Box<dyn Any + Send>>,
    meshes: usize,
    vertices: usize,
    triangles: usize,
}

fn lookup_mesh_source(mesh: &MeshData, ctx: &PassContext<'_>) -> Option<Arc<ifc_lite_geometry::Mesh>> {
    let inst = mesh.instance.as_ref()?;
    if !inst.instanceable || inst.canonical_transform.is_some() {
        return None;
    }
    if inst.rep_identity & DIRECT_SOLID_TAG != 0 {
        ctx.item_dedup_cache.get_by_rep_identity(inst.rep_identity)
    } else {
        let source_id = inst.rep_identity as u32;
        ctx.mapped_item_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&source_id)
            .cloned()
    }
}

fn convert_job(
    job: &EntityJob,
    ctx: &PassContext<'_>,
    finishes: Option<&FxHashMap<u32, SpecularMaterial>>,
    converter: &JobConverter,
) -> ConvertedJob {
    let (mut raw_meshes, raw_occurrences) = run_job_for_converter(job, ctx, true);
    let mut occurrences = Vec::with_capacity(raw_occurrences.len());
    if !raw_occurrences.is_empty() {
        let mut missing_source = false;
        {
            let map = ctx
                .mapped_item_cache
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            for (occ, style) in raw_occurrences {
                let Some(source) = map.get(&(occ.rep_identity as u32)).cloned() else {
                    missing_source = true;
                    break;
                };
                let finish = finishes.and_then(|f| f.get(&style.style()?).copied());
                occurrences.push((occ, source, finish));
            }
        }
        if missing_source {
            // Source was not cached (e.g. multi-part or CSG-budget trip): bake
            // this copy flat as meshes so it is never dropped.
            occurrences.clear();
            raw_meshes = run_job_for_converter(job, ctx, false).0;
        }
    }

    let mut nmeshes = occurrences.len();
    let mut nverts = 0usize;
    let mut ntris = 0usize;
    for (_, src, _) in &occurrences {
        nverts += src.vertex_count();
        ntris += src.triangle_count();
    }
    let mut meshes = Vec::with_capacity(raw_meshes.len());
    for p in raw_meshes {
        nmeshes += 1;
        nverts += p.mesh.vertex_count();
        ntris += p.mesh.triangle_count();
        let finish = finishes.and_then(|f| f.get(&p.style.style()?).copied());
        let source = lookup_mesh_source(&p.mesh, ctx);
        meshes.push(JobMesh { mesh: p.mesh, finish, source });
    }
    if meshes.is_empty() && occurrences.is_empty() {
        return ConvertedJob { item: None, meshes: 0, vertices: 0, triangles: 0 };
    }
    ConvertedJob {
        item: Some(converter(JobOutput { meshes, occurrences })),
        meshes: nmeshes,
        vertices: nverts,
        triangles: ntris,
    }
}

fn collect_converted(results: Vec<ConvertedJob>) -> ConvertedChunk {
    let mut items = Vec::with_capacity(results.len());
    let (mut meshes, mut vertices, mut triangles) = (0, 0, 0);
    for job in results {
        if let Some(item) = job.item {
            items.push(item);
        }
        meshes += job.meshes;
        vertices += job.vertices;
        triangles += job.triangles;
    }
    ConvertedChunk { items, meshes, vertices, triangles }
}

/// Like [`run_accepted_chunk`], but converts each job's produced output inside
/// the worker thread via `converter`, preserving identical task & cut-cache order.
pub(super) fn run_accepted_converted_chunk(
    jobs: &mut [EntityJob],
    ctx: &PassContext<'_>,
    finishes: Option<&FxHashMap<u32, SpecularMaterial>>,
    converter: &JobConverter,
) -> Option<ConvertedChunk> {
    let mark = ctx.cancel.as_ref().map(|_| {
        ctx.raw_instance_collector
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    });
    let short_chunk = jobs.len() <= 1
        || rayon::current_num_threads() <= 1
        || (jobs.len() <= 8 && ctx.content.len() < 48 * 1024);
    #[cfg(not(target_arch = "wasm32"))]
    let use_inline = ctx.cut_cache.is_none() || ifc_lite_geometry::resource::ambient_scope_active();
    #[cfg(target_arch = "wasm32")]
    let use_inline = true;
    let results = if short_chunk && use_inline && rayon::current_thread_index().is_some() {
        jobs.iter().map(|job| convert_job(job, ctx, finishes, converter)).collect()
    } else {
        #[cfg(not(target_arch = "wasm32"))]
        let out = if let Some(cache) = &ctx.cut_cache {
            cut_group_tasks(jobs, cache, |job| convert_job(job, ctx, finishes, converter))
        } else {
            element_tasks(jobs).map(|job| convert_job(job, ctx, finishes, converter)).collect()
        };
        #[cfg(target_arch = "wasm32")]
        let out = element_tasks(jobs).map(|job| convert_job(job, ctx, finishes, converter)).collect();
        out
    };
    if let (Some(cancel), Some(mark)) = (&ctx.cancel, mark) {
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            ctx.raw_instance_collector
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .truncate(mark);
            return None;
        }
    }
    Some(collect_converted(results))
}

/// One chunk's jobs, in job order, split for the sink: the meshes, and the
/// source of each one's colour (#10698), the same length and order. The sink
/// takes plain meshes, so the pairs are split here, once, and the pass emits
/// the two lists chunk for chunk.
pub(super) fn run_chunk(jobs: &mut [EntityJob], ctx: &PassContext<'_>) -> (Vec<MeshData>, Vec<crate::element::StyleSource>) {
    let short_chunk = jobs.len() <= 1
        || rayon::current_num_threads() <= 1
        || (jobs.len() <= 8 && ctx.content.len() < 48 * 1024);
    // The serial shortcut keeps the current worker's resource scope. An
    // outside caller must use the scheduler to observe worker-local stops.
    #[cfg(not(target_arch = "wasm32"))]
    let use_inline = ctx.cut_cache.is_none() || ifc_lite_geometry::resource::ambient_scope_active();
    #[cfg(target_arch = "wasm32")]
    let use_inline = true;
    if short_chunk && use_inline && rayon::current_thread_index().is_some() {
        return jobs
            .iter()
            .flat_map(|job| run_job(job, ctx))
            .map(|produced| (produced.mesh, produced.style))
            .unzip();
    }
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(cache) = &ctx.cut_cache {
        return cut_group_tasks(jobs, cache, |job| run_job(job, ctx))
            .into_iter()
            .flatten()
            .map(|produced| (produced.mesh, produced.style))
            .unzip();
    }
    element_tasks(jobs)
        .map(|job| run_job(job, ctx))
        .flatten_iter()
        .collect::<Vec<_>>()
        .into_iter()
        .map(|produced| (produced.mesh, produced.style))
        .unzip()
}

/// [`run_chunk`], or `None` when the request was cancelled while it ran. The
/// kernels degraded such a chunk, so it is dropped whole, including the
/// instance occurrences it collected, which finalize would otherwise rebuild
/// as orphan meshes. Chunks run one at a time, so everything past the mark is
/// this chunk's.
pub(super) fn run_accepted_chunk(jobs: &mut [EntityJob], ctx: &PassContext<'_>) -> Option<(Vec<MeshData>, Vec<crate::element::StyleSource>)> {
    let Some(cancel) = &ctx.cancel else { return Some(run_chunk(jobs, ctx)) };
    let collector = &ctx.raw_instance_collector;
    let mark = collector.lock().unwrap_or_else(std::sync::PoisonError::into_inner).len();
    let chunk = run_chunk(jobs, ctx);
    if !cancel.load(std::sync::atomic::Ordering::Acquire) {
        return Some(chunk);
    }
    collector.lock().unwrap_or_else(std::sync::PoisonError::into_inner).truncate(mark);
    None
}

/// One element per rayon task: rayon otherwise runs each thread's range of elements
/// in sequence, so a range holding a few void-heavy elements strands one core.
pub(super) fn element_tasks<T: Sync>(jobs: &[T]) -> impl IndexedParallelIterator<Item = &T> {
    jobs.par_iter().with_max_len(1)
}

/// Keep a representative and its copies in the same group within a chunk.
/// Independent jobs and independent groups can still run concurrently. Output
/// slots retain the original chunk order, including representatives moved ahead
/// of a copy in a prioritized chunk.
#[cfg(not(target_arch = "wasm32"))]
pub(super) fn cut_group_tasks<T: Send>(
    jobs: &[super::job::EntityJob],
    cache: &ifc_lite_geometry::CutCache,
    run: impl Fn(&super::job::EntityJob) -> T + Sync,
) -> Vec<T> {
    let mut outputs = (0..jobs.len()).map(|_| None).collect::<Vec<_>>();
    let mut groups = rustc_hash::FxHashMap::<u32, Vec<_>>::default();
    let mut independent = Vec::new();
    for (job, output) in jobs.iter().zip(&mut outputs) {
        match cache.representative(job.id) {
            Some(rep) => groups.entry(rep).or_default().push((job, output)),
            None => independent.push((job, output)),
        }
    }
    rayon::join(
        || independent.into_par_iter().with_max_len(1).for_each(|(job, output)| *output = Some(run(job))),
        || groups.into_par_iter().for_each(|(rep, mut members)| {
            if let Some(index) = members.iter().position(|(job, _)| job.id == rep) {
                let (job, output) = members.swap_remove(index);
                *output = Some(run(job));
            }
            members.into_par_iter().for_each(|(job, output)| *output = Some(run(job)));
        }),
    );
    outputs.into_iter().map(|output| output.expect("each element job ran")).collect()
}

#[cfg(test)]
#[path = "scheduling_tests.rs"]
mod tests;
