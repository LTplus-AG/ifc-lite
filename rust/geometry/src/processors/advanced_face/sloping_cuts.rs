// SPDX-License-Identifier: MPL-2.0
//! Round faces that end at sloping edges, as at the mitre of two tubes.
//!
//! The grid of a cylindrical face ends level, at the lowest and at the highest point of
//! its loop. The face beside a sloping edge has the points of that edge, and a slit
//! stays between the two (#14983). A solid of this kind that came out open is built once
//! more (`advanced_plan/second_try.rs`): its round faces then take the points that
//! their edges give them. Here is which solids that is for, and how a face does it.
use super::analytic_plan::strip::stitch_open_strip;
use super::analytic_plan::{CylinderPlan, PlanarPlan};
use super::angular::{full_turn_angle, wrap, RimSteps};
use super::edge_loop::BoundaryLoop;
use super::plan::FaceGeometry;
use super::refs::{follow, type_of};
use super::FacePlan;
use crate::math::{tol, v2::point_segment_distance};
use crate::Point3;
use ifc_lite_core::{slot, EntityDecoder, IfcType};
use std::cell::Cell;

/// Most faces of a shell that is built once more; the largest in the files of #14983
/// has 23.
const MAX_FACES: usize = 64;

/// Most faces, loops and uses of edges in it together; there at most 153. A use of a
/// line, a circle or a spline gives at most 512 points (`bspline_budget`), so a second
/// try has at most 131,072.
const MAX_REFERENCES: usize = 256;

/// Most points that its faces have at first; there at most 1,568, at the finest level. Ten
/// times as many leave room, and are at most 0.6 MB of corners and triangles.
const MAX_POINTS: usize = 16_384;

thread_local! {
    static FOLLOW: Cell<bool> = const { Cell::new(false) };
}

/// Ends the second try, also when it unwinds.
struct Restore(bool);

impl Drop for Restore {
    fn drop(&mut self) {
        FOLLOW.set(self.0);
    }
}

/// Lower faces that take the points of their own edges where they can.
pub(in crate::processors) fn with_edge_points<T>(lower: impl FnOnce() -> T) -> T {
    let _restore = Restore(FOLLOW.replace(true));
    lower()
}

/// The even steps that a spline edge starts from. They are now the steps of a round
/// face as well and half as many again, or the edge would be further off its curve than
/// such a face was off its cylinder.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn seeds(steps: usize) -> usize {
    if FOLLOW.get() { steps * 3 / 2 } else { steps }
}

/// The points of the face's loops as its edges give them, if it is to take them.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn following(loops: &[BoundaryLoop]) -> Option<Vec<Point3<f64>>> {
    FOLLOW.get().then(|| loops.iter().flatten().map(|p| p.point).collect())
}

/// The bottom and the top rim of a round face as its edges give them.
#[derive(Debug, Clone)]
pub(super) struct EdgeRims {
    pub(super) points: [Vec<Point3<f64>>; 2],
    /// How far the farthest of them is beside the cylinder.
    beside: f64,
}

/// How much further off its cylinder a round face may come out than it was, if its own
/// points are `beside` it and `step` is the step of the stored numbers. All in units of
/// `unit` metres.
pub(in crate::processors) fn may_grow(beside: f64, step: f64, unit: f64) -> f64 {
    (beside + step).min(tol::CYLINDER_GROWTH_M / unit)
}

impl CylinderPlan {
    /// How far corners are off the cylinder to either side, and sides inwards.
    fn off(&self, positions: &[f32], indices: &[u32]) -> f64 {
        let Some(inverse) = self.axis_transform.try_inverse() else { return f64::NAN };
        let at = |v: u32| {
            let [x, y, z] = [0, 1, 2].map(|k| f64::from(positions[3 * v as usize + k]));
            let p = inverse.transform_point(&Point3::new(x + self.rtc.0, y + self.rtc.1, z + self.rtc.2));
            [p.x, p.y]
        };
        let sides = indices.as_chunks::<3>().0.iter().flat_map(|&[a, b, c]| [(a, b), (b, c), (c, a)]);
        sides.fold(0.0, |off: f64, (from, to)| {
            let (from, to) = (at(from), at(to));
            off.max(from[0].hypot(from[1]) - self.radius).max(self.radius - point_segment_distance([0.0; 2], from, to))
        })
    }
}

impl FacePlan {
    /// The points of a face on a plane or a cylinder. Any other has too many.
    pub(in crate::processors) fn points(&self) -> usize {
        let flat = |plan: &PlanarPlan| plan.outer.len() + plan.hole_points.iter().map(Vec::len).sum::<usize>();
        match &self.geometry {
            FaceGeometry::Empty | FaceGeometry::Opening => 0,
            FaceGeometry::Planar(plan) => flat(plan),
            FaceGeometry::PlanarRegions(plans) => plans.iter().map(flat).sum(),
            FaceGeometry::Cylinder(plan) => plan.checked_counts().map_or(usize::MAX, |(floats, _)| floats / 3),
            _ => usize::MAX,
        }
    }

    /// How far the triangles of a round face, as they are stored, are off its cylinder.
    /// `None` for any other face.
    pub(in crate::processors) fn off_cylinder(&self, positions: &[f32], indices: &[u32]) -> Option<f64> {
        match &self.geometry {
            FaceGeometry::Cylinder(plan) => Some(plan.off(positions, indices)),
            _ => None,
        }
    }

    /// A round face with level rims although one of its edges slopes.
    pub(in crate::processors) fn is_level_at_slope(&self) -> bool {
        matches!(&self.geometry, FaceGeometry::Cylinder(c) if c.level_at_slope)
    }

    /// How far its own points are beside the cylinder, for a round face that took the
    /// points of its edges.
    pub(in crate::processors) fn beside_cylinder(&self) -> Option<f64> {
        match &self.geometry {
            FaceGeometry::Cylinder(plan) => plan.edge_rims.as_ref().map(|own| own.beside),
            _ => None,
        }
    }
}

/// Whether a shell, each of its faces with its plan, is of the kind that is built once
/// more: every face lies on a plane or a cylinder, and every edge on a line, a circle or
/// a spline. A round face with a sloping edge looks outwards and has one loop of two
/// straight edges and two others, at least one of them a spline. Faces, points and edges
/// are counted before one of them is followed or copied.
///
/// A plane face has no spline, as more steps of it need not be nearer to the curve, and
/// a circle of it is an edge of a round face as well. So the sides along its circles are
/// measured there, and all its other edges stay as they are.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn fits(shell: &[(u32, &FacePlan)], decoder: &mut EntityDecoder) -> bool {
    is_small(shell) && read(shell, decoder).is_some()
}

pub(in crate::processors) fn is_small(shell: &[(u32, &FacePlan)]) -> bool {
    shell.len() <= MAX_FACES && shell.iter().fold(0, |sum: usize, (_, plan)| sum.saturating_add(plan.points())) <= MAX_POINTS
}

fn read(shell: &[(u32, &FacePlan)], decoder: &mut EntityDecoder) -> Option<()> {
    let mut left = MAX_REFERENCES.checked_sub(shell.len())?;
    let (mut circles, mut round) = (Vec::new(), Vec::new());
    for &(id, plan) in shell {
        let surface = follow(id, slot::IfcFaceSurface::FACE_SURFACE.index(), decoder)?;
        let surface = type_of(surface, decoder)?;
        let bounds = decoder.get_entity_ref_list_fast(id)?;
        let (flat, slopes) = (surface == IfcType::IfcPlane, plan.is_level_at_slope());
        if !(flat || surface == IfcType::IfcCylindricalSurface) || slopes && (plan.reverse || bounds.len() != 1) {
            return None;
        }
        for bound in bounds {
            left = left.checked_sub(1)?;
            let edges = follow(bound, slot::IfcFaceBound::BOUND.index(), decoder)?;
            if type_of(edges, decoder)? != IfcType::IfcEdgeLoop {
                return None;
            }
            let edges = decoder.get_entity_ref_list_fast(edges)?;
            left = left.checked_sub(edges.len())?;
            let (mut straight, mut splines) = (0, 0);
            for &edge in &edges {
                let edge = follow(edge, slot::IfcOrientedEdge::EDGE_ELEMENT.index(), decoder)?;
                let curve = follow(edge, slot::IfcEdgeCurve::EDGE_GEOMETRY.index(), decoder)?;
                let mut kind = type_of(curve, decoder)?;
                if kind == IfcType::IfcTrimmedCurve {
                    kind = type_of(follow(curve, slot::IfcTrimmedCurve::BASIS_CURVE.index(), decoder)?, decoder)?;
                }
                match kind {
                    IfcType::IfcLine => straight += 1,
                    IfcType::IfcBSplineCurveWithKnots | IfcType::IfcRationalBSplineCurveWithKnots if !flat => splines += 1,
                    IfcType::IfcCircle if flat => circles.push(edge),
                    IfcType::IfcCircle => round.push(edge),
                    _ => return None,
                }
            }
            if slopes && (edges.len() != 4 || straight != 2 || splines == 0) {
                return None;
            }
        }
    }
    circles.iter().all(|edge| round.contains(edge)).then_some(())
}

/// A ring point on the unrolled cylinder: how far round from the start of the span, and
/// its height.
type Place = (f64, f64);

/// The places of a rim, and which points of the ring they are.
type Way = (Vec<Place>, Vec<usize>);

/// Give the rims of a face the points of its edges: `authored`, the ring as the file has
/// it. `loops` are the same points in the cylinder's own frame, in units of `unit`
/// metres. `None` leaves the rims as they are, for a face that is not two straight edges
/// along the axis with one way out and one back, or whose points are not at the cylinder.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn take(loops: &[BoundaryLoop], authored: &[Point3<f64>], rims: &mut RimSteps, radius: f64, unit: f64) -> Option<EdgeRims> {
    let [ring] = loops else { return None };
    let (&(_, start), &(span, _)) = (rims.first.first()?, rims.first.last()?);
    let off = ring.iter().map(|p| (p.point.x.hypot(p.point.y) - radius).abs()).fold(0.0, f64::max);
    if rims.full_turn || off * unit > tol::EDGE_OFF_CYLINDER_M {
        return None;
    }
    // Only a straight edge has no step along a curve. It starts at the last point of
    // one way and ends at the first of the other.
    let n = ring.len();
    let mut straight = (0..n).filter(|&k| !ring[k].follows_curve);
    let (one, other) = (straight.next()?, straight.next()?);
    if straight.next().is_some() {
        return None;
    }
    let way = |from: usize, to: usize| -> Option<Way> {
        let place = |k: usize| {
            let p = &ring[k].point;
            // A point on the first straight edge may lie a hair before the start.
            (wrap(full_turn_angle(p.y, p.x) - start + tol::ANGLE_EPS) - tol::ANGLE_EPS, p.z)
        };
        let mut points: Vec<usize> = (from..=to).map(|k| k % n).collect();
        if place(*points.first()?).0 > place(*points.last()?).0 {
            points.reverse();
        }
        let mut places: Vec<Place> = points.iter().map(|&k| place(k)).collect();
        let last = places.len() - 1;
        if places[0].0 > tol::ANGLE_EPS || places[last].0 < span - tol::ANGLE_EPS {
            return None;
        }
        (places[0].0, places[last].0) = (0.0, span);
        Some((places, points))
    };
    let (mut lower, mut upper) = (way(one + 1, other)?, way(other + 1, one + n)?);
    if lower.0[0].1 > upper.0[0].1 {
        std::mem::swap(&mut lower, &mut upper);
    }
    if !is_strip(&lower, &upper) {
        return None;
    }
    for (rim, places) in [(&mut rims.first, lower.0), (&mut rims.second, upper.0)] {
        *rim = places.into_iter().map(|(along, _)| (along, wrap(start + along))).collect();
    }
    let mut points = [Vec::new(), Vec::new()];
    for (rim, way) in points.iter_mut().zip([&lower.1, &upper.1]) {
        rim.extend(way.iter().map(|&k| authored[k]));
    }
    Some(EdgeRims { points, beside: off })
}

/// Whether every triangle between two rims faces outwards on the unrolled cylinder. None
/// does if a rim turns back or the two cross.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn is_strip(lower: &Way, upper: &Way) -> bool {
    let mut indices = Vec::new();
    stitch_open_strip((0, &lower.0), (lower.0.len() as u32, &upper.0), (0, 0), (0, 0), &mut indices);
    let at = |v: u32| lower.0.get(v as usize).copied().unwrap_or_else(|| upper.0[v as usize - lower.0.len()]);
    indices.as_chunks::<3>().0.iter().all(|t| {
        let [a, b, c] = t.map(at);
        (b.0 - a.0) * (c.1 - a.1) - (c.0 - a.0) * (b.1 - a.1) > 0.0
    })
}

#[cfg(test)]
#[path = "sloping_cuts_tests.rs"]
mod tests;
