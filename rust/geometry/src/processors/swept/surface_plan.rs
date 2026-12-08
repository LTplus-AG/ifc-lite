// SPDX-License-Identifier: MPL-2.0
//! Owned profile/placed-directrix inputs for the sweep. The section roll
//! follows the solid's reference (ISO 10303-42) when it is one we can
//! evaluate, and the rotation-minimising frame otherwise.
use super::super::disk::{build_tube_rmf, curve_frames, rmf_along, tube_tangents, MAX_MITRE_STRETCH};
use crate::math::tol::{ANGLE_EPS, CURVE_JUNCTION_EPS, DIRECTION_MIN_LEN};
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
    pub(super) regions: Vec<Profile2D>,
    pub(super) points: Vec<Point3<f64>>,
    /// The directrix's own unit tangent at each point, when it was evaluated
    /// (an `IfcGradientCurve`); `None` derives tangents from the chords.
    /// Sweeps that meet at a point then share its tangent, so their section
    /// frames, and their end caps, agree there.
    pub(super) tangents: Option<Vec<Vector3<f64>>>,
    /// The directrix's local +Z in the frame of `points` (the solid's
    /// Position applied to it), the vertical that `tangents`' frames keep.
    pub(super) up: Vector3<f64>,
    /// Every sample is a vertex between straight legs (an `IfcPolyline`
    /// directrix), so each corner is mitred (see [`corner_mitres`]). A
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

/// The mitre at one polyline vertex.
#[derive(Debug, Clone, Copy)]
pub(super) struct Mitre {
    /// The bisector of the two legs, the normal of the mitre plane.
    tangent: Vector3<f64>,
    /// The unit direction in the mitre plane, within the plane of the turn,
    /// that the section stretches along.
    across: Vector3<f64>,
    /// 1 / cos(half the turn): how far the section stretches along `across`.
    stretch: f64,
}

impl Mitre {
    /// `axis` of a section frame in the mitre plane, stretched along `across`.
    fn stretched(&self, axis: Vector3<f64>) -> Vector3<f64> {
        axis + self.across * (self.across.dot(&axis) * (self.stretch - 1.0))
    }
}

/// The mitre at each vertex of a polyline directrix, as IfcOpenShell builds
/// these solids. Each leg sweeps the section square to itself; at a corner
/// both legs end on the plane that bisects the turn, where the section is
/// turned onto that plane and stretched by 1 / cos(half the turn) across it.
/// Without the stretch every corner narrows the solid, and a leg sampled only
/// at its two corners is narrowed along its whole length (#13107).
///
/// `None` at an open end and at a vertex with no turn. Also `None`, keeping
/// the unmitred section, where the mitre would fold back: a turn sharper than
/// about 151° (a stretch past [`MAX_MITRE_STRETCH`]), or a section `reach`
/// (its furthest point from the directrix) whose mitre runs past half of
/// either leg, where it could cross the mitre at the leg's other end, as
/// `IfcSweptDiskSolid` skips its own short reversals. A closed outline
/// (last point on the first) mitres its closing vertex at both ends.
pub(super) fn corner_mitres(points: &[Point3<f64>], reach: f64) -> Vec<Option<Mitre>> {
    let n = points.len();
    let closed = n > 3 && (points[n - 1] - points[0]).iter().all(|d| d.abs() < CURVE_JUNCTION_EPS);
    let leg = |j: usize| {
        let chord = points[j + 1] - points[j];
        chord.try_normalize(DIRECTION_MIN_LEN).map(|direction| (direction, chord.norm()))
    };
    let mitre = |i: usize| {
        let (incoming, before) = match i {
            0 if closed => leg(n - 2),
            0 => None,
            _ => leg(i - 1),
        }?;
        let (outgoing, after) = match i + 1 {
            end if end == n && closed => leg(0),
            end if end == n => None,
            _ => leg(i),
        }?;
        let bisector = incoming + outgoing;
        let cos_half = bisector.norm() * 0.5;
        let sin_half = (outgoing - incoming).norm() * 0.5;
        // The mitre reaches reach * tan(half the turn) along each leg.
        if cos_half * MAX_MITRE_STRETCH <= 1.0 || reach * sin_half >= 0.5 * before.min(after) * cos_half {
            return None;
        }
        let across = (outgoing - incoming).try_normalize(DIRECTION_MIN_LEN)?;
        Some(Mitre { tangent: bisector / (2.0 * cos_half), across, stretch: cos_half.recip() })
    };
    (0..n).map(mitre).collect()
}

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

/// Per-sample (Axis1, Axis2) for the reference roll, with the same handedness
/// as the RMF (perp2 = t x perp1), so `sweep_profile_along_frames` winds the
/// same way. `None` when the reference is unusable at any sample (parallel to
/// the tangent there, or a normal count that does not match the samples): the
/// whole sweep then keeps the RMF, so the frame never switches convention
/// mid-sweep and twists the section.
pub(super) fn reference_frames(
    roll: &SectionRoll,
    tangents: &[Vector3<f64>],
) -> Option<(Vec<Vector3<f64>>, Vec<Vector3<f64>>)> {
    if let SectionRoll::Normals(normals) = roll {
        if normals.len() != tangents.len() {
            return None;
        }
    }
    let mut perp1s = Vec::with_capacity(tangents.len());
    let mut perp2s = Vec::with_capacity(tangents.len());
    for (i, t) in tangents.iter().enumerate() {
        let reference = match roll {
            SectionRoll::Normals(normals) => normals[i],
            SectionRoll::Projected(r) => *r,
        };
        let axis1 = (reference - t * t.dot(&reference)).try_normalize(ROLL_DEGENERATE_EPS)?;
        perp1s.push(axis1);
        perp2s.push(t.cross(&axis1).normalize());
    }
    Some((perp1s, perp2s))
}

impl SurfaceCurveSweepPlan {
    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        // --- Sweep the profile along the placed directrix --------------------------
        // The curve's own tangents when it has them, for the reference roll
        // and for the fallback frame (a round profile has no roll), which is
        // then fixed by the station alone: two sweeps that meet at a sample
        // place the same section there (see `curve_frames`).
        let evaluated = self.tangents.as_ref().filter(|t| t.len() == self.points.len());
        let mitres = match evaluated {
            None if self.mitre_corners => {
                let reach = self.regions.iter().flat_map(|region| &region.outer);
                corner_mitres(&self.points, reach.map(|p| p.coords.norm()).fold(0.0, f64::max))
            }
            _ => Vec::new(),
        };
        let (tangents, rmf1, rmf2) = match evaluated {
            Some(tangents) => {
                let (rmf1, rmf2) = curve_frames(tangents, &self.up);
                (tangents.clone(), rmf1, rmf2)
            }
            None if self.mitre_corners => {
                // A corner section sits square to the bisector, so the
                // frames follow the mitre tangents.
                let mut tangents = tube_tangents(&self.points);
                for (tangent, mitre) in tangents.iter_mut().zip(&mitres) {
                    if let Some(mitre) = mitre {
                        *tangent = mitre.tangent;
                    }
                }
                let (rmf1, rmf2) = rmf_along(&tangents);
                (tangents, rmf1, rmf2)
            }
            None => build_tube_rmf(&self.points),
        };
        let (mut perp1s, mut perp2s) = self
            .roll
            .as_ref()
            .and_then(|roll| reference_frames(roll, &tangents))
            .unwrap_or((rmf1, rmf2));
        for (i, mitre) in mitres.iter().enumerate() {
            if let Some(mitre) = mitre {
                perp1s[i] = mitre.stretched(perp1s[i]);
                perp2s[i] = mitre.stretched(perp2s[i]);
            }
        }
        // Mitred at both ends, an outline closes on its first section: the
        // repeated last sample is dropped and the sweep wraps, without caps.
        // Not when the frame came back rolled (the RMF around a non-planar
        // loop): the last leg would twist, so it keeps its two caps.
        let n = self.points.len();
        // Unit axes this close are within about ANGLE_EPS radians.
        let same_frame = |a: Vector3<f64>, b: Vector3<f64>| (a - b).norm() < ANGLE_EPS;
        let closed = matches!((mitres.first(), mitres.last()), (Some(Some(_)), Some(Some(_))))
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

#[cfg(test)]
#[path = "surface_plan_tests.rs"]
mod tests;
