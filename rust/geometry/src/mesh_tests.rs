// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

/// Build a mesh from explicit triangles (each tri = 3 xyz triples).
fn mesh_from_tris(tris: &[[[f32; 3]; 3]]) -> Mesh {
    let mut m = Mesh::new();
    for (i, t) in tris.iter().enumerate() {
        for v in t {
            m.positions.extend_from_slice(v);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        let b = (i * 3) as u32;
        m.indices.extend_from_slice(&[b, b + 1, b + 2]);
    }
    m
}

#[test]
fn clip_to_aabb_drops_protruding_flap_and_compacts() {
    // Two in-bounds triangles forming a unit quad in z=0, plus one spurious
    // "spike" flap whose apex pokes far below the host AABB (the malformed-
    // cutter artifact): apex at y = -5 while the host is y in [0,1].
    let mut m = mesh_from_tris(&[
        [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0]],
        [[0.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
        // spike: one vertex 5 m below the host
        [[1.0, 1.0, 0.0], [0.0, 1.0, 0.0], [0.5, -5.0, 0.0]],
    ]);
    let dropped = m.clip_triangles_to_aabb([0.0, 0.0, 0.0], [1.0, 1.0, 0.0], 0.01);
    assert_eq!(dropped, 1, "only the spike triangle should be dropped");
    assert_eq!(m.triangle_count(), 2);
    // Orphaned spike apex must be compacted away so bounds() is clean.
    let (lo, hi) = m.bounds();
    assert!(lo.y >= -0.01, "protruding apex left in positions: lo.y = {}", lo.y);
    let _ = hi;
    // 9 input verts (3 per tri, unshared) → after dropping the spike's 3 and
    // compacting the orphaned apex, the 2 kept tris keep their 6 verts.
    assert_eq!(m.positions.len() / 3, 6, "orphaned apex must be compacted out");
    assert_eq!(m.normals.len(), m.positions.len(), "normals stay in sync");
    // every surviving index is in range
    assert!(m.indices.iter().all(|&i| (i as usize) < m.positions.len() / 3));
}

#[test]
fn clip_to_aabb_is_noop_when_nothing_protrudes() {
    let tris = [
        [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0]],
        [[0.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
    ];
    let mut m = mesh_from_tris(&tris);
    let before_pos = m.positions.clone();
    let before_idx = m.indices.clone();
    let dropped = m.clip_triangles_to_aabb([0.0, 0.0, 0.0], [1.0, 1.0, 0.0], 0.01);
    assert_eq!(dropped, 0);
    // bit-identical: clean cuts must not perturb the frozen snapshot corpus
    assert_eq!(m.positions, before_pos);
    assert_eq!(m.indices, before_idx);
}

#[test]
fn clip_to_aabb_preserves_mesh_when_all_would_drop() {
    // Degenerate guard: if EVERY triangle is outside (an upstream frame bug,
    // not a spike), preserve the mesh rather than silently emptying it.
    let mut m = mesh_from_tris(&[[
        [100.0, 100.0, 0.0],
        [101.0, 100.0, 0.0],
        [101.0, 101.0, 0.0],
    ]]);
    let dropped = m.clip_triangles_to_aabb([0.0, 0.0, 0.0], [1.0, 1.0, 0.0], 0.01);
    assert_eq!(dropped, 0);
    assert_eq!(m.triangle_count(), 1, "mesh preserved, not emptied");
}

#[test]
fn clip_to_host_aabb_trims_reveal_overhang_on_a_large_slab_1633() {
    // #1633: a flush-capped through-opening's reveal is extended ~0.3·depth
    // past the host cap for a clean transversal cut, so the exact subtract
    // leaves a reveal triangle ~0.105 m past a 0.35 m floor slab. The auto pad
    // MUST trim it regardless of host size — the bug was that `1e-3 · diag`
    // grew to 0.13 m on this ~130 m-diagonal slab (wider than the overhang) and
    // let it through, while a 5 m wall's 5 mm pad trimmed the identical overhang.
    let big = 92.0_f32; // 92 × 92 × 0.35 slab ⇒ diag ≈ 130 m ⇒ old pad ≈ 0.13 m
    let mut m = mesh_from_tris(&[
        // two in-bounds cap triangles (host top face at z = 0.35)
        [[0.0, 0.0, 0.35], [big, 0.0, 0.35], [big, big, 0.35]],
        [[0.0, 0.0, 0.35], [big, big, 0.35], [0.0, big, 0.35]],
        // reveal-overhang sliver: apex 0.105 m above the slab top cap
        [[40.0, 40.0, 0.35], [41.0, 40.0, 0.35], [40.5, 40.5, 0.455]],
    ]);
    let dropped = m.clip_triangles_to_host_aabb([0.0, 0.0, 0.0], [big, big, 0.35]);
    assert_eq!(dropped, 1, "the 0.105 m reveal overhang must be trimmed on a large host");
    let (_lo, hi) = m.bounds();
    assert!(hi.z <= 0.36, "no vertex may remain above the slab top cap: hi.z = {}", hi.z);
}

#[test]
fn clip_to_host_aabb_is_byte_identical_to_1e3_diag_for_small_hosts() {
    // The bound only changes behaviour above a 10 m diagonal; a normal wall
    // (~5 m diag ⇒ pad = 5 mm) is untouched, so the frozen corpus is safe.
    let tris = [
        [[0.0, 0.0, 0.0], [3.0, 0.0, 0.0], [3.0, 4.0, 0.0]],
        [[0.0, 0.0, 0.0], [3.0, 4.0, 0.0], [0.0, 4.0, 0.0]],
    ];
    let mut auto = mesh_from_tris(&tris);
    let mut manual = mesh_from_tris(&tris);
    let diag = (3.0_f64 * 3.0 + 4.0 * 4.0).sqrt(); // 5 m
    let old_pad = (1.0e-3 * diag).max(5.0e-3) as f32;
    auto.clip_triangles_to_host_aabb([0.0, 0.0, 0.0], [3.0, 4.0, 0.0]);
    manual.clip_triangles_to_aabb([0.0, 0.0, 0.0], [3.0, 4.0, 0.0], old_pad);
    assert_eq!(auto.positions, manual.positions);
    assert_eq!(auto.indices, manual.indices);
}

#[test]
fn test_merge() {
    let mut mesh1 = Mesh::new();
    mesh1.add_vertex(Point3::new(0.0, 0.0, 0.0), Vector3::z());
    mesh1.add_triangle(0, 1, 2);

    let mut mesh2 = Mesh::new();
    mesh2.add_vertex(Point3::new(1.0, 1.0, 1.0), Vector3::y());
    mesh2.add_triangle(0, 1, 2);

    mesh1.merge(&mesh2);
    assert_eq!(mesh1.vertex_count(), 2);
    assert_eq!(mesh1.triangle_count(), 2);
}

#[test]
fn test_centroid_f64() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 10.0, 10.0, 10.0, 20.0, 20.0, 20.0];
    mesh.normals = vec![0.0; 9];

    let centroid = mesh.centroid_f64();
    assert!((centroid.x - 10.0).abs() < 0.001);
    assert!((centroid.y - 10.0).abs() < 0.001);
    assert!((centroid.z - 10.0).abs() < 0.001);
}

#[test]
fn test_validate_indices_strips_out_of_bounds() {
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], // 3 vertices
        normals: vec![],
        indices: vec![
            0, 1, 2, // valid
            0, 1, 5, // invalid: vertex 5 out of bounds
            3, 4, 5, // invalid: all out of bounds
        ],
        rtc_applied: false,
        ..Default::default()
    };
    mesh.validate_indices();
    assert_eq!(mesh.indices, vec![0, 1, 2]);
}

#[test]
fn test_validate_indices_empty_positions() {
    let mut mesh = Mesh {
        positions: vec![],
        normals: vec![],
        indices: vec![0, 1, 2],
        rtc_applied: false,
        ..Default::default()
    };
    mesh.validate_indices();
    assert!(mesh.indices.is_empty());
}

#[test]
fn test_validate_indices_incomplete_triangle() {
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        normals: vec![],
        indices: vec![0, 1, 2, 0, 1], // trailing incomplete triangle
        rtc_applied: false,
        ..Default::default()
    };
    mesh.validate_indices();
    assert_eq!(mesh.indices, vec![0, 1, 2]);
}

fn make_unwelded_box() -> Mesh {
    // A 1×1×1 cube emitted as triangle soup: each face has its own 4
    // vertices (not shared with adjacent faces), so 6 faces × 4 verts
    // = 24 vertices, 12 triangles. This is what the extrusion path
    // produces today.
    let mut m = Mesh::new();
    let corners = [
        (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
        (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
    ];
    let faces: [([usize; 4], [f32; 3]); 6] = [
        ([0, 3, 2, 1], [0.0, 0.0, -1.0]), // bottom
        ([4, 5, 6, 7], [0.0, 0.0, 1.0]),  // top
        ([0, 1, 5, 4], [0.0, -1.0, 0.0]), // front
        ([2, 3, 7, 6], [0.0, 1.0, 0.0]),  // back
        ([0, 4, 7, 3], [-1.0, 0.0, 0.0]), // left
        ([1, 2, 6, 5], [1.0, 0.0, 0.0]),  // right
    ];
    for (idx, normal) in faces {
        let base = (m.positions.len() / 3) as u32;
        for &i in idx.iter() {
            let (x, y, z) = corners[i];
            m.positions.extend_from_slice(&[x, y, z]);
            m.normals.extend_from_slice(&normal);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
        m.indices.extend_from_slice(&[base, base + 2, base + 3]);
    }
    m
}

#[test]
fn welded_by_position_collapses_corner_to_one_vertex() {
    let m = make_unwelded_box();
    // Position-only weld: all 24 input vertices map to the 8 box
    // corners. 8 vertices, 12 triangles (no degenerates since a
    // 1×1×1 box's corner-only mesh is non-degenerate).
    let welded = m.welded_by_position(1e-6);
    assert_eq!(
        welded.vertex_count(),
        8,
        "position-only weld must collapse 24 face-corner duplicates to 8 box corners"
    );
    assert_eq!(welded.triangle_count(), 12);
    // Averaged normal at each corner must be unit length (within f32
    // precision); we don't pin a specific direction because three
    // faces' normals sum to a face-diagonal direction.
    for chunk in welded.normals.chunks_exact(3) {
        let len_sq = chunk[0] * chunk[0] + chunk[1] * chunk[1] + chunk[2] * chunk[2];
        assert!(
            (len_sq - 1.0).abs() < 1e-4,
            "welded normal must be unit length, got |n|^2 = {}",
            len_sq
        );
    }
}

/// #1474 / B7 regression guard: a vertex-changing rebuild MUST carry the
/// mesh's placement/frame metadata (origin, rtc_applied, local_bounds,
/// local_to_world) forward and MUST drop instance_meta (the changed vertices
/// no longer match the canonical rep). Directly exercises `rebuilt_like` and
/// the two public seams that route through it (`subdivided`,
/// `welded_by_position`). Pure unit test — no fixture.
#[test]
fn rebuild_carries_placement_metadata_and_drops_instancing() {
    // One triangle, placed: non-default origin/rtc + a set #1474 capture and
    // an attached instance side-channel.
    let mut m = mesh_from_tris(&[[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0]]]);
    m.origin = [100.0, 200.0, 300.0];
    m.rtc_applied = true;
    m.local_bounds = Some([0.0, 0.0, 0.0, 1.0, 1.0, 0.0]);
    let l2w: [f64; 16] = [
        1.0, 0.0, 0.0, 10.0, //
        0.0, 1.0, 0.0, 20.0, //
        0.0, 0.0, 1.0, 30.0, //
        0.0, 0.0, 0.0, 1.0,
    ];
    m.local_to_world = Some(l2w);
    m.instance_meta = Some(InstanceMeta {
        transform: l2w,
        local_transform: None,
        canonical_transform: None,
        rep_identity: 0xDEAD_BEEF,
        instanceable: true,
    });

    // Metadata carried; instancing dropped. Assert on every seam.
    let via_ctor = m.rebuilt_like(vec![0.0, 0.0, 0.0], vec![0.0, 0.0, 1.0], vec![]);
    let via_subdivide = m.subdivided(1);
    let via_weld = m.welded_by_position(1e-6);

    for (label, out) in [
        ("rebuilt_like", &via_ctor),
        ("subdivided", &via_subdivide),
        ("welded_by_position", &via_weld),
    ] {
        assert_eq!(out.origin, [100.0, 200.0, 300.0], "{label}: origin must carry");
        assert!(out.rtc_applied, "{label}: rtc_applied must carry");
        assert_eq!(
            out.local_bounds,
            Some([0.0, 0.0, 0.0, 1.0, 1.0, 0.0]),
            "{label}: local_bounds (#1474) must carry"
        );
        assert_eq!(out.local_to_world, Some(l2w), "{label}: local_to_world (#1474) must carry");
        assert!(
            out.instance_meta.is_none(),
            "{label}: instance_meta must be dropped (vertices changed -> not the canonical rep)"
        );
    }
}

#[test]
fn welded_drops_degenerate_triangles() {
    // A triangle whose three vertices all quantize to the same
    // position should be dropped after welding (it collapsed to a
    // point).
    let mut m = Mesh::new();
    m.positions = vec![
        0.0, 0.0, 0.0,
        // Two more "vertices" within position_eps of vertex 0:
        5e-8, 0.0, 0.0,
        0.0, 5e-8, 0.0,
        // A real non-degenerate triangle:
        1.0, 0.0, 0.0,
        1.0, 1.0, 0.0,
    ];
    m.normals = vec![
        0.0, 0.0, 1.0,
        0.0, 0.0, 1.0,
        0.0, 0.0, 1.0,
        0.0, 0.0, 1.0,
        0.0, 0.0, 1.0,
    ];
    m.indices = vec![
        0, 1, 2,   // collapses to a point after weld at eps=1e-6
        0, 3, 4,   // survives
    ];
    let welded = m.welded_by_position(1e-6);
    assert_eq!(welded.triangle_count(), 1);
}

#[test]
fn welded_handles_empty_mesh() {
    let m = Mesh::new();
    let welded_pos = m.welded_by_position(1e-6);
    assert!(welded_pos.is_empty());
}

#[test]
fn welded_strips_out_of_bound_indices() {
    let mut m = Mesh::new();
    m.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    m.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    m.indices = vec![0, 1, 2, 0, 1, 99];
    let welded = m.welded_by_position(1e-6);
    assert_eq!(welded.triangle_count(), 1);
}

#[test]
fn test_validate_indices_all_valid() {
    let mut mesh = Mesh {
        positions: vec![0.0; 12], // 4 vertices
        normals: vec![],
        indices: vec![0, 1, 2, 1, 2, 3],
        rtc_applied: false,
        ..Default::default()
    };
    mesh.validate_indices();
    assert_eq!(mesh.indices, vec![0, 1, 2, 1, 2, 3]);
}

// ── drop_thin_triangles / clean_degenerate ───────────────────────────

const GRID: f64 = 1.0 / 65536.0; // ≈ 15.26 µm, the kernel reconcile grid

#[test]
fn drop_thin_removes_collinear_sliver_keeps_real_triangle() {
    // v0,v1,v2 are near-collinear: v2 sits 5 µm off the v0→v1 line over a
    // 1 m span — a zero-area sliver. A second, well-formed triangle
    // (v3,v4,v5, height 0.5 m) must survive.
    let mut mesh = Mesh {
        positions: vec![
            0.0, 0.0, 0.0, // v0
            1.0, 0.0, 0.0, // v1
            0.5, 5.0e-6, 0.0, // v2  (5 µm off the line → sliver)
            0.0, 0.0, 0.0, // v3
            1.0, 0.0, 0.0, // v4
            0.5, 0.5, 0.0, // v5  (real, 0.5 m tall)
        ],
        normals: vec![],
        indices: vec![0, 1, 2, 3, 4, 5],
        ..Default::default()
    };
    mesh.drop_thin_triangles(GRID);
    assert_eq!(mesh.indices, vec![3, 4, 5], "sliver dropped, real kept");
    // Positions/normals are never touched (orphan vertices are fine).
    assert_eq!(mesh.positions.len(), 18);
}

#[test]
fn drop_thin_removes_coincident_pair_needle() {
    // Two vertices identical → zero area regardless of the third.
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        normals: vec![],
        indices: vec![0, 1, 2],
        ..Default::default()
    };
    mesh.drop_thin_triangles(GRID);
    assert!(mesh.indices.is_empty(), "coincident-pair needle dropped");
}

#[test]
fn drop_thin_keeps_thin_but_real_triangle_just_above_grid() {
    // Height 30 µm (> 15.26 µm grid) over a 1 m base — thin but real.
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 30.0e-6, 0.0],
        normals: vec![],
        indices: vec![0, 1, 2],
        ..Default::default()
    };
    mesh.drop_thin_triangles(GRID);
    assert_eq!(mesh.indices, vec![0, 1, 2], "above-grid triangle kept");
}

#[test]
fn drop_thin_does_not_open_a_crack_in_a_closed_solid() {
    // A closed tetrahedron with ONE extra degenerate sliver triangle glued
    // along an existing edge. Dropping the sliver must leave exactly the 4
    // real faces — i.e. it removes the sliver and nothing else, so the
    // watertight surface is unchanged (no real face is collateral-dropped).
    let a = [0.0f32, 0.0, 0.0];
    let b = [1.0f32, 0.0, 0.0];
    let c = [0.0f32, 1.0, 0.0];
    let d = [0.0f32, 0.0, 1.0];
    let mut pos = vec![];
    for v in [a, b, c, d] {
        pos.extend_from_slice(&v);
    }
    // sliver vertex on edge a→b, 5 µm off-line
    pos.extend_from_slice(&[0.5, 5.0e-6, 0.0]); // index 4
    let mut mesh = Mesh {
        positions: pos,
        normals: vec![],
        indices: vec![
            0, 1, 2, // 4 tetra faces
            0, 1, 3, 0, 2, 3, 1, 2, 3, // (winding irrelevant for this test)
            0, 1, 4, // the degenerate sliver along edge 0→1
        ],
        ..Default::default()
    };
    mesh.drop_thin_triangles(GRID);
    assert_eq!(
        mesh.indices,
        vec![0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3],
        "only the sliver dropped; the 4 closed faces are intact"
    );
}

#[test]
fn drop_thin_skips_oob_and_fully_collapsed_without_panic() {
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        normals: vec![],
        indices: vec![
            0, 1, 2, // valid, real
            0, 1, 9, // out-of-bounds index → skipped
            0, 0, 0, // fully collapsed (longest == 0) → skipped
        ],
        ..Default::default()
    };
    mesh.drop_thin_triangles(GRID);
    assert_eq!(mesh.indices, vec![0, 1, 2]);
}

// Sibling of the above for drop_degenerate_triangles: the bits() closure
// indexed positions[] unchecked before vert()'s bounds check, so an OOB index
// panicked. It must now drop the bad triangle without panicking.
#[test]
fn drop_degenerate_skips_oob_index_without_panic() {
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        normals: vec![],
        indices: vec![
            0, 1, 2, // valid
            0, 1, 9, // out-of-bounds index → would panic in bits() pre-fix
        ],
        ..Default::default()
    };
    mesh.drop_degenerate_triangles();
    assert_eq!(mesh.indices, vec![0, 1, 2]);
}

#[test]
fn drop_thin_is_idempotent() {
    let mut mesh = Mesh {
        positions: vec![
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 5.0e-6, 0.0, // sliver
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.5, 0.0, // real
        ],
        normals: vec![],
        indices: vec![0, 1, 2, 3, 4, 5],
        ..Default::default()
    };
    mesh.drop_thin_triangles(GRID);
    let once = mesh.indices.clone();
    mesh.drop_thin_triangles(GRID);
    assert_eq!(mesh.indices, once, "second pass is a no-op");
}

#[test]
fn clean_degenerate_uses_the_reconcile_grid() {
    // clean_degenerate must drop a 10 µm sliver (below grid) and keep a
    // 30 µm one (above grid).
    let mut mesh = Mesh {
        positions: vec![
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 10.0e-6, 0.0, // below grid
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 30.0e-6, 0.0, // above grid
        ],
        normals: vec![],
        indices: vec![0, 1, 2, 3, 4, 5],
        ..Default::default()
    };
    mesh.clean_degenerate();
    assert_eq!(mesh.indices, vec![3, 4, 5]);
}

// #3988: stable in-place compaction must preserve every survivor's index order,
// handle adjacent drops and discard the same incomplete trailing triangle.
#[test]
fn issue_3988_degenerate_compaction_preserves_survivors_and_storage() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    mesh.indices = vec![0, 1, 2, 0, 0, 2, 99, 1, 2, 2, 1, 0, 1, 2];
    let ptr = mesh.indices.as_ptr();
    let capacity = mesh.indices.capacity();
    mesh.drop_degenerate_triangles();
    assert_eq!(mesh.indices, [0, 1, 2, 2, 1, 0]);
    assert_eq!(mesh.indices.as_ptr(), ptr, "compaction must reuse owned storage");
    assert_eq!(mesh.indices.capacity(), capacity);
    mesh.drop_degenerate_triangles();
    assert_eq!(mesh.indices, [0, 1, 2, 2, 1, 0]);
    let settled_ptr = mesh.indices.as_ptr();
    mesh.drop_degenerate_triangles();
    assert_eq!(mesh.indices.as_ptr(), settled_ptr, "a settled no-op pass must reuse storage");
}

// #3988: valid-index and geometric-degeneracy filters share the old retained
// capacity bound even when an upstream builder deliberately over-reserved.
#[test]
fn issue_3988_filters_release_excess_reservation_without_reordering() {
    for filter in [Mesh::validate_indices, Mesh::drop_degenerate_triangles] {
        let mut mesh = Mesh::new();
        mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        mesh.indices = Vec::with_capacity(4096);
        mesh.indices.extend_from_slice(&[0, 1, 2, 99, 1, 2, 2, 1, 0, 1]);
        let original_len = mesh.indices.len();
        filter(&mut mesh);
        assert_eq!(mesh.indices, [0, 1, 2, 2, 1, 0]);
        assert_eq!(mesh.indices.capacity(), original_len);
        // The first pass may retain the old pre-drop length, exactly as before;
        // the second pass establishes the same bound for its shorter input.
        filter(&mut mesh);
        assert_eq!(mesh.indices.capacity(), mesh.indices.len());
        let settled_ptr = mesh.indices.as_ptr();
        filter(&mut mesh);
        assert_eq!(mesh.indices.as_ptr(), settled_ptr);
    }
}

/// #4122 — `rebuilt_like` must clear `welded_in_object_frame`, the same way
/// it already nulls `instance_meta`: a rebuild changes the vertices, so a
/// prior weld's "already welded" answer no longer describes the new buffer.
#[test]
fn rebuilt_like_clears_welded_in_object_frame() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    mesh.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    mesh.indices = vec![0, 1, 2];
    mesh.welded_in_object_frame = true;

    let rebuilt = mesh.rebuilt_like(mesh.positions.clone(), mesh.normals.clone(), mesh.indices.clone());
    assert!(
        !rebuilt.welded_in_object_frame,
        "rebuilt_like must clear welded_in_object_frame like it clears instance_meta"
    );
}

/// `clear` drops the weld flag with the buffers: `build_mesh_data` skips its
/// weld on it, so a cleared and refilled mesh must not claim the old weld.
#[test]
fn clear_drops_welded_in_object_frame() {
    let mut mesh = Mesh::new();
    mesh.welded_in_object_frame = true;
    mesh.clear();
    assert!(!mesh.welded_in_object_frame);
}

use crate::test_support::open_edges as open_edges_exact;

/// A cap sliver (A, C, M), its cap neighbour across A-C, and a wall that uses
/// M as a real vertex (A-M, M-C). `cap_shares_indices` picks whether the
/// neighbour indexes the sliver's own A/C vertices (one face, as an extrusion
/// cap does) or its own copies with a different normal (the next brep face).
fn t_vertex_fixture(cap_shares_indices: bool) -> Mesh {
    let (a, c, m, x) = ([0.0f32, 0.0, 0.0], [1.0f32, 0.0, 0.0], [0.5f32, 5.0e-6, 0.0], [0.5f32, -1.0, 0.0]);
    let t = [0.5f32, 0.0, 1.0];
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut push = |p: [f32; 3], n: [f32; 3]| {
        positions.extend_from_slice(&p);
        normals.extend_from_slice(&n);
    };
    let (down, side, up) = ([0.0, 0.0, -1.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
    for p in [a, c, m, x] {
        push(p, down); // 0 A, 1 C, 2 M, 3 X
    }
    for p in [a, m, c, t] {
        push(p, side); // 4 A', 5 M', 6 C', 7 T
    }
    for p in [a, c] {
        push(p, up); // 8 A'', 9 C''
    }
    let neighbour = if cap_shares_indices { [1, 0, 3] } else { [9, 8, 3] };
    let mut indices = vec![0, 1, 2];
    indices.extend_from_slice(&neighbour);
    indices.extend_from_slice(&[4, 5, 7, 5, 6, 7]);
    Mesh {
        positions,
        normals,
        indices,
        ..Mesh::new()
    }
}

#[test]
fn drop_thin_splits_the_neighbour_at_a_shared_apex_5313() {
    let mut mesh = t_vertex_fixture(true);
    // Open before: A-X, X-C, T-A, C-T (the fixture is a patch, not a solid).
    assert_eq!(open_edges_exact(&mesh), 4);
    let vertices_before = mesh.positions.len();
    mesh.clean_degenerate_watertight();
    assert_eq!(open_edges_exact(&mesh), 4, "dropping the sliver must not open A-M-C");
    assert!(!mesh.indices.chunks_exact(3).any(|t| t == [0, 1, 2]), "sliver dropped");
    assert_eq!(mesh.indices.len(), 3 * 4, "neighbour replaced by two triangles");
    assert_eq!(mesh.positions.len(), vertices_before, "same face: the apex index is reused");
}

#[test]
fn drop_thin_split_copies_the_apex_with_the_neighbours_normal_5313() {
    let mut mesh = t_vertex_fixture(false);
    let before = open_edges_exact(&mesh);
    let vertices_before = mesh.positions.len() / 3;
    mesh.clean_degenerate_watertight();
    assert_eq!(open_edges_exact(&mesh), before);
    assert_eq!(mesh.positions.len() / 3, vertices_before + 1, "one apex copy appended");
    let b = vertices_before * 3;
    assert_eq!(&mesh.positions[b..b + 3], &[0.5, 5.0e-6, 0.0], "apex copied bit-exactly");
    assert_eq!(&mesh.normals[b..b + 3], &[0.0, 0.0, 1.0], "normal taken from the split face");
}

#[test]
fn clean_degenerate_still_only_drops_indices_5313() {
    // The textured channel keeps a parallel UV array outside `Mesh`, so the
    // plain pass must never append a vertex, even where the watertight one
    // would split.
    let mut mesh = t_vertex_fixture(false);
    let positions = mesh.positions.clone();
    mesh.clean_degenerate();
    assert_eq!(mesh.positions, positions);
    assert!(open_edges_exact(&mesh) > 4, "plain drop leaves the T-junction open");
}

#[test]
fn watertight_clean_still_just_drops_a_flap_5313() {
    // The flap of `drop_thin_does_not_open_a_crack_in_a_closed_solid`: its apex
    // (index 4) is used by no other triangle, so nothing is split.
    let pos = vec![
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.5, 5.0e-6, 0.0,
    ];
    let mut mesh = Mesh {
        positions: pos,
        normals: vec![],
        indices: vec![0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3, 0, 1, 4],
        ..Mesh::new()
    };
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices, vec![0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
    assert_eq!(mesh.positions.len(), 15);
}

#[test]
fn watertight_clean_repairs_a_nested_sliver_fan_5313() {
    // A run of collinear profile points A, M1, M2, M3, C (each ~1e-7 off the
    // line, far below the grid). Earcut fans them into NESTED slivers: A-C at
    // M2, then A-M2 at M1 and M2-C at M3. The walls run A-M1-M2-M3-C, so M2
    // touches neither A nor C directly; it is only reachable through the inner
    // slivers' long edges, which must count as joined once they are repaired.
    let xs = [0.0f32, 1.0, 2.0, 3.0, 4.0];
    let ys = [0.0f32, 1.0e-7, 2.0e-7, 1.0e-7, 0.0];
    let mut positions = Vec::new();
    for (x, y) in xs.iter().zip(ys) {
        positions.extend_from_slice(&[*x, y, 0.0]); // 0 A, 1 M1, 2 M2, 3 M3, 4 C
    }
    positions.extend_from_slice(&[2.0, -1.0, 0.0]); // 5 X, across A-C
    positions.extend_from_slice(&[2.0, 1.0, 1.0]); // 6 T, wall apex
    let (a, m1, m2, m3, c, x, t) = (0, 1, 2, 3, 4, 5, 6);
    let mut indices = vec![a, c, m2, a, m2, m1, m2, c, m3]; // the fan
    indices.extend_from_slice(&[c, a, x]); // the triangle across A-C
    for (p, q) in [(a, m1), (m1, m2), (m2, m3), (m3, c)] {
        indices.extend_from_slice(&[p, q, t]); // walls on the collinear run
    }
    let mesh = Mesh {
        positions,
        normals: vec![],
        indices,
        ..Mesh::new()
    };
    // Patch boundary alone: A-X, X-C, A-T, T-C.
    let mut plain = mesh.clone();
    plain.clean_degenerate();
    assert!(open_edges_exact(&plain) > 4, "plain drop leaves the run open");
    let mut repaired = mesh;
    repaired.clean_degenerate_watertight();
    assert_eq!(open_edges_exact(&repaired), 4, "every wall edge on the run is matched");
}

#[test]
fn watertight_clean_leaves_an_apex_only_touched_elsewhere_5313() {
    // M is used by a kept triangle, but not along A-M or M-C: splitting A-C
    // at M would only trade the open edge A-C for two open edges A-M, M-C.
    let positions = vec![
        0.0, 0.0, 0.0, // 0 A
        1.0, 0.0, 0.0, // 1 C
        0.5, 5.0e-6, 0.0, // 2 M
        0.5, -1.0, 0.0, // 3 X
        0.5, 1.0, 1.0, // 4 T
        0.6, 1.0, 1.0, // 5 U
    ];
    let mut mesh = Mesh {
        positions,
        normals: vec![],
        indices: vec![0, 1, 2, 1, 0, 3, 2, 4, 5],
        ..Mesh::new()
    };
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices, vec![1, 0, 3, 2, 4, 5], "sliver dropped, nothing split");
}

/// #8156: a needle tetrahedron (A-B 0.1 mm, the rest ~22-25 m; faces ACB and
/// ABD exceed the 1e5 edge ratio) wound outward, so every edge is used once in
/// each direction.
fn needle_tetrahedron() -> Mesh {
    Mesh {
        positions: vec![0.0, 0.0, 0.0, 1.0e-4, 0.0, 0.0, 10.0, 20.0, 0.0, 10.0, 5.0, 20.0],
        indices: vec![0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
        ..Mesh::new()
    }
}

#[test]
fn issue_8156_a_strictly_closed_mesh_keeps_its_needles() {
    let mut mesh = needle_tetrahedron();
    assert!(crate::exact_topology::strict_closed_mesh(&mesh), "fixture premise");
    mesh.drop_degenerate_triangles_unless_closed();
    assert_eq!(mesh.indices, needle_tetrahedron().indices, "the closed shell is left alone");

    // The unconditional backstop still drops both needle faces.
    mesh.drop_degenerate_triangles();
    assert_eq!(mesh.indices, vec![0, 3, 2, 1, 2, 3]);
}

#[test]
fn issue_8156_an_open_mesh_still_loses_its_needles() {
    // Without face BCD the shell is open, so the exemption does not apply.
    let mut mesh = needle_tetrahedron();
    mesh.indices.truncate(9);
    mesh.drop_degenerate_triangles_unless_closed();
    assert_eq!(mesh.indices, vec![0, 3, 2]);

    // A bit-identical pair is refused by the closure test itself, so a shell
    // carrying an f32 collapse is never exempt either.
    let mut collapsed = needle_tetrahedron();
    collapsed.positions[3] = 0.0;
    collapsed.drop_degenerate_triangles_unless_closed();
    assert_eq!(collapsed.indices, vec![0, 3, 2, 1, 2, 3]);

    // An incomplete trailing triangle goes, exactly as with the plain drop.
    let mut clean = Mesh { positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], ..Mesh::new() };
    clean.indices = vec![0, 1, 2, 2, 1];
    clean.drop_degenerate_triangles_unless_closed();
    assert_eq!(clean.indices, vec![0, 1, 2]);
}

#[test]
fn subdividing_shared_diagonal_keeps_one_midpoint_and_valid_winding_13373() {
    let mut square = Mesh::new();
    square.positions = vec![0., 0., 0., 2., 0., 0., 2., 2., 0., 0., 2., 0.];
    square.normals = [0., 0., 1.].repeat(4);
    // The two faces traverse the diagonal in opposite directions. The
    // invalid face and trailing index must never create midpoint vertices.
    square.indices = vec![0, 1, 2, 0, 2, 3, 0, 1, u32::MAX, 3];
    square.origin = [100_000., 200_000., 7.];
    square.rtc_applied = true;
    square.instance_meta = Some(InstanceMeta::instanceable(42, None));

    let refined = square.subdivided(1);
    assert_eq!(refined.origin, square.origin);
    assert!(refined.rtc_applied);
    assert!(refined.instance_meta.is_none());
    assert_eq!(refined.triangle_count(), 8);
    assert_eq!(refined.vertex_count(), 9);
    assert_eq!(refined.normals, [0., 0., 1.].repeat(9));
    let point = |i: u32| {
        let offset = 3 * i as usize;
        Point3::from_slice(&refined.positions[offset..offset + 3])
    };
    let mut center = None;
    for tri in refined.indices.chunks_exact(3) {
        let (a, b, c) = (point(tri[0]), point(tri[1]), point(tri[2]));
        assert_eq!((b - a).cross(&(c - a)).z, 1.);
        for &i in tri {
            if point(i) == Point3::new(1., 1., 0.) {
                assert_eq!(*center.get_or_insert(i), i);
            }
        }
    }
    assert!(center.is_some());
}

// ---------------------------------------------------------------------------
// #14048 packet A023: cleanup, T-junction, weld, clip and subdivision.
// ---------------------------------------------------------------------------

fn tagged(mut mesh: Mesh) -> Mesh {
    let tag = PlaneTag { n: [0.0, 0.0, 1.0], d: 0.0 };
    mesh.plane_tags = Some(vec![tag; mesh.indices.len() / 3]);
    mesh
}

/// `plane_tags` are 1:1 with the triangles, so every pass that drops one must
/// forget them (`Mesh::plane_tags`). The T-junction pass only did so when it
/// also split; the index compactions never did.
#[test]
fn dropping_a_triangle_forgets_the_plane_tags_14048() {
    let real = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    let sliver = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 0.0, 0.0]];

    let mut kept = tagged(mesh_from_tris(&[real, real]));
    kept.drop_thin_triangles(crate::kernel::mesh_bridge::SNAP_GRID);
    assert_eq!(kept.plane_tags.as_ref().map(Vec::len), Some(2), "nothing dropped: tags kept");

    let mut thin = tagged(mesh_from_tris(&[real, sliver]));
    thin.drop_thin_triangles(crate::kernel::mesh_bridge::SNAP_GRID);
    assert_eq!(thin.triangle_count(), 1);
    assert!(thin.plane_tags.is_none(), "drop_thin_triangles");

    let mut watertight = tagged(mesh_from_tris(&[real, sliver]));
    watertight.clean_degenerate_watertight();
    assert!(watertight.plane_tags.is_none(), "clean_degenerate_watertight without a split");

    let mut oob = tagged(mesh_from_tris(&[real, real]));
    oob.indices[5] = 99;
    oob.validate_indices();
    assert_eq!(oob.triangle_count(), 1);
    assert!(oob.plane_tags.is_none(), "validate_indices");

    let mut valid = tagged(mesh_from_tris(&[real, real]));
    valid.validate_indices();
    assert!(valid.plane_tags.is_some(), "validate_indices kept every triangle");

    let mut collapsed = tagged(mesh_from_tris(&[real, real]));
    collapsed.indices[4] = collapsed.indices[3];
    collapsed.drop_degenerate_triangles();
    assert_eq!(collapsed.triangle_count(), 1);
    assert!(collapsed.plane_tags.is_none(), "drop_degenerate_triangles");
}

/// The box clip drops triangles too. A clip that keeps them all keeps the tags.
#[test]
fn clipping_a_triangle_forgets_the_plane_tags_14122() {
    let near = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    let far = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 9.0, 0.0]];
    for (second, dropped) in [(near, 0), (far, 1)] {
        let mut mesh = tagged(mesh_from_tris(&[near, second]));
        assert_eq!(mesh.clip_triangles_to_aabb([0.0; 3], [1.0, 1.0, 0.0], 0.01), dropped);
        assert_eq!(mesh.plane_tags.is_some(), dropped == 0, "{dropped} dropped");
    }
}

/// A trailing index that completes no triangle is not a dropped triangle, so
/// the tags still describe every triangle there is.
#[test]
fn a_stray_index_does_not_forget_the_plane_tags_14122() {
    let real = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    let mut mesh = tagged(mesh_from_tris(&[real, real]));
    mesh.indices.push(0);
    mesh.drop_thin_triangles(crate::kernel::mesh_bridge::SNAP_GRID);
    assert_eq!(mesh.indices.len(), 6);
    assert_eq!(mesh.plane_tags.as_ref().map(Vec::len), Some(2));
}

/// A position buffer with a stray trailing float: an apex copy appended after
/// it would get index `len / 3` while its floats start one past `3 * index`,
/// so the new vertex would straddle the stray float. The split reuses the
/// sliver's own apex instead.
#[test]
fn a_t_junction_split_never_appends_after_stray_floats_14048() {
    let mut mesh = t_vertex_fixture(false);
    mesh.positions.push(7.5);
    mesh.normals.push(7.5);
    let floats = mesh.positions.len();
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices.len(), 3 * 4, "the neighbour is still split");
    assert_eq!(mesh.positions.len(), floats, "no vertex appended after the stray float");
    let vertices = (mesh.positions.len() / 3) as u32;
    assert!(mesh.indices.iter().all(|&i| i < vertices));
    for &i in &mesh.indices {
        let b = i as usize * 3;
        assert!(!mesh.positions[b..b + 3].contains(&7.5), "vertex {i} reads the stray float");
    }
}

/// The neighbour across the sliver's long edge spells its shared corner A as
/// `-0.0`. It is the same point, so the T-junction is repaired as for `+0.0`.
#[test]
fn a_negative_zero_corner_still_meets_its_long_edge_14048() {
    let mut mesh = t_vertex_fixture(false);
    // Vertex 8 is the neighbour's own copy of A = (0, 0, 0).
    mesh.positions[24] = -0.0;
    let vertices_before = mesh.positions.len() / 3;
    mesh.clean_degenerate_watertight();
    assert_eq!(mesh.indices.len(), 3 * 4, "neighbour replaced by two triangles");
    assert_eq!(mesh.positions.len() / 3, vertices_before + 1, "one apex copy appended");
    let b = vertices_before * 3;
    assert_eq!(&mesh.positions[b..b + 3], &[0.5, 5.0e-6, 0.0]);
    assert_eq!(mesh.positions[24].to_bits(), (-0.0f32).to_bits(), "the corner keeps its spelling");
}

/// Here the wall spells the apex `-0.0`. The sliver and its neighbour agree on
/// the long edge, but nothing joins the apex to it as spelled, so the repair
/// has to look at the folded edge although the edge as spelled has an entry.
#[test]
fn a_negative_zero_apex_is_still_joined_to_its_wall_14122() {
    let mut mesh = t_vertex_fixture(false);
    // Vertex 5 is the wall's own copy of M = (0.5, 5e-6, 0).
    mesh.positions[17] = -0.0;
    let vertices_before = mesh.positions.len() / 3;
    mesh.clean_degenerate_watertight();
    assert_eq!(
        mesh.indices.len(),
        3 * 4,
        "neighbour replaced by two triangles"
    );
    assert_eq!(
        mesh.positions.len() / 3,
        vertices_before + 1,
        "one apex copy appended"
    );
}

/// Two coincident vertices welded by position: one output vertex whose normal
/// is the normalized f64 sum of the contributors, up-Z when they cancel, and
/// none at all when the input normals are absent or incomplete.
#[test]
fn welded_by_position_averages_only_complete_normals_14048() {
    let weld = |n0: [f32; 3], n1: [f32; 3], complete: bool| {
        let mut m = Mesh::new();
        m.positions.extend_from_slice(&[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        m.normals.extend_from_slice(&n0);
        m.normals.extend_from_slice(&n1);
        m.normals.extend_from_slice(&[0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
        if !complete {
            m.normals.truncate(9);
        }
        m.indices.extend_from_slice(&[0, 2, 3, 1, 2, 3]);
        m.welded_by_position(1.0e-6)
    };
    let orthogonal = weld([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], true);
    assert_eq!(orthogonal.positions.len(), 9);
    let half = (1.0f64 / 2.0f64.sqrt()) as f32;
    assert_eq!(&orthogonal.normals[..3], &[half, half, 0.0]);
    assert_eq!(&orthogonal.normals[3..], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);

    let opposing = weld([0.0, 0.0, 1.0], [0.0, 0.0, -1.0], true);
    assert_eq!(&opposing.normals[..3], &[0.0, 0.0, 1.0], "cancellation falls back to up-Z");

    // A lone contributor's signed zero survives the sum bit for bit.
    let signed = weld([-0.0, 0.0, 1.0], [-0.0, 0.0, 1.0], true);
    assert_eq!(signed.normals[0].to_bits(), (-0.0f32).to_bits());

    let incomplete = weld([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], false);
    assert_eq!(incomplete.positions.len(), 9);
    assert!(incomplete.normals.is_empty());

    let mut absent = Mesh::new();
    absent.positions.extend_from_slice(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    absent.indices.extend_from_slice(&[0, 1, 2]);
    let absent = absent.welded_by_position(1.0e-6);
    assert_eq!(absent.indices, vec![0, 1, 2]);
    assert!(absent.normals.is_empty());
}

/// An indexed host keeps each vertex once however many triangles use it, so
/// the compacted buffers need room for the vertices, not three floats per
/// kept index.
#[test]
fn clip_to_aabb_reserves_for_vertices_not_corners_14048() {
    let mut m = Mesh::new();
    for y in 0..4 {
        for x in 0..4 {
            m.positions.extend_from_slice(&[x as f32, y as f32, 0.0]);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
    }
    for y in 0..3u32 {
        for x in 0..3u32 {
            let v = y * 4 + x;
            m.indices.extend_from_slice(&[v, v + 1, v + 5, v, v + 5, v + 4]);
        }
    }
    let kept_indices = m.indices.len();
    m.positions.extend_from_slice(&[0.5, -50.0, 0.0]);
    m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    m.indices.extend_from_slice(&[0, 1, 16]);
    assert_eq!(m.clip_triangles_to_aabb([0.0, 0.0, 0.0], [3.0, 3.0, 0.0], 0.01), 1);
    assert_eq!(m.positions.len(), 16 * 3);
    assert!(m.positions.capacity() < kept_indices * 3, "positions capacity {}", m.positions.capacity());
    assert!(m.normals.capacity() < kept_indices * 3, "normals capacity {}", m.normals.capacity());
}

/// `subdivided(0)` is the mesh itself; positive levels compose, and every
/// level carries the frame metadata and drops the instancing side-channel.
#[test]
fn subdivided_levels_compose_and_keep_the_frame_14048() {
    let mut m = mesh_from_tris(&[[[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 2.0, 0.0]]]);
    m.origin = [10.0, 20.0, 30.0];
    m.rtc_applied = true;
    let zero = m.subdivided(0);
    assert_eq!((zero.positions.clone(), zero.indices.clone(), zero.origin), (m.positions.clone(), m.indices.clone(), m.origin));
    let two = m.subdivided(2);
    let one_one = m.subdivided(1).subdivided(1);
    assert_eq!(two.indices.len(), 3 * 16);
    assert_eq!((&two.positions, &two.normals, &two.indices), (&one_one.positions, &one_one.normals, &one_one.indices));
    assert_eq!((two.origin, two.rtc_applied), ([10.0, 20.0, 30.0], true));
}

/// A chain of `N` degenerate needles where each shares a paired edge with the
/// next peels layer by layer in linear time when one end is open, and stays
/// intact when both ends are paired (even when another part of the mesh is open).
#[test]
fn degenerate_peeling_handles_a_long_chain_and_preserves_original_duplicates() {
    const N: usize = 4_000;
    let build = |close_start: bool| {
        let mut m = Mesh::new();
        // Vertex 0 = far apex C, vertex 1 = backing apex D, vertices 2..=N+2 = P_k.
        m.positions.extend_from_slice(&[0.0, 0.0, 100.0, -10.0, 0.0, 0.0]);
        for k in 0..=N {
            m.positions.extend_from_slice(&[0.0, k as f32 * 5.0e-4, 0.0]);
        }
        let (c, d) = (0u32, 1u32);
        let p = |k: usize| (2 + k) as u32;
        for k in 0..N {
            // Degenerate needle (100 m / 0.5 mm = 200,000 > 1e5).
            m.indices.extend_from_slice(&[p(k), c, p(k + 1)]);
            // Non-degenerate backing face (10 m / 0.5 mm = 20,000 < 1e5).
            m.indices.extend_from_slice(&[p(k), p(k + 1), d]);
        }
        // Pair the far end edge (C, P_N).
        m.indices.extend_from_slice(&[p(N), c, d]);
        if close_start {
            // Pair the near end edge (P_0, C), plus an unrelated loose triangle so
            // `strict_closed_mesh` is false and the peeling pass actually runs.
            m.indices.extend_from_slice(&[c, p(0), d]);
            let loose = (m.positions.len() / 3) as u32;
            m.positions.extend_from_slice(&[50.0, 0.0, 0.0, 51.0, 0.0, 0.0, 50.0, 1.0, 0.0]);
            m.indices.extend_from_slice(&[loose, loose + 1, loose + 2]);
        }
        m
    };

    let mut open_chain = build(false);
    open_chain.drop_degenerate_triangles_unless_closed();
    assert_eq!(open_chain.triangle_count(), N + 1, "all {N} chained needles peel off");

    let mut paired_band = build(true);
    let expected = paired_band.triangle_count();
    paired_band.drop_degenerate_triangles_unless_closed();
    assert_eq!(paired_band.triangle_count(), expected, "paired band of {N} needles stays");

    // Two identical ORIGINAL non-degenerate faces (including 40,000-aspect needles
    // that were NOT put back by `close_needle_gaps`) must not be deduplicated.
    let (a, b, c, d) = ([0.0f32, 0.0, 0.0], [0.0, 0.0001, 0.0], [0.0, 0.0, 4.0], [-0.25, 0.0, 0.0]);
    let mut orig_dup = mesh_from_tris(&[[a, b, d], [b, c, d], [c, a, d], [a, c, b]]);
    orig_dup.merge(&mesh_from_tris(&[[a, c, b]]));
    orig_dup.drop_degenerate_triangles_unless_closed();
    assert_eq!(orig_dup.triangle_count(), 5, "original duplicate faces are not deduplicated");
}
