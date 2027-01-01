// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in alignment samples: f64 absolute IFC Z-up metres, never renderer lines.
use crate::alignment::station::StationCurve;
use crate::{locate_axis_curve, AlignmentCurve, Error, GeometryRouter, Result};
use ifc_lite_core::{
    build_entity_index, keyword_eq, slot, EntityDecoder, EntityScanner, IfcType,
};
use crate::alignment_units::{AlignmentScales, AlignmentUnitsOf, NO_LENGTH_UNIT};
use serde::Serialize;

const MAX_OUTPUT_SAMPLES: usize = 1_000_000;
const MAX_DIAGNOSTICS: usize = 1_000;

/// Output bounds include both endpoints. Distance starts at the physical start,
/// irrespective of authored chainage; spacing is horizontal distance in metres.
#[derive(Debug, Clone, Copy)]
pub struct AlignmentSamplingOptions {
    pub spacing_m: f64,
    pub max_samples_per_axis: usize,
    pub max_total_samples: usize,
}
impl Default for AlignmentSamplingOptions {
    fn default() -> Self {
        Self {
            spacing_m: 1.0,
            max_samples_per_axis: 5_001,
            max_total_samples: 100_000,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct AlignmentSamplingReport {
    pub axes: Vec<SampledAlignmentAxis>,
    pub diagnostics: Vec<AlignmentSamplingDiagnostic>,
    /// Number suppressed after the bounded diagnostic buffer filled.
    pub diagnostics_omitted: usize,
}
#[derive(Debug, Serialize)]
#[allow(non_snake_case)] // Public IFC EXPRESS attribute names are exact.
pub struct SampledAlignmentAxis {
    pub express_id: u32,
    pub GlobalId: Option<String>,
    pub Name: Option<String>,
    pub geometric_horizontal_length_m: f64,
    pub samples: Vec<AlignmentSample>,
}
#[derive(Debug, Serialize)]
pub struct AlignmentSample {
    pub geometric_horizontal_distance_m: f64,
    pub point: [f64; 3],
    pub tangent: [f64; 3],
}
#[derive(Debug, Serialize)]
pub struct AlignmentSamplingDiagnostic {
    pub express_id: Option<u32>,
    pub code: AlignmentSamplingDiagnosticCode,
    pub message: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AlignmentSamplingDiagnosticCode {
    UnitResolution,
    InvalidAxis,
    ApproximateCurve,
    AxisSampleLimit,
    TotalSampleLimit,
}
impl AlignmentSamplingReport {
    fn diagnostic(
        &mut self,
        id: Option<u32>,
        code: AlignmentSamplingDiagnosticCode,
        message: impl Into<String>,
    ) {
        if self.diagnostics.len() == MAX_DIAGNOSTICS {
            self.diagnostics_omitted = self.diagnostics_omitted.saturating_add(1);
            return;
        }
        self.diagnostics.push(AlignmentSamplingDiagnostic {
            express_id: id,
            code,
            message: message.into(),
        });
    }
}

/// Shared evaluated axis. Retains the canonical evaluator before renderer
/// conversion, so a future WASM consumer can request an f64 frame at any distance.
#[allow(non_snake_case)] // Public IFC EXPRESS attribute names are exact.
pub struct AlignmentAxis {
    pub express_id: u32,
    pub GlobalId: Option<String>,
    pub Name: Option<String>,
    pub approximate: bool,
    bounded: StationCurve,
    breaks: std::sync::OnceLock<Vec<f64>>,
    placement: [f64; 16],
    unit_scale: f64,
}
impl AlignmentAxis {
    /// Resolve one retained evaluator. Missing units, placement and directrix
    /// fail explicitly; no fallback identity, scale or truncated success.
    pub fn from_content<T>(content: &T, express_id: u32) -> Result<Self>
    where
        T: AsRef<[u8]> + ?Sized,
    {
        Self::from_content_by_project(content.as_ref(), express_id, &|_, _| None)
    }
    /// [`Self::from_content`] for a file whose projects can use different units
    /// (#14634). Callers come here through `alignment_axis` in
    /// `ifc_lite_processing`.
    #[doc(hidden)]
    pub fn from_content_by_project(content: &[u8], express_id: u32, units_of: AlignmentUnitsOf) -> Result<Self> {
        let mut decoder = EntityDecoder::with_index(content, build_entity_index(content)).with_strict_reals();
        let scale = AlignmentScales::resolve(&[express_id], units_of, &mut decoder).of(0, &mut decoder)?;
        let _budget = crate::curve_segment::budget::scope();
        Self::from_decoder(express_id, &mut decoder, scale)
    }
    fn from_decoder(id: u32, decoder: &mut EntityDecoder, unit_scale: f64) -> Result<Self> {
        let entity = decoder.decode_by_id(id)?;
        if entity.ifc_type != IfcType::IfcAlignment {
            return Err(Error::geometry("Requested entity is not IfcAlignment"));
        }
        let directrix = locate_axis_curve(&entity, decoder)
            .ok_or_else(|| Error::geometry("No supported Axis or FootPrint directrix"))?;
        let approximate = matches!(
            directrix.ifc_type,
            IfcType::IfcGradientCurve | IfcType::IfcCompositeCurve
        );
        let bounded = AlignmentCurve::parse_for_sampling(&directrix, decoder)?
            .ok_or_else(|| Error::geometry("Unsupported or incomplete directrix"))?;
        crate::alignment_sampling_placement::validate_placement(&entity, decoder)?;
        let approximate = approximate || bounded.curve.uses_approximation();
        let placement = GeometryRouter::with_scale(unit_scale)
            .resolve_scaled_placement_strict(&entity, decoder)?;
        let axis = Self {
            bounded,
            breaks: Default::default(),
            placement,
            unit_scale,
            express_id: id,
            // `string_at` is already decoded (CORE-16): decoding it again read
            // a name that spells an escape (`\\X2\\...`) as that escape.
            GlobalId: entity.string_at(slot::IfcAlignment::GLOBAL_ID).map(str::to_owned),
            Name: entity.string_at(slot::IfcAlignment::NAME).map(str::to_owned),
            approximate,
        };
        if !axis.length_m().is_finite() || axis.length_m() <= 0.0 {
            return Err(Error::geometry("Axis length must be finite and positive"));
        }
        Ok(axis)
    }
    fn file_boundaries(&self) -> &[f64] {
        self.breaks.get_or_init(|| self.bounded.station_breaks())
    }

    // Converting a knot to metres and back can move it across a corner.
    // Compare in the exported units, without an epsilon that merges close knots.
    fn file_station(&self, distance_m: f64) -> f64 {
        if self.unit_scale == 1.0 {
            return distance_m;
        }
        let knots = self.file_boundaries();
        let i = knots.partition_point(|s| s * self.unit_scale < distance_m);
        if let Some(&knot) = knots.get(i) {
            if knot * self.unit_scale == distance_m {
                return knot;
            }
        }
        let station = distance_m / self.unit_scale;
        // The first representable distance beyond a knot can divide back
        // onto it. Keep that distance on the outgoing edge.
        if i > 0 && station <= knots[i - 1] {
            return knots[i - 1].next_up();
        }
        station
    }

    /// Primitive/profile breakpoints in physical horizontal metres. This uses
    /// the retained canonical curve, before renderer sampling or conversion.
    pub fn geometric_boundaries_m(&self) -> Vec<f64> {
        self.file_boundaries().iter().map(|s| s * self.unit_scale).collect()
    }
    pub fn length_m(&self) -> f64 {
        self.bounded.domain_length() * self.unit_scale
    }
    pub fn evaluate(&self, distance_m: f64) -> Result<AlignmentSample> {
        let frame = self.bounded.evaluate_checked(self.file_station(distance_m))?;
        let p = frame.origin * self.unit_scale;
        let t = frame.tangent;
        let m = &self.placement;
        let point = [
            m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
            m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
            m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
        ];
        let mut tangent = [
            m[0] * t.x + m[4] * t.y + m[8] * t.z,
            m[1] * t.x + m[5] * t.y + m[9] * t.z,
            m[2] * t.x + m[6] * t.y + m[10] * t.z,
        ];
        let norm = tangent.iter().map(|v| v * v).sum::<f64>().sqrt();
        if !point.iter().chain(tangent.iter()).all(|v| v.is_finite())
            || !norm.is_finite()
            || norm <= 0.0
        {
            return Err(Error::geometry(format!(
                "Nonfinite or degenerate frame at geometric distance {distance_m} m"
            )));
        }
        tangent.iter_mut().for_each(|v| *v /= norm);
        Ok(AlignmentSample {
            geometric_horizontal_distance_m: distance_m,
            point,
            tangent,
        })
    }
}

/// Sample every resolvable alignment in source order. Failed axes are reported;
/// no identity-placement or implicit-metre fallback is permitted. When bounds
/// coarsen spacing both endpoints remain; exhausted total budgets omit later
/// axes with explicit diagnostics. The cap applies to emitted samples, not IFC
/// parsing memory (which is bounded by input size and canonical refwalk guards).
pub fn sample_alignment_axes<T>(
    content: &T,
    options: AlignmentSamplingOptions,
) -> Result<AlignmentSamplingReport>
where
    T: AsRef<[u8]> + ?Sized,
{
    sample_alignment_axes_by_project(content.as_ref(), options, &|_, _| None)
}

/// [`sample_alignment_axes`] for a file whose projects can use different units
/// (#14634). `units_of` gets the alignments in file order. Callers come here
/// through `sample_alignment_axes` in `ifc_lite_processing`.
#[doc(hidden)]
pub fn sample_alignment_axes_by_project(
    content: &[u8],
    options: AlignmentSamplingOptions,
    units_of: AlignmentUnitsOf,
) -> Result<AlignmentSamplingReport> {
    if !options.spacing_m.is_finite()
        || options.spacing_m <= 0.0
        || options.max_samples_per_axis < 2
        || options.max_total_samples < 2
        || options.max_samples_per_axis > MAX_OUTPUT_SAMPLES
        || options.max_total_samples > MAX_OUTPUT_SAMPLES
    {
        return Err(Error::geometry(
            "spacing_m must be finite and positive; sample bounds must be 2..=1000000",
        ));
    }
    let mut report = AlignmentSamplingReport {
        axes: vec![],
        diagnostics: vec![],
        diagnostics_omitted: 0,
    };
    let mut scanner = EntityScanner::new(content);
    let mut ids = Vec::new();
    while let Some((id, name, _, _)) = scanner.next_entity() {
        if keyword_eq(name, "IFCALIGNMENT") {
            ids.push(id);
        }
    }
    if ids.is_empty() {
        return Ok(report);
    }
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content)).with_strict_reals(); // #7678
    let scales = AlignmentScales::resolve(&ids, units_of, &mut decoder);
    if scales.none_readable() {
        report.diagnostic(None, AlignmentSamplingDiagnosticCode::UnitResolution, NO_LENGTH_UNIT);
        return Ok(report);
    }
    let _budget = crate::curve_segment::budget::scope();
    let mut evaluated = 0;
    for (index, id) in ids.into_iter().enumerate() {
        let Ok(unit_scale) = scales.of(index, &mut decoder) else {
            report.diagnostic(Some(id), AlignmentSamplingDiagnosticCode::UnitResolution, NO_LENGTH_UNIT);
            continue;
        };
        let remaining = options.max_total_samples - evaluated;
        if remaining < 2 {
            report.diagnostic(
                Some(id),
                AlignmentSamplingDiagnosticCode::TotalSampleLimit,
                "Axis omitted: fewer than two samples remain in total budget",
            );
            continue;
        }
        let result = (|| -> Result<(SampledAlignmentAxis, bool, bool, bool)> {
            // This report names the axis itself; nothing is left for the next
            // item meshed on this thread.
            let axis = crate::processors::diagnostic_capture::capture(|| {
                AlignmentAxis::from_decoder(id, &mut decoder, unit_scale)
            })
            .0?;
            let approximate = axis.approximate;
            let length = axis.length_m();
            // Compare in f64 before casting so even a subnormal spacing cannot
            // overflow an integer or allocate unbounded output.
            let requested_segments = (length / options.spacing_m).ceil().max(1.0);
            let cap = options.max_samples_per_axis.min(remaining);
            let segments = requested_segments.min((cap - 1) as f64) as usize;
            let capped = requested_segments > segments as f64;
            let mut samples = Vec::with_capacity(segments + 1);
            for i in 0..=segments {
                let distance = if i == segments {
                    length
                } else if capped {
                    length * (i as f64 / segments as f64)
                } else {
                    i as f64 * options.spacing_m
                };
                // Failed axes still consume frame work: a late invalid frame
                // must not reset the model-wide sampling budget.
                evaluated += 1;
                samples.push(axis.evaluate(distance)?);
            }
            Ok((
                SampledAlignmentAxis {
                    express_id: id,
                    GlobalId: axis.GlobalId,
                    Name: axis.Name,
                    geometric_horizontal_length_m: length,
                    samples,
                },
                approximate,
                requested_segments >= options.max_samples_per_axis as f64
                    && options.max_samples_per_axis <= remaining,
                requested_segments >= remaining as f64 && remaining <= options.max_samples_per_axis,
            ))
        })();
        match result {
            Ok((axis, approximate, axis_capped, total_capped)) => {
                if approximate {
                    report.diagnostic(Some(id), AlignmentSamplingDiagnosticCode::ApproximateCurve, "Uses canonical curve approximation: medium-quality tessellation or approximated transition subtype");
                }
                if axis_capped {
                    report.diagnostic(
                        Some(id),
                        AlignmentSamplingDiagnosticCode::AxisSampleLimit,
                        "Per-axis sample bound coarsened spacing; endpoints retained",
                    );
                }
                if total_capped {
                    report.diagnostic(
                        Some(id),
                        AlignmentSamplingDiagnosticCode::TotalSampleLimit,
                        "Total sample bound coarsened spacing; endpoints retained",
                    );
                }
                report.axes.push(axis);
            }
            Err(error) => report.diagnostic(
                Some(id),
                AlignmentSamplingDiagnosticCode::InvalidAxis,
                error.to_string(),
            ),
        }
    }
    Ok(report)
}

#[cfg(test)]
#[path = "alignment_sampling_tests.rs"]
mod tests;
