// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Canonical RTC sampling windows: whole-file (`detect_rtc_offset_for_file` /
//! `detect_rtc_anchor_for_file`) and sparse-arena caller-ordered IDs
//! (`sample_rtc_anchor_for_ids`).

use super::GeometryRouter;
use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::{is_geometry_job, EntityDecoder, ProjectUnitMap, RtcVerdict};

/// Cap on usable translation samples per RTC detection window.
const MAX_SAMPLES: usize = 50;

impl GeometryRouter {
    /// [`Self::detect_rtc_offset_for_file`]'s window with no placement-bounds
    /// fallback. `None` when no usable translation sample was found, so a caller
    /// can tell "no shift needed" from "detection had no data" — the distinction
    /// the streaming ladder in `ifc_lite_processing::stream_meta` climbs.
    pub fn detect_rtc_anchor_for_file(
        &self,
        content: &[u8],
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        self.sample_rtc_offset(content, None, decoder)
    }

    /// Sample RTC translations for an explicit file-ordered list of geometry
    /// candidate entity IDs (up to `MAX_SAMPLES = 50` usable samples), returning
    /// `(anchor, usable_sample_count)`.
    ///
    /// Applies the same [`is_geometry_job`] filter as [`file_geometry_spans`] so
    /// non-geometry records (e.g., representationless `IfcSite`) cannot skew the
    /// sample window, while preserving `SparseIndex` miss recording whenever a
    /// candidate ID is not yet installed in `decoder`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn sample_rtc_anchor_for_ids(
        &self,
        candidate_ids: &[u32],
        decoder: &mut EntityDecoder,
    ) -> (Option<(f64, f64, f64)>, usize) {
        let translations: Vec<(f64, f64, f64)> = candidate_ids
            .iter()
            .filter_map(|&id| {
                let raw = decoder.get_raw_bytes(id)?;
                let type_name = StepRecord::parse(raw)?.keyword()?;
                if !is_geometry_job(type_name, raw) {
                    return None;
                }
                let entity = decoder.decode_by_id(id).ok()?;
                self.sample_element_translation(&entity, decoder)
            })
            .take(MAX_SAMPLES)
            .collect();
        let count = translations.len();
        let anchor = (!translations.is_empty()).then(|| Self::rtc_offset_from_translations(&translations));
        (anchor, count)
    }

    /// The median sampler behind every whole-file detector here, over the
    /// canonical window. `units` is set for a file whose projects use different
    /// units (#14634); each sample is then read in those of its own project, and
    /// `decoder` is handed back with the scales it came with.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn sample_rtc_offset(
        &self,
        content: &[u8],
        units: Option<&ProjectUnitMap>,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        // The decoder's own scales, and per other unit group a router. Not
        // drained: these mesh nothing.
        let own = units.map(|_| (decoder.length_unit_scale(), decoder.plane_angle_to_radians()));
        let groups = units.map_or(&[][..], ProjectUnitMap::groups);
        let routers: Vec<Self> = groups.iter().map(Self::for_units).collect();
        let mut seeded = None;
        let mut samples: Vec<(f64, f64, f64)> = Vec::new();
        for (id, start, end) in file_geometry_spans(content) {
            let mut router = self;
            if let (Some(units), Some((length, angle))) = (units, own) {
                let group = units.group_of(id);
                if group != seeded {
                    match group {
                        Some(group) => groups[group].seed(decoder),
                        None => decoder.seed_unit_scales(length, angle),
                    }
                    seeded = group;
                }
                router = group.map_or(self, |group| &routers[group]);
                if router.length_unit_refused() {
                    continue;
                }
            }
            if let Ok(entity) = decoder.decode_at_uncached(start, end) {
                samples.extend(router.sample_element_translation(&entity, decoder));
            }
            // Cap on USABLE samples, not raw jobs: elements that abstain
            // (origin-placed curve/axis-only reps such as IfcAlignmentSegment,
            // which return None) do not consume the sample budget. Otherwise a
            // file that emits 50+ alignment segments before its real
            // large-coordinate solids would fill the window with abstentions,
            // sample zero positions, and miss the re-basing the solids need.
            if samples.len() == MAX_SAMPLES {
                break;
            }
        }
        if let (Some((length, angle)), Some(_)) = (own, seeded) {
            decoder.seed_unit_scales(length, angle);
        }
        (!samples.is_empty()).then(|| Self::rtc_offset_from_translations(&samples))
    }

    /// The RTC verdict for `content`: the median over the canonical sample
    /// window, or the full-file placement-bounds scan when that window yielded
    /// no usable translation.
    ///
    /// Single shared entry point for the server processing path, the wasm
    /// prepasses and the overlays, so every one of them makes the identical
    /// needs-shift decision: a model whose sampled placements fail to decode
    /// while raw geometry carries coordinates past
    /// [`crate::LARGE_COORD_THRESHOLD_METERS`] (1 km, was 10 km before
    /// #4934) must be re-based
    /// identically everywhere (previously the wasm prepasses silently fell
    /// back to (0,0,0) and the browser rendered f32 vertex jitter that the
    /// server never saw).
    ///
    /// The spans are [`file_geometry_spans`] — every geometry-bearing entity of
    /// `content`, in file order, sampled lazily to the sampler's usable-sample
    /// cap. They are deliberately NOT a job list the caller passes in: a job
    /// list is a SCHEDULE, and every pipeline schedules differently, so a
    /// caller-supplied window made the median anchor a function of the
    /// scheduler rather than of the model and one file resolved to several
    /// anchors (#4611, pinned by
    /// `wasm-bindings/src/api/gpu_meshes/prepass_tests.rs`).
    ///
    /// `None` means neither ladder found a coordinate to judge; `MeshFrame::select`
    /// in `ifc_lite_processing` decides what that means.
    pub fn detect_rtc_offset_for_file(&self, content: &[u8], decoder: &mut EntityDecoder) -> Option<RtcVerdict> {
        self.detect_rtc_offset_for_projects(content, None, decoder)
    }

    /// [`Self::detect_rtc_offset_for_file`] with the `units` of a file whose
    /// projects differ in them (#14634): the same window, vote and fallback, with
    /// every sample and point read in the units of its own project. A millimetre
    /// project read in metres would vote for an origin a thousand times too far
    /// out, and every mesh of the file would lose its precision to it.
    pub fn detect_rtc_offset_for_projects(
        &self,
        content: &[u8],
        units: Option<&ProjectUnitMap>,
        decoder: &mut EntityDecoder,
    ) -> Option<RtcVerdict> {
        let scale = self.unit_scale();
        self.sample_rtc_offset(content, units, decoder)
            .map(RtcVerdict::of_anchor)
            .or_else(|| match units {
                Some(units) => {
                    let own_scale = (!self.length_unit_refused()).then_some(scale);
                    units.placement_bounds(content, own_scale, decoder).rtc_offset(1.0)
                }
                None => ifc_lite_core::scan_placement_bounds(content, scale).rtc_offset(scale),
            })
    }
}

/// The `(id, start, end)` span of every entity the mesh pre-passes schedule,
/// in file order: the canonical `geometry_flags_by_name` check, plus (#1910) a
/// spatial container it blocks by name (`IfcBuilding` et al.) whose instance
/// carries a non-null Representation, mirroring the entity-job scans in
/// `rust/processing/src/processor/mod.rs` and
/// `rust/wasm-bindings/src/api/gpu_meshes/prepass.rs`.
fn file_geometry_spans(content: &[u8]) -> impl Iterator<Item = (u32, usize, usize)> + '_ {
    let mut scanner = ifc_lite_core::EntityScanner::new(content);
    std::iter::from_fn(move || scanner.next_entity()).filter_map(move |(id, type_name, start, end)| {
        is_geometry_job(type_name, &content[start..end]).then_some((id, start, end))
    })
}
