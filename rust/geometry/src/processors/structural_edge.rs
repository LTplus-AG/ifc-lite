// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Topological edge processor (#4206 layer 4) — renders a structural curve
//! member's `IfcEdge`, `IfcEdgeCurve`, or `IfcOrientedEdge` as a thin square
//! tube whose sides face the member's local y and z. Curved edges reuse the
//! advanced-face sampler so circle, ellipse, B-spline, trimmed, composite, and
//! polyline sense handling cannot drift.

use crate::router::GeometryProcessor;
use crate::{Mesh, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::{Point3, Vector3};
use std::collections::HashSet;

use super::advanced_face::edge_loop::sample_edge_curve_points;
#[path = "structural_edge_plan.rs"]
mod plan;
pub(crate) use plan::EdgePlan;

/// Half-width of the tube, in metres: a 10 cm square at any file unit. A
/// structural curve member is an analysis axis; its section lives elsewhere
/// (`IfcRelAssociatesProfileProperties`), so the tube only has to be visible
/// and show the member's local axes. A bare [`IfcEdgeProcessor`] call has no
/// unit scale and reads it in file units.
pub(crate) const TUBE_HALF_WIDTH_M: f64 = 0.05;

/// The item types an edge plan meshes.
pub(crate) const EDGE_TYPES: [IfcType; 3] = [IfcType::IfcEdge, IfcType::IfcEdgeCurve, IfcType::IfcOrientedEdge];

// Below this magnitude a normalized direction vector's cross product with
// a candidate "up" vector is treated as parallel (degenerate cross
// product), so the fallback axis is used instead. Both vectors involved
// are already unit-length, so this is a fixed, scale-invariant bound
// (the sine of the angle between them), not a tolerance that must be
// re-checked against coordinate magnitude.
use crate::math::tol::PARALLEL_EPS as PARALLEL_EPSILON;

/// Invalid IFC can chain `IfcOrientedEdge.EdgeElement` cyclically. Bound and
/// cycle-check that file-authored reference walk rather than recursing forever.
const MAX_EDGE_REFERENCE_DEPTH: usize = 64;

pub struct IfcEdgeProcessor;

impl IfcEdgeProcessor {
    pub fn new() -> Self {
        Self
    }

    /// Own sampled f64 edge points with the default frame and half-width.
    /// The plan retains no decoder or file-supplied references.
    pub(crate) fn lower(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality,
    ) -> Result<EdgePlan> {
        lower_member_edge(entity, decoder, quality, None, TUBE_HALF_WIDTH_M)
    }
}

/// An edge of a structural curve member: framed by the member's `Axis`
/// (`axis`, an `IfcDirection` id; IFC2X3 has none) and `half_width` file
/// units wide. An `Axis` that does not read as a 3D direction falls back to
/// the default frame, as IFC2X3 does.
pub(crate) fn lower_member_edge(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: crate::TessellationQuality,
    axis: Option<u32>,
    half_width: f64,
) -> Result<EdgePlan> {
    let points = resolve_edge_points(entity, decoder, quality, 0, &mut HashSet::new())?;
    let axis = axis
        .and_then(|id| decoder.direction3(id).ok())
        .and_then(|ratios| stable_unit_direction(Vector3::from(ratios)));
    Ok(EdgePlan { points, axis, half_width })
}

impl Default for IfcEdgeProcessor {
    fn default() -> Self {
        Self::new()
    }
}

impl GeometryProcessor for IfcEdgeProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        if rtc_file_units.is_some() { return None; }
        Some(self.lower(entity, decoder, quality).map(|plan| crate::program::OwnedConstructor::new(Constructor::Edge(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: crate::TessellationQuality,
    ) -> Result<Mesh> {
        Ok(self.lower(entity, decoder, quality)?.evaluate())
    }

    fn supported_types(&self) -> Vec<IfcType> {
        EDGE_TYPES.to_vec()
    }
}

fn resolve_edge_points(
    edge: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: crate::TessellationQuality,
    depth: usize,
    visited: &mut HashSet<u32>,
) -> Result<Vec<Point3<f64>>> {
    if depth >= MAX_EDGE_REFERENCE_DEPTH {
        return Err(crate::Error::geometry(format!(
            "Ifc edge reference walk exceeded {MAX_EDGE_REFERENCE_DEPTH} levels at #{}",
            edge.id
        )));
    }
    if !visited.insert(edge.id) {
        return Err(crate::Error::geometry(format!(
            "Ifc edge reference cycle at #{}",
            edge.id
        )));
    }
    match edge.ifc_type {
        IfcType::IfcEdgeCurve => {
            sample_edge_curve_points(edge, true, decoder, quality)?.ok_or_else(|| {
                crate::Error::geometry(format!(
                    "IfcEdgeCurve #{} has no resolvable endpoints",
                    edge.id
                ))
            })
        }
        IfcType::IfcOrientedEdge => {
            let edge_id = edge.get_ref(slot::IfcOrientedEdge::EDGE_ELEMENT.index()).ok_or_else(|| {
                crate::Error::geometry(format!("IfcOrientedEdge #{} missing EdgeElement", edge.id))
            })?;
            let underlying = decoder.decode_by_id(edge_id)?;
            if !underlying.ifc_type.is_subtype_of(IfcType::IfcEdge) {
                return Err(crate::Error::geometry(format!(
                    "IfcOrientedEdge #{} EdgeElement #{} is {}, expected IfcEdge",
                    edge.id, edge_id, underlying.ifc_type
                )));
            }
            let mut points =
                resolve_edge_points(&underlying, decoder, quality, depth + 1, visited)?;
            let orientation = edge.get_bool(slot::IfcOrientedEdge::ORIENTATION.index()).unwrap_or(true);
            if !orientation {
                points.reverse();
            }
            Ok(points)
        }
        _ if edge.ifc_type.is_subtype_of(IfcType::IfcEdge) => Ok(vec![
            resolve_vertex_point(edge, slot::IfcEdge::EDGE_START.index(), decoder)?,
            resolve_vertex_point(edge, slot::IfcEdge::EDGE_END.index(), decoder)?,
        ]),
        _ => Err(crate::Error::geometry(format!(
            "Expected IfcEdge, got {} #{}",
            edge.ifc_type, edge.id
        ))),
    }
}

/// Corner signs (local y, local z) of the square tube section, counter-clockwise
/// about local x. Side `k` runs from corner `k` to corner `k + 1`, and its
/// outward normal is the mean of the two.
const CORNERS: [(f64, f64); 4] = [(1.0, 1.0), (-1.0, 1.0), (-1.0, -1.0), (1.0, -1.0)];

/// One span's local frame, as IFC4 defines it for `IfcStructuralCurveMember`:
/// x along the span, z in the plane of x and `Axis` orthogonal to x, and
/// y = z × x so (x, y, z) is right-handed.
#[derive(Clone, Copy)]
struct SpanFrame {
    x: Vector3<f64>,
    y: Vector3<f64>,
    z: Vector3<f64>,
}

/// A closed square tube of `half_width` along `points`, its sides facing the
/// local ±y and z of each span. Open paths get flat end caps. Where a shared
/// joint section cannot serve both spans ([`splits_at`]), the tube splits into
/// capped pieces that overlap at that joint.
fn tube_mesh(points: &[Point3<f64>], axis: Option<Vector3<f64>>, half_width: f64) -> Mesh {
    let mut points: Vec<_> = points
        .iter()
        .copied()
        .enumerate()
        .filter_map(|(index, point)| (index == 0 || point != points[index - 1]).then_some(point))
        .collect();
    let closed = points.len() > 2 && points.first() == points.last();
    if closed {
        points.pop();
    }
    if points.len() < 2 {
        return Mesh::new();
    }

    let span_count = if closed {
        points.len()
    } else {
        points.len() - 1
    };
    let mut frames: Vec<SpanFrame> = Vec::with_capacity(span_count);
    let mut lengths: Vec<f64> = Vec::with_capacity(span_count);
    for span in 0..span_count {
        let direction = points[(span + 1) % points.len()] - points[span];
        let Some(x) = stable_unit_direction(direction) else {
            return Mesh::new();
        };
        let frame = span_frame(x, axis.as_ref(), frames.last());
        frames.push(frame);
        lengths.push(direction.norm());
    }
    let interior = if closed { 0..points.len() } else { 1..points.len() - 1 };
    let splits: Vec<usize> =
        interior.filter(|&index| splits_at(index, &frames, &lengths, half_width)).collect();

    // Sized for the unsplit tube; each split adds only two caps.
    let caps = if closed { 0 } else { 2 };
    let mut mesh = Mesh::with_capacity(points.len() * 8 + caps * 4, span_count * 24 + caps * 6);
    if closed && splits.is_empty() {
        add_tube_piece(&mut mesh, &points, &frames, true, half_width);
        return mesh;
    }
    // Every piece is open, between consecutive bounds; a closed path runs
    // from its first split once round, indexed modulo its length.
    let n = points.len();
    let bounds: Vec<usize> = if closed {
        splits.iter().copied().chain([splits[0] + n]).collect()
    } else {
        [0].into_iter().chain(splits).chain([n - 1]).collect()
    };
    for piece in bounds.windows(2) {
        let piece_points: Vec<_> = (piece[0]..=piece[1]).map(|i| points[i % n]).collect();
        let piece_frames: Vec<_> = (piece[0]..piece[1]).map(|i| frames[i % n]).collect();
        add_tube_piece(&mut mesh, &piece_points, &piece_frames, false, half_width);
    }
    mesh
}

/// Append the tube along one piece: `frames` has one span per point pair
/// (wrapping when `closed`), mitered at every shared joint.
fn add_tube_piece(mesh: &mut Mesh, points: &[Point3<f64>], frames: &[SpanFrame], closed: bool, half_width: f64) {
    let span_count = frames.len();
    // Mitered local y and z at every point; a corner offset combines them.
    let joins: Vec<(Vector3<f64>, Vector3<f64>)> = (0..points.len())
        .map(|index| {
            (
                join_axis(index, frames, closed, |frame| frame.y),
                join_axis(index, frames, closed, |frame| frame.z),
            )
        })
        .collect();
    let corner = |index: usize, (sy, sz): (f64, f64)| {
        let (y, z) = joins[index];
        points[index] + (y * sy + z * sz) * half_width
    };

    for side in 0..4 {
        let (from, to) = (CORNERS[side], CORNERS[(side + 1) % 4]);
        let (ny, nz) = ((from.0 + to.0) / 2.0, (from.1 + to.1) / 2.0);
        let base = mesh.vertex_count() as u32;
        for index in 0..points.len() {
            let (y, z) = joins[index];
            let normal = (y * ny + z * nz).normalize();
            mesh.add_vertex(corner(index, from), normal);
            mesh.add_vertex(corner(index, to), normal);
        }
        for span in 0..span_count {
            let start = base + (span * 2) as u32;
            let end = base + (((span + 1) % points.len()) * 2) as u32;
            mesh.add_triangle(start, start + 1, end + 1);
            mesh.add_triangle(start, end + 1, end);
        }
    }
    if !closed {
        // The start cap faces -x, so it walks CORNERS backwards.
        let mut reversed = CORNERS;
        reversed.reverse();
        for (index, normal, corners) in [
            (0, -frames[0].x, reversed),
            (points.len() - 1, frames[span_count - 1].x, CORNERS),
        ] {
            let base = mesh.vertex_count() as u32;
            for signs in corners {
                mesh.add_vertex(corner(index, signs), normal);
            }
            mesh.add_triangle(base, base + 1, base + 2);
            mesh.add_triangle(base, base + 2, base + 3);
        }
    }
}

fn stable_unit_direction(direction: Vector3<f64>) -> Option<Vector3<f64>> {
    // Scaling by the largest component before taking the norm avoids both
    // squaring underflow for subnormal/tiny spans and overflow for huge ones.
    // Consecutive exact duplicates were removed above, so zero is genuinely
    // degenerate; returning None keeps the frame arrays aligned with spans.
    let scale = direction
        .x
        .abs()
        .max(direction.y.abs())
        .max(direction.z.abs());
    if scale == 0.0 || !scale.is_finite() {
        return None;
    }
    let scaled = direction / scale;
    Some(scaled / scaled.norm())
}

/// `vector` with its component along the unit `x` removed, normalized; `None`
/// when the two are parallel.
fn reject(vector: &Vector3<f64>, x: &Vector3<f64>) -> Option<Vector3<f64>> {
    (vector - x * vector.dot(x)).try_normalize(PARALLEL_EPSILON)
}

/// The span's frame: z from `Axis` when it is not parallel to the span, else
/// carried over from the previous span (parallel transport, so a curved
/// member does not twist), else the default: the frame's Z, or X for a
/// span along Z.
///
/// After the first span, an `Axis` frame that turns more than a quarter turn
/// from the previous one (the projected `Axis` crossed over) takes (-y, -z):
/// the same square on the same axis line, so the tube does not twist.
fn span_frame(x: Vector3<f64>, axis: Option<&Vector3<f64>>, previous: Option<&SpanFrame>) -> SpanFrame {
    if let Some(z) = axis.and_then(|axis| reject(axis, &x)) {
        let y = z.cross(&x);
        let crossed = previous.is_some_and(|previous| previous.y.dot(&y) + previous.z.dot(&z) < 0.0);
        return if crossed { SpanFrame { x, y: -y, z: -z } } else { SpanFrame { x, y, z } };
    }
    let z = previous
        .and_then(|previous| reject(&previous.z, &x))
        .or_else(|| previous.and_then(|previous| reject(&previous.y, &x).map(|y| x.cross(&y))))
        .or_else(|| reject(&Vector3::z(), &x))
        .unwrap_or_else(|| reject(&Vector3::x(), &x).unwrap_or_else(Vector3::x));
    SpanFrame { x, y: z.cross(&x), z }
}

/// The miter of two frame axes meeting at a joint: its unit direction and the
/// scale that keeps the offset a unit distance from both spans, or `None`
/// when they cancel or meet edge-on.
fn miter(incoming: Vector3<f64>, outgoing: Vector3<f64>) -> Option<(Vector3<f64>, f64)> {
    let miter = (incoming + outgoing).try_normalize(PARALLEL_EPSILON)?;
    let projection = miter.dot(&incoming).abs();
    (projection > PARALLEL_EPSILON).then(|| (miter, 1.0 / projection))
}

/// Longest miter, in half-widths, a shared joint section may take.
const MAX_MITER_SCALE: f64 = 4.0;

/// Whether the tube splits at interior joint `index`: a shared section there
/// would fold (a turn so sharp the miter runs over [`MAX_MITER_SCALE`]) or reach
/// past half an adjacent span and turn that span's walls inside out (a short
/// leg after a bend).
fn splits_at(index: usize, frames: &[SpanFrame], lengths: &[f64], half_width: f64) -> bool {
    let previous = (index + frames.len() - 1) % frames.len();
    let axes: [fn(&SpanFrame) -> Vector3<f64>; 2] = [|frame| frame.y, |frame| frame.z];
    axes.into_iter().any(|axis| {
        miter(axis(&frames[previous]), axis(&frames[index])).is_some_and(|(miter, scale)| {
            scale > MAX_MITER_SCALE
                || [previous, index]
                    .into_iter()
                    .any(|span| miter.dot(&frames[span].x).abs() * scale * half_width > lengths[span] / 2.0)
        })
    })
}

/// One frame axis at point `index` of a piece: the span's own at an open
/// end, else the miter of the incoming and outgoing spans' axes.
fn join_axis(index: usize, frames: &[SpanFrame], closed: bool, axis: fn(&SpanFrame) -> Vector3<f64>) -> Vector3<f64> {
    if !closed && index == 0 {
        return axis(&frames[0]);
    }
    if !closed && index == frames.len() {
        return axis(&frames[index - 1]);
    }
    let incoming = axis(&frames[(index + frames.len() - 1) % frames.len()]);
    match miter(incoming, axis(&frames[index])) {
        Some((miter, scale)) => {
            debug_assert!(scale <= MAX_MITER_SCALE, "a longer miter is split (`splits_at`)");
            miter * scale
        }
        None => incoming,
    }
}

/// Resolve `IfcEdge`'s `EdgeStart` (attribute 0) or `EdgeEnd` (attribute 1)
/// through `IfcVertexPoint.VertexGeometry` (attribute 0) down to its
/// `IfcCartesianPoint` coordinates.
fn resolve_vertex_point(
    edge: &DecodedEntity,
    attr_index: usize,
    decoder: &mut EntityDecoder,
) -> Result<Point3<f64>> {
    let vertex_id = edge.get_ref(attr_index).ok_or_else(|| {
        crate::Error::geometry(format!(
            "IfcEdge #{} missing vertex reference at attribute {}",
            edge.id, attr_index
        ))
    })?;
    let vertex = decoder.decode_by_id(vertex_id)?;
    if vertex.ifc_type != IfcType::IfcVertexPoint {
        return Err(crate::Error::geometry(format!(
            "IfcEdge #{} vertex #{} is {}, expected IfcVertexPoint",
            edge.id, vertex_id, vertex.ifc_type
        )));
    }
    let point_id = vertex.get_ref(slot::IfcVertexPoint::VERTEX_GEOMETRY.index()).ok_or_else(|| {
        crate::Error::geometry(format!(
            "IfcVertexPoint #{} missing VertexGeometry",
            vertex.id
        ))
    })?;
    let point = decoder.decode_by_id(point_id)?;
    if point.ifc_type != IfcType::IfcCartesianPoint {
        return Err(crate::Error::geometry(format!(
            "IfcVertexPoint #{} VertexGeometry #{} is {}, expected IfcCartesianPoint",
            vertex.id, point_id, point.ifc_type
        )));
    }
    let coords = point.get_list(slot::IfcCartesianPoint::COORDINATES.index()).ok_or_else(|| {
        crate::Error::geometry(format!(
            "IfcCartesianPoint #{} missing coordinates",
            point.id
        ))
    })?;
    if !(2..=3).contains(&coords.len()) {
        return Err(crate::Error::geometry(format!(
            "IfcCartesianPoint #{} must be 2D or 3D",
            point.id
        )));
    }
    let mut xyz = [0.0; 3];
    for (i, attr) in coords.iter().enumerate() {
        xyz[i] = attr.as_float().filter(|v| v.is_finite()).ok_or_else(|| {
            crate::Error::geometry(format!(
                "IfcCartesianPoint #{} has a non-finite coordinate",
                point.id
            ))
        })?;
    }
    Ok(Point3::from(xyz))
}

#[cfg(test)]
#[path = "structural_edge_tests.rs"]
mod tests;
