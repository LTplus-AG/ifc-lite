// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Linear-work (`N` vs `2N`) proofs for deferred restored-needle deduplication,
//! marker identity across orientation and placement, and resource accounting.

use super::{canonical_tri, take_restored_work_units};
use crate::mesh::Mesh;
use crate::mesh_check::is_watertight;
use crate::resource::{
    mesh::{clone_mesh, merge_mesh, resident_bytes, MeshLengths},
    ExecutionAccount, ExecutionPolicy, ResourceLimits,
};
use crate::router::frame_parts::SourceParts;
use crate::GeometryRouter;
use nalgebra::Matrix4;

fn tri_mesh(tris: &[[[f32; 3]; 3]]) -> Mesh {
    let mut m = Mesh::new();
    for &[a, b, c] in tris {
        let base = (m.positions.len() / 3) as u32;
        for p in [a, b, c] {
            m.positions.extend_from_slice(&p);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    m
}

fn needle_tetra_with_restored_face(inward: bool) -> (Mesh, [[f32; 3]; 3]) {
    let (a, b, c, d) = ([0.0f32, 0.0, 0.0], [0.0, 0.0001, 0.0], [0.0, 0.0, 4.0], [-0.25, 0.0, 0.0]);
    let mut tris = [[a, d, b], [b, d, c], [c, d, a], [a, b, c]];
    if inward {
        for t in &mut tris {
            t.swap(1, 2);
        }
    }
    let mut m = tri_mesh(&tris);
    m.restored_needles.push(3);
    (m, tris[3])
}

/// Appending `N` unrelated same-frame 1-triangle parts to a `SourceParts`
/// accumulator whose first part carries a surviving restored triangle must do
/// zero prefix rescans during the `N` merges and scale linearly (`N` vs `2N`)
/// in aggregate work across `merge` + `into_parts`.
#[test]
fn source_parts_ordinary_appends_scale_linearly_n_vs_2n() {
    let run = |n: usize, append_duplicate: bool| -> (usize, usize, usize, usize) {
        let (first, restored_face) = needle_tetra_with_restored_face(false);
        let mut parts = SourceParts::default();
        take_restored_work_units();
        parts.merge(&first);
        let after_first = take_restored_work_units();
        assert_eq!(after_first, 1, "first part copies 1 restored marker");

        for k in 0..n {
            let x = 10.0 + k as f32 * 0.01;
            let extra = tri_mesh(&[[[x, 0.0, 0.0], [x + 0.005, 0.0, 0.0], [x, 0.005, 0.0]]]);
            parts.merge(&extra);
        }
        let merge_work = take_restored_work_units();
        assert_eq!(merge_work, 0, "ordinary same-frame appends must not scan the prefix");

        if append_duplicate {
            parts.merge(&tri_mesh(&[restored_face]));
            assert_eq!(take_restored_work_units(), 0);
        }

        let built = parts.into_parts().expect("into_parts succeeds");
        let finish_work = take_restored_work_units();
        assert_eq!(built.len(), 1);
        (
            merge_work,
            finish_work,
            built[0].triangle_count(),
            built[0].restored_needles.len(),
        )
    };

    const N: usize = 200;
    let (m_n, w_n, tris_n, rest_n) = run(N, false);
    let (m_2n, w_2n, tris_2n, rest_2n) = run(2 * N, false);
    println!(
        "ORDINARY APPENDS (no dup): N={N} merge_work={m_n} finish_work={w_n}; 2N={} merge_work={m_2n} finish_work={w_2n}",
        2 * N
    );
    assert_eq!((tris_n, rest_n), (4 + N, 1), "surviving restored triangle stays");
    assert_eq!((tris_2n, rest_2n), (4 + 2 * N, 1));
    assert!(
        w_2n <= 2 * w_n,
        "expected linear work for N={N} vs 2N={}: w(N)={w_n}, w(2N)={w_2n}",
        2 * N
    );

    // When a matching original triangle IS appended, the extra restored copy drops once.
    let (md_n, wd_n, tris_dn, rest_dn) = run(N, true);
    let (md_2n, wd_2n, tris_d2n, rest_d2n) = run(2 * N, true);
    println!(
        "ORDINARY APPENDS (with dup): N={N} merge_work={md_n} finish_work={wd_n}; 2N={} merge_work={md_2n} finish_work={wd_2n}",
        2 * N
    );
    assert_eq!((tris_dn, rest_dn), (4 + N, 0), "duplicate restored copy dropped");
    assert_eq!((tris_d2n, rest_d2n), (4 + 2 * N, 0));
    assert!(
        wd_2n <= 2 * wd_n,
        "expected linear work with duplicate for N={N} vs 2N={}: w(N)={wd_n}, w(2N)={wd_2n}",
        2 * N
    );
}

/// Appending `N` same-frame parts that EACH carry a restored triangle must not
/// rebuild the restored set on every append: aggregate work scales linearly (`N` vs `2N`).
#[test]
fn source_parts_repeated_restored_appends_scale_linearly_n_vs_2n() {
    let run = |n: usize| -> (usize, usize, usize) {
        let mut parts = SourceParts::default();
        take_restored_work_units();
        for k in 0..n {
            let x = 20.0 + k as f32 * 0.02;
            let mut m = tri_mesh(&[
                [[x, 0.0, 0.0], [x + 0.01, 0.0, 0.0], [x, 0.01, 0.0]],
                [[x, 0.0, 0.0], [x, 0.0001, 0.0], [x, 0.0, 1.0]],
            ]);
            m.restored_needles.push(1);
            parts.merge(&m);
        }
        let merge_work = take_restored_work_units();
        assert_eq!(merge_work, n, "each merge only shifts/pushes its own restored markers");
        let built = parts.into_parts().expect("into_parts succeeds");
        let finish_work = take_restored_work_units();
        assert_eq!(built.len(), 1);
        assert_eq!(built[0].restored_needles.len(), n);
        (merge_work, finish_work, merge_work + finish_work)
    };

    const N: usize = 200;
    let (mr_n, fr_n, total_n) = run(N);
    let (mr_2n, fr_2n, total_2n) = run(2 * N);
    println!(
        "REPEATED RESTORED APPENDS: N={N} merge_work={mr_n} finish_work={fr_n} total={total_n}; 2N={} merge_work={mr_2n} finish_work={fr_2n} total={total_2n}",
        2 * N
    );
    assert_eq!(
        total_2n,
        2 * total_n,
        "repeated restored appends must scale strictly linearly: N={total_n}, 2N={total_2n}"
    );
}

/// `Mesh::restored_needles` must keep identifying the exact restored triangle
/// after `orient_mesh_outward` (in-place winding flip) and placement
/// (`weld_mesh` and `transform_mesh_world`), then drop ONLY the restored copy
/// on merge in both orders while preserving opposite-wound faces and original
/// duplicates.
#[test]
fn restored_marker_survives_orientation_and_placement_with_winding_and_originals() {
    let (mut oriented, _) = needle_tetra_with_restored_face(true);
    let flipped = crate::orient_mesh_outward(&mut oriented);
    assert!(flipped, "inward tetrahedron must flip outward");
    assert_eq!(oriented.restored_needles, vec![3], "marker index survives orientation");

    // Run real placement path: object-frame vertex weld + rotated/translated world transform.
    let router = GeometryRouter::new();
    let transform = Matrix4::new_translation(&nalgebra::Vector3::new(12.5, -3.25, 7.75))
        * Matrix4::from_axis_angle(&nalgebra::Vector3::z_axis(), std::f64::consts::FRAC_PI_4);
    crate::mesh_weld::weld_mesh(&mut oriented);
    router.transform_mesh_world(&mut oriented, &transform);
    assert_eq!(oriented.restored_needles, vec![3], "marker index survives weld + world placement");

    // Extract the placed, outward-wound coordinates of the marked triangle #3.
    let base = 3 * 3;
    let tri_idx = [oriented.indices[base], oriented.indices[base + 1], oriented.indices[base + 2]];
    let placed_tri: [[f32; 3]; 3] = tri_idx.map(|i| {
        let p = i as usize * 3;
        [oriented.positions[p], oriented.positions[p + 1], oriented.positions[p + 2]]
    });
    let expected_key = canonical_tri(&oriented.positions, tri_idx);
    let mut orig_same = tri_mesh(&[placed_tri]);
    orig_same.origin = oriented.origin;
    assert_eq!(canonical_tri(&orig_same.positions, [0, 1, 2]), expected_key);

    // 1. Both merge orders drop ONLY the restored copy, leaving the 4-triangle closed solid.
    let mut fwd = oriented.clone();
    fwd.merge(&orig_same);
    fwd.drop_degenerate_triangles_unless_closed();
    assert_eq!(fwd.triangle_count(), 4, "forward merge drops extra restored copy");
    assert!(is_watertight(&fwd), "forward merge stays watertight");

    let mut rev = orig_same.clone();
    rev.merge(&oriented);
    rev.drop_degenerate_triangles_unless_closed();
    assert_eq!(rev.triangle_count(), 4, "reverse merge drops extra restored copy");
    assert!(is_watertight(&rev), "reverse merge stays watertight");

    // 2. Opposite-wound face (e.g. an abutting solid) is NOT treated as a duplicate.
    let mut opp_tri = placed_tri;
    opp_tri.swap(1, 2);
    let mut opp_mesh = tri_mesh(&[opp_tri]);
    opp_mesh.origin = oriented.origin;
    let mut with_opp = oriented.clone();
    with_opp.merge(&opp_mesh);
    with_opp.drop_duplicate_restored_needles();
    assert_eq!(with_opp.triangle_count(), 5, "opposite-wound face must not drop restored face");
    assert_eq!(with_opp.restored_needles, vec![3]);

    // 3. Two original identical faces (no restored marker) are never deduplicated.
    let mut orig_only = oriented.clone();
    orig_only.restored_needles.clear();
    orig_only.merge(&orig_same);
    orig_only.drop_degenerate_triangles_unless_closed();
    assert_eq!(orig_only.triangle_count(), 5, "original duplicate faces must survive");
}

/// Resource accounting (`MeshLengths`, `resident_bytes`, `clone_mesh`, `merge_mesh`)
/// includes `restored_needles` and preserves markers across admitted clone/merge.
#[test]
fn resource_accounting_tracks_and_preserves_restored_needles() {
    let (source, _) = needle_tetra_with_restored_face(false);
    let lengths = MeshLengths::of(&source);
    assert_eq!(lengths.restored, 1);
    let expected_bytes =
        ((source.positions.len() + source.normals.len() + source.indices.len() + 1) * 4) as u64;
    assert_eq!(lengths.bytes(), Ok(expected_bytes));
    assert!(resident_bytes(&source).expect("resident_bytes") >= expected_bytes);

    let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
    account.scope(|| {
        let (cloned, _clone_permit) = clone_mesh(&source).expect("admitted clone");
        assert_eq!(cloned.restored_needles, vec![3]);
        assert_eq!(account.usage().copy_bytes, expected_bytes);

        let mut target = Mesh::new();
        let _merge_permit = merge_mesh(&mut target, &source).expect("admitted merge");
        assert_eq!(target.restored_needles, vec![3]);
        let _merge2 = merge_mesh(&mut target, &source).expect("second admitted merge");
        assert_eq!(target.restored_needles, vec![3, 7]);
    });
}
