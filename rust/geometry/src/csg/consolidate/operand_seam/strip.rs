// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! On the end of S_Office #92642, a 15 mm subdivision faces an edge
//! 3835 mm long across a 0.054 mm strip. Both diagonals leave a low ear.
//! Subdivide the opposite edge and its other incident face together. Only
//! two parallel axis-aligned rails qualify, so the new vertices are exactly
//! on that edge even after f32 rounding. Never move an existing corner.

use super::{clears_grid, v3, Mesh, MAX_FACES};

type Point = [f32; 3];
type Tri = [u32; 3];

pub(super) fn repair(mesh: &mut Mesh, scale: f32) {
    if !mesh.restored_needles.is_empty() || mesh.normals.len() != mesh.positions.len() {
        return;
    }
    // Both loops are bounded by the small operand limit. Each successful
    // replacement removes a low ear and creates only grid-safe triangles.
    let mut i = 0;
    while i < mesh.triangle_count() && mesh.triangle_count() + 4 <= MAX_FACES {
        let points = mesh.positions.as_chunks::<3>().0;
        let mut tri = mesh.indices.as_chunks::<3>().0[i];
        if !clears_grid(tri.map(|v| points[v as usize].map(|x| x * scale))) {
            for _ in 0..3 {
                tri.rotate_left(1);
                let [a, b, c] = tri.map(|v| points[v as usize]);
                let Some(axis) = (0..3).find(|&k| b[k] != c[k]) else {
                    continue;
                };
                if !(0..3).all(|k| k == axis || b[k] == c[k]) {
                    continue;
                }
                if let Some(next) = subdivide(mesh, scale, axis, [a, b, c]) {
                    *mesh = next;
                    break;
                }
            }
        }
        i += 1;
    }
}

fn subdivide(mesh: &Mesh, scale: f32, axis: usize, [a, b, c]: [Point; 3]) -> Option<Mesh> {
    let points = mesh.positions.as_chunks::<3>().0;
    let p = |v: u32| points[v as usize];
    let z = |v: u32| p(v)[axis];
    let along = |v, base: Point| (0..3).all(|k| k == axis || p(v)[k] == base[k]);
    let faces = mesh.indices.as_chunks::<3>().0;
    let mut strip = Vec::new();
    let mut left = Vec::new();
    let mut right = Vec::new();
    for (i, &tri) in faces.iter().enumerate() {
        if !tri.iter().all(|&v| along(v, a) || along(v, b)) {
            continue;
        }
        if strip.len() == 3 {
            return None;
        }
        strip.push(i);
        for v in tri {
            let rail = if along(v, a) { &mut left } else { &mut right };
            if !rail.iter().any(|&u| p(u) == p(v)) {
                rail.push(v);
            }
        }
    }
    if left.len() != 2 || !(2..=3).contains(&right.len()) || strip.len() != right.len() {
        return None;
    }
    let direction = (c[axis] - b[axis]).signum();
    let order = |&u: &u32, &v: &u32| (z(u) * direction).total_cmp(&(z(v) * direction));
    left.sort_by(order);
    right.sort_by(order);
    let (lo, hi) = (left[0], left[1]);
    if (z(right[0]) - z(lo)) * direction < 0.0 || (z(hi) - z(*right.last()?)) * direction < 0.0 {
        return None;
    }

    // Require the exact directed perimeter, cancelling internal edges.
    let mut rim = vec![
        (p(hi), p(lo)),
        (p(lo), p(right[0])),
        (p(*right.last()?), p(hi)),
    ];
    rim.extend(right.windows(2).map(|w| (p(w[0]), p(w[1]))));
    let normal = |[u, v, w]: [Point; 3]| {
        v3::tri_normal(u.map(f64::from), v.map(f64::from), w.map(f64::from))
    };
    let outward = normal([a, b, c]);
    for &i in &strip {
        let [u, v, w] = faces[i].map(p);
        if v3::dot(outward, normal([u, v, w])) <= 0.0 {
            return None;
        }
        for edge in [(u, v), (v, w), (w, u)] {
            if let Some(j) = rim.iter().position(|e| *e == edge) {
                rim.swap_remove(j);
            } else {
                rim.push((edge.1, edge.0));
            }
        }
    }
    if !rim.is_empty() {
        return None;
    }
    // Find the other normal copy, including across a sharp crease.
    let (other, [u, v, w]) = faces.iter().enumerate().find_map(|(i, &face)| {
        let mut t = face;
        t.rotate_left(face.iter().position(|&j| p(j) == p(lo))?);
        (p(t[1]) == p(hi) && !strip.contains(&i)).then_some((i, t))
    })?;
    let mut next = mesh.clone();
    let mut add = |xyz: Point, copy: u32| {
        let id = next.vertex_count() as u32;
        next.positions.extend(xyz);
        next.normals
            .extend(mesh.normals.as_chunks::<3>().0[copy as usize]);
        id
    };
    let mut side: Vec<Tri> = Vec::new();
    let mut across: Vec<Tri> = Vec::new();
    let (mut l, mut r) = (lo, u);
    for pair in right.windows(2) {
        let (x, y) = (z(pair[0]), z(pair[1]));
        // Bias toward a flush end to avoid a new long needle there.
        let t = if x == z(lo) {
            0.25
        } else if y == z(hi) {
            0.75
        } else {
            0.5
        };
        let mut q = p(lo);
        q[axis] = (f64::from(x) + t * (f64::from(y) - f64::from(x))) as f32;
        let (s, n) = (add(q, lo), add(q, u));
        side.extend([[l, pair[0], s], [s, pair[0], pair[1]]]);
        across.push([r, n, w]);
        (l, r) = (s, n);
    }
    side.push([l, *right.last()?, hi]);
    across.push([r, v, w]);
    let positions = next.positions.as_chunks::<3>().0;
    for &tri in side.iter().chain(&across) {
        if !clears_grid(tri.map(|j| positions[j as usize].map(|x| x * scale))) {
            return None;
        }
    }
    // Replace in place so the outer scan cannot skip an unrelated ear.
    let out = next.indices.as_chunks_mut::<3>().0;
    for i in strip {
        out[i] = side.pop()?;
    }
    out[other] = across.pop()?;
    next.indices
        .extend(side.into_iter().chain(across).flatten());
    next.plane_tags = None;
    Some(next)
}

#[cfg(test)]
mod tests {
    use super::super::{
        loses_face, recover, repair_diagonals, signed_volume, strict_closed_mesh, surface_area,
        Supported,
    };
    use super::*;

    // End of #92408 facing the board, with a short subdivision #92258–#92256.
    // Close the other faces to an apex to exercise the whole adoption path.
    fn end(y: f32, diagonal: bool) -> Mesh {
        let mut mesh = Mesh::new();
        mesh.positions = vec![
            3750., 110., 65., 3750., y, 2715., 3750., y, 2730., 3750., y, 3900., 3750., 110.,
            3900., 3650., 110., 3800.,
        ];
        mesh.indices = if diagonal {
            vec![0, 1, 2, 0, 2, 3, 0, 3, 4]
        } else {
            vec![0, 1, 4, 4, 1, 2, 4, 2, 3]
        };
        // The other side of the long edge uses independent vertex normals.
        mesh.positions.extend_from_within(0..3);
        mesh.positions.extend_from_within(12..15);
        mesh.indices
            .extend([6, 7, 5, 4, 3, 5, 3, 2, 5, 2, 1, 5, 1, 0, 5]);
        mesh.normals.resize(mesh.positions.len(), 0.);
        mesh.normals[0] = 1.;
        mesh.normals[19] = -1.;
        mesh
    }

    #[test]
    fn a_short_subdivision_across_a_long_strip_survives_both_diagonals_14671() {
        let ordinate = 110.054243182_f64 as f32;
        for y in [ordinate.next_down(), ordinate, ordinate.next_up()] {
            for diagonal in [false, true] {
                let mesh = end(y, diagonal);
                assert!(strict_closed_mesh(&mesh));
                let mut old = mesh.clone();
                repair_diagonals(&mut old, 0.001, None);
                assert!(loses_face(&old, 0.001));
                // Exercise both routes, including a rejected projection.
                let source = diagonal.then_some(&mesh);
                let repaired = recover(&mesh, source, 0.001, &Supported::default()).unwrap();
                assert!(strict_closed_mesh(&repaired));
                assert!(!loses_face(&repaired, 0.001));
                assert_eq!(repaired.triangle_count(), 12);
                let end = mesh.positions.len();
                assert_eq!(
                    &repaired.positions[end..end + 3],
                    &repaired.positions[end + 3..end + 6]
                );
                assert_eq!(&repaired.normals[end..end + 6], &[1., 0., 0., 0., -1., 0.]);
                assert!(signed_volume(&mesh) > 0.0 && signed_volume(&repaired) > 0.0);
                assert!((signed_volume(&repaired) - signed_volume(&mesh)).abs() < 0.001);
                assert!(
                    (surface_area(&repaired).unwrap() - surface_area(&mesh).unwrap()).abs() < 0.001
                );
            }
        }
    }

    #[test]
    fn a_bent_rail_cannot_be_replaced_by_a_flat_strip_14671() {
        let mut mesh = end(110.054243182_f64 as f32, true);
        mesh.positions[6] = 3750.0_f32.next_down();
        let original = mesh.clone();
        repair(&mut mesh, 0.001);
        assert_eq!(mesh.indices, original.indices);
        assert_eq!(mesh.positions, original.positions);
    }
}
