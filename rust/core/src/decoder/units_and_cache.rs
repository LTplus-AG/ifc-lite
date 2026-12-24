// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit scale resolution, reference lookup, and entity cache injection for [`EntityDecoder`].

use super::EntityDecoder;
use crate::error::{Error, Result};
use crate::schema_gen::{AttributeValue, DecodedEntity};
use rustc_hash::FxHashMap;
use std::sync::Arc;

impl EntityDecoder<'_> {
    /// Already resolved (or seeded) length and plane-angle multipliers. A
    /// geometry cache probe must not scan the project or diagnose a unit
    /// that the selected processor would never have read.
    pub fn cached_unit_scales(&self) -> Option<(f64, f64)> {
        Some((self.cached_length_unit_scale()?, self.cached_plane_angle_to_radians()?))
    }

    /// A cached unit scale when it still answers for this decoder's mode: a
    /// seeded one always does; a resolved one only under the `strict_reals`
    /// mode it was resolved in. A lossless read keeps a value (an unusable
    /// length factor, a unit record holding `1.E400`) that a strict read
    /// refuses, so a decoder switched to strict must resolve again.
    #[inline]
    fn cached_unit_scale(&self, cache: Option<f64>, resolved_strict: bool) -> Option<f64> {
        cache.filter(|_| self.unit_scales_seeded || resolved_strict == self.strict_reals)
    }

    #[inline]
    fn cached_length_unit_scale(&self) -> Option<f64> {
        self.cached_unit_scale(self.length_unit_scale_cache, self.length_unit_scale_strict)
    }

    #[inline]
    fn cached_plane_angle_to_radians(&self) -> Option<f64> {
        self.cached_unit_scale(self.plane_angle_to_radians_cache, self.plane_angle_strict)
    }

    /// Multiplier that converts file plane-angle units to radians.
    ///
    /// Lazy-resolved on first call by locating IFCPROJECT and reading
    /// its IFCUNITASSIGNMENT. Cached for subsequent calls. Returns `1.0`
    /// when no plane-angle unit is declared (IFC spec default = RADIAN).
    ///
    /// Use this at curve-sampling time wherever an `IfcParameterValue` is
    /// interpreted as an angle (IfcCircle / IfcEllipse trim parameters).
    /// Without it, `value.to_radians()` is correct only for DEGREE files
    /// and silently shrinks arcs on RADIAN files (issue #820).
    pub fn plane_angle_to_radians(&mut self) -> f64 {
        if let Some(cached) = self.cached_plane_angle_to_radians() {
            return cached;
        }

        let project_id = self.project_id();

        let scale = match project_id {
            Some(pid) => crate::units::extract_plane_angle_to_radians(self, pid).unwrap_or(1.0),
            None => 1.0,
        };
        self.plane_angle_to_radians_cache = Some(scale);
        self.plane_angle_strict = self.strict_reals;
        scale
    }

    /// Multiplier that converts file length units to metres (1.0 for metre
    /// files, 0.001 for millimetre files, …). Lazy-resolved on first call by
    /// locating IFCPROJECT and reading its IFCUNITASSIGNMENT, then cached.
    /// Returns `1.0` when no length unit is declared.
    ///
    /// Use this to express an *absolute* metric tolerance in file units —
    /// e.g. a curve-tessellation chord-deviation budget that stays constant in
    /// millimetres whether the file is authored in mm or m.
    pub fn length_unit_scale(&mut self) -> f64 {
        if let Some(cached) = self.cached_length_unit_scale() {
            return cached;
        }

        let project_id = self.project_id();

        // #7678: a lossless (data) decoder keeps main's value; a strict
        // (geometry) one counts an unusable declared factor and returns 1.0
        // only as a tolerance basis: every geometry path that meshes refuses
        // the unit itself (`LengthUnit::for_geometry`).
        let scale = match project_id.map(|pid| crate::units::resolve_length_unit(self, pid)) {
            Some(Ok(unit)) => match unit.unusable_factor {
                Some(factor) if self.strict_reals => {
                    let _counted = self.refuse_record(factor);
                    1.0
                }
                _ => unit.scale,
            },
            _ => 1.0,
        };
        self.length_unit_scale_cache = Some(scale);
        self.length_unit_scale_strict = self.strict_reals;
        scale
    }

    /// Pre-seed the unit-scale caches so [`Self::length_unit_scale`] and
    /// [`Self::plane_angle_to_radians`] return immediately without the full-file
    /// `IFCPROJECT` scan.
    ///
    /// Both lazy resolvers search the whole DATA section for the (singleton)
    /// `IFCPROJECT`. That search is `O(file size)` and `IFCPROJECT` legally sits
    /// anywhere — IfcOpenShell emits it near the *end*, so on a large model the
    /// scan touches tens of MB. The cache is per-decoder, and the parallel
    /// geometry pipeline builds a fresh decoder per element, so without seeding
    /// every arc-bearing element re-pays the scan (≈135 ms each on a 75 MB
    /// file). The orchestrator resolves both scales once on a warm shared
    /// decoder and seeds each worker decoder here.
    /// Seeded scales are caller-supplied inputs, so seeding revokes coherent
    /// source authority like the other raw cache importers.
    pub fn seed_unit_scales(&mut self, length_unit_scale: f64, plane_angle_to_radians: f64) {
        self.revoke_cache_authority();
        self.set_unit_scales(length_unit_scale, plane_angle_to_radians);
    }

    /// [`Self::seed_unit_scales`] with units of this decoder's own source: it
    /// keeps its authority. What it derives stays apart from decoders in other units.
    pub(crate) fn adopt_source_units(&mut self, units: &crate::UnitScales) {
        self.set_unit_scales(units.geometry_length_scale(), units.plane_angle_to_radians);
    }

    fn set_unit_scales(&mut self, length_unit_scale: f64, plane_angle_to_radians: f64) {
        self.execution_owner.changed();
        if self.length_unit_scale_cache != Some(length_unit_scale)
            || self.plane_angle_to_radians_cache != Some(plane_angle_to_radians)
        {
            // Length scale controls sample density and angles shape the curve.
            self.bump_derived_cache_revision();
            self.linear_basis_cache.clear();
            // World transforms can include a sampled linear placement.
            self.placement_transform_cache.clear();
        }
        self.length_unit_scale_cache = Some(length_unit_scale);
        self.plane_angle_to_radians_cache = Some(plane_angle_to_radians);
        self.unit_scales_seeded = true;
    }

    /// Resolve entity reference (follow #ID)
    /// Returns None for null/derived values
    #[inline]
    pub fn resolve_ref(&mut self, attr: &AttributeValue) -> Result<Option<DecodedEntity>> {
        match attr.as_entity_ref() {
            Some(id) => Ok(Some(self.decode_by_id(id)?)),
            None => Ok(None),
        }
    }

    /// Resolve list of entity references
    pub fn resolve_ref_list(&mut self, attr: &AttributeValue) -> Result<Vec<DecodedEntity>> {
        let list = attr
            .as_list()
            .ok_or_else(|| Error::parse(0, "Expected list".to_string()))?;

        let mut entities = Vec::with_capacity(list.len());
        for item in list {
            if let Some(id) = item.as_entity_ref() {
                entities.push(self.decode_by_id(id)?);
            }
        }
        Ok(entities)
    }

    /// Get cached entity (without decoding)
    pub fn get_cached(&self, entity_id: u32) -> Option<DecodedEntity> {
        self.cache.get(&entity_id).map(|arc| arc.as_ref().clone())
    }

    /// Reserve cache capacity to avoid HashMap resizing during processing.
    /// For a 487 MB file with 208 K building elements, the cache can grow to
    /// 300 K+ entries (elements + representation chains + placements).
    /// Pre-allocating avoids ~6 resize-and-rehash operations that each copy
    /// all entries, reducing both peak memory spikes and timing variance.
    pub fn reserve_cache(&mut self, additional: usize) {
        self.cache.reserve(additional);
    }

    /// Inject a pre-warmed Arc-shared cache into this decoder's local cache.
    /// Trusted-input compatibility API: entries must belong to this source.
    /// Revokes coherent authority; use `inject_source_cache` for checked reuse.
    ///
    /// Used by the de-normalized parallel path: a serial pre-pass builds a
    /// shared `Arc<FxHashMap<u32, Arc<DecodedEntity>>>` containing all
    /// entities reachable from the jobs. Each rayon task then injects
    /// that shared cache into its own decoder via this method, so the
    /// per-task hot path hits in-WASM-heap Arc handles instead of
    /// SAB-imported atomic memory.
    ///
    /// Cost: one Arc::clone per cached entry (atomic refcount bump).
    /// For a typical 100K-entry cache × 9 rayon tasks = 900K atomics
    /// total, ~90 ms wall (incurred ONCE at task setup; the parallel
    /// hot path then runs lock-free against the populated cache).
    pub fn inject_shared_cache(&mut self, shared: &FxHashMap<u32, Arc<DecodedEntity>>) {
        self.revoke_cache_authority();
        self.execution_owner.changed();
        self.clear_derived_state();
        if shared.is_empty() {
            return;
        }
        self.clear_override_invalidated_memos();
        self.cache.reserve(shared.len());
        let prov = self.cache_provenance.get_or_insert_with(Default::default);
        prov.injected_ids.reserve(shared.len());
        for (&id, entity) in shared.iter() {
            self.cache.insert(id, Arc::clone(entity));
            prov.injected_ids.insert(id);
            if !prov.unverified_spans.is_empty() {
                prov.unverified_spans.remove(&id);
            }
        }
    }

    /// Decode + cache without returning. Used by the pre-warm pass to
    /// populate a shared cache. Returns the cached Arc so the caller
    /// can chase references without re-decoding.
    pub fn decode_and_cache(
        &mut self,
        id: u32,
        start: usize,
        end: usize,
    ) -> Result<Arc<DecodedEntity>> {
        if let Some(arc) = self.cache.get(&id) {
            let is_injected = self.is_injected_override(id);
            if let Some(index) = self.entity_index.as_ref() {
                let canonical = index.lookup(id);
                if (!is_injected
                    && start < end
                    && end <= self.content.len()
                    && canonical == Some((start, end)))
                    || (is_injected && canonical.is_none() && start == 0 && end == 0)
                {
                    return Ok(Arc::clone(arc));
                }
            } else if !is_injected && self.unverified_span(id) == Some((start, end)) {
                return Ok(Arc::clone(arc));
            } else if is_injected && start == 0 && end == 0 {
                // Establish source membership before granting the cache-only
                // synthetic `(0, 0)` exception so behavior matches an already-
                // indexed decoder (#13690).
                let arc = Arc::clone(arc);
                self.build_index();
                if self
                    .entity_index
                    .as_ref()
                    .and_then(|index| index.lookup(id))
                    .is_none()
                {
                    return Ok(arc);
                }
            }
        }
        let entity = self.decode_at(start, end)?;
        // Reuse the cached Arc only when it matches this exact span (not a
        // different duplicate's canonical entry, not an injected override, and
        // not when admission left an unrepresentable record uncached).
        if !self.is_injected_override(id) {
            let span_matches = if let Some(index) = self.entity_index.as_ref() {
                index.lookup(id) == Some((start, end))
            } else {
                self.unverified_span(id) == Some((start, end))
            };
            if span_matches {
                if let Some(arc) = self.cache.get(&id) {
                    return Ok(Arc::clone(arc));
                }
            }
        }
        Ok(Arc::new(entity))
    }
}
