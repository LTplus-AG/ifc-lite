// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The visibility filters (`hidden`, `isolated`, `hidden_types`): one decision
//! for the pass, which does not mesh an excluded product, and for the
//! exporters, which do not write one.

use super::job::EntityJob;
use super::pass::PassContext;
use rustc_hash::FxHashSet;

/// Which products an export keeps, by express id and by IFC class.
///
/// The lists are hashed once per export rather than scanned per mesh.
#[derive(Debug, Clone)]
pub struct ElementFilter {
    pub(crate) hidden: FxHashSet<u32>,
    pub(crate) isolated: Option<FxHashSet<u32>>,
    pub(crate) hidden_types: FxHashSet<String>,
}

impl ElementFilter {
    /// `isolated: Some(empty)` is an ACTIVE filter that keeps nothing, never
    /// the same as `None` (no filter).
    pub fn new(hidden: &[u32], isolated: Option<&[u32]>, hidden_types: &[String]) -> Self {
        Self {
            hidden: hidden.iter().copied().collect(),
            isolated: isolated.map(|ids| ids.iter().copied().collect()),
            hidden_types: hidden_types.iter().cloned().collect(),
        }
    }

    /// Whether the element `express_id` of class `ifc_type` passes the filters.
    pub fn keeps(&self, express_id: u32, ifc_type: &str) -> bool {
        !self.hidden.contains(&express_id)
            && self.isolated.as_ref().is_none_or(|ids| ids.contains(&express_id))
            && !self.hidden_types.contains(ifc_type)
    }

    /// Whether no list is set, so every product passes.
    pub fn keeps_everything(&self) -> bool {
        self.hidden.is_empty() && self.isolated.is_none() && self.hidden_types.is_empty()
    }
}

impl PassContext<'_> {
    /// Skip every job `filter` excludes, except a host whose cut a kept copy
    /// reuses (the representative of its cut cache group): without it the copy
    /// would be cut afresh and round differently.
    ///
    /// The jobs stay in the schedule. Taking them out would move the chunk
    /// boundaries, and with them which copies share a chunk with their
    /// representative.
    pub(super) fn skip_excluded(&mut self, filter: Option<&ElementFilter>, jobs: &[EntityJob]) {
        let Some(filter) = filter else { return };
        #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
        let mut needed: FxHashSet<u32> =
            jobs.iter().filter(|job| filter.keeps(job.id, job.ifc_type.name())).map(|job| job.id).collect();
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(cache) = &self.cut_cache {
            let representatives: Vec<u32> = needed.iter().filter_map(|&id| cache.representative(id)).collect();
            needed.extend(representatives);
        }
        self.skipped_entity_ids.extend(jobs.iter().map(|job| job.id).filter(|id| !needed.contains(id)));
    }
}
