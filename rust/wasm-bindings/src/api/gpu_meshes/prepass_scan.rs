// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming discovery and metadata trigger. No post-scan payload emission.
use super::{
    prepass_discovery::ColumnsDiscovery, prepass_index::SerialIndex, prepass_mode::PrepassMode,
};
use crate::api::IfcAPI;
use ifc_lite_core::{ColumnarEntityIndex, EntityDecoder, EntityScanner, ProjectUnitMap};
use ifc_lite_processing::stream_meta::{resolve_full_meta, MetaMode};
use js_sys::Function;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

pub(super) struct ScannedPrepass {
    pub(super) index: Arc<ColumnarEntityIndex>,
    pub(super) discovery: ColumnsDiscovery,
    pub(super) plane_angle_to_radians: f64,
    pub(super) oversized_id_count: usize,
    pub(super) malformed_record_found: bool,
    /// The host already holds the index (stitched shard columns) and resolves
    /// styles in its own slices: no `entity-index` and no `styles` event.
    pub(super) external_styles: bool,
    /// Set when the file's projects differ in their units (#14634).
    pub(super) units: Option<ProjectUnitMap>,
}

/// Resolves and reports one meta and answers with its plane-angle scale.
pub(super) type OnMeta<'f> = dyn FnMut(
        &ColumnsDiscovery,
        &mut EntityDecoder<'_>,
        MetaMode,
        Option<&ProjectUnitMap>,
    ) -> Result<f64, JsValue>
    + 'f;

/// The meta over the complete index, in the units of every project, and those
/// units when they differ. `early` is
/// the plane-angle scale of a meta already out. That one stands unless the file's
/// projects differ in their units: it read all of them in the first one's
/// (#14634), and as no job is out yet, the host still takes a new one.
#[inline(never)]
pub(super) fn tail_meta(
    content: &[u8],
    discovery: &ColumnsDiscovery,
    decoder: &mut EntityDecoder<'_>,
    early: Option<f64>,
    on_meta: &mut OnMeta<'_>,
) -> Result<(f64, Option<ProjectUnitMap>), JsValue> {
    let units = discovery.project_units(content, decoder);
    let plane_angle_to_radians = match early {
        Some(scale) if units.is_none() => scale,
        _ => on_meta(discovery, decoder, MetaMode::SmallFileSingle, units.as_ref())?,
    };
    Ok((plane_angle_to_radians, units))
}

#[inline(never)]
fn emit_meta(
    api: &IfcAPI,
    content: &[u8],
    on_event: &Function,
    discovery: &ColumnsDiscovery,
    decoder: &mut EntityDecoder<'_>,
    mode: MetaMode,
    units: Option<&ProjectUnitMap>,
) -> Result<f64, JsValue> {
    let (meta_res, site_origin) =
        resolve_full_meta(mode, content, discovery.project_id, discovery.site_position, units, decoder);
    api.collect_pipeline_refusals(decoder);
    super::prepass_events::emit_meta(on_event, &meta_res, site_origin)?;
    Ok(meta_res.plane_angle_to_radians)
}

pub(super) fn scan(
    api: &IfcAPI,
    content: &[u8],
    on_event: &Function,
    mode: PrepassMode<'_>,
    disabled_types: &rustc_hash::FxHashSet<String>,
) -> Result<ScannedPrepass, JsValue> {
    let on_meta: &mut OnMeta<'_> = &mut |discovery, decoder, mode, units| {
        emit_meta(api, content, on_event, discovery, decoder, mode, units)
    };
    match mode {
        PrepassMode::Sharded(columns) => {
            // Discover file-order classes before sorting/deduplicating columns.
            // Existing with_arc_columnar_index reuse is retained, not new work.
            // Out-of-core ingest: the geometry workers hold no source to resolve
            // style slices from, so this pass resolves styles itself (serially,
            // as the serial pre-pass does) and ships the serial `sparse-facts`,
            // after the sorted `entity-index` the workers look ids up in (the
            // host's stitched columns are in file order).
            let sparse = api.emits_sparse_facts();
            let (index, mut discovery) = columns
                .discover_and_build(content, disabled_types, sparse)
                .map_err(|m| JsValue::from_str(&m))?;
            if !sparse {
                discovery.prepass_spans.styled_items = Vec::new();
            }
            let index = Arc::new(index);
            let mut decoder = EntityDecoder::with_arc_columnar_index(content, index.clone());
            let (plane_angle_to_radians, units) = tail_meta(content, &discovery, &mut decoder, None, on_meta)?;
            ifc_lite_core::report_scan_diagnostics(0, false);
            Ok(ScannedPrepass {
                index,
                discovery,
                plane_angle_to_radians,
                oversized_id_count: 0,
                malformed_record_found: false,
                external_styles: !sparse,
                units,
            })
        }
        PrepassMode::Serial => scan_serial(content, disabled_types, api.emits_sparse_facts(), on_meta),
    }
}

pub(super) fn scan_serial(
    content: &[u8],
    disabled_types: &rustc_hash::FxHashSet<String>,
    collect_sparse_facts: bool,
    on_meta: &mut OnMeta<'_>,
) -> Result<ScannedPrepass, JsValue> {
    let mut index = SerialIndex::new(content.len());
    let mut discovery = ColumnsDiscovery::default();
    if collect_sparse_facts {
        discovery.sparse = Some(Default::default());
    }
    let mut shared = ifc_lite_processing::discovery::Discovery::default();
    let mut scanner = EntityScanner::new(content);
    let mut plane_angle = None;
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        index.insert(id, start, end);
        discovery.observe(
            &mut shared,
            content,
            id,
            type_name,
            start,
            end,
            disabled_types,
        );
        // Emit at the same 50th accepted job, even with a late IFCPROJECT.
        // This temporary decoder must drop before the next index insertion.
        if let Some(scanned_through) = discovery.early_meta_end(plane_angle.is_some()) {
            let mut decoder = index.decoder(content);
            plane_angle = Some(on_meta(
                &discovery,
                &mut decoder,
                MetaMode::StreamingPartial { scanned_through },
                None,
            )?);
        }
    }
    discovery.prepass_spans = shared.prepass_spans;
    discovery.later_project_ids = shared.later_project_ids;
    let (plane_angle_to_radians, units) =
        tail_meta(content, &discovery, &mut index.decoder(content), plane_angle, on_meta)?;
    let oversized_id_count = scanner.skipped_oversized_ids();
    let malformed_record_found = scanner.malformed_record_start().is_some();
    ifc_lite_core::report_scan_diagnostics(oversized_id_count, malformed_record_found);
    let index = Arc::new(index.into_columns().map_err(|m| JsValue::from_str(&m))?);
    Ok(ScannedPrepass {
        index,
        discovery,
        plane_angle_to_radians,
        oversized_id_count,
        malformed_record_found,
        external_styles: false,
        units,
    })
}
