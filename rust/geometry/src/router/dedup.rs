// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Content deduplication and mapped-instance materialization policy.

use super::{
    content_hash, GeometryRouter, ItemDedupCache, ItemDedupCacheState, MappedInstancePlan,
    DEDUP_EXTRA_OVERRIDE,
};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use rustc_hash::FxHashSet;
use std::sync::Arc;

impl GeometryRouter {
    /// Arm content-dedup with a NEW empty cache. Used by the model constructors
    /// (`with_units*`) where this router owns the only reference; multi-router
    /// callers (native pool, wasm batches) should build ONE shared cache via
    /// [`Self::new_dedup_cache`] and inject it into every router with
    /// [`Self::enable_content_dedup_shared`] so the cache persists across them.
    pub(super) fn arm_content_dedup(&mut self) {
        self.execution_owner.changed();
        self.item_dedup_cache = Some(Self::new_dedup_cache());
    }

    /// A fresh empty shared item-dedup cache, to be cloned into every per-element /
    /// per-batch router of ONE loaded model so they all dedup against it. Keep one
    /// per model: the key is a per-model entity-structure hash, and the cached
    /// meshes bake in this model's unit scale / tessellation quality.
    pub fn new_dedup_cache() -> ItemDedupCache {
        Arc::new(ItemDedupCacheState::default())
    }

    /// Whether content-dedup covers EXTRA item types beyond the proven default
    /// set (faceset / surface-model families). `item_signature`'s generic byte
    /// walk is already complete for them, so this is pure additive build savings
    /// on models that repeat tessellated geometry — but it pays a hash on every
    /// such item, so it stays OFF by default until corpus-validated (low-reuse
    /// models would pay the hash for no payback, the #1177 trap). Opt in with
    /// `IFC_LITE_DEDUP_EXTRA=1` or [`Self::set_build_dedup_extra_override`].
    /// Default OFF keeps native==wasm identical.
    pub fn build_dedup_extra_enabled() -> bool {
        match DEDUP_EXTRA_OVERRIDE.load(std::sync::atomic::Ordering::Acquire) {
            0 => return false,
            1 => return true,
            _ => {}
        }
        static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ON.get_or_init(|| std::env::var("IFC_LITE_DEDUP_EXTRA").as_deref() == Ok("1"))
    }

    /// Test-only: force [`Self::build_dedup_extra_enabled`] on/off (`None` = env).
    pub fn set_build_dedup_extra_override(v: Option<bool>) {
        let raw = match v { None => -1, Some(false) => 0, Some(true) => 1 };
        crate::output_policy::mutate(|| DEDUP_EXTRA_OVERRIDE.store(raw, std::sync::atomic::Ordering::Release));
    }

    /// Inject a shared item-dedup cache (see [`Self::new_dedup_cache`]) into this
    /// router. All routers given the SAME `Arc` dedup against one cache, so
    /// byte-identical geometry is meshed once across the whole model regardless of
    /// how elements are partitioned across threads or batches.
    pub fn enable_content_dedup_shared(&mut self, cache: ItemDedupCache) {
        self.execution_owner.changed();
        self.item_dedup_cache = Some(cache);
    }

    /// Arm the #1623 Phase 2 don't-bake instancing plan (see [`MappedInstancePlan`])
    /// on this router. Requires a shared mapped-item cache to be enabled too — the
    /// don't-bake instance placeholders rely on the source being meshed once into it
    /// (the orphan-recovery template at finalize reads it). Leaving it unset keeps
    /// every occurrence materializing (byte-identical flat output).
    pub fn enable_output_instancing(&mut self, plan: MappedInstancePlan) {
        self.output_instancing_plan = Some(plan);
    }

    /// The armed don't-bake plan, if any (see [`Self::enable_output_instancing`]).
    pub(crate) fn output_instancing_plan(&self) -> Option<&MappedInstancePlan> {
        self.output_instancing_plan.as_ref()
    }

    /// Arm the #858 don't-bake exclusion set: geometry-item ids of mapped sources
    /// whose single solid carries an `IfcIndexedColourMap`. Such a source is routed
    /// to the flat materialize (per-palette split) instead of don't-bake, so its
    /// occurrences keep the per-triangle palette (an instance placeholder would
    /// collapse it to one colour). Armed alongside [`Self::enable_output_instancing`]
    /// when the model has any indexed-colour maps; unset ⇒ no exclusion.
    pub fn enable_indexed_colour_split_guard(&mut self, ids: Arc<FxHashSet<u32>>) {
        self.indexed_colour_split_ids = Some(ids);
    }

    /// Keep source hygiene index-only for the elements meshed until this is
    /// called again with `false`, because a caller will map their triangles back
    /// to source faces by index (#858's per-triangle colour split). Returns the
    /// previous setting so a caller can restore it.
    pub fn set_preserve_triangle_order(&self, on: bool) -> bool {
        self.preserve_triangle_order.replace(on)
    }

    /// Whether `geometry_id` is a mapped-source solid carrying an `IfcIndexedColourMap`
    /// (see [`Self::enable_indexed_colour_split_guard`]) — such a source must not
    /// don't-bake, so its per-triangle palette survives the flat split.
    pub(crate) fn is_indexed_colour_split_source(&self, geometry_id: u32) -> bool {
        self.indexed_colour_split_ids
            .as_ref()
            .is_some_and(|ids| ids.contains(&geometry_id))
    }

    /// Select the #1623 Phase 3 batch-local template mode (see
    /// [`super::RouterConfig::instancing_batch_local`]). The WASM per-batch path sets this so each
    /// batch materializes its OWN first-seen template per source and stays a
    /// self-contained shard; the native path leaves it off (global min-id template).
    /// Every call advances the execution generation, including equal values.
    pub fn set_instancing_batch_local(&mut self, on: bool) {
        self.execution_owner.changed();
        self.config.instancing_batch_local = on;
    }

    /// Whether batch-local template selection is active (see the field doc).
    #[inline]
    pub(crate) fn instancing_batch_local(&self) -> bool {
        self.config.instancing_batch_local
    }

    /// Batch-local don't-bake template decision: returns `true` (materialize as the
    /// batch-local template) the FIRST time this router sees `source_id`, `false`
    /// (don't-bake) every time after. Idempotent per source within one router/batch.
    pub(crate) fn mark_source_materialized_if_first(&self, source_id: u32) -> bool {
        self.instanced_sources_materialized
            .borrow_mut()
            .insert(source_id)
    }

    /// Disable content-dedup (drops the cache reference so `item_dedup_key`
    /// returns `None` and meshing is never skipped). Test/bench helper for an A/B
    /// against the deduped path.
    pub fn disable_content_dedup(&mut self) {
        self.execution_owner.changed();
        self.item_dedup_cache = None;
    }

    /// Number of unique item meshes cached by content-dedup so far — the reuse the
    /// pipeline recovered (vs. the meshed-item count). Diagnostics.
    pub fn dedup_unique_count(&self) -> usize {
        self.item_dedup_cache
            .as_ref()
            .map(|c| c.meshes.lock().unwrap_or_else(|e| e.into_inner()).len())
            .unwrap_or(0)
    }

    /// Number of unique `IfcRepresentationMap` sources meshed into the SHARED
    /// mapped-item cache so far (0 when no shared cache is injected — the RefCell
    /// fallback isn't counted). Diagnostics, mirroring [`Self::dedup_unique_count`];
    /// used by the #1623 A/B test to confirm the shared cache actually captured
    /// sources (so a cross-router hit is genuinely exercised, not a no-op).
    pub fn mapped_shared_unique_count(&self) -> usize {
        self.shared_mapped_item_cache
            .as_ref()
            .map(|c| c.lock().unwrap_or_else(|e| e.into_inner()).len())
            .unwrap_or(0)
    }

    /// Content-routing key for an element: a 128-bit structural hash of its WHOLE
    /// representation subtree (the `Representation` attribute, e.g. an
    /// `IfcProductDefinitionShape`), or `None` if it has no geometry. Two elements
    /// with byte-identical geometry — even renumbered — share a key, so a host can
    /// route them to the same worker; combined with the per-worker dedup cache the
    /// geometry is then meshed once per worker. Meshing-free (decode + fold) and
    /// reuses the per-router signature memo so shared sub-entities are hashed once.
    ///
    /// (A per-instance shape-representation wrapper can make this finer than the
    /// per-ITEM dedup unit, but a true 4-router simulation showed that costs
    /// essentially no extra meshing — 1.01× — because the shared items still land
    /// on one worker, so the simpler whole-representation hash is used.)
    pub fn geometry_routing_key(&self, element: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<u128> {
        let rep = crate::representation::structural::product_shape_id(element)?;
        let mut memo = self.content_sig_memo.borrow_mut();
        let mut refused = self.content_hash_oversized_ref_drops.borrow_mut();
        Some(content_hash::item_signature(decoder, rep, &mut memo, &mut refused))
    }
}
