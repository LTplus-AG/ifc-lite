// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A mitred steel section: the sloped end of a column, cut by a closed solid of
//! nearly the same section.

use ifc_lite_geometry::kernel::{mesh_bridge::subtract, mesh_volume::mesh_volume};
use ifc_lite_geometry::{triangulate_polygon, Mesh, Point2};
use std::collections::HashMap;

/// Edges that are not paired with their reverse, at exact `f32` positions.
fn exact_open_edges(mesh: &Mesh) -> usize {
    let key = |i: u32| {
        let at = i as usize * 3;
        [0, 1, 2].map(|axis| mesh.positions[at + axis].to_bits())
    };
    let mut edges: HashMap<_, i64> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *edges.entry((key(a), key(b))).or_insert(0) += 1;
            *edges.entry((key(b), key(a))).or_insert(0) -= 1;
        }
    }
    edges.values().filter(|&&uses| uses != 0).count()
}

/// A closed prism over `ring` from z = `bottom` to z = `top(y)`, with the caps
/// triangulated the way the router triangulates a profile.
fn prism(ring: &[[f64; 2]], bottom: f64, top: impl Fn(f64) -> f64) -> Mesh {
    let points: Vec<_> = ring.iter().map(|p| Point2::new(p[0], p[1])).collect();
    let cap = triangulate_polygon(&points).unwrap();
    let n = ring.len() as u32;
    let vertex = |p: &[f64; 2], z: f64| [p[0] as f32, p[1] as f32, z as f32];
    let mut vertices: Vec<_> = ring.iter().map(|p| vertex(p, bottom)).collect();
    vertices.extend(ring.iter().map(|p| vertex(p, top(p[1]))));
    let mut faces = Vec::new();
    for t in cap.chunks_exact(3) {
        let [a, b, c] = [t[0] as u32, t[1] as u32, t[2] as u32];
        faces.extend([[a, c, b], [a + n, b + n, c + n]]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        faces.extend([[i, j, j + n], [i, j + n, i + n]]);
    }
    let mut mesh = Mesh::new();
    mesh.positions = vertices.concat();
    mesh.normals = [0.0, 0.0, 1.0].repeat(vertices.len());
    mesh.indices = faces.concat();
    mesh
}

/// A 3 m steel column in millimetres, cut off at a slope by a closed solid of
/// the same section that is 0.0001 mm slimmer, as CAD programs write it. Some
/// corners of a cutter face were welded onto the column's face and others were
/// not, and the cut kept a loose sheet of the flange. The volume is the section
/// times what is left of the height at its centroid, y = 0.
#[test]
fn a_mitre_cut_by_a_slightly_slimmer_section_is_closed() {
    let section = |flange: f64, inner: f64| {
        let web = 7.65;
        [
            [-flange, -flange], [flange, -flange], [flange, -inner], [web, -inner],
            [web, inner], [flange, inner], [flange, flange], [-flange, flange],
            [-flange, inner], [-web, inner], [-web, -inner], [-flange, -inner],
        ]
    };
    let host = prism(&section(125.0003, 99.7003), 0.0, |_| 3000.0);
    let cutter = prism(&section(125.0002, 99.7002), -0.01, |y| 87.52 - 0.7 * y);
    for (name, mesh) in [("host", &host), ("cutter", &cutter)] {
        assert_eq!(exact_open_edges(mesh), 0, "the {name} is closed");
        assert!(mesh_volume(mesh) > 0.0, "the {name} faces outward");
    }

    let cut = subtract(&host, &cutter);

    assert_eq!(exact_open_edges(&cut), 0, "the cut is closed");
    let area = 2.0 * 250.0006 * (125.0003 - 99.7003) + 2.0 * 7.65 * 2.0 * 99.7003;
    let expected = area * (3000.0 - 87.52);
    let volume = mesh_volume(&cut);
    assert!((volume / expected - 1.0).abs() < 1e-5, "volume {volume}, expected {expected}");
}
