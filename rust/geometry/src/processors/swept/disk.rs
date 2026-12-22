// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{
    profiles::ProfileProcessor, Error, Mesh, Point3, Result, TessellationQuality,
    Vector3,
};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

use crate::router::GeometryProcessor;
#[path = "disk_plan.rs"]
mod plan;
#[path = "disk_mesh.rs"]
mod mesh;
#[path = "disk_miter.rs"]
mod miter;
pub(crate) use plan::SweptDiskPlan;
pub(crate) use miter::MAX_STRETCH as MAX_MITRE_STRETCH;

// Two directrix samples closer than this (model units) are one point for
// tangent purposes: their difference has no usable direction (#5191).
use crate::math::tol::POINT_COINCIDENT_EPS as TUBE_DEDUPE_EPS;

/// Gate every directrix before `build_tube_rmf` (#5191). A non-finite sample
/// is a load error: it would put NaN into every frame the RMF propagates to.
/// Fewer than two distinct samples (including all-coincident, which would
/// otherwise fabricate a flat disc from the end caps) sweeps nothing.
pub(crate) fn directrix_is_sweepable(points: &[Point3<f64>]) -> Result<bool> {
    if points.iter().any(|p| !(p.x.is_finite() && p.y.is_finite() && p.z.is_finite())) {
        return Err(Error::geometry("swept solid directrix has a non-finite coordinate".to_string()));
    }
    Ok(points.iter().any(|p| (p - points[0]).norm() >= TUBE_DEDUPE_EPS))
}

/// Build a rotation-minimising frame (RMF) for sweeping a circular cross-section
/// along `curve_points`. Returns `(tangents, perp1s, perp2s)`, each of length
/// `curve_points.len()`.
///
/// The previous implementation re-picked the cross-section's `up` vector at
/// every sample based on `tangent.x.abs() < 0.9`. When two consecutive tangents
/// straddled that threshold, `up` flipped, swapping the sign of `perp1` between
/// rings — visible as a twisted / flat-ribbon tube at sharp bends.
///
/// RMF instead picks `up` ONCE for the first sample, then propagates the frame
/// by rotating it from `tangents[i-1]` onto `tangents[i]` (the minimum rotation
/// that aligns them). When consecutive tangents are parallel the frame stays
/// untouched.
///
/// Precondition: `curve_points` passed [`directrix_is_sweepable`].
pub(crate) fn build_tube_rmf(
    curve_points: &[Point3<f64>],
) -> (Vec<Vector3<f64>>, Vec<Vector3<f64>>, Vec<Vector3<f64>>) {
    let tangents = tube_tangents(curve_points);
    let (perp1s, perp2s) = rmf_along(&tangents);
    (tangents, perp1s, perp2s)
}

/// The unit tangent [`build_tube_rmf`] frames each of `curve_points` with:
/// the chord to the neighbours on either side, or the end chord. Empty for
/// fewer than two points.
pub(crate) fn tube_tangents(curve_points: &[Point3<f64>]) -> Vec<Vector3<f64>> {
    let n = curve_points.len();
    if n < 2 {
        return Vec::new();
    }

    // #5191: a duplicate consecutive directrix point (e.g. two composite-curve
    // segments sharing an endpoint) makes the finite difference a zero vector,
    // whose `.normalize()` is NaN. Difference over the distinct points (`kept`)
    // and give each dropped duplicate its owner's tangent, so `tangents` stays
    // parallel to `curve_points`.
    let mut kept: Vec<Point3<f64>> = Vec::with_capacity(n);
    let mut owner: Vec<usize> = Vec::with_capacity(n);
    for &p in curve_points {
        if let Some(&last) = kept.last() {
            if (p - last).norm() < TUBE_DEDUPE_EPS {
                owner.push(kept.len() - 1);
                continue;
            }
        }
        kept.push(p);
        owner.push(kept.len() - 1);
    }

    let m = kept.len();
    let kept_tangents: Vec<Vector3<f64>> = if m < 2 {
        // Every sample coincides: no direction exists. `process` never gets
        // here (it meshes nothing); a fixed axis keeps the frame finite.
        vec![Vector3::new(1.0, 0.0, 0.0); m]
    } else {
        (0..m)
            .map(|k| {
                let t = if k == 0 {
                    kept[1] - kept[0]
                } else if k == m - 1 {
                    kept[k] - kept[k - 1]
                } else {
                    let chord = kept[k + 1] - kept[k - 1];
                    // #13211: a retracing path (A, B, A) brings both neighbours
                    // onto one point, so their chord has no direction. Take the
                    // incoming leg.
                    if chord.norm() < TUBE_DEDUPE_EPS {
                        kept[k] - kept[k - 1]
                    } else {
                        chord / 2.0
                    }
                };
                // `kept` has no consecutive duplicates: every branch is non-zero.
                t.normalize()
            })
            .collect()
    };

    owner.iter().map(|&o| kept_tangents[o]).collect()
}

/// The rotation-minimising frame of [`build_tube_rmf`] along given unit
/// `tangents`: the first frame from [`tube_start_axes`], each next one rotated
/// from the previous tangent onto its own. Empty for no tangents.
pub(crate) fn rmf_along(tangents: &[Vector3<f64>]) -> (Vec<Vector3<f64>>, Vec<Vector3<f64>>) {
    let n = tangents.len();
    let mut perp1s = Vec::with_capacity(n);
    let mut perp2s = Vec::with_capacity(n);
    let Some(&first) = tangents.first() else {
        return (perp1s, perp2s);
    };
    let (mut perp1, mut perp2) = tube_start_axes(first);
    perp1s.push(perp1);
    perp2s.push(perp2);

    for i in 1..n {
        let prev = tangents[i - 1];
        let curr = tangents[i];
        let cos_a = prev.dot(&curr).clamp(-1.0, 1.0);
        let axis = prev.cross(&curr);
        let axis_norm = axis.norm();
        // Skip rotation when tangents are (nearly) parallel — frame is preserved.
        // Anti-parallel (cos_a ≈ -1) leaves axis ill-defined, but a 180° turn
        // between consecutive samples on a swept-disk directrix is physically
        // implausible; we keep the previous frame and accept the degraded case.
        //
        // NaN-latching hazard (#5191): NaN comparisons are false, so a NaN
        // tangent also reads as "nearly parallel" and freezes a poisoned frame
        // for every later ring. Finite tangents are a precondition, held by the
        // dedupe above and by `directrix_is_sweepable` refusing non-finite points.
        if axis_norm > 1e-9 && cos_a < 1.0 - 1e-12 {
            let axis = axis / axis_norm;
            let sin_a = (1.0 - cos_a * cos_a).max(0.0).sqrt();
            // Rodrigues' rotation of `perp1` around `axis` by angle = acos(cos_a)
            perp1 = perp1 * cos_a
                + axis.cross(&perp1) * sin_a
                + axis * axis.dot(&perp1) * (1.0 - cos_a);
            perp1 = perp1.normalize();
            perp2 = curr.cross(&perp1).normalize();
        }
        perp1s.push(perp1);
        perp2s.push(perp2);
    }

    (perp1s, perp2s)
}

fn tube_start_axes(tangent: Vector3<f64>) -> miter::RingAxes {
    let up = if tangent.x.abs() < 0.9 { Vector3::x() } else { Vector3::y() };
    let perp1 = tangent.cross(&up).normalize();
    (perp1, tangent.cross(&perp1).normalize())
}

/// Section frames along a curve's own evaluated unit tangents (an
/// alignment): Axis1 is the normal to the left of the tangent across `up`,
/// the directrix's own vertical carried into the frame of `tangents` (the
/// solid's Position applied to +Z), and Axis2 = tangent x Axis1. A station's
/// frame is then the directrix-local one moved by the placement, so a
/// placement that tips the curve through vertical does not flip it. A
/// tangent along `up` keeps the previous station's Axis1; in the directrix's
/// own frame that happens only at the vertical end of a circular segment.
/// Everywhere else the frame depends on the station alone, so sweeps trimmed
/// at one station keep sharing their ring, vertex for vertex.
pub(crate) fn curve_frames(
    tangents: &[Vector3<f64>],
    up: &Vector3<f64>,
) -> (Vec<Vector3<f64>>, Vec<Vector3<f64>>) {
    let left = |t: &Vector3<f64>| up.cross(t).try_normalize(1e-9);
    let any_level = || up.cross(&Vector3::x()).try_normalize(1e-9).unwrap_or_else(Vector3::y);
    let mut last = tangents.iter().find_map(left).unwrap_or_else(any_level);
    let mut perp1s = Vec::with_capacity(tangents.len());
    let mut perp2s = Vec::with_capacity(tangents.len());
    for t in tangents {
        last = left(t).unwrap_or(last);
        let axis1 = (last - t * t.dot(&last)).normalize();
        perp1s.push(axis1);
        perp2s.push(t.cross(&axis1).normalize());
    }
    (perp1s, perp2s)
}

#[cfg(test)]
fn build_tube(
    curve_points: &[Point3<f64>],
    radius: f64,
    inner_radius: Option<f64>,
    segments: usize,
) -> (Vec<f32>, Vec<u32>) {
    mesh::build_tube_along(curve_points, None, radius, inner_radius, segments, false, &[])
}

/// SweptDiskSolid processor
/// Handles IfcSweptDiskSolid - sweeps a circular profile along a curve
pub struct SweptDiskSolidProcessor {
    profile_processor: ProfileProcessor,
}

impl SweptDiskSolidProcessor {
    pub fn new(schema: IfcSchema) -> Self {
        Self {
            profile_processor: ProfileProcessor::new(schema),
        }
    }

    /// Resolve the existing directrix sampling and admission into owned raw-file
    /// construction inputs. No router scale or occurrence placement is applied.
    #[inline(never)]
    pub(crate) fn lower(
        &self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: TessellationQuality,
    ) -> Result<Option<SweptDiskPlan>> {
        // IfcSweptDiskSolid attributes:
        // 0: Directrix (IfcCurve) - the path to sweep along
        // 1: Radius (IfcPositiveLengthMeasure) - outer radius
        // 2: InnerRadius (optional) - inner radius for hollow tubes
        // 3: StartParam (optional)
        // 4: EndParam (optional)

        let directrix_attr = entity
            .get(0)
            .ok_or_else(|| Error::geometry("SweptDiskSolid missing Directrix".to_string()))?;

        let radius = entity
            .get_float(1)
            .ok_or_else(|| Error::geometry("SweptDiskSolid missing Radius".to_string()))?;

        // InnerRadius (optional): a hollow tube's bore. Only a bore strictly
        // inside the outer wall bounds an annulus; a non-positive, non-finite,
        // or at-or-past-`radius` value cannot, and the sweep meshes as a rod.
        let inner_radius = entity
            .get_float(2)
            .filter(|&r| r.is_finite() && r > 0.0 && r < radius);

        // StartParam / EndParam (optional IfcParameterValue), in the directrix's
        // own IFC parametrisation. Without honoring these, files that intend e.g.
        // only the first leg to be swept render every segment — the common rebar
        // case where a 2 m bar reads as 12 m with hooks unfolded.
        let start_param = entity.get_float(3);
        let end_param = entity.get_float(4);

        let directrix = decoder
            .resolve_ref(directrix_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve Directrix".to_string()))?;
        let (start_param, end_param) = crate::sweep_range::effective_range(
            directrix.ifc_type.clone(), start_param, end_param, decoder,
        );
        // Swept-disk bounds are an IfcParameterValue, never a length. An
        // indexed poly curve is sampled whole, keeping its arc tangents so
        // only real corners are mitred.
        let (curve_points, tangents, arc_tangents) = if directrix.ifc_type == IfcType::IfcIndexedPolyCurve {
            let samples = self.profile_processor.sample_indexed_directrix(&directrix, decoder, quality)?;
            (samples.points, None, samples.arcs)
        } else {
            let samples = self.profile_processor.get_directrix_samples(
                &directrix,
                decoder,
                start_param.map(crate::profiles::directrix::CurveMeasure::Parameter),
                end_param.map(crate::profiles::directrix::CurveMeasure::Parameter),
                quality,
            )?;
            (samples.points, samples.tangents, Vec::new())
        };
        let miter_chords = tangents.is_none()
            && (matches!(directrix.ifc_type, IfcType::IfcPolyline | IfcType::IfcIndexedPolyCurve)
                || directrix.ifc_type.is_subtype_of(IfcType::IfcCompositeCurve));

        if !directrix_is_sweepable(&curve_points)? {
            return Ok(None);
        }

        let segments = quality.swept_disk_segments(radius * decoder.length_unit_scale());
        Ok(Some(SweptDiskPlan { curve_points, radius, inner_radius, segments, tangents, miter_chords, arc_tangents, rtc_applied: false }))
    }
}

impl GeometryProcessor for SweptDiskSolidProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        Some(self.lower(entity, decoder, quality).map(|plan| crate::program::OwnedConstructor::new(
            plan.map_or(Constructor::Empty, |plan| Constructor::SweptDisk(plan.in_rtc_frame(rtc_file_units))))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
    ) -> Result<Mesh> {
        Ok(self.lower(entity, decoder, quality)?.map_or_else(Mesh::new, |plan| plan.evaluate()))
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcSweptDiskSolid]
    }
}

impl Default for SweptDiskSolidProcessor {
    fn default() -> Self {
        Self::new(IfcSchema::new())
    }
}

#[cfg(test)]
#[path = "disk_tests.rs"]
mod tests;
