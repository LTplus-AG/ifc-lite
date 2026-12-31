// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Only the source cleanup keeps a small part made of slivers (#14344).

use super::collinear_cap_prism;
use crate::Mesh;

/// How many triangles a fan has that draws a 1 mm disc in slivers alone.
const FAN: u32 = 256;

/// Such a disc, 5 m from the bodies of these tests.
fn disc() -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions.extend([-5.0, 0.0, 0.0]);
    for k in 0..FAN {
        let (sin, cos) = (std::f64::consts::TAU * f64::from(k) / f64::from(FAN)).sin_cos();
        mesh.positions.extend([(-5.0 + 0.0005 * cos) as f32, (0.0005 * sin) as f32, 0.0]);
        mesh.indices.extend([0, k + 1, (k + 1) % FAN + 1]);
    }
    mesh.normals = [0.0, 0.0, 1.0].repeat(mesh.vertex_count());
    mesh
}

/// The cleanup before a cut and the one of its steps drop the disc and treat the
/// body beside it as if it stood alone: what they did before #14344. That holds
/// for the last resort of the first one too, where every sliver goes.
#[test]
fn issue_14344_the_cleanups_of_a_cut_keep_no_small_part() {
    type Cleanup = fn(&mut Mesh);
    let cleanups: [(Cleanup, bool); 3] = [
        (Mesh::clean_degenerate_exact_indexed, false),
        (Mesh::clean_degenerate_by_splits, false),
        (Mesh::clean_degenerate_watertight, true),
    ];
    let small = disc();
    let first = small.vertex_count() as u32;
    // With the copied edge the first cleanup finds no split and drops every sliver.
    for copied_cap_edge in [false, true] {
        let body = collinear_cap_prism(0.0, copied_cap_edge);
        for (k, (clean, stays)) in cleanups.into_iter().enumerate() {
            let mut alone = body.clone();
            clean(&mut alone);
            if k == 0 {
                let mut every_sliver = body.clone();
                every_sliver.clean_degenerate();
                assert_eq!(alone.indices == every_sliver.indices, copied_cap_edge, "premise: the last resort");
            }
            let mut both = small.clone();
            both.positions.extend(&body.positions);
            both.normals.extend(&body.normals);
            both.indices.extend(body.indices.iter().map(|i| i + first));
            clean(&mut both);
            let mut expected = if stays { small.indices.clone() } else { Vec::new() };
            expected.extend(alone.indices.iter().map(|i| i + first));
            assert_eq!(both.indices, expected, "cleanup {k}, copied edge {copied_cap_edge}");
        }
    }
}

type Triangle = [[f32; 3]; 3];

/// What the cleanup leaves of a part, by position: its triangles in any order,
/// each from its smallest corner.
fn left_of(triangles: &[Triangle]) -> Vec<[[u32; 3]; 3]> {
    let mut mesh = Mesh::new();
    for corner in triangles.iter().flatten() {
        mesh.indices.push(mesh.vertex_count() as u32);
        mesh.positions.extend(corner);
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    mesh.clean_degenerate_watertight();
    let corner = |&i: &u32| [0, 1, 2].map(|axis| (mesh.positions[3 * i as usize + axis] + 0.0).to_bits());
    let mut left: Vec<[[u32; 3]; 3]> = mesh
        .indices
        .chunks_exact(3)
        .map(|t| {
            let t = [corner(&t[0]), corner(&t[1]), corner(&t[2])];
            let first = (0..3).min_by_key(|&k| t[k]).unwrap();
            [0, 1, 2].map(|k| t[(first + k) % 3])
        })
        .collect();
    left.sort_unstable();
    left
}

/// The same part with its triangles and their corners in other orders: every
/// order there is for a small part, a selection for a larger one.
fn orders(part: &[Triangle]) -> Vec<Vec<Triangle>> {
    if part.len() <= 5 {
        return part.iter().fold(vec![Vec::new()], |shorter, triangle| {
            let longer = |order: &Vec<Triangle>, at: usize, first: usize| {
                let (mut order, mut triangle) = (order.clone(), *triangle);
                triangle.rotate_left(first);
                order.insert(at, triangle);
                order
            };
            let places = |order: &Vec<Triangle>| (0..=order.len()).flat_map(|at| [(at, 0), (at, 1), (at, 2)]);
            shorter.iter().flat_map(|o| places(o).map(move |(at, first)| longer(o, at, first))).collect()
        });
    }
    let mut all = Vec::new();
    for first in 0..part.len() {
        for reverse in [false, true] {
            let mut order = part.to_vec();
            order.rotate_left(first);
            if reverse {
                order[1..].reverse();
            }
            for corner in 0..3 {
                // All triangles from that corner, and only the first one.
                for turned in [part.len(), 1] {
                    let mut order = order.clone();
                    order[..turned].iter_mut().for_each(|triangle| triangle.rotate_left(corner));
                    all.push(order);
                }
            }
        }
    }
    all
}

/// How the file orders the triangles of a part, and the corners of each, does
/// not decide whether the part is wide enough to stay.
#[test]
fn issue_14344_the_order_of_the_triangles_decides_nothing() {
    let mm = |p: [f32; 3]| p.map(|v| v * 0.001);
    let um = |p: [f32; 3]| p.map(|v| v * 0.000001);
    // A bent strip: 29.85 um wide measured from one end, 15.15 um from the other.
    let [a, b, m, n, e, f] =
        [[0.0, 0.0, 0.0], [0.0, 0.015, 0.0], [1.0, 0.015, 0.0], [1.0, 0.030, 0.0], [100.0, 0.0, 0.0], [100.0, 0.015, 0.0]].map(mm);
    let strip = vec![[a, m, b], [b, m, n], [m, e, n], [n, e, f]];
    // -0 is the same place as 0.
    let minus = |p: [f32; 3]| if p == b { [-0.0, p[1], p[2]] } else { p };
    let signed: Vec<Triangle> = strip.iter().map(|triangle| triangle.map(minus)).collect();
    assert_eq!(left_of(&signed), left_of(&strip), "a corner at -0");
    // S has the smallest x, and from S both far corners are equally far.
    let s = mm([-0.0000005, 0.0075, 0.0]);
    let [to_e, to_f] = [e, f].map(|p| (0..3).map(|k| (f64::from(p[k]) - f64::from(s[k])).powi(2)).sum::<f64>());
    assert!(s[0] < 0.0 && to_e == to_f, "premise: E and F are equally far from S");
    let tied = vec![[s, a, m], [s, m, b], [b, m, n], [m, e, n], [f, n, e]];
    // A closed wire of 100 mm: two flat ends, a tube between them.
    let [wa, wb, we, wf] = [[0.0, 0.0, 0.0], [0.0, 14.0, 0.0], [100000.0, 0.0, 0.0], [100000.0, 14.0, 0.0]].map(um);
    let ring = |x: f32, y: f32| -> [[f32; 3]; 8] {
        std::array::from_fn(|k| {
            let (sin, cos) = (std::f32::consts::FRAC_PI_4 * k as f32).sin_cos();
            um([x, y + 15.0 * cos, 15.0 * sin])
        })
    };
    let (left, right) = (ring(10000.0, 12.6), ring(90000.0, 1.4));
    let mut wire = vec![[wa, left[2], wb], [wb, left[6], wa], [wf, right[2], we], [we, right[6], wf]];
    for k in 0..8 {
        let j = (k + 1) % 8;
        let (p, q) = if [0, 1, 6, 7].contains(&k) { (wb, wf) } else { (wa, we) };
        wire.extend([[left[k], left[j], right[j]], [left[k], right[j], right[k]], [p, left[j], left[k]], [q, right[k], right[j]]]);
    }
    let mut edges = rustc_hash::FxHashMap::<_, i32>::default();
    for t in &wire {
        for (from, to) in [(0, 1), (1, 2), (2, 0)] {
            let (from, to) = (t[from].map(f32::to_bits), t[to].map(f32::to_bits));
            *edges.entry((from.min(to), from.max(to))).or_default() += if from < to { 1 } else { -1 };
        }
    }
    assert!(edges.len() == 54 && edges.values().all(|&n| n == 0), "premise: the wire is closed");
    // A square has two longest lines, and over each its width is 0.7 of its side.
    let square = |side: f32| -> Vec<Triangle> {
        let rim = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(|[x, y]: [f32; 2]| [x * side / 65536.0, y * side / 65536.0, 0.0]);
        (0..4).map(|k| [[0.0; 3], rim[k], rim[(k + 1) % 4]]).collect()
    };
    let cases = [
        ("bent strip", strip, None),
        ("bent strip with equal distances", tied, None),
        ("closed wire", wire, None),
        ("just wide enough", square(1.42), Some(true)),
        ("just too narrow", square(1.40), Some(false)),
    ];
    for (name, part, stays) in cases {
        let expected = left_of(&part);
        assert!([0, part.len()].contains(&expected.len()), "{name}: all of it or nothing, not {}", expected.len());
        if let Some(stays) = stays {
            assert_eq!(!expected.is_empty(), stays, "{name}");
        }
        let orders = orders(&part);
        assert!(orders.len() >= 400, "premise: {name} in many orders, not {}", orders.len());
        let differ = orders.iter().filter(|order| left_of(order) != expected).count();
        assert_eq!(differ, 0, "{name}: orders with another result");
    }
}

/// Even when two kept triangles meet on an edge of a sliver patch (so edge
/// parity matches), the patch is joined to kept geometry and still goes.
#[test]
fn issue_14344_sliver_patch_touching_two_kept_triangles_still_goes() {
    let mut mesh = disc();
    let base = mesh.vertex_count() as u32;
    // Center is vertex 0 (-5.0, 0.0, 0.0); rim[0] is vertex 1 (-4.9995, 0.0, 0.0).
    // Two kept triangles (447 um high) share the radial edge (0, 1).
    mesh.positions.extend([-5.0, 0.0, 0.001, -5.0, 0.0, -0.001]);
    mesh.normals.extend([0.0, 1.0, 0.0, 0.0, -1.0, 0.0]);
    mesh.indices.extend([0, 1, base, 1, 0, base + 1]);
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices, [0, 1, base, 1, 0, base + 1]);
}
