// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Operands as bake gives them to a kernel, and what a result is measured by.

use std::collections::BTreeMap;

use ifcx_param::kernel::Mesh;

/// The points of ifcx-param's circles.
const RING: u32 = 32;

pub fn block([x0, y0, z0]: [f64; 3], [x1, y1, z1]: [f64; 3]) -> Mesh {
    prism(&[[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1)
}

/// A cylinder standing on `foot`.
pub fn cylinder([x, y, z]: [f64; 3], radius: f64, height: f64) -> Mesh {
    let ring: Vec<_> = (0..RING)
        .map(|k| {
            let angle = std::f64::consts::TAU * f64::from(k) / f64::from(RING);
            [x + radius * angle.cos(), y + radius * angle.sin()]
        })
        .collect();
    prism(&ring, z, z + height)
}

/// The area of a circle's ring.
pub fn ngon_area(radius: f64) -> f64 {
    let n = f64::from(RING);
    n / 2.0 * radius * radius * (std::f64::consts::TAU / n).sin()
}

/// A counter-clockwise convex outline from `z0` to `z1`.
fn prism(outline: &[[f64; 2]], z0: f64, z1: f64) -> Mesh {
    let n = outline.len() as u32;
    let level = |z: f64| outline.iter().map(move |&[x, y]| [x, y, z]);
    let mut mesh = Mesh {
        points: level(z0).chain(level(z1)).collect(),
        triangles: Vec::new(),
    };
    for k in 1..n - 1 {
        mesh.triangles
            .extend([[0, k + 1, k], [n, n + k, n + k + 1]]);
    }
    for k in 0..n {
        let next = (k + 1) % n;
        mesh.triangles
            .extend([[k, next, n + next], [k, n + next, n + k]]);
    }
    mesh
}

/// `mesh` turned about the x, the y and then the z axis.
pub fn turned(mesh: &Mesh, angles: [f64; 3]) -> Mesh {
    let mut mesh = mesh.clone();
    for (axis, angle) in angles.into_iter().enumerate() {
        let (sin, cos) = angle.sin_cos();
        let [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
        for p in &mut mesh.points {
            [p[u], p[v]] = [p[u] * cos - p[v] * sin, p[u] * sin + p[v] * cos];
        }
    }
    mesh
}

pub fn volume(mesh: &Mesh) -> f64 {
    let Some(&origin) = mesh.points.first() else {
        return 0.0;
    };
    let corner = |i: u32| {
        let p = mesh.points[i as usize];
        [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]
    };
    let six: f64 = mesh
        .triangles
        .iter()
        .map(|&[a, b, c]| {
            let [a, b, c] = [corner(a), corner(b), corner(c)];
            a[0] * (b[1] * c[2] - b[2] * c[1])
                + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum();
    six / 6.0
}

/// Every edge runs as often one way as the other, no triangle names a point twice, and the faces
/// look outwards.
pub fn assert_closed(mesh: &Mesh) {
    let mut edges: BTreeMap<(u32, u32), i32> = BTreeMap::new();
    for &[a, b, c] in &mesh.triangles {
        assert!(a != b && b != c && c != a, "a triangle names a point twice");
        for (from, to) in [(a, b), (b, c), (c, a)] {
            *edges.entry((from.min(to), from.max(to))).or_default() +=
                if from < to { 1 } else { -1 };
        }
    }
    let open = edges.values().filter(|&&n| n != 0).count();
    assert_eq!(open, 0, "open edges of {}", edges.len());
    assert!(volume(mesh) >= 0.0, "the faces look inwards");
}
