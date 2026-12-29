// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Give a ring vertex the position its corner had before the plane round-trip.
//!
//! Each plane bucket projects its triangles to 2D, merges them on the overlay's
//! integer grid and lifts the result back. Two faces that meet do that in their own
//! frames, so their shared corner came back a few 1e-9 apart and could round to two
//! different f32 values (#14824): a hairline between wide faces, and a needle between
//! them that no longer fits (see `needle_gaps`).
//!
//! Both faces started from one kernel corner, stored bit for bit alike in both. So a
//! ring vertex that is a source corner of its own bucket takes that corner's stored
//! position. Nothing is compared across faces: two corners that really differ stay two,
//! and two faces agree because they name the same source.
//!
//! The overlay moves a vertex in the plane by a few steps of its grid, and rounding
//! puts a corner off the plane by a few f32 steps of the coordinates that count along
//! the normal: how far the face lies out along itself does not matter. A corner farther
//! off stays on the plane as before: a bucket can hold slightly folded or remote
//! patches, which the merge flattens on purpose (#7292) or the remote-plane retry
//! separates (#7633).
//!
//! Corners can lie closer together than the overlay may move a vertex. So the match is
//! made once, for all ring vertices of the bucket: a vertex goes to the corner nearest
//! to it in the plane, and a corner takes only the vertex nearest to it. Two vertices
//! never end on one corner, and a tie moves nothing. Points the triangulation adds are
//! no ring vertices and stay on the plane.
//!
//! Every bucket of every cut pays for this, so nothing is sorted: a bucket has few ring
//! vertices and names each corner once per triangle, so each corner is looked up among
//! the ring vertices ([`Cells`]) and a repeat ends there. The positions are kept in
//! ring order, which is the order the triangulation returns them in.

use crate::math::tol::F32_HALF_ULP_REL;
use nalgebra::{Point2, Point3, Vector3};
use std::rc::Rc;

use super::{PlanBucket, PlanRegion};

/// How far the overlay may move a vertex in the plane, as a fraction of the bucket's
/// extent: 16 steps of its grid, which has at least `2^29` steps over that extent.
const IN_PLANE_OF_EXTENT: f64 = 1.0 / 33_554_432.0;

/// How many corners' rounding may add up in how far one is off its bucket's plane: its
/// own, and that of the three that fix the plane of a parallelogram with it.
const ROUNDED_CORNERS: f64 = 4.0;

/// f64 rounding of the plane and of the distance to it, relative to the largest
/// coordinate. Only counts where the f32 share above is zero, as at `z = 0`.
const F64_NOISE: f64 = 16.0 * f64::EPSILON;

/// Origin, u axis and v axis of one plane bucket.
pub(in crate::csg::consolidate) type Frame = (Point3<f64>, Vector3<f64>, Vector3<f64>);

/// A stored position and its place in the plane.
pub(in crate::csg::consolidate) type Corner = (Point3<f64>, Point2<f64>);

/// The corners of the triangles one plane bucket was made from.
pub(in crate::csg::consolidate) struct Source {
    frame: Frame,
    /// Repeats included.
    corners: Vec<Corner>,
    /// Least coordinates in the plane.
    low: Point2<f64>,
    in_plane: f64,
}

/// The corner nearest to one ring vertex so far.
#[derive(Clone, Copy)]
struct Claim {
    corner: Point3<f64>,
    /// Square of the distance in the plane.
    distance: f64,
    /// Another corner is equally near.
    tied: bool,
}

impl Source {
    pub(super) fn new(frame: Frame, corners: Vec<Corner>) -> Self {
        let (mut low, mut high) = (Point2::new(f64::MAX, f64::MAX), Point2::new(f64::MIN, f64::MIN));
        for (_, at) in &corners {
            for k in 0..2 {
                if at[k] < low[k] {
                    low[k] = at[k];
                }
                if at[k] > high[k] {
                    high[k] = at[k];
                }
            }
        }
        let in_plane = (high.x - low.x).max(high.y - low.y).max(0.0) * IN_PLANE_OF_EXTENT;
        Self { frame, corners, low, in_plane }
    }

    /// How far off the plane rounding can put a corner. It moves a corner along each axis
    /// by half a step of its coordinate there, and off the plane by the part of that along
    /// the normal.
    fn off_plane(&self, normal: Vector3<f64>) -> f64 {
        let mut largest = Vector3::zeros();
        for (corner, _) in &self.corners {
            for k in 0..3 {
                if corner[k].abs() > largest[k] {
                    largest[k] = corner[k].abs();
                }
            }
        }
        normal.abs().dot(&largest) * F32_HALF_ULP_REL * ROUNDED_CORNERS + largest.max() * F64_NOISE
    }

    /// Where each of `ring`, all ring vertices of the bucket, is stored: at its source
    /// corner, or on the plane. `seam` are corners neighbouring buckets keep. They count
    /// like the bucket's own: a vertex the conform puts on one of them is stored where the
    /// neighbour stores it.
    pub(super) fn store(&self, seam: &[Point3<f64>], ring: &[Point2<f64>]) -> Vec<Point3<f64>> {
        let lifted = |p: &Point2<f64>| lift(self.frame, *p);
        // A bucket without extent has nothing to match.
        if self.in_plane <= 0.0 {
            return ring.iter().map(lifted).collect();
        }
        let (origin, u_axis, v_axis) = self.frame;
        let normal = u_axis.cross(&v_axis);
        // Most corners lie on the plane exactly, so the bound is worked out when one does not.
        let mut bound = None;
        let mut on_plane = |corner: &Point3<f64>| {
            let off = (corner - origin).dot(&normal).abs();
            off == 0.0 || off <= *bound.get_or_insert_with(|| self.off_plane(normal))
        };

        // No position equals this one.
        let none = Claim { corner: Point3::from([f64::NAN; 3]), distance: f64::INFINITY, tied: false };
        let mut claims = vec![none; ring.len()];
        // Whether a corner is within reach of two ring vertices.
        let mut shared = false;
        let cells = Cells::new(ring, self.low, self.in_plane);
        let mut claim = |corner: &Point3<f64>, at: Point2<f64>| {
            let mut first = None;
            cells.within_reach(at, |vertex, distance| {
                shared |= *first.get_or_insert(vertex) != vertex;
                let best = &mut claims[vertex];
                if distance > best.distance || best.corner == *corner || !on_plane(corner) {
                    return;
                }
                if distance < best.distance {
                    *best = Claim { corner: *corner, distance, tied: false };
                } else {
                    best.tied = true;
                }
            });
        };
        for (corner, at) in &self.corners {
            claim(corner, *at);
        }
        for corner in seam {
            claim(corner, project(self.frame, corner));
        }

        // A corner takes the nearest of its vertices, and none if two are equally near.
        let lost = |vertex: usize, own: &Claim| {
            let mut lost = false;
            cells.within_reach(project(self.frame, &own.corner), |other, _| {
                let rival = &claims[other];
                lost |= !rival.tied
                    && rival.corner == own.corner
                    && rival.distance <= own.distance
                    && ring[other] != ring[vertex];
            });
            lost
        };
        let place = |(vertex, own): (usize, &Claim)| {
            let kept = own.distance < f64::INFINITY && !own.tied && !(shared && lost(vertex, own));
            if kept { own.corner } else { lifted(&ring[vertex]) }
        };
        claims.iter().enumerate().map(place).collect()
    }
}

/// Up to this many ring vertices are compared one by one.
const FEW: usize = 8;

/// Width of a cell, in reaches.
const CELL: f64 = 64.0;

/// Ring vertices by the square cell of the plane they are in. A cell is much wider than
/// the overlay may move a vertex, so most corners look into one.
struct Cells<'a> {
    ring: &'a [Point2<f64>],
    low: Point2<f64>,
    reach: f64,
    /// Cells per length.
    scale: f64,
    /// Per cell hash the first vertex, and per vertex the next one, both plus one.
    /// Empty for `FEW` vertices.
    first: Vec<u32>,
    next: Vec<u32>,
}

impl<'a> Cells<'a> {
    fn new(ring: &'a [Point2<f64>], low: Point2<f64>, reach: f64) -> Self {
        let mut cells = Self { ring, low, reach, scale: 1.0 / (reach * CELL), first: Vec::new(), next: Vec::new() };
        if ring.len() > FEW {
            cells.first = vec![0; (2 * ring.len()).next_power_of_two()];
            cells.next = Vec::with_capacity(ring.len());
            for (vertex, p) in ring.iter().enumerate() {
                let slot = cells.slot(cells.place(p.x, low.x) as i32, cells.place(p.y, low.y) as i32);
                cells.next.push(std::mem::replace(&mut cells.first[slot], vertex as u32 + 1));
            }
        }
        cells
    }

    /// A coordinate in cells. Coordinates are often a round fraction of the extent, and
    /// the odd share of a cell keeps those off the cell edges.
    fn place(&self, coordinate: f64, low: f64) -> f64 {
        (coordinate - low) * self.scale + 0.381_966
    }

    fn slot(&self, column: i32, row: i32) -> usize {
        let hash = (column as u32).wrapping_mul(0x9E37_79B1) ^ (row as u32).wrapping_mul(0x85EB_CA77);
        (hash ^ (hash >> 15)) as usize & (self.first.len() - 1)
    }

    /// Call `found` with each ring vertex within reach of `p` and the square of its
    /// distance. A vertex can be named twice.
    #[inline]
    fn within_reach(&self, p: Point2<f64>, mut found: impl FnMut(usize, f64)) {
        let mut look = |vertex: usize| {
            let (x, y) = (self.ring[vertex].x - p.x, self.ring[vertex].y - p.y);
            if x.abs() <= self.reach && y.abs() <= self.reach {
                found(vertex, x * x + y * y);
            }
        };
        if self.first.is_empty() {
            (0..self.ring.len()).for_each(look);
            return;
        }
        let mut look_in = |column: i32, row: i32| {
            let mut at = self.first[self.slot(column, row)];
            while at != 0 {
                look(at as usize - 1);
                at = self.next[at as usize - 1];
            }
        };
        // Twice the reach, so that rounding here loses no vertex.
        let edge = 2.0 / CELL;
        let (x, y) = (self.place(p.x, self.low.x), self.place(p.y, self.low.y));
        let (left, right) = ((x - edge) as i32, (x + edge) as i32);
        let (below, above) = ((y - edge) as i32, (y + edge) as i32);
        look_in(left, below);
        if right != left {
            look_in(right, below);
        }
        if above != below {
            look_in(left, above);
            if right != left {
                look_in(right, above);
            }
        }
    }
}

/// Where the ring vertices of one region are stored: `outer`, then each of `holes`.
#[derive(Clone)]
pub(in crate::csg::consolidate) struct Stored {
    source: Rc<Source>,
    /// For all regions of the bucket.
    positions: Rc<Vec<Point3<f64>>>,
    /// Where this region starts.
    first: usize,
}

impl PlanRegion {
    fn ring_len(&self, conformed: bool) -> usize {
        let (outer, holes) = self.rings(conformed);
        outer.len() + holes.iter().map(Vec::len).sum::<usize>()
    }

    pub(super) fn rings(&self, conformed: bool) -> (&[Point2<f64>], &[Vec<Point2<f64>>]) {
        if conformed {
            (&self.outer_conformed, &self.holes_conformed)
        } else {
            (&self.outer, &self.holes)
        }
    }

    /// Where the vertices of this region's first-pass rings are stored.
    pub(super) fn stored_ring(&self, frame: Frame) -> Vec<Point3<f64>> {
        match &self.corners {
            Some(stored) => stored.positions[stored.first..][..self.ring_len(false)].to_vec(),
            None => self.outer.iter().chain(self.holes.iter().flatten()).map(|p| lift(frame, *p)).collect(),
        }
    }

    /// Where the `points` of this region's triangulation are stored. It returns the ring
    /// vertices first, in order and without the holes that are no polygon, then those it
    /// added. A region that was not made from source triangles has no corners, and all its
    /// points are lifted.
    pub(super) fn stored_points(
        &self,
        frame: Frame,
        conformed: bool,
        points: &[Point2<f64>],
    ) -> Vec<Point3<f64>> {
        let joined = self.corners_conformed.as_ref().filter(|_| conformed);
        let mut stored = Vec::with_capacity(points.len());
        if let Some(corners) = joined.or(self.corners.as_ref()) {
            let (outer, holes) = self.rings(conformed);
            let mut rest = &corners.positions[corners.first..];
            for ring in std::iter::once(outer).chain(holes.iter().map(Vec::as_slice)) {
                let (own, after) = rest.split_at(ring.len());
                rest = after;
                if ring.len() >= 3 {
                    debug_assert_eq!(&points[stored.len()..][..ring.len()], ring);
                    stored.extend_from_slice(own);
                }
            }
        }
        stored.extend(points[stored.len()..].iter().map(|p| lift(frame, *p)));
        stored
    }
}

impl PlanBucket {
    pub(super) fn frame(&self) -> Frame {
        (self.origin, self.u_axis, self.v_axis)
    }

    /// Match the regions' ring vertices with `corners`, those of the triangles this bucket
    /// was made from.
    pub(in crate::csg::consolidate) fn keep_corners(&mut self, corners: Vec<Corner>) {
        if self.regions.is_empty() {
            return;
        }
        let source = Rc::new(Source::new(self.frame(), corners));
        let positions = Rc::new(source.store(&[], &self.all_rings(false)));
        let mut first = 0;
        for region in &mut self.regions {
            region.corners = Some(Stored { source: Rc::clone(&source), positions: Rc::clone(&positions), first });
            first += region.ring_len(false);
        }
    }

    /// The same once phase B has changed a ring, which can then also hold corners of
    /// `seam`. The new match is for all regions, also for those with unchanged rings: a
    /// vertex that moved can win a corner from a vertex of another region.
    pub(super) fn keep_conformed_corners(&mut self, seam: &[Point3<f64>]) {
        let changed = self.regions.iter().any(|r| r.changed);
        // The regions share their bucket's corners.
        let own = self.regions.iter().find_map(|r| r.corners.as_ref()).filter(|_| changed);
        let Some(source) = own.map(|own| Rc::clone(&own.source)) else {
            self.regions.iter_mut().for_each(|r| r.corners_conformed = None);
            return;
        };
        let positions = Rc::new(source.store(seam, &self.all_rings(true)));
        let mut first = 0;
        for region in &mut self.regions {
            region.corners_conformed =
                Some(Stored { source: Rc::clone(&source), positions: Rc::clone(&positions), first });
            first += region.ring_len(true);
        }
    }

    fn all_rings(&self, conformed: bool) -> Vec<Point2<f64>> {
        let mut all = Vec::with_capacity(self.regions.iter().map(|r| r.ring_len(conformed)).sum());
        for region in &self.regions {
            let (outer, holes) = region.rings(conformed);
            all.extend_from_slice(outer);
            holes.iter().for_each(|hole| all.extend_from_slice(hole));
        }
        all
    }
}

fn lift((origin, u_axis, v_axis): Frame, p: Point2<f64>) -> Point3<f64> {
    origin + u_axis * p.x + v_axis * p.y
}

pub(in crate::csg::consolidate) fn project((origin, u_axis, v_axis): Frame, p: &Point3<f64>) -> Point2<f64> {
    let d = p - origin;
    Point2::new(d.dot(&u_axis), d.dot(&v_axis))
}

#[cfg(test)]
#[path = "corners_tests.rs"]
mod tests;
