// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Linear-work (`N` vs `2N`) proofs for deferred restored-needle deduplication,
//! marker identity across orientation and placement, and resource accounting.

use super::{canonical_tri, take_restored_work_units};
use crate::mesh::Mesh;
use crate::mesh_check::{is_watertight, Degenerate, EdgeLedger, VertexKey};
use crate::resource::{
    mesh::{clone_mesh, merge_mesh, resident_bytes, MeshLengths},
    ExecutionAccount, ExecutionPolicy, ResourceLimits,
};
use crate::router::frame_parts::SourceParts;
use crate::GeometryRouter;
use nalgebra::Matrix4;

fn open_edges_exact(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle)
        .unbalanced()
        .count()
}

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

/// Regression for Greptile P1 (`discussion_r5056072431`): dropping an unrelated
/// sub-grid sliver (and/or splitting an unrelated triangle across it) during
/// source cleanup (`clean_degenerate_watertight`) must remap surviving
/// `restored_needles` markers rather than clearing them, so a subsequent
/// placement (`+300 m`) still peels the entire restored chain instead of
/// leaving the unmarked middle needle behind with extra open edges.
#[test]
fn source_cleanup_preserves_restored_markers_through_drop_and_split() {
    let (u, e) = (0.5f32.powi(15), 0.5f32.powi(21));
    let [p, q, r, s] = [0.5 + e, 2.5 - e, 5.5 + e, 7.5 - e].map(|y| [0.0f32, y * u, 0.0]);
    let far = [0.0f32, 0.0, 99_999.75 * u];
    let d = [-0.25f32, 0.0, 0.0];
    let body = [[p, q, d], [q, r, d], [r, s, d], [s, far, d], [far, p, d]];
    let needles = [[p, far, q], [q, far, r], [r, far, s]];
    let loose = [[5.0f32, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0]];

    // Sub-case A: unrelated sub-grid sliver dropped before the restored chain.
    let sliver = [[10.0f32, 0.0, 0.0], [11.0, 0.0, 0.0], [10.5, 5.0e-6, 0.0]];
    let run_placed = |with_needles: bool, prefix: &[[[f32; 3]; 3]]| -> (usize, usize, usize, usize) {
        let mut tris: Vec<[[f32; 3]; 3]> = prefix.to_vec();
        tris.extend_from_slice(&body);
        let first_needle = tris.len() as u32;
        if with_needles {
            tris.extend_from_slice(&needles);
        }
        tris.push(loose);
        let mut m = tri_mesh(&tris);
        if with_needles {
            m.restored_needles.extend(first_needle..first_needle + 3);
        }
        let before_clean = m.triangle_count();
        m.clean_degenerate_watertight();
        let after_clean = m.triangle_count();
        let kept_markers = m.restored_needles.len();
        for c in &mut m.positions {
            *c += 300.0;
        }
        m.drop_degenerate_triangles_unless_closed();
        (kept_markers, open_edges_exact(&m), before_clean, after_clean)
    };

    let (_, open_without_a, before_a, after_a) = run_placed(false, &[sliver]);
    let (markers_a, open_with_a, _, _) = run_placed(true, &[sliver]);
    println!("GREPTILE_1A drop: tris={before_a}->{after_a} markers={markers_a} open_without={open_without_a} open_with={open_with_a}");
    assert_eq!(after_a + 1, before_a, "sliver must actually be dropped");
    assert_eq!(markers_a, 3, "dropping an unrelated sliver must preserve all 3 restored markers");
    assert!(
        open_with_a <= open_without_a,
        "placed chain after sliver drop must not have more open edges: without={open_without_a}, with={open_with_a}"
    );

    // Sub-case B: unrelated sub-grid sliver whose apex is shared by surviving
    // triangles so `clean_degenerate_watertight` BOTH drops the sliver AND
    // splits `host_tri` into two (`mesh_tjunction.rs` split path).
    let apex = [11.0f32, 5.0e-6, 0.0];
    let host_tri = [[10.0f32, 0.0, 0.0], [12.0, 0.0, 0.0], [10.0, 2.0, 0.0]];
    let split_sliver = [[12.0f32, 0.0, 0.0], [10.0, 0.0, 0.0], apex];
    let adj_left = [[10.0f32, 0.0, 0.0], apex, [10.0, -2.0, 0.0]];
    let adj_right = [apex, [12.0f32, 0.0, 0.0], [12.0, -2.0, 0.0]];
    let split_prefix = [host_tri, split_sliver, adj_left, adj_right];
    let (_, open_without_b, before_b, after_b) = run_placed(false, &split_prefix);
    let (markers_b, open_with_b, _, _) = run_placed(true, &split_prefix);
    println!("GREPTILE_1B split: tris={before_b}->{after_b} markers={markers_b} open_without={open_without_b} open_with={open_with_b}");
    assert_eq!(after_b, before_b, "sliver drop + host_tri split must execute (net 0 tris)");
    assert_eq!(markers_b, 3, "splitting an unrelated triangle must preserve all 3 restored markers");
    assert!(
        open_with_b <= open_without_b,
        "placed chain after unrelated split must not have more open edges: without={open_without_b}, with={open_with_b}"
    );

    // Sub-case C: `validate_indices`, `drop_degenerate_triangles`, and `clip_triangles_to_aabb`
    // remap surviving markers when an earlier unrelated triangle is dropped.
    let (base_tetra, _) = needle_tetra_with_restored_face(false);
    let mut with_invalid = tri_mesh(&[loose]);
    with_invalid.indices[0] = 999; // invalid vertex index on tri 0
    with_invalid.merge(&base_tetra);
    assert_eq!(with_invalid.restored_needles, vec![4]);
    with_invalid.validate_indices();
    assert_eq!(with_invalid.restored_needles, vec![3], "validate_indices remaps surviving marker");

    let mut with_degen = tri_mesh(&[[[10.0, 0.0, 0.0], [10.0, 0.0, 0.0], [11.0, 0.0, 0.0]]]);
    with_degen.merge(&base_tetra);
    assert_eq!(with_degen.restored_needles, vec![4]);
    with_degen.drop_degenerate_triangles();
    assert_eq!(with_degen.restored_needles, vec![3], "drop_degenerate_triangles remaps surviving marker");

    let mut with_far = tri_mesh(&[[[100.0, 0.0, 0.0], [101.0, 0.0, 0.0], [100.0, 1.0, 0.0]]]);
    with_far.merge(&base_tetra);
    assert_eq!(with_far.restored_needles, vec![4]);
    let dropped = with_far.clip_triangles_to_aabb([-1.0, -1.0, -1.0], [1.0, 1.0, 5.0], 0.0);
    assert_eq!(dropped, 1);
    assert_eq!(with_far.restored_needles, vec![3], "clip_triangles_to_aabb remaps surviving marker");
}

/// Regression for Greptile P2 (`discussion_r5056072436`): two opposite-wound
/// triangles over three distinct collinear points (zero area, aspect > 1e5)
/// pair `(1, 1)` on every edge, yet `strict_closed_mesh` rejects them and
/// `main`'s `drop_degenerate_triangles` removes both. Peeling must reject
/// zero-area candidates before granting the paired-edge exemption.
#[test]
fn collinear_zero_area_opposite_pair_is_dropped_by_cleanup() {
    let (a, b, c) = ([0.0f32, 0.0, 0.0], [1.0e-6, 0.0, 0.0], [1.0, 0.0, 0.0]);
    let mut pair = tri_mesh(&[[a, b, c], [a, c, b]]);
    pair.drop_degenerate_triangles_unless_closed();
    println!("GREPTILE_2 pair_only: tris_after={}", pair.triangle_count());
    assert_eq!(pair.triangle_count(), 0, "collapsed collinear opposite-wound pair must be dropped");

    let valid = [[5.0f32, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0]];
    let mut mixed = tri_mesh(&[valid, [a, b, c], [a, c, b]]);
    mixed.drop_degenerate_triangles_unless_closed();
    println!("GREPTILE_2 mixed: tris_after={}", mixed.triangle_count());
    assert_eq!(mixed.triangle_count(), 1, "valid triangle stays while collinear pair drops");
}

/// Regression for cavity removal (`simplify/cavities.rs`): when an enclosed
/// inner box precedes the outer box, dropping the inner shell removes its
/// restored markers and remaps surviving outer markers down by 12.
#[test]
fn cavity_removal_drops_inner_and_remaps_outer_restored_markers() {
    use crate::simplify::{simplify_mesh, SimplifyOptions};

    let box_mesh = |lo: [f32; 3], hi: [f32; 3]| -> Mesh {
        let [x0, y0, z0] = lo;
        let [x1, y1, z1] = hi;
        let v = [
            [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
            [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
        ];
        let faces = [
            [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
            [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
            [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5],
        ];
        let tris: Vec<[[f32; 3]; 3]> = faces.iter().map(|&[a, b, c]| [v[a], v[b], v[c]]).collect();
        tri_mesh(&tris)
    };
    let inner = box_mesh([4.0, 4.0, 4.0], [6.0, 6.0, 6.0]);
    let outer = box_mesh([0.0, 0.0, 0.0], [10.0, 10.0, 10.0]);
    let mut combined = inner;
    combined.merge(&outer);
    // Inner box occupies tris 0..12; outer box occupies tris 12..24.
    combined.restored_needles = vec![0, 13, 23];

    let opts = SimplifyOptions {
        target_ratio: None,
        drop_cavities: true,
        boxify: false,
        min_triangles: 1,
        weld_eps: 1e-6,
    };
    let (out, stats) = simplify_mesh(&combined, &opts);
    assert_eq!(stats.cavity_components_dropped, 1);
    assert_eq!(out.triangle_count(), 12);
    assert_eq!(
        out.restored_needles,
        vec![1, 11],
        "dropped inner marker 0 must disappear and outer markers [13, 23] must remap to [1, 11]"
    );
}
