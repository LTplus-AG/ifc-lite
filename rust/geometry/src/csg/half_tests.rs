// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A sliver at a right angle to a layer boundary belongs to one half (#14768).
//! At 1000 m from the origin a corner up to 0.24 mm from the plane is on it.

use crate::csg::{ClippingProcessor, Plane};
use crate::mesh::Mesh;
use crate::{Point3, Vector3};
use std::collections::BTreeMap;

const STEP: f32 = 0.000_122_070_31;

fn halves(mesh: &Mesh, x: f64) -> [Mesh; 2] {
    let plane = Plane::new(Point3::new(x, 0., 0.), Vector3::x());
    [plane, plane.reversed()].map(|plane| ClippingProcessor::new().clip_half(mesh, &plane).unwrap())
}

fn area(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
                let p = &mesh.positions[i as usize * 3..][..3];
                Vector3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2]))
            });
            (b - a).cross(&(c - a)).norm() / 2.
        })
        .sum()
}

/// Edges that are not used equally often in both directions, by exact position.
fn unmatched<'a>(meshes: impl IntoIterator<Item = &'a Mesh>) -> usize {
    let mut edges: BTreeMap<_, i32> = BTreeMap::new();
    for mesh in meshes {
        for t in mesh.indices.chunks_exact(3) {
            let k = [t[0], t[1], t[2]].map(|i| [0, 1, 2].map(|c| mesh.positions[i as usize * 3 + c].to_bits()));
            for (a, b) in [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])] {
                *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
    }
    edges.values().filter(|n| **n != 0).count()
}

/// A bar of 1 m x 1 m along x, wound outward, with corners at every `stations`.
fn bar(stations: &[f32]) -> Mesh {
    let mut mesh = Mesh::new();
    for x in stations {
        mesh.positions.extend([*x, 0., 0., *x, 1., 0., *x, 1., 1., *x, 0., 1.]);
    }
    let last = (stations.len() as u32 - 1) * 4;
    mesh.indices = vec![0, 2, 1, 0, 3, 2, last, last + 1, last + 2, last, last + 2, last + 3];
    for s in (0..last).step_by(4) {
        for a in 0..4 {
            let b = (a + 1) % 4;
            mesh.indices.extend([s + a, s + b, s + 4 + b, s + a, s + 4 + b, s + 4 + a]);
        }
    }
    mesh
}

#[test]
fn issue_14768_a_sliver_across_a_boundary_is_kept_by_one_half() {
    let mut sliver = Mesh::new();
    sliver.positions = vec![1000., 0., 0., 1000. + STEP, 0., 0., 1000., 1., 0.];
    sliver.indices = vec![0, 1, 2];
    // The boundary beside it, through it, through its middle and on its far side.
    for offset in [-0.5, 0., 1. / 3., 0.5, 1., 1.5] {
        let kept = halves(&sliver, 1000. + f64::from(STEP) * offset);
        let total: f64 = kept.iter().map(area).sum();
        assert!((total / area(&sliver) - 1.).abs() < 1e-9, "boundary at {offset}: {total}");
    }
}

#[test]
fn issue_14768_a_closed_layer_beside_a_boundary_keeps_its_slivers() {
    // The boundary runs within its tolerance of the end the slivers are at, also
    // where most of a sliver is on the other side of it.
    for offset in [-1e-4, 0., 1e-4, 2e-4] {
        for (stations, x, layer) in [
            ([1000., 1000. + STEP, 1004.], 1000. + offset, 0),
            ([996., 1000. - STEP, 1000.], 1000. - offset, 1),
        ] {
            let bar = bar(&stations);
            assert_eq!(unmatched([&bar]), 0);
            let kept = halves(&bar, x);
            assert_eq!(kept[layer].triangle_count(), bar.triangle_count(), "boundary at {x}");
            assert_eq!(unmatched([&kept[layer]]), 0, "boundary at {x}");
            assert!(kept[1 - layer].is_empty(), "boundary at {x}");
        }
    }
}

#[test]
fn issue_14768_two_layers_still_make_up_the_whole_bar() {
    let bar = bar(&[996., 1000., 1000. + STEP, 1004.]);
    for offset in [-1e-4, 0., 0.5 * f64::from(STEP), 1e-4, 2e-4] {
        let kept = halves(&bar, 1000. + offset);
        assert!(kept.iter().all(|half| !half.is_empty()));
        assert_eq!(unmatched(&kept), 0, "boundary at {offset}");
        let total: f64 = kept.iter().map(area).sum();
        assert!((total - area(&bar)).abs() < 1e-5, "boundary at {offset}: {total}");
    }
}

/// Two meshes in one.
fn together(first: &Mesh, second: &Mesh) -> Mesh {
    let mut both = first.clone();
    let from = first.positions.len() as u32 / 3;
    both.positions.extend(&second.positions);
    both.indices.extend(second.indices.iter().map(|i| from + i));
    both
}

#[test]
fn issue_14768_bodies_that_touch_at_a_boundary_keep_their_own_slivers() {
    for (first, second) in [
        // They touch along one edge, and the slivers are on either side of it.
        ([996., 1000. - STEP, 1000.], [1000., 1000. + STEP, 1004.]),
        // Their slivers lie on each other, so four triangles share every outer edge.
        ([996., 1000., 1000. + STEP], [1000., 1000. + STEP, 1004.]),
    ] {
        let (first, mut second) = (bar(&first), bar(&second));
        second.positions.chunks_exact_mut(3).for_each(|p| p[1] += 1.);
        for host in [together(&first, &second), together(&second, &first)] {
            assert_eq!(unmatched([&host]), 0);
            let kept = halves(&host, 1000. + 0.5 * f64::from(STEP));
            for (n, half) in kept.iter().enumerate() {
                assert_eq!(half.triangle_count(), first.triangle_count(), "half {n}");
                assert_eq!(unmatched([half]), 0, "half {n}");
            }
        }
    }
}

#[test]
fn issue_14768_a_thin_wedge_is_not_two_faces_on_each_other() {
    // 0.05 mm thick over 100 m. Its thin end is at the boundary, beside a box.
    let mut wedge = Mesh::new();
    for z in [0., 1.] {
        for (x, y) in [(1000., 0.), (1100., -0.000_05), (1100., 0.), (1000. + STEP, 0.)] {
            wedge.positions.extend([x, y, z]);
        }
    }
    wedge.indices = vec![0, 3, 1, 1, 3, 2, 4, 5, 7, 5, 6, 7];
    for a in 0..4 {
        let b = (a + 1) % 4;
        wedge.indices.extend([a, b, b + 4, a, b + 4, a + 4]);
    }
    let mut block = bar(&[996., 1000.]);
    block.positions.chunks_exact_mut(3).for_each(|p| p[1] -= 1.);
    for host in [together(&wedge, &block), together(&block, &wedge)] {
        assert_eq!(unmatched([&host]), 0);
        let kept = halves(&host, 1000. + 0.5 * f64::from(STEP));
        for (n, (half, body)) in kept.iter().zip([&wedge, &block]).enumerate() {
            assert_eq!(half.triangle_count(), body.triangle_count(), "half {n}");
            assert_eq!(unmatched([half]), 0, "half {n}");
        }
    }
}

#[test]
fn issue_14768_a_stray_face_at_an_edge_does_not_split_a_strip() {
    let bar = bar(&[1000., 1000. + STEP, 1004.]);
    let mut stray = Mesh::new();
    stray.positions = vec![1000., 0., 0., 1000., 0., 1., 999., -1., 0.];
    stray.indices = vec![0, 1, 2];
    for turned in [false, true] {
        if turned {
            stray.indices.swap(0, 1);
        }
        for host in [together(&bar, &stray), together(&stray, &bar)] {
            let [front, behind] = halves(&host, 1000. + 0.5 * f64::from(STEP));
            assert_eq!(front.triangle_count(), bar.triangle_count(), "turned: {turned}");
            assert_eq!(unmatched([&front]), 0, "turned: {turned}");
            assert_eq!(behind.triangle_count(), 1, "turned: {turned}");
        }
    }
}

#[test]
fn issue_14768_bodies_that_share_a_face_and_overlap_stay_closed() {
    let [mut narrow, mut wide] = [[1000., 1000. + STEP, 1004.], [1000., 1000. + STEP, 1000.2]].map(|x| bar(&x));
    narrow.positions.chunks_exact_mut(3).for_each(|p| p[1] *= 0.2);
    wide.positions.chunks_exact_mut(3).for_each(|p| p[1] *= 2.);
    for host in [together(&narrow, &wide), together(&wide, &narrow)] {
        let [front, behind] = halves(&host, 1000. + 0.5 * f64::from(STEP));
        assert_eq!(front.triangle_count(), host.triangle_count());
        assert_eq!(unmatched([&front]), 0);
        assert!(behind.is_empty());
    }
}
