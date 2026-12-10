// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[path = "opening_frame_legacy_tests.rs"]
mod legacy;

/// The weighted clustering loop `infer_opening_frame` and
/// `dominant_horizontal_normal` each carried (ROUTER-9), as the oracle.
fn legacy_weighted(mesh: &Mesh, keep: impl Fn(&Vector3<f64>) -> bool) -> Vec<(Vector3<f64>, f64)> {
    let mut axes: Vec<(Vector3<f64>, f64)> = Vec::new();
    for tri in mesh.indices.chunks_exact(3) {
        let (Some(p0), Some(p1), Some(p2)) = (
            mesh_point(mesh, tri[0]),
            mesh_point(mesh, tri[1]),
            mesh_point(mesh, tri[2]),
        ) else {
            continue;
        };
        let normal_raw = (p1 - p0).cross(&(p2 - p0));
        let weight = normal_raw.norm();
        let Some(mut normal) = normal_raw.try_normalize(NORMALIZE_EPSILON) else {
            continue;
        };
        if !keep(&normal) {
            continue;
        }
        if let Some((axis, axis_weight)) = axes
            .iter_mut()
            .find(|(axis, _)| normal.dot(axis).abs() > 0.98)
        {
            if normal.dot(axis) < 0.0 {
                normal = -normal;
            }
            if let Some(merged) =
                (*axis * *axis_weight + normal * weight).try_normalize(NORMALIZE_EPSILON)
            {
                *axis = merged;
                *axis_weight += weight;
            }
        } else {
            axes.push((normal, weight));
        }
    }
    axes
}

/// The first-seen loop `is_rectangular_box_mesh` carried, as the oracle:
/// the axes and each triangle's (cluster, offset), or `None` past three axes.
fn legacy_first_seen(mesh: &Mesh) -> Option<(Vec<Vector3<f64>>, Vec<(usize, f64)>)> {
    let mut axes: Vec<Vector3<f64>> = Vec::new();
    let mut tri_axes = Vec::new();
    for tri in mesh.indices.chunks_exact(3) {
        let (Some(p0), Some(p1), Some(p2)) = (
            mesh_point(mesh, tri[0]),
            mesh_point(mesh, tri[1]),
            mesh_point(mesh, tri[2]),
        ) else {
            continue;
        };
        let Some(normal) = (p1 - p0).cross(&(p2 - p0)).try_normalize(NORMALIZE_EPSILON) else {
            continue;
        };
        let index = match axes.iter().position(|axis| normal.dot(axis).abs() > 0.98) {
            Some(index) => index,
            None => {
                if axes.len() >= 3 {
                    return None;
                }
                axes.push(normal);
                axes.len() - 1
            }
        };
        tri_axes.push((index, p0.coords.dot(&axes[index])));
    }
    Some((axes, tri_axes))
}

struct Stream(u64);
impl Stream {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) as f64 / (1u64 << 53) as f64 * 4.0 - 2.0) as f32
    }
}

/// Triangle soups from three families: arbitrary, near-planar facets that merge
/// into few clusters, and an axis-aligned box.
fn corpus() -> Vec<Mesh> {
    let mut s = Stream(0xD1B5_4A32_D192_ED03);
    let mut meshes = Vec::new();
    for case in 0..300usize {
        let mut m = Mesh::default();
        let tris = 1 + case % 40;
        for t in 0..tris {
            let base = match case % 3 {
                0 => [s.next(), s.next(), s.next()],
                1 => [s.next(), s.next(), (t % 3) as f32],
                _ => [0.0, 0.0, 0.0],
            };
            for _ in 0..3 {
                let jitter = if case % 3 == 1 { 0.002 } else { 1.0 };
                m.positions.extend_from_slice(&[
                    base[0] + s.next() * jitter,
                    base[1] + s.next() * jitter,
                    base[2] + s.next() * jitter * 0.01,
                ]);
                m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
            }
            let i = (t * 3) as u32;
            m.indices.extend_from_slice(&[i, i + 1, i + 2]);
        }
        meshes.push(m);
    }
    meshes.push(crate::GeometryRouter::make_box_mesh(
        crate::Point3::new(0.0, 0.0, 0.0),
        crate::Point3::new(2.0, 0.3, 1.0),
    ));
    meshes
}

#[test]
fn c2_5b_weighted_clusters_match_the_loops_they_replaced() {
    for (i, mesh) in corpus().iter().enumerate() {
        let new = cluster_face_normals(
            mesh_facets(mesh, Merge::Weighted),
            FACE_COS,
            Merge::Weighted,
            usize::MAX,
            |_, _, _| {},
        )
        .expect("uncapped");
        let old = legacy_weighted(mesh, |_| true);
        assert_eq!(new.len(), old.len(), "mesh {i}");
        for (n, o) in new.iter().zip(&old) {
            assert_eq!(n.1.to_bits(), o.1.to_bits(), "mesh {i} weight");
            assert_eq!(
                [n.0.x.to_bits(), n.0.y.to_bits(), n.0.z.to_bits()],
                [o.0.x.to_bits(), o.0.y.to_bits(), o.0.z.to_bits()],
                "mesh {i} axis"
            );
        }
        // The wall-normal vote's horizontal filter.
        let new = cluster_face_normals(
            mesh_facets(mesh, Merge::Weighted).filter(|f| !(f.normal.z.abs() > 0.2)),
            FACE_COS,
            Merge::Weighted,
            usize::MAX,
            |_, _, _| {},
        )
        .expect("uncapped");
        let old = legacy_weighted(mesh, |n| !(n.z.abs() > 0.2));
        assert_eq!(new.len(), old.len(), "mesh {i} horizontal");
        for (n, o) in new.iter().zip(&old) {
            assert_eq!(bits(n.0), bits(o.0), "mesh {i} horizontal axis");
            assert_eq!(n.1.to_bits(), o.1.to_bits(), "mesh {i} horizontal weight");
        }
    }
}

#[test]
fn c2_5b_first_seen_clusters_match_the_box_loop_including_the_cap() {
    let mut capped = 0;
    for (i, mesh) in corpus().iter().enumerate() {
        let mut tri_axes = Vec::new();
        let new = cluster_face_normals(
            mesh_facets(mesh, Merge::FirstSeen),
            0.98,
            Merge::FirstSeen,
            3,
            |idx, axis, anchor| {
                tri_axes.push((idx, anchor.coords.dot(axis)));
            },
        );
        match (new, legacy_first_seen(mesh)) {
            (None, None) => capped += 1,
            (Some(new), Some((axes, old_tri_axes))) => {
                assert_eq!(new.len(), axes.len(), "mesh {i}");
                for (n, o) in new.iter().zip(&axes) {
                    assert_eq!(bits(n.0), bits(*o), "mesh {i} first axis");
                }
                assert_eq!(tri_axes.len(), old_tri_axes.len(), "mesh {i}");
                for (a, b) in tri_axes.iter().zip(&old_tri_axes) {
                    assert_eq!(a.0, b.0, "mesh {i} cluster");
                    assert_eq!(a.1.to_bits(), b.1.to_bits(), "mesh {i} offset");
                }
            }
            (new, old) => panic!(
                "mesh {i}: cap disagrees ({} vs {})",
                new.is_some(),
                old.is_some()
            ),
        }
    }
    assert!(capped > 10, "the sweep must reach the cap ({capped})");
}

#[test]
fn a_clean_box_is_a_box_and_an_empty_mesh_is_not() {
    let boxed = crate::GeometryRouter::make_box_mesh(
        crate::Point3::new(0.0, 0.0, 0.0),
        crate::Point3::new(2.0, 0.3, 1.0),
    );
    assert!(is_rectangular_box_mesh(&boxed));
    assert!(!is_rectangular_box_mesh(&Mesh::default()));
}

fn bits(v: Vector3<f64>) -> [u64; 3] {
    [v.x.to_bits(), v.y.to_bits(), v.z.to_bits()]
}
fn frame_bits(f: OpeningFrame) -> ([[u64; 3]; 3], bool) {
    (
        [bits(f.depth), bits(f.cross_a), bits(f.cross_b)],
        f.depth_is_authored,
    )
}

/// #7781: complete old caller bodies pin the output, including fallback frame
/// selection, first-fit order, antiparallel merging and horizontal filtering.
#[test]
fn c2_5b_all_frame_callers_match_verbatim_legacy() {
    let mut meshes = corpus();
    meshes.push(Mesh::default());
    for z in [0.2_f32.next_down(), 0.2, 0.2_f32.next_up(), -0.2] {
        for x in [0.98_f32.next_down(), 0.98, 0.98_f32.next_up()] {
            let mut m = Mesh::default();
            // Facets whose normals straddle the horizontal and cosine gates.
            for n in [
                [1.0, 0.0, 0.0],
                [x, (1.0 - x * x).sqrt(), 0.0],
                [-(1.0 - z * z).sqrt(), 0.0, -z],
                [1.0, 0.0, 0.0],
            ] {
                let i = (m.positions.len() / 3) as u32;
                m.positions.extend([
                    0.0,
                    -0.0,
                    0.0,
                    -n[1],
                    n[0],
                    0.0,
                    -n[0] * n[2],
                    -n[1] * n[2],
                    n[0] * n[0] + n[1] * n[1],
                ]);
                m.indices.extend([i, i + 1, i + 2]);
            }
            meshes.push(m);
        }
    }
    let malformed = Mesh {
        positions: vec![0.0, -0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        indices: vec![0, 0, 0, 0, 1, 2, 99, 1, 2],
        ..Mesh::default()
    };
    meshes.push(malformed);
    let directions = [
        None,
        Some(Vector3::new(0.0, 0.0, 1.0)),
        Some(Vector3::new(-1.0, -0.0, 0.0)),
        Some(Vector3::zeros()),
    ];
    for (i, m) in meshes.iter().enumerate() {
        assert_eq!(
            is_rectangular_box_mesh(m),
            legacy::is_rectangular_box_mesh(m),
            "box {i}"
        );
        assert_eq!(
            crate::router::voids::local_frame::dominant_horizontal_normal(m).map(bits),
            legacy::dominant_horizontal_normal(m).map(bits),
            "wall {i}"
        );
        for dir in &directions {
            assert_eq!(
                infer_opening_frame(m, dir.as_ref()).map(frame_bits),
                legacy::infer_opening_frame(m, dir.as_ref()).map(frame_bits),
                "frame {i} {dir:?}"
            );
        }
    }
}

/// A box turned by `sin_turn` about the vertical through its centre, whose
/// plan centre is `(cx, 0.1)`: 1 m along x, 0.2 m along y, 1 m tall.
fn plan_turned_box(cx: f64, sin_turn: f64) -> Mesh {
    let cos_turn = (1.0 - sin_turn * sin_turn).sqrt();
    let mut boxed = crate::GeometryRouter::make_box_mesh(
        crate::Point3::new(-0.5, -0.1, 0.0),
        crate::Point3::new(0.5, 0.1, 1.0),
    );
    for p in boxed.positions.chunks_exact_mut(3) {
        let (dx, dy) = (f64::from(p[0]), f64::from(p[1]));
        p[0] = (cx + dx * cos_turn - dy * sin_turn) as f32;
        p[1] = (0.1 + dx * sin_turn + dy * cos_turn) as f32;
    }
    boxed
}

/// The corner test compares each axis against that axis's own bounds, so
/// its tolerance is the f32 step of that axis. A box 500 m out along x but
/// on y = 0 stores its y coordinates as finely as one at the origin; a turn
/// that spreads its y corners by 30 um is a turn there too, not rounding.
#[test]
fn a_turned_box_far_out_on_another_axis_is_not_its_bounds() {
    let sin_turn = 3e-5;
    assert!(!bounds_are_the_box(&plan_turned_box(0.5, sin_turn)), "near the origin");
    assert!(!bounds_are_the_box(&plan_turned_box(500.5, sin_turn)), "500 m out along x");
    // Unturned, the box is its bounds at either distance, and far out on
    // every axis.
    assert!(bounds_are_the_box(&plan_turned_box(0.5, 0.0)));
    assert!(bounds_are_the_box(&plan_turned_box(500.5, 0.0)));
    let far = crate::GeometryRouter::make_box_mesh(
        crate::Point3::new(80_000.0, 120_000.0, 300.0),
        crate::Point3::new(80_001.0, 120_000.2, 301.0),
    );
    assert!(bounds_are_the_box(&far));
}
