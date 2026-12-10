// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact 28-byte-per-node flat BVH for `f32`-sourced triangle meshes.
//!
//! Because every triangle vertex coordinate in a production mesh is `f32`, and
//! `tri_bounds` / `compute_bounds` only select input coordinates (never compute
//! arithmetic combinations), every leaf and internal AABB corner is an exact
//! `f32` value (including `±∞` and `NaN`). Storing node corners as `[f32; 3]`
//! and packing `left = n + 1` (pre-order) + `LEAF_BIT` shrinks node storage
//! from 180 B/triangle down to **56 B/triangle** (`28 B × (2T - 1)`), while
//! widening corners to `f64` in registers before every arithmetic/comparison
//! guarantees bit-identical splits and ordered AABB/ray hit lists vs [`Bvh`].

use crate::aabb::Aabb;
use crate::bvh::{ray_intersects_aabb, select_nth_by_center, CenterSource};
use crate::vec3::Vec3;

const LEAF_BIT: u32 = 1 << 31;
const PAYLOAD_MASK: u32 = !LEAF_BIT;

#[derive(Clone, Copy)]
#[repr(C)]
struct TriNode {
    min: [f32; 3],
    max: [f32; 3],
    /// High bit set => leaf carrying triangle index `right_or_item & PAYLOAD_MASK`.
    /// High bit clear => internal node with left child `n + 1` and right child `right_or_item`.
    right_or_item: u32,
}

const _: () = assert!(std::mem::size_of::<TriNode>() == 28);

/// Compact flat BVH over `f32`-exact triangle AABBs (`0..count`).
pub(crate) struct TriBvh {
    nodes: Vec<TriNode>,
}

impl TriBvh {
    /// Build a compact BVH over `tri_boxes` (`[minx, miny, minz, maxx, maxy, maxz]`
    /// per triangle), reusing `scratch_indices` to avoid repeated heap churn.
    pub(crate) fn build_with_scratch(tri_boxes: &[[f32; 6]], scratch_indices: &mut Vec<u32>) -> Self {
        let count = tri_boxes.len();
        if count == 0 {
            return Self { nodes: Vec::new() };
        }
        // `TriNode` packs node indices and triangle ids into 31 bits (`< 2^31`),
        // which caps triangle count at ~1 billion (far above WASM's 4 GiB space).
        debug_assert!(count < (1 << 30));
        scratch_indices.clear();
        scratch_indices.reserve(count);
        for i in 0..count {
            scratch_indices.push(i as u32);
        }
        let mut nodes = Vec::with_capacity(count.saturating_mul(2).saturating_sub(1));
        build_tri_node(&mut scratch_indices[..count], tri_boxes, &mut nodes);
        Self { nodes }
    }

    #[inline]
    pub(crate) fn mem_bytes(&self) -> usize {
        self.nodes.capacity() * std::mem::size_of::<TriNode>()
    }

    #[inline]
    fn node_aabb(node: &TriNode) -> Aabb {
        Aabb::new(
            [node.min[0] as f64, node.min[1] as f64, node.min[2] as f64],
            [node.max[0] as f64, node.max[1] as f64, node.max[2] as f64],
        )
    }

    /// Append triangle indices whose bounds intersect `query` into `out`,
    /// in exact left-then-right pre-order.
    pub(crate) fn query_aabb_into(&self, query: &Aabb, out: &mut Vec<u32>) {
        if self.nodes.is_empty() {
            return;
        }
        let mut stack = [0u32; 64];
        let mut sp = 1usize;
        let mut overflow: Vec<u32> = Vec::new();
        while sp > 0 || !overflow.is_empty() {
            let n = if let Some(top) = overflow.pop() {
                top
            } else {
                sp -= 1;
                stack[sp]
            };
            let node = &self.nodes[n as usize];
            if !Self::node_aabb(node).intersects(query) {
                continue;
            }
            if (node.right_or_item & LEAF_BIT) != 0 {
                out.push(node.right_or_item & PAYLOAD_MASK);
            } else {
                let right = node.right_or_item;
                let left = n + 1;
                if sp + 2 <= stack.len() && overflow.is_empty() {
                    stack[sp] = right;
                    stack[sp + 1] = left;
                    sp += 2;
                } else {
                    overflow.push(right);
                    overflow.push(left);
                }
            }
        }
    }

    /// Return `true` iff any leaf in `self` rooted at `start_node` intersects `query`.
    fn any_leaf_intersects(&self, start_node: u32, query: &Aabb) -> bool {
        let mut stack = [0u32; 64];
        stack[0] = start_node;
        let mut sp = 1usize;
        let mut overflow: Vec<u32> = Vec::new();
        while sp > 0 || !overflow.is_empty() {
            let n = if let Some(top) = overflow.pop() { top } else { sp -= 1; stack[sp] };
            let node = &self.nodes[n as usize];
            if !Self::node_aabb(node).intersects(query) {
                continue;
            }
            if (node.right_or_item & LEAF_BIT) != 0 {
                return true;
            }
            let right = node.right_or_item;
            let left = n + 1;
            if sp + 2 <= stack.len() && overflow.is_empty() {
                stack[sp] = right;
                stack[sp + 1] = left;
                sp += 2;
            } else {
                overflow.push(right);
                overflow.push(left);
            }
        }
        false
    }

    /// Dual-BVH pruning: collect every triangle index `ts` in `self` whose AABB
    /// inflated by `margin` intersects at least one leaf AABB in `other`.
    ///
    /// Returns the exact set of `ts` for which `other.query_aabb_into(&tri_bounds(ts).inflate(margin))`
    /// is non-empty (caller sorts & dedups `out` to preserve ascending `0..small.count` order).
    pub(crate) fn collect_overlapping_small_tris(
        &self,
        other: &TriBvh,
        margin: f64,
        out: &mut Vec<u32>,
    ) {
        if self.nodes.is_empty() || other.nodes.is_empty() {
            return;
        }
        let mut stack = [(0u32, 0u32); 128];
        let mut sp = 1usize;
        let mut overflow: Vec<(u32, u32)> = Vec::new();
        while sp > 0 || !overflow.is_empty() {
            let (ns, nl) = if let Some(top) = overflow.pop() {
                top
            } else {
                sp -= 1;
                stack[sp]
            };
            let node_s = &self.nodes[ns as usize];
            let node_l = &other.nodes[nl as usize];
            let box_s = Self::node_aabb(node_s);
            let box_l = Self::node_aabb(node_l);
            if !box_s.inflate(margin).intersects(&box_l) {
                continue;
            }
            let s_leaf = (node_s.right_or_item & LEAF_BIT) != 0;
            let l_leaf = (node_l.right_or_item & LEAF_BIT) != 0;
            if s_leaf {
                let ts = node_s.right_or_item & PAYLOAD_MASK;
                if l_leaf || other.any_leaf_intersects(nl, &box_s.inflate(margin)) {
                    out.push(ts);
                }
                continue;
            }
            let descend_s = if l_leaf {
                true
            } else {
                let ext_s = (box_s.max[0] - box_s.min[0])
                    .max(box_s.max[1] - box_s.min[1])
                    .max(box_s.max[2] - box_s.min[2]);
                let ext_l = (box_l.max[0] - box_l.min[0])
                    .max(box_l.max[1] - box_l.min[1])
                    .max(box_l.max[2] - box_l.min[2]);
                ext_s >= ext_l
            };
            let (p0, p1) = if descend_s {
                ((node_s.right_or_item, nl), (ns + 1, nl))
            } else {
                ((ns, node_l.right_or_item), (ns, nl + 1))
            };
            if sp + 2 <= stack.len() && overflow.is_empty() {
                stack[sp] = p0;
                stack[sp + 1] = p1;
                sp += 2;
            } else {
                overflow.push(p0);
                overflow.push(p1);
            }
        }
        sort_dedup_u32(out);
    }

    /// Append triangle indices whose bounds the ray `(origin, direction)` may
    /// hit into `out`, mirroring `Bvh::raycast` bit-for-bit.
    pub(crate) fn raycast_into(&self, origin: Vec3, direction: Vec3, out: &mut Vec<u32>) {
        if self.nodes.is_empty() {
            return;
        }
        let len =
            (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
                .sqrt();
        let dir = [direction[0] / len, direction[1] / len, direction[2] / len];
        let mut stack = [0u32; 64];
        let mut sp = 1usize;
        let mut overflow: Vec<u32> = Vec::new();
        while sp > 0 || !overflow.is_empty() {
            let n = if let Some(top) = overflow.pop() {
                top
            } else {
                sp -= 1;
                stack[sp]
            };
            let node = &self.nodes[n as usize];
            if !ray_intersects_aabb(origin, dir, &Self::node_aabb(node)) {
                continue;
            }
            if (node.right_or_item & LEAF_BIT) != 0 {
                out.push(node.right_or_item & PAYLOAD_MASK);
            } else {
                let right = node.right_or_item;
                let left = n + 1;
                if sp + 2 <= stack.len() && overflow.is_empty() {
                    stack[sp] = right;
                    stack[sp + 1] = left;
                    sp += 2;
                } else {
                    overflow.push(right);
                    overflow.push(left);
                }
            }
        }
    }
}

fn compute_bounds_f32(indices: &[u32], tri_boxes: &[[f32; 6]]) -> ([f32; 3], [f32; 3]) {
    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for &idx in indices {
        let b = &tri_boxes[idx as usize];
        for axis in 0..3 {
            if (b[axis] as f64) < (min[axis] as f64) {
                min[axis] = b[axis];
            }
            if (b[axis + 3] as f64) > (max[axis] as f64) {
                max[axis] = b[axis + 3];
            }
        }
    }
    (min, max)
}

fn build_tri_node(indices: &mut [u32], tri_boxes: &[[f32; 6]], nodes: &mut Vec<TriNode>) -> u32 {
    let me = nodes.len() as u32;
    if indices.len() == 1 {
        let idx = indices[0];
        let b = &tri_boxes[idx as usize];
        nodes.push(TriNode {
            min: [b[0], b[1], b[2]],
            max: [b[3], b[4], b[5]],
            right_or_item: idx | LEAF_BIT,
        });
        return me;
    }
    let (min, max) = compute_bounds_f32(indices, tri_boxes);
    let extent = [
        max[0] as f64 - min[0] as f64,
        max[1] as f64 - min[1] as f64,
        max[2] as f64 - min[2] as f64,
    ];
    let axis = if extent[0] > extent[1] && extent[0] > extent[2] {
        0
    } else if extent[1] > extent[2] {
        1
    } else {
        2
    };
    let mid = indices.len() / 2;
    select_nth_by_center(indices, mid, CenterSource::F32(tri_boxes, axis));
    nodes.push(TriNode {
        min,
        max,
        right_or_item: 0,
    });
    let (l, r) = indices.split_at_mut(mid);
    let left = build_tri_node(l, tri_boxes, nodes);
    debug_assert_eq!(left, me + 1);
    let right = build_tri_node(r, tri_boxes, nodes);
    nodes[me as usize].right_or_item = right;
    me
}

fn sort_dedup_u32(v: &mut Vec<u32>) {
    let n = v.len();
    if n <= 1 { return; }
    let mut gap = n / 2;
    while gap > 0 {
        for i in gap..n {
            let key = v[i];
            let mut j = i;
            while j >= gap && v[j - gap] > key {
                v[j] = v[j - gap];
                j -= gap;
            }
            v[j] = key;
        }
        gap = if gap == 2 { 1 } else { (gap * 5) / 11 };
    }
    let mut w = 1usize;
    for r in 1..n {
        if v[r] != v[w - 1] { v[w] = v[r]; w += 1; }
    }
    v.truncate(w);
}

#[cfg(test)]
#[path = "tri_bvh_tests.rs"]
mod tests;
