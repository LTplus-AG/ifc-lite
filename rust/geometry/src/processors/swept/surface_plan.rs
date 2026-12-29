// SPDX-License-Identifier: MPL-2.0
//! Owned profile/placed-directrix inputs for the sweep. The section roll
//! follows the solid's reference (ISO 10303-42) when it is one we can
//! evaluate, and the rotation-minimising frame otherwise.
use super::super::disk::{curve_frames, rmf_along, tube_tangents};
use super::super::tangents::SweepTangents;
use crate::math::tol::ANGLE_EPS;
use crate::{profile::Profile2D, Mesh, Point3, Result, Vector3};

/// What fixes the roll of the section about the directrix tangent, already in
/// the placed (Position-applied) frame of `points`.
///
/// ISO 10303-42 (`surface_curve_swept_area_solid`, repeated in the IFC4 /
/// IFC4.3 documentation of `IfcSurfaceCurveSweptAreaSolid`): the section is
/// placed by a transformation whose Axis1 is the normal N of the
/// ReferenceSurface at the directrix point and whose Axis3 is the directrix
/// tangent t; Axis2 = Axis3 x Axis1. `IfcFixedReferenceSweptAreaSolid` uses
/// the FixedReference projected onto the plane normal to t as Axis1.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SectionRoll {
    /// The ReferenceSurface normal at each directrix sample, one per point
    /// (`IfcSurfaceOfLinearExtrusion`, see [`extrusion_normals`]).
    Normals(Vec<Vector3<f64>>),
    /// `IfcPlane` normal, or the `FixedReference` direction: Axis1 is this
    /// vector with its component along t removed.
    Projected(Vector3<f64>),
}

#[derive(Debug, Clone)]
pub(crate) struct SurfaceCurveSweepPlan {
    pub(crate) regions: Vec<Profile2D>,
    pub(crate) points: Vec<Point3<f64>>,
    /// Evaluated gradient or cyclic conic tangents, otherwise open chords.
    pub(super) tangents: Option<SweepTangents>,
    /// The directrix's local +Z in the frame of `points` (the solid's
    /// Position applied to it), the vertical that `tangents`' frames keep.
    pub(super) up: Vector3<f64>,
    /// Every sample is a vertex between straight legs (an `IfcPolyline`
    /// directrix), so each corner is mitred (see `corner_mitres`). A
    /// curve's samples lie on the curve itself and keep their square section.
    pub(super) mitre_corners: bool,
    pub(super) entity_id: u32,
    /// `None`: no reference we can evaluate (absent, a surface type not
    /// handled yet, or one that fails to read); the rotation-minimising frame
    /// is used, as before.
    pub(super) roll: Option<SectionRoll>,
}

/// Below this length a vector gives no usable direction (a zero-length curve
/// segment, or a reference parallel to the tangent).
const ROLL_DEGENERATE_EPS: f64 = 1e-9;

/// The normal of an `IfcSurfaceOfLinearExtrusion` S(u, v) = C(u) + v·D at each
/// directrix sample: dS/du x dS/dv = C'(u) x D. The sign follows the
/// SweptCurve's own direction, not the directrix's, so a directrix that runs
/// against the SweptCurve (a separately reversed curve, or `SenseAgreement`
/// .F.) keeps Axis1 and only flips Axis3 (and with it Axis2), as the ISO
/// definition requires. C'(u) is the direction of the `curve` segment nearest
/// the sample, measured across D, since the directrix may lie at any height v
/// on the surface. `None` if D or every segment is degenerate.
pub(super) fn extrusion_normals(
    curve: &[Point3<f64>],
    extruded_direction: &Vector3<f64>,
    points: &[Point3<f64>],
) -> Option<Vec<Vector3<f64>>> {
    let d = extruded_direction.try_normalize(ROLL_DEGENERATE_EPS)?;
    let across = |p: &Point3<f64>| p.coords - d * d.dot(&p.coords);
    let segments: Vec<(Vector3<f64>, Vector3<f64>)> = curve
        .windows(2)
        .filter_map(|w| {
            let (a, b) = (across(&w[0]), across(&w[1]));
            // A zero-length (or non-finite) step has no normal: skip it.
            let normal = (b - a).cross(&d).try_normalize(ROLL_DEGENERATE_EPS)?;
            normal.iter().all(|c| c.is_finite()).then_some((a, b - a))
        })
        .collect();
    if segments.is_empty() {
        return None;
    }
    let normals = points
        .iter()
        .map(|p| {
            let q = across(p);
            let mut best = (f64::INFINITY, segments[0].1);
            for (a, step) in &segments {
                let t = ((q - a).dot(step) / step.norm_squared()).clamp(0.0, 1.0);
                let distance = (q - (a + step * t)).norm();
                if distance < best.0 {
                    best = (distance, *step);
                }
            }
            best.1.cross(&d).normalize()
        })
        .collect();
    Some(normals)
}

/// Axis1 at sample `i` for tangent `t`: the reference with its component
/// along `t` removed. `None` where the reference runs along `t`.
fn reference_axis1(roll: &SectionRoll, i: usize, t: &Vector3<f64>) -> Option<Vector3<f64>> {
    let reference = match roll {
        SectionRoll::Normals(normals) => *normals.get(i)?,
        SectionRoll::Projected(r) => *r,
    };
    (reference - t * t.dot(&reference)).try_normalize(ROLL_DEGENERATE_EPS)
}

/// Per-sample (Axis1, Axis2) for the reference roll, with the same handedness
/// as the RMF (perp2 = t x perp1), so `sweep_profile_along_frames` winds the
/// same way. `None` when the reference is unusable at any sample (parallel to
/// the tangent there, or a normal count that does not match the samples): the
/// whole sweep then keeps the RMF, so the frame never switches convention
/// mid-sweep and twists the section. A mitred corner takes the Axis1 its two
/// legs share on the mitre plane ([`Mitre::legs_axis1`]); `mitres` is empty,
/// or one per sample.
fn reference_frames(
    roll: &SectionRoll,
    tangents: &[Vector3<f64>],
    mitres: &[Option<Mitre>],
) -> Option<(Vec<Vector3<f64>>, Vec<Vector3<f64>>)> {
    if let SectionRoll::Normals(normals) = roll {
        if normals.len() != tangents.len() {
            return None;
        }
    }
    let mut perp1s = Vec::with_capacity(tangents.len());
    let mut perp2s = Vec::with_capacity(tangents.len());
    for (i, t) in tangents.iter().enumerate() {
        let axis1 = match mitres.get(i).copied().flatten() {
            Some(mitre) => mitre.legs_axis1(|leg| reference_axis1(roll, i, leg)),
            None => reference_axis1(roll, i, t),
        }?;
        perp1s.push(axis1);
        perp2s.push(t.cross(&axis1).normalize());
    }
    Some((perp1s, perp2s))
}

impl SurfaceCurveSweepPlan {
    /// Compute exact per-station sweep frames `(stations, closed, perp1s, perp2s)`
    /// matching CPU `evaluate()` (including corner mitres, curve tangents, reference
    /// surface roll, closing seam detection, and `check_sweep_vertices` budget).
    #[inline(never)]
    pub(crate) fn compute_frames(&self) -> Result<(usize, bool, Vec<Vector3<f64>>, Vec<Vector3<f64>>)> {
        // --- Sweep the profile along the placed directrix --------------------------
        // The curve's own tangents when it has them, for the reference roll
        // and for the fallback frame (a round profile has no roll), which is
        // then fixed by the station alone: two sweeps that meet at a sample
        // place the same section there (see `curve_frames`).
        let evaluated = self
            .tangents
            .as_ref()
            .filter(|t| t.vectors().len() == self.points.len());
        let periodic = matches!(evaluated, Some(SweepTangents::Periodic(_)));
        let polyline = evaluated.is_none() && self.mitre_corners;
        let mitres = match evaluated {
            None if polyline => {
                let reach = self.regions.iter().flat_map(|region| &region.outer);
                corner_mitres(&self.points, reach.map(|p| p.coords.norm()).fold(0.0, f64::max))
            }
            _ => Vec::new(),
        };
        let tangents_for = |mitres: &[Option<Mitre>]| match evaluated {
            Some(tangents) => tangents.vectors().to_vec(),
            None => {
                // A mitred corner's section sits square to the bisector.
                let mut tangents = tube_tangents(&self.points);
                for (tangent, mitre) in tangents.iter_mut().zip(mitres) {
                    if let Some(mitre) = mitre {
                        *tangent = mitre.tangent;
                    }
                }
                tangents
            }
        };
        // Under a reference, a corner mitres only where its two legs' sections
        // meet on the mitre plane. Elsewhere (a reference in the plane of the
        // turn, or along a leg) they cannot share one section, and the corner
        // stays square to its chord as before.
        let referenced = self.roll.as_ref().and_then(|roll| {
            let mut mitres = mitres.clone();
            for (i, slot) in mitres.iter_mut().enumerate() {
                if slot.is_some_and(|mitre| mitre.legs_axis1(|leg| reference_axis1(roll, i, leg)).is_none()) {
                    *slot = None;
                }
            }
            let frames = reference_frames(roll, &tangents_for(&mitres), &mitres)?;
            Some((mitres, frames))
        });
        let (mitres, (mut perp1s, mut perp2s)) = referenced.unwrap_or_else(|| {
            let tangents = tangents_for(&mitres);
            let frames = match evaluated {
                Some(SweepTangents::Evaluated(t)) => curve_frames(t, &self.up),
                _ => rmf_along(&tangents),
            };
            (mitres, frames)
        });
        for (i, mitre) in mitres.iter().enumerate() {
            if let Some(mitre) = mitre {
                perp1s[i] = mitre.stretched(perp1s[i]);
                perp2s[i] = mitre.stretched(perp2s[i]);
            }
        }
        // A polyline outline that closes with the same section at both ends
        // (mitred at a corner, or square on a straight seam) wraps onto its
        // first section: the repeated last sample is dropped, with no caps.
        // Not when the frame came back rolled (the RMF around a non-planar
        // loop) or the closing corner kept square sections on its two legs:
        // the last leg would twist, so it keeps its two caps.
        let n = self.points.len();
        // Unit axes this close are within about ANGLE_EPS radians.
        let same_frame = |a: Vector3<f64>, b: Vector3<f64>| (a - b).norm() < ANGLE_EPS;
        let closed = polyline
            && closes(&self.points)
            && same_frame(perp1s[0], perp1s[n - 1])
            && same_frame(perp2s[0], perp2s[n - 1]);
        let stations = n - usize::from(closed);
        let placed = self
            .regions
            .iter()
            .map(crate::profiles::region_points)
            .sum::<usize>()
            * self.points.len();
        // Base already swept holes here; only further composite areas are new.
        crate::profiles::check_sweep_vertices(placed, self.regions.len() > 1, self.entity_id)?;
        // Periodic conic lowering already removed the repeated endpoint.
        Ok((stations, closed || periodic, perp1s, perp2s))
    }

    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        let (stations, closed, perp1s, perp2s) = self.compute_frames()?;
        let (points, perp1s, perp2s) = (&self.points[..stations], &perp1s[..stations], &perp2s[..stations]);
        if let [region] = self.regions.as_slice() {
            return sweep_profile_along_frames(region, points, perp1s, perp2s, closed);
        }
        let mut mesh = Mesh::new();
        for region in &self.regions {
            mesh.merge(&sweep_profile_along_frames(region, points, perp1s, perp2s, closed)?);
        }
        Ok(mesh)
    }
}

/// Sweep a 2D `profile` (outer boundary + holes) along the directrix samples
/// `points`, placing the section into each per-sample frame `(perp1, perp2)`.
/// Emits side walls for every loop plus triangulated end caps, then computes
/// smooth per-vertex normals in the directrix-local frame (small coordinates,
/// precise) exactly like `IfcSweptDiskSolid`.
///
/// Vertex layout is one contiguous "ring" per directrix sample, each ring
/// ordered as `outer` points then every hole's points — the same order
/// `Profile2D::triangulate` emits, so the cap triangle indices address ring
/// slots directly. A `closed` sweep has no caps: its last wall runs from the
/// last sample back onto the first ring.
fn sweep_profile_along_frames(
    profile: &Profile2D,
    points: &[Point3<f64>],
    perp1s: &[Vector3<f64>],
    perp2s: &[Vector3<f64>],
    closed: bool,
) -> Result<Mesh> {
    let n = points.len();
    if n < 2 || perp1s.len() != n || perp2s.len() != n {
        return Ok(Mesh::new());
    }

    // Normalize loop windings so outer is CCW and every hole is CW.
    // Side walls assume CCW outer / CW holes for outward normals, and
    // `Profile2D::triangulate` emits CCW cap triangles in 2D regardless of
    // input loop orientation; without normalizing here, a CW outer curve (or
    // CCW hole) builds inside-out side walls that clash with the caps.
    let needs_orient = crate::bool2d::compute_signed_area(&profile.outer) < 0.0
        || profile
            .holes
            .iter()
            .any(|h| crate::bool2d::compute_signed_area(h) > 0.0);
    let oriented: std::borrow::Cow<'_, Profile2D> = if needs_orient {
        let mut normalized = Profile2D::new(crate::bool2d::ensure_ccw(&profile.outer));
        for hole in &profile.holes {
            normalized.add_hole(crate::bool2d::ensure_cw(hole));
        }
        std::borrow::Cow::Owned(normalized)
    } else {
        std::borrow::Cow::Borrowed(profile)
    };
    let profile = oriented.as_ref();

    // Loop slices in triangulation order: outer first, then each hole.
    let loops: Vec<&[nalgebra::Point2<f64>]> = std::iter::once(profile.outer.as_slice())
        .chain(profile.holes.iter().map(|h| h.as_slice()))
        .collect();
    let ring_len: usize = loops.iter().map(|l| l.len()).sum();
    if ring_len < 3 {
        return Ok(Mesh::new());
    }

    let mut mesh = Mesh::with_capacity(n * ring_len, 0);

    // Ring vertices, sample by sample. Placeholder normals are overwritten by
    // calculate_normals below.
    let placeholder = Vector3::new(0.0, 0.0, 1.0);
    for i in 0..n {
        let p = points[i];
        let u = perp1s[i];
        let v = perp2s[i];
        for loop_pts in &loops {
            for pt in loop_pts.iter() {
                mesh.add_vertex(p + u * pt.x + v * pt.y, placeholder);
            }
        }
    }

    // Side walls: connect ring i to ring i+1 for each loop, wrapping the loop.
    // `calculate_normals` uses (v1-v0)x(v2-v0); with a CCW outer loop the winding
    // below yields +perp1 (radially outward) face normals. A CW hole loop flips
    // the sign so its wall normal faces into the void.
    let walls = if closed { n } else { n - 1 };
    for i in 0..walls {
        let base_i = (i * ring_len) as u32;
        let base_next = (((i + 1) % n) * ring_len) as u32;
        let mut loop_start = 0u32;
        for loop_pts in &loops {
            let m = loop_pts.len() as u32;
            if m >= 2 {
                for j in 0..m {
                    let jn = (j + 1) % m;
                    let a = base_i + loop_start + j;
                    let b = base_i + loop_start + jn;
                    let c = base_next + loop_start + j;
                    let d = base_next + loop_start + jn;
                    mesh.add_triangle(a, d, c);
                    mesh.add_triangle(a, b, d);
                }
            }
            loop_start += m;
        }
    }

    // End caps from the profile triangulation (handles holes). The start cap
    // faces -tangent (reversed winding), the end cap faces +tangent.
    let caps = if closed { None } else { profile.triangulate().ok() };
    if let Some(tri) = caps {
        let base_first = 0u32;
        let base_last = ((n - 1) * ring_len) as u32;
        for t in tri.indices.chunks_exact(3) {
            let (i0, i1, i2) = (t[0] as u32, t[1] as u32, t[2] as u32);
            mesh.add_triangle(base_first + i0, base_first + i2, base_first + i1);
            mesh.add_triangle(base_last + i0, base_last + i1, base_last + i2);
        }
    }

    crate::calculate_normals(&mut mesh);
    Ok(mesh)
}

#[path = "surface_mitre.rs"]
mod mitre;
use mitre::{closes, corner_mitres, Mitre};

#[cfg(test)]
#[path = "surface_plan_tests.rs"]
mod tests;
