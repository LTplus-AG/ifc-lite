// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rayon task granularity for the element loop in `process`.

use super::{job::EntityJob, jobs::run_job, pass::PassContext};
use crate::types::mesh::MeshData;
use rayon::prelude::*;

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
