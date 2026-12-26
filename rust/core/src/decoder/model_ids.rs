// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Model-level ids located once per decoder by the project locator's byte
//! search and cached: the project, and the `ObjectPlacement`s of the sites.

use super::EntityDecoder;
use crate::parser::{keyword_eq, EntityScanner};
use crate::slot;

impl EntityDecoder<'_> {
    /// The model's `IFCPROJECT` express id: the first in file order, `None`
    /// when the file has none. Located once per decoder by the one locator
    /// ([`crate::find_project_id`], a SIMD keyword search) and cached, so
    /// the unit-scale resolvers share it.
    ///
    /// The byte search misses a legal `IFCPROJECT (` or `#1 /* c */ =` and
    /// can accept a record-shaped decoy in a string; the entity scan these
    /// resolvers used before does neither. So a candidate is kept only when
    /// the index holds it as an `IFCPROJECT`, else that scan decides
    /// ([`crate::project_locator::scan_for_project_id`]).
    pub fn project_id(&mut self) -> Option<u32> {
        if let Some(cached) = self.project_id_cache {
            return cached;
        }
        let located = crate::project_locator::find_project_id(self.content).filter(|&id| self.record_is(id, "IFCPROJECT"));
        let id = located.or_else(|| crate::project_locator::scan_for_project_id(self.content));
        self.project_id_cache = Some(id);
        id
    }

    /// Every live `IFCPROJECT` express id in source order, confirmed against
    /// the index's exact record start offset so string decoys (even naming a
    /// real project id elsewhere in the file) and mixed trivia/comments cannot
    /// drop or reorder projects.
    pub fn project_ids(&mut self) -> Vec<u32> {
        if self.entity_index.is_none() {
            self.build_index();
        }
        let mut ids = Vec::new();
        let mut seen = rustc_hash::FxHashSet::default();
        if let Some(candidates) = crate::project_locator::fast_project_record_spans(self.content) {
            let mut all_matched = true;
            for (id, start) in candidates {
                if self.indexed_span_start(id) == Some(start) && self.record_is(id, "IFCPROJECT") {
                    if seen.insert(id) {
                        ids.push(id);
                    }
                } else {
                    all_matched = false;
                    break;
                }
            }
            if all_matched {
                return ids;
            }
            ids.clear();
            seen.clear();
        }
        for (id, start) in crate::project_locator::scan_for_project_spans(self.content) {
            if self.indexed_span_start(id) == Some(start)
                && self.record_is(id, "IFCPROJECT")
                && seen.insert(id)
            {
                ids.push(id);
            }
        }
        ids
    }

    fn indexed_span_start(&self, id: u32) -> Option<usize> {
        self.entity_index.as_ref()?.lookup(id).map(|(start, _)| start)
    }

    /// Whether `placement_id` is the `ObjectPlacement` of an `IfcSite`. The
    /// sites come from the project locator's byte search, each confirmed as
    /// an `IFCSITE` record before its placement counts; when it confirms none,
    /// an entity scan decides, as for the project. A file without a site
    /// answers false for every id.
    pub fn is_site_placement(&mut self, placement_id: u32) -> bool {
        // Isolate override-backed decoders from the shared GridAxisIndex cache
        // so injected IfcSite overrides neither contaminate clean decoders
        // sharing the same index nor read another decoder's canonical answer.
        if self.has_injected_overrides() {
            return self.locate_site_placements().contains(&placement_id);
        }
        // Kept beside the grid axes in the source-scoped index, so decoders
        // recreated per batch over one source locate the sites once — scoped to
        // the exact entity-index Arc that produced the cached placements.
        if let Some((owner, ids)) = self.grid_axis_index.site_placements.get() {
            if self.entity_index.as_ref().is_some_and(|idx| owner.matches(idx)) {
                return ids.contains(&placement_id);
            }
            return self.locate_site_placements().contains(&placement_id);
        }
        let placements = self.locate_site_placements();
        let result = placements.contains(&placement_id);
        if let Some(index) = self.entity_index.as_ref() {
            let owner = super::schema_layout::SitePlacementOwner::from_store(index);
            let _ = self.grid_axis_index.site_placements.set((owner, placements));
        }
        result
    }

    fn locate_site_placements(&mut self) -> Vec<u32> {
        let mut sites = crate::project_locator::find_site_ids(self.content);
        sites.retain(|&id| self.record_is(id, "IFCSITE"));
        if sites.is_empty() {
            sites = crate::project_locator::scan_for_site_ids(self.content);
            sites.retain(|&id| self.record_is(id, "IFCSITE"));
        }
        let placement = slot::IfcProduct::OBJECT_PLACEMENT.index();
        let mut placements = Vec::new();
        for id in sites {
            if self.is_injected_override(id) {
                continue;
            }
            if let Ok(entity) = self.decode_by_id(id) {
                if entity.ifc_type == crate::IfcType::IfcSite {
                    if let Some(p) = entity.get_ref(placement) {
                        placements.push(p);
                    }
                }
            }
        }
        if let Some(prov) = self.cache_provenance.as_deref() {
            for &id in &prov.injected_ids {
                if let Some(entity) = self.cache.get(&id) {
                    if entity.ifc_type == crate::IfcType::IfcSite {
                        if let Some(p) = entity.get_ref(placement) {
                            placements.push(p);
                        }
                    }
                }
            }
        }
        placements
    }

    /// Whether the index holds `id` as a `keyword` record: the check that
    /// confirms a byte-search hit.
    fn record_is(&mut self, id: u32, keyword: &str) -> bool {
        self.get_raw_bytes(id)
            .and_then(|raw| EntityScanner::new(raw).next_entity())
            .is_some_and(|(_, kind, _, _)| keyword_eq(kind, keyword))
    }
}
