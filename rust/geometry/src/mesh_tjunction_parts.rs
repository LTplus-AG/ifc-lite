// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Small parts made of slivers alone (#14344).
//!
//! A sliver goes because the triangles beside it cover its place. A part that
//! has no other triangles, such as a 1 mm disc drawn as a fan of 256, has
//! nothing that covers it: without its slivers it is gone. Such a part stays
//! whole, unless the part itself is no wider than one sliver.

use super::edges::{Table, NONE};
use super::opened::{first_of, sliver_patches};
use super::{height, pos_of, Mesh};
use crate::math::v3;
use std::cmp::Ordering;

/// Keep every disconnected all-sliver part wider than `h_eps` by marking its
/// triangles in `stay` and removing them from `slivers`. Parts are joined by
/// edges, by position.
#[cold]
#[inline(never)]
pub(super) fn keep_sliver_parts(
    mesh: &Mesh,
    table: &Table,
    before_uses: &[u32],
    stay: &mut [bool],
    slivers: &mut Vec<u32>,
    h_eps: f64,
) {
    let n = slivers.len();
    if n <= 1 {
        return;
    }
    let mut odd = vec![false; table.ends.len()];
    for &k in slivers.iter() {
        for edge in table.sides[k as usize] {
            odd[edge as usize] ^= true;
        }
    }
    // At an edge where these numbers differ there is another triangle too. An
    // ordinary sliver has such an edge, so most meshes end here.
    let alone = |k: u32| {
        table.sides[k as usize]
            .into_iter()
            .all(|edge| odd[edge as usize] == (before_uses[edge as usize] & 1 != 0))
    };
    if !slivers.iter().any(|&k| alone(k)) {
        return;
    }
    let (mut patch, owner) = sliver_patches(table, slivers);
    // 0: empty, 1: one alone sliver, 2: multi-sliver alone candidate,
    // 3: joined/rejected, 4: wide candidate pending kept-edge check.
    let mut state = vec![0_u8; n];
    let mut links = vec![NONE; 2 * n];
    let (head, next) = links.split_at_mut(n);
    for (i, &k) in slivers.iter().enumerate() {
        let part = first_of(&mut patch, i);
        if !alone(k) {
            state[part] = 3;
        } else if state[part] < 2 {
            state[part] += 1;
        }
        next[i] = head[part];
        head[part] = i as u32;
    }
    let mut any = false;
    for part in 0..n {
        if state[part] == 2 && is_wide(mesh, slivers, next, head[part], h_eps) {
            state[part] = 4;
            any = true;
        }
    }
    if !any {
        return;
    }
    for (&sides, &stays) in table.sides.iter().zip(stay.iter()) {
        if !stays {
            continue;
        }
        for edge in sides {
            if let Some(&k) = owner.get(edge as usize).filter(|&&k| k != NONE) {
                state[first_of(&mut patch, k as usize)] = 3;
            }
        }
    }
    let mut kept_any = false;
    for (i, &k) in slivers.iter().enumerate() {
        if state[first_of(&mut patch, i)] == 4 {
            stay[k as usize] = true;
            kept_any = true;
        }
    }
    if kept_any {
        let mut write = 0;
        for read in 0..slivers.len() {
            let k = slivers[read];
            if !stay[k as usize] {
                slivers[write] = k;
                write += 1;
            }
        }
        slivers.truncate(write);
    }
}

/// Whether `a` comes before `b` by x, then y, then z, treating `-0.0` as `0.0`.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn pos_lt(a: [f64; 3], b: [f64; 3]) -> bool {
    crate::cmp_f64_nan_last(a[0], b[0])
        .then_with(|| crate::cmp_f64_nan_last(a[1], b[1]))
        .then_with(|| crate::cmp_f64_nan_last(a[2], b[2]))
        == Ordering::Less
}

/// Corner of the part farthest from `from`, breaking ties by largest position.
#[cold]
#[inline(never)]
fn farthest(mesh: &Mesh, slivers: &[u32], next: &[u32], head: u32, from: [f64; 3]) -> [f64; 3] {
    let mut best = from;
    let mut best_d2 = -1.0_f64;
    let mut cur = head;
    while cur != NONE {
        for i in mesh.triangle(slivers[cur as usize]) {
            let p = pos_of(mesh, i);
            let d = v3::sub(p, from);
            let d2 = v3::dot(d, d);
            if best_d2 < 0.0 || d2 > best_d2 || (d2 == best_d2 && pos_lt(best, p)) {
                best = p;
                best_d2 = d2;
            }
        }
        cur = next[cur as usize];
    }
    best
}

/// Whether the part reaches `h_eps` or more to the side of its long axis, the
/// measure a single sliver is judged by. The axis is chosen by position alone:
/// the order of the triangles and of their corners must not decide.
#[cold]
#[inline(never)]
fn is_wide(mesh: &Mesh, slivers: &[u32], next: &[u32], head: u32, h_eps: f64) -> bool {
    let mut min_p = [0.0_f64; 3];
    let mut has_min = false;
    let mut cur = head;
    while cur != NONE {
        for i in mesh.triangle(slivers[cur as usize]) {
            let p = pos_of(mesh, i);
            if !has_min || pos_lt(p, min_p) {
                min_p = p;
                has_min = true;
            }
        }
        cur = next[cur as usize];
    }
    if !has_min {
        return false;
    }
    let start = farthest(mesh, slivers, next, head, min_p);
    let end = farthest(mesh, slivers, next, head, start);
    cur = head;
    while cur != NONE {
        for i in mesh.triangle(slivers[cur as usize]) {
            if height(start, end, pos_of(mesh, i)).is_some_and(|h| h >= h_eps) {
                return true;
            }
        }
        cur = next[cur as usize];
    }
    false
}
