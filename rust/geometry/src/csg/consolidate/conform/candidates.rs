// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The seam candidates of one plane bucket, looked up by position.
//!
//! The conform asks which candidates lie at a ring vertex or along a ring edge.
//! Reading every candidate for every vertex and every edge is quadratic on a
//! face with many holes and on a bucket of many raw triangles. Those buckets
//! sort the candidates by x and by y once, and a lookup reads the shorter of
//! the two windows around the vertex or edge.
//!
//! A window only leaves out candidates the caller's own test refuses, so the
//! caller keeps that test unchanged. What a window does change is the order, so
//! a lookup hands out each candidate's place in the original list and the caller
//! breaks its ties by that place.

use super::CONFORM_TOL;
use crate::csg::consolidate::ring_ops::within_conform_tol;
use nalgebra::Point2;

/// Below this many candidates, or ring vertices to look up, sorting costs more
/// than it saves: most buckets are one triangle.
const MIN_INDEXED: usize = 16;

/// A sort key and the place of its candidate in the list.
pub(super) type Keyed = (f64, usize);

pub(super) struct Candidates<'a> {
    points: &'a [Point2<f64>],
    /// Every candidate in list order, for a lookup without a window.
    all: Vec<Keyed>,
    sorted: Option<Sorted>,
}

struct Sorted {
    by_x: Vec<Keyed>,
    by_y: Vec<Keyed>,
    /// Largest absolute coordinate of any candidate.
    reach: f64,
}

impl<'a> Candidates<'a> {
    /// Every lookup reads the whole list.
    pub(super) fn linear(points: &'a [Point2<f64>]) -> Self {
        Self { points, all: keyed(points, 0), sorted: None }
    }

    /// For lookups from `vertices` ring vertices in total.
    pub(super) fn new(points: &'a [Point2<f64>], vertices: usize) -> Self {
        let indexed = points.len() >= MIN_INDEXED && vertices >= MIN_INDEXED;
        Self { sorted: if indexed { Sorted::new(points) } else { None }, ..Self::linear(points) }
    }

    pub(super) fn points(&self) -> &'a [Point2<f64>] {
        self.points
    }

    /// At least every candidate within `CONFORM_TOL` of `p` on both axes.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn near_point(&self, p: Point2<f64>) -> &[Keyed] {
        let Some(sorted) = self.sorted.as_ref().filter(|_| is_finite(p)) else { return &self.all };
        // Twice the tolerance absorbs the rounding of the caller's subtraction.
        // The rounding of the bounds needs no allowance: it is monotonic, and
        // every candidate is its own rounded value.
        let pad = 2.0 * CONFORM_TOL;
        sorted.shorter([p.x - pad, p.y - pad], [p.x + pad, p.y + pad])
    }

    /// At least every candidate `insert_on_edges_with_tol` can find strictly
    /// inside the edge `a`-`b`, `perp_tol` off it at most.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn near_edge(&self, a: Point2<f64>, b: Point2<f64>, perp_tol: f64) -> &[Keyed] {
        let Some(sorted) = &self.sorted else { return &self.all };
        if !is_finite(a) || !is_finite(b) || !perp_tol.is_finite() {
            return &self.all;
        }
        let reach = [a.x, a.y, b.x, b.y].iter().fold(sorted.reach, |r, c| r.max(c.abs()));
        if !products_are_finite(reach) {
            return &self.all;
        }
        // A hit lies within `perp_tol` of the line and between the ends, both as
        // computed. With `u = f64::EPSILON / 2` the edge is at most `2.83 * reach`
        // long and rounding moves those two tests by at most `13u` of that length
        // and `12u * perp_tol`; the bounds themselves round by `2u * reach`. That
        // is `39u * reach` in all, and the pad allows `128u * reach`.
        let pad = 2.0 * perp_tol.max(CONFORM_TOL) + 64.0 * f64::EPSILON * reach;
        sorted.shorter(
            [a.x.min(b.x) - pad, a.y.min(b.y) - pad],
            [a.x.max(b.x) + pad, a.y.max(b.y) + pad],
        )
    }

    /// Set `carried` for every candidate a ring vertex `p` already stands for.
    pub(super) fn mark_carried(&self, p: Point2<f64>, carried: &mut [bool]) {
        for &(_, at) in self.near_point(p) {
            if within_conform_tol(p, self.points[at]) {
                carried[at] = true;
            }
        }
    }
}

/// Ascending by coordinate. Equal ones may come in any order, as every caller
/// breaks its ties by place. Leaving that open makes the sort much cheaper on a
/// plane where many candidates share a height. wasm32 uses the shared sort
/// instead of linking another one.
fn sorted_axis(points: &[Point2<f64>], axis: usize) -> Vec<Keyed> {
    let mut items = keyed(points, axis);
    #[cfg(target_arch = "wasm32")]
    crate::shared_sort::sort_by_value_then_index(&mut items);
    #[cfg(not(target_arch = "wasm32"))]
    items.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    items
}

/// The candidates in list order, each with its coordinate on `axis`.
fn keyed(points: &[Point2<f64>], axis: usize) -> Vec<Keyed> {
    points.iter().map(|p| p[axis]).zip(0..).collect()
}

impl Sorted {
    /// `None` when a coordinate is not finite or so large that the caller's
    /// arithmetic overflows: such a candidate can pass a test from anywhere.
    fn new(points: &[Point2<f64>]) -> Option<Self> {
        if !points.iter().all(|&p| is_finite(p)) {
            return None;
        }
        let reach = points.iter().fold(0.0_f64, |r, p| r.max(p.x.abs()).max(p.y.abs()));
        if !products_are_finite(reach) {
            return None;
        }
        Some(Self { by_x: sorted_axis(points, 0), by_y: sorted_axis(points, 1), reach })
    }

    /// The candidates between `lo` and `hi` on the axis that has fewer there.
    fn shorter(&self, lo: [f64; 2], hi: [f64; 2]) -> &[Keyed] {
        let x = window(&self.by_x, lo[0], hi[0]);
        let y = window(&self.by_y, lo[1], hi[1]);
        if y.len() < x.len() { y } else { x }
    }
}

fn window(axis: &[Keyed], lo: f64, hi: f64) -> &[Keyed] {
    let axis = &axis[axis.partition_point(|&(c, _)| c < lo)..];
    &axis[..axis.partition_point(|&(c, _)| c <= hi)]
}

fn is_finite(p: Point2<f64>) -> bool {
    p.x.is_finite() && p.y.is_finite()
}

/// Are the sums of two products of coordinate differences finite when no
/// coordinate exceeds `reach`?
fn products_are_finite(reach: f64) -> bool {
    (16.0 * reach * reach).is_finite()
}

#[cfg(test)]
#[path = "candidates_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "scan_reference_tests.rs"]
mod scan_reference_tests;
