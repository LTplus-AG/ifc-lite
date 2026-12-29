// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! On the end of S_Office #92642, a 15 mm subdivision faces an edge
//! 3835 mm long across a 0.054 mm strip. Both diagonals leave a low ear.
//! Subdivide the opposite edge and its other incident face together. Only
//! two parallel axis-aligned rails qualify, so the new vertices are exactly
//! on that edge even after f32 rounding. Never move an existing corner.

use super::{clears_grid, placed::find_directed_edge, scale_point, to_f64, tri_normal_f64, v3, Mesh, MAX_FACES};

type Point = [f32; 3];
type Tri = [u32; 3];

#[cold]
#[inline(never)]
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
        let scaled = [
            scale_point(points[tri[0] as usize], scale),
            scale_point(points[tri[1] as usize], scale),
            scale_point(points[tri[2] as usize], scale),
        ];
        if !clears_grid(scaled) {
            for _ in 0..3 {
                tri.rotate_left(1);
                let [a, b, c] = [
                    points[tri[0] as usize],
                    points[tri[1] as usize],
                    points[tri[2] as usize],
                ];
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

struct StripRails {
    strip: [usize; 3],
    strip_len: usize,
    lo: u32,
    hi: u32,
    right: [u32; 3],
    right_len: usize,
}

#[cold] #[inline(never)]
fn on_rail(p: Point, base: Point, axis: usize) -> bool {
    (0..3).all(|k| k == axis || p[k] == base[k])
}

#[cold] #[inline(never)]
fn sort_rail(ids: &mut [u32], points: &[Point], axis: usize, direction: f32) {
    for i in 1..ids.len() {
        let mut j = i;
        while j > 0
            && (points[ids[j - 1] as usize][axis] * direction)
                .total_cmp(&(points[ids[j] as usize][axis] * direction))
                .is_gt()
        {
            ids.swap(j - 1, j);
            j -= 1;
        }
    }
}

#[cold] #[inline(never)]
fn all_clear(positions: &[Point], tris: &[Tri], scale: f32) -> bool {
    tris.iter().all(|&tri| {
        clears_grid([
            scale_point(positions[tri[0] as usize], scale),
            scale_point(positions[tri[1] as usize], scale),
            scale_point(positions[tri[2] as usize], scale),
        ])
    })
}

#[cold] #[inline(never)]
fn collect_rails(points: &[Point], faces: &[Tri], axis: usize, [a, b, c]: [Point; 3]) -> Option<StripRails> {
    let p = |v: u32| points[v as usize];
    let z = |v: u32| p(v)[axis];
    let (mut strip, mut strip_len) = ([0usize; 3], 0usize);
    let (mut left, mut left_len) = ([0u32; 2], 0usize);
    let (mut right, mut right_len) = ([0u32; 3], 0usize);
    for (i, &tri) in faces.iter().enumerate() {
        if !tri.iter().all(|&v| on_rail(p(v), a, axis) || on_rail(p(v), b, axis)) { continue; }
        if strip_len == 3 { return None; }
        strip[strip_len] = i;
        strip_len += 1;
        for v in tri {
            if on_rail(p(v), a, axis) {
                if !left[..left_len].iter().any(|&u| p(u) == p(v)) {
                    if left_len == 2 { return None; }
                    left[left_len] = v;
                    left_len += 1;
                }
            } else if !right[..right_len].iter().any(|&u| p(u) == p(v)) {
                if right_len == 3 { return None; }
                right[right_len] = v;
                right_len += 1;
            }
        }
    }
    if left_len != 2 || !(2..=3).contains(&right_len) || strip_len != right_len { return None; }
    // Stable sort for 2-element `left` and 2..=3-element `right` without
    // monomorphising `slice::sort_by` (driftsort) in WASM.
    let direction = (c[axis] - b[axis]).signum();
    sort_rail(&mut left, points, axis, direction);
    sort_rail(&mut right[..right_len], points, axis, direction);
    let (lo, hi) = (left[0], left[1]);
    let right_last = right[right_len - 1];
    if (z(right[0]) - z(lo)) * direction < 0.0 || (z(hi) - z(right_last)) * direction < 0.0 {
        return None;
    }
    // Require the exact directed perimeter, cancelling internal edges.
    let mut rim = [([0.0; 3], [0.0; 3]); 14];
    rim[0] = (p(hi), p(lo));
    rim[1] = (p(lo), p(right[0]));
    rim[2] = (p(right_last), p(hi));
    let mut rim_len = 3usize;
    for pair in right[..right_len].windows(2) {
        rim[rim_len] = (p(pair[0]), p(pair[1]));
        rim_len += 1;
    }
    let normal = |[u, v, w]: [Point; 3]| tri_normal_f64(to_f64(u), to_f64(v), to_f64(w));
    let outward = normal([a, b, c]);
    for &i in &strip[..strip_len] {
        let tri = faces[i];
        let [u, v, w] = [p(tri[0]), p(tri[1]), p(tri[2])];
        if v3::dot(outward, normal([u, v, w])) <= 0.0 { return None; }
        for edge in [(u, v), (v, w), (w, u)] {
            if let Some(j) = rim[..rim_len].iter().position(|e| *e == edge) {
                rim_len -= 1;
                rim[j] = rim[rim_len];
            } else {
                rim[rim_len] = (edge.1, edge.0);
                rim_len += 1;
            }
        }
    }
    (rim_len == 0).then_some(StripRails { strip, strip_len, lo, hi, right, right_len })
}

#[cold] #[inline(never)]
fn subdivide(mesh: &Mesh, scale: f32, axis: usize, tri_pts: [Point; 3]) -> Option<Mesh> {
    let points = mesh.positions.as_chunks::<3>().0;
    let faces = mesh.indices.as_chunks::<3>().0;
    let rails = collect_rails(points, faces, axis, tri_pts)?;
    let p = |v: u32| points[v as usize];
    let z = |v: u32| p(v)[axis];
    let (lo, hi) = (rails.lo, rails.hi);
    let strip = &rails.strip[..rails.strip_len];
    let right = &rails.right[..rails.right_len];
    let right_last = right[right.len() - 1];
    // Find the other normal copy, including across a sharp crease.
    let (other, [u, v, w]) = find_directed_edge(points, faces, 0, p(lo), p(hi), strip)?;
    let mut next = mesh.clone();
    let mut add = |xyz: Point, copy: u32| {
        let id = next.vertex_count() as u32;
        next.positions.extend_from_slice(&xyz);
        next.normals.extend_from_slice(&mesh.normals.as_chunks::<3>().0[copy as usize]);
        id
    };
    let (mut side, mut side_len) = ([[0u32; 3]; 5], 0usize);
    let (mut across, mut across_len) = ([[0u32; 3]; 3], 0usize);
    let (mut l, mut r) = (lo, u);
    for pair in right.windows(2) {
        let (x, y) = (z(pair[0]), z(pair[1]));
        // Bias toward a flush end to avoid a new long needle there.
        let t = if x == z(lo) { 0.25 } else if y == z(hi) { 0.75 } else { 0.5 };
        let mut q = p(lo);
        q[axis] = (f64::from(x) + t * (f64::from(y) - f64::from(x))) as f32;
        let (s, n) = (add(q, lo), add(q, u));
        side[side_len] = [l, pair[0], s];
        side[side_len + 1] = [s, pair[0], pair[1]];
        side_len += 2;
        across[across_len] = [r, n, w];
        across_len += 1;
        (l, r) = (s, n);
    }
    side[side_len] = [l, right_last, hi];
    side_len += 1;
    across[across_len] = [r, v, w];
    across_len += 1;
    let positions = next.positions.as_chunks::<3>().0;
    if !all_clear(positions, &side[..side_len], scale)
        || !all_clear(positions, &across[..across_len], scale)
    {
        return None;
    }
    // Replace in place so the outer scan cannot skip an unrelated ear.
    let out = next.indices.as_chunks_mut::<3>().0;
    for &i in strip {
        if side_len == 0 { return None; }
        side_len -= 1;
        out[i] = side[side_len];
    }
    if across_len == 0 { return None; }
    across_len -= 1;
    out[other] = across[across_len];
    for &tri in &side[..side_len] { next.indices.extend_from_slice(&tri); }
    for &tri in &across[..across_len] { next.indices.extend_from_slice(&tri); }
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
