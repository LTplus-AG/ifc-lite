// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source-schema attribute layout and the IfcGridAxis -> IfcGrid inverse.
//!
//! The canonical [`crate::IfcType`] is the IFC4X3 universe, but an entity's
//! attribute POSITIONS are defined by the schema the file declares. Most
//! geometry entities share one layout across IFC2X3/IFC4/IFC4X3, so readers
//! index them directly; the few that moved (IfcGridPlacement gained the
//! inherited `PlacementRelTo` in IFC4X2) must ask here instead of hard-coding
//! an offset, or an IFC2X3/IFC4 file is read one slot out (#6232 F2).

use super::{EntityDecoder, EntityIndexStore, EntityScanner};
use crate::generated::schema_registry::SchemaVersion;
use crate::slot::{SchemaSlot, Slot};
use rustc_hash::FxHashMap;
use std::sync::{Arc, OnceLock, Weak};

/// Non-owning identity of the entity index `Arc` whose `IfcSite` placements
/// were memoized in [`GridAxisIndex`]. Holding a [`Weak`] prevents both
/// reference cycles (for columnar/dense indexes that own their `GridAxisIndex`)
/// and address-reuse ABA collisions while the cache entry lives.
#[derive(Debug)]
pub(super) enum SitePlacementOwner {
    Hash(Weak<crate::EntityIndex>),
    Columnar(Weak<crate::ColumnarEntityIndex>),
    Dense(Weak<crate::DenseEntityIndex>),
}

impl SitePlacementOwner {
    pub(super) fn from_store(store: &EntityIndexStore) -> Self {
        match store {
            EntityIndexStore::Hash(a) => Self::Hash(Arc::downgrade(a)),
            EntityIndexStore::Columnar(a) => Self::Columnar(Arc::downgrade(a)),
            EntityIndexStore::Dense(a) => Self::Dense(Arc::downgrade(a)),
        }
    }

    #[inline]
    pub(super) fn matches(&self, store: &EntityIndexStore) -> bool {
        match (self, store) {
            (Self::Hash(w), EntityIndexStore::Hash(a)) => std::ptr::eq(w.as_ptr(), Arc::as_ptr(a)),
            (Self::Columnar(w), EntityIndexStore::Columnar(a)) => {
                std::ptr::eq(w.as_ptr(), Arc::as_ptr(a))
            }
            (Self::Dense(w), EntityIndexStore::Dense(a)) => {
                std::ptr::eq(w.as_ptr(), Arc::as_ptr(a))
            }
            _ => false,
        }
    }
}

/// Source-scoped, lazily built `IfcGridAxis` id -> owning `IfcGrid` id map,
/// and the source's `IfcSite` placement ids
/// ([`EntityDecoder::is_site_placement`]).
///
/// Opaque and shareable: every decoder over one source may hold the same
/// `Arc<GridAxisIndex>` ([`EntityDecoder::set_grid_axis_index`]), so the one
/// scan that builds it is paid once per source rather than once per
/// per-element decoder. The columnar and dense entity indexes carry one and
/// install it with themselves.
#[derive(Debug, Default)]
pub struct GridAxisIndex {
    pub(super) axis_owners: OnceLock<(Option<SitePlacementOwner>, FxHashMap<u32, u32>)>,
    pub(super) site_placements: OnceLock<(SitePlacementOwner, Vec<u32>)>,
}

impl EntityDecoder<'_> {
    /// The EXPRESS schema this source declares in its `FILE_SCHEMA` header,
    /// read from a bounded header window on first use and cached. `None` when
    /// no declared identifier names a bundled schema family.
    pub(crate) fn schema_version(&mut self) -> Option<SchemaVersion> {
        if let Some(cached) = self.schema_version_cache {
            return cached;
        }
        let version =
            crate::parser::header::first_declared_schema(self.content, SchemaVersion::from_file_schema);
        self.schema_version_cache = Some(version);
        version
    }

    /// Position of `attribute` in `entity_name`'s record under this source's
    /// schema. A source whose schema is undeclared or unknown is read with the
    /// canonical IFC4X3 layout (the same universe [`crate::IfcType`] uses).
    /// `None` when the entity or attribute does not exist in that schema, e.g.
    /// `IfcGridPlacement.PlacementRelTo` on IFC2X3/IFC4.
    pub fn attribute_index(&mut self, entity_name: &str, attribute: &str) -> Option<usize> {
        let schema = self.schema_version().unwrap_or(SchemaVersion::Ifc4x3);
        schema.attribute(entity_name, attribute).map(|slot| slot.index)
    }

    /// Resolve a moving [`SchemaSlot`] against this source's schema: the
    /// declared `FILE_SCHEMA`, or IFC4X3 when it is undeclared or unknown (the
    /// same default as [`Self::attribute_index`]). `None` when that schema
    /// has no such attribute, e.g. `IfcLinearPlacement.RelativePlacement` in
    /// an IFC4X2 file.
    ///
    /// The header is read once and cached, so this is a branch and an array
    /// index; still resolve it once outside any per-entity loop.
    pub fn slot<K>(&mut self, slot: SchemaSlot<K>) -> Option<Slot<K>> {
        slot.at(self.schema_version().unwrap_or(SchemaVersion::Ifc4x3))
    }

    /// [`Self::slot`] for a reader that must keep working on a file whose
    /// declared schema predates the entity: an `IFC4`-labelled export that
    /// carries `IfcAlignment` (the IFC4X1 draft) or `IfcLinearPlacement` (IFC4X3)
    /// has no declared layout to follow. When the declared schema does not
    /// declare the slot's entity at all, the slot is resolved as `fallback`
    /// lays it out; otherwise this is exactly [`Self::slot`]. The caller names
    /// the layout such files have always been read with.
    pub fn slot_or<K>(&mut self, slot: SchemaSlot<K>, fallback: SchemaVersion) -> Option<Slot<K>> {
        let declared = self.schema_version().unwrap_or(SchemaVersion::Ifc4x3);
        slot.at(if slot.entity_declared_in(declared) { declared } else { fallback })
    }

    /// The `IfcGrid` that lists `axis_id` among its `UAxes`/`VAxes`/`WAxes`
    /// (the inverse `PartOfU`/`PartOfV`/`PartOfW`). An axis claimed by more
    /// than one grid resolves to the first in file order.
    ///
    /// Built by one scan over the source the first time a caller asks (nothing
    /// asks unless it met an IFC2X3/IFC4 grid placement), into this decoder's
    /// [`GridAxisIndex`], which may be shared across decoders of one source.
    pub fn grid_of_axis(&mut self, axis_id: u32) -> Option<u32> {
        const GRID_AXIS_SLOTS: [usize; 3] = [
            crate::slot::IfcGrid::U_AXES.index(),
            crate::slot::IfcGrid::V_AXES.index(),
            crate::slot::IfcGrid::W_AXES.index(),
        ];
        let mut publish = false;
        if !self.has_injected_overrides() {
            if let Some((owner, owners)) = self.grid_axis_index.axis_owners.get() {
                let matches = match owner {
                    Some(owner) => {
                        self.entity_index.as_ref().is_some_and(|idx| owner.matches(idx))
                    }
                    None => {
                        self.entity_index.is_none()
                            || (self.trusted_prepopulated_grid_axis_index
                                && self.source_bundle.is_some())
                    }
                };
                if matches {
                    return owners.get(&axis_id).copied();
                }
            } else {
                publish = true;
            }
        }
        let owners = self.build_grid_axis_owners(&GRID_AXIS_SLOTS);
        let result = owners.get(&axis_id).copied();
        if publish {
            let owner = self
                .entity_index
                .as_ref()
                .map(SitePlacementOwner::from_store);
            let _ = self.grid_axis_index.axis_owners.set((owner, owners));
        }
        result
    }

    /// Share one source's [`GridAxisIndex`] with this decoder. The index must
    /// belong to this decoder's source bytes; installing a columnar or dense
    /// entity index installs that index's own.
    pub fn set_grid_axis_index(&mut self, index: Arc<GridAxisIndex>) {
        self.execution_owner.changed();
        self.revoke_cache_authority();
        self.trusted_prepopulated_grid_axis_index = index
            .axis_owners
            .get()
            .is_some_and(|(owner, _)| owner.is_none());
        self.grid_axis_index = index;
    }

    fn build_grid_axis_owners(&self, axis_slots: &[usize]) -> FxHashMap<u32, u32> {
        let mut owners = FxHashMap::default();
        let has_overrides = self.has_injected_overrides();
        let mut seen_grid_overrides: Vec<u32> = Vec::new();
        let mut record_grid = |id: u32, grid: &crate::DecodedEntity| {
            if grid.ifc_type != crate::IfcType::IfcGrid {
                return;
            }
            for &slot in axis_slots {
                for axis in grid.get_refs(slot).unwrap_or_default() {
                    owners.entry(axis).or_insert(id);
                }
            }
        };

        if let Some(index) = self.entity_index.as_ref() {
            let mut scanner = EntityScanner::new(self.content);
            while let Some((id, type_name, start, end)) = scanner.next_entity() {
                // Raw keyword slice; STEP keywords are case-insensitive (#4497).
                let is_override = has_overrides && self.is_injected_override(id);
                if !is_override && !type_name.eq_ignore_ascii_case("IFCGRID") {
                    continue;
                }
                let Some(indexed) = index.lookup(id) else {
                    continue;
                };
                if !span_matches_indexed_record(self.content, indexed, (start, end)) {
                    continue;
                }
                if is_override {
                    if let Some(entity) = self.cache.get(&id) {
                        if entity.ifc_type == crate::IfcType::IfcGrid {
                            seen_grid_overrides.push(id);
                            record_grid(id, entity);
                        }
                    }
                    continue;
                }
                if let Ok(grid) = self.decode_at_uncached(start, end) {
                    record_grid(id, &grid);
                }
            }
        } else {
            // `EntityScanner` yields records in strictly increasing `start`
            // order. `entry_pos` (`FxHashMap<u32, u32>`, sharing `owners`'s
            // type) tracks each active id's latest slot in `entries`, with
            // amortized compaction bounding storage (`end == 0` = override).
            let mut entry_pos: FxHashMap<u32, u32> = FxHashMap::default();
            let mut entries: Vec<(u32, usize, usize)> = Vec::new();
            let mut scanner = EntityScanner::new(self.content);
            while let Some((id, type_name, start, end)) = scanner.next_entity() {
                let record_end = if has_overrides && self.is_injected_override(id) {
                    self.cache
                        .get(&id)
                        .is_some_and(|e| e.ifc_type == crate::IfcType::IfcGrid)
                        .then_some(0)
                } else {
                    type_name.eq_ignore_ascii_case("IFCGRID").then_some(end)
                };
                if let Some(record_end) = record_end {
                    let pos = u32::try_from(entries.len())
                        .expect("grid record count exceeds u32::MAX");
                    entries.push((id, start, record_end));
                    entry_pos.insert(id, pos);
                } else if !entry_pos.is_empty() {
                    entry_pos.remove(&id);
                }
                if entries.len() >= 64 && entries.len() >= entry_pos.len().saturating_mul(2) {
                    let mut write = 0usize;
                    for read in 0..entries.len() {
                        let (eid, _, _) = entries[read];
                        if entry_pos.get(&eid).copied() == Some(read as u32) {
                            entries[write] = entries[read];
                            entry_pos.insert(eid, write as u32);
                            write += 1;
                        }
                    }
                    entries.truncate(write);
                }
            }
            for (pos, (id, start, end)) in entries.into_iter().enumerate() {
                if entry_pos.get(&id).copied() != Some(pos as u32) {
                    continue;
                }
                if end > 0 {
                    if let Ok(grid) = self.decode_at_uncached(start, end) {
                        record_grid(id, &grid);
                    }
                } else if let Some(entity) = self.cache.get(&id) {
                    seen_grid_overrides.push(id);
                    record_grid(id, entity);
                }
            }
        }

        if let Some(prov) = self.cache_provenance.as_deref() {
            seen_grid_overrides.sort_unstable();
            let mut extra: Vec<u32> = Vec::new();
            for &id in &prov.injected_ids {
                if seen_grid_overrides.binary_search(&id).is_err()
                    && self
                        .cache
                        .get(&id)
                        .is_some_and(|e| e.ifc_type == crate::IfcType::IfcGrid)
                {
                    extra.push(id);
                }
            }
            extra.sort_unstable();
            for id in extra {
                if let Some(entity) = self.cache.get(&id) {
                    record_grid(id, entity);
                }
            }
        }
        owners
    }
}

/// True when `indexed` names the same single STEP record as `scanned`, allowing
/// leading or trailing STEP whitespace and `/* ... */` comments (as stored by
/// `SparseSource::install`) while rejecting distinct duplicate occurrences.
fn span_matches_indexed_record(
    content: &[u8],
    indexed: (usize, usize),
    scanned: (usize, usize),
) -> bool {
    if indexed == scanned {
        return true;
    }
    let (idx_start, idx_end) = indexed;
    let (start, end) = scanned;
    idx_start <= start
        && end <= idx_end
        && content.get(idx_start..start).is_some_and(is_step_trivia)
        && content.get(end..idx_end).is_some_and(is_step_trivia)
}

fn is_step_trivia(bytes: &[u8]) -> bool {
    crate::parser::skip_step_trivia(bytes, 0) == Some(bytes.len())
}

#[cfg(test)]
mod tests {
    use super::GridAxisIndex;
    use crate::{ColumnarEntityIndex, EntityDecoder};
    use std::sync::Arc;

    fn source(schema: &str) -> String {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
#1=IFCGRIDAXIS('A',$,.T.);\n#2=IFCGRIDAXIS('1',$,.T.);\n#3=IFCGRIDAXIS('X',$,.T.);\n\
#9=IfcGrid('g',$,$,$,$,$,$,(#1),(#2),$);\nENDSEC;\nEND-ISO-10303-21;\n"
        )
    }

    #[test]
    fn grid_placement_layout_follows_the_declared_schema() {
        for (schema, rel_to, location, ref_dir) in [
            ("IFC2X3", None, Some(0), Some(1)),
            ("IFC4", None, Some(0), Some(1)),
            ("IFC4X3_ADD2", Some(0), Some(1), Some(2)),
            ("NOT_A_SCHEMA", Some(0), Some(1), Some(2)),
        ] {
            let content = source(schema);
            let mut decoder = EntityDecoder::new(&content);
            assert_eq!(
                decoder.attribute_index("IfcGridPlacement", "PlacementRelTo"),
                rel_to,
                "{schema}"
            );
            assert_eq!(
                decoder.attribute_index("IfcGridPlacement", "PlacementLocation"),
                location,
                "{schema}"
            );
            assert_eq!(
                decoder.attribute_index("IfcGridPlacement", "PlacementRefDirection"),
                ref_dir,
                "{schema}"
            );
        }
    }

    #[test]
    fn grid_of_axis_is_the_inverse_of_the_grid_axis_lists() {
        let content = source("IFC4");
        let mut decoder = EntityDecoder::new(&content);
        assert_eq!(decoder.grid_of_axis(1), Some(9), "U axis");
        assert_eq!(decoder.grid_of_axis(2), Some(9), "V axis");
        assert_eq!(decoder.grid_of_axis(3), None, "an axis no grid lists");
    }

    #[test]
    fn grid_axis_owners_are_shared_through_the_columnar_index() {
        let content = source("IFC2X3");
        let index = Arc::new(ColumnarEntityIndex::from_scan(content.as_bytes()).unwrap());
        let mut first = EntityDecoder::with_arc_columnar_index(&content, index.clone());
        assert_eq!(first.grid_of_axis(1), Some(9));
        drop(first);
        assert!(
            index.grid_axis_index.axis_owners.get().is_some(),
            "built once per source, not per decoder"
        );
        let mut second = EntityDecoder::with_arc_columnar_index(&content, index);
        assert_eq!(second.grid_of_axis(2), Some(9));
    }

    #[test]
    fn a_shared_grid_axis_index_is_built_once_across_decoders() {
        let content = source("IFC4");
        let shared = Arc::new(GridAxisIndex::default());
        let mut first = EntityDecoder::new(&content);
        first.set_grid_axis_index(shared.clone());
        assert_eq!(first.grid_of_axis(1), Some(9));
        assert!(shared.axis_owners.get().is_some());
        // A second decoder over the same source reads the shared map; prove it
        // by handing it a source with no grid at all.
        let empty = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\nENDSEC;\n";
        let mut second = EntityDecoder::new(empty);
        second.set_grid_axis_index(shared);
        assert_eq!(second.grid_of_axis(2), Some(9));
    }
}
