// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The host-side ray parity (`BComponents::inside`) and the lookup of coincident
//! faces (`BComponents::surface_normal`) use a per-component BVH instead of
//! scanning every triangle of the other operand. These tests pin
//! that it is the same function: same verdict on adversarial queries, same
//! boolean output byte for byte, and less work on a large cutter.

use super::super::ray_parity::SEG_TESTS;
use super::super::{boolean, box_mesh, BoolOp, Tri};
use super::{cross3, dot3, operand_extent, point_inside, sub_f64, BComponents};
use crate::kernel::{budget, near_band::NearBand, ImplicitPoint};

thread_local! {
    /// Test-only: route the lookups of `BComponents` through the old linear scan.
    pub(super) static FORCE_LINEAR: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn linear<T>(f: impl FnOnce() -> T) -> T {
    FORCE_LINEAR.with(|c| c.set(true));
    let out = f();
    FORCE_LINEAR.with(|c| c.set(false));
    out
}

fn seg_tests<T>(f: impl FnOnce() -> T) -> (T, u64) {
    let before = SEG_TESTS.with(|c| c.get());
    let out = f();
    (out, SEG_TESTS.with(|c| c.get()) - before)
}

/// Closed prism along x over a CCW (y, z) outline, outward-wound.
fn prism_x(outline: &[[f64; 2]], x0: f64, x1: f64) -> Vec<Tri> {
    let n = outline.len();
    let cy = outline.iter().map(|o| o[0]).sum::<f64>() / n as f64;
    let cz = outline.iter().map(|o| o[1]).sum::<f64>() / n as f64;
    let mut t = Vec::new();
    for i in 0..n {
        let (a, b) = (outline[i], outline[(i + 1) % n]);
        let (a0, b0, a1, b1) = ([x0, a[0], a[1]], [x0, b[0], b[1]], [x1, a[0], a[1]], [x1, b[0], b[1]]);
        t.push([a0, b0, b1]);
        t.push([a0, b1, a1]);
        t.push([[x0, cy, cz], b0, a0]);
        t.push([[x1, cy, cz], a1, b1]);
    }
    t
}

/// A wall-like box (0.3 x 4 x 3.5) and an N-segment cylinder through its thickness.
fn wall_and_cylinder(n: usize, offset: f64) -> (Vec<Tri>, Vec<Tri>) {
    let o = offset;
    let wall = box_mesh([o, o, 0.0], [o + 0.3, o + 4.0, 3.5]);
    let outline: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let t = i as f64 / n as f64 * std::f64::consts::TAU;
            [o + 2.0 + 0.6 * t.cos(), 1.6 + 0.6 * t.sin()]
        })
        .collect();
    (wall, prism_x(&outline, o - 0.09, o + 0.39))
}

/// The cylinder of [`wall_and_cylinder`], cut off at the wall's two faces.
fn flush_cylinder(n: usize, offset: f64) -> Vec<Tri> {
    let mut cylinder = wall_and_cylinder(n, offset).1;
    for p in cylinder.iter_mut().flatten() {
        p[0] = if p[0] < offset + 0.15 { offset } else { offset + 0.3 };
    }
    cylinder
}

/// Deterministic xorshift in [0, 1).
fn rng(seed: &mut u64) -> f64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    (*seed >> 11) as f64 / (1u64 << 53) as f64
}

/// Queries that stress the BVH's pruning: random points in and around the
/// component's box, every vertex, edge midpoint and face centroid (graze and
/// on-surface cases), and points displaced from them by one ulp-scale step.
fn queries(comp: &[Tri], seed: u64) -> Vec<[f64; 3]> {
    let mut lo = [f64::MAX; 3];
    let mut hi = [f64::MIN; 3];
    for t in comp {
        for v in t {
            for k in 0..3 {
                lo[k] = lo[k].min(v[k]);
                hi[k] = hi[k].max(v[k]);
            }
        }
    }
    let mut s = seed;
    let mut q = Vec::new();
    for _ in 0..1500 {
        q.push([0, 1, 2].map(|k| lo[k] - 0.5 * (hi[k] - lo[k]) + 2.0 * (hi[k] - lo[k]) * rng(&mut s)));
    }
    for t in comp {
        let c = [0, 1, 2].map(|k| (t[0][k] + t[1][k] + t[2][k]) / 3.0);
        q.push(c);
        q.push(t[0]);
        q.push([0, 1, 2].map(|k| 0.5 * (t[0][k] + t[1][k])));
        q.push(c.map(|x| x.next_up()));
        q.push(c.map(|x| x.next_down()));
    }
    q
}

#[test]
fn host_side_bvh_parity_matches_the_linear_scan() {
    let mut cases: Vec<Vec<Tri>> = Vec::new();
    for (n, off) in [(12, 0.0), (64, 0.0), (160, 0.0), (64, 1.0e5), (64, -3.7e6)] {
        cases.push(wall_and_cylinder(n, off).1);
        cases.push(wall_and_cylinder(n, off).0);
    }
    // a tiny component far from the origin, where the tree's own pad is smallest
    cases.push(box_mesh([4.0e6, 4.0e6, 10.0], [4.0e6 + 1.0e-3, 4.0e6 + 2.0e-3, 10.0 + 1.0e-3]));
    let mut checked = 0usize;
    for (i, comp) in cases.iter().enumerate() {
        let comps: [&[Tri]; 1] = [comp.as_slice()];
        let bc = BComponents::new(&comps);
        for p in queries(comp, 0x9e37_79b9_7f4a_7c15 ^ i as u64) {
            let old = point_inside(p, comp, bc.exts[0], bc.aabbs[0]);
            let new = bc.component_inside(0, comp, p);
            assert!(old == new, "case {i}: verdict differs at {p:?} (linear {old}, bvh {new})");
            checked += 1;
        }
        assert!(bc.exts[0] == operand_extent(comp), "case {i}: extent changed");
    }
    assert!(checked > 15_000, "too few queries checked: {checked}");
}

#[test]
fn boolean_output_is_byte_identical_to_the_linear_scan() {
    let mut cases: Vec<(Vec<Tri>, Vec<Tri>)> = vec![
        wall_and_cylinder(12, 0.0),
        wall_and_cylinder(24, 0.0),
        wall_and_cylinder(24, 1.0e5),
        // flush cutter of the host's exact thickness (coplanar faces on both sides)
        (box_mesh([0.0, 0.0, 0.0], [200.0, 5500.0, 4250.0]), box_mesh([0.0, 800.0, 300.0], [200.0, 4700.0, 2200.0])),
        // a round cutter of the host's exact thickness, its caps in the host's faces
        (wall_and_cylinder(24, 0.0).0, flush_cylinder(24, 0.0)),
        (wall_and_cylinder(40, 1.0e5).0, flush_cylinder(40, 1.0e5)),
        // overlapping boxes, partly outside
        (box_mesh([0.0, 0.0, 0.0], [1.0, 1.0, 1.0]), box_mesh([0.5, 0.25, -0.5], [1.5, 0.75, 0.5])),
    ];
    let (h, c) = wall_and_cylinder(24, 0.0);
    cases.push((c, h)); // many-triangle host, box cutter
    for (i, (a, b)) in cases.iter().enumerate() {
        for op in [BoolOp::Difference, BoolOp::Union, BoolOp::Intersection] {
            let old = linear(|| boolean(a, b, op));
            let new = boolean(a, b, op);
            let bits = |m: &Vec<Tri>| m.iter().flat_map(|t| t.iter().flat_map(|v| v.iter().map(|x| x.to_bits()))).collect::<Vec<u64>>();
            assert!(bits(&old) == bits(&new), "case {i} {op:?}: output differs ({} vs {} triangles)", old.len(), new.len());
        }
    }
}

#[test]
fn host_side_classification_work_grows_subquadratically_with_the_cutter() {
    // Cutter triangles 4N: 128 -> 256 -> 512. The linear scan's work grows
    // about 4x per doubling (host fragments x cutter triangles); the BVH's about 2x.
    let work = |n: usize, lin: bool| {
        let (wall, cyl) = wall_and_cylinder(n, 0.0);
        let run = || seg_tests(|| boolean(&wall, &cyl, BoolOp::Difference)).1;
        if lin { linear(run) } else { run() }
    };
    let (w1, w2, w3) = (work(32, false), work(64, false), work(128, false));
    assert!(w2 as f64 <= 3.0 * w1 as f64, "BVH work 128->256 tris: {w1} -> {w2}");
    assert!(w3 as f64 <= 3.0 * w2 as f64, "BVH work 256->512 tris: {w2} -> {w3}");
    // The linear baseline grows ~4x per doubling, so the ratios above discriminate,
    // and at 512 cutter triangles the BVH does a small fraction of its work.
    let (l2, l3) = (work(64, true), work(128, true));
    assert!(l3 as f64 >= 3.5 * l2 as f64, "the linear baseline should grow ~4x ({l2} -> {l3}); the test no longer discriminates");
    assert!(w3 * 8 < l3, "BVH work {w3} not well below the linear scan's {l3} at 512 cutter triangles");
}

/// Points on, just within, just outside and well off the near band of every face
/// of `comp`, and of its edges and corners.
fn beside_faces(comp: &[Tri], band: &NearBand) -> Vec<([f64; 3], [f64; 3])> {
    let mut points = Vec::new();
    for t in comp {
        let n = cross3(sub_f64(t[1], t[0]), sub_f64(t[2], t[0]));
        let len = dot3(n, n).sqrt();
        for w in [[1.0, 1.0, 1.0], [1.0, 0.0, 0.0], [0.98, 0.01, 0.01]] {
            let sum = w[0] + w[1] + w[2];
            for bands in [0.0, 0.95, -0.95, 1.05, 4.0] {
                let gap = bands * band.scaled_band2(n, len * len).sqrt() / (len * len);
                let c = [0, 1, 2].map(|k| (w[0] * t[0][k] + w[1] * t[1][k] + w[2] * t[2][k]) / sum + gap * n[k]);
                points.push((c, n));
                points.push((c, n.map(|x| -x)));
            }
        }
    }
    points
}

#[test]
fn coincident_faces_are_those_of_the_linear_scan() {
    let _caps = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let _element = budget::enter_element();
    budget::begin();
    // A strip of slivers, down to far less than a float step in height.
    let strip = (0..60).map(|i| {
        let (x, h) = (f64::from(i) * 7.0, 0.5f64.powi(i));
        [[x, 1.0 / 3.0, 2.0 / 3.0], [x + 7.1, 1.0 / 3.0 + 0.7, 2.0 / 3.0 + 0.3], [x + 3.3, 1.0 / 3.0 + 0.3 + h, 2.0 / 3.0 + 0.1]]
    });
    let mut cases = vec![strip.collect::<Vec<Tri>>()];
    for offset in [0.0, 1.0e3, 1.0e5, -3.7e6] {
        cases.push(wall_and_cylinder(24, offset).1);
        // Two in one component: which of the faces comes first matters.
        let mut twice = flush_cylinder(12, offset);
        twice.extend(flush_cylinder(12, offset).iter().map(|t| [t[0], t[2], t[1]]));
        cases.push(twice);
    }
    let (mut found, mut looked_at, mut all) = (0usize, 0usize, 0usize);
    for (i, comp) in cases.iter().enumerate() {
        let comps: [&[Tri]; 1] = [comp.as_slice()];
        let bc = BComponents::new(&comps);
        let band = NearBand::from_tris(comp);
        for (c, n) in beside_faces(comp, &band) {
            // A small triangle around `c`, square to `n`.
            let len = dot3(n, n).sqrt();
            let side = cross3(n, if n[0].abs() < 0.6 * len { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] });
            let up = cross3(n, side);
            let size = 1.0e-4 / dot3(side, side).sqrt();
            let own: Tri = [(1.0, 0.0), (-0.5, 0.8), (-0.5, -0.8)]
                .map(|(a, b)| [0, 1, 2].map(|k| c[k] + size * (a * side[k] + b * up[k] / len)));
            let exact = own.map(ImplicitPoint::Explicit);
            let look = || {
                let normal = bc.surface_normal(c, n, &own, exact.each_ref(), &[band]);
                (normal.map(|n| n.map(f64::to_bits)), bc.only_opposed(c, n, &own, exact.each_ref(), &[band]))
            };
            let (old, new) = (linear(look), look());
            assert_eq!(old, new, "case {i}: the lookup at {c:?} along {n:?} differs");
            found += usize::from(new.0.is_some());
            // The cylinder at the origin. A sliver is looked at everywhere, and
            // far out the near band is as wide as the cylinder.
            if i == 1 {
                let faces = bc.faces_near(0, comp, c, &band);
                (looked_at, all) = (looked_at + faces.len(), all + comp.len());
                bc.done_with(faces);
            }
        }
    }
    assert!(!budget::tripped());
    assert!(found > 4_000, "only {found} lookups found a face");
    assert!(looked_at * 6 < all, "{looked_at} of {all} triangles looked at");
}
