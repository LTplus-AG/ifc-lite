// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Entity Decoder - On-demand entity parsing
//!
//! Lazily decode IFC entities from byte offsets without loading entire file into memory.

use crate::columnar_index::EntityIndexStore;
use crate::error::{Error, Result};
use crate::parser::{parse_entity, report_scan_diagnostics, EntityScanner};
use crate::schema_gen::DecodedEntity;
use rustc_hash::FxHashMap;
use std::sync::Arc;

#[path = "decoder/fast_read.rs"]
mod fast_read;
pub(crate) use fast_read::parse_point_coordinates_end;
use fast_read::{
    extract_cartesian_point_entity, extract_ref_list_entity, parse_cartesian_point_inline,
};
#[path = "decoder/caches.rs"]
mod caches;
#[path = "decoder/admission.rs"]
mod admission;
#[path = "decoder/units_and_cache.rs"]
mod units_and_cache;
pub(crate) mod source_caches;
#[path = "decoder/execution.rs"]
mod execution;
mod record;
mod representation_context;
pub use representation_context::RepresentationContextCache;
#[path = "decoder/fast_buffers.rs"]
mod fast_buffers;
#[path = "decoder/leaf_read.rs"]
mod leaf_read;
mod plain_record;
#[cfg(not(target_arch = "wasm32"))]
mod read_ahead;
#[cfg(not(target_arch = "wasm32"))]
pub use read_ahead::ReadAhead;
#[path = "decoder/precision.rs"]
mod precision;
#[path = "decoder/precision_certificate.rs"]
mod precision_certificate;
pub use precision_certificate::UniformContextPrecision;
pub(crate) use precision_certificate::UniformContextPrecisionCache;
#[path = "decoder/schema_layout.rs"]
mod schema_layout;
mod model_ids;
#[path = "decoder/styled_items.rs"]
mod styled_items;
pub use schema_layout::GridAxisIndex;
pub(crate) type StyledItemIndexResult = std::result::Result<FxHashMap<u32, Vec<u32>>, String>;

/// Pre-built entity index type
pub type EntityIndex = FxHashMap<u32, (usize, usize)>;

/// Build an entity index from content.
///
/// This intentionally shares `EntityScanner`'s HEADER skipping, quoted-string
/// semantics, and its #3395 refusal of instance names wider than `u32` (reported
/// here, not handed back as a quietly short index), so scan and lookup agree.
#[inline]
pub fn build_entity_index<T>(content: &T) -> EntityIndex
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    let estimated_entities = content.len() / 50;
    let mut index = FxHashMap::with_capacity_and_hasher(estimated_entities, Default::default());
    let mut scanner = EntityScanner::new(content);
    while let Some((id, _type_name, start, end)) = scanner.next_entity() {
        index.insert(id, (start, end));
    }
    report_scan_diagnostics(scanner.skipped_oversized_ids(), scanner.malformed_record_start().is_some());
    index
}

/// Side-table provenance allocated only while a decoder caches entries without
/// an entity index (`unverified_spans`) or holds explicit spanless overrides
/// (`injected_ids`, installed via `inject_shared_cache` or a spanless
/// `inject_source_cache` entry).
///
/// On normal indexed decoders without overrides this remains `None`, keeping
/// hot-path lookup, insertion, construction, and drop free of secondary maps.
#[derive(Default)]
pub(crate) struct CacheProvenance {
    pub(crate) unverified_spans: FxHashMap<u32, (usize, usize)>,
    pub(crate) injected_ids: rustc_hash::FxHashSet<u32>,
}

/// Entity decoder for lazy parsing from raw IFC bytes.
///
/// String attributes are decoded lossily when tokens become `AttributeValue`s;
/// structural scanning and byte offsets always use the original source bytes.
pub struct EntityDecoder<'a> {
    pub(crate) execution_owner: crate::execution_owner::ExecutionOwner,
    pub(crate) content: &'a [u8],
    pub(crate) source_bundle: Option<Arc<crate::SourceBundle>>,
    pub(crate) cache_revision: u64,
    pub(crate) derived_cache_revision: u64,
    /// Cache of decoded entities (entity_id -> `Arc<DecodedEntity>`)
    /// Using Arc avoids expensive clones on cache hits and allows zero-copy `drain_cache`.
    cache: FxHashMap<u32, Arc<DecodedEntity>>,
    /// Side-table provenance for unindexed span-backed entries and explicit
    /// spanless `inject_shared_cache` overrides. Always `None` on normal
    /// indexed decoders (canonical spans live in `entity_index`).
    cache_provenance: Option<Box<CacheProvenance>>,
    /// Entity offsets (entity_id -> (start, end)): legacy `FxHashMap` or compact
    /// columnar index. `pub(crate)` for `crate::columnar_index`'s constructors.
    pub(crate) entity_index: Option<EntityIndexStore>,
    /// Out-of-core decoder only (`sparse_source.rs`): where an id that is looked up and not found is
    /// reported, so the arena's host can fetch it. `None` for every other decoder.
    pub(crate) sparse_misses: Option<Arc<crate::SparseIndex>>,
    /// Cache of cartesian point coordinates for FacetedBrep optimization
    /// Only populated when using get_polyloop_coords_cached
    point_cache: FxHashMap<u32, (f64, f64, f64)>,
    /// Number of `point_cache` hits served by [`Self::get_polyloop_coords_cached`].
    /// Pure instrumentation (never affects output); read via
    /// [`Self::point_cache_stats`] to prove cross-element memoization fires when
    /// the cache is hoisted across a worker's parts.
    point_cache_hits: u64,
    /// Number of `point_cache` misses (a CartesianPoint parsed for the first time)
    /// served by [`Self::get_polyloop_coords_cached`].
    point_cache_misses: u64,
    /// Lazy-cached multiplier converting file plane-angle units to radians.
    /// Populated on first call to [`Self::plane_angle_to_radians`]. Spec
    /// default (and Renga-style files) is 1.0 (RADIAN); degree-unit files
    /// resolve to π/180.
    plane_angle_to_radians_cache: Option<f64>,
    /// The model's `IFCPROJECT` id, located once ([`Self::project_id`]).
    project_id_cache: Option<Option<u32>>,
    /// Lazy-cached multiplier converting file length units to metres.
    /// Populated on first call to [`Self::length_unit_scale`]. 1.0 for metre
    /// files, 0.001 for millimetre files, etc. Used to express absolute
    /// tolerances (e.g. curve-tessellation chord deviation) in file units.
    length_unit_scale_cache: Option<f64>,
    /// The `strict_reals` modes `length_unit_scale_cache` and
    /// `plane_angle_to_radians_cache` were resolved under: a unit record a
    /// strict decoder refuses resolves differently in each mode.
    length_unit_scale_strict: bool,
    plane_angle_strict: bool,
    /// True when `length_unit_scale_cache` / `plane_angle_to_radians_cache`
    /// were explicitly provided by the caller via `seed_unit_scales`, so index
    /// installation/replacement and override changes must not discard them.
    unit_scales_seeded: bool,
    /// Smallest and largest declared geometric-context Precision in file units.
    /// Errors are cached too, so malformed input cannot trigger repeated scans.
    geometric_precision_cache: Option<std::result::Result<Option<(f64, f64)>, String>>,
    uniform_precision_cache: precision_certificate::PrecisionCache,
    /// Per-worker memo of resolved placement world transforms, keyed by the
    /// IfcObjectPlacement entity id and stored as an opaque column-major
    /// `[f64; 16]` (core must not depend on nalgebra; the geometry crate owns
    /// the Matrix4 <-> array round-trip). Populated by the geometry router's
    /// placement resolver, which recursively composes `parent * local` down the
    /// IfcLocalPlacement chain. For a well-formed acyclic placement DAG the
    /// resolved transform is a pure function of the placement id, so reusing it
    /// across the elements a single worker meshes is byte-identical (speed
    /// only): storey/building placements shared by thousands of elements are
    /// composed once per worker instead of once per element. Hoisted across a
    /// worker's parts exactly like `point_cache`; see
    /// [`Self::take_placement_transform_cache`].
    placement_transform_cache: FxHashMap<u32, [f64; 16]>,
    /// Lazy memo for sampled `IfcLinearPlacement` basis curves (empty until a
    /// model uses linear placements), keyed by basis curve entity id.
    linear_basis_cache: FxHashMap<u32, Arc<dyn std::any::Any + Send + Sync>>,
    /// Context id -> can carry 3D geometry; cleared when the shared cache is injected.
    pub(crate) representation_contexts: FxHashMap<u32, bool>,
    sharing_representation_contexts: bool,
    styled_item_index: std::sync::OnceLock<StyledItemIndexResult>,
    /// Declared `FILE_SCHEMA`, resolved on first use (see `schema_layout`).
    schema_version_cache: Option<Option<crate::generated::schema_registry::SchemaVersion>>,
    grid_axis_index: Arc<GridAxisIndex>,
    pub(crate) trusted_prepopulated_grid_axis_index: bool,
    /// Input admission (#7678): `false` (the default) reads a record that
    /// holds a REAL `f64` cannot represent as before, the literal as a signed
    /// infinity, which every data-model reader relies on; `true` (geometry
    /// decoders only) refuses it. See [`Self::with_strict_reals`].
    strict_reals: bool,
    /// Distinct records refused by input admission, for the refusal
    /// counters: a refused record is never cached, so a re-read must not count
    /// it twice. A `Mutex` (touched only on a refusal) so the `&self`
    /// [`Self::decode_at_uncached`] can record too while the decoder stays
    /// `Sync` and `RefUnwindSafe`.
    refused_records: std::sync::Mutex<rustc_hash::FxHashSet<u32>>,
}

impl<'a> EntityDecoder<'a> {
    /// Create new decoder
    pub fn new<T>(content: &'a T) -> Self
    where
        T: AsRef<[u8]> + ?Sized,
    {
        let content = content.as_ref();
        Self {
            execution_owner: Default::default(),
            content,
            source_bundle: None,
            cache_revision: 0,
            derived_cache_revision: 0,
            cache: FxHashMap::default(),
            cache_provenance: None,
            entity_index: None,
            sparse_misses: None,
            point_cache: FxHashMap::default(),
            point_cache_hits: 0,
            point_cache_misses: 0,
            plane_angle_to_radians_cache: None,
            project_id_cache: None,
            length_unit_scale_cache: None,
            length_unit_scale_strict: false,
            plane_angle_strict: false,
            unit_scales_seeded: false,
            geometric_precision_cache: None,
            uniform_precision_cache: Default::default(),
            placement_transform_cache: FxHashMap::default(),
            linear_basis_cache: FxHashMap::default(),
            representation_contexts: FxHashMap::default(),
            sharing_representation_contexts: false,
            styled_item_index: std::sync::OnceLock::new(),
            schema_version_cache: None,
            grid_axis_index: Arc::default(),
            trusted_prepopulated_grid_axis_index: false,
            strict_reals: false,
            refused_records: std::sync::Mutex::default(),
        }
    }

    /// Create decoder with pre-built index (faster for repeated lookups)
    pub fn with_index<T>(content: &'a T, index: EntityIndex) -> Self
    where
        T: AsRef<[u8]> + ?Sized,
    {
        Self::with_arc_index(content, Arc::new(index))
    }

    /// Create decoder with shared Arc index (for parallel processing).
    /// The caller must pair the index with the exact original source bytes.
    pub fn with_arc_index<T>(content: &'a T, index: Arc<EntityIndex>) -> Self
    where
        T: AsRef<[u8]> + ?Sized,
    {
        let mut decoder = Self::new(content);
        decoder.entity_index = Some(EntityIndexStore::Hash(index));
        decoder
    }

    /// Build entity index for O(1) lookups
    /// This scans the file once and maps entity IDs to byte offsets
    #[cold]
    pub(super) fn build_index(&mut self) {
        if self.entity_index.is_some() {
            return; // Already built
        }
        self.entity_index = Some(EntityIndexStore::Hash(Arc::new(build_entity_index(self.content))));
        self.invalidate_on_lazy_index_build();
    }

    /// Decode the entity in `[start, end)` **without** touching the cache.
    ///
    /// [`decode_at`](Self::decode_at) memoizes every entity it parses, which is the
    /// right trade-off for geometry sub-tree walks (the same points/profiles are
    /// revisited many times). For a single linear pass over *every* entity in a
    /// large model — tens of millions of rows — that cache grows without bound and
    /// dominates memory. This variant parses and returns the entity but never
    /// inserts it, so a streaming walk stays O(1) in entity count. The caller owns
    /// the result; for identical bytes it yields an identical [`DecodedEntity`] to
    /// `decode_at`, only without the cache side effect.
    pub fn decode_at_uncached(&self, start: usize, end: usize) -> Result<DecodedEntity> {
        if let Some(entity) = plain_record::read(self.content, start, end) {
            return Ok(entity);
        }
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at_uncached")?;
        self.admit(id, ifc_type, &tokens).map(|(entity, _)| entity)
    }

    /// Shared full-record validation and existing error context. The returned
    /// tokens borrow immutable source bytes, not the decoder's entity cache.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn parse_at_bytes(
        content: &'a [u8], refused_records: &std::sync::Mutex<rustc_hash::FxHashSet<u32>>,
        start: usize, end: usize, method: &str,
    ) -> Result<(u32, crate::IfcType, Vec<crate::parser::Token<'a>>)> {
        let content_len = content.len();
        if start > end || end > content_len {
            return Err(Error::parse(
                0,
                format!(
                    "{method}: invalid byte span ({}, {}) for content length {}",
                    start, end, content_len,
                ),
            ));
        }
        let line = &content[start..end];
        parse_entity(line).map_err(|e| {
            // Too wide to build (#13610): a counted refusal, not a syntax error.
            if let Error::RecordTooWide { id, .. } = e {
                Self::note_refused_record(refused_records, id);
                return e;
            }
            // `e` is already bounded (offset, nom kind and a short context, see
            // `entity_parse_error`, #7675). Add the record's head, lossily, so
            // the source need not be UTF-8.
            let cut = line.len().min(100);
            Error::parse(0, format!("{e}, input: {:?}", String::from_utf8_lossy(&line[..cut])))
        })
    }

    #[inline]
    fn parse_at(
        &self, start: usize, end: usize, method: &str,
    ) -> Result<(u32, crate::IfcType, Vec<crate::parser::Token<'a>>)> {
        Self::parse_at_bytes(self.content, &self.refused_records, start, end, method)
    }

    #[cold]
    #[inline(never)]
    fn missing_entity_error(
        sparse_misses: &Option<Arc<crate::SparseIndex>>,
        entity_id: u32,
    ) -> Error {
        if let Some(sink) = sparse_misses {
            sink.record_miss(entity_id);
        }
        Error::parse(0, format!("Entity #{} not found", entity_id))
    }

    /// Decode entity by ID - O(1) lookup using entity index
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn decode_by_id(&mut self, entity_id: u32) -> Result<DecodedEntity> {
        if self.entity_index.is_some() {
            self.decode_by_id_indexed(entity_id)
        } else {
            self.decode_by_id_unindexed(entity_id)
        }
    }

    #[cfg_attr(not(target_arch = "wasm32"), inline(always))]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn decode_by_id_indexed(&mut self, entity_id: u32) -> Result<DecodedEntity> {
        // Every entry in `self.cache` is guaranteed canonical for
        // `entity_index` or an explicit injected override. Holding the entry
        // slot across parse + admission turns a cold miss into a single cache
        // probe instead of separate `get` + `insert`.
        match self.cache.entry(entity_id) {
            std::collections::hash_map::Entry::Occupied(entry) => {
                Ok(entry.get().as_ref().clone())
            }
            std::collections::hash_map::Entry::Vacant(slot) => {
                let Some((start, end)) = self
                    .entity_index
                    .as_ref()
                    .and_then(|idx| idx.lookup(entity_id))
                else {
                    return Err(Self::missing_entity_error(&self.sparse_misses, entity_id));
                };
                if let Some(entity) = plain_record::read(self.content, start, end).filter(|e| e.id == entity_id) {
                    slot.insert(Arc::new(entity.clone()));
                    return Ok(entity);
                }
                let (id, ifc_type, tokens) =
                    Self::parse_at_bytes(self.content, &self.refused_records, start, end, "decode_at")?;
                if id != entity_id {
                    return self.decode_parsed_at(id, ifc_type, &tokens, start, end);
                }
                let (entity, unrepresentable) = Self::admit_tokens(
                    self.strict_reals,
                    &self.refused_records,
                    id,
                    ifc_type,
                    &tokens,
                )?;
                if !unrepresentable {
                    slot.insert(Arc::new(entity.clone()));
                }
                Ok(entity)
            }
        }
    }

    #[cold]
    #[inline(never)]
    fn decode_by_id_unindexed(&mut self, entity_id: u32) -> Result<DecodedEntity> {
        if self.is_injected_override(entity_id) {
            if let Some(entity_arc) = self.cache.get(&entity_id) {
                return Ok(entity_arc.as_ref().clone());
            }
        }
        self.build_index();
        self.decode_by_id_indexed(entity_id)
    }
}

#[cfg(test)]
mod decoder_tests;
