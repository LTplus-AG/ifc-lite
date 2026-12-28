// SPDX-License-Identifier: MPL-2.0

//! 3D `IfcIndexedPolyCurve` sampling, optionally with arc tangents.

use super::outline::{approximate_arc_3pt_3d, same_point_3d};
use super::ProfileProcessor;
use crate::tessellation::{scale_segments, TessellationQuality};
use crate::{Error, Point3, Result, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// One-sided tangents for authored arc edges incident to a sampled station.
/// A line edge takes its direction from its endpoints.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ArcTangents {
    pub(crate) incoming: Option<Vector3<f64>>,
    pub(crate) outgoing: Option<Vector3<f64>>,
}

#[derive(Default)]
pub(crate) struct IndexedSamples {
    pub(crate) points: Vec<Point3<f64>>,
    pub(crate) arcs: Vec<ArcTangents>,
    /// Number of points sampled up to the end of each `Segments` entry, or of
    /// the whole point list without them.
    pub(crate) segment_ends: Vec<usize>,
}

impl IndexedSamples {
    fn push(&mut self, point: Point3<f64>, arc: Option<(Vector3<f64>, Vector3<f64>)>) {
        if let Some((outgoing, incoming)) = arc {
            self.arcs.resize(self.points.len() + 1, ArcTangents::default());
            let n = self.points.len();
            self.arcs[n - 1].outgoing = Some(outgoing);
            self.arcs[n].incoming = Some(incoming);
        } else if !self.arcs.is_empty() {
            self.arcs.push(ArcTangents::default());
        }
        self.points.push(point);
    }
}

impl ProfileProcessor {
    /// Sample an indexed poly curve directrix whole, as
    /// [`Self::process_indexed_polycurve_3d`] does, and keep the evaluated
    /// tangent at both ends of every arc chord.
    pub(crate) fn sample_indexed_directrix(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
    ) -> Result<IndexedSamples> {
        self.set_tessellation_quality(quality);
        self.sample_indexed_polycurve_3d(curve, decoder, true)
    }

    /// Process indexed polycurve in 3D space.
    ///
    /// IfcIndexedPolyCurve(Points, Segments, SelfIntersect) where Points is an
    /// IfcCartesianPointList (2D or 3D). The 2D-only sibling at
    /// `process_indexed_polycurve` is used for profile-defining curves; this
    /// version is used as a directrix for IfcSweptDiskSolid and similar 3D
    /// sweeps (issue #631 — IfcReinforcingBar stirrups).
    ///
    /// `IfcCartesianPointList2D` inputs are treated as planar at z=0 so the
    /// behavior matches the 2D path on existing fixtures.
    pub(super) fn process_indexed_polycurve_3d(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point3<f64>>> {
        Ok(self.sample_indexed_polycurve_3d(curve, decoder, false)?.points)
    }

    fn sample_indexed_polycurve_3d(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        retain_tangents: bool,
    ) -> Result<IndexedSamples> {
        let points_attr = curve
            .attr(slot::IfcIndexedPolyCurve::POINTS)
            .ok_or_else(|| Error::geometry("IndexedPolyCurve missing Points".to_string()))?;

        let points_list = decoder
            .resolve_ref(points_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve Points list".to_string()))?;

        // Preserve row identity: a bad row refuses the curve, never shifts indices.
        let (dimension, coord_slot) = match points_list.ifc_type {
            IfcType::IfcCartesianPointList2D => (2, slot::IfcCartesianPointList2D::COORD_LIST),
            IfcType::IfcCartesianPointList3D => (3, slot::IfcCartesianPointList3D::COORD_LIST),
            _ => return Err(Error::geometry("Expected CartesianPointList2D or CartesianPointList3D")),
        };
        let coord_list = points_list
            .attr(coord_slot)
            .and_then(|a| a.as_list())
            .ok_or_else(|| Error::geometry("CartesianPointList missing CoordList".to_string()))?;
        let all_points: Vec<Point3<f64>> = coord_list
            .iter()
            .map(|coord| {
                let row = coord
                    .as_list()
                    .filter(|row| row.len() == dimension)
                    .ok_or_else(|| Error::geometry("Invalid CartesianPointList row dimensions"))?;
                crate::curve_source::point_values(row).map(Point3::from)
            })
            .collect::<Result<_>>()?;
        let Some(segments_attr) = curve.attr(slot::IfcIndexedPolyCurve::SEGMENTS).filter(|a| !a.is_null()) else {
            let segment_ends = vec![all_points.len()];
            return Ok(IndexedSamples { points: all_points, arcs: Vec::new(), segment_ends });
        };
        let segments = segments_attr.as_list()
            .ok_or_else(|| Error::geometry("Expected segments list".to_string()))?;

        let mut result = IndexedSamples::default();
        for segment in segments {
            let (is_arc, indices) = super::curves_2d::indexed_segment(segment);

            let Some(indices) = indices else { continue };
            let idx_values: Vec<usize> = indices
                .iter()
                .filter_map(|v| v.as_float())
                // 1-indexed to 0-indexed; reject non-finite, <1, or fractional
                // values (e.g. 1.9) instead of truncating them to a wrong vertex.
                .filter_map(|f| {
                    if !f.is_finite() || f < 1.0 || f.fract() != 0.0 {
                        return None;
                    }
                    (f as usize).checked_sub(1)
                })
                .collect();

            if is_arc && idx_values.len() == 3 {
                let p1 = all_points.get(idx_values[0]).copied();
                let p2 = all_points.get(idx_values[1]).copied();
                let p3 = all_points.get(idx_values[2]).copied();
                if let (Some(start), Some(mid), Some(end)) = (p1, p2, p3) {
                    // Adaptive segment count: estimate sweep from chord vs.
                    // mid-deviation, same heuristic as the 2D path.
                    let chord = end - start;
                    let chord_len = chord.norm();
                    let mid_offset = mid
                        - Point3::new(
                            0.5 * (start.x + end.x),
                            0.5 * (start.y + end.y),
                            0.5 * (start.z + end.z),
                        );
                    let mid_dev = mid_offset.norm();
                    // Sweep angle phi = 4*atan(2s/c) (s = sagitta, c = chord);
                    // the old 2*acos(s/c) was inverted. Same fix as the 2D path.
                    let arc_estimate = if chord_len > 1e-10 {
                        4.0 * (2.0 * mid_dev / chord_len).atan()
                    } else {
                        0.5
                    };
                    let arc_base =
                        (arc_estimate / std::f64::consts::FRAC_PI_2 * 8.0).ceil() as usize;
                    let num_segments = scale_segments(arc_base, 4, 16, self.quality());
                    let mut previous_tangent = None;
                    approximate_arc_3pt_3d(start, mid, end, num_segments, |point, tangent| {
                        if !same_point_3d(result.points.last(), &point) {
                            result.push(point, previous_tangent.zip(tangent).filter(|_| retain_tangents));
                        }
                        previous_tangent = tangent;
                    });
                }
            } else {
                // Line segment — IfcLineIndex permits any number of indices
                for &idx in &idx_values {
                    if let Some(&pt) = all_points.get(idx) {
                        if !same_point_3d(result.points.last(), &pt) {
                            result.push(pt, None);
                        }
                    }
                }
            }
            result.segment_ends.push(result.points.len());
        }

        Ok(result)
    }
}
