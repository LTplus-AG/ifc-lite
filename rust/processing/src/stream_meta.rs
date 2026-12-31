// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared streaming pre-pass meta resolution.
//!
//! The browser pre-passes (`buildPrePassOnce` / `buildPrePassStreaming` in
//! `wasm-bindings`) each need the same bundle of load-time metadata before
//! workers can start meshing: the length/plane-angle unit scales, the RTC
//! (relative-to-centre) frame, and the building rotation from `IfcSite`.
//! This module is the single home for that resolution logic so the three
//! call sites can no longer drift.
//!
//! Only the RESOLUTION logic lives here — the wasm side keeps ownership of
//! WHEN the resulting [`StreamMeta`] is emitted. In particular the streaming
//! pre-pass still emits its `meta` event MID-SCAN (as soon as
//! `META_EMIT_JOB_THRESHOLD` geometry jobs are buffered, near the top of the
//! file) so workers spin up early — the ~17 s → ~3 s time-to-first-geometry
//! win on a 986 MB file. This helper does not change that timing; it only
//! factors out the two-vs-three-stage RTC ladder that the two emission sites
//! previously copied.
//!
//! Everything here COMPOSES the existing canonical primitives:
//! [`resolve_unit_scales`](crate::prepass::resolve_unit_scales),
//! [`EntityDecoder::seed_unit_scales`],
//! [`ProjectUnitPlan`] and the crate's `UnitRouters` for files whose projects
//! use different units,
//! [`GeometryRouter::detect_rtc_anchor_for_file`],
//! [`GeometryRouter::detect_rtc_offset_for_file`], the shared
//! [`coord_is_large`](ifc_lite_core::limits::coord_is_large) predicate inside
//! the ladder, and [`MeshFrame::select`] for the frame the ladder's answer
//! turns into.

use crate::mesh_frame::MeshFrame;
use crate::project_units::ProjectUnitPlan;
use crate::unit_routers::{unit_router, UnitRouters};
use ifc_lite_core::limits::coord_is_large;
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;

/// Which RTC-detection ladder [`resolve_stream_meta`] should run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MetaMode {
    /// Streaming early-meta: the caller's `decoder` sees only a PARTIAL entity
    /// index (the file head scanned so far), so RTC detection runs the 3-stage
    /// fallback ladder — partial-index detect → full-index re-detect (triggered
    /// when no large offset was found AND either the `IfcSite` has not been
    /// scanned yet OR the partial index resolved no usable placement chain) →
    /// placement-bounds last resort — instead of silently defaulting to
    /// no-shift and rendering f32 vertex jitter on models whose world offset
    /// lives in late spatial placements.
    ///
    /// `scanned_through` is how far into `content` the caller's index reaches,
    /// as a byte offset at a record boundary. Stage 1 samples only that head,
    /// because nothing past it can resolve a placement chain against a partial
    /// index: sampling the whole file there would decode every entity in the
    /// tail, have all of them abstain, and add a full-file walk (measured
    /// 235 ms on a 343 MB fixture; 7 of 7 fixtures walked to EOF and none of
    /// them contributed a sample) to the mid-scan emission that exists to keep
    /// time-to-first-geometry short.
    StreamingPartial { scanned_through: usize },
    /// The caller's `decoder` already sees the FULL entity index (the
    /// small-file streaming tail, or the single-pass `buildPrePassOnce`), so a
    /// single [`GeometryRouter::detect_rtc_offset_for_file`] is correct.
    SmallFileSingle,
}

/// The load-time metadata both pre-passes emit before workers start meshing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StreamMeta {
    /// IFC length unit → metres.
    pub length_unit_scale: f64,
    /// IFC plane-angle unit → radians.
    pub plane_angle_to_radians: f64,
    /// The frame the workers mesh into. Carries the offset and the
    /// needs-shift decision as one value (see [`MeshFrame`]); the wire fields
    /// `rtcOffset` and `needsShift` are read off it.
    pub frame: MeshFrame,
    /// Z-rotation of the `IfcSite` placement, if any.
    pub building_rotation: Option<f64>,
    /// The unreadable project or unusable factor geometry refuses (see
    /// `UnitScales::length_unit_refused`). `length_unit_scale` is then `1.0`,
    /// a placeholder no mesh may use: every router built from this meta must
    /// call `GeometryRouter::refuse_length_unit`, and the wasm wire sends
    /// `unitScale: NaN` with `unitRefused: true` so batch routers refuse too.
    pub length_unit_refused: Option<u32>,
}

impl StreamMeta {
    /// The scales of `project_id`, the project this meta was resolved from.
    pub fn unit_scales(&self, project_id: Option<u32>) -> ifc_lite_core::UnitScales {
        ifc_lite_core::UnitScales {
            length_unit_scale: self.length_unit_scale,
            plane_angle_to_radians: self.plane_angle_to_radians,
            project_id,
            length_unit_refused: self.length_unit_refused,
        }
    }
}

/// [`resolve_project_meta`]'s answer: the meta and what comes with it.
#[derive(Debug, Clone)]
pub struct ProjectMeta {
    /// The wire bundle. Its two scales are the first project's.
    pub meta: StreamMeta,
    /// World translation of the `IfcSite`, as [`resolve_site_origin`] describes it.
    pub site_origin: Option<[f64; 3]>,
    /// The units of each element, or `None` when one set holds for the whole file.
    pub units: Option<ProjectUnitPlan>,
}

/// [`resolve_project_meta`] for a caller that holds no project list. Finds the
/// projects in `decoder`; `project_id` is the hint for a file with only one.
pub fn resolve_stream_meta(
    mode: MetaMode,
    content: &[u8],
    project_id: Option<u32>,
    site_position: Option<(u32, usize, usize)>,
    decoder: &mut EntityDecoder,
) -> StreamMeta {
    let found = decoder.project_ids();
    let project_ids = if found.len() > 1 { &found[..] } else { project_id.as_slice() };
    resolve_project_meta(mode, content, project_ids, site_position, decoder).meta
}

/// Resolve the full [`StreamMeta`] bundle for one pre-pass emission point.
///
/// Seeds the caller's `decoder` with the resolved unit scales (so nothing
/// downstream re-pays the `IFCPROJECT` hunt) and leaves it seeded on return.
/// The caller owns emission — this only computes.
///
/// `project_ids` are the file's projects in file order; none makes the unit
/// resolver look for one. When they use different units, the site and every RTC
/// sample are read in the units of their own project, as the native pipeline
/// reads them (#14634). That needs the relationships of the whole file, so
/// `mode` then makes no difference and a caller with a partial index should wait
/// for the end of its scan. One project costs no more than its unit lookup.
///
/// Takes no job list: the RTC sample window is the file's, not the caller's
/// (see [`GeometryRouter::detect_rtc_offset_for_file`], #4611). `mode` selects
/// the ladder, which is about what the caller's `decoder` can RESOLVE, not
/// about which entities it wants sampled.
pub fn resolve_project_meta(
    mode: MetaMode,
    content: &[u8],
    project_ids: &[u32],
    site_position: Option<(u32, usize, usize)>,
    decoder: &mut EntityDecoder,
) -> ProjectMeta {
    if project_ids.len() > 1 && mode != MetaMode::SmallFileSingle {
        let index = crate::build_entity_index_parallel(content);
        let mut full = EntityDecoder::with_index(content, index);
        let whole = MetaMode::SmallFileSingle;
        let resolved = resolve_project_meta(whole, content, project_ids, site_position, &mut full);
        let meta = &resolved.meta;
        decoder.seed_unit_scales(meta.length_unit_scale, meta.plane_angle_to_radians);
        return resolved;
    }
    // Unit scales via the shared resolver (handles a missing project-id hint
    // and partial-index chains internally), then seed the decoder.
    let project_id = project_ids.first().copied();
    let resolved = crate::prepass::resolve_unit_scales(content, project_id, decoder);
    let first = ifc_lite_core::UnitScales {
        length_unit_scale: resolved.geometry_length_scale(),
        ..resolved
    };
    decoder.seed_unit_scales(first.length_unit_scale, first.plane_angle_to_radians);
    let units = (project_ids.len() > 1)
        .then(|| ProjectUnitPlan::resolve(content, project_ids, &first, decoder))
        .filter(|units| !units.is_uniform());

    // Not drained: meshes nothing. Pinned by rust/geometry/tests/issue_3821_auxiliary_routers_mesh_nothing.rs.
    let router = unit_router(&first);
    let (detected, site) = match &units {
        Some(units) => {
            let routers = UnitRouters::new(units, &router);
            let spans = &mut GeometryRouter::file_geometry_spans(content);
            let detected = routers.detect_rtc_offset(content, spans, decoder);
            let site = site_position.and_then(|pos| {
                resolve_site_placement(pos, routers.of(pos.0, decoder)?, decoder)
            });
            routers.finish(decoder);
            (detected, site)
        }
        None => {
            let detected = match mode {
                MetaMode::StreamingPartial { scanned_through } => {
                    resolve_partial_rtc(&router, content, scanned_through, site_position, decoder)
                }
                MetaMode::SmallFileSingle => router.detect_rtc_offset_for_file(content, decoder),
            };
            let site = site_position.and_then(|pos| resolve_site_placement(pos, &router, decoder));
            (detected, site)
        }
    };
    // No site tier here: the browser meshes in world axes and reports the
    // site rotation separately as `building_rotation`. The native pipeline
    // passes the site translation to the same selector, and that one argument
    // is the whole difference between the two frames.
    let frame = MeshFrame::select(None, detected);

    let meta = StreamMeta {
        length_unit_scale: first.length_unit_scale,
        plane_angle_to_radians: first.plane_angle_to_radians,
        frame,
        building_rotation: site.as_ref().and_then(ifc_lite_geometry::rotation_angle_about_z),
        length_unit_refused: first.length_unit_refused,
    };
    ProjectMeta { meta, site_origin: site.and_then(placement_origin), units }
}

/// [`resolve_stream_meta`] for a sparse-arena pre-pass: resolves unit scales
/// directly through the caller's sparse `decoder` for an explicit `project_id`
/// (preserving `SparseIndex` miss tracking across `IfcProject` /
/// `IfcConversionBasedUnit` / `IfcMeasureWithUnit` / `IfcSIUnit` — never
/// scanning the partial sparse arena for `IFCPROJECT`), samples RTC placements
/// over caller-supplied file-ordered `rtc_candidate_ids` (up to 50 usable
/// samples), and returns `(StreamMeta, rtc_sample_count)`.
///
/// Never runs `scan_placement_bounds` against the partial sparse arena: when
/// all products abstain (`rtc_sample_count == 0`), the whole-file fallback
/// scans every `IfcCartesianPoint` in the file, so the sparse caller must fall
/// back to the whole-file pre-pass to preserve byte-identity. It must do the
/// same when [`ProjectUnitPlan::units_differ`] for a later `IfcProject`
/// (#14634): the sparse arena does not say which elements that project owns.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn resolve_stream_meta_sparse(
    project_id: u32,
    site_position: Option<(u32, usize, usize)>,
    rtc_candidate_ids: &[u32],
    decoder: &mut EntityDecoder,
) -> (StreamMeta, usize) {
    let unit_scales = ifc_lite_core::UnitScales::resolve_complete(decoder, project_id);
    let length_unit_scale = unit_scales.geometry_length_scale();
    decoder.seed_unit_scales(length_unit_scale, unit_scales.plane_angle_to_radians);

    let mut router = GeometryRouter::with_scale(length_unit_scale);
    if unit_scales.length_unit_refused.is_some() {
        router.refuse_length_unit();
    }

    let (anchor, sample_count) = router.sample_rtc_anchor_for_ids(rtc_candidate_ids, decoder);
    let detected = anchor.map(ifc_lite_core::RtcVerdict::of_anchor);
    let frame = MeshFrame::select(None, detected);
    let building_rotation =
        site_position.and_then(|pos| resolve_building_rotation(pos, &router, decoder));

    (
        StreamMeta {
            length_unit_scale,
            plane_angle_to_radians: unit_scales.plane_angle_to_radians,
            frame,
            building_rotation,
            length_unit_refused: unit_scales.length_unit_refused,
        },
        sample_count,
    )
}

/// The streaming early-meta 3-stage RTC ladder against a PARTIAL index.
///
/// 1. Detect over the canonical window restricted to the scanned head, which is
///    all a partial index can resolve placements in. Still file order and still
///    not the caller's job list (#4611); the head is a fact about the index, not
///    about the schedule.
/// 2. If no large offset was found AND either the `IfcSite` hasn't been
///    scanned yet OR the partial index resolved NO usable placement samples,
///    re-detect against a freshly built FULL index. A successful "no shift"
///    (0,0,0) that DID resolve samples must not pay for this.
/// 3. Last resort: only when NO detection (partial or full) found any usable
///    placement translation, fall back to the raw placement-bounds scan
///    (unit-scaled to metres).
///
/// `None` only when every stage came back without a coordinate to judge;
/// `Some(RtcVerdict::Small)` is a detection that resolved samples and
/// concluded "no shift", which the later stages must not override.
///
/// Mirrors the server needs-shift decision so a browser and the native
/// pipeline re-base a given model identically.
fn resolve_partial_rtc(
    router: &GeometryRouter,
    content: &[u8],
    scanned_through: usize,
    site_position: Option<(u32, usize, usize)>,
    decoder: &mut EntityDecoder,
) -> Option<ifc_lite_core::RtcVerdict> {
    let head = &content[..scanned_through.min(content.len())];
    let mut rtc_offset = router.detect_rtc_anchor_for_file(head, decoder);
    let found_large = rtc_offset.is_some_and(coord_is_large);

    if !found_large && (site_position.is_none() || rtc_offset.is_none()) {
        let full_index = crate::build_entity_index_parallel(content);
        let mut full_decoder = EntityDecoder::with_index(content, full_index);
        if let Some(full_rtc) = router.detect_rtc_anchor_for_file(content, &mut full_decoder) {
            // The full index resolved the placement chain: a successful
            // detection whether it shifts (large) or not. It replaces a
            // partial-pass "no data", and a partial-pass "no shift" only when
            // the full pass found the shift the partial index could not see.
            if coord_is_large(full_rtc) || rtc_offset.is_none() {
                rtc_offset = Some(full_rtc);
            }
        }
    }

    // Stage 3 spells the bounds arm that `detect_rtc_offset_for_file` also has,
    // deliberately: the ladder must run its full-index re-detect BETWEEN the
    // sampler and the bounds scan, and folding the two together would let a
    // full-pass abstention reach the bounds scan even when stage 1 had already
    // resolved a usable "no shift".
    rtc_offset.map(ifc_lite_core::RtcVerdict::of_anchor).or_else(|| {
        // scan_placement_bounds reads raw IfcCartesianPoint values (FILE
        // units); rtc_offset applies the unit scale before the 1 km gate
        // (LARGE_COORD_THRESHOLD_METERS, lowered from 10 km by #4934).
        ifc_lite_core::scan_placement_bounds(content, router.unit_scale()).rtc_offset(router.unit_scale())
    })
}

/// Building rotation = Z-rotation of the `IfcSite` scaled placement, composing
/// the router's placement resolution with the shared rotation extractor.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn resolve_building_rotation(
    site_pos: (u32, usize, usize),
    router: &GeometryRouter,
    decoder: &mut EntityDecoder,
) -> Option<f64> {
    let matrix = resolve_site_placement(site_pos, router, decoder)?;
    ifc_lite_geometry::rotation_angle_about_z(&matrix)
}

/// The `IfcSite`'s scaled world placement (column-major, translation in metres).
fn resolve_site_placement(
    site_pos: (u32, usize, usize),
    router: &GeometryRouter,
    decoder: &mut EntityDecoder,
) -> Option<[f64; 16]> {
    let (site_id, start, end) = site_pos;
    let site_entity = decoder.decode_at_with_id(site_id, start, end).ok()?;
    router.resolve_scaled_placement(&site_entity, decoder).ok()
}

/// World translation of the `IfcSite` placement in metres (IFC Z-up, before
/// any RTC shift), resolved with `meta`'s length unit. `None` without a site,
/// when the placement does not resolve or is non-finite, or when the unit was
/// refused.
///
/// Only for a site in a project with `meta`'s units;
/// [`ProjectMeta::site_origin`] is right for every file.
///
/// Lets georeferencing tell an authored site anchor apart from the building's
/// own extent: #9480's export writes that anchor in map units, height
/// included, and the geometry bounds cannot say how much of the model's Z is
/// the site's. A function beside [`StreamMeta`] rather than a field on it, so
/// the struct callers build literally keeps its shape.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn resolve_site_origin(
    meta: &StreamMeta,
    site_position: Option<(u32, usize, usize)>,
    decoder: &mut EntityDecoder,
) -> Option<[f64; 3]> {
    if meta.length_unit_refused.is_some() {
        return None;
    }
    let router = GeometryRouter::with_scale(meta.length_unit_scale);
    placement_origin(resolve_site_placement(site_position?, &router, decoder)?)
}

/// The translation of a column-major placement in metres, when it is finite.
fn placement_origin(m: [f64; 16]) -> Option<[f64; 3]> {
    let origin = [m[12], m[13], m[14]];
    origin.iter().all(|v| v.is_finite()).then_some(origin)
}

#[cfg(test)]
#[path = "stream_meta_tests.rs"]
mod tests;
