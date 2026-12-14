// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::conic::Conic;
use super::output_cap::SymbolicAccumulator;
use super::primitives::{SymbolicCircle, SymbolicPolyline};
use super::rebase::RenderFrameRebase;
use super::transform::{push_finite_point, Transform2D};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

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

fn push_extracted_polyline(
    points: Vec<f32>,
    first_z: Option<f64>,
    ctx: &CurveContext<'_>,
    out: &mut SymbolicAccumulator,
) {
    if points.len() >= 4 {
        let n = points.len();
        let is_closed = n >= 4
            && (points[0] - points[n - 2]).abs() < 0.001
            && (points[1] - points[n - 1]).abs() < 0.001;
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
}

pub(super) fn extract_polyline(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    ctx: &CurveContext<'_>,
    out: &mut SymbolicAccumulator,
) {
    if let Some(points_attr) = item.get(slot::IfcPolyline::POINTS.index()) {
        if let Ok(point_entities) = decoder.resolve_ref_list(points_attr) {
            let mut points: Vec<f32> = Vec::with_capacity(point_entities.len() * 2);
            let mut first_z: Option<f64> = None;
            for pe in point_entities.iter() {
                if pe.ifc_type != IfcType::IfcCartesianPoint {
                    continue;
                }
                let coords = match pe
                    .get(slot::IfcCartesianPoint::COORDINATES.index())
                    .and_then(|a| a.as_list())
                {
                    Some(c) => c,
                    None => continue,
                };
                let (wx, wy, wz) = ctx.transform.transform_coordinates(coords, ctx.unit_scale);
                if first_z.is_none() {
                    first_z = Some(wz);
                }
                // Plan pair incl. the Y-flip to match section-cut handedness.
                let (x, y) = ctx.rebase.plan(wx, wy);
                push_finite_point(&mut points, x, y);
            }
            push_extracted_polyline(points, first_z, ctx, out);
        }
    }
}

pub(super) fn extract_indexed_poly_curve(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    ctx: &CurveContext<'_>,
    out: &mut SymbolicAccumulator,
) {
    let Some(points_ref) = item.get_ref(slot::IfcIndexedPolyCurve::POINTS.index()) else {
        return;
    };
    let Ok(points_list) = decoder.decode_by_id(points_ref) else {
        return;
    };
    let Some(coord_list_attr) = points_list.get(COORD_LIST_SLOT) else {
        return;
    };
    let Some(coord_list) = coord_list_attr.as_list() else {
        return;
    };
    let mut points: Vec<f32> = Vec::with_capacity(coord_list.len() * 2);
    let mut first_z: Option<f64> = None;
    for coord in coord_list {
        let Some(coords) = coord.as_list() else {
            continue;
        };
        let (wx, wy, wz) = ctx.transform.transform_coordinates(coords, ctx.unit_scale);
        if first_z.is_none() {
            first_z = Some(wz);
        }
        let (x, y) = ctx.rebase.plan(wx, wy);
        push_finite_point(&mut points, x, y);
    }
    push_extracted_polyline(points, first_z, ctx, out);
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
