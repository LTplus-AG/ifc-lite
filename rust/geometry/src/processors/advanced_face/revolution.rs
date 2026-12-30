// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IfcSurfaceOfRevolution tessellation by sweeping the generator profile.

use crate::math::tol;
use crate::placement::{Axis1Placement, Axis2Placement};
use crate::{Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

use super::analytic_plan::RevolutionPlan;
use super::angular::{angular_rim_steps, full_turn_angle, Polar, Rim, RimSteps};
use super::bounds::{note_face_refused, noting_refusal};
use super::curves::{resolve_present, Refused};
use super::edge_loop::extract_boundary_loops;
use super::plan::FaceGeometry;
use super::polyline::try_sample_curve_polyline;
use super::surfaces::lower_planar;

/// The face's refusal (#7687), counted (D3).
fn refused(face: &DecodedEntity) -> crate::Error {
    note_face_refused(&face.ifc_type);
    crate::Error::geometry(format!(
        "surface of revolution face #{} has data that does not resolve; refusing the face",
        face.id
    ))
}

/// [`resolve_present`] for this face: a dangling reference refuses it.
fn present(
    face: &DecodedEntity,
    attr: Option<&ifc_lite_core::AttributeValue>,
    decoder: &mut EntityDecoder,
) -> Result<Option<DecodedEntity>> {
    resolve_present(attr, decoder).map_err(|Refused| refused(face))
}

/// The unit axis to revolve about. A missing Axis is the IFC derived default +Z
/// (§3.12); a zero one has no direction and takes the same default, on count
/// (#14799). Ratios whose squared length overflows are rescaled first, so they
/// keep their direction rather than normalising to a zero axis.
fn axis_direction(axis1: &Axis1Placement) -> nalgebra::Vector3<f64> {
    nalgebra::Vector3::from(crate::math::v3::unoverflowed(axis1.axis_or_ifc_default()))
        .try_normalize(1e-12)
        .unwrap_or_else(|| {
            // Only a supplied Axis can be this short.
            crate::placement::note_axis_substitution();
            nalgebra::Vector3::z()
        })
}

#[derive(Clone, Copy)]
struct RimEnds {
    first: (f64, f64),
    second: (f64, f64),
    eps: f64,
}

/// Profile rim endpoints `(r0, z0)` and `(r1, z1)` plus matching tolerance,
/// when the profile's start and end are distinct in meridian `(r, z)` space.
fn revolution_rim_ends(local_profile: &[(f64, f64, f64)]) -> Option<RimEnds> {
    let (&(rx0, ry0, z0), &(rx1, ry1, z1)) = (local_profile.first()?, local_profile.last()?);
    let (r0, r1) = (rx0.hypot(ry0), rx1.hypot(ry1));
    let sep = (r1 - r0).hypot(z1 - z0);
    (sep.is_finite() && sep > tol::LENGTH_ZERO_EPS).then_some(RimEnds {
        first: (r0, z0),
        second: (r1, z1),
        eps: (sep * tol::ANALYTIC_RIM_REL).max(tol::LENGTH_ZERO_EPS),
    })
}

fn classify_revolution_rim(radius: f64, z: f64, ends: Option<RimEnds>) -> Option<Rim> {
    let RimEnds { first: (r0, z0), second: (r1, z1), eps } = ends?;
    if !radius.is_finite() || !z.is_finite() {
        return None;
    }
    let d0 = (radius - r0).hypot(z - z0);
    let d1 = (radius - r1).hypot(z - z1);
    if d0 <= eps && d0 <= d1 {
        Some(Rim::First)
    } else if d1 <= eps {
        Some(Rim::Second)
    } else {
        None
    }
}

/// Tessellate an `IfcSurfaceOfRevolution` face by sweeping its profile curve
/// around the axis through the per-rim angular steps recovered from the face's
/// edge loops. Falls back to the planar boundary approximation when the profile
/// samples fewer than two points; unreadable or over-budget data refuses the face.
pub(super) fn lower_revolution(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<FaceGeometry> {
    use nalgebra::Vector3;

    let swept = present(face, surface.get(slot::IfcSweptSurface::SWEPT_CURVE.index()), decoder)?;
    // AxisPosition is mandatory. A `$`, `*`, absent or non-reference one used
    // to revolve about the origin and +Z, an axis the file never gave; it
    // refuses the face and counts the surface record (D3, D30), as a `$`
    // mandatory placement Location does.
    let Some(ap) = present(face, surface.get(slot::IfcSurfaceOfRevolution::AXIS_POSITION.index()), decoder)? else {
        let _counted = decoder.refuse_malformed(surface.id);
        return Err(refused(face));
    };

    let axis1 = noting_refusal(face, Axis1Placement::read(&ap, decoder).map_err(Into::into))?;
    let mut axis_dir = axis_direction(&axis1);
    let mut axis_origin = Point3::from(axis1.location);

    let profile = match swept {
        Some(s) if s.ifc_type.as_str().eq_ignore_ascii_case("IFCARBITRARYOPENPROFILEDEF") => {
            match present(face, s.get(slot::IfcArbitraryOpenProfileDef::CURVE.index()), decoder)? {
                Some(curve) => try_sample_curve_polyline(&curve, decoder, quality),
                None => Ok(Vec::new()),
            }
        }
        Some(s) => try_sample_curve_polyline(&s, decoder, quality),
        None => Ok(Vec::new()),
    };
    let mut profile_pts = profile.map_err(|Refused| refused(face))?;

    if profile_pts.len() < 2 {
        return lower_planar(face, decoder, quality, Some(rtc));
    }

    if let Some(position) = present(face, surface.get(slot::IfcSweptSurface::POSITION.index()), decoder)? {
        let frame = noting_refusal(
            face,
            Axis2Placement::read_3d(&position, decoder).map(|p| p.matrix()).map_err(Into::into),
        )?;
        for p in &mut profile_pts {
            *p = frame.transform_point(p);
        }
        axis_origin = frame.transform_point(&axis_origin);
        axis_dir = frame.transform_vector(&axis_dir);
    }

    // Build an orthonormal basis (axis_x, axis_y, axis_dir).
    let ref_dir = if axis_dir.x.abs() < 0.9 {
        Vector3::new(1.0, 0.0, 0.0)
    } else {
        Vector3::new(0.0, 1.0, 0.0)
    };
    let axis_x = (ref_dir - axis_dir * ref_dir.dot(&axis_dir))
        .try_normalize(1e-12)
        .unwrap_or_else(|| Vector3::new(1.0, 0.0, 0.0));
    let axis_y = axis_dir.cross(&axis_x);

    // Preserve the profile's (rx, ry) — issue #674: collapsing to radius
    // mirrored profiles on the −axis_x half to the +axis_x side.
    let local_profile: Vec<(f64, f64, f64)> = profile_pts
        .iter()
        .map(|p| {
            let r = p - axis_origin;
            (r.dot(&axis_x), r.dot(&axis_y), r.dot(&axis_dir))
        })
        .collect();
    let rim_ends = revolution_rim_ends(&local_profile);

    // A boundary point on the axis (a dome's apex, a cone's tip) has no angle:
    // `atan2(0, 0)` is 0, a spurious sample at 0 that splits the empty gap and
    // rotates a partial span into it.
    let boundary = extract_boundary_loops(face, decoder, quality)?;
    let RimSteps {
        first: first_rim,
        second: second_rim,
        full_turn,
    } = angular_rim_steps(&boundary, quality, |p| {
        let v = p - axis_origin;
        let (rx, ry, z) = (v.dot(&axis_x), v.dot(&axis_y), v.dot(&axis_dir));
        let radius = rx.hypot(ry);
        let angle = (radius > tol::LENGTH_ZERO_EPS && radius.is_finite())
            .then(|| full_turn_angle(ry, rx))
            .filter(|a| a.is_finite());
        let rim = classify_revolution_rim(radius, z, rim_ends);
        Polar { radius, angle, rim }
    });

    // Pick the first profile point that's clearly off-axis so an on-axis start
    // point does not skew the sweep offset.
    let natural_angle = local_profile
        .iter()
        .find(|&&(rx, ry, _)| rx.hypot(ry) > tol::LENGTH_ZERO_EPS)
        .map(|&(rx, ry, _)| ry.atan2(rx))
        .unwrap_or(0.0);

    let plan = RevolutionPlan {
        axis_origin,
        axis_x,
        axis_y,
        axis_dir,
        local_profile,
        first_rim,
        second_rim,
        full_turn,
        natural_angle,
        rtc,
    };
    noting_refusal(face, plan.checked_counts())?;
    Ok(FaceGeometry::Revolution(plan))
}

#[cfg(test)]
mod tests {
    use super::super::lower_face;
    use crate::placement::substituted_axes;
    use ifc_lite_core::EntityDecoder;

    /// A quarter dome about +Z, whose surface has its own axis to revolve about.
    #[test]
    fn issue_14799_a_replaced_revolution_axis_is_counted() {
        for (what, axis, replaced) in [
            ("a given Axis", "#18", false),
            ("no Axis: +Z by IFC", "$", false),
            ("a short Axis", "#19", true),
        ] {
            let source = format!("#1=IFCADVANCEDFACE((#2),#10,.T.);#2=IFCFACEOUTERBOUND(#3,.T.);\n\
#3=IFCEDGELOOP((#21,#22,#23));#21=IFCORIENTEDEDGE(*,*,#51,.T.);#22=IFCORIENTEDEDGE(*,*,#52,.T.);\n\
#23=IFCORIENTEDEDGE(*,*,#53,.T.);#51=IFCEDGECURVE(#31,#32,$,.T.);#52=IFCEDGECURVE(#32,#33,$,.T.);\n\
#53=IFCEDGECURVE(#33,#31,$,.T.);#31=IFCVERTEXPOINT(#41);#32=IFCVERTEXPOINT(#15);#33=IFCVERTEXPOINT(#43);\n\
#41=IFCCARTESIANPOINT((0.,0.,1.));#15=IFCCARTESIANPOINT((1.,0.,0.));#43=IFCCARTESIANPOINT((0.,1.,0.));\n\
#10=IFCSURFACEOFREVOLUTION(#13,$,#16);#13=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#14);\n\
#14=IFCPOLYLINE((#41,#15));#16=IFCAXIS1PLACEMENT(#17,{axis});#17=IFCCARTESIANPOINT((0.,0.,0.));\n\
#18=IFCDIRECTION((0.,0.,1.));#19=IFCDIRECTION((1.E-13,0.,0.));");
            let mut decoder = EntityDecoder::new(&source);
            let face = decoder.decode_by_id(1).unwrap();
            let before = substituted_axes();
            lower_face(&face, &mut decoder, Default::default(), None).unwrap();
            assert_eq!(substituted_axes() != before, replaced, "{what}");
        }
    }
}
