// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a face's 2D corners came from (#14824).
//!
//! Every face is triangulated in its own plane. Turning its 2D points back into
//! 3D with that plane's axes rounds, and two faces that meet round differently,
//! so they stored one corner a rounding step apart. A corner of a face is almost
//! always a corner of the mesh that went in, and all faces there had it bit for
//! bit the same. So it is looked up instead of computed.

use super::PlanBucket;
use nalgebra::{Point2, Point3};

/// The corners a face was made from: where each lies in the face's plane, and the
/// position it was stored with.
#[derive(Clone, Default)]
pub(in crate::csg::consolidate) struct Corners {
    /// Sorted by cell, so that a lookup reads four short runs.
    points: Vec<([i64; 2], Point2<f64>, Point3<f64>)>,
    /// How far the 2D union may have moved a point. Its grid has 2^29 steps or
    /// more from the middle of the face to its edge; this is 8 to 32 of them.
    reach: f64,
}

impl Corners {
    /// `points` relative to the face's origin, which is one of them.
    pub(in crate::csg::consolidate) fn new(points: impl Iterator<Item = (Point2<f64>, Point3<f64>)>) -> Self {
        let mut points: Vec<_> = points.map(|(flat, p)| ([0; 2], flat, p)).collect();
        let largest = points.iter().fold(0.0f64, |m, (_, p, _)| m.max(p.x.abs()).max(p.y.abs()));
        let mut corners = Self { points: Vec::new(), reach: largest * 2.0f64.powi(-26) };
        for (cell, flat, _) in &mut points {
            *cell = corners.cell(*flat);
        }
        corners.points = points;
        corners.sort();
        corners
    }

    /// These corners and `more`, with the same reach.
    pub(super) fn with(&self, more: &[(Point2<f64>, Point3<f64>)]) -> Self {
        let mut all = self.clone();
        all.points.extend(more.iter().map(|&(flat, p)| (self.cell(flat), flat, p)));
        all.sort();
        all
    }

    fn sort(&mut self) {
        self.points.sort_unstable_by(|(a, _, p), (b, _, q)| {
            a.cmp(b)
                .then(p.x.total_cmp(&q.x))
                .then(p.y.total_cmp(&q.y))
                .then(p.z.total_cmp(&q.z))
        });
        self.points.dedup_by(|(a, _, p), (b, _, q)| a == b && p == q);
    }

    /// Cells are two reaches wide, so everything within reach of a point lies in
    /// the four cells around it.
    fn cell(&self, p: Point2<f64>) -> [i64; 2] {
        [p.x, p.y].map(|v| (v / (2.0 * self.reach)).floor() as i64)
    }

    /// The stored position of the corner at `p`, or `None` where the face has a
    /// point its source did not have.
    pub(super) fn find(&self, p: Point2<f64>) -> Option<Point3<f64>> {
        if self.points.is_empty() {
            return None;
        }
        let (near, reach) = (p - nalgebra::Vector2::repeat(self.reach), self.reach);
        let [x, y] = self.cell(near);
        let mut best: Option<(f64, Point3<f64>)> = None;
        for x in [x, x.saturating_add(1)] {
            // The two cells in y follow each other in the order.
            let first = self.points.partition_point(|(cell, ..)| *cell < [x, y]);
            for (_, flat, stored) in self.points[first..].iter().take_while(|(cell, ..)| *cell <= [x, y.saturating_add(1)]) {
                let away = (flat - p).norm_squared();
                if away <= reach * reach && best.is_none_or(|(least, _)| away < least) {
                    best = Some((away, *stored));
                }
            }
        }
        best.map(|(_, stored)| stored)
    }
}

impl PlanBucket {
    /// Turn a point of one of this bucket's faces back into 3D: the corner it was
    /// made from where there is one, so that all faces there store it alike.
    pub(super) fn lift(&self, corners: &Corners, p: Point2<f64>) -> Point3<f64> {
        corners.find(p).unwrap_or_else(|| self.origin + self.u_axis * p.x + self.v_axis * p.y)
    }

    /// A retry has a new bucket/seam map. Retain the original CDT, but discard
    /// every insertion or snap considered by the previous conform attempt.
    pub(in crate::csg::consolidate) fn reset_for_retry(&mut self) {
        self.raw_conformed = None;
        for region in &mut self.regions {
            region.outer_conformed.clone_from(&region.outer);
            region.holes_conformed.clone_from(&region.holes);
            region.changed = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored(n: f64) -> Point3<f64> {
        Point3::new(n, 0.0, 0.0)
    }

    #[test]
    fn a_corner_is_found_across_cell_borders_and_only_within_reach() {
        // The far corner makes the reach 2^-20; cells are 2^-19 wide.
        let reach = 2.0f64.powi(-20);
        let at = [Point2::new(64.0, 0.0), Point2::new(0.0, 0.0), Point2::new(4.0 * reach, 0.0)];
        let corners = Corners::new(at.iter().zip([1.0, 2.0, 3.0]).map(|(p, n)| (*p, stored(n))));
        for (dx, dy) in [(0.9, 0.0), (-0.9, 0.0), (0.0, 0.9), (0.0, -0.9), (-0.6, -0.6)] {
            for (corner, n) in at.iter().zip([1.0, 2.0, 3.0]) {
                let p = corner + nalgebra::Vector2::new(dx, dy) * reach;
                assert_eq!(corners.find(p), Some(stored(n)), "{dx} {dy}");
            }
        }
        assert_eq!(corners.find(Point2::new(2.0 * reach, 0.0)), None);
        assert_eq!(corners.find(Point2::new(1.0, 1.0)), None);
    }

    #[test]
    fn of_two_corners_within_reach_the_nearer_one_is_found() {
        let near = 2.0f64.powi(-21);
        let corners = Corners::new(
            [(64.0, 1.0), (0.0, 2.0), (near, 3.0)].into_iter().map(|(x, n)| (Point2::new(x, 0.0), stored(n))),
        );
        assert_eq!(corners.find(Point2::new(0.4 * near, 0.0)), Some(stored(2.0)));
        assert_eq!(corners.find(Point2::new(0.6 * near, 0.0)), Some(stored(3.0)));
    }

    #[test]
    fn nothing_is_found_without_corners() {
        assert_eq!(Corners::default().find(Point2::origin()), None);
    }
}
