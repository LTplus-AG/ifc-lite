// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Canonical RTC sampling windows: whole-file (`detect_rtc_offset_for_file` /
//! `detect_rtc_anchor_for_file`) and sparse-arena caller-ordered IDs
//! (`sample_rtc_anchor_for_ids`).

use super::GeometryRouter;
use crate::coord_is_large;
use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::{is_geometry_job, EntityDecoder, RtcVerdict};

/// Cap on usable translation samples per RTC detection window.
const MAX_SAMPLES: usize = 50;

/// The votes read so far.
#[derive(Default)]
struct Window {
    translations: Vec<(f64, f64, f64)>,
    near: usize,
}

impl Window {
    /// Add a vote, and whether the verdict is now certain.
    ///
    /// A full window is, and so is one with more than half of a full one near:
    /// on every axis those votes lie within the threshold, and the ones still
    /// to come (24 of 50 at most) are too few to move the median past them on
    /// either side. Reading on would only cost the scan and the probes.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn decided_by(&mut self, vote: Option<(f64, f64, f64)>) -> bool {
        let Some(translation) = vote else { return false };
        self.near += usize::from(!coord_is_large(translation));
        self.translations.push(translation);
        self.translations.len() == MAX_SAMPLES || self.near > MAX_SAMPLES / 2
    }

    fn verdict(&self) -> Option<(f64, f64, f64)> {
        (!self.translations.is_empty()).then(|| GeometryRouter::rtc_offset_from_translations(&self.translations))
    }
}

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
        self.sample_rtc_offset(content, decoder)
    }

    /// Sample RTC translations for an explicit file-ordered list of geometry
    /// candidate entity IDs (up to `MAX_SAMPLES = 50` usable samples), returning
    /// `(anchor, usable_sample_count)`.
    ///
    /// Applies the same [`is_geometry_job`] filter as [`Self::file_geometry_spans`] so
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

    /// The median sampler behind the file- and span-window detectors.
    fn sample_rtc_offset(
        &self,
        content: &[u8],
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        self.sample_rtc_offset_from_spans(
            Self::file_geometry_spans(content).map(|(_id, start, end)| (start, end)),
            decoder,
        )
    }

    fn sample_rtc_offset_from_spans(
        &self,
        spans: impl Iterator<Item = (usize, usize)>,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        // Cap on USABLE samples, not raw jobs: `take` follows `filter_map` so
        // elements that abstain (origin-placed curve/axis-only reps such as
        // IfcAlignmentSegment, which return None) do not consume the sample
        // budget. Otherwise a file that emits 50+ alignment segments before its
        // real large-coordinate solids would fill the window with abstentions,
        // sample zero positions, and miss the re-basing the solids need.
        let mut window = Window::default();
        for (start, end) in spans {
            let Ok(entity) = decoder.decode_at_uncached(start, end) else { continue };
            if window.decided_by(self.sample_element_translation(&entity, decoder)) {
                break;
            }
        }
        window.verdict()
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
    /// The spans are [`Self::file_geometry_spans`] — every geometry-bearing entity of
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
        let scale = self.unit_scale();
        self.detect_rtc_anchor_for_file(content, decoder)
            .map(RtcVerdict::of_anchor)
            .or_else(|| ifc_lite_core::scan_placement_bounds(content, scale).rtc_offset(scale))
    }

    /// [`Self::detect_rtc_offset_for_file`] over caller-supplied file-order
    /// geometry spans `(start, end)` collected during the entity scan, avoiding
    /// a redundant whole-file `EntityScanner` pass.
    ///
    /// `spans` must hold the exact `(start, end)` spans of every
    /// `is_geometry_job` record in `content`, in file order (before priority
    /// sorting, allow-list filtering, or synthetic type-map appending). Falls
    /// back to `scan_placement_bounds` identically when no span yields a usable
    /// translation.
    pub fn detect_rtc_offset_for_spans(
        &self,
        content: &[u8],
        spans: impl IntoIterator<Item = (usize, usize)>,
        decoder: &mut EntityDecoder,
    ) -> Option<RtcVerdict> {
        let scale = self.unit_scale();
        self.sample_rtc_offset_from_spans(spans.into_iter(), decoder)
            .map(RtcVerdict::of_anchor)
            .or_else(|| ifc_lite_core::scan_placement_bounds(content, scale).rtc_offset(scale))
    }

    /// The same sample window for a file whose projects use different units
    /// (#14634). `spans` are `(id, start, end)` in file order. `router_of`
    /// answers the router of the element's own project and seeds the decoder
    /// for it, or `None` when that project's length unit is refused; such an
    /// element is not read and uses no sample.
    ///
    /// Has no placement-bounds fallback: raw points name no project, so the
    /// caller decides whether one scale holds for all of them. The native
    /// pipeline, the browser pre-passes and the overlays all come here through
    /// `UnitRouters` in `ifc_lite_processing`.
    #[doc(hidden)]
    #[inline(never)]
    pub fn detect_rtc_offset_by_project<'r>(
        spans: &mut dyn Iterator<Item = (u32, usize, usize)>,
        decoder: &mut EntityDecoder,
        router_of: &mut dyn FnMut(u32, &mut EntityDecoder) -> Option<&'r GeometryRouter>,
    ) -> Option<RtcVerdict> {
        let mut window = Window::default();
        for (id, start, end) in spans {
            let Some(router) = router_of(id, decoder) else { continue };
            let Ok(entity) = decoder.decode_at_uncached(start, end) else { continue };
            if window.decided_by(router.sample_element_translation(&entity, decoder)) {
                break;
            }
        }
        window.verdict().map(RtcVerdict::of_anchor)
    }

    /// The `(id, start, end)` span of every entity the mesh pre-passes schedule,
    /// in file order: the canonical `geometry_flags_by_name` check, plus (#1910) a
    /// spatial container it blocks by name (`IfcBuilding` et al.) whose instance
    /// carries a non-null Representation, mirroring the entity-job scans in
    /// `rust/processing/src/processor/mod.rs` and
    /// `rust/wasm-bindings/src/api/gpu_meshes/prepass.rs`.
    #[doc(hidden)]
    pub fn file_geometry_spans(content: &[u8]) -> impl Iterator<Item = (u32, usize, usize)> + '_ {
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        std::iter::from_fn(move || scanner.next_entity()).filter_map(move |(id, type_name, start, end)| {
            is_geometry_job(type_name, &content[start..end]).then_some((id, start, end))
        })
    }
}

#[cfg(test)]
#[path = "sample_window_tests.rs"]
mod tests;
