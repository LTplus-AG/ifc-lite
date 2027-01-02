// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which solid has its boundary under a centroid is the answer of a scan over all its
//! triangles, for the same units, also where the limit ends the search.
use super::surface::BoundaryCentroid;
use super::BComponents;
use crate::kernel::arrangement::{arrange, Arrangement, Tri};
use crate::kernel::broadphase::Bvh;
use crate::kernel::budget::{self, TestProfile};
use crate::kernel::interner::Vid;

/// A closed box with `n` x `n` cells on every side, leaning by `lean` along X.
fn grid_box(lo: [f64; 3], size: [f64; 3], n: usize, lean: f64) -> Vec<Tri> {
    let mut out = Vec::new();
    for axis in 0..3 {
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        for side in [0.0, 1.0] {
            let at = |i: usize, j: usize| {
                let mut p = [0.0; 3];
                p[axis] = lo[axis] + side * size[axis];
                p[u] = lo[u] + size[u] * i as f64 / n as f64;
                p[v] = lo[v] + size[v] * j as f64 / n as f64;
                p[0] += lean * (p[2] - lo[2]);
                p
            };
            for i in 0..n { for j in 0..n {
                let q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
                for t in [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] { out.push(if side == 1.0 { t } else { [t[0], t[2], t[1]] }); }
            } }
        }
    }
    out
}

/// Every component in turn, every triangle in order.
fn on_boundary_by_scan(arr: &Arrangement, tri: [Vid; 3], comps: &[&[Tri]], bc: &BComponents) -> bool {
    let Some(centroid) = BoundaryCentroid::new(arr, tri) else { return false };
    for (comp, aabb) in comps.iter().zip(&bc.aabbs) {
        if budget::tripped() { return false; }
        if !centroid.outside_aabb(aabb) && centroid.on_surface(comp) { return true; }
    }
    false
}

/// The answer, the units and whether they went over the limit.
fn charged(f: impl FnOnce() -> bool) -> (bool, u64, bool) {
    budget::begin_element();
    budget::begin();
    (f(), budget::count(), budget::tripped())
}

/// Two boxes of 192 and 108 triangles, arranged: inside each other, on a common side, sharing
/// an edge or a corner, overlapping and apart.
fn pairs(at: f64, size: f64, lean: f64) -> impl Iterator<Item = (Vec<Tri>, Vec<Tri>)> {
    [[0.5, 0.5, 0.5], [0.5, 0.5, 0.0], [2.0, 0.0, 0.0], [2.0, 2.0, 2.0], [0.3, 0.7, -0.9], [2.5, 0.0, 0.0]]
        .into_iter().map(move |shift| (
            grid_box([at; 3], [2.0 * size; 3], 4, lean),
            grid_box(shift.map(|s| at + s * size), [size, size, 2.0 * size], 3, lean),
        ))
}

#[test]
fn a_boundary_is_found_as_by_a_scan() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    let (mut asked, mut found) = (0, 0);
    for at in [0.0, 524_288.25, -3_000.0] {
        for lean in [0.0, 0.25, 0.1] {
            for (a, b) in pairs(at, 1.0, lean) {
                budget::begin_element();
                budget::begin();
                let arr = arrange(&a, &b);
                assert!(!budget::tripped() && !arr.tris_a.is_empty() && !arr.tris_b.is_empty());
                // Also parts of 32 and 33 triangles, on both sides of where a tree takes over.
                let of_a = [&b[..32], &b[..33], &b[..], &a[..33]];
                let of_b = [&a[..32], &a[..33], &a[..], &b[..33]];
                for (tris, comps) in [(&arr.tris_a, of_a), (&arr.tris_b, of_b)] {
                    let bc = BComponents::new(&comps);
                    for &tri in tris {
                        let hit = charged(|| bc.on_boundary(&arr, tri));
                        assert_eq!(hit, charged(|| on_boundary_by_scan(&arr, tri, &comps, &bc)), "{at} {lean} {tri:?}");
                        asked += 1;
                        found += u32::from(hit.0);
                    }
                }
            }
        }
    }
    assert!(found > 1_000 && asked - found > 1_000, "{asked} {found}");
}

/// The same with the tree that the classification has of operand A.
#[test]
fn a_tree_finds_the_boundary_that_a_scan_finds() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    let (mut asked, mut found) = (0, 0);
    for lean in [0.0, 0.1] {
        for (a, b) in pairs(524_288.25, 1.0, lean) {
            budget::begin_element();
            budget::begin();
            let arr = arrange(&a, &b);
            let tree = Bvh::build(&a);
            for &tri in arr.tris_a.iter().chain(&arr.tris_b) {
                let ask = |by_tree: bool| charged(|| {
                    let c = BoundaryCentroid::new(&arr, tri).expect("within budget");
                    if by_tree { c.on_surface_in(&a, &tree) } else { c.on_surface(&a) }
                });
                let hit = ask(true);
                assert_eq!(hit, ask(false), "{lean} {tri:?}");
                asked += 1;
                found += u32::from(hit.0);
            }
        }
    }
    assert!(found > 1_000 && asked - found > 500, "{asked} {found}");
}

/// Each unit is charged in the same place, so any limit ends both searches alike.
#[test]
fn the_limit_ends_the_search_where_it_ends_the_scan() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let profile = TestProfile::new();
    let _element = budget::enter_element();
    let mut ended = 0;
    for (a, b) in pairs(0.0, 1.0, 0.0) {
        profile.set_cap(None);
        budget::begin_element();
        budget::begin();
        let arr = arrange(&a, &b);
        let comps = [&a[..]];
        let bc = BComponents::new(&comps);
        for &tri in &arr.tris_b {
            for limit in 1..8 {
                profile.set_cap(Some(limit));
                let hit = charged(|| bc.on_boundary(&arr, tri));
                assert_eq!(hit, charged(|| on_boundary_by_scan(&arr, tri, &comps, &bc)), "limit {limit} {tri:?}");
                ended += u32::from(hit.2);
            }
        }
    }
    assert!(ended > 50, "{ended}");
}
