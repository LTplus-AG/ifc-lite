// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Does the boundary of an `IfcPolygonalBoundedHalfSpace` hold all of a host,
//! by the numbers of the file?

use super::bounded_prism_plan::BoundedPrismPlan;
use super::half_space_covers_host;
use crate::{Mesh, Point2};

impl BoundedPrismPlan {
    /// True when the boundary is convex and every corner of the host lies inside
    /// each of its sides, up to f32 rounding of that corner. The kernel cannot
    /// tell: it moves both operands to its grid first, where a side that ends
    /// just short of the host lands on it. False says "not proven", also for a
    /// concave boundary, where corners alone prove nothing.
    pub(crate) fn boundary_holds(&self, host: &Mesh) -> bool {
        let corners = &self.contour;
        let Some(first) = corners.first() else { return false };
        let next = |i: usize| &corners[(i + 1) % corners.len()];
        let doubled_area: f64 = corners.iter().enumerate()
            .map(|(i, a)| (a - first).perp(&(next(i) - first)))
            .sum();
        let extent = corners.iter().map(|p| (p - first).norm()).fold(0.0, f64::max);
        let turn = if doubled_area > 0.0 { 1.0 } else { -1.0 };
        let mut sides = 0;
        for (i, a) in corners.iter().enumerate() {
            let along = next(i) - a;
            // A boundary that repeats its first point has a side without length.
            let Some(along) = along.try_normalize(0.0) else { continue };
            sides += 1;
            // How far `p` lies inside this side.
            let inside = |p: &Point2<f64>| turn * along.perp(&(p - a));
            // A row of corners along one line may bend by the rounding of f64.
            if corners.iter().any(|p| inside(p) < -1e-12 * extent) {
                return false;
            }
            let outward = (self.x_axis * along.y - self.y_axis * along.x) * turn;
            let on_side = self.origin + self.x_axis * a.x + self.y_axis * a.y;
            if !half_space_covers_host(host, on_side, outward, true) {
                return false;
            }
        }
        sides >= 3 && doubled_area != 0.0 && doubled_area.is_finite()
    }
}

#[cfg(test)]
#[path = "bounded_prism_cover_tests.rs"]
mod tests;
