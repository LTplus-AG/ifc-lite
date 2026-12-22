// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::conic::Conic;
use super::output_cap::SymbolicAccumulator;
use super::primitives::{SymbolicCircle, SymbolicPolyline};
use super::rebase::RenderFrameRebase;
use super::transform::{push_finite_point, Transform2D};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use ifc_lite_geometry::sample_indexed_segments;

const COORD_LIST_SLOT: usize = slot::IfcCartesianPointList2D::COORD_LIST.index();
const _: () = assert!(
    slot::IfcCartesianPointList2D::COORD_LIST.index()
        == slot::IfcCartesianPointList3D::COORD_LIST.index()
);

pub(super) struct CurveContext<'a> {
    pub express_id: u32,
    pub ifc_type: &'a str,
    pub rep_identifier: &'a str,
    pub unit_scale: f64,
    pub transform: &'a Transform2D,
    pub rebase: RenderFrameRebase,
}

/// The plan points of a curve, as read for a curve item or a fill boundary.
#[derive(Default)]
pub(super) struct CurvePoints {
    /// Flat `x, y` pairs. Empty when the curve cannot be drawn.
    pub points: Vec<f32>,
    /// IFC elevation of the first vertex.
    pub first_z: Option<f64>,
    /// Coordinates read, drawn or not. What a curve that is not drawn is
    /// charged for.
    pub read: usize,
}

fn push_curve(curve: CurvePoints, ctx: &CurveContext<'_>, out: &mut SymbolicAccumulator) {
    let CurvePoints {
        points,
        first_z,
        read,
    } = curve;
    let n = points.len();
    if n < 4 {
        return out.charge_undrawn(read);
    }
    let is_closed =
        (points[0] - points[n - 2]).abs() < 0.001 && (points[1] - points[n - 1]).abs() < 0.001;
    let world_y = ctx.rebase.elevation(first_z.unwrap_or(ctx.transform.tz));
    out.push_polyline(SymbolicPolyline {
        express_id: ctx.express_id,
        ifc_type: ctx.ifc_type.to_string(),
        points,
        closed: is_closed,
        world_y,
        representation: ctx.rep_identifier.to_string(),
    });
}

pub(super) fn extract_polyline(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    ctx: &CurveContext<'_>,
    out: &mut SymbolicAccumulator,
) {
    let curve = polyline_points(item, decoder, ctx.unit_scale, ctx.transform, ctx.rebase);
    push_curve(curve, ctx, out);
}

/// Plan points of an `IfcPolyline`. The one reader for curve items and fill
/// boundaries. A point that does not read is skipped.
pub(super) fn polyline_points(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
) -> CurvePoints {
    let mut out = CurvePoints::default();
    let Some(points_attr) = curve.attr(slot::IfcPolyline::POINTS) else {
        return out;
    };
    let Ok(point_entities) = decoder.resolve_ref_list(points_attr) else {
        return out;
    };
    out.read = point_entities.len() * 2;
    out.points.reserve_exact(out.read);
    for point in &point_entities {
        if point.ifc_type != IfcType::IfcCartesianPoint {
            continue;
        }
        let coords = point.attr(slot::IfcCartesianPoint::COORDINATES);
        let Some(coords) = coords.and_then(|a| a.as_list()) else {
            continue;
        };
        let (wx, wy, wz) = transform.transform_coordinates(coords, unit_scale);
        out.first_z.get_or_insert(wz);
        // Plan pair incl. the Y-flip to match section-cut handedness.
        let (x, y) = rebase.plan(wx, wy);
        push_finite_point(&mut out.points, x, y);
    }
    out
}

pub(super) fn extract_indexed_poly_curve(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    ctx: &CurveContext<'_>,
    out: &mut SymbolicAccumulator,
) {
    let curve = indexed_poly_curve_points(
        item,
        decoder,
        ctx.unit_scale,
        ctx.transform,
        ctx.rebase,
        out.coordinate_room(),
    );
    push_curve(curve, ctx, out);
}

/// Plan points of an `IfcIndexedPolyCurve`. The one reader for curve items and
/// fill boundaries.
///
/// `Segments` decides which points are on the curve, in which order, and which
/// runs are arcs (#14048). Arcs are sampled in the curve's own frame, so a
/// mirrored, unevenly scaled or tilted placement maps the samples like any
/// other vertex. A curve whose segments use an unreadable index or point is
/// not drawn, like an unreadable conic: skipping the vertex would join its
/// neighbours with a line the file does not have. Without `Segments` the curve
/// runs through the whole list.
///
/// Sampling stops once the curve has more than `room` coordinates, the number
/// that still fit in the output. Such a curve is not drawn either.
pub(super) fn indexed_poly_curve_points(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
    room: usize,
) -> CurvePoints {
    let mut out = CurvePoints::default();
    let Some(points_ref) = curve.get_ref(slot::IfcIndexedPolyCurve::POINTS.index()) else {
        return out;
    };
    let Ok(points_list) = decoder.decode_by_id(points_ref) else {
        return out;
    };
    let Some(rows) = points_list.get(COORD_LIST_SLOT).and_then(|a| a.as_list()) else {
        return out;
    };
    let segments: &[AttributeValue] = match curve.get(slot::IfcIndexedPolyCurve::SEGMENTS.index()) {
        Some(segments) if !segments.is_null() => match segments.as_list() {
            Some(segments) => segments,
            None => return out,
        },
        _ => &[],
    };
    // An empty list is not valid IFC; it reads as no `Segments`.
    if segments.is_empty() {
        out.read = rows.len() * 2;
        out.points.reserve_exact(out.read);
        for coord in rows {
            let Some(coords) = coord.as_list() else {
                continue;
            };
            let (wx, wy, wz) = transform.transform_coordinates(coords, unit_scale);
            out.first_z.get_or_insert(wz);
            let (x, y) = rebase.plan(wx, wy);
            push_finite_point(&mut out.points, x, y);
        }
        return out;
    }
    // The density of `extract_trimmed_curve`: a chord per 0.1 m of arc, 8 to 64.
    let arc_chords =
        |radius: f64, sweep: f64| ((sweep * radius * unit_scale / 0.1) as usize).clamp(8, 64);
    let mut last: Option<[f64; 3]> = None;
    let drawn = sample_indexed_segments(rows, segments, arc_chords, |vertex| {
        out.read += 2;
        // Two segments share the point they meet in.
        if last.replace(vertex) == Some(vertex) {
            return Some(());
        }
        let [x, y, z] = vertex.map(|v| v * unit_scale);
        let (wx, wy, wz) = transform.transform_point3(x, y, z);
        out.first_z.get_or_insert(wz);
        let (x, y) = rebase.plan(wx, wy);
        (push_finite_point(&mut out.points, x, y) && out.points.len() <= room).then_some(())
    });
    if drawn.is_none() {
        out.points = Vec::new();
    }
    out
}

pub(super) fn extract_conic(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    ctx: &CurveContext<'_>,
    out: &mut SymbolicAccumulator,
) {
    let Some(conic) = Conic::read(item, decoder, ctx.unit_scale) else {
        return;
    };
    let basis = super::transform::compose_transforms(ctx.transform, &conic.basis);
    // Only a similarity maps a circle to a circle. A tilted frame can
    // project to an ellipse or even a nontrivial line (#7779 P2).
    if item.ifc_type == IfcType::IfcCircle && basis.is_similarity() {
        let radius = conic.semi_a * basis.scale();
        if !(radius.is_finite() && radius > 0.0) {
            return;
        }
        let (px, py) = ctx.rebase.plan(basis.tx, basis.ty);
        out.push_circle(SymbolicCircle::full(
            ctx.express_id,
            ctx.ifc_type.to_string(),
            px,
            py,
            radius as f32,
            ctx.rebase.elevation(basis.tz),
            ctx.rep_identifier.to_string(),
        ));
        return;
    }
    // The existing bounded ellipse representation preserves both axis
    // images and survives rank-one projection. Include all quadrants.
    const SEGMENTS: usize = 64;
    let mut points = Vec::with_capacity((SEGMENTS + 1) * 2);
    for i in 0..=SEGMENTS {
        let t = (i as f64) * std::f64::consts::TAU / (SEGMENTS as f64);
        let (wx, wy) = basis.transform_point(conic.semi_a * t.cos(), conic.semi_b * t.sin());
        let (x, y) = ctx.rebase.plan(wx, wy);
        push_finite_point(&mut points, x, y);
    }
    if points.len() >= 4 {
        out.push_polyline(SymbolicPolyline {
            express_id: ctx.express_id,
            ifc_type: ctx.ifc_type.to_string(),
            points,
            closed: true,
            world_y: ctx.rebase.elevation(basis.tz),
            representation: ctx.rep_identifier.to_string(),
        });
    }
}
