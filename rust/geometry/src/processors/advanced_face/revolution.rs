// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source admission for `IfcSurfaceOfRevolution`: its profile and axis.

use crate::placement::{Axis1Placement, Axis2Placement};
use crate::{Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

use super::bounds::{note_face_refused, noting_refusal};
use super::curves::{resolve_present, Refused};
use super::polyline::try_sample_curve_polyline;
use super::surfaces::lower_planar;
use super::plan::FaceGeometry;
use super::plan::same_sense;
use super::turned::{lower_turned, Turned};
use nalgebra::Matrix4;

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

/// An `IfcSurfaceOfRevolution` face as its profile turned round the axis,
/// between the face's loops (`turned.rs`). Falls back to the planar boundary
/// approximation when the profile samples fewer than two points; unreadable
/// data refuses the face.
pub(super) fn lower_revolution(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<FaceGeometry> {
    use nalgebra::Vector3;

    let swept = present(face, surface.get(slot::IfcSweptSurface::SWEPT_CURVE.index()), decoder)?;
    // IfcSurfaceOfRevolution inherits Position (optional IfcAxis2Placement3D)
    // at slot 1 from IfcSweptSurface, and AxisPosition (IfcAxis1Placement) is
    // its own attribute at slot 2. Reading slot 1 as the axis got the
    // (usually null) Position, leaving axis_origin at the (0,0,0) fallback
    // and collapsing the angular-extent calculation, the real cause of
    // issue #674's "stem in wrong direction" defect. Position itself is
    // applied below, once the profile is sampled.
    // AxisPosition is mandatory. A `$`, `*`, absent or non-reference one used
    // to revolve about the origin and +Z, an axis the file never gave; it
    // refuses the face and counts the surface record (D3, D30), as a `$`
    // mandatory placement Location does.
    let Some(ap) = present(face, surface.get(slot::IfcSurfaceOfRevolution::AXIS_POSITION.index()), decoder)? else {
        let _counted = decoder.refuse_malformed(surface.id);
        return Err(refused(face));
    };

    // IfcAxis1Placement: 0=Location, 1=Axis(Direction). It is read whole and
    // a read that fails refuses the face: every part used to be swallowed
    // (`.ok()`), turning an unreadable Location into the origin and an
    // unreadable Axis into +Z (PROC-S7, PROC-S9). A missing Axis is the IFC
    // derived default +Z (§3.12); a zero one has no direction and takes the
    // same default, as before. Ratios whose squared length overflows are
    // rescaled first, so they keep their direction rather than normalising
    // to a zero axis.
    let axis1 = noting_refusal(face, Axis1Placement::read(&ap, decoder).map_err(Into::into))?;
    let mut axis_dir = Vector3::from(crate::math::v3::unoverflowed(axis1.axis_or_ifc_default()))
        .try_normalize(1e-12)
        .unwrap_or_else(|| Vector3::new(0.0, 0.0, 1.0));
    let mut axis_origin = Point3::from(axis1.location);

    // Sample the generator profile curve. A profile whose data does not read
    // refuses the face (#7687): the planar fallback below would draw the
    // boundary's flat polygon in place of the curved surface. It stays for
    // profiles this sampler does not support, which sample empty.
    let profile = match swept {
        Some(s) if s.ifc_type.as_str().eq_ignore_ascii_case("IFCARBITRARYOPENPROFILEDEF") => {
            // Attribute 2 is the curve.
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

    // SweptCurve and AxisPosition are both given in Position's frame
    // (IfcSweptSurface.Position, optional since IFC4); it was ignored, so a
    // populated Position misplaced the surface (#7687, PROC-S24). The face's
    // bounds are already in the outer frame, so only the profile and axis
    // move. A null Position leaves both untouched, bit for bit.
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
    let mut frame = Matrix4::identity();
    for (column, axis) in [axis_x, axis_y, axis_dir, axis_origin.coords].iter().enumerate() {
        frame.fixed_view_mut::<3, 1>(0, column).copy_from(axis);
    }

    // Turned all the way round, a profile sweeps the same surface as its
    // distances from the axis do: which side of the axis it is drawn on, and
    // whether it lies in one plane with it, makes no difference. The face's
    // loops say how much of the turn is used.
    let mut samples: Vec<[f64; 2]> = Vec::with_capacity(profile_pts.len());
    for p in &profile_pts {
        let r = p - axis_origin;
        let sample = [r.dot(&axis_x).hypot(r.dot(&axis_y)), r.dot(&axis_dir)];
        if samples.last() != Some(&sample) {
            samples.push(sample);
        }
    }
    if samples.len() < 2 {
        return lower_planar(face, decoder, quality, Some(rtc));
    }
    // IFC runs `u` along the curve and `v` round the axis, so the surface
    // normal, dS/du x dS/dv, looks against this sheet's.
    let ccw = !same_sense(face);
    lower_turned(face, Turned::sampled(samples, frame), ccw, decoder, quality, rtc)
}
