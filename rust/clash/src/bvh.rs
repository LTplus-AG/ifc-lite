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
pub(crate) fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a == 0.0 && a.is_sign_positive() {
        // JS Math.max(+0, -0) === +0
        a
    } else {
        b
    }
}

/// `Math.min` semantics — see [`js_max`].
pub(crate) fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a == 0.0 && a.is_sign_negative() {
        // JS Math.min(-0, +0) === -0
        a
    } else {
        b
    }
}

/// Keeps a ray along the edge of a box, which rounding could put just outside
/// all the boxes that meet there. Same factor in the TS `BVH`.
const SLAB_MARGIN: f64 = 1.0 + 1.0 / (1u64 << 40) as f64;

/// Slab-method ray/AABB test, operation for operation the TS
/// `BVH.rayIntersectsAABB`. Conservative: any box the ray truly enters at
/// `t >= 0` passes.
pub(crate) fn ray_intersects_aabb(origin: Vec3, direction: Vec3, aabb: &Aabb) -> bool {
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

        if tmax * SLAB_MARGIN < tmin {
            return false;
        }
    }

    tmax >= 0.0
}

pub(crate) struct U32Stack {
    buf: [u32; 64],
    sp: usize,
    overflow: Vec<u32>,
}

impl U32Stack {
    pub(crate) fn new(root: u32) -> Self {
        Self { buf: [root; 64], sp: 1, overflow: Vec::new() }
    }
    pub(crate) fn new_pair(a: u32, b: u32) -> Self {
        let mut s = Self { buf: [0; 64], sp: 2, overflow: Vec::new() };
        s.buf[0] = a;
        s.buf[1] = b;
        s
    }
    #[cold]
    #[inline(never)]
    fn push_overflow(&mut self, first: u32, second: u32) {
        self.overflow.push(first);
        self.overflow.push(second);
    }
    pub(crate) fn pop(&mut self) -> Option<u32> {
        if !self.overflow.is_empty() { return self.overflow.pop(); }
        if self.sp > 0 { self.sp -= 1; Some(self.buf[self.sp]) } else { None }
    }
    pub(crate) fn push_pair(&mut self, first: u32, second: u32) {
        if self.sp + 2 <= 64 && self.overflow.is_empty() {
            self.buf[self.sp] = first;
            self.buf[self.sp + 1] = second;
            self.sp += 2;
        } else {
            self.push_overflow(first, second);
        }
    }
}

/// Flat node, stored in pre-order (parent before children, left subtree before
/// right), root at index 0. For an internal node, `left` is always `n + 1` and
/// `right_or_item` is the right child index. For a leaf (`is_leaf == true`),
/// `bounds` is the item's own AABB and `right_or_item` is its `u32` id.
/// Drops the former parallel `bounds`/`ids` arrays (112 B/item vs 180 B/item)
/// while visiting nodes in the exact same order.
#[derive(Clone, Copy)]
struct Node {
    bounds: Aabb,
    right_or_item: u32,
    is_leaf: bool,
}

/// A bounding-volume hierarchy over a set of `(id, bounds)` items.
pub struct Bvh {
    nodes: Vec<Node>,
}

impl Bvh {
    /// Build a BVH over `bounds` where item `i` carries id `i as u32`.
    pub(crate) fn build_indexed(bounds: &[Aabb]) -> Self {
        let mut nodes = Vec::with_capacity(bounds.len().saturating_mul(2).saturating_sub(1));
        if !bounds.is_empty() {
            let mut indices: Vec<u32> = (0..bounds.len() as u32).collect();
            build_node_indexed(&mut indices, bounds, &mut nodes);
        }
        Self { nodes }
    }

    /// Build a BVH from `(id, bounds)` items (`#[cfg(test)]` wrapper over `build_indexed`).
    #[cfg(test)]
    pub fn build(items: &[(u32, Aabb)]) -> Self {
        let bounds: Vec<Aabb> = items.iter().map(|&(_, b)| b).collect();
        let mut bvh = Self::build_indexed(&bounds);
        for node in &mut bvh.nodes {
            if node.is_leaf {
                node.right_or_item = items[node.right_or_item as usize].0;
            }
        }
        bvh
    }

    /// Approximate heap memory owned by this BVH in bytes.
    #[cfg(test)]
    pub fn mem_bytes(&self) -> usize {
        self.nodes.capacity() * std::mem::size_of::<Node>()
    }

    /// Append ids of items whose bounds intersect `query` into `results`, in
    /// left-then-right pre-order.
    pub fn query_aabb_into(&self, query: &Aabb, results: &mut Vec<u32>) {
        if self.nodes.is_empty() { return; }
        let mut stack = U32Stack::new(0);
        while let Some(n) = stack.pop() {
            let node = &self.nodes[n as usize];
            if !node.bounds.intersects(query) { continue; }
            if node.is_leaf {
                results.push(node.right_or_item);
            } else {
                // Push right first so left (`n + 1`) is popped first (exact pre-order).
                stack.push_pair(node.right_or_item, n + 1);
            }
        }
    }

    /// Return the ids of items whose bounds intersect `query`.
    #[cfg(test)]
    pub fn query_aabb(&self, query: &Aabb) -> Vec<u32> {
        let mut results = Vec::new();
        self.query_aabb_into(query, &mut results);
        results
    }

    /// Append ids of items whose bounds the ray from `origin` along `direction`
    /// may hit into `results`, in left-then-right pre-order.
    #[cfg(test)]
    pub fn raycast_into(&self, origin: Vec3, direction: Vec3, results: &mut Vec<u32>) {
        if self.nodes.is_empty() { return; }
        let len = (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]).sqrt();
        let dir = [direction[0] / len, direction[1] / len, direction[2] / len];
        let mut stack = U32Stack::new(0);
        while let Some(n) = stack.pop() {
            let node = &self.nodes[n as usize];
            if !ray_intersects_aabb(origin, dir, &node.bounds) { continue; }
            if node.is_leaf {
                results.push(node.right_or_item);
            } else {
                stack.push_pair(node.right_or_item, n + 1);
            }
        }
    }

    /// Return the ids of items whose bounds the ray from `origin` along
    /// `direction` may hit. Mirrors the TS `BVH.raycast`, including its
    /// normalisation of `direction` and its left-then-right traversal.
    #[cfg(test)]
    pub fn raycast(&self, origin: Vec3, direction: Vec3) -> Vec<u32> {
        let mut results = Vec::new();
        self.raycast_into(origin, direction, &mut results);
        results
    }
}

#[cfg(test)]
fn compute_bounds(indices: &[usize], bounds: &[Aabb]) -> Aabb {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for &idx in indices {
        let b = &bounds[idx];
        for axis in 0..3 {
            if b.min[axis] < min[axis] { min[axis] = b.min[axis]; }
            if b.max[axis] > max[axis] { max[axis] = b.max[axis]; }
        }
    }
    Aabb::new(min, max)
}

fn compute_bounds_u32(indices: &[u32], bounds: &[Aabb]) -> Aabb {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for &idx in indices {
        let b = &bounds[idx as usize];
        for axis in 0..3 {
            if b.min[axis] < min[axis] { min[axis] = b.min[axis]; }
            if b.max[axis] > max[axis] { max[axis] = b.max[axis]; }
        }
    }
    Aabb::new(min, max)
}

/// Source of element/triangle AABB centers for non-generic BVH median selection.
pub(crate) enum CenterSource<'a> {
    F64(&'a [Aabb], usize),
    F32(&'a [[f32; 6]], usize),
}

fn cmp_center(src: &CenterSource<'_>, a: u32, b: u32) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let (ca, cb) = match *src {
        CenterSource::F64(bounds, axis) => {
            let ba = &bounds[a as usize];
            let bb = &bounds[b as usize];
            ((ba.min[axis] + ba.max[axis]) / 2.0, (bb.min[axis] + bb.max[axis]) / 2.0)
        }
        CenterSource::F32(boxes, axis) => {
            let ba = &boxes[a as usize];
            let bb = &boxes[b as usize];
            ((ba[axis] as f64 + ba[axis + 3] as f64) / 2.0, (bb[axis] as f64 + bb[axis + 3] as f64) / 2.0)
        }
    };
    if ca < cb {
        Ordering::Less
    } else if ca > cb {
        Ordering::Greater
    } else if ca.is_nan() != cb.is_nan() {
        if ca.is_nan() { Ordering::Greater } else { Ordering::Less }
    } else {
        a.cmp(&b)
    }
}

#[cfg(test)]
fn compare_centers(bounds: &[Aabb], a: usize, b: usize, axis: usize) -> std::cmp::Ordering {
    cmp_center(&CenterSource::F64(bounds, axis), a as u32, b as u32)
}

fn heapsort_by_center(s: &mut [u32], src: &CenterSource<'_>) {
    let n = s.len();
    let sift = |s: &mut [u32], mut root: usize, end: usize| {
        loop {
            let mut child = root * 2 + 1;
            if child >= end { break; }
            if child + 1 < end && cmp_center(src, s[child], s[child + 1]) == std::cmp::Ordering::Less {
                child += 1;
            }
            if cmp_center(src, s[root], s[child]) == std::cmp::Ordering::Less {
                s.swap(root, child);
                root = child;
            } else {
                break;
            }
        }
    };
    for start in (0..n / 2).rev() { sift(s, start, n); }
    for end in (1..n).rev() { s.swap(0, end); sift(s, 0, end); }
}

/// Non-generic median-of-3 quickselect with heapsort fallback using the exact
/// TS `compareCenters` total order (#7674). Replaces `select_nth_unstable_by`
/// so WASM avoids monomorphizing `ipnsort`/`smallsort` per BVH type.
pub(crate) fn select_nth_by_center(slice: &mut [u32], k: usize, src: CenterSource<'_>) {
    use std::cmp::Ordering;
    let mut lo = 0usize;
    let mut hi = slice.len();
    let mut budget = (slice.len().max(2).ilog2() as usize) * 4 + 16;
    while hi - lo > 16 {
        if budget == 0 {
            heapsort_by_center(&mut slice[lo..hi], &src);
            return;
        }
        budget -= 1;
        let mid = lo + (hi - lo) / 2;
        if cmp_center(&src, slice[mid], slice[lo]) == Ordering::Less { slice.swap(lo, mid); }
        if cmp_center(&src, slice[hi - 1], slice[mid]) == Ordering::Less { slice.swap(mid, hi - 1); }
        if cmp_center(&src, slice[mid], slice[lo]) == Ordering::Less { slice.swap(lo, mid); }
        let pivot = slice[mid];
        slice.swap(mid, hi - 1);
        let mut store = lo;
        for i in lo..hi - 1 {
            if cmp_center(&src, slice[i], pivot) == Ordering::Less {
                slice.swap(i, store);
                store += 1;
            }
        }
        slice.swap(store, hi - 1);
        if k == store { return; }
        if k < store { hi = store; } else { lo = store + 1; }
    }
    for i in lo + 1..hi {
        let mut j = i;
        while j > lo && cmp_center(&src, slice[j], slice[j - 1]) == Ordering::Less {
            slice.swap(j, j - 1);
            j -= 1;
        }
    }
}

fn build_node_indexed(indices: &mut [u32], bounds: &[Aabb], nodes: &mut Vec<Node>) -> u32 {
    let me = nodes.len() as u32;
    if indices.len() == 1 {
        let idx = indices[0];
        nodes.push(Node { bounds: bounds[idx as usize], right_or_item: idx, is_leaf: true });
        return me;
    }
    let node_bounds = compute_bounds_u32(indices, bounds);
    let extent = [
        node_bounds.max[0] - node_bounds.min[0],
        node_bounds.max[1] - node_bounds.min[1],
        node_bounds.max[2] - node_bounds.min[2],
    ];
    let axis = if extent[0] > extent[1] && extent[0] > extent[2] { 0 } else if extent[1] > extent[2] { 1 } else { 2 };
    let mid = indices.len() / 2;
    select_nth_by_center(indices, mid, CenterSource::F64(bounds, axis));
    nodes.push(Node { bounds: node_bounds, right_or_item: 0, is_leaf: false });
    let (l, r) = indices.split_at_mut(mid);
    let left = build_node_indexed(l, bounds, nodes);
    debug_assert_eq!(left, me + 1);
    let right = build_node_indexed(r, bounds, nodes);
    nodes[me as usize].right_or_item = right;
    me
}

#[cfg(test)]
#[path = "bvh_tests.rs"]
mod tests;
