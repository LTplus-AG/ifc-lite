// SPDX-License-Identifier: MPL-2.0
//! Rectangular profile admission and its exact oriented box.
use super::{sweep, unwrap_solid, GeometryRouter, RectParam, RectProbe, UnwrapPolicy};
use crate::placement::Axis2Placement;
use crate::{Point3, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix3, Matrix4};

/// Absolute slack added to the 1 % relative edge-length tests on a four-point
/// rectangle profile, so a zero-length edge does not demand an exact match.
/// Unit: model units. Local because `math/tol.rs` is at its line budget.
const RECT_PROFILE_EDGE_SLACK: f64 = 1e-6;

/// The in-plane frame `(off_x, off_y, cos, sin)` of a parameterized profile's
/// optional Position (attribute 2, an `IfcAxis2Placement2D`), read through the
/// canonical [`Axis2Placement::read_2d`]. `$` is the identity frame, as IFC
/// defines it.
///
/// `None` defers the opening to the exact kernel instead of inventing a frame:
/// a dangling or non-reference Position, a record other than
/// `IfcAxis2Placement2D`, or a refused read (a `$` Location, a missing or
/// non-numeric component). The hand reader this replaces read each of those as
/// the origin, and a missing RefDirection x ratio as 1.0 (X2, #8385).
///
/// Refusal counting: only `read_2d` counts, and only for the records the exact
/// kernel's `ProfileProcessor` (`Axis2Placement::read`) refuses and counts when
/// it meshes the deferred profile, so the distinct-record count does not move.
/// The type gate runs first because the kernel skips another type uncounted.
fn rect_profile_position(profile: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<(f64, f64, f64, f64)> {
    let attr = match profile.get(slot::IfcParameterizedProfileDef::POSITION.index()) {
        Some(attr) if !attr.is_null() => attr,
        _ => return Some((0.0, 0.0, 1.0, 0.0)),
    };
    let position = decoder.resolve_ref(attr).ok()??;
    if position.ifc_type != IfcType::IfcAxis2Placement2D {
        return None;
    }
    let frame = Axis2Placement::read_2d(&position, decoder).ok()?;
    // The probe's own degenerate-axis policy, unchanged: a zero-length
    // RefDirection keeps +X. Valid input is bit-identical to the old reader.
    let (mut cos_t, mut sin_t) = (1.0, 0.0);
    if let Some([dx, dy, _]) = frame.ref_direction {
        let n = (dx * dx + dy * dy).sqrt();
        if n > 1e-12 {
            cos_t = dx / n;
            sin_t = dy / n;
        }
    }
    Some((frame.location[0], frame.location[1], cos_t, sin_t))
}

#[derive(Debug)]
struct RectProfile {
    dimensions: [f64; 2],
    center: [f64; 2],
    direction: [f64; 2],
    rectangular: bool,
    /// From each authored corner to the box's, in profile units.
    corner_miss: [[f64; 2]; 4],
}

impl GeometryRouter {
    /// Read a rectangular swept area as `(x_dim, y_dim, off_x, off_y, cos, sin)` in the
    /// profile plane. Handles `IfcRectangleProfileDef` (XDim/YDim + 2D Position rotation)
    /// AND an `IfcArbitraryClosedProfileDef` whose outer curve is a rectangle polyline
    /// with or without straight-side subdivisions.
    /// `None` for any non-rectangular profile → the caller defers to the exact kernel.
    fn read_rect_profile_for(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
        purpose: RectProbe,
    ) -> Option<RectProfile> {
        match profile.ifc_type {
            IfcType::IfcRectangleProfileDef => {
                let x_dim = profile.real_at(slot::IfcRectangleProfileDef::X_DIM)?;
                let y_dim = profile.real_at(slot::IfcRectangleProfileDef::Y_DIM)?;
                let (off_x, off_y, cos_t, sin_t) = rect_profile_position(profile, decoder)?;
                Some(RectProfile { dimensions: [x_dim, y_dim], center: [off_x, off_y], direction: [cos_t, sin_t], rectangular: true, corner_miss: [[0.0; 2]; 4] })
            }
            IfcType::IfcArbitraryClosedProfileDef => {
                // OuterCurve must be an axis-aligned rectangle polyline.
                let curve = decoder.resolve_ref(profile.attr(slot::IfcArbitraryClosedProfileDef::OUTER_CURVE)?).ok()??;
                if curve.ifc_type != IfcType::IfcPolyline {
                    return None;
                }
                let pts = decoder.resolve_ref_list(curve.attr(slot::IfcPolyline::POINTS)?).ok()?;
                let mut coords: Vec<(f64, f64)> = Vec::with_capacity(pts.len());
                for p in &pts {
                    // `index()`: a member's type is not checked here, and a typed slot
                    // asserts it in debug builds.
                    let [x, y, ..] = p.list_at(slot::IfcCartesianPoint::COORDINATES.index())? else {
                        return None;
                    };
                    coords.push((x.as_float()?, y.as_float()?));
                }
                // Drop a repeated closing vertex.
                if coords.len() >= 2 {
                    let (f, l) = (coords[0], coords[coords.len() - 1]);
                    if (f.0 - l.0).abs() < 1e-9 && (f.1 - l.1).abs() < 1e-9 {
                        coords.pop();
                    }
                }
                if coords.len() > 4 && matches!(purpose, RectProbe::Alignment) {
                    // IFC polylines may subdivide a straight side. Keep cyclic corner
                    // order so the first corner and first edge still define the frame.
                    let mut corners = Vec::with_capacity(4);
                    for i in 0..coords.len() {
                        let a = coords[(i + coords.len() - 1) % coords.len()];
                        let b = coords[i];
                        let c = coords[(i + 1) % coords.len()];
                        if geometry_predicates::orient2d(a.into(), b.into(), c.into()) == 0.0 {
                            // Duplicate vertices and double-backs do not subdivide a side.
                            if !(a.0.min(c.0) < b.0 && b.0 < a.0.max(c.0)
                                || a.1.min(c.1) < b.1 && b.1 < a.1.max(c.1)) {
                                return None;
                            }
                        } else {
                            if corners.len() == 4 {
                                return None;
                            }
                            corners.push(b);
                        }
                    }
                    coords = corners;
                }
                // A non-finite vertex has no box, and NaN passes every `>` test below.
                if coords.len() != 4 || coords.iter().any(|c| !(c.0.is_finite() && c.1.is_finite())) {
                    return None;
                }
                // General 4-point RECTANGLE — axis-aligned OR rotated in-plane. Compute the
                // oriented box from its edges and fold the in-plane rotation into the frame
                // (`cos_t`/`sin_t`). Tekla / IFC2X3 routinely author rotated-rectangle
                // openings this way, so the old axis-aligned-only check rejected ~90% of
                // them. Axis-aligned is just the cos_t=1, sin_t=0 special case.
                let p = &coords;
                let edge = |i: usize| (p[(i + 1) % 4].0 - p[i].0, p[(i + 1) % 4].1 - p[i].1);
                let len = |e: (f64, f64)| (e.0 * e.0 + e.1 * e.1).sqrt();
                let e0 = edge(0);
                let e1 = edge(1);
                let e2 = edge(2);
                let (xd, yd) = (len(e0), len(e1));
                if xd <= 1e-9 || yd <= 1e-9 {
                    return None;
                }
                // Rectangle: adjacent edges perpendicular AND opposite edges equal length.
                let dot = (e0.0 * e1.0 + e0.1 * e1.1) / (xd * yd);
                if dot.abs() > 0.01 || (len(e2) - xd).abs() > xd * 0.01 + RECT_PROFILE_EDGE_SLACK {
                    return None;
                }
                // Equal length is not opposite: (0,0),(1,0),(1,1),(1,2) is a
                // triangle whose third "edge" runs on along the second, and
                // (0,0),(1,0),(1,1),(2,1) a bowtie whose third repeats the first.
                // Each closing edge must run back along its opposite.
                let e3 = edge(3);
                if len((e0.0 + e2.0, e0.1 + e2.1)) > xd * 0.01 + RECT_PROFILE_EDGE_SLACK
                    || len((e1.0 + e3.0, e1.1 + e3.1)) > yd * 0.01 + RECT_PROFILE_EDGE_SLACK
                {
                    return None;
                }
                // The historical frame accepts slightly skewed quads. Only a
                // parallelogram with perpendicular sides certifies no overlap.
                let tol = 16.0 * f64::EPSILON;
                let rectangular = dot.abs() <= tol
                    && len((e0.0 + e2.0, e0.1 + e2.1)) <= tol * xd
                    && len((e1.0 + e3.0, e1.1 + e3.1)) <= tol * yd;
                // Local X' = first-edge direction; centre = polygon centroid.
                let (cos_t, sin_t) = (e0.0 / xd, e0.1 / xd);
                let cx = (p[0].0 + p[1].0 + p[2].0 + p[3].0) * 0.25;
                let cy = (p[0].1 + p[1].1 + p[2].1 + p[3].1) * 0.25;
                let side = if e0.0 * e1.1 - e0.1 * e1.0 < 0.0 { -yd } else { yd };
                let turns = [(-xd, -side), (xd, -side), (xd, side), (-xd, side)];
                let corner_miss = std::array::from_fn(|i| {
                    let (x, y) = turns[i];
                    [cx + (x * cos_t - y * sin_t) * 0.5 - p[i].0, cy + (x * sin_t + y * cos_t) * 0.5 - p[i].1]
                });
                Some(RectProfile { dimensions: [xd, yd], center: [cx, cy], direction: [cos_t, sin_t], rectangular, corner_miss })
            }
            _ => None,
        }
    }

    /// One representation item → its EXACT oriented box, unwrapping IfcBooleanClippingResult
    /// / IfcMappedItem to the IfcExtrudedAreaSolid. `None` unless it is a rectangular prism.
    /// Frame + extents from the parametrics (× unit_scale, − rtc_offset to match the mesh).
    #[cfg(test)]
    pub(super) fn rect_param_from_item(
        &self,
        item: DecodedEntity,
        placement: &Matrix4<f64>,
        decoder: &mut EntityDecoder,
    ) -> Option<RectParam> {
        self.probe_rect_item(item, placement, decoder, RectProbe::Cut).map(|(frame, _)| frame)
    }

    pub(super) fn probe_rect_item(
        &self, item: DecodedEntity, placement: &Matrix4<f64>, decoder: &mut EntityDecoder,
        purpose: RectProbe,
    ) -> Option<(RectParam, bool)> {
        let direct = item.ifc_type == IfcType::IfcExtrudedAreaSolid;
        let (solid, chain) = unwrap_solid(item, Some(Matrix4::identity()), UnwrapPolicy::FIRST, decoder).ok()??;
        let chain = chain?;

        let profile = decoder.resolve_ref(solid.attr(slot::IfcExtrudedAreaSolid::SWEPT_AREA)?).ok()??;
        let RectProfile { dimensions: [x_dim, y_dim], center: [off_x, off_y], direction: [cos_t, sin_t], rectangular, corner_miss } =
            self.read_rect_profile_for(&profile, decoder, purpose)?;
        let depth = solid.real_at(slot::IfcExtrudedAreaSolid::DEPTH)?;
        if !(x_dim.is_finite() && y_dim.is_finite() && depth.is_finite() && x_dim > 0.0 && y_dim > 0.0 && depth > 0.0) {
            return None;
        }
        // A refused solid Position defers to the exact kernel, like the profile's.
        let solid_pos = sweep::position(&solid, decoder)?;
        let dir_local = sweep::direction(&solid, decoder)?;

        let u = Vector3::new(cos_t, sin_t, 0.0);
        let v = Vector3::new(-sin_t, cos_t, 0.0);
        let w = dir_local.try_normalize(1e-12)?;
        let m = placement * chain * solid_pos;
        let rot = m.fixed_view::<3, 3>(0, 0).into_owned();
        let s = self.unit_scale();
        // A cut keeps the authored corners. A box that misses one by more than
        // the grid the exact cut snaps to belongs to the outline paths. That
        // grid is metres, and `rot` carries a mapped item's scale (#16018).
        if matches!(purpose, RectProbe::Cut) {
            let miss = |d: &[f64; 2]| (rot * Vector3::new(d[0], d[1], 0.0)).norm() * s;
            if !corner_miss.iter().all(|d| miss(d) <= crate::kernel::mesh_bridge::SNAP_GRID) {
                return None;
            }
        }
        let (ru, rv, rw) = (rot * u, rot * v, rot * w);
        let uu = ru.try_normalize(1e-9)?;
        let vv = rv.try_normalize(1e-9)?;
        let ww = rw.try_normalize(1e-9)?;
        // A mapped chain can carry SCALE (an IfcCartesianTransformationOperator's
        // Scale / Scale2 / Scale3), which normalizing the axes above discards. The
        // profile's authored XDim/YDim/Depth must pick it up from the transformed
        // axis LENGTHS, or a Scale = 1000 mapped opening recovers a cutter 1000x
        // too small while the mesh renders the big one. Exactly 1.0 is substituted
        // for a length that is 1 to within 1e-9, so a pure-rotation chain (every
        // corpus opening) keeps its previous bits. #1985
        let axis_scale = |n: f64| if (n - 1.0).abs() < 1e-9 { 1.0 } else { n };
        let (su, sv, sw) = (axis_scale(ru.norm()), axis_scale(rv.norm()), axis_scale(rw.norm()));
        // A RectParam is an ORIENTED BOX, so the transformed axes must stay mutually
        // perpendicular. A shearing chain would silently recover a box that is not
        // the rendered solid; defer it to the exact kernel instead.
        if uu.dot(&vv).abs() > 1e-6 || uu.dot(&ww).abs() > 1e-6 || vv.dot(&ww).abs() > 1e-6 {
            return None;
        }
        let tol = 16.0 * f64::EPSILON;
        let whole_box = direct && rectangular && uu.dot(&vv).abs() <= tol && uu.dot(&ww).abs() <= tol && vv.dot(&ww).abs() <= tol;
        let center_local = Point3::new(off_x, off_y, 0.0) + w * (depth * 0.5);
        let center_native = m.transform_point(&center_local);
        let (rx, ry, rz) = self.rtc_offset();
        let frame = RectParam {
            r: Matrix3::from_columns(&[uu, vv, ww]),
            center: Point3::new(
                center_native.x * s - rx,
                center_native.y * s - ry,
                center_native.z * s - rz,
            ),
            half: [x_dim * 0.5 * su * s, y_dim * 0.5 * sv * s, depth * 0.5 * sw * s],
        };
        Some((frame, whole_box))
    }
}

#[cfg(test)]
#[path = "../probe_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "placement_tests.rs"]
mod placement_tests;

// The frame regression fixtures compare these six measurements against
// the legacy reader, including under the CI revert oracle.
#[cfg(test)]
impl GeometryRouter {
    fn read_rect_profile_2d(
        &self, profile: &DecodedEntity, decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64, f64, f64, f64)> {
        let profile = self.read_rect_profile_for(profile, decoder, RectProbe::Alignment)?;
        let [x, y] = profile.dimensions;
        let [cx, cy] = profile.center;
        let [cos, sin] = profile.direction;
        Some((x, y, cx, cy, cos, sin))
    }
}
