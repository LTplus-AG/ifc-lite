// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IfcGridPlacement resolution (#883): locate the grid-axis intersection and orient it.

use super::chain_walk::GridCtx;
use super::grid_course::{crossing, is_straight, Course};
use super::grid_frame::GridPlacementLayout;
use super::{admit_mesh_range, missing, sampled, unsupported, PlacementResult};
use crate::math::tol;
use crate::profiles::ProfileProcessor;
use crate::{Point2, Point3, TessellationQuality, Vector2, Vector3};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcSchema, IfcType, Logical};
use nalgebra::Matrix4;

/// The grid-local frame of an `IfcGridPlacement`: the grid-axis intersection
/// of `PlacementLocation`, oriented by the optional `PlacementRefDirection`.
/// Malformed structure or parallel axes refuse the placement (D30).
///
/// The placement's world is `grid frame * this`, where the grid frame is
///   • IFC4X1+: `PlacementRelTo` (the grid's own placement), composed like
///     IfcLocalPlacement's parent;
///   • IFC2X3/IFC4 (no `PlacementRelTo`): the `ObjectPlacement` of the
///     `IfcGrid` that owns the location's axes, since the axis curves are
///     given in that grid's object coordinate system.
/// See [`GridPlacementLayout`] for the per-schema attribute positions.
pub(super) fn local_frame(
    placement: &DecodedEntity,
    ctx: &GridCtx,
    decoder: &mut EntityDecoder,
) -> PlacementResult<Matrix4<f64>> {
    let location = ctx.location.as_ref()
        .ok_or_else(|| missing(decoder, placement.id, "PlacementLocation"))?;
    if location.ifc_type != IfcType::IfcVirtualGridIntersection {
        return Err(unsupported(decoder, location.id, location.ifc_type.clone()));
    }
    try_resolve_grid_intersection(placement, location, &ctx.layout, decoder)
}

/// Decode `IfcGridPlacement.PlacementLocation` (an
/// `IfcVirtualGridIntersection`) into a grid-local transform: locate the
/// grid-axis intersection point and orient it by the optional
/// `PlacementRefDirection`. Malformed structure or parallel axes refuse the
/// placement; only a missing or readable-degenerate direction stays axis-aligned.
fn try_resolve_grid_intersection(
    placement: &DecodedEntity,
    location: &DecodedEntity,
    layout: &GridPlacementLayout,
    decoder: &mut EntityDecoder,
) -> PlacementResult<Matrix4<f64>> {
    let GridPoint { at: p, tangent } = grid_intersection_point(location, decoder)?
        .ok_or_else(|| missing(decoder, placement.id, "a resolvable grid intersection"))?;

    admit_mesh_range([p.x, p.y, p.z], location.id, decoder)?;

    // Orientation from PlacementRefDirection:
    //   • IfcDirection              → its XY is local +X directly.
    //   • IfcVirtualGridIntersection → local +X points from this location
    //                                  to that second intersection.
    //   • null / readable zero       → the tangent of a first axis that bends
    //                                  (#15595), else axis-aligned (inherit
    //                                  grid orientation).
    let ref_direction = grid_ref_direction_vector(placement, layout.ref_direction, &p, decoder)?;
    let mut m = match ref_direction.or(tangent) {
        Some(x_dir) => orient_x_in_plane(x_dir),
        None => Matrix4::identity(),
    };
    m[(0, 3)] = p.x;
    m[(1, 3)] = p.y;
    m[(2, 3)] = p.z; // grid axes are planar (z = 0); elevation via offset
    Ok(m)
}

/// A resolved `IfcVirtualGridIntersection`, grid-local.
struct GridPoint {
    at: Point3<f64>,
    /// The direction of the first axis at `at`, only when that axis bends: a
    /// straight one keeps the grid's own orientation.
    tangent: Option<Vector2<f64>>,
}

/// Resolve an `IfcVirtualGridIntersection` to a grid-local point: intersect
/// its two `IfcGridAxis` curves in the grid plane, shift by the optional
/// per-axis lateral `OffsetDistances` (measured along each axis' own sense,
/// see `grid_axis_path`), and lift by the optional elevation (third offset to
/// z). `None` when the axes are missing or parallel, or when an axis that bends
/// crosses the other one more than once.
fn grid_intersection_point(
    intersection: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> PlacementResult<Option<GridPoint>> {
    // IntersectingAxes (attr 0) — a set of exactly two IfcGridAxis.
    let Some(axes_attr) = intersection.attr(slot::IfcVirtualGridIntersection::INTERSECTING_AXES) else {
        return Ok(None);
    };
    let axes = decoder.resolve_ref_list(axes_attr)?;
    if axes.len() != 2 || axes.iter().any(|axis| axis.ifc_type != IfcType::IfcGridAxis) {
        return Ok(None);
    }
    let Some(a) = grid_axis_path(&axes[0], decoder)? else { return Ok(None) };
    let Some(b) = grid_axis_path(&axes[1], decoder)? else { return Ok(None) };

    // OffsetDistances (attr 1, optional) — [from axis 1, from axis 2,
    // elevation]. The first two are perpendicular distances from each
    // axis (the point lies on a line parallel to the axis at that
    // distance); the third is a vertical offset.
    let Some([off_u, off_v, off_z]) = grid_offsets(intersection) else { return Ok(None) };

    let (a0, a_dir, b0, b_dir) = match (a, b) {
        (AxisPath::Straight { start: a0, dir: a_dir, .. }, AxisPath::Straight { start: b0, dir: b_dir, .. }) => {
            (a0, a_dir, b0, b_dir)
        }
        (a, b) => {
            let bends = matches!(a, AxisPath::Bent(_));
            let courses = a.into_course(off_u).zip(b.into_course(off_v));
            return Ok(courses
                .and_then(|(a, b)| crossing(&a, &b))
                .map(|c| GridPoint {
                    at: Point3::new(c.point.x, c.point.y, off_z),
                    tangent: bends.then_some(c.tangent),
                })
                .filter(|p| p.at.coords.iter().all(|c| c.is_finite())));
        }
    };

    // Shift each axis line parallel to itself toward its left normal by the
    // corresponding offset, then intersect the offset lines.
    let n_a = left_normal(a_dir);
    let n_b = left_normal(b_dir);
    let pa = Point2::new(a0.x + n_a.x * off_u, a0.y + n_a.y * off_u);
    let pb = Point2::new(b0.x + n_b.x * off_v, b0.y + n_b.y * off_v);
    // A point the arithmetic cannot represent (finite inputs whose offset
    // line or intersection overflows) is no intersection, never a NaN frame.
    Ok(line_intersection_2d(pa, a_dir, pb, b_dir)
        .map(|p| GridPoint { at: Point3::new(p.x, p.y, off_z), tangent: None })
        .filter(|p| p.at.coords.iter().all(|c| c.is_finite())))
}

/// Existing zero defaults apply only to missing offsets, never unreadable ones.
fn grid_offsets(intersection: &DecodedEntity) -> Option<[f64; 3]> {
    let offsets = match intersection.attr(slot::IfcVirtualGridIntersection::OFFSET_DISTANCES) {
        None | Some(AttributeValue::Null | AttributeValue::Derived) => return Some([0.0; 3]),
        Some(AttributeValue::List(items)) => items,
        Some(_) => return None,
    };
    let values = match offsets.as_slice() {
        [x, y] => [x.as_float()?, y.as_float()?, 0.0],
        [x, y, z] => [x.as_float()?, y.as_float()?, z.as_float()?],
        _ => return None,
    };
    values.iter().all(|v| v.is_finite()).then_some(values)
}

/// An `IfcGridAxis` in the grid plane, running in its own sense.
enum AxisPath {
    /// The line through `start`, the first point of the curve, along `dir`.
    /// `reversed` when the axis runs against its curve, so ends at `start`.
    Straight { start: Point2<f64>, dir: Vector2<f64>, reversed: bool },
    Bent(Course),
}

impl AxisPath {
    /// The axis as pieces, moved `by` to its left.
    fn into_course(self, by: f64) -> Option<Course> {
        match self {
            Self::Bent(course) => course,
            Self::Straight { start, dir, reversed: false } => Course::new([start, start + dir])?,
            Self::Straight { start, dir, reversed: true } => Course::new([start - dir, start])?,
        }
        .offset(by)
    }
}

/// Read an `IfcGridAxis` in the grid plane: resolve its `AxisCurve` (attr 1)
/// to points. Points on one line give the line through the first and last;
/// any other curve keeps all of them (#15595). `None` when the curve can't be
/// sampled to ≥ 2 distinct points.
fn grid_axis_path(
    axis: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> PlacementResult<Option<AxisPath>> {
    let Some(curve) = decoder.resolve_optional(axis, slot::IfcGridAxis::AXIS_CURVE.index())? else {
        return Ok(None);
    };
    let processor = ProfileProcessor::new(IfcSchema::new());
    // The level the axis is drawn at (`grid_axis`): only arcs depend on it.
    let Some(pts) = sampled(processor.get_curve_points(&curve, decoder, TessellationQuality::Highest))? else {
        return Ok(None);
    };
    if pts.len() < 2 {
        return Ok(None);
    }
    let start = &pts[0];
    let end = &pts[pts.len() - 1];
    let mut dir = Vector2::new(end.x - start.x, end.y - start.y);
    // `IfcGridAxis.SameSense = .F.`: the axis runs against its curve, so its
    // direction (and the left normal the offsets are measured along) is the
    // reverse. The line itself, hence the intersection, is unchanged. Mirrors
    // `readGridAxisEnds` in packages/create/src/in-store/extract-grids.ts,
    // which swaps the ends for `.F.` only (`.U.`/absent keep curve order).
    let reversed = axis.get_logical(slot::IfcGridAxis::SAME_SENSE.index()) == Some(Logical::False);
    // A closed curve has no chord at all, but it does have a course.
    if pts.len() > 2 && (dir.norm() < tol::LENGTH_ZERO_EPS || !is_straight(&pts, dir)) {
        let plan = pts.iter().map(|p| Point2::new(p.x, p.y));
        let course = if reversed { Course::new(plan.rev()) } else { Course::new(plan) };
        return Ok(course.map(AxisPath::Bent));
    }
    // A chord that overflows `f64` has no direction to offset along. A chord
    // whose squared norm overflows (`norm() == inf`) is kept as authored: the
    // parallel decision is taken on it, and only the normal and intersection
    // arithmetic use its rescaled copy (`unoverflowed`).
    if !(dir.x.is_finite() && dir.y.is_finite()) || dir.norm() < tol::LENGTH_ZERO_EPS {
        return Ok(None);
    }
    if reversed {
        dir = -dir;
    }
    Ok(Some(AxisPath::Straight { start: Point2::new(start.x, start.y), dir, reversed }))
}

/// Resolve the optional `PlacementRefDirection` into a 2D local +X
/// direction in the grid plane, covering both members of
/// `IfcGridPlacementDirectionSelect` (and IFC2X3's intersection-only type):
///   • `IfcDirection`              → its XY components.
///   • `IfcVirtualGridIntersection` → the vector from `origin` (the
///     placement location) to that second intersection point.
/// Missing and readable-degenerate directions keep the inherited orientation;
/// present unreadable directions refuse instead of fabricating identity (#7877).
fn grid_ref_direction_vector(
    placement: &DecodedEntity,
    direction_slot: Option<usize>,
    origin: &Point3<f64>,
    decoder: &mut EntityDecoder,
) -> PlacementResult<Option<Vector2<f64>>> {
    let Some(direction_slot) = direction_slot else { return Ok(None) };
    let Some(entity) = decoder.resolve_optional(placement, direction_slot)? else { return Ok(None) };
    let x = match entity.ifc_type {
        IfcType::IfcDirection => {
            let d = decoder.direction3(entity.id)?;
            Vector2::new(d[0], d[1])
        }
        IfcType::IfcVirtualGridIntersection => {
            let q = grid_intersection_point(&entity, decoder)?
                .ok_or_else(|| missing(decoder, entity.id, "a resolvable grid intersection"))?
                .at;
            Vector2::new(q.x - origin.x, q.y - origin.y)
        }
        _ => return Err(unsupported(decoder, entity.id, entity.ifc_type)),
    };
    if !(x.x.is_finite() && x.y.is_finite()) {
        return Err(missing(decoder, entity.id, "a finite PlacementRefDirection"));
    }
    let norm = x.norm();
    if norm.is_infinite() {
        // Finite direction ratios can overflow the squared norm. Rescale only
        // this case, preserving ordinary frames while making normalization safe.
        return Ok(Some(x / x.x.abs().max(x.y.abs())));
    }
    Ok((norm >= 1e-9).then_some(x))
}

/// Build a rotation matrix whose local +X follows the given in-plane
/// direction and +Z is world up (+Y = Z × X). Translation is left at the
/// origin for the caller to fill in. The input must be non-degenerate
/// (callers guarantee a non-zero vector).
fn orient_x_in_plane(x_dir: Vector2<f64>) -> Matrix4<f64> {
    let z = Vector3::new(0.0, 0.0, 1.0);
    let x = Vector3::new(x_dir.x, x_dir.y, 0.0).normalize();
    let y = z.cross(&x).normalize();
    let mut m = Matrix4::<f64>::identity();
    m.fixed_view_mut::<3, 1>(0, 0).copy_from(&x);
    m.fixed_view_mut::<3, 1>(0, 1).copy_from(&y);
    m.fixed_view_mut::<3, 1>(0, 2).copy_from(&z);
    m
}

/// Left-hand (+90°) unit normal of a 2D direction, or zero when the input is
/// degenerate. Used to shift a grid axis parallel to itself by an offset.
fn left_normal(dir: Vector2<f64>) -> Vector2<f64> {
    let dir = unoverflowed(dir);
    let n = Vector2::new(-dir.y, dir.x);
    let len = n.norm();
    if len < 1e-9 {
        Vector2::new(0.0, 0.0)
    } else {
        n / len
    }
}

/// `dir` itself, bit for bit, when its squared norm is finite; otherwise
/// `dir` divided by its largest component. Finite components from about 1e154
/// up overflow `|dir|`, and `dir / |dir|` is then zero (an offset silently
/// dropped) or NaN; the rescaled vector has the same direction.
fn unoverflowed(dir: Vector2<f64>) -> Vector2<f64> {
    if dir.norm().is_finite() {
        dir
    } else {
        dir / dir.x.abs().max(dir.y.abs())
    }
}

/// Intersect two lines given as point + direction in 2D. Returns `None` when
/// the directions are parallel (no unique intersection).
///
/// Ordinary chords go through `line_intersection_dir` unchanged. When a chord's
/// squared norm overflows, parallelism is still decided on the AUTHORED chords
/// (rescaling first would shrink a long axis's cross product under the cutoff
/// and refuse a well-conditioned intersection), and only the arithmetic uses
/// the rescaled ones; the caller refuses a non-finite result.
fn line_intersection_2d(
    p1: Point2<f64>,
    d1: Vector2<f64>,
    p2: Point2<f64>,
    d2: Vector2<f64>,
) -> Option<Point2<f64>> {
    let (s1, s2) = (unoverflowed(d1), unoverflowed(d2));
    if s1 == d1 && s2 == d2 {
        return crate::math::geom2d::line_intersection_dir([p1.x, p1.y], [d1.x, d1.y], [p2.x, p2.y], [d2.x, d2.y])
            .map(|p| Point2::new(p[0], p[1]));
    }
    if (d1.x * d2.y - d1.y * d2.x).abs() < crate::math::geom2d::PARALLEL_EPS {
        return None;
    }
    let denom = s1.x * s2.y - s1.y * s2.x;
    let t = ((p2.x - p1.x) * s2.y - (p2.y - p1.y) * s2.x) / denom;
    Some(Point2::new(p1.x + t * s1.x, p1.y + t * s1.y))
}

