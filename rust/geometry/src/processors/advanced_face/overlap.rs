// SPDX-License-Identifier: MPL-2.0
//! Whether two plane faces of one shell cover the same place.
//!
//! No valid solid has such faces. Exporters write them by giving each opening
//! of a plane face its own filled face instead of a hole (#14983).
use super::bounds::{edge_distance_2d, inside_2d};
use super::plan::FaceGeometry;
use super::shared_steps::ShellFace;
use crate::math::tol;
use crate::Point3;
use nalgebra::{Point2, Vector3};

type Ring = Vec<Point2<f64>>;

/// Work one shell may take: a unit per pair of faces whose spans meet along
/// the sweep, one per corner of a pair looked at closely, and one per corner
/// that an edge of the other face in the place both may share, or one of the
/// pieces it is cut into there, is held against.
const MAX_WORK: usize = 1 << 24;

/// How deep an edge has to run inside another face to count, as a part of its
/// length there. Two polygons of one circle with other corners cut this far
/// into each other at the steps of a round edge.
const SHALLOW: f64 = 0.125;

/// One filled region with what every comparison needs, worked out once.
struct Region<'a> {
    outer: &'a [Point3<f64>],
    holes: &'a [Vec<Point3<f64>>],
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
fn rings(outer: &[Point3<f64>], holes: &[Vec<Point3<f64>>], drop: usize) -> Vec<Ring> {
    let mut all = vec![flatten(outer, drop)];
    for hole in holes {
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
fn region<'a>(outer: &'a [Point3<f64>], holes: &'a [Vec<Point3<f64>>]) -> Option<Region<'a>> {
    let first = outer.first()?;
    let (mut normal, mut size) = (Vector3::zeros(), 0.0_f64);
    let (mut low, mut high) = (*first, *first);
    for w in outer.windows(2) {
        let (a, b) = (w[0] - first, w[1] - first);
        normal += a.cross(&b);
        size = size.max(b.norm());
        low = low.inf(&w[1]);
        high = high.sup(&w[1]);
    }
    let normal = normal.try_normalize(0.0).filter(|_| size.is_finite())?;
    let drop = normal.iamax();
    let rings = rings(outer, holes, drop);
    let inner = inner_point(&rings).map(|flat| {
        let (u, v) = ((drop + 1) % 3, (drop + 2) % 3);
        let mut p = *first;
        (p[u], p[v]) = (flat.x, flat.y);
        p[drop] -= (p - first).dot(&normal) / normal[drop];
        p
    });
    let corners = rings.iter().map(Vec::len).sum();
    Some(Region { outer, holes, rings, drop, normal, size, low, high, corners, inner })
}

impl Region<'_> {
    /// Whether a point of the plane is inside the outer ring and in no hole.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn covers(&self, p: &Point3<f64>) -> bool {
        self.covers_flat(&Point2::new(p[(self.drop + 1) % 3], p[(self.drop + 2) % 3]))
    }

    fn covers_flat(&self, p: &Point2<f64>) -> bool {
        inside_2d(p, &self.rings[0]) && !self.rings[1..].iter().any(|hole| inside_2d(p, hole))
    }

    /// Whether an edge of `other`, a region of the same plane, runs inside this
    /// one and further than `flat` from its edges. `None` once `room` is used up.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn is_entered_by(&self, other: &Self, flat: f64, room: &mut usize) -> Option<bool> {
        let (low, high) = (self.low.sup(&other.low), self.high.inf(&other.high));
        let (u, v) = ((self.drop + 1) % 3, (self.drop + 2) % 3);
        if high[u] - low[u] <= flat || high[v] - low[v] <= flat {
            return Some(false);
        }
        let mut cuts = Vec::new();
        for ring in rings(other.outer, other.holes, self.drop) {
            for (i, p) in ring.iter().enumerate() {
                let q = &ring[(i + 1) % ring.len()];
                let (from, to) = (p.inf(q), p.sup(q));
                if from.x > high[u] || to.x < low[u] || from.y > high[v] || to.y < low[v] {
                    continue;
                }
                *room = room.checked_sub(self.corners)?;
                // Between two places where it meets this region's edges, the
                // edge is all inside or all outside.
                let along = q - p;
                cuts.clear();
                cuts.extend([0.0, 1.0]);
                for own in &self.rings {
                    for (k, a) in own.iter().enumerate() {
                        let b = &own[(k + 1) % own.len()];
                        let (sa, sb) = (along.perp(&(a - p)), along.perp(&(b - p)));
                        if (sa > 0.0) != (sb > 0.0) || (sa < 0.0) != (sb < 0.0) {
                            let meet = a + (b - a) * (sa / (sa - sb));
                            let at = (meet - p).dot(&along) / along.norm_squared();
                            if at > 0.0 && at < 1.0 {
                                cuts.push(at);
                            }
                        }
                    }
                }
                crate::float_order::sort_nan_last(&mut cuts);
                for w in cuts.windows(2) {
                    *room = room.checked_sub(self.corners)?;
                    let middle = p + along * (0.5 * (w[0] + w[1]));
                    let clear = flat.max((w[1] - w[0]) * along.norm() * SHALLOW);
                    if self.covers_flat(&middle) && self.rings.iter().all(|own| edge_distance_2d(&middle, own) > clear) {
                        return Some(true);
                    }
                }
            }
        }
        Some(false)
    }

    /// Whether the boxes round the two regions meet and their planes are parallel.
    fn may_overlap(&self, other: &Self, slack: f64) -> bool {
        (0..3).all(|k| self.low[k] <= other.high[k] + slack && other.low[k] <= self.high[k] + slack)
            && self.normal.dot(&other.normal).abs() > 1.0 - tol::ORTHO_EPS
    }

    /// Whether the two regions lie in one plane and cover a common place.
    /// `None` once `room` is used up.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn overlaps(&self, other: &Self, room: &mut usize) -> Option<bool> {
        // A small face's own plane is the less exact one.
        if other.size > self.size {
            return other.overlaps(self, room);
        }
        let flat = self.size * tol::ANALYTIC_RIM_REL;
        let in_plane = |p: &Point3<f64>| (p - self.outer[0]).dot(&self.normal).abs() <= flat;
        if !other.outer.iter().all(in_plane) {
            return Some(false);
        }
        // Equal faces have no edge inside each other, but a common inner point.
        let inner = other.inner.is_some_and(|p| self.covers(&p)) || self.inner.is_some_and(|p| other.covers(&p));
        Some(inner || self.is_entered_by(other, flat, room)? || other.is_entered_by(self, flat, room)?)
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
    crate::math::stable_sort_by(regions, |a, b| crate::float_order::cmp_f64_nan_last(a.low[axis], b.low[axis]));
    for (i, a) in regions.iter().enumerate() {
        for b in regions[i + 1..].iter().take_while(|b| b.low[axis] <= a.high[axis] + slack) {
            let close = a.may_overlap(b, slack);
            let work = 1 + if close { a.corners + b.corners } else { 0 };
            let Some(left) = room.checked_sub(work) else {
                return true;
            };
            room = left;
            if close && a.overlaps(b, &mut room).unwrap_or(true) {
                return true;
            }
        }
    }
    false
}

/// Whether two plane faces of the shell cover the same place. Closed at its
/// round seams, such a shell would have those two turned against each other.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn plane_faces_overlap(shell: &[ShellFace<'_>]) -> bool {
    let mut regions = Vec::new();
    for face in shell {
        let plans = match face {
            ShellFace::Plain { outer, holes } => {
                regions.extend(region(outer, holes));
                continue;
            }
            ShellFace::Planned(face) => match &face.geometry {
                FaceGeometry::Planar(plan) => std::slice::from_ref(plan),
                FaceGeometry::PlanarRegions(plans) => plans,
                _ => continue,
            },
        };
        for plan in plans {
            regions.extend(region(&plan.outer, &plan.hole_points));
        }
    }
    any_overlap(&mut regions, MAX_WORK)
}

#[cfg(test)]
#[path = "overlap_tests.rs"]
mod tests;
