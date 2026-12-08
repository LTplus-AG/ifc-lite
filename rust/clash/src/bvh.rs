// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Simple median-split AABB BVH for spatial queries.
//!
//! Faithful port of the `build` / `queryAABB` / `raycast` behaviour in
//! `packages/spatial/src/bvh.ts`: longest-axis split, sort items by center
//! along that axis, split the sorted list in half, and re-check leaf bounds on
//! query. Each item carries an `id` (returned by queries) and its bounds.

use crate::aabb::Aabb;
use crate::vec3::Vec3;

/// `Math.max` semantics, which differ from Rust's `f64::max` on NaN: JS
/// propagates the NaN, Rust returns the non-NaN operand. The slab test below
/// must reject NaN geometry exactly the way the TS BVH does, or the two kernels
/// disagree on meshes with NaN coordinates. `pub(crate)` so `tri_mesh.rs`'s
/// `tri_bounds` (per-triangle leaf bounds, matching `tri-mesh.ts`'s
/// `Math.min`/`Math.max`-based `triBounds`) can share this instead of
/// reimplementing it — see #5220.
#[inline]
pub(crate) fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

/// `Math.min` semantics — see [`js_max`].
#[inline]
pub(crate) fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// Slab-method ray/AABB test, operation for operation the TS
/// `BVH.rayIntersectsAABB`. Conservative: any box the ray truly enters at
/// `t >= 0` passes.
fn ray_intersects_aabb(origin: Vec3, direction: Vec3, aabb: &Aabb) -> bool {
    let mut tmin = f64::NEG_INFINITY;
    let mut tmax = f64::INFINITY;

    for i in 0..3 {
        if direction[i] == 0.0 {
            // Ray parallel to this axis' slab; reject if the origin is outside
            // it. Avoids 0 * Infinity = NaN poisoning tmin/tmax below.
            if origin[i] < aabb.min[i] || origin[i] > aabb.max[i] {
                return false;
            }
            continue;
        }
        let inv_d = 1.0 / direction[i];
        let mut t0 = (aabb.min[i] - origin[i]) * inv_d;
        let mut t1 = (aabb.max[i] - origin[i]) * inv_d;

        if inv_d < 0.0 {
            std::mem::swap(&mut t0, &mut t1);
        }

        tmin = js_max(tmin, t0);
        tmax = js_min(tmax, t1);

        if tmax < tmin {
            return false;
        }
    }

    tmax >= 0.0
}

/// Flat node, stored in pre-order (parent before children, left subtree before
/// right), root at index 0. A leaf holds exactly one item: `left == u32::MAX`
/// and `item` is its index. The tree is the same as the former boxed one; only
/// the layout changed, so queries visit nodes in the same order.
#[derive(Clone, Copy)]
struct Node {
    bounds: Aabb,
    left: u32,
    right: u32,
    item: u32,
}

/// A bounding-volume hierarchy over a set of `(id, bounds)` items.
pub struct Bvh {
    nodes: Vec<Node>,
    bounds: Vec<Aabb>,
    ids: Vec<u32>,
}

impl Bvh {
    /// Build a BVH from `items` of `(id, bounds)`. `id` is what queries return.
    /// The split is the median of `compare_centers`, found by selection
    /// (`select_nth_unstable_by`) instead of a full sort: the order is total, so
    /// both put the same items on each side of `mid`.
    pub fn build(items: &[(u32, Aabb)]) -> Self {
        let bounds: Vec<Aabb> = items.iter().map(|&(_, b)| b).collect();
        let ids: Vec<u32> = items.iter().map(|&(id, _)| id).collect();
        let mut nodes = Vec::with_capacity(items.len().saturating_mul(2));
        if !items.is_empty() {
            let mut indices: Vec<usize> = (0..items.len()).collect();
            build_node(&mut indices, &bounds, &mut nodes);
        }
        Self { nodes, bounds, ids }
    }

    /// Return the ids of items whose bounds intersect `query`.
    pub fn query_aabb(&self, query: &Aabb) -> Vec<u32> {
        let mut results = Vec::new();
        if !self.nodes.is_empty() {
            self.query_node(0, query, &mut results);
        }
        results
    }

    /// Return the ids of items whose bounds the ray from `origin` along
    /// `direction` may hit. Mirrors the TS `BVH.raycast`, including its
    /// normalisation of `direction` and its left-then-right traversal.
    pub fn raycast(&self, origin: Vec3, direction: Vec3) -> Vec<u32> {
        let mut results = Vec::new();
        if self.nodes.is_empty() {
            return results;
        }
        // Normalize direction. The only caller passes a vector that is already
        // exactly unit-length, so this is the identity there.
        let len =
            (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
                .sqrt();
        let dir = [direction[0] / len, direction[1] / len, direction[2] / len];
        self.raycast_node(0, origin, dir, &mut results);
        results
    }

    fn raycast_node(&self, n: u32, origin: Vec3, direction: Vec3, results: &mut Vec<u32>) {
        let node = &self.nodes[n as usize];
        if !ray_intersects_aabb(origin, direction, &node.bounds) {
            return;
        }
        if node.left == u32::MAX {
            let idx = node.item as usize;
            if ray_intersects_aabb(origin, direction, &self.bounds[idx]) {
                results.push(self.ids[idx]);
            }
        } else {
            self.raycast_node(node.left, origin, direction, results);
            self.raycast_node(node.right, origin, direction, results);
        }
    }

    fn query_node(&self, n: u32, query: &Aabb, results: &mut Vec<u32>) {
        let node = &self.nodes[n as usize];
        if !node.bounds.intersects(query) {
            return;
        }
        if node.left == u32::MAX {
            let idx = node.item as usize;
            if self.bounds[idx].intersects(query) {
                results.push(self.ids[idx]);
            }
        } else {
            self.query_node(node.left, query, results);
            self.query_node(node.right, query, results);
        }
    }
}

fn compute_bounds(indices: &[usize], bounds: &[Aabb]) -> Aabb {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for &idx in indices {
        let b = &bounds[idx];
        for axis in 0..3 {
            if b.min[axis] < min[axis] {
                min[axis] = b.min[axis];
            }
            if b.max[axis] > max[axis] {
                max[axis] = b.max[axis];
            }
        }
    }
    Aabb::new(min, max)
}

/// Port of `compareCenters` in `packages/spatial/src/bvh.ts`: centre along
/// `axis` ascending, a NaN centre after every number, then the item index.
/// That is a total order, so `sort_by` cannot panic on the NaN centres a
/// NaN-vertex triangle produces (#5220, #7674). `<`/`>` rather than
/// `total_cmp`, because TS treats `-0` and `+0` as equal and lets the index
/// decide. The index tie-break also makes each child's order independent of
/// the parent's sort, which is how the TS quickselect sees it.
fn compare_centers(bounds: &[Aabb], a: usize, b: usize, axis: usize) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let ca = (bounds[a].min[axis] + bounds[a].max[axis]) / 2.0;
    let cb = (bounds[b].min[axis] + bounds[b].max[axis]) / 2.0;
    if ca < cb {
        Ordering::Less
    } else if ca > cb {
        Ordering::Greater
    } else if ca.is_nan() != cb.is_nan() {
        if ca.is_nan() {
            Ordering::Greater
        } else {
            Ordering::Less
        }
    } else {
        a.cmp(&b)
    }
}

fn build_node(indices: &mut [usize], bounds: &[Aabb], nodes: &mut Vec<Node>) -> u32 {
    let me = nodes.len() as u32;
    if indices.len() == 1 {
        let idx = indices[0];
        nodes.push(Node { bounds: bounds[idx], left: u32::MAX, right: u32::MAX, item: idx as u32 });
        return me;
    }
    let node_bounds = compute_bounds(indices, bounds);
    let extent = [
        node_bounds.max[0] - node_bounds.min[0],
        node_bounds.max[1] - node_bounds.min[1],
        node_bounds.max[2] - node_bounds.min[2],
    ];
    let axis = if extent[0] > extent[1] && extent[0] > extent[2] {
        0
    } else if extent[1] > extent[2] {
        1
    } else {
        2
    };
    // Median by selection, with the TS `compareCenters` total order (#7674).
    let mid = indices.len() / 2;
    indices.select_nth_unstable_by(mid, |&a, &b| compare_centers(bounds, a, b, axis));
    nodes.push(Node { bounds: node_bounds, left: 0, right: 0, item: 0 });
    let (l, r) = indices.split_at_mut(mid);
    let left = build_node(l, bounds, nodes);
    let right = build_node(r, bounds, nodes);
    nodes[me as usize].left = left;
    nodes[me as usize].right = right;
    me
}

#[cfg(test)]
#[path = "bvh_tests.rs"]
mod tests;
