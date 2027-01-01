// SPDX-License-Identifier: MPL-2.0
//! Whether two plane faces of one shell cover the same place.
//!
//! No valid solid has such faces. Exporters write them by giving each opening
//! of a plane face its own filled face instead of a hole (#14983).
use super::bounds::inside_2d;
use super::plan::FaceGeometry;
use super::{analytic_plan::PlanarPlan, FacePlan};
use crate::math::tol;
use crate::{Point3, TessellationQuality};
use nalgebra::{Point2, Vector3};

type Ring = Vec<Point2<f64>>;

/// Work one shell may take: a unit per pair of faces whose spans meet along
/// the sweep, and one per corner of a pair looked at closely.
const MAX_WORK: usize = 1 << 24;

/// One filled region with what every comparison needs, worked out once.
struct Region<'a> {
    outer: &'a [Point3<f64>],
    /// The outer ring, then the holes, seen along axis `drop`.
    rings: Vec<Ring>,
    drop: usize,
    normal: Vector3<f64>,
    size: f64,
    low: Point3<f64>,
    high: Point3<f64>,
    corners: usize,
    /// A point of the plane well inside the region.
    inner: Option<Point3<f64>>,
}

/// `ring` seen along axis `drop`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn flatten(ring: &[Point3<f64>], drop: usize) -> Ring {
    let (u, v) = ((drop + 1) % 3, (drop + 2) % 3);
    let mut flat = Vec::with_capacity(ring.len());
    for p in ring {
        flat.push(Point2::new(p[u], p[v]));
    }
    flat
}

/// The outer ring, then the holes.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn rings(plan: &PlanarPlan, drop: usize) -> Vec<Ring> {
    let mut all = vec![flatten(&plan.outer, drop)];
    for hole in &plan.hole_points {
        all.push(flatten(hole, drop));
    }
    all
}

/// The middle of the widest stretch that a line half way between two of the
/// region's levels runs inside it. The widest gap between levels is taken, so
/// the point stays clear of the edges.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn inner_point(rings: &[Ring]) -> Option<Point2<f64>> {
    let mut levels: Vec<f64> = rings[0].iter().map(|p| p.y).collect();
    crate::float_order::sort_nan_last(&mut levels);
    let mut widest = (0.0, 0.0);
    for w in levels.windows(2) {
        if w[1] - w[0] > widest.0 {
            widest = (w[1] - w[0], 0.5 * (w[0] + w[1]));
        }
    }
    let y = widest.1;
    let mut crossings = Vec::new();
    for ring in rings {
        for (i, a) in ring.iter().enumerate() {
            let b = &ring[(i + 1) % ring.len()];
            if (a.y > y) != (b.y > y) {
                crossings.push(a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x));
            }
        }
    }
    crate::float_order::sort_nan_last(&mut crossings);
    let mut best = (0.0, None);
    for pair in crossings.chunks_exact(2) {
        if pair[1] - pair[0] > best.0 {
            best = (pair[1] - pair[0], Some(Point2::new(0.5 * (pair[0] + pair[1]), y)));
        }
    }
    best.1
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn region(plan: &PlanarPlan) -> Option<Region<'_>> {
    let first = plan.outer.first()?;
    let (mut normal, mut size) = (Vector3::zeros(), 0.0_f64);
    let (mut low, mut high) = (*first, *first);
    for w in plan.outer.windows(2) {
        let (a, b) = (w[0] - first, w[1] - first);
        normal += a.cross(&b);
        size = size.max(b.norm());
        low = low.inf(&w[1]);
        high = high.sup(&w[1]);
    }
    let normal = normal.try_normalize(0.0).filter(|_| size.is_finite())?;
    let drop = normal.iamax();
    let rings = rings(plan, drop);
    let inner = inner_point(&rings).map(|flat| {
        let (u, v) = ((drop + 1) % 3, (drop + 2) % 3);
        let mut p = *first;
        (p[u], p[v]) = (flat.x, flat.y);
        p[drop] -= (p - first).dot(&normal) / normal[drop];
        p
    });
    let corners = rings.iter().map(Vec::len).sum();
    Some(Region { outer: &plan.outer, rings, drop, normal, size, low, high, corners, inner })
}

impl Region<'_> {
    /// Whether a point of the plane is inside the outer ring and in no hole.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn covers(&self, p: &Point3<f64>) -> bool {
        let p = Point2::new(p[(self.drop + 1) % 3], p[(self.drop + 2) % 3]);
        inside_2d(&p, &self.rings[0]) && !self.rings[1..].iter().any(|hole| inside_2d(&p, hole))
    }

    /// Whether the boxes round the two regions meet and their planes are parallel.
    fn may_overlap(&self, other: &Self, slack: f64) -> bool {
        (0..3).all(|k| self.low[k] <= other.high[k] + slack && other.low[k] <= self.high[k] + slack)
            && self.normal.dot(&other.normal).abs() > 1.0 - tol::ORTHO_EPS
    }

    /// Whether the two regions lie in one plane and cover a common point.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn overlaps(&self, other: &Self) -> bool {
        // A small face's own plane is the less exact one.
        if other.size > self.size {
            return other.overlaps(self);
        }
        let flat = self.size * tol::ANALYTIC_RIM_REL;
        let in_plane = |p: &Point3<f64>| (p - self.outer[0]).dot(&self.normal).abs() <= flat;
        other.outer.iter().all(in_plane)
            && (other.inner.is_some_and(|p| self.covers(&p)) || self.inner.is_some_and(|p| other.covers(&p)))
    }
}

/// Whether two of the regions overlap. A shell that takes more than `room` to
/// tell counts as one that has such faces, so it is left as it is.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn any_overlap(regions: &mut [Region<'_>], mut room: usize) -> bool {
    let Some(first) = regions.first() else {
        return false;
    };
    let (mut low, mut high, mut slack) = (first.low, first.high, 0.0_f64);
    for r in regions.iter() {
        (low, high) = (low.inf(&r.low), high.sup(&r.high));
        slack = slack.max(r.size * tol::ANALYTIC_RIM_REL);
    }
    // Sweep along the longest side, so that few spans meet.
    let axis = (high - low).iamax();
    crate::math::stable_sort_by(regions, |a, b| a.low[axis].total_cmp(&b.low[axis]));
    for (i, a) in regions.iter().enumerate() {
        for b in regions[i + 1..].iter().take_while(|b| b.low[axis] <= a.high[axis] + slack) {
            let close = a.may_overlap(b, slack);
            let work = 1 + if close { a.corners + b.corners } else { 0 };
            let Some(left) = room.checked_sub(work) else {
                return true;
            };
            room = left;
            if close && a.overlaps(b) {
                return true;
            }
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn plane_faces_overlap(shell: &[&mut FacePlan]) -> bool {
    let mut regions = Vec::new();
    for face in shell {
        match &face.geometry {
            FaceGeometry::Planar(plan) => regions.extend(region(plan)),
            FaceGeometry::PlanarRegions(plans) => regions.extend(plans.iter().filter_map(region)),
            _ => {}
        }
    }
    any_overlap(&mut regions, MAX_WORK)
}

/// Whether a shell has round faces and they take the points of their edges.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn follows_edges(shell: &[&mut FacePlan]) -> bool {
    shell.iter().any(|face| face.geometry.is_round()) && !plane_faces_overlap(shell)
}

/// Step the round faces of a shell evenly if two of its plane faces cover the
/// same place. Closed at its round seams, such a shell would have those two
/// turned against each other. Whether it was one.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn keep_even_steps(shell: &mut [&mut FacePlan], quality: TessellationQuality) -> bool {
    if !shell.iter().any(|face| face.geometry.is_round()) || !plane_faces_overlap(shell) {
        return false;
    }
    for face in shell {
        face.geometry.step_evenly(quality);
    }
    true
}

#[cfg(test)]
#[path = "overlap_tests.rs"]
mod tests;
