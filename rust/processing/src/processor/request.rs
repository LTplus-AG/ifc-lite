// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! [`ProcessingRequest`]: everything a caller can ask of one pass.
//!
//! One value type for what used to be spread over eleven entry points: the
//! opening filter, tessellation quality, batching, which optional phases run,
//! the id allow-list, the visibility filter, an injected entity index and a cancel flag. A new pass
//! input is a field here, never a new `process_geometry_*` function.

use super::{ElementFilter, OpeningFilterMode};
use ifc_lite_core::EntityIndex;
use ifc_lite_geometry::TessellationQuality;
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// How the meshing loop chunks its jobs, and in what order.
///
/// Chunking is a delivery property: it decides how often the sink hears
/// `on_batch`, never what the result holds.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Batching {
    /// Jobs in the very first chunk.
    pub initial: usize,
    /// Jobs in every later chunk.
    pub throughput: usize,
    /// Mesh cheap, high-yield element classes first.
    pub fast_first: bool,
}

impl Batching {
    /// `initial` jobs first, then `throughput` per chunk, in file order.
    pub fn new(initial: usize, throughput: usize) -> Self {
        Self { initial, throughput, fast_first: false }
    }

    /// One chunk holding every job.
    pub fn single_chunk() -> Self {
        Self::new(usize::MAX, usize::MAX)
    }

    /// Sort jobs by element-class priority (walls and slabs first) before chunking.
    pub fn fast_first(mut self, fast_first: bool) -> Self {
        self.fast_first = fast_first;
        self
    }
}

/// The optional phases of a pass. All on except the bootstrap, the finishes
/// and the model structure.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Features {
    /// Resolve space/zone property sets on the first-frame path.
    pub properties: bool,
    /// Resolve IfcPresentationLayerAssignment on the first-frame path.
    pub presentation_layers: bool,
    /// Emit [`ProcessingSink::on_bootstrap`](super::ProcessingSink::on_bootstrap)
    /// once the scan is done.
    pub quick_metadata_bootstrap: bool,
    /// Emit [`ProcessingSink::on_finishes`](super::ProcessingSink::on_finishes)
    /// before every batch: each mesh's IFC-authored finish (#5984), joined from
    /// the pass's own scan instead of a second read of the file. Instance
    /// finishes are delivered by
    /// [`ProcessingSink::on_instance_finishes`](super::ProcessingSink::on_instance_finishes).
    /// With `Batching::fast_first`, a pass asked for finishes resolves the
    /// attached styles before the first chunk, not after it (#10698).
    /// Off by default.
    pub finishes: bool,
    /// Emit [`ProcessingSink::on_model_structure`](super::ProcessingSink::on_model_structure)
    /// once, before the first batch: the building storeys and the material
    /// associations, read from the pass's own scan and index instead of a
    /// second read of the file. Off by default.
    pub model_structure: bool,
}

impl Features {
    pub fn properties(mut self, on: bool) -> Self {
        self.properties = on;
        self
    }

    pub fn presentation_layers(mut self, on: bool) -> Self {
        self.presentation_layers = on;
        self
    }

    pub fn quick_metadata_bootstrap(mut self, on: bool) -> Self {
        self.quick_metadata_bootstrap = on;
        self
    }

    pub fn finishes(mut self, on: bool) -> Self {
        self.finishes = on;
        self
    }

    pub fn model_structure(mut self, on: bool) -> Self {
        self.model_structure = on;
        self
    }
}

impl Default for Features {
    fn default() -> Self {
        Self {
            properties: true,
            presentation_layers: true,
            quick_metadata_bootstrap: false,
            finishes: false,
            model_structure: false,
        }
    }
}

/// One pass over one file: the input of [`process`](super::process).
///
/// `ProcessingRequest::default()` is the streaming shape (50-job chunks);
/// [`ProcessingRequest::full_pass`] is the one-chunk shape the non-streaming
/// consumers (server routes, exporters, FFI) use. Both mesh the same elements
/// the same way.
#[non_exhaustive]
#[derive(Debug, Clone)]
pub struct ProcessingRequest {
    /// Which window / door openings are cut and drawn.
    pub opening_filter: OpeningFilterMode,
    /// Leave hosts uncut by IfcRelVoidsElement; authored booleans and fillings remain.
    pub skip_voids: bool,
    /// Tessellation detail (#976). `Medium` is the historical output.
    pub quality: TessellationQuality,
    /// Slice material-layer walls into per-layer submeshes. Default false.
    pub layer_slicing: bool,
    pub batching: Batching,
    pub features: Features,
    /// Keep the emitted meshes in the returned [`ProcessingResult`](super::ProcessingResult).
    pub retain_meshes: bool,
    /// #1623 "don't-bake" instancing; needs `retain_meshes`.
    pub instancing: bool,
    /// Leave out a mesh with a vertex, `origin + position`, beyond the range of
    /// an `f32`, and count its element in
    /// `ProcessingStats::refused_input_elements`. A placement can be too far out
    /// for an `f32` vertex and still be a finite REAL. Off
    /// by default, because the glTF writers refuse such a model as a whole.
    pub drop_non_finite: bool,
    pub(crate) door_topology: bool,
    pub(crate) spatial_topology: bool,
    /// Restrict meshing to these express ids. `None` is the unfiltered pass;
    /// `Some(empty)` is an active filter that meshes nothing. The whole file is
    /// still scanned and resolved, so a selected wall keeps the opening cutters
    /// it needs; only unselected product jobs never reach the meshing loop.
    pub entity_ids: Option<Arc<HashSet<u32>>>,
    /// Do not mesh the products this filter excludes; the others come out byte
    /// for byte as without it. A voided host whose cut a kept copy reuses is
    /// still meshed and emitted, so a sink filters what it takes as well.
    pub element_filter: Option<Arc<ElementFilter>>,
    /// A prebuilt index of the SAME bytes, instead of building one inline.
    pub entity_index: Option<Arc<EntityIndex>>,
    /// Cooperative cancellation during scanning, phase boundaries, the finish
    /// join, worker jobs (including a product already meshing, at its resource
    /// checkpoints), and before final sink events. A chunk cancelled while it
    /// meshes is dropped whole.
    /// A cancelled pass returns a PARTIAL result that the caller must not
    /// present as complete.
    pub cancel: Option<Arc<AtomicBool>>,
}

impl Default for ProcessingRequest {
    fn default() -> Self {
        Self::from_streaming(OpeningFilterMode::Default, StreamingOptions::default())
    }
}

impl ProcessingRequest {
    /// Every job in one chunk, no events beyond that one.
    pub fn full_pass() -> Self {
        Self::default().batching(Batching::single_chunk())
    }

    pub fn opening_filter(mut self, mode: OpeningFilterMode) -> Self {
        self.opening_filter = mode;
        self
    }

    /// Generate gross host geometry without changing emitted filling elements.
    pub fn skip_voids(mut self, on: bool) -> Self {
        self.skip_voids = on;
        self
    }

    pub fn quality(mut self, quality: TessellationQuality) -> Self {
        self.quality = quality;
        self
    }

    /// Opt into the shared browser material-layer slicing path.
    pub fn layer_slicing(mut self, on: bool) -> Self {
        self.layer_slicing = on;
        self
    }

    pub fn batching(mut self, batching: Batching) -> Self {
        self.batching = batching;
        self
    }

    pub fn features(mut self, features: Features) -> Self {
        self.features = features;
        self
    }

    pub fn retain_meshes(mut self, retain: bool) -> Self {
        self.retain_meshes = retain;
        self
    }

    pub fn instancing(mut self, on: bool) -> Self {
        self.instancing = on;
        self
    }

    pub fn drop_non_finite(mut self, on: bool) -> Self {
        self.drop_non_finite = on;
        self
    }

    pub fn ids(mut self, ids: Option<Arc<HashSet<u32>>>) -> Self {
        self.entity_ids = ids;
        self
    }

    pub fn element_filter(mut self, filter: Option<Arc<ElementFilter>>) -> Self {
        self.element_filter = filter;
        self
    }

    pub fn index(mut self, index: Arc<EntityIndex>) -> Self {
        self.entity_index = Some(index);
        self
    }

    pub fn cancel(mut self, cancel: Arc<AtomicBool>) -> Self {
        self.cancel = Some(cancel);
        self
    }

    /// Whether cooperative cancellation has been requested for this pass.
    #[inline]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel
            .as_ref()
            .is_some_and(|cancel| cancel.load(std::sync::atomic::Ordering::Acquire))
    }

    /// The request a [`StreamingOptions`] literal stands for. For the
    /// deprecated entry points and the callers that still build the old
    /// struct; C10 deletes it with `StreamingOptions`.
    #[doc(hidden)]
    pub fn from_streaming(opening_filter: OpeningFilterMode, options: StreamingOptions) -> Self {
        Self {
            opening_filter,
            skip_voids: false,
            quality: options.tessellation_quality,
            layer_slicing: false,
            batching: Batching {
                initial: options.initial_batch_size,
                throughput: options.throughput_batch_size,
                fast_first: options.fast_first_batch,
            },
            features: Features {
                properties: options.include_properties,
                presentation_layers: options.include_presentation_layers,
                quick_metadata_bootstrap: options.emit_quick_metadata_bootstrap,
                finishes: false,
                model_structure: false,
            },
            retain_meshes: options.retain_emitted_meshes,
            instancing: options.enable_instancing,
            drop_non_finite: false,
            door_topology: false,
            spatial_topology: false,
            entity_ids: None,
            element_filter: None,
            entity_index: options.entity_index,
            cancel: options.cancel,
        }
    }
}

/// Controls the tradeoff between first-frame latency and richer upfront metadata.
// Not `Copy`: `entity_index` holds an `Arc`. Every construction either moves the
// struct into a process call once or `..Default::default()`s it, so `Clone` suffices.
#[derive(Debug, Clone)]
pub struct StreamingOptions {
    /// Batch size used for the very first emitted chunk.
    pub initial_batch_size: usize,
    /// Batch size used after the first emitted chunk for higher throughput.
    pub throughput_batch_size: usize,
    /// Prioritize cheap/high-yield element classes first.
    pub fast_first_batch: bool,
    /// Include expensive property parsing on the first-frame path.
    pub include_properties: bool,
    /// Include expensive presentation-layer resolution on the first-frame path.
    pub include_presentation_layers: bool,
    /// Emit a lightweight spatial bootstrap during the scan phase.
    pub emit_quick_metadata_bootstrap: bool,
    /// Retain emitted meshes in the returned ProcessingResult.
    pub retain_emitted_meshes: bool,
    /// Tessellation detail level (#976). `Medium` reproduces the historical
    /// output byte-for-byte; consumer-selectable on the wasm path via
    /// `setTessellationQuality`, and on the server via the
    /// `tessellation_quality` query parameter. 2D symbolic extraction
    /// (`symbolic.rs`) deliberately ignores the level — symbols are
    /// resolution-independent line work.
    pub tessellation_quality: TessellationQuality,
    /// Pre-built entity index to reuse instead of scanning `content` again. A caller
    /// that runs both the geometry pass and a second pass over the same bytes (e.g. a
    /// server emitting GLB *and* extracting properties) can `build_entity_index`
    /// once and inject it here, skipping the duplicate SIMD scan. `None` builds it
    /// internally, exactly as before. The index MUST come from
    /// `build_entity_index(content)` for the *same* `content`, or decoding will read
    /// the wrong byte ranges.
    pub entity_index: Option<Arc<EntityIndex>>,
    /// Cooperative cancellation: when the flag flips true, the streaming core
    /// stops between job chunks (no further meshing or batch emission). The
    /// returned `ProcessingResult` is then PARTIAL - the caller set the flag,
    /// so it must not present the result as a completed parse. Used by the
    /// server to stop burning a core when an SSE client disconnects.
    pub cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
    /// #1623 Phase 2 "don't-bake" instancing. When `true` (AND
    /// `retain_emitted_meshes`), the geometry phase meshes each repeated single-solid
    /// `IfcRepresentationMap` ONCE (a template occurrence) and emits every OTHER
    /// occurrence as a lightweight `InstanceRecord` (placement + colour + id) instead
    /// of materializing a full world-space mesh per occurrence — killing the
    /// per-occurrence 43M-vertex bake on mapped-item-heavy models. `false` (default)
    /// reproduces the historical materialized output byte-for-byte, so determinism /
    /// parity / every exporter are unaffected (none arm this).
    pub enable_instancing: bool,
}

impl Default for StreamingOptions {
    fn default() -> Self {
        Self {
            initial_batch_size: 50,
            throughput_batch_size: 50,
            fast_first_batch: false,
            include_properties: true,
            include_presentation_layers: true,
            emit_quick_metadata_bootstrap: false,
            retain_emitted_meshes: true,
            tessellation_quality: TessellationQuality::default(),
            entity_index: None,
            cancel: None,
            enable_instancing: false,
        }
    }
}
