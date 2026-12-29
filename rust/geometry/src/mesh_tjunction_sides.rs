// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which sides of a kept triangle the T-junction repair splits when source
//! cleanup keeps authored corners (#14343).

use super::height;
use super::plan::{canon, Key, Side, Splits};

/// Whether a split of the side with these points, end to end, gives a triangle
/// below the grid with the third corner `w`.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn too_thin(points: &[[f64; 3]], w: [f64; 3], h_eps: f64) -> bool {
    points.windows(2).any(|s| height(s[0], s[1], w).is_none_or(|h| h < h_eps))
}

pub(super) fn point(key: Key) -> [f64; 3] {
    key.map(|c| f32::from_bits(c) as f64)
}

/// The sides the grid-based cleanup splits a triangle along, and those with
/// apexes it refuses to split.
#[derive(Default)]
pub(super) struct GridWalk {
    pub(super) split: Vec<Side>,
    pub(super) refused: Vec<Side>,
}

/// Walk triangle `tri` as the grid-based cleanup does, counting every apex.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn grid_split_sides(at: &Splits, tri: [Key; 3], h_eps: f64) -> GridWalk {
    let mut sides = GridWalk::default();
    walk(at, tri, 0, h_eps, &mut sides);
    sides
}

/// The same walk as `emit`, on positions only.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn walk(at: &Splits, tri: [Key; 3], depth: u32, h_eps: f64, sides: &mut GridWalk) {
    for e in 0..3 {
        let (u, v, w) = (tri[e], tri[(e + 1) % 3], tri[(e + 2) % 3]);
        let Some(list) = at.get(&canon(u, v)) else {
            continue;
        };
        let mut chain: Vec<Key> = list.iter().map(|a| a.key).collect();
        if u > v {
            chain.reverse();
        }
        chain.insert(0, u);
        chain.push(v);
        let points: Vec<_> = chain.iter().copied().map(point).collect();
        if depth == 4 || too_thin(&points, point(w), h_eps) {
            sides.refused.push(canon(u, v));
            continue;
        }
        sides.split.push(canon(u, v));
        for s in chain.windows(2) {
            walk(at, [s[0], s[1], w], depth + 1, h_eps, sides);
        }
        return;
    }
}
