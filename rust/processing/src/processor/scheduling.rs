// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rayon task granularity for the element loop in `process`.

use rayon::prelude::*;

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
