// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a mesh's triangles came from: authored surfaces, or the result of a
//! boolean item (#14343, #14344).
//!
//! An authored surface can resolve corners below the kernel's snap grid, and
//! source cleanup keeps them. A boolean result carries sub-grid triangles too,
//! but there they are cut remnants. Some collapse in the winding pass's
//! coarser vertex merge, so a boolean result keeps the grid-based cleanup.
//!
//! The mark is one flag per item. It travels beside the mesh, not in it:
//! [`Mesh`] is a public, exhaustively constructible struct, and the content
//! caches hand one mesh to every item with equal geometry. Anything whose
//! origin is not known counts as a boolean result.

use crate::router::{GeometryRouter, ProcessorOrigin};
use crate::Mesh;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType, MAX_MAPPED_ITEM_DEPTH};
use rustc_hash::{FxHashMap, FxHashSet};
use std::ops::Range;

/// The index ranges of one accumulated mesh that are not authored. Empty, and
/// so unallocated, for every element without a boolean item.
#[derive(Debug, Default)]
pub(crate) struct SourceOrigin {
    cut: Vec<Range<usize>>,
    /// Index count accounted for; any other count makes the origin unknown.
    len: usize,
}

impl SourceOrigin {
    /// Record the indices `before..after` that merging one item appended.
    pub(crate) fn record(&mut self, before: usize, after: usize, authored: bool) {
        if before != self.len {
            return; // an unrecorded step: `len` stays behind, origin unknown
        }
        self.len = after;
        if !authored {
            push_range(&mut self.cut, before..after);
        }
    }

    /// Remap recorded ranges after compacting `prev_len` indices down to
    /// `new_len` by dropping the triangles in `dropped` (and any trailing
    /// incomplete triangle).
    #[cold]
    #[inline(never)]
    pub(crate) fn remap_dropped_triangles(
        &mut self,
        prev_len: usize,
        new_len: usize,
        dropped: &FxHashSet<u32>,
    ) {
        if self.len != prev_len {
            // Origin was already unknown; prevent shrinking `mesh.indices` from
            // accidentally matching the stale `self.len`.
            self.cut.clear();
            self.len = usize::MAX;
            return;
        }
        if self.cut.is_empty() {
            self.len = new_len;
            return;
        }
        let mut cursor = RangeCursor(&self.cut);
        let mut next_cut = Vec::new();
        let mut out = 0usize;
        let tri_count = prev_len / 3;
        for tri in 0..tri_count {
            if dropped.contains(&(tri as u32)) {
                continue;
            }
            if cursor.contains(tri * 3) {
                push_range(&mut next_cut, out..out + 3);
            }
            out += 3;
        }
        debug_assert_eq!(out, new_len);
        self.cut = next_cut;
        self.len = out;
    }

    /// Whether every triangle of `mesh` is known to be authored.
    pub(crate) fn all_authored(&self, mesh: &Mesh) -> bool {
        self.len == mesh.indices.len() && self.cut.is_empty()
    }

    /// Source cleanup of `mesh`, each triangle by its own origin.
    /// Returns whether it kept a sub-grid corner.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(crate) fn clean(&self, mesh: &mut Mesh) -> bool {
        let cut: usize = self.cut.iter().map(Range::len).sum();
        if self.len != mesh.indices.len() || cut == self.len {
            mesh.clean_degenerate_watertight();
            false
        } else {
            mesh.clean_source_surface(&self.cut)
        }
    }
}

/// Append `range`, joined to the last one when they touch.
fn push_range(ranges: &mut Vec<Range<usize>>, range: Range<usize>) {
    match ranges.last_mut() {
        Some(last) if last.end == range.start => last.end = range.end,
        _ => ranges.push(range),
    }
}

/// Membership in sorted ranges, asked at ascending positions.
#[derive(Default)]
pub(crate) struct RangeCursor<'a>(pub(crate) &'a [Range<usize>]);

impl RangeCursor<'_> {
    pub(crate) fn contains(&mut self, at: usize) -> bool {
        while self.0.first().is_some_and(|range| range.end <= at) {
            self.0 = &self.0[1..];
        }
        self.0.first().is_some_and(|range| range.start <= at)
    }
}

/// Decides per representation item whether its whole mesh is authored.
#[derive(Default)]
pub(crate) struct ItemOrigins {
    /// Mapped sources already decided. One still being read is `false`, so a
    /// cyclic source is not authored.
    sources: FxHashMap<u32, bool>,
    /// Source items read, bounded like the walk itself.
    read: usize,
}

impl ItemOrigins {
    /// Whether `item` is meshed without a boolean. A mapped item is authored
    /// when every item of its source is. The answer comes from the file, not
    /// from the walk, so a mapped-source cache hit cannot change it.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(crate) fn authored(&mut self, item: &DecodedEntity, router: &GeometryRouter, decoder: &mut EntityDecoder)
        -> bool {
        self.item(item, router, decoder, 0)
    }

    fn item(&mut self, item: &DecodedEntity, router: &GeometryRouter, decoder: &mut EntityDecoder, depth: u32)
        -> bool {
        if item.ifc_type != IfcType::IfcMappedItem {
            return plain_item_authored(&item.ifc_type, router);
        }
        let Some(source) = item.get_ref(slot::IfcMappedItem::MAPPING_SOURCE.index()) else { return false };
        if let Some(&known) = self.sources.get(&source) {
            return known;
        }
        if depth >= MAX_MAPPED_ITEM_DEPTH {
            return false;
        }
        self.sources.insert(source, false);
        let authored = self.source(source, router, decoder, depth).unwrap_or(false);
        self.sources.insert(source, authored);
        authored
    }

    /// `None` when the source cannot be read.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn source(&mut self, source: u32, router: &GeometryRouter, decoder: &mut EntityDecoder, depth: u32)
        -> Option<bool> {
        let map = decoder.decode_by_id(source).ok()?;
        let representation = map.get_ref(slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index())?;
        let representation = decoder.decode_by_id(representation).ok()?;
        for member in representation.get(slot::IfcRepresentation::ITEMS.index())?.as_list()? {
            self.read += 1;
            if self.read > crate::representation::MAX_WALK_LEVELS as usize {
                return None;
            }
            let item = decoder.decode_by_id(member.as_entity_ref()?).ok()?;
            if !self.item(&item, router, decoder, depth + 1) {
                return Some(false);
            }
        }
        Some(true)
    }
}

/// Whether a plain item of this type is meshed without a boolean. A type
/// without a processor adds no geometry of its own, or is a structural
/// member's face; a caller's own processor may do anything.
pub(crate) fn plain_item_authored(ifc_type: &IfcType, router: &GeometryRouter) -> bool {
    !matches!(ifc_type, IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult | IfcType::IfcCsgSolid)
        && matches!(router.processor_origin(ifc_type), None | Some(ProcessorOrigin::Builtin))
}

#[cfg(test)]
#[path = "source_origin_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "source_split_tests.rs"]
mod split_tests;
