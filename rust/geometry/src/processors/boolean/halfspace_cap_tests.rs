// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::{Mesh, Point3, Vector3};
use crate::csg::{ClippingProcessor, Plane};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

/// Outward-wound watertight unit cube, one face per quad → two triangles,
/// vertices duplicated per triangle (as the clipper itself emits them).
fn unit_box() -> Mesh {
    let c = [
        [0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0],
    ];
    let tris: [[usize; 3]; 12] = [
        [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
        [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
        [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
    ];
    let mut m = Mesh::new();
    for t in tris {
        let base = (m.positions.len() / 3) as u32;
        for &vi in &t {
            m.positions.extend_from_slice(&c[vi]);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    m
}

#[test]
fn cap_pairs_by_direction_presence_even_with_repeated_faces_13373() {
    // Two copies with the same winding still have one boundary. Adding a
    // single reverse face pairs all three edges, even at unequal counts.
    let mut sheet = Mesh::new();
    sheet.positions = vec![0., 0., 0., 2., 0., 0., 0., 2., 0.];
    sheet.normals = [0., 0., 1.].repeat(3);
    sheet.indices = vec![0, 1, 2, 0, 1, 2];
    let mut repeated = sheet.clone();
    assert!(cap_half_space_clip(&mut repeated, Point3::origin(), Vector3::z()));
    assert!(repeated.indices.len() > sheet.indices.len());

    sheet.indices.extend_from_slice(&[2, 1, 0]);
    let before = sheet.clone();
    assert!(!cap_half_space_clip(&mut sheet, Point3::origin(), Vector3::z()));
    assert_eq!(sheet.indices, before.indices);
    assert_eq!(sheet.positions, before.positions);
}

#[test]
fn cap_refuses_an_invalid_index_before_writing_a_section_13373() {
    let mut mesh = ClippingProcessor::new()
        .clip_mesh(&unit_box(), &Plane::new(Point3::new(0., 0., 0.5), Vector3::z()))
        .unwrap();
    mesh.indices.extend_from_slice(&[0, 1, u32::MAX]);
    let before = mesh.clone();
    assert!(!cap_half_space_clip(&mut mesh, Point3::new(0., 0., 0.5), Vector3::z()));
    assert_eq!(mesh.positions, before.positions);
    assert_eq!(mesh.normals, before.normals);
    assert_eq!(mesh.indices, before.indices);
}

/// Open boundary edges, vertices welded on a 10 µm grid.
fn open_edges(m: &Mesh) -> usize {
    use std::collections::HashMap;
    let key = |i: usize| -> (i64, i64, i64) {
        (
            (m.positions[i * 3] as f64 * 1.0e5).round() as i64,
            (m.positions[i * 3 + 1] as f64 * 1.0e5).round() as i64,
            (m.positions[i * 3 + 2] as f64 * 1.0e5).round() as i64,
        )
    };
    let mut vid: HashMap<(i64, i64, i64), u32> = HashMap::new();
    let mut bal: HashMap<(u32, u32), i32> = HashMap::new();
    for tri in m.indices.chunks_exact(3) {
        let mut id = [0u32; 3];
        for (j, &vi) in tri.iter().enumerate() {
            let k = key(vi as usize);
            let n = vid.len() as u32;
            id[j] = *vid.entry(k).or_insert(n);
        }
        for (x, y) in [(id[0], id[1]), (id[1], id[2]), (id[2], id[0])] {
            if x == y {
                continue; // A weld-collapsed edge has no boundary.
            }
            let (kk, s) = if x < y { ((x, y), 1) } else { ((y, x), -1) };
            *bal.entry(kk).or_insert(0) += s;
        }
    }
    bal.values().filter(|&&v| v != 0).count()
}

fn signed_volume(m: &Mesh) -> f64 {
    let p = |i: usize| {
        [
            m.positions[i * 3] as f64,
            m.positions[i * 3 + 1] as f64,
            m.positions[i * 3 + 2] as f64,
        ]
    };
    let mut vol = 0.0;
    for tri in m.indices.chunks_exact(3) {
        let (a, b, c) = (p(tri[0] as usize), p(tri[1] as usize), p(tri[2] as usize));
        vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6.0;
    }
    vol
}

/// Extrude a CCW 2D profile (XY) along Z into a watertight, outward-wound
/// prism: side quads + earcut top/bottom caps, vertices duplicated per
/// triangle (as the clipper emits them). Lets a test build a NON-CONVEX host
/// whose thickness-slice section is itself non-convex/disjoint.
fn extrude_profile(profile: &[[f32; 2]], z0: f32, z1: f32) -> Mesh {
    use crate::triangulation::triangulate_polygon;
    use nalgebra::Point2;
    let mut m = Mesh::new();
    let mut push = |a: [f32; 3], b: [f32; 3], c: [f32; 3]| {
        let base = (m.positions.len() / 3) as u32;
        for v in [a, b, c] {
            m.positions.extend_from_slice(&v);
            m.normals.extend_from_slice(&[0.0, 0.0, 0.0]);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    };
    let n = profile.len();
    for i in 0..n {
        let a = profile[i];
        let b = profile[(i + 1) % n];
        let (a0, b0) = ([a[0], a[1], z0], [b[0], b[1], z0]);
        let (b1, a1) = ([b[0], b[1], z1], [a[0], a[1], z1]);
        push(a0, b0, b1); // outward (CCW profile ⇒ interior on the left)
        push(a0, b1, a1);
    }
    let pts: Vec<Point2<f64>> = profile
        .iter()
        .map(|p| Point2::new(p[0] as f64, p[1] as f64))
        .collect();
    let idx = triangulate_polygon(&pts).expect("earcut profile");
    for t in idx.chunks_exact(3) {
        let (a, b, c) = (profile[t[0]], profile[t[1]], profile[t[2]]);
        // top cap (+Z, CCW), bottom cap (−Z, reversed) → outward both.
        push([a[0], a[1], z1], [b[0], b[1], z1], [c[0], c[1], z1]);
        push([a[0], a[1], z0], [c[0], c[1], z0], [b[0], b[1], z0]);
    }
    m
}

/// General guard for the material-layer cap on irregular hosts: an inner
/// slab built by the SAME two-pass clip the layer slicer runs (after_prev,
/// then the FLIPPED before_next) must come out watertight even when the cut
/// section is non-convex. The host is a U-profile prism, so a thickness (Y)
/// slice through the arms is two disjoint columns — a genuinely non-convex,
/// multi-loop cut section the cap has to triangulate. (The specific ULP-twin
/// weld regression is pinned by `cap_welds_ulp_twin_section_corner` below.)
#[test]
fn two_pass_layer_clip_on_nonconvex_profile_is_watertight() {
    // U opening +Y: arms at x∈[0,1] and x∈[2,3] for y∈[1,3], joined y∈[0,1].
    let u = [
        [0.0f32, 0.0], [3.0, 0.0], [3.0, 3.0], [2.0, 3.0],
        [2.0, 1.0], [1.0, 1.0], [1.0, 3.0], [0.0, 3.0],
    ];
    let host = extrude_profile(&u, 0.0, 2.5);
    assert_eq!(open_edges(&host), 0, "fixture U-prism must be watertight");

    // A thin inner slab in the arms band y∈[1.6,2.4] (section = two columns).
    let clipper = ClippingProcessor::new();
    let after_prev = Plane::new(Point3::new(0.0, 1.6, 0.0), Vector3::new(0.0, 1.0, 0.0));
    let before_next = Plane::new(Point3::new(0.0, 2.4, 0.0), Vector3::new(0.0, 1.0, 0.0));

    let mut slab = clipper.clip_mesh(&host, &after_prev).unwrap();
    assert!(cap_half_space_clip(&mut slab, after_prev.point, after_prev.normal));
    let flipped = Plane::new(before_next.point, -before_next.normal);
    let mut slab = clipper.clip_mesh(&slab, &flipped).unwrap();
    assert!(cap_half_space_clip(&mut slab, flipped.point, flipped.normal));

    assert_eq!(
        open_edges(&slab), 0,
        "two-pass-clipped non-convex inner slab must be watertight after capping"
    );
    // Two columns, each 1×0.8×2.5 ⇒ |V| = 4.0; positive ⇒ outward winding.
    let v = signed_volume(&slab);
    assert!(v > 0.0, "slab winding must stay outward (got {v})");
    assert!((v - 4.0).abs() < 1.0e-3, "slab volume should be ~4.0, got {v}");
}

/// Precise regression for the weld fix: a cut section whose boundary loop has
/// ONE corner stored as two ~1-ULP-apart f32 values (geometrically the same
/// point, as the two-pass layer clip produces on irregular profiles). With
/// exact-bit welding those twins stay separate, the boundary chain dead-ends
/// at that corner, the cap drops the whole loop and the section stays open
/// (the observed open edges). The spatial-grid weld collapses the twins so
/// the loop closes. Fixture: a unit box with its z=0 cap removed (open
/// section) and the right wall's shared bottom corner nudged 1 ULP in x.
#[test]
fn cap_welds_ulp_twin_section_corner() {
    let one_ulp = f32::from_bits(1.0f32.to_bits() + 1); // next f32 after 1.0
    let c = [
        [0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0],
    ];
    let c1_twin = [one_ulp, 0.0, 0.0]; // coincident with c[1] but 1 ULP off
    let mut m = Mesh::new();
    let mut push = |a: [f32; 3], b: [f32; 3], cc: [f32; 3]| {
        let base = (m.positions.len() / 3) as u32;
        for v in [a, b, cc] {
            m.positions.extend_from_slice(&v);
            m.normals.extend_from_slice(&[0.0, 0.0, 0.0]);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    };
    // unit box MINUS its z=0 cap; right wall uses c1_twin for the shared
    // bottom-front corner so the z=0 loop has the coincident twin.
    push(c[4], c[5], c[6]); push(c[4], c[6], c[7]); // top   (z=1)
    push(c[0], c[1], c[5]); push(c[0], c[5], c[4]); // front (y=0) — c[1]
    push(c1_twin, c[2], c[6]); push(c1_twin, c[6], c[5]); // right (x=1) — twin
    push(c[2], c[3], c[7]); push(c[2], c[7], c[6]); // back  (y=1)
    push(c[3], c[0], c[4]); push(c[3], c[4], c[7]); // left  (x=0)

    assert!(open_edges(&m) > 0, "fixture is open at z=0 before capping");
    assert!(cap_half_space_clip(
        &mut m,
        Point3::new(0.5, 0.5, 0.0),
        Vector3::new(0.0, 0.0, 1.0)
    ));
    assert_eq!(
        open_edges(&m), 0,
        "cap must weld the ~1-ULP section twin and close the z=0 face"
    );
}

/// Regression for the #1024 BSP-cap deletion: an unbounded `IfcHalfSpaceSolid`
/// DIFFERENCE (the plane clip) must leave a watertight, correctly-wound solid,
/// not the open inverted shell the uncapped clip produced (AC20 gable walls).
#[test]
fn unbounded_half_space_clip_is_capped_and_watertight() {
    let bx = unit_box();
    assert_eq!(open_edges(&bx), 0, "fixture box must be watertight");
    assert!((signed_volume(&bx) - 1.0).abs() < 1.0e-6);

    // Keep the +z half — exactly what clip_mesh_with_half_space does.
    let clip_normal = Vector3::new(0.0, 0.0, 1.0);
    let plane_point = Point3::new(0.5, 0.5, 0.5);
    let clipper = ClippingProcessor::new();
    let mut clipped = clipper
        .clip_mesh(&bx, &Plane::new(plane_point, clip_normal))
        .unwrap();

    // Pre-fix: the cut cross-section is left open.
    assert!(open_edges(&clipped) > 0, "raw plane clip leaves the section open");
    let tris_before = clipped.indices.len() / 3;

    assert!(cap_half_space_clip(&mut clipped, plane_point, clip_normal));

    assert_eq!(open_edges(&clipped), 0, "capped clip must be watertight");
    assert!(clipped.indices.len() / 3 > tris_before, "cap must add triangles");
    // Closed kept-half of the unit box → +0.5 (positive ⇒ outward winding).
    let v = signed_volume(&clipped);
    assert!((v - 0.5).abs() < 1.0e-5, "capped half-box volume should be +0.5, got {v}");
}

/// Pins the winding property the maintainer explicitly asked to carry over
/// from #2171: "cap winding derived from the cut direction coming out
/// inverted on both pieces". A volume-conservation-only test (like the one
/// above) passes straight through that bug — a mesh whose cap triangles are
/// wound inward can still integrate to the right positive magnitude if only
/// a minority of the surface is misoriented relative to its area, which is
/// exactly why the #2171 bug survived its own test suite. This asserts the
/// GEOMETRIC orientation of every cap triangle directly, on BOTH pieces you
/// get from cutting the same plane in each direction (`clip_normal = +z`
/// keeping the top half, `clip_normal = -z` keeping the bottom half — the
/// same two branches `clip_mesh_with_half_space` takes for
/// `AgreementFlag = .T.` vs `.F.`), not just their summed volume.
#[test]
fn cap_winding_faces_away_from_kept_material_on_both_complementary_pieces() {
    let bx = unit_box();
    let plane_point = Point3::new(0.5, 0.5, 0.5);
    let clipper = ClippingProcessor::new();

    for &clip_normal in &[Vector3::new(0.0, 0.0, 1.0), Vector3::new(0.0, 0.0, -1.0)] {
        let mut clipped = clipper
            .clip_mesh(&bx, &Plane::new(plane_point, clip_normal))
            .unwrap();
        let tris_before = clipped.indices.len() / 3;
        assert!(cap_half_space_clip(&mut clipped, plane_point, clip_normal));
        assert!(
            clipped.indices.len() / 3 > tris_before,
            "cap must add triangles for clip_normal={clip_normal:?}"
        );

        // Outward normal of the KEPT solid at the cut face points away from
        // the kept material, i.e. opposite the direction that was kept.
        let expected_outward = -clip_normal;
        let p = |i: u32| -> Point3<f64> {
            let b = i as usize * 3;
            Point3::new(
                clipped.positions[b] as f64,
                clipped.positions[b + 1] as f64,
                clipped.positions[b + 2] as f64,
            )
        };
        for tri in clipped.indices[tris_before * 3..].as_chunks::<3>().0 {
            let (a, b, c) = (p(tri[0]), p(tri[1]), p(tri[2]));
            let n = (b - a).cross(&(c - a));
            assert!(
                n.dot(&expected_outward) > 0.0,
                "cap triangle wound inward for clip_normal={clip_normal:?}: geo_n={n:?}"
            );
        }
    }
}

/// #13373: two smaller tubes run through the opening of a larger tube.
/// The section has material at depths 0 and 2, and holes at depths 1 and 3.
/// Each inner tube owns only its own bore, even though both bores have depth 3.
#[test]
fn cap_preserves_nested_tubes_and_their_individual_bores() {
    use crate::extrusion::extrude_profile_watertight;
    use crate::mesh_check::{is_watertight, signed_volume, surface_area};
    use crate::profile::{rectangle_ring, Profile2D};

    let tube = |x: f64, width: f64, bore: f64| {
        let mut profile = Profile2D::new(rectangle_ring(width, width));
        let mut hole = rectangle_ring(bore, bore);
        hole.reverse();
        profile.add_hole(hole);
        let placement = nalgebra::Translation3::new(x, 0.0, 0.0).to_homogeneous();
        extrude_profile_watertight(&profile, 4.0, Some(placement)).unwrap()
    };
    let outer = tube(0.0, 16.0, 12.0);
    let left = tube(-3.0, 4.0, 2.0);
    let right = tube(3.0, 4.0, 2.0);
    let section_area = (16.0 * 16.0 - 12.0 * 12.0) + 2.0 * (4.0 * 4.0 - 2.0 * 2.0);
    let point = Point3::new(0.0, 0.0, 1.0);

    // The first loop encountered need not be the outermost one.
    for tubes in [[&outer, &left, &right], [&right, &left, &outer]] {
        let mut host = Mesh::new();
        for part in tubes {
            host.merge(part);
        }
        for (normal, height) in [(Vector3::z(), 3.0), (-Vector3::z(), 1.0)] {
            let mut cut = ClippingProcessor::new()
                .clip_mesh(&host, &Plane::new(point, normal))
                .unwrap();
            let before = surface_area(&cut).unwrap();
            assert!(cap_half_space_clip(&mut cut, point, normal));
            assert!(is_watertight(&cut), "unpaired tube wall for {normal:?}");
            let added = surface_area(&cut).unwrap() - before;
            assert!((added - section_area).abs() < 1.0e-6, "cap area {added}");
            let volume = signed_volume(&cut);
            assert!(
                (volume - section_area * height).abs() < 1.0e-6,
                "volume {volume}"
            );
        }
    }
}

/// Kernel-review counterexample (PR #2260, louistrue): a unit box clipped at
/// z=0.5 closes cleanly on its own, but if a SEPARATE dangling triangle with
/// exactly one fully-on-plane edge (and a third vertex off-plane) is also
/// present in the mesh, that triangle's on-plane edge gets enrolled in the
/// boundary chain walk, dead-ends (its far vertex has no continuation), and
/// is silently dropped by the `None => loop_v.clear()` arm — never affecting
/// `outer_count`/`outer_filled`. The dangling triangle's edges stay open
/// (never welded to anything else in the mesh) yet `cap_half_space_clip`
/// still reports `capped = true`, contradicting both its own doc ("a
/// boundary that does not close bails") and the property #1810 zone
/// splitting depends on (a trustworthy per-piece "was the cut closed"
/// signal).
#[test]
fn cap_reports_false_when_a_dangling_on_plane_edge_stays_open() {
    let bx = unit_box();
    let clip_normal = Vector3::new(0.0, 0.0, 1.0);
    let plane_point = Point3::new(0.5, 0.5, 0.5);
    let clipper = ClippingProcessor::new();
    let mut clipped = clipper
        .clip_mesh(&bx, &Plane::new(plane_point, clip_normal))
        .unwrap();

    // Dangling triangle, disconnected from the box (shares no vertices with
    // its cut loop): edge a-b lies fully on z=0.5, vertex c is off-plane.
    let base = (clipped.positions.len() / 3) as u32;
    let a = [5.0f32, 5.0, 0.5];
    let b = [6.0f32, 5.0, 0.5];
    let c = [5.0f32, 6.0, 3.0];
    for v in [a, b, c] {
        clipped.positions.extend_from_slice(&v);
        clipped.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    clipped.indices.extend_from_slice(&[base, base + 1, base + 2]);

    let open_before = open_edges(&clipped);
    assert!(open_before > 0, "fixture must start with open edges");

    let capped = cap_half_space_clip(&mut clipped, plane_point, clip_normal);

    let open_after = open_edges(&clipped);
    assert!(
        open_after > 0,
        "the dangling triangle's edges must remain open after capping (got {open_after})"
    );
    assert!(
        !capped,
        "capped must be false when boundary edges remain open (got true with {open_after} open edges)"
    );
}

/// `capped` must be MEASURED, not seeded: a plane that never touches the mesh
/// (no vertex lies on it, so there is no open boundary to close) must report
/// `false`, never a leftover-`true` from some earlier call or a hopeful
/// default. This is the exact shape of the #2171 regression — the caller
/// asked for a cap, nothing was capped, so the answer must be `false`.
#[test]
fn cap_reports_false_when_the_plane_touches_no_boundary() {
    let bx = unit_box();
    assert_eq!(open_edges(&bx), 0, "fixture box must be watertight");
    let mut untouched = bx.clone();
    // Plane far outside the unit box — no vertex is within `on_plane_eps` of it.
    let capped = cap_half_space_clip(
        &mut untouched,
        Point3::new(0.5, 0.5, 100.0),
        Vector3::new(0.0, 0.0, 1.0),
    );
    assert!(!capped, "a plane touching nothing must report false, not a seeded true");
    assert_eq!(
        untouched.indices.len(),
        bx.indices.len(),
        "an unmatched plane must leave the mesh unchanged"
    );
}

/// Kernel-gate finding (PR #2260, louistrue, 2026-08-07): the boundary walk's
/// "merge into an already-visited vertex" arm sets `boundary_incomplete` and
/// `break`s, but does NOT `loop_v.clear()` before the `if loop_v.len() >= 3`
/// push below it — unlike the sibling dead-end (`None`) arm, which does clear.
/// So an unclosed chain that folds back into a vertex some OTHER chain already
/// visited is triangulated and appended to the mesh as if it were a real ring,
/// even though the function correctly reports `capped = false`.
///
/// Four dangling on-plane triangles wired s->a->b->c->a (a "rho": a tail that
/// loops back one hop short of its own start) reproduce this without needing
/// any real cut at all. The walk starting at `s` visits a, b, c, then hits `a`
/// again — already visited by this same walk, and `cur != s` — so it takes the
/// merge arm, not the `cur == s` closure. `loop_v` still holds `[s, a, b, c]`
/// and is pushed as a "loop" because the merge arm never clears it.
#[test]
fn cap_does_not_leak_garbage_triangles_from_an_unclosed_merge_chain() {
    let z_plane = 0.5f32;
    // On-plane quad corners.
    let s = [0.0f32, 0.0, z_plane];
    let a = [1.0f32, 0.0, z_plane];
    let b = [1.0f32, 1.0, z_plane];
    let c = [0.0f32, 1.0, z_plane];
    // Off-plane third vertex for each dangling triangle, distinct so none
    // welds to another and none lies on the cut plane.
    let off_a = [2.0f32, 0.0, 3.0];
    let off_b = [2.0f32, 1.0, 4.0];
    let off_c = [1.0f32, 2.0, 5.0];
    let off_d = [0.0f32, 2.0, 6.0];

    let mut m = Mesh::new();
    let push_tri = |m: &mut Mesh, verts: [[f32; 3]; 3]| {
        let base = (m.positions.len() / 3) as u32;
        for v in verts {
            m.positions.extend_from_slice(&v);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    };
    push_tri(&mut m, [s, a, off_a]); // on-plane edge s->a
    push_tri(&mut m, [a, b, off_b]); // on-plane edge a->b
    push_tri(&mut m, [b, c, off_c]); // on-plane edge b->c
    push_tri(&mut m, [c, a, off_d]); // on-plane edge c->a (merges back into `a`)

    let tris_before = m.indices.len() / 3;
    let positions_before = m.positions.len();

    let capped = cap_half_space_clip(
        &mut m,
        Point3::new(0.0, 0.0, z_plane as f64),
        Vector3::new(0.0, 0.0, 1.0),
    );

    assert!(
        !capped,
        "an unclosed merge chain must not report capped=true"
    );
    assert_eq!(
        m.indices.len() / 3,
        tris_before,
        "a chain that never closes must not append ANY triangles to the mesh, \
         even when the overall verdict is correctly `false` — got {} new tri(s)",
        m.indices.len() / 3 - tris_before
    );
    assert_eq!(
        m.positions.len(),
        positions_before,
        "a chain that never closes must not append ANY vertices to the mesh"
    );
}

/// Kernel-gate finding (PR #2260, deep review): `outer_filled == outer_count`
/// (the "did every outer ring actually triangulate" accounting) had NO
/// fixture — mutating it to `outer_filled <= outer_count` or `>= 1` passed
/// every other test in this file, because none of them produce two SEPARATE
/// outer rings where only one fails its CDT. That shape needs a genuine
/// triangulation failure, which `safe_earcut`'s deliberate robustness makes
/// hard to trigger with real degenerate geometry (see the fn-level doc on
/// `force_cdt_fail_on_ring_for_test`), so this drives it through the
/// `#[cfg(test)]` seam instead: two unit boxes far apart, both clipped by the
/// SAME plane in one call (two disjoint, non-nested cut sections ⇒
/// `outer_count == 2`), with the second ring's CDT forced to fail.
#[test]
fn cap_reports_false_when_one_of_two_outer_rings_fails_its_cdt() {
    let mut combined = unit_box();
    let second = {
        let mut b = unit_box();
        for c in b.positions.as_chunks_mut::<3>().0 {
            c[0] += 10.0; // far enough that the two cut sections never nest
        }
        b
    };
    let base = (combined.positions.len() / 3) as u32;
    combined.positions.extend_from_slice(&second.positions);
    combined.normals.extend_from_slice(&second.normals);
    combined
        .indices
        .extend(second.indices.iter().map(|&i| i + base));

    let plane_point = Point3::new(0.5, 0.5, 0.5);
    let clip_normal = Vector3::new(0.0, 0.0, 1.0);
    let clipper = ClippingProcessor::new();
    let mut clipped = clipper
        .clip_mesh(&combined, &Plane::new(plane_point, clip_normal))
        .unwrap();

    // Sanity: with no forced failure, both sections cap and the verdict is
    // true — establishes `outer_count == 2` is really reached before we
    // start forcing failures.
    let mut baseline = clipped.clone();
    force_cdt_fail_on_ring_for_test(None);
    assert!(
        cap_half_space_clip(&mut baseline, plane_point, clip_normal),
        "both disjoint sections must cap cleanly with no forced failure"
    );

    let tris_before = clipped.indices.len() / 3;
    force_cdt_fail_on_ring_for_test(Some(1)); // fail the SECOND outer ring
    let capped = cap_half_space_clip(&mut clipped, plane_point, clip_normal);
    force_cdt_fail_on_ring_for_test(None); // don't leak into later tests

    assert!(
        !capped,
        "one outer ring failing its CDT must make the whole verdict false, \
         even though the other ring succeeded"
    );
    let tris_after = clipped.indices.len() / 3;
    assert!(
        tris_after > tris_before,
        "the ring that DID triangulate must still contribute its cap \
         triangles (best-effort geometry), got {} new tris",
        tris_after - tris_before
    );
}

/// Kernel-gate finding (PR #2260, deep review, minor): the merge-arm
/// `loop_v.clear()` fix (above) makes an unclosed chain correctly contribute
/// NO triangles — but which vertex a walk happens to START from is decided
/// by welded-vertex insertion order, and for a "cycle plus one dangling tail
/// that merges into it" shape (a rho: closed ring C, plus an edge t->c into
/// one of C's own vertices), that order decides whether C's own,
/// independently-valid loop ever gets walked at all.
///
/// Same solid — a unit box cut at z=0.5 (a clean, independently-capping
/// cycle) plus one on-plane dangling triangle whose edge targets a cycle
/// corner — reproduced under BOTH vertex orderings. In both, `capped` is
/// correctly `false` (the invariant #1810 depends on: never a false
/// positive). What differs is whether the cycle's own cap geometry survives:
///
/// - tail-vertices-inserted-first: the walk starting at the tail consumes the
///   ENTIRE cycle into `visited` before merging back into itself, so the
///   cycle never gets its own walk and NOTHING is capped.
/// - cycle-vertices-inserted-first: a cycle vertex is walked (and closes)
///   before the tail's start is reached, so the cycle IS capped — the
///   tail's own walk then correctly contributes nothing.
///
/// This is a real latent difference in output completeness (not correctness
/// — `capped` is false either way) that the kernel-gate review flagged as
/// non-blocking, latent risk rather than an observed regression, since fixing
/// it needs picking genuine chain "sources" before genuine cycles, which is
/// a bigger structural change than this PR's "small fixes" scope. This test
/// pins BOTH observed behaviours as a regression guard and a citation for the
/// follow-up, rather than leaving the finding untested.
#[test]
fn cap_verdict_stays_false_but_cap_completeness_is_order_dependent_for_a_cycle_plus_tail() {
    let plane_point = Point3::new(0.5, 0.5, 0.5);
    let clip_normal = Vector3::new(0.0, 0.0, 1.0);
    let clipper = ClippingProcessor::new();
    let box_cut = clipper
        .clip_mesh(&unit_box(), &Plane::new(plane_point, clip_normal))
        .unwrap();

    // Dangling on-plane edge t -> c, where `c` coincides exactly with the
    // box cut's (0.0, 0.0, 0.5) corner (an axis-aligned edge cut at an
    // exactly-representable f32 midpoint, so this is a bit-exact weld).
    let t = [2.0f32, 0.0, 0.5];
    let c = [0.0f32, 0.0, 0.5];
    let off = [2.0f32, 1.0, 3.0];

    // Order A: tail vertices FIRST → the cycle is entirely consumed into the
    // tail's own failed walk and never capped.
    let mut order_a = Mesh::new();
    for v in [t, c, off] {
        order_a.positions.extend_from_slice(&v);
        order_a.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    order_a.indices.extend_from_slice(&[0, 1, 2]);
    let box_base = (order_a.positions.len() / 3) as u32;
    order_a.positions.extend_from_slice(&box_cut.positions);
    order_a.normals.extend_from_slice(&box_cut.normals);
    order_a
        .indices
        .extend(box_cut.indices.iter().map(|&i| i + box_base));

    let tris_before_a = order_a.indices.len() / 3;
    let capped_a = cap_half_space_clip(&mut order_a, plane_point, clip_normal);
    assert!(!capped_a, "order A must still report capped=false");
    assert_eq!(
        order_a.indices.len() / 3,
        tris_before_a,
        "order A (tail-first ids): the cycle must be swallowed by the tail's \
         walk and end up with NO cap triangles at all"
    );

    // Order B: box (cycle) vertices FIRST → the cycle gets its own walk and
    // IS capped; the tail's walk correctly contributes nothing.
    let mut order_b = box_cut.clone();
    let tail_base = (order_b.positions.len() / 3) as u32;
    for v in [t, c, off] {
        order_b.positions.extend_from_slice(&v);
        order_b.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    order_b
        .indices
        .extend_from_slice(&[tail_base, tail_base + 1, tail_base + 2]);

    let tris_before_b = order_b.indices.len() / 3;
    let capped_b = cap_half_space_clip(&mut order_b, plane_point, clip_normal);
    assert!(!capped_b, "order B must still report capped=false");
    assert!(
        order_b.indices.len() / 3 > tris_before_b,
        "order B (cycle-first ids): the cycle must still be capped even \
         though the overall verdict is correctly false"
    );
}

/// #5314: a clipped sliver has two vertices in one weld bucket. Its opposing
/// half-edges must not hide an actual section edge. Exercise vertex orders,
/// windings, nearby vertices and scales. This checks the cap builder's relative
/// weld accounting; the fixture test checks final physical closure.
#[test]
fn issue_5314_weld_collapsed_slivers_do_not_mask_section_edges() {
    for scale in [0.001f32, 1.0, 1000.0] {
        for offset in [0.0f32, 1.0e-7] {
            for reversed in [false, true] {
                for rotate in 0..3 {
                    let mut mesh = unit_box();
                    mesh.indices.drain(..6); // z=0 cap
                    for p in &mut mesh.positions {
                        *p *= scale;
                    }
                    let mut tri = [[0.0, 0.0, 0.0], [scale, 0.0, 0.0], [0.0, offset * scale, 0.0]];
                    if reversed {
                        tri.reverse();
                    }
                    tri.rotate_left(rotate);
                    let base = (mesh.positions.len() / 3) as u32;
                    for p in tri {
                        mesh.positions.extend_from_slice(&p);
                        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
                    }
                    mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
                    assert!(cap_half_space_clip(&mut mesh, Point3::origin(), Vector3::z()),
                        "scale={scale} offset={offset} reversed={reversed} rotate={rotate}");
                    mesh.clean_degenerate();
                    // The oracle uses a relative weld grid, matching the cap
                    // builder's accounting across scales. This does not assert
                    // that clean_degenerate removes every absolute-scale sliver.
                    for p in &mut mesh.positions {
                        *p /= scale;
                    }
                    assert_eq!(open_edges(&mesh), 0, "scale={scale} offset={offset} reversed={reversed} rotate={rotate}");
                    assert!((signed_volume(&mesh) - 1.0).abs() < 1.0e-5);
                }
            }
        }
    }
}

/// A plane a hair above the base of a finely faceted wall. Each side quad is
/// two triangles, and the plane crosses the quad's diagonal a fraction of a
/// millimetre from the quad's corner: two section vertices 0.1 mm apart on
/// every facet. The cap welds its section on a grid of 1e-5 of the mesh
/// diagonal, 0.35 mm here, so most pairs became one cap vertex while the cut
/// wall kept both, and the cap no longer met the wall (ISSUE_129 #61300, a
/// curved wall clipped 1.6 mm above its base: 18 open edges before any
/// opening is cut).
#[test]
fn a_section_with_vertices_inside_one_weld_cell_is_capped_closed() {
    const FACETS: usize = 400;
    const RADIUS: f64 = 12.5;
    const HEIGHT: f32 = 3.2;
    let ring: Vec<[f32; 2]> = (0..FACETS)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / FACETS as f64;
            [(RADIUS * a.cos()) as f32, (RADIUS * a.sin()) as f32]
        })
        .collect();
    let prism = extrude_profile(&ring, 0.0, HEIGHT);
    // Every edge used once each way on the 10 um grid. At exact positions 12
    // edges stay unbalanced: section pairs that straddle a weld cell.
    let paired =
        |m: &Mesh| EdgeLedger::build(m, VertexKey::GridMul(1.0e5), Degenerate::SkipTriangle).strictly_paired();
    assert!(paired(&prism), "the faceted prism is watertight");

    let clip_normal = Vector3::new(0.0, 0.0, 1.0);
    let plane_point = Point3::new(0.0, 0.0, 0.0016);
    let mut clipped =
        ClippingProcessor::new().clip_mesh(&prism, &Plane::new(plane_point, clip_normal)).unwrap();
    assert!(cap_half_space_clip(&mut clipped, plane_point, clip_normal));
    assert!(paired(&clipped), "the cap must meet the cut wall at every section vertex");
}

fn faceted_prism(offset: [f32; 2]) -> Mesh {
    let ring: Vec<[f32; 2]> = (0..400)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / 400.0;
            [offset[0] + (12.5 * a.cos()) as f32, offset[1] + (12.5 * a.sin()) as f32]
        })
        .collect();
    extrude_profile(&ring, 0.0, 3.2)
}

/// The section weld moves the cut wall only for a cap that closes: a cap
/// with a ring whose CDT fails returns false with every vertex of the cut
/// wall where the clip left it, whether no region was built or one was.
#[test]
fn a_refused_cap_leaves_the_section_where_it_was() {
    let mut two = faceted_prism([0.0, 0.0]);
    let second = faceted_prism([40.0, 0.0]);
    let base = (two.positions.len() / 3) as u32;
    two.positions.extend_from_slice(&second.positions);
    two.normals.extend_from_slice(&second.normals);
    two.indices.extend(second.indices.iter().map(|i| i + base));
    for (host, failing) in [(faceted_prism([0.0, 0.0]), 0), (two, 1)] {
        let clip_normal = Vector3::new(0.0, 0.0, 1.0);
        let plane_point = Point3::new(0.0, 0.0, 0.0016);
        let clipped =
            ClippingProcessor::new().clip_mesh(&host, &Plane::new(plane_point, clip_normal)).unwrap();
        let mut refused = clipped.clone();
        force_cdt_fail_on_ring_for_test(Some(failing));
        let capped = cap_half_space_clip(&mut refused, plane_point, clip_normal);
        force_cdt_fail_on_ring_for_test(None);
        assert!(!capped);
        let wall = clipped.positions.len();
        let kept = refused.positions[..wall] == clipped.positions[..];
        assert!(kept, "ring {failing}: no wall vertex may move");
    }
}

/// The faceted wall cut by an oblique plane a hair above its base, near the
/// origin: closed on the 1 mm grid the census reads. Far from the origin an
/// oblique section is not (see the PR's known limits): the cap lifts its
/// vertices back from 2D in f32.
#[test]
fn an_oblique_section_with_vertices_inside_one_weld_cell_is_capped_closed() {
    let r = *nalgebra::Rotation3::from_euler_angles(0.37, 0.81, 1.23).matrix();
    let mut host = faceted_prism([0.0, 0.0]);
    for c in host.positions.chunks_exact_mut(3) {
        let p = r * Vector3::new(c[0] as f64, c[1] as f64, c[2] as f64);
        c.copy_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
    }
    let clip_normal = r * Vector3::new(0.0, 0.0, 1.0);
    let plane_point = Point3::from(r * Vector3::new(0.0, 0.0, 0.0016));
    let mut clipped =
        ClippingProcessor::new().clip_mesh(&host, &Plane::new(plane_point, clip_normal)).unwrap();
    assert!(cap_half_space_clip(&mut clipped, plane_point, clip_normal));
    let ledger = EdgeLedger::build(&clipped, VertexKey::GridMul(1.0e3), Degenerate::SkipTriangle);
    let open = ledger.unbalanced().count();
    assert_eq!(open, 0, "open edges on the 1 mm grid");
}

/// A thin part kept whole above the plane, one corner in the same weld cell
/// as a section vertex of the wall being capped. The weld moves section
/// vertices only, and never onto that corner: the part keeps every corner
/// where it was and the cap still meets the wall, whichever of the two comes
/// first in the mesh and with the model 1 km from the origin.
#[test]
fn a_part_above_the_plane_keeps_its_corners_beside_a_welded_section() {
    for (offset, plate_first) in [(0.0_f32, false), (0.0, true), (1000.0, false), (1000.0, true)] {
        let ring: Vec<[f32; 2]> = (0..400)
            .map(|i| {
                let a = std::f64::consts::TAU * i as f64 / 400.0;
                [offset + (12.5 * a.cos()) as f32, (12.5 * a.sin()) as f32]
            })
            .collect();
        let wall = extrude_profile(&ring, 0.0, 3.2);
        // Outside the wall at its (12.5, 0) corner, 0.05 mm above the cut plane.
        let x = offset + 12.5;
        let footprint = [[x, 0.0], [x, -0.001], [x + 0.001, -0.001], [x + 0.001, 0.0]];
        let plate = extrude_profile(&footprint, 0.00165, 0.0025);
        let (first, second) = if plate_first { (&plate, &wall) } else { (&wall, &plate) };
        let mut host = first.clone();
        let base = (host.positions.len() / 3) as u32;
        host.positions.extend_from_slice(&second.positions);
        host.normals.extend_from_slice(&second.normals);
        host.indices.extend(second.indices.iter().map(|i| i + base));

        let clip_normal = Vector3::new(0.0, 0.0, 1.0);
        let plane_point = Point3::new(0.0, 0.0, 0.0016);
        let mut clipped =
            ClippingProcessor::new().clip_mesh(&host, &Plane::new(plane_point, clip_normal)).unwrap();
        assert!(cap_half_space_clip(&mut clipped, plane_point, clip_normal));
        let corners: Vec<&[f32]> = clipped.positions.chunks_exact(3).collect();
        for corner in plate.positions.chunks_exact(3) {
            let tag = format!("offset {offset}, plate first {plate_first}");
            assert!(corners.contains(&corner), "{tag}: {corner:?} moved");
        }
        let ledger = EdgeLedger::build(&clipped, VertexKey::GridMul(1.0e5), Degenerate::SkipTriangle);
        assert!(ledger.strictly_paired(), "offset {offset}, plate first {plate_first}: the cap must meet the wall");
    }
}

/// [`unit_box`] scaled by `size`.
fn scaled_box(size: f32) -> Mesh {
    let mut m = unit_box();
    m.positions.iter_mut().for_each(|c| *c *= size);
    m
}

/// A cone over `ring` (on z = 0) from `apex` (off it): every triangle has
/// area, and the ring is the mesh's only open boundary.
fn cone(ring: &[[f32; 3]], apex: [f32; 3]) -> Mesh {
    let mut m = Mesh::new();
    m.positions.extend_from_slice(&apex);
    ring.iter().for_each(|p| m.positions.extend_from_slice(p));
    m.normals = [0.0, 0.0, 1.0].repeat(ring.len() + 1);
    let n = ring.len() as u32;
    for i in 0..n {
        m.indices.extend_from_slice(&[0, 1 + i, 1 + (i + 1) % n]);
    }
    m
}

#[test]
fn a_span_whose_f32_square_overflows_is_still_capped_a068() {
    // (2e19)² overflows f32: the diagonal was infinite, so was the weld
    // tolerance, every vertex quantised into one cell and the cap failed.
    let size = 2.0e19_f32;
    let plane = Point3::new(0.0, 0.0, f64::from(size) * 0.5);
    let mut mesh = ClippingProcessor::new().clip_mesh(&scaled_box(size), &Plane::new(plane, Vector3::z())).unwrap();
    let before = mesh.indices.len();
    assert!(cap_half_space_clip(&mut mesh, plane, Vector3::z()));
    assert!(mesh.indices.len() > before);
}

#[test]
fn a_mesh_with_a_non_finite_vertex_is_left_uncapped_a068() {
    let plane = Point3::new(0.0, 0.0, 0.5);
    let mut mesh = ClippingProcessor::new().clip_mesh(&unit_box(), &Plane::new(plane, Vector3::z())).unwrap();
    assert!(cap_half_space_clip(&mut mesh.clone(), plane, Vector3::z()));
    mesh.positions.extend_from_slice(&[f32::NAN, 0.0, 0.0]);
    mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    let before = mesh.clone();
    assert!(!cap_half_space_clip(&mut mesh, plane, Vector3::z()));
    assert_eq!(mesh.indices, before.indices);
}

#[test]
fn a_weld_cells_on_plane_verdict_does_not_depend_on_vertex_order_a068() {
    use super::halfspace_section_weld::weld_section;
    // Both vertices round into cell z = 1 of a 1e-6 grid. The near one lies
    // within the tolerance of the plane z = 0, the far one does not. Far
    // first used to leave the cell off the plane.
    let (near, far) = ([0.0f32, 0.0, 0.8e-6], [0.0f32, 0.0, 1.2e-6]);
    for order in [[near, far], [far, near]] {
        let mut mesh = Mesh::new();
        mesh.positions = order.concat();
        let (pos, on_plane, welded) = weld_section(&mesh, Point3::origin(), Vector3::z(), 1e-6);
        assert_eq!(welded, [0, 0], "{order:?}");
        assert_eq!(on_plane, [true], "{order:?}");
        assert_eq!(pos, [Point3::new(0.0, 0.0, f64::from(near[2]))], "{order:?}");
    }
    // A point ten f32 steps away is outside both the plane rounding
    // interval and the absolute tolerance, even in the same weld cell.
    let plane = Point3::new(0.0, 0.0, 1.0);
    let (near, far) = ([0.0f32, 0.0, 1.000_000_834_465_026_9], [0.0f32, 0.0, 1.000_001_192_092_895_5]);
    for order in [[near, far], [far, near]] {
        let mut mesh = Mesh::new();
        mesh.positions = order.concat();
        let (pos, on_plane, welded) = weld_section(&mesh, plane, Vector3::z(), 1e-6);
        assert_eq!(welded, [0, 0], "{order:?}");
        assert_eq!(on_plane, [true], "{order:?}");
        assert_eq!(pos, [Point3::new(0.0, 0.0, f64::from(near[2]))], "{order:?}");
    }
}

#[test]
fn a_section_ring_that_yields_no_triangles_is_not_a_cap_a068() {
    // Nine collinear section vertices: the triangulator returns them with no
    // triangles. They were appended as orphans and the cut reported capped.
    let ring: Vec<[f32; 3]> = (0..9u8).map(|i| [f32::from(i), 0.0, 0.0]).collect();
    let mut mesh = cone(&ring, [4.0, 1.0, 1.0]);
    let before = mesh.clone();
    assert!(!cap_half_space_clip(&mut mesh, Point3::origin(), Vector3::z()));
    assert_eq!(mesh.positions, before.positions);
    assert_eq!(mesh.indices, before.indices);
}

#[test]
fn a_cap_on_a_mesh_without_normals_adds_none_a068() {
    let plane = Point3::new(0.0, 0.0, 0.5);
    let mut mesh = ClippingProcessor::new().clip_mesh(&unit_box(), &Plane::new(plane, Vector3::z())).unwrap();
    mesh.normals.clear();
    assert!(cap_half_space_clip(&mut mesh, plane, Vector3::z()));
    assert!(mesh.normals.is_empty(), "{} normals for {} positions", mesh.normals.len(), mesh.positions.len());
}

#[test]
fn translated_open_boundary_above_the_cut_stays_open_14118() {
    let z = 1000.001;
    let mut mesh = cone(&[[0., 0., z], [1., 0., z], [0., 1., z]], [0., 0., 1001.]);
    let before = mesh.clone();
    assert!(!cap_half_space_clip(&mut mesh, Point3::new(0., 0., 1000.), Vector3::z()));
    assert_eq!(mesh.positions, before.positions);
    assert_eq!(mesh.indices, before.indices);
    assert_eq!(mesh.normals, before.normals);
}

#[test]
fn a_three_point_collinear_section_cannot_count_as_a_cap_14118() {
    let mut mesh = cone(&[[0., 0., 0.], [1., 0., 0.], [2., 0., 0.]], [1., 1., 1.]);
    let before = mesh.clone();
    assert!(!cap_half_space_clip(&mut mesh, Point3::origin(), Vector3::z()));
    assert_eq!(mesh.positions, before.positions);
    assert_eq!(mesh.indices, before.indices);
    assert_eq!(mesh.normals, before.normals);
}

/// A straight three-point ring beside the faceted wall: that ring has no area
/// to fill, so the verdict is false, but the wall's own cap must still meet
/// the wall. Only the three edges of the straight ring stay open.
#[test]
fn a_straight_ring_beside_a_wall_leaves_the_walls_cap_closed_14118() {
    let clip_normal = Vector3::z();
    let plane_point = Point3::new(0.0, 0.0, 0.0016);
    let wall = faceted_prism([0.0, 0.0]);
    let mut mesh =
        ClippingProcessor::new().clip_mesh(&wall, &Plane::new(plane_point, clip_normal)).unwrap();
    let z = 0.0016_f32;
    let flat = cone(&[[40., 0., z], [41., 0., z], [42., 0., z]], [41., 1., 1.]);
    let base = (mesh.positions.len() / 3) as u32;
    mesh.positions.extend_from_slice(&flat.positions);
    mesh.normals.extend_from_slice(&flat.normals);
    mesh.indices.extend(flat.indices.iter().map(|i| i + base));

    let capped = cap_half_space_clip(&mut mesh, plane_point, clip_normal);
    let open = EdgeLedger::build(&mesh, VertexKey::GridMul(1.0e5), Degenerate::SkipTriangle).unbalanced().count();
    assert_eq!(open, 3, "only the straight ring may stay open");
    // 400 facets of radius 12.5, from the plane up to 3.2.
    let section = 200.0 * 12.5_f64.powi(2) * (std::f64::consts::TAU / 400.0).sin();
    let volume = signed_volume(&mesh) - signed_volume(&flat);
    assert!((volume - section * (3.2 - 0.0016)).abs() < 0.01, "wall volume {volume}");
    assert!(!capped, "a ring without area is not capped");
}

#[test]
fn a_real_rounded_section_survives_but_a_wide_off_plane_ring_does_not_14118() {
    // At 1000, rounding z to f32 loses more than the absolute tolerance.
    let plane = Point3::new(0., 0., 1_000.000_02);
    let mut host = unit_box();
    for p in host.positions.chunks_exact_mut(3) {
        p[2] += 999.5;
    }
    let mut cut = ClippingProcessor::new().clip_mesh(&host, &Plane::new(plane, Vector3::z())).unwrap();
    assert!(cap_half_space_clip(&mut cut, plane, Vector3::z()));
    assert_eq!(open_edges(&cut), 0);

    // A large tangential extent must not turn the weld grid into a
    // tolerance along the normal.
    let z = 0.001;
    let mut wide = cone(&[[0., 0., z], [1000., 0., z], [0., 1000., z]], [0., 0., 1.]);
    assert!(!cap_half_space_clip(&mut wide, Point3::origin(), Vector3::z()));
}

/// `cap_welds_ulp_twin_section_corner`, for corners that lie anywhere against
/// the weld grid: twins one f32 step apart can fall on two sides of a cell
/// boundary, and the section still has to chain. A gable wall lost a whole
/// roof slope this way, for about one width in a thousand.
#[test]
fn cap_welds_twins_on_two_sides_of_a_cell_boundary() {
    let uncapped = (0..2000u16)
        .filter(|&i| {
            let x = 1.0 + f32::from(i) * 1.0e-4;
            let twin = f32::from_bits(x.to_bits() + 1);
            let mut m = unit_box();
            m.indices.drain(0..6); // the z = 0 face
            for (k, p) in m.positions.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                if p[0] == 1.0 {
                    // Triangles 6 and 7 are the x = 1 wall.
                    p[0] = if (18..24).contains(&k) { twin } else { x };
                }
            }
            !cap_half_space_clip(&mut m, Point3::new(0.5, 0.5, 0.0), Vector3::new(0.0, 0.0, 1.0))
        })
        .count();
    assert_eq!(uncapped, 0);
}

/// Three outline corners 0.01 mm apart, less than a weld cell. One that joins
/// its neighbour across a cell boundary must keep that id wherever the mesh
/// repeats it, or the section breaks there and gets no cap.
#[test]
fn a_corner_welded_across_a_cell_boundary_keeps_one_id() {
    let plane = Point3::new(0.0, 0.0, 0.5);
    let uncapped = (0..400u16)
        .filter(|&i| {
            let x = 1.0 + f32::from(i) * 1.0e-4;
            let (y, z) = (x + 1.0e-5, x + 2.0e-5);
            let outline = [[0.0, 0.0], [x, 0.0], [y, 0.0], [z, 0.0], [4.0, 0.0], [4.0, 1.0], [0.0, 1.0]];
            let host = extrude_profile(&outline, 0.0, 1.0);
            let mut cut = ClippingProcessor::new().clip_mesh(&host, &Plane::new(plane, Vector3::z())).unwrap();
            !cap_half_space_clip(&mut cut, plane, Vector3::z())
        })
        .count();
    assert_eq!(uncapped, 0);
}

/// The same fault in one weld: `B` joins `A` across the cell boundary, `C`
/// opens the cell `B` lies in, and the next copy of `B` must still be `B`.
#[test]
fn a_repeated_vertex_welds_to_the_same_id_after_another_one_shares_its_cell() {
    use super::halfspace_section_weld::weld_section;
    let [a, b, c] = [0.4_f32, 0.6, 1.2].map(|x| [x, 0.0, 0.0]);
    let mut mesh = Mesh::new();
    mesh.positions.extend([a, b, c, b].concat());
    let (_, _, welded) = weld_section(&mesh, Point3::origin(), Vector3::z(), 1.0);
    assert_eq!(welded[1], welded[0], "B is within a quarter cell of A");
    assert_eq!(welded[3], welded[1], "one point, one id");
}

/// `B` joins `A` across a cell boundary, and then two later corners each come to
/// stand for the weld, from one cell further on. It must not go on into a third
/// cell: the corners at both ends would become one, 2.8 cells apart.
#[test]
fn a_weld_never_reaches_beyond_two_cells() {
    use super::halfspace_section_weld::{snap_to_section, weld_clipped_section};
    let (off, near, on) = (0.2_f32, 0.05, 0.0);
    let corners = [[0.4, 0.0, off], [0.6, 0.0, off], [1.4, 0.0, near], [-0.4, 0.0, near], [1.6, 0.0, on], [2.4, 0.0, on]];
    let mut mesh = Mesh::new();
    mesh.positions.extend(corners.concat());
    let (pos, on_plane, welded) = weld_clipped_section(&mesh, Point3::origin(), Vector3::z(), 1.0, 0.1);
    assert_eq!(welded, [0, 0, 0, 0, 1, 1]);
    snap_to_section(&mut mesh, Point3::origin(), Vector3::z(), 0.1, (&pos, &on_plane, &welded));
    for (moved, corner) in mesh.positions.as_chunks::<3>().0.iter().zip(corners) {
        assert!((moved[0] - corner[0]).abs() <= 2.0, "{corner:?} moved to {moved:?}");
    }
}

/// A round column of 64 sides cut half a millimetre above its base. Each side
/// is two triangles, their diagonals leaning left and right in turn, so beside
/// every second edge the plane crosses two diagonals, one on each side and
/// 0.005 mm away: three corners of the section inside one weld cell.
#[test]
fn a_closed_64_sided_prism_cut_just_above_its_base_gets_its_face() {
    const SIDES: u32 = 64;
    let mut prism = Mesh::new();
    for z in [0.0, 3.0] {
        for i in 0..SIDES {
            let a = std::f64::consts::TAU * f64::from(i) / f64::from(SIDES);
            prism.positions.extend([(0.3 * a.cos()) as f32, (0.3 * a.sin()) as f32, z]);
            prism.normals.extend([0.0, 0.0, 1.0]);
        }
    }
    for i in 0..SIDES {
        let (b0, b1) = (i, (i + 1) % SIDES);
        let (t0, t1) = (b0 + SIDES, b1 + SIDES);
        prism.indices.extend(if i % 2 == 0 { [b0, b1, t1, b0, t1, t0] } else { [b0, b1, t0, b1, t1, t0] });
        if (1..SIDES - 1).contains(&i) {
            prism.indices.extend([0, b1, b0, SIDES, t0, t1]);
        }
    }
    let closed = |m: &Mesh| EdgeLedger::build(m, VertexKey::GridMul(1.0e5), Degenerate::SkipTriangle).strictly_paired();
    assert!(closed(&prism), "the prism is closed");
    let plane = Point3::new(0.0, 0.0, 0.0005);
    let mut cut = ClippingProcessor::new().clip_mesh(&prism, &Plane::new(plane, Vector3::z())).unwrap();
    assert!(cap_half_space_clip(&mut cut, plane, Vector3::z()));
    assert!(closed(&cut), "the new face meets the cut sides");
}
