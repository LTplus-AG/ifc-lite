// SPDX-License-Identifier: MPL-2.0
//! Whether two plane faces of one shell cover the same place.
//!
//! No valid solid has such faces. Exporters write them by giving each opening
//! of a plane face its own filled face instead of a hole (#14983).
use super::bounds::inside_2d;
use super::plan::FaceGeometry;
use super::{analytic_plan::PlanarPlan, FacePlan};
use crate::math::tol;
use crate::TessellationQuality;
use nalgebra::{Point2, Vector3};

type Ring = Vec<Point2<f64>>;

/// One filled region, its plane's normal and its reach.
struct Region<'a> {
    plan: &'a PlanarPlan,
    normal: Vector3<f64>,
    size: f64,
}

/// `ring` seen along axis `drop`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn flatten(ring: &[crate::Point3<f64>], drop: usize) -> Ring {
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

/// Inside the outer ring and in no hole.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn covers(rings: &[Ring], p: &Point2<f64>) -> bool {
    inside_2d(p, &rings[0]) && !rings[1..].iter().any(|hole| inside_2d(p, hole))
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
    for w in plan.outer.windows(2) {
        let (a, b) = (w[0] - first, w[1] - first);
        normal += a.cross(&b);
        size = size.max(b.norm());
    }
    let normal = normal.try_normalize(0.0)?;
    size.is_finite().then_some(Region { plan, normal, size })
}

impl Region<'_> {
    /// Whether the two regions lie in one plane and cover a common point.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn overlaps(&self, other: &Self) -> bool {
        // A small face's own plane is the less exact one.
        if other.size > self.size {
            return other.overlaps(self);
        }
        let flat = self.size * tol::ANALYTIC_RIM_REL;
        let in_plane = |p: &crate::Point3<f64>| (p - self.plan.outer[0]).dot(&self.normal).abs() <= flat;
        if !other.plan.outer.iter().all(in_plane) {
            return false;
        }
        let drop = self.normal.iamax();
        let (a, b) = (rings(self.plan, drop), rings(other.plan, drop));
        inner_point(&b).is_some_and(|p| covers(&a, &p)) || inner_point(&a).is_some_and(|p| covers(&b, &p))
    }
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
    regions
        .iter()
        .enumerate()
        .any(|(i, a)| regions[i + 1..].iter().any(|b| a.overlaps(b)))
}

/// Step the round faces of a shell evenly if two of its plane faces cover the
/// same place. Closed at its round seams, such a shell would have those two
/// turned against each other. Whether it was one.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn keep_even_steps(shell: &mut [&mut FacePlan], quality: TessellationQuality) -> bool {
    if !shell.iter().any(|face| face.is_round()) || !plane_faces_overlap(shell) {
        return false;
    }
    for face in shell {
        face.step_evenly(quality);
    }
    true
}

#[cfg(test)]
#[path = "overlap_tests.rs"]
mod tests;
