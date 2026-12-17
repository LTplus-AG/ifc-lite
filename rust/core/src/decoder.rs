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
use fast_read::parse_cartesian_point_inline;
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

/// Byte-span provenance for a decoded entity cached in [`EntityDecoder`].
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum CachedSpan {
    /// Decoded from `(start, end)` before the active index confirmed it as canonical.
    Unverified(usize, usize),
    /// Decoded from `(start, end)` and confirmed equal to `entity_index.lookup(id)`.
    Canonical(usize, usize),
}

impl CachedSpan {
    #[inline]
    pub(crate) fn matches(self, start: usize, end: usize) -> bool {
        matches!(self, Self::Unverified(s, e) | Self::Canonical(s, e) if s == start && e == end)
    }

    #[inline]
    pub(crate) fn is_canonical(self) -> bool {
        matches!(self, Self::Canonical(_, _))
    }

    #[inline]
    pub(crate) fn bounds(self) -> (usize, usize) {
        match self {
            Self::Unverified(s, e) | Self::Canonical(s, e) => (s, e),
        }
    }

    #[inline]
    pub(crate) fn start(self) -> usize {
        self.bounds().0
    }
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
    /// Cache of decoded entities (entity_id -> `Arc<DecodedEntity>`)
    /// Using Arc avoids expensive clones on cache hits and allows zero-copy `drain_cache`.
    cache: FxHashMap<u32, Arc<DecodedEntity>>,
    /// Byte-span provenance for entries in `cache` decoded from `self.content`.
    /// Entries present in `cache` but absent here were installed via
    /// `inject_shared_cache` (or an unbound `inject_source_cache`) and remain
    /// authoritative for id-keyed lookups (`decode_by_id`, `decode_at_with_id`,
    /// `decode_and_cache`), while `decode_at` still parses its explicit byte span.
    cache_spans: FxHashMap<u32, CachedSpan>,
    /// Count of `CachedSpan::Unverified` entries currently in `cache_spans`.
    /// Keeps the `decode_by_id` fast path at a single branch once all entries
    /// are confirmed canonical (including on every indexed decoder).
    unverified_cache_count: usize,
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
            cache: FxHashMap::default(),
            cache_spans: FxHashMap::default(),
            unverified_cache_count: 0,
            entity_index: None,
            sparse_misses: None,
            point_cache: FxHashMap::default(),
            point_cache_hits: 0,
            point_cache_misses: 0,
            plane_angle_to_radians_cache: None,
            project_id_cache: None,
            length_unit_scale_cache: None,
            geometric_precision_cache: None,
            uniform_precision_cache: Default::default(),
            placement_transform_cache: FxHashMap::default(),
            linear_basis_cache: FxHashMap::default(),
            representation_contexts: FxHashMap::default(),
            sharing_representation_contexts: false,
            styled_item_index: std::sync::OnceLock::new(),
            schema_version_cache: None,
            grid_axis_index: Arc::default(),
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
    fn build_index(&mut self) {
        if self.entity_index.is_some() {
            return; // Already built
        }
        self.entity_index = Some(EntityIndexStore::Hash(Arc::new(build_entity_index(self.content))));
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
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at_uncached")?;
        self.admit(id, ifc_type, &tokens).map(|(entity, _)| entity)
    }

    /// Shared full-record validation and existing error context. The returned
    /// tokens borrow immutable source bytes, not the decoder's entity cache.
    #[inline]
    fn parse_at(
        &self, start: usize, end: usize, method: &str,
    ) -> Result<(u32, crate::IfcType, Vec<crate::parser::Token<'a>>)> {
        let content_len = self.content.len();
        if start > end || end > content_len {
            return Err(Error::parse(
                0,
                format!(
                    "{method}: invalid byte span ({}, {}) for content length {}",
                    start, end, content_len,
                ),
            ));
        }
        let line = &self.content[start..end];
        parse_entity(line).map_err(|e| {
            // `e` is already bounded (offset, nom kind and a short context, see
            // `entity_parse_error`, #7675). Add the record's head, lossily, so
            // the source need not be UTF-8.
            let cut = line.len().min(100);
            Error::parse(0, format!("{e}, input: {:?}", String::from_utf8_lossy(&line[..cut])))
        })
    }

    /// Decode entity at byte offset with known ID (faster - checks cache before parsing)
    /// Use this when the scanner provides the entity ID to avoid re-parsing cached entities
    #[inline]
    pub fn decode_at_with_id(
        &mut self,
        id: u32,
        start: usize,
        end: usize,
    ) -> Result<DecodedEntity> {
        // Check cache first - avoid parsing if this exact span is cached (or if
        // the id is a cache-only entry installed via `inject_shared_cache`).
        if let Some(entity_arc) = self.cache.get(&id) {
            if self
                .cache_spans
                .get(&id)
                .is_none_or(|span| span.matches(start, end))
            {
                return Ok(entity_arc.as_ref().clone());
            }
        }

        // Not cached for this span, parse and conditionally cache
        self.decode_at(start, end)
    }

    /// Decode entity by ID - O(1) lookup using entity index
    #[inline]
    pub fn decode_by_id(&mut self, entity_id: u32) -> Result<DecodedEntity> {
        // Check cache first - return clone of inner DecodedEntity when known canonical
        // (confirmed against the active index or explicitly injected).
        if let Some(entity_arc) = self.cache.get(&entity_id) {
            if self.unverified_cache_count == 0
                || self
                    .cache_spans
                    .get(&entity_id)
                    .is_none_or(|span| span.is_canonical())
            {
                return Ok(entity_arc.as_ref().clone());
            }
        }

        // Build index if not already built
        self.build_index();

        // O(1) lookup in index
        let (start, end) = self
            .entity_index
            .as_ref()
            .and_then(|idx| idx.lookup(entity_id))
            .ok_or_else(|| {
                self.note_missing(entity_id);
                Error::parse(0, format!("Entity #{} not found", entity_id))
            })?;

        // Promote an unverified cache entry if it already came from the canonical span;
        // otherwise evict the noncanonical duplicate before decoding the canonical one.
        if let Some(&span) = self.cache_spans.get(&entity_id) {
            if span.matches(start, end) {
                self.set_cache_span(entity_id, CachedSpan::Canonical(start, end));
                if let Some(entity_arc) = self.cache.get(&entity_id) {
                    return Ok(entity_arc.as_ref().clone());
                }
            } else {
                self.cache.remove(&entity_id);
                self.remove_cache_span(entity_id);
            }
        }

        self.decode_at_inner(start, end, Some(entity_id))
    }
}

#[cfg(test)]
mod decoder_tests;
