// SPDX-License-Identifier: MPL-2.0
//! Owned f64 ribbon samples before the production mesh builder.
//! Sampling retains file length units and the original fixed ribbon width;
//! router unit scaling and product placement remain separate. Coordinates stay
//! f64 until the mesh is built, which subtracts the router's RTC or, on the
//! product path, a local anchor first, so a georeferenced alignment keeps its
//! ribbon width at national-grid magnitudes.
use super::{MAX_SAMPLES, RIBBON_HALF_WIDTH_FILE_UNITS, SAMPLE_STEP_FILE_UNITS};
use crate::alignment::station::{has_plan_transition, StationCurve};
use crate::{Mesh, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Point3, Vector3};

#[derive(Debug, Clone)]
pub(crate) enum AlignmentPlan {
    Empty,
    Ribbon {
        left_pts: Vec<Point3<f64>>,
        right_pts: Vec<Point3<f64>>,
        /// The router's RTC in file units, subtracted before f32 narrowing.
        rtc: Option<(f64, f64, f64)>,
    },
}

pub(super) fn lower(entity: &DecodedEntity, decoder: &mut EntityDecoder,
    rtc: Option<(f64, f64, f64)>) -> Result<AlignmentPlan> {
    // The Axis curve attribute index depends on the IFC version. Try
    // the IFC4X1 layout (attribute 7) first, then a small fallback
    // window — any IfcRef that resolves to a curve we can parse via
    // StationCurve::parse wins. Keep reports in the enclosing item capture.
    let curve = crate::alignment_axis::locate_axis_curve(entity, decoder).ok_or_else(|| {
        crate::Error::geometry(
            "IfcAlignment missing recognisable Axis curve (expected IfcAlignmentCurve or IfcPolyline)"
                .to_string(),
        )
    })?;

    let alignment = match StationCurve::parse(&curve, decoder)? {
        Some(a) => a.curve,
        None => return Ok(AlignmentPlan::Empty),
    };

    let length = alignment.horizontal_length();
    if !(length.is_finite() && length > 0.0) {
        return Ok(AlignmentPlan::Empty);
    }

    // Adaptive sample step: prefer the 1-file-unit default, but fall
    // back to a length-proportional step when that would exceed
    // MAX_SAMPLES keeps sampling bounded in sub-metre file units.
    let raw_count = ((length / SAMPLE_STEP_FILE_UNITS).ceil() as usize).max(1);
    let (sample_step, sample_count) = if raw_count > MAX_SAMPLES {
        (length / MAX_SAMPLES as f64, MAX_SAMPLES + 1)
    } else {
        (SAMPLE_STEP_FILE_UNITS, raw_count + 1)
    };
    let grid = (0..sample_count).map(|i| (i as f64 * sample_step).min(length));
    let refine = has_plan_transition(&curve, decoder);
    let scale = if refine { decoder.length_unit_scale() } else { 1.0 };
    let stations = if refine {
        refined_grid(&alignment, grid.clone(), scale).unwrap_or_else(|| {
            crate::processors::note_face_refused(&IfcType::IfcAlignment);
            grid.collect()
        })
    } else {
        grid.collect()
    };
    let mut left_pts = Vec::with_capacity(stations.len());
    let mut right_pts = Vec::with_capacity(stations.len());

    for (station, frame) in alignment.section_frames(stations, refine.then_some(scale)) {
        let offset = frame.right * RIBBON_HALF_WIDTH_FILE_UNITS;
        let (left, right) = (frame.origin - offset, frame.origin + offset);
        // A segment the evaluator cannot place (a NaN or infinite radius,
        // say) refuses the alignment rather than writing NaN vertices.
        if !(finite(&left) && finite(&right)) {
            return Err(crate::Error::geometry(format!(
                "IfcAlignment #{} evaluates to a non-finite point at station {station}",
                entity.id
            )));
        }
        left_pts.push(left);
        right_pts.push(right);
    }

    Ok(AlignmentPlan::Ribbon { left_pts, right_pts, rtc })
}

/// Keep the grid for grades and straight sections. Between grid stations the
/// largest deviation of a piecewise linear plan occurs at a knot. Interior
/// knots have a separate allowance, so they cannot crowd out the grid.
fn refined_grid(
    alignment: &crate::AlignmentCurve,
    grid: impl Iterator<Item = f64>,
    scale: f64,
) -> Option<Vec<f64>> {
    let mut stations = Vec::new();
    let mut knots = alignment.horizontal_chords().map(|(s, _)| s).peekable();
    let mut remaining = MAX_SAMPLES;
    let mut a = 0.0;
    for b in grid {
        let first = stations.len();
        let start = alignment.evaluate(a).origin;
        let end = alignment.evaluate(b).origin;
        let mut misses = false;
        while let Some(s) = knots.next_if(|s| *s < b) {
            if s <= a { continue; }
            let offset = start.lerp(&end, (s - a) / (b - a)) - alignment.evaluate(s).origin;
            misses |= offset.x.hypot(offset.y) * scale > crate::math::tol::CHORD_TOL_M;
            if stations.len() - first <= remaining {
                stations.push(s);
            }
        }
        if misses {
            remaining = remaining.checked_sub(stations.len() - first)?;
        } else {
            stations.truncate(first);
        }
        stations.push(b);
        a = b;
    }
    Some(stations)
}

fn finite(p: &Point3<f64>) -> bool {
    p.iter().all(|c| c.is_finite())
}

/// The integral anchor a ribbon is meshed relative to when it lies beyond
/// [`crate::LARGE_COORD_THRESHOLD_METERS`] in file units: its bounding-box
/// centre, rounded so the anchor itself is exact. `None` near the origin,
/// where absolute f32 positions are precise and stay bit for bit as before.
fn anchor(left_pts: &[Point3<f64>], right_pts: &[Point3<f64>]) -> Option<Point3<f64>> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in left_pts.iter().chain(right_pts) {
        for k in 0..3 {
            min[k] = min[k].min(p[k]);
            max[k] = max[k].max(p[k]);
        }
    }
    let large = |c: [f64; 3]| crate::coord_is_large((c[0], c[1], c[2]));
    (large(min) || large(max)).then(|| Point3::from(std::array::from_fn(|k| min[k].midpoint(max[k]).round())))
}

impl AlignmentPlan {
    /// The ribbon in the frame it was lowered in: absolute file units, or
    /// relative to the router's RTC (`rtc_applied`) when one was supplied.
    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        let Self::Ribbon { left_pts, right_pts, rtc } = self else {
            return Ok(Mesh::new());
        };
        let offset = rtc.map_or_else(Vector3::zeros, |(x, y, z)| Vector3::new(x, y, z));
        let mut mesh = ribbon(left_pts, right_pts, offset)?;
        mesh.rtc_applied = rtc.is_some();
        Ok(mesh)
    }

    /// [`Self::evaluate`] for a plan lowered without RTC, the product path:
    /// a ribbon far from the origin is meshed relative to an integral anchor
    /// ([`anchor`]), carried in `Mesh::origin` in FILE units, so the f32
    /// positions keep the ribbon's half-width that absolute narrowing rounds
    /// away (0.5-unit steps at 5,500,000). The caller scales the origin with
    /// the positions; placement adds it back in f64.
    pub(crate) fn evaluate_anchored(&self) -> Result<Mesh> {
        let Self::Ribbon { left_pts, right_pts, rtc: None } = self else {
            return self.evaluate();
        };
        let Some(anchor) = anchor(left_pts, right_pts) else {
            return self.evaluate();
        };
        let mut mesh = ribbon(left_pts, right_pts, anchor.coords)?;
        mesh.origin = [anchor.x, anchor.y, anchor.z];
        Ok(mesh)
    }
}

/// Pack the ribbon, each point less `offset` in f64 before narrowing:
/// alternating left/right for cache-friendly triangle indexing, pair
/// (2i, 2i+1) is the cross-section at sample i.
fn ribbon(left_pts: &[Point3<f64>], right_pts: &[Point3<f64>], offset: Vector3<f64>) -> Result<Mesh> {
    let n = left_pts.len();
    let mut mesh = Mesh::with_capacity(n * 2, n.saturating_sub(1) * 6);
    let up = Vector3::new(0.0, 0.0, 1.0);
    for (left, right) in left_pts.iter().zip(right_pts) {
        mesh.add_vertex(left - offset, up);
        mesh.add_vertex(right - offset, up);
    }
    // A finite sample can overflow either the f64 subtraction or the
    // f32 conversion. Inspect the actual stored coordinates before indexing.
    if !mesh.positions.iter().all(|c| c.is_finite()) {
        return Err(crate::Error::geometry("IfcAlignment has a non-finite rebased position".to_string()));
    }
    for i in 0..n.saturating_sub(1) {
        let a = (i * 2) as u32; // left @ i
        let b = a + 1; // right @ i
        let c = a + 2; // left @ i+1
        let d = a + 3; // right @ i+1
        // Two triangles per quad, CCW when viewed from +Z.
        mesh.add_triangle(a, b, d);
        mesh.add_triangle(a, d, c);
    }
    Ok(mesh)
}

#[cfg(test)]
#[path = "alignment_plan_tests.rs"]
mod tests;
