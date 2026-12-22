// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `EntityDecoder`'s cache management.
//!
//! Split from `decoder.rs` under the house rule (AGENTS.md). These are one
//! cohesive concern — what is retained, what is handed across rayon workers,
//! and what a caller may drop to bound memory — and they read better together
//! than scattered among the decode paths that populate them.

use rustc_hash::FxHashMap;
use std::sync::Arc;

use super::{EntityDecoder, EntityIndexStore};
use crate::DecodedEntity;

impl EntityDecoder<'_> {
    /// #3987: validate an indexed record fully, but materialize only a string
    /// attribute. Discovery must not allocate discarded property/reference trees.
    /// Honor both requested-id and parsed-id memoized values without adding any.
    pub(crate) fn decode_string_by_id_transient(
        &mut self, id: u32, attribute: usize,
    ) -> crate::Result<Option<String>> {
        if self.entity_index.is_some() {
            if let Some(entity) = self.cache.get(&id) {
                return Ok(entity.get_string(attribute).map(str::to_owned));
            }
        } else {
            if self.is_injected_override(id) {
                if let Some(entity) = self.cache.get(&id) {
                    return Ok(entity.get_string(attribute).map(str::to_owned));
                }
            }
            self.build_index();
            if let Some(entity) = self.cache.get(&id) {
                return Ok(entity.get_string(attribute).map(str::to_owned));
            }
        }
        let (start, end) = self.entity_index.as_ref().and_then(|index| index.lookup(id))
            .ok_or_else(|| {
                self.note_missing(id);
                crate::Error::parse(0, format!("Entity #{} not found", id))
            })?;
        // The SAME parser checks unused fields too. A malformed tail must fail
        // even when Name was already readable or the parsed id is memoized.
        let (parsed_id, _, tokens) = self.parse_at(start, end, "decode_at_uncached")?;
        if !self.is_injected_override(parsed_id)
            && self
                .entity_index
                .as_ref()
                .is_some_and(|index| index.lookup(parsed_id) == Some((start, end)))
        {
            if let Some(entity) = self.cache.get(&parsed_id) {
                return Ok(entity.get_string(attribute).map(str::to_owned));
            }
        }
        // A literal string, or a typed one (`IFCLABEL('x')`) that `get_string`
        // sees through (F3c); every other token is no string, unbuilt.
        Ok(match tokens.get(attribute) {
            Some(
                token @ (crate::parser::Token::String(_) | crate::parser::Token::TypedValue(..)),
            ) => crate::AttributeValue::from_token(token).as_string().map(str::to_owned),
            _ => None,
        })
    }

    #[inline]
    pub(crate) fn is_injected_override(&self, id: u32) -> bool {
        self.cache_provenance.is_some() && self.is_injected_override_slow(id)
    }

    #[inline]
    pub(crate) fn has_injected_overrides(&self) -> bool {
        self.cache_provenance.is_some() && self.has_injected_overrides_slow()
    }

    #[inline]
    pub(crate) fn unverified_span(&self, id: u32) -> Option<(usize, usize)> {
        self.cache_provenance
            .as_deref()
            .and_then(|prov| prov.unverified_spans.get(&id).copied())
    }

    #[inline]
    pub(crate) fn drop_provenance_if_empty(&mut self) {
        if self
            .cache_provenance
            .as_deref()
            .is_some_and(|prov| prov.unverified_spans.is_empty() && prov.injected_ids.is_empty())
        {
            self.cache_provenance = None;
        }
    }

    /// Reconcile `self.cache` against the newly installed `self.entity_index`:
    /// keep explicit injected overrides and entries whose originating span
    /// matches `new_index.lookup(id)`, evict everything else, and clear
    /// `unverified_spans` so indexed decoders carry zero span-map overhead.
    pub(crate) fn reconcile_cache_on_index_change(
        &mut self,
        prev_index: Option<EntityIndexStore>,
    ) {
        let Some(new_index) = self.entity_index.as_ref() else {
            return;
        };
        if !self.cache.is_empty() {
            let mut prev_unverified = self
                .cache_provenance
                .as_mut()
                .map(|prov| std::mem::take(&mut prov.unverified_spans));
            let injected = self.cache_provenance.as_deref().map(|prov| &prov.injected_ids);
            self.cache.retain(|&id, _| {
                if injected.is_some_and(|set| set.contains(&id)) {
                    return true;
                }
                let old_span = prev_unverified
                    .as_mut()
                    .and_then(|map| map.remove(&id))
                    .or_else(|| prev_index.as_ref().and_then(|idx| idx.lookup(id)));
                old_span.is_some() && new_index.lookup(id) == old_span
            });
        } else if let Some(prov) = self.cache_provenance.as_mut() {
            prov.unverified_spans.clear();
        }
        self.drop_provenance_if_empty();
    }

    /// Reconcile cached entities and clear derived memos that may have been
    /// populated from earlier duplicate spans before lazy `build_index()`.
    /// Preserves `point_cache`, which cannot be populated before an index
    /// exists except via explicit worker cache hoisting (`set_point_cache`).
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn invalidate_on_lazy_index_build(&mut self) {
        if self.cache.is_empty()
            && self.cache_provenance.is_none()
            && self.placement_transform_cache.is_empty()
            && self.linear_basis_cache.is_empty()
            && self.project_id_cache.is_none()
            && (self.unit_scales_seeded
                || (self.length_unit_scale_cache.is_none()
                    && self.plane_angle_to_radians_cache.is_none()))
            && self.styled_item_index.get().is_none()
            && self.representation_contexts.is_empty()
        {
            return;
        }
        self.invalidate_on_index_change_slow(None, false);
    }

    /// Reconcile cached entities and clear id-keyed point, placement,
    /// linear-basis, project/unit-scale, and local styled-item memos that may
    /// reference replaced spans.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn invalidate_on_index_replace(
        &mut self,
        prev_index: Option<EntityIndexStore>,
    ) {
        if prev_index.is_none()
            && self.cache.is_empty()
            && self.cache_provenance.is_none()
            && self.point_cache.is_empty()
            && self.placement_transform_cache.is_empty()
            && self.linear_basis_cache.is_empty()
            && self.project_id_cache.is_none()
            && (self.unit_scales_seeded
                || (self.length_unit_scale_cache.is_none()
                    && self.plane_angle_to_radians_cache.is_none()))
            && self.styled_item_index.get().is_none()
            && self.representation_contexts.is_empty()
        {
            return;
        }
        self.invalidate_on_index_change_slow(prev_index, true);
    }

    #[cold]
    #[inline(never)]
    fn invalidate_on_index_change_slow(
        &mut self,
        prev_index: Option<EntityIndexStore>,
        clear_point_cache: bool,
    ) {
        self.reconcile_cache_on_index_change(prev_index);
        self.bump_derived_cache_revision();
        if clear_point_cache {
            self.point_cache.clear();
        }
        self.placement_transform_cache.clear();
        self.linear_basis_cache.clear();
        self.project_id_cache = None;
        if !self.unit_scales_seeded {
            self.length_unit_scale_cache = None;
            self.plane_angle_to_radians_cache = None;
        }
        self.styled_item_index = std::sync::OnceLock::new();
        self.clear_derived_state();
    }

    /// Drain the populated cache out of this decoder for sharing across
    /// rayon tasks. After calling this, the decoder is empty (cache
    /// moved out); callers typically then drop the decoder.
    ///
    /// Note: this raw drain discards per-entry byte-span provenance, and
    /// reinjecting the map via [`Self::inject_shared_cache`] grants spanless
    /// override authority. Use [`Self::drain_source_cache`] /
    /// [`Self::inject_source_cache`] to preserve span provenance.
    pub fn drain_cache(&mut self) -> FxHashMap<u32, Arc<DecodedEntity>> {
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        self.clear_derived_state();
        self.clear_provenance_and_override_memos();
        std::mem::take(&mut self.cache)
    }

    /// Clear all caches to free memory
    pub fn clear_cache(&mut self) {
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        self.cache.clear();
        self.clear_provenance_and_override_memos();
        self.point_cache.clear();
        self.placement_transform_cache.clear();
        self.linear_basis_cache.clear();
        self.clear_derived_state();
    }

    /// Clear only the decoded-entity cache, keeping the placement memo.
    ///
    /// For a caller that drains on a size trigger while resolving placements.
    /// The two caches have very different value per byte: an entry in the
    /// entity cache saves one re-decode of one entity, while an entry in the
    /// placement memo can save re-walking a chain that thousands of elements
    /// share — a site or building transform is resolved once and read by every
    /// product under it. Dropping the memo to bound the entity cache trades the
    /// expensive one away to bound the cheap one, and does it invisibly: output
    /// stays correct and large models simply get slower.
    pub fn clear_entity_cache(&mut self) {
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        self.cache.clear();
        self.clear_provenance_and_override_memos();
        self.clear_derived_state();
    }

    /// Clear only the point coordinate cache (used after BREP preprocessing).
    /// The entity cache is preserved for subsequent geometry processing.
    pub fn clear_point_cache(&mut self) {
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        self.point_cache.clear();
    }

    /// Move the CartesianPoint coordinate cache OUT of this decoder, leaving it
    /// empty. Paired with [`Self::set_point_cache`] to hoist the cache across the
    /// per-element decoders a single worker builds within one batch: the cache is
    /// pure memoization of `content` + point id -> coords, so reusing it across
    /// elements is byte-identical (speed only). Cheap: moves the map header, not
    /// its contents.
    pub fn take_point_cache(&mut self) -> FxHashMap<u32, (f64, f64, f64)> {
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        std::mem::take(&mut self.point_cache)
    }

    /// Trusted-input compatibility API; revokes coherent source authority.
    /// Install a previously-accumulated point cache (see [`Self::take_point_cache`]).
    /// Does not reset the hit/miss counters, which stay per-decoder so each job's
    /// [`Self::point_cache_stats`] reflect only that job's activity.
    pub fn set_point_cache(&mut self, cache: FxHashMap<u32, (f64, f64, f64)>) {
        self.revoke_cache_authority();
        self.execution_owner.changed();
        self.point_cache = cache;
    }

    /// `(hits, misses)` served by [`Self::get_polyloop_coords_cached`] over this
    /// decoder's lifetime. A hit is a CartesianPoint served from the cache; a miss
    /// is one parsed for the first time. Non-zero hits after processing more than
    /// one faceted part with a shared point list prove cross-element memoization.
    pub fn point_cache_stats(&self) -> (u64, u64) {
        (self.point_cache_hits, self.point_cache_misses)
    }

    /// Move the placement-transform memo OUT of this decoder, leaving it empty.
    /// Paired with [`Self::set_placement_transform_cache`] to hoist the cache
    /// across the per-element decoders a single worker builds within one batch,
    /// exactly like [`Self::take_point_cache`]. The memo is a pure function of
    /// `content` + placement id (deterministic `parent * local` composition), so
    /// reusing it across elements is byte-identical (speed only). Cheap: moves
    /// the map header, not its contents.
    pub fn take_placement_transform_cache(&mut self) -> FxHashMap<u32, [f64; 16]> {
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        std::mem::take(&mut self.placement_transform_cache)
    }

    /// Trusted-input compatibility API; revokes coherent source authority.
    /// Install a previously-accumulated placement-transform memo (see
    /// [`Self::take_placement_transform_cache`]).
    pub fn set_placement_transform_cache(&mut self, cache: FxHashMap<u32, [f64; 16]>) {
        self.revoke_cache_authority();
        self.execution_owner.changed();
        self.placement_transform_cache = cache;
    }

    /// Read a memoized placement world transform by placement id. Returns a copy
    /// (`[f64; 16]` is `Copy`) so the caller can drop the borrow before
    /// reconstructing its `Matrix4`. The array is the opaque column-major layout
    /// written by [`Self::cache_placement_transform`].
    pub fn get_placement_transform_cached(&self, id: u32) -> Option<[f64; 16]> {
        self.placement_transform_cache.get(&id).copied()
    }

    /// Memoize a placement world transform under its placement id.
    ///
    /// `resolve_chain` also files the world frame of the `IfcGrid` owning an
    /// IFC2X3/IFC4 grid placement under that grid's `IfcGridAxis` id; entity
    /// ids are unique, so the two key sets never collide.
    ///
    /// This is an unconditional insert, and last write wins. It does not
    /// validate `transform`, does not compare it against any entry already held
    /// for `id`, and has no way to tell a complete world transform from a
    /// partial one — nothing in this crate computes placement transforms, so
    /// nothing here can.
    ///
    /// Whether the memo is a pure function of the placement id is therefore a
    /// property of the CALLERS, not of this method. `ifc_lite_geometry::
    /// placement::resolve_chain` owes it: it stores only fully composed,
    /// unscaled local/linear/grid transforms, in file units, column-major, and
    /// never an error. Its walk has no depth cap, so a stored entry cannot
    /// depend on where a walk entered the chain (#3012, D27). A caller
    /// that breaks that discipline does not fail here — it makes whichever
    /// reader happens to query the id first decide the answer for every reader
    /// after it, including across workers via
    /// [`Self::take_placement_transform_cache`].
    pub fn cache_placement_transform(&mut self, id: u32, transform: [f64; 16]) {
        self.placement_transform_cache.insert(id, transform);
    }

    /// Read a memoized linear-placement basis curve payload by curve entity id.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn get_linear_basis_cached(
        &self,
        id: u32,
    ) -> Option<Arc<dyn std::any::Any + Send + Sync>> {
        self.linear_basis_cache.get(&id).cloned()
    }

    /// Memoize a deterministic linear-placement basis curve payload by curve id.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn cache_linear_basis(
        &mut self,
        id: u32,
        entry: Arc<dyn std::any::Any + Send + Sync>,
    ) {
        self.linear_basis_cache.insert(id, entry);
    }

    /// Move the linear-placement basis curve memo out of this decoder.
    pub fn take_linear_basis_cache(
        &mut self,
    ) -> FxHashMap<u32, Arc<dyn std::any::Any + Send + Sync>> {
        if self.linear_basis_cache.is_empty() {
            return FxHashMap::default();
        }
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        std::mem::take(&mut self.linear_basis_cache)
    }

    /// Install a previously-accumulated linear-placement basis curve memo.
    pub fn set_linear_basis_cache(
        &mut self,
        cache: FxHashMap<u32, Arc<dyn std::any::Any + Send + Sync>>,
    ) {
        // Installing an empty memo into an already-empty decoder changes no
        // cached state, so source authority stays intact.
        if cache.is_empty() && self.linear_basis_cache.is_empty() {
            return;
        }
        self.revoke_cache_authority();
        self.execution_owner.changed();
        self.linear_basis_cache = cache;
    }

    /// Get cache size
    pub fn cache_size(&self) -> usize {
        self.cache.len()
    }
}

#[cfg(test)]
#[path = "transient_projection_tests.rs"]
mod transient_projection_tests;
