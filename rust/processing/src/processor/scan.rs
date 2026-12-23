// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The native pipeline's entity scan: one walk over the file that builds the
//! entity index inline, schedules the geometry jobs and stashes every span a
//! later phase resolves.

use super::color_layer::collect_presentation_layer_assignments;
use super::entity_index::{IndexBuilder, ProcessingIndex};
use super::quick_collector::QuickCollector;
use super::{EntityJob, ProcessingRequest};
use crate::scan::ScanClass;
use ifc_lite_core::{EntityDecoder, EntityScanner, IfcType};
use rustc_hash::FxHashMap;

impl EntityJob {
    /// A product job: no appearance or metadata yet, the type's default colour.
    pub(super) fn new(id: u32, ifc_type: IfcType, start: usize, end: usize) -> Self {
        let element_color = crate::style::default_color_for_type(ifc_type.clone()).to_array();
        Self {
            id,
            ifc_type,
            start,
            end,
            product_definition_shape_id: None,
            element_color,
            element_style: crate::element::StyleSource::Unstyled,
            global_id: None,
            name: None,
            presentation_layer: None,
            space_zone_properties: None,
            representation_map_id: None,
        }
    }

    /// Render this type product's `IfcRepresentationMap` directly (#957).
    fn for_type_map(mut self, representation_map_id: u32) -> Self {
        self.representation_map_id = Some(representation_map_id);
        self
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[path = "scan_parallel.rs"]
mod parallel;

/// Cheap length-guarded check for `IfcIndexedTriangleTextureMap` so untextured
/// large files skip `build_texture_index`'s full-file scan (#961).
#[cfg(not(target_arch = "wasm32"))]
#[inline(always)]
pub(super) fn is_texture_map_keyword(type_name: &str) -> bool {
    type_name.len() == 28 && ifc_lite_core::keyword_eq(type_name, "IFCINDEXEDTRIANGLETEXTUREMAP")
}

/// High-frequency IFC leaf keywords that never carry geometry jobs, type
/// products, prepass spans, georeferencing, quick spatial nodes, or texture
/// maps. Skipping them right after entity indexing avoids full classification
/// and global schema-table lookups on ~85-95% of entities in real models.
#[inline(always)]
pub(super) fn is_boring_leaf(type_name: &str) -> bool {
    let raw = type_name.as_bytes();
    match raw.len() {
        7 => raw.eq_ignore_ascii_case(b"IFCFACE"),
        11 => raw.eq_ignore_ascii_case(b"IFCPOLYLOOP")
            || raw.eq_ignore_ascii_case(b"IFCPOLYLINE"),
        12 => raw.eq_ignore_ascii_case(b"IFCDIRECTION")
            || raw.eq_ignore_ascii_case(b"IFCCOLOURRGB"),
        14 => raw.eq_ignore_ascii_case(b"IFCFACETEDBREP")
            || raw.eq_ignore_ascii_case(b"IFCCLOSEDSHELL"),
        15 => raw.eq_ignore_ascii_case(b"IFCOWNERHISTORY"),
        17 => raw.eq_ignore_ascii_case(b"IFCCARTESIANPOINT")
            || raw.eq_ignore_ascii_case(b"IFCFACEOUTERBOUND")
            || raw.eq_ignore_ascii_case(b"IFCLOCALPLACEMENT"),
        19 => raw.eq_ignore_ascii_case(b"IFCAXIS2PLACEMENT3D")
            || raw.eq_ignore_ascii_case(b"IFCAXIS2PLACEMENT2D")
            || raw.eq_ignore_ascii_case(b"IFCPOLYGONALFACESET"),
        20 => raw.eq_ignore_ascii_case(b"IFCEXTRUDEDAREASOLID"),
        22 => raw.eq_ignore_ascii_case(b"IFCPROPERTYSINGLEVALUE")
            || raw.eq_ignore_ascii_case(b"IFCSHAPEREPRESENTATION")
            || raw.eq_ignore_ascii_case(b"IFCTRIANGULATEDFACESET"),
        23 => raw.eq_ignore_ascii_case(b"IFCINDEXEDPOLYGONALFACE")
            || raw.eq_ignore_ascii_case(b"IFCCARTESIANPOINTLIST3D"),
        25 => raw.eq_ignore_ascii_case(b"IFCPRODUCTDEFINITIONSHAPE"),
        _ => false,
    }
}

/// What the scan hands to the phases after it.
pub(super) struct ScanOutput {
    pub(super) entity_jobs: Vec<EntityJob>,
    pub(super) prepass_spans: crate::prepass::PrepassSpans,
    pub(super) project_id: Option<u32>,
    pub(super) later_project_ids: Vec<u32>,
    pub(super) presentation_layer_by_assigned_id: FxHashMap<u32, String>,
    pub(super) rel_defines_spans: Vec<(usize, usize)>,
    pub(super) georeferencing_candidates: Vec<(u32, IfcType)>,
    /// #1623 don't-bake plan: representation map => (occurrences, min mapped-item id).
    pub(super) mapped_item_plan: FxHashMap<u32, (u32, u32)>,
    pub(super) quick: Option<QuickCollector>,
    pub(super) total_entities: usize,
    pub(super) site_entity_pos: Option<(usize, usize)>,
    pub(super) building_entity_pos: Option<(usize, usize)>,
    /// F2 (#8341): type records dropped from the type plan, distinct, ascending.
    pub(super) omitted_type_records: Vec<u32>,
    /// Whether the parallel large-file scan observed any `IfcIndexedTriangleTextureMap`.
    /// `None` on the serial `< 8 MiB` scan (delegates to `build_texture_index`).
    pub(super) has_texture_maps: Option<bool>,
}

/// The scan loop's state: what it reads, what it fills, and the inline index.
struct Scan<'a, 'd> {
    content: &'a [u8],
    req: &'a ProcessingRequest,
    decoder: &'a mut EntityDecoder<'d>,
    inline_index: Option<IndexBuilder>,
    out: ScanOutput,
    discovery: crate::discovery::Discovery,
}

/// Walk `content` once, installing the inline index before type-map admission
/// resolves references. A decoder with an existing index needs no builder.
/// Reports the whole-file scan's diagnostics: refused ids (#3395) and a
/// malformed stop (#3695).
pub(super) fn scan_entities(
    content: &[u8],
    req: &ProcessingRequest,
    decoder: &mut EntityDecoder,
    inline_index: Option<IndexBuilder>,
) -> (ScanOutput, Option<ProcessingIndex>) {
    let (out, index, (refused, malformed)) = scan_entities_unreported(content, req, decoder, inline_index);
    ifc_lite_core::report_scan_diagnostics(refused, malformed);
    (out, index)
}

/// [`scan_entities`] for a caller whose source already reported this file's
/// scan diagnostics (a `SourceBundle` reports when it is built), returning the
/// refused-id count and the malformed-stop flag instead of reporting them.
pub(super) fn scan_entities_unreported(
    content: &[u8],
    req: &ProcessingRequest,
    decoder: &mut EntityDecoder,
    inline_index: Option<IndexBuilder>,
) -> (ScanOutput, Option<ProcessingIndex>, (usize, bool)) {
    #[cfg(not(target_arch = "wasm32"))]
    if parallel::eligible(content, req.features.quick_metadata_bootstrap) {
        if let Some(batch) = parallel::scan_shards(
            content,
            inline_index.is_some(),
            req.cancel.as_deref(),
        ) {
            let mut scan = Scan::new(content, req, decoder, None, Some(batch.has_texture_maps));
            scan.out.total_entities = batch.skipped_entities;
            for (id, type_name, start, end) in batch.events {
                if req.is_cancelled() {
                    break;
                }
                scan.out.total_entities += 1;
                scan.visit_non_boring(id, type_name, start, end);
            }
            let (out, index) = finish_scan(scan, batch.index);
            return (out, index, (batch.refused, batch.malformed));
        }
    }

    let mut scan = Scan::new(content, req, decoder, inline_index, None);
    let mut scanner = EntityScanner::new(content);
    while !req.is_cancelled() {
        let Some((id, type_name, start, end)) = scanner.next_entity() else {
            break;
        };
        scan.visit(id, type_name, start, end);
    }
    let diagnostics = (scanner.skipped_oversized_ids(), scanner.malformed_record_start().is_some());
    let index = scan.inline_index.take().map(IndexBuilder::finish);
    let (out, index) = finish_scan(scan, index);
    (out, index, diagnostics)
}

#[inline(always)]
fn finish_scan(
    mut scan: Scan<'_, '_>,
    index: Option<ProcessingIndex>,
) -> (ScanOutput, Option<ProcessingIndex>) {
    if let Some(index) = &index {
        index.install(scan.decoder);
    }
    let discovery = scan.discovery;
    if scan.req.is_cancelled() {
        scan.out.prepass_spans = discovery.prepass_spans;
        scan.out.project_id = discovery.project_id;
        scan.out.later_project_ids = discovery.later_project_ids;
        scan.out.site_entity_pos = discovery.site_entity_pos;
        scan.out.building_entity_pos = discovery.building_entity_pos;
        scan.out.mapped_item_plan = discovery.mapped_item_plan;
        return (scan.out, index);
    }
    let mut type_plan = crate::discovery::TypeGeometryPlan::from_scan(
        discovery.types, discovery.mapped_item_plan,
        crate::element::TypeGeometryMode::SuppressInstanced,
    );
    // F2 (#8341): the browser's full-decoder admission, so neither side
    // schedules a type job that can only fail, and both report the record.
    scan.out.omitted_type_records = type_plan.retain_decodable_body_products(scan.decoder);
    for (id, start, end, ty, maps) in type_plan.products {
        for (map, _) in maps {
            scan.out
                .entity_jobs
                .push(EntityJob::new(id, ty.clone(), start, end).for_type_map(map));
        }
    }
    scan.out.prepass_spans = discovery.prepass_spans;
    scan.out.project_id = discovery.project_id;
    scan.out.later_project_ids = discovery.later_project_ids;
    scan.out.site_entity_pos = discovery.site_entity_pos;
    scan.out.building_entity_pos = discovery.building_entity_pos;
    scan.out.mapped_item_plan = type_plan.mapped_item_plan;
    #[cfg(feature = "parity-test-support")]
    crate::parity_test_support::record(scan.out.entity_jobs.iter().map(|j| {
        (
            j.id,
            j.representation_map_id,
            u8::from(j.representation_map_id.is_some()),
        )
    }));
    (scan.out, index)
}

impl<'a, 'd> Scan<'a, 'd> {
    #[inline(always)]
    fn new(
        content: &'a [u8],
        req: &'a ProcessingRequest,
        decoder: &'a mut EntityDecoder<'d>,
        inline_index: Option<IndexBuilder>,
        has_texture_maps: Option<bool>,
    ) -> Self {
        let out = ScanOutput {
            entity_jobs: Vec::with_capacity((content.len() / 512).clamp(16, 2000)),
            prepass_spans: crate::prepass::PrepassSpans::default(),
            project_id: None,
            later_project_ids: Vec::new(),
            presentation_layer_by_assigned_id: FxHashMap::default(),
            rel_defines_spans: Vec::new(),
            georeferencing_candidates: Vec::new(),
            mapped_item_plan: FxHashMap::default(),
            quick: req.features.quick_metadata_bootstrap.then(QuickCollector::default),
            total_entities: 0,
            site_entity_pos: None,
            building_entity_pos: None,
            omitted_type_records: Vec::new(),
            has_texture_maps,
        };
        Self {
            content,
            req,
            decoder,
            inline_index,
            out,
            discovery: crate::discovery::Discovery::new(req.instancing),
        }
    }

    /// One record: index it, skip boring leaf primitives, otherwise classify
    /// and stash or schedule it.
    #[inline(always)]
    fn visit(&mut self, id: u32, type_name: &str, start: usize, end: usize) {
        self.out.total_entities += 1;
        if let Some(index) = &mut self.inline_index {
            index.insert(id, (start, end));
        }
        if is_boring_leaf(type_name) {
            return;
        }
        self.visit_non_boring(id, type_name, start, end);
    }

    /// Classification and span-stashing for non-boring records. Shared by both
    /// serial and parallel scans so `ScanClass::classify`, `is_geometry_job`,
    /// and `type_product_ifc_type` retain a single call site in the native pass.
    fn visit_non_boring(&mut self, id: u32, type_name: &str, start: usize, end: usize) {
        if let Some(ifc_type) = ifc_lite_core::GeoRefExtractor::candidate_type(type_name) {
            self.out.georeferencing_candidates.push((id, ifc_type));
        }
        if let Some(quick) = self.out.quick.as_mut() {
            quick.observe(id, type_name, start);
        }
        let class = ScanClass::classify(type_name);
        if self.stash_span(class, start, end) {
            return;
        }
        if let Some(ifc_type) = self.discovery.observe(self.content, class, id, type_name, start, end) {
            // Spatial exception jobs already have a hierarchy row (#1910).
            if let Some(quick) = self.out.quick.as_mut() {
                if ifc_lite_core::has_geometry_by_name(type_name) {
                    quick.note_element(id, start);
                }
            }
            self.out.entity_jobs.push(EntityJob::new(id, ifc_type, start, end));
        }
    }

    /// Span-stashing records. `true` when the record is fully handled and must
    /// not reach the job scheduling below.
    #[inline(always)]
    fn stash_span(&mut self, class: ScanClass, start: usize, end: usize) -> bool {
        match class {
            ScanClass::PresentationLayerAssignment => {
                if self.req.features.presentation_layers {
                    if let Ok(layer_assignment) = self.decoder.decode_at(start, end) {
                        collect_presentation_layer_assignments(
                            &mut self.out.presentation_layer_by_assigned_id,
                            &layer_assignment,
                        );
                    }
                }
                true
            }
            // Decoded lazily in the lookup phase, and only when referenced by a
            // space/zone (its sole consumer). The inline index holds the span.
            // Individual property values are resolved lazily by id in the same
            // phase (only those a referenced space/zone property set lists).
            ScanClass::PropertySet | ScanClass::Property => true,
            ScanClass::RelDefinesByProperties => {
                // Space/zone property resolution is demand-driven (see the lookup
                // phase and `resolve_space_zone_properties_lazy`). The scan only
                // stashes these spans; property sets and atoms are decoded later,
                // and only for the handful a space/zone actually references —
                // skipping the eager decode of ~25% of a model's entities that was
                // the dominant single-threaded cold-load cost on parse-bound models.
                if self.req.features.properties {
                    self.out.rel_defines_spans.push((start, end));
                }
                true
            }
            _ => false,
        }
    }
}
