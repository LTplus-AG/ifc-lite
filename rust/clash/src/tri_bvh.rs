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
use crate::bvh::ray_intersects_aabb;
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

#[inline]
fn compare_centers_f32(
    tri_boxes: &[[f32; 6]],
    a: u32,
    b: u32,
    axis: usize,
) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let ba = &tri_boxes[a as usize];
    let bb = &tri_boxes[b as usize];
    let ca = (ba[axis] as f64 + ba[axis + 3] as f64) / 2.0;
    let cb = (bb[axis] as f64 + bb[axis + 3] as f64) / 2.0;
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
    indices.select_nth_unstable_by(mid, |&a, &b| compare_centers_f32(tri_boxes, a, b, axis));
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

#[cfg(test)]
#[path = "tri_bvh_tests.rs"]
mod tests;
