// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IfcAlignment centerline extraction for the 3D viewport.
//!
//! IFC4x1 `IfcAlignment` carries its geometry in the `Axis` curve (an
//! `IfcAlignmentCurve` or an `IfcPolyline`); IFC4x3 moved it into the
//! `Representation` (`'Axis'` → `IfcGradientCurve` /
//! `IfcSegmentedReferenceCurve`, `'FootPrint'` → 2D `IfcCompositeCurve`),
//! positioned by the alignment's `ObjectPlacement`. Rather
//! than render it as a triangulated ribbon mesh — which reads as a thin solid
//! strip and not the thin LINE users expect (matching IfcGrid axes and
//! IfcAnnotation curves) — we sample the alignment directrix into a flat
//! line-list vertex buffer and feed it through the renderer's existing
//! `setLineOverlay('alignment', …)` line pipeline.
//!
//! The output is `[x0,y0,z0, x1,y1,z1, …]` line-list pairs in renderer
//! **Y-up, metres** space. The explicit-frame binding uses the exact mesh
//! pre-pass RTC decision before the IFC Z-up → WebGL Y-up swap, so its lines
//! share the mesh frame. The legacy standalone binding detects RTC from the
//! whole source and can differ from an earlier streaming sample or federation
//! override.

use super::IfcAPI;
use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::{locate_axis_curve, AlignmentCurve, GeometryRouter};
use ifc_lite_processing::MeshFrame;
use wasm_bindgen::prelude::*;

/// Station spacing for centerline sampling, in file length units. Mirrors the
/// (now-removed) ribbon processor: 1 unit ≈ 1 m for metre files, with a hard
/// sample cap so sub-metre-unit files on long alignments fall back to a
/// coarser, length-proportional step instead of emitting millions of points.
const SAMPLE_STEP_FILE_UNITS: f64 = 1.0;
const MAX_SAMPLES: usize = 5_000;
/// Keep every resolvable alignment visible. The file gets at most
/// max(1_000_000, number of IfcAlignment records) segments. Above a million
/// records each axis gets only its endpoint chord, with no intermediate samples.
/// Unused samples from short alignments are not redistributed (#14048).
fn segments_per_axis(records: usize) -> usize {
    const SAMPLE_BUDGET: usize = 1_000_000;
    (SAMPLE_BUDGET / records.max(1)).clamp(1, MAX_SAMPLES)
}

#[wasm_bindgen]
impl IfcAPI {
    /// Parse the file and return every `IfcAlignment` directrix as a flat
    /// `Float32Array` of 3D line-list vertices `[x0,y0,z0, x1,y1,z1, …]` in
    /// the renderer's Y-up world space (RTC-subtracted, metres). Consecutive
    /// samples form line segments. Feed straight to
    /// `renderer.setLineOverlay('alignment', ...)`.
    ///
    /// Returns an empty array when the file has no alignments (or none with a
    /// resolvable Axis curve and placement), so the caller can clear the
    /// overlay cheaply. An alignment whose authored placement cannot be
    /// resolved is omitted (#7779).
    #[wasm_bindgen(js_name = parseAlignmentLines)]
    pub fn parse_alignment_lines(&self, content: String) -> js_sys::Float32Array {
        let verts = extract_alignment_line_vertices(&content, None);
        js_sys::Float32Array::from(&verts[..])
    }

    /// Parse alignments in the exact RTC frame selected by the mesh pre-pass.
    #[wasm_bindgen(js_name = parseAlignmentLinesInFrame)]
    pub fn parse_alignment_lines_in_frame(
        &self,
        content: String,
        #[wasm_bindgen(unchecked_param_type = "RtcFrame")] frame: JsValue,
    ) -> Result<js_sys::Float32Array, JsValue> {
        let frame = super::overlay_frame::parse_overlay_frame(&frame)?;
        let verts = extract_alignment_line_vertices(&content, Some(frame));
        Ok(js_sys::Float32Array::from(&verts[..]))
    }
}

/// Pure-Rust core (unit-testable without wasm-bindgen).
pub(crate) fn extract_alignment_line_vertices(
    content: &str,
    frame: Option<MeshFrame>,
) -> Vec<f32> {
    ifc_lite_geometry::with_alignment_sampling_budget(|| extract_lines(content, frame))
}

fn extract_lines(content: &str, frame: Option<MeshFrame>) -> Vec<f32> {
    let entity_index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, entity_index);

    // Unit scale (file units → metres) resolved the same way the mesh
    // pipeline does, so the alignment shares the model's scale; a refused
    // length unit draws nothing (#7678), like the grid and symbolic overlays.
    // Not drained: meshes nothing. Pinned by rust/geometry/tests/issue_3821_auxiliary_routers_mesh_nothing.rs.
    let first_scales = ifc_lite_processing::prepass::resolve_unit_scales(content.as_bytes(), None, &mut decoder);
    let unit_plan = ifc_lite_processing::project_units::ProjectUnitPlan::from_decoder(
        content.as_bytes(), &first_scales, &mut decoder,
    );
    if unit_plan.all_refused() {
        return Vec::new();
    }
    let router = GeometryRouter::with_units(content, &mut decoder);
    let default_scale = router.unit_scale();

    // RTC offset (metres): exact when supplied by the browser mesh pre-pass;
    // otherwise the standalone whole-source choice (#4665, #4799).
    let rtc = frame
        .unwrap_or_else(|| MeshFrame::for_overlay(&router, content.as_bytes(), &mut decoder))
        .rtc_offset();

    // Pass 1 keeps only the alignment spans to size each one's share; pass 2
    // parses, samples and drops one curve at a time, so peak memory stays one
    // parsed curve plus the output buffer (#14048).
    let mut spans = Vec::new();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if ifc_lite_core::keyword_eq(type_name, "IFCALIGNMENT") {
            spans.push((id, start, end));
        }
    }
    let max_segments = segments_per_axis(spans.len());

    let mut out: Vec<f32> = Vec::new();
    let mut omitted = 0usize;
    let mut first_error = None;
    for (id, start, end) in spans {
        let Ok(entity) = decoder.decode_at_with_id(id, start, end) else {
            continue;
        };
        let unit_scale = if unit_plan.is_uniform() {
            default_scale
        } else {
            let scales = unit_plan.scales_for(id);
            if scales.length_unit_refused.is_some() {
                continue;
            }
            decoder.seed_unit_scales(scales.length_unit_scale, scales.plane_angle_to_radians);
            scales.length_unit_scale
        };
        let Some(axis) = locate_axis_curve(&entity, &mut decoder) else {
            continue;
        };
        let alignment = match AlignmentCurve::parse(&axis, &mut decoder) {
            Ok(Some(alignment)) => alignment,
            Ok(None) => continue,
            Err(error) => {
                omitted += 1;
                first_error.get_or_insert((id, error));
                continue;
            }
        };
        let placement_res = if unit_plan.is_uniform() {
            router.resolve_scaled_placement(&entity, &mut decoder)
        } else {
            GeometryRouter::with_scale(unit_scale).resolve_scaled_placement(&entity, &mut decoder)
        };
        let Ok(placement) = placement_res else {
            continue;
        };
        append_alignment_segments(&alignment, unit_scale, &placement, rtc, max_segments, &mut out);
    }
    if let Some((id, error)) = first_error {
        super::gpu_meshes::batch_host::warn(&format!(
            "Omitted {omitted} alignment(s) with parse errors. First failure at #{id}: {error}"
        ));
    }
    out
}

/// Sample one alignment's centerline and append its line-list segments to
/// `out`, in renderer Y-up / RTC-subtracted / metres space.
fn append_alignment_segments(
    alignment: &AlignmentCurve,
    unit_scale: f64,
    placement: &[f64; 16],
    rtc: (f64, f64, f64),
    max_segments: usize,
    out: &mut Vec<f32>,
) {
    let length = alignment.horizontal_length();
    if !(length.is_finite() && length > 0.0) {
        return;
    }

    let raw_count = ((length / SAMPLE_STEP_FILE_UNITS).ceil() as usize).max(1);
    let (step, count) = if raw_count > max_segments {
        (length / max_segments as f64, max_segments + 1)
    } else {
        (SAMPLE_STEP_FILE_UNITS, raw_count + 1)
    };

    // Collect sampled vertices in renderer space.
    let mut pts: Vec<[f32; 3]> = Vec::with_capacity(count);
    for i in 0..count {
        let station = (i as f64 * step).min(length);
        let o = alignment.evaluate(station).origin;
        // file units → metres, then the (already metre-scaled) placement.
        let (lx, ly, lz) = (o.x * unit_scale, o.y * unit_scale, o.z * unit_scale);
        let m = placement;
        let mx = m[0] * lx + m[4] * ly + m[8] * lz + m[12] - rtc.0;
        let my = m[1] * lx + m[5] * ly + m[9] * lz + m[13] - rtc.1;
        let mz = m[2] * lx + m[6] * ly + m[10] * lz + m[14] - rtc.2;
        // IFC Z-up → WebGL Y-up: (x, z, -y). Matches MeshDataJs::new so the
        // line lands on the same ground as the terrain meshes.
        // `+ 0.0` folds the -0.0 a zero northing negates to (grid_lines parity, D24).
        pts.push([mx as f32, mz as f32, -my as f32 + 0.0]);
    }

    // Emit as a line-list: each adjacent pair is one segment. A sample outside
    // f32 range drops the segments it would end rather than the point alone,
    // so its neighbours are never joined across the gap (#14048).
    for w in pts.windows(2) {
        if w.iter().flatten().all(|c| c.is_finite()) {
            out.extend_from_slice(&w[0]);
            out.extend_from_slice(&w[1]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::segments_per_axis;

    #[test]
    fn issue_14230_large_files_keep_one_chord_without_extra_samples() {
        // Check the exact boundary without allocating a million IFC records.
        for n in [1, 200, 201, 500_000, 500_001, 999_999, 1_000_000, 1_000_001, usize::MAX] {
            let share = segments_per_axis(n);
            assert!(share > 0 && share <= 5_000);
            assert!(n.checked_mul(share).unwrap() <= n.max(1_000_000));
            if n > 500_000 {
                assert_eq!(share, 1);
            }
        }
    }
}
