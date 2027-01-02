// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Evict chunk-local placement data without silently losing pending promotions.

use super::core::UnboundedStreamScannerCore;
use super::wire::*;

/// Entries per generation of a non-drawable table. Filling the live one
/// retires it and drops the generation before, so the newest classifications
/// always survive and a table never exceeds twice this. An evicted item is
/// unknown again: only a product that still references it reports a loss,
/// rather than every later classification past a fixed cap (#14048).
const MAX_NON_DRAWABLE: usize = 16_384;
const MAX_DRAWABLE: usize = 16_384;
const NON_DRAWABLE_TABLES: [usize; 4] = [M_NON_DRAWABLE, M_NON_DRAWABLE_OLD, M_SKIPPED_ITEMS, M_SKIPPED_ITEMS_OLD];
const ITEM_CLASS_TABLES: [usize; 8] = [
    M_DRAWABLE_ITEMS, M_DRAWABLE_ITEMS_OLD,
    M_NON_DRAWABLE, M_NON_DRAWABLE_OLD,
    M_SKIPPED_ITEMS, M_SKIPPED_ITEMS_OLD,
    M_FACE_SETS, M_FACE_SETS_OLD,
];

impl UnboundedStreamScannerCore {
    /// Record a drawable representation item (0 for direct geometry, nonzero
    /// map ID for `IfcMappedItem`). Generational eviction keeps the newest
    /// 16,384..32,768 entries alive across chunk boundaries (#15083).
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn classify_drawable(&mut self, id: u32, map_id: u32) {
        if self.m(M_DRAWABLE_ITEMS).len() >= MAX_DRAWABLE {
            self.maps.swap(M_DRAWABLE_ITEMS, M_DRAWABLE_ITEMS_OLD);
            self.m_clear(M_DRAWABLE_ITEMS);
        }
        self.m_put(M_DRAWABLE_ITEMS, id, map_id);
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn drawable_map_id(&self, id: u32) -> Option<u32> {
        self.m_get(M_DRAWABLE_ITEMS, id).or_else(|| self.m_get(M_DRAWABLE_ITEMS_OLD, id))
    }

    /// Record a representation item no body draws (a face draws only for a
    /// structural member). Skipped-body topology uses its own generations.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn classify_non_drawable(&mut self, id: u32, skipped_body: bool, kind: u32) {
        let (live, old) = if skipped_body {
            (M_SKIPPED_ITEMS, M_SKIPPED_ITEMS_OLD)
        } else {
            (M_NON_DRAWABLE, M_NON_DRAWABLE_OLD)
        };
        if self.m(live).len() >= MAX_NON_DRAWABLE {
            self.maps.swap(live, old);
            self.m_clear(live);
        }
        self.m_put(live, id, kind);
    }

    /// A redefinition replaces every earlier representation-item classification of `id`, also as a face set.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn forget_item_class(&mut self, id: u32) {
        for map in ITEM_CLASS_TABLES { self.maps[map].remove(&id); }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn non_drawable_kind(&self, id: u32) -> Option<u32> {
        NON_DRAWABLE_TABLES.into_iter().find_map(|map| self.m_get(map, id))
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn maybe_clear_table(&mut self, m: usize, v1: usize, v2: usize) {
        let over = self.m(m).len() > 16_384
            || (v1 != usize::MAX && self.v(v1).len() > 65_536)
            || (v2 != usize::MAX && self.v(v2).len() > 65_536);
        if over {
            self.m_clear(m);
            if v1 != usize::MAX { self.v_clear(v1); }
            if v2 != usize::MAX { self.v_clear(v2); }
        }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn clear_chunk_scratch(&mut self, out: &mut ChunkOutput) {
        self.m_clear(M_CONTAIN);
        self.v_clear(V_PRODUCTS);
        self.v_clear(V_CONTAIN_IDS);
        self.evict_placement_scratch(out);
        for (m, v1, v2) in [
            (M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS),
            (M_SHAPE_REPS, V_SHAPE_REP_PAIRS, V_SHAPE_REP_ITEMS),
        ] {
            self.maybe_clear_table(m, v1, v2);
        }
    }

    // The transform slabs can go away before a later Body references their
    // items. Keep only IDs, with a separate bound. Older batches that no
    // longer fit become unknown and are reported at product resolution.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn evict_non_drawable(&mut self, map: usize) {
        const MAX_RETAINED: usize = 65_536;
        let (live, history) = self.maps.split_at_mut(M_EVICTED_NON_DRAWABLE);
        let ids = &mut live[map];
        let recent = &mut history[0];
        if ids.len() <= MAX_RETAINED {
            if recent.len() + ids.len() > MAX_RETAINED {
                recent.clear();
            }
            recent.extend(ids.keys().map(|&id| (id, 1)));
        }
        ids.clear();
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn evict_placement_scratch(&mut self, out: &mut ChunkOutput) {
        let points = self.point_slab.len() > 2 * 1024 * 1024
            || self.m(M_POINT_SPANS).len() > 32_768 || self.v(V_POINT_PAIRS).len() > 65_536;
        let dirs = self.dir_slab.len() > 256 * 1024
            || self.m(M_DIR_SPANS).len() > 8_192 || self.v(V_DIR_PAIRS).len() > 16_384;
        let axes = self.m(M_AXES).len() > 16_384 || self.v(V_AXIS_QUADS).len() > 65_536;
        // A full pending set can retain 16,384 pairs at compaction. Allow
        // another 16,384 fresh slots before rebuilding those pairs again.
        // put_pair reuses duplicate IDs, so each slot costs exactly two u32s.
        let pending = self.m(M_PENDING_PLACE).len();
        self.promotions.peak_pending = self.promotions.peak_pending.max(pending);
        let places = self.m(M_PLACEMENTS).len() > 16_384 + self.promotions.peak_pending
            || self.v(V_PLACE_PAIRS).len() > 65_536;
        if !(points || dirs || axes || places) { return; }

        // Both lists are bounded by the 16,384 pending IDs. A forward reference
        // without a definition has nothing to lose and stays in the pending set.
        let mut keep = Vec::new();
        let mut lost = Vec::new();
        for &id in self.m(M_PENDING_PLACE).keys() {
            if self.is_shared_settled(id) { continue; }
            let Some((parent, axis)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, id) else { continue; };
            if let Some(slot) = self.m_get(M_AXES, axis) {
                let start = slot as usize * 4;
                let quad = &self.v(V_AXIS_QUADS)[start..start + 4];
                if axes || (points && self.m(M_POINT_SPANS).contains_key(&quad[0]))
                    || (dirs && quad[1..3].iter().any(|d| self.m(M_DIR_SPANS).contains_key(d)))
                {
                    lost.push(id);
                    continue;
                }
            }
            if places { keep.push((id, parent, axis, self.promotions.counted.contains(&id))); }
        }
        for id in lost {
            self.forget_pending(id);
            // Always record the omission so a later redefinition of a non-root
            // shared placement still retries promotion after compaction.
            // Unpublished placements leave products with prodUnresolvedParent
            // for late lookup; only an already-published placement invalidated
            // by a redefinition loses its replacement matrix (#15083).
            let newly_omitted = self.record_omitted_shared_placement(id);
            if newly_omitted
                && self.m_get(M_SHARED_PLACE, id).is_some()
                && !self.promotions.counted.contains(&id)
            {
                out.truncated_record_count += 1;
            }
        }
        if places {
            self.clear_local_placements();
            self.promotions.peak_pending = keep.len();
            for (id, parent, axis, counted) in keep {
                self.store_placement(id, parent, axis, counted);
            }
        }
        if axes {
            self.evict_non_drawable(M_AXES);
            self.v_clear(V_AXIS_QUADS);
        }
        if points {
            self.point_slab.clear();
            self.evict_non_drawable(M_POINT_SPANS);
            self.v_clear(V_POINT_PAIRS);
        }
        if dirs {
            self.dir_slab.clear();
            self.evict_non_drawable(M_DIR_SPANS);
            self.v_clear(V_DIR_PAIRS);
        }
    }
}
