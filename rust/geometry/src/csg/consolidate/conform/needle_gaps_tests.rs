// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::consolidate::{conform::count_open_boundary_edges_at, tri_is_needle};

/// The flange corner of beam #796414 in `S_Office`, in millimetres: `A`-`B` is the
/// short piece of the cut's rim, `C` the far corner, `D` closes the solid.
const A: [f64; 3] = [125.0, -125.0, 4577.585];
const B: [f64; 3] = [125.0, -124.573, 4577.722];
const C: [f64; 3] = [125.0, -99.7, 125.001];
const D: [f64; 3] = [-125.0, -110.0, 2000.0];

fn needle(v: [[f64; 3]; 3]) -> Needle {
    (v.map(Point3::from), Vector3::x())
}

fn mesh(tris: &[[[f64; 3]; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for t in tris {
        let base = mesh.vertex_count() as u32;
        for p in t {
            mesh.add_vertex(Point3::from(*p), Vector3::x());
        }
        mesh.add_triangle(base, base + 1, base + 2);
    }
    mesh
}

fn open_edges(mesh: &Mesh) -> usize {
    count_open_boundary_edges_at(mesh, 1.0e4)
}

#[test]
fn a_needle_whose_three_edges_are_open_closes_the_gap() {
    let gap = needle([A, C, B]);
    assert!(tri_is_needle(&gap.0));
    let mut output = mesh(&[[A, B, D], [B, C, D], [C, A, D]]);
    assert_eq!(open_edges(&output), 3);

    put_back(&mut output, &[gap]);

    assert_eq!((output.triangle_count(), open_edges(&output)), (4, 0));
}

/// Two buckets lift the same corner from different bases.
#[test]
fn a_neighbour_a_few_steps_off_still_counts() {
    let near = |p: [f64; 3]| [p[0], p[1], f64::from((p[2] as f32).next_up())];
    let mut output = mesh(&[[A, B, D], [near(B), near(C), D], [near(C), near(A), D]]);

    put_back(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.triangle_count(), 4);
}

/// The original case: the neighbour has only one of the two rim vertices.
#[test]
fn a_needle_no_neighbour_waits_for_stays_out() {
    let mut output = mesh(&[[A, C, D], [C, A, D]]);
    let before = output.indices.clone();

    put_back(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.indices, before);
}

/// The rim is open, but one long edge already has both its triangles.
#[test]
fn a_needle_never_becomes_the_third_triangle_on_an_edge() {
    let mut output = mesh(&[[A, B, D], [B, C, D], [C, A, D], [A, C, D]]);

    put_back(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.triangle_count(), 4);
}

/// Side by side, two needles close one gap, and neither closes it alone.
#[test]
fn neighbouring_needles_close_a_gap_together() {
    let e = [125.0, -125.0 + 0.2, 4577.585 + 0.137 / 0.427 * 0.2];
    let pair = [needle([A, C, e]), needle([e, C, B])];
    let sides = [[A, e, D], [e, B, D], [B, C, D], [C, A, D]];
    let mut output = mesh(&sides);
    put_back(&mut output, &pair);
    assert_eq!((output.triangle_count(), open_edges(&output)), (6, 0));

    let mut output = mesh(&sides);
    put_back(&mut output, &pair[..1]);
    assert_eq!(output.triangle_count(), 4);
}
