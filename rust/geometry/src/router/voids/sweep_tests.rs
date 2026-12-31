// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Round-26 mutation-audit fixture for a never-mutated magic constant in this
//! file: `drop_faces_outside_host`'s `VERTEX_CLEARANCE` (1.0e-3, absolute). It
//! had zero unit-level coverage before that round, only exercised
//! transitively through full IFC-fixture integration tests, which never probed
//! the boundary magnitude. Also `mesh_to_keep`'s three arms (#4692).

use super::*;
use crate::csg::GroupReject;
use crate::Vector3;

/// `mesh_to_keep` keeps a `Cut` even at the host's triangle count (the #4692
/// fix), keeps a re-tessellated miss only when its count moved, and keeps
/// nothing for a rejection. The re-tessellation arm is what the geometry
/// census depends on and the census does not run on PRs: dropping it (keeping
/// the original host for every miss) regressed 25 or more census hosts.
#[test]
fn mesh_to_keep_keeps_a_cut_and_a_count_changing_retessellation_4692() {
    let host = box_mesh((0.0, 0.0, 0.0), (1.0, 1.0, 1.0));
    let mut regrown = host.clone();
    regrown.merge(&needle_and_anchor(0.0));

    let kept = |outcome| mesh_to_keep(outcome, &host).map(|m| m.triangle_count());
    assert_eq!(kept(GroupCut::Cut(host.clone())), Some(12), "a cut at the host's count is still a cut");
    assert_eq!(kept(GroupCut::Retessellated(regrown.clone())), Some(14), "a count-changing miss is kept");
    assert_eq!(kept(GroupCut::Retessellated(host.clone())), None, "a same-count miss leaves the host");
    assert_eq!(kept(GroupCut::Rejected(GroupReject::GateRejected)), None, "a rejection leaves the host");
}

#[test] // #14763
fn mesh_to_keep_rejects_shrinking_retessellation_that_degrades_multiplicity() {
    let mut host = box_mesh((0.0, 0.0, 0.0), (1.0, 1.0, 1.0));
    host.merge(&box_mesh((2.0, 0.0, 0.0), (3.0, 1.0, 1.0)));
    assert_eq!(host.triangle_count(), 24);

    // Smaller directed-closed mesh with a doubled triangle pair (3 edges 2f/2r).
    let mut degraded = box_mesh((0.0, 0.0, 0.0), (1.0, 1.0, 1.0));
    let (a, b, c) = (degraded.indices[0], degraded.indices[1], degraded.indices[2]);
    degraded.indices.extend_from_slice(&[a, b, c, a, c, b]);
    assert_eq!(degraded.triangle_count(), 14);

    assert!(
        mesh_to_keep(GroupCut::Retessellated(degraded.clone()), &host).is_none(),
        "a shrinking no-cut miss may not introduce non-manifold edge multiplicity",
    );
    assert_eq!(
        mesh_to_keep(GroupCut::Cut(degraded), &host).map(|m| m.triangle_count()),
        Some(14),
        "real cuts are still accepted",
    );
    let clean_smaller = box_mesh((0.0, 0.0, 0.0), (1.0, 1.0, 1.0));
    assert_eq!(
        mesh_to_keep(GroupCut::Retessellated(clean_smaller), &host).map(|m| m.triangle_count()),
        Some(12),
        "a shrinking miss that keeps clean multiplicity is still accepted",
    );
}

/// Axis-aligned box mesh, outward-wound, `min`..`max`. Volume is exactly
/// `(max-min).x * (max-min).y * (max-min).z` (up to f32 rounding).
fn box_mesh(min: (f64, f64, f64), max: (f64, f64, f64)) -> Mesh {
    let c = |x: f64, y: f64, z: f64| Point3::new(x, y, z);
    let corners = [
        c(min.0, min.1, min.2), // 0
        c(max.0, min.1, min.2), // 1
        c(max.0, max.1, min.2), // 2
        c(min.0, max.1, min.2), // 3
        c(min.0, min.1, max.2), // 4
        c(max.0, min.1, max.2), // 5
        c(max.0, max.1, max.2), // 6
        c(min.0, max.1, max.2), // 7
    ];
    let faces: [[usize; 4]; 6] = [
        [0, 3, 2, 1], // bottom, -z
        [4, 5, 6, 7], // top, +z
        [0, 1, 5, 4], // front, -y
        [2, 3, 7, 6], // back, +y
        [0, 4, 7, 3], // left, -x
        [1, 2, 6, 5], // right, +x
    ];
    let mut m = Mesh::with_capacity(24, 36);
    for idx in &faces {
        let e1 = corners[idx[1]] - corners[idx[0]];
        let e2 = corners[idx[2]] - corners[idx[0]];
        let n = e1
            .cross(&e2)
            .try_normalize(1e-10)
            .unwrap_or(Vector3::new(0.0, 0.0, 1.0));
        let b = m.vertex_count() as u32;
        m.add_vertex(corners[idx[0]], n);
        m.add_vertex(corners[idx[1]], n);
        m.add_vertex(corners[idx[2]], n);
        m.add_vertex(corners[idx[3]], n);
        m.add_triangle(b, b + 1, b + 2);
        m.add_triangle(b, b + 2, b + 3);
    }
    m
}

/// Two triangles: a "needle" triangle with two vertices deep inside the
/// host box and one vertex poking out through the `x = 1` face by exactly
/// `poke`, plus a wholly-interior "anchor" triangle that must never be
/// dropped (keeps `dropped != tri_count`, avoiding the all-dropped bailout).
fn needle_and_anchor(poke: f64) -> Mesh {
    let mut m = Mesh::with_capacity(6, 6);
    // Needle: two interior points near the x=1 face, one point poking out.
    let n = Vector3::new(0.0, 0.0, 1.0);
    m.add_vertex(Point3::new(0.5, 0.5, 0.5), n);
    m.add_vertex(Point3::new(0.5, 0.5, 0.6), n);
    m.add_vertex(Point3::new(1.0 + poke, 0.5, 0.5), n);
    m.add_triangle(0, 1, 2);
    // Anchor: comfortably inside the box, far from any face.
    m.add_vertex(Point3::new(0.2, 0.2, 0.2), n);
    m.add_vertex(Point3::new(0.3, 0.2, 0.2), n);
    m.add_vertex(Point3::new(0.2, 0.3, 0.2), n);
    m.add_triangle(3, 4, 5);
    m
}

#[test]
fn drop_faces_outside_host_vertex_clearance_boundary_is_1e_3() {
    let host = box_mesh((0.0, 0.0, 0.0), (1.0, 1.0, 1.0));

    // Poke = 0.0009 < VERTEX_CLEARANCE (1e-3): the stray vertex is within
    // clearance of the host's x=1 face, so the needle triangle is KEPT ->
    // both triangles survive.
    let kept = needle_and_anchor(0.0009);
    let kept_tris_before = kept.triangle_count();
    let out_kept = drop_faces_outside_host(kept, &host);
    assert_eq!(
        out_kept.triangle_count(),
        kept_tris_before,
        "a 0.9mm poke is within the 1mm vertex clearance; nothing should be dropped"
    );

    // Poke = 0.0011 > VERTEX_CLEARANCE (1e-3): the stray vertex clears the
    // host by more than tolerance -> the needle triangle is DROPPED, the
    // anchor triangle survives -> exactly one triangle remains.
    let dropped = needle_and_anchor(0.0011);
    let out_dropped = drop_faces_outside_host(dropped, &host);
    assert_eq!(
        out_dropped.triangle_count(),
        1,
        "a 1.1mm poke exceeds the 1mm vertex clearance; the needle triangle must be dropped, \
         leaving only the anchor triangle"
    );
}

/// A sliver whose centroid probes BOTH land outside the host is kept when it
/// sits within the 1 mm clearance of the reference surface (#5127): a flush
/// cap grazing the host by ~10 µm leaves such a strip along the host's edge,
/// connected to the closed skin, and dropping it tore ISSUE_068 #1401204. The
/// same sliver 2 mm off the host is still swept.
#[test]
fn drop_faces_outside_host_keeps_a_grazing_sliver_within_centroid_clearance_5127() {
    let host = box_mesh((0.0, 0.0, 0.0), (1.0, 1.0, 1.0));
    // Sliver past the +y face at the x=1 edge, tilted so `centroid ± 50 µm·n`
    // exits the box on both sides (n ≈ (-0.894, -0.447, 0)): the -n probe
    // lands past y=1, the +n probe past x=1.
    let sliver = |past_y: f64| {
        let mut m = Mesh::with_capacity(6, 6);
        let n = Vector3::new(-0.894, -0.447, 0.0);
        m.add_vertex(Point3::new(1.0, 1.0 + past_y, 0.4), n);
        m.add_vertex(Point3::new(1.0, 1.0 + past_y, 0.6), n);
        m.add_vertex(Point3::new(0.99998, 1.0 + past_y + 0.00004, 0.5), n);
        m.add_triangle(0, 1, 2);
        // Anchor: comfortably inside, so the all-dropped bailout cannot mask
        // a wrong drop.
        m.add_vertex(Point3::new(0.2, 0.2, 0.2), n);
        m.add_vertex(Point3::new(0.3, 0.2, 0.2), n);
        m.add_vertex(Point3::new(0.2, 0.3, 0.2), n);
        m.add_triangle(3, 4, 5);
        m
    };

    let grazing = drop_faces_outside_host(sliver(0.00001), &host);
    assert_eq!(
        grazing.triangle_count(),
        2,
        "a sliver 10 µm past the host, both probes outside, is within the 1 mm \
         centroid clearance and must be kept"
    );

    let far = drop_faces_outside_host(sliver(0.002), &host);
    assert_eq!(far.triangle_count(), 1, "the same sliver 2 mm off the host is a shard and is swept");
}

/// A parity ray through a host vertex can count every facet at that vertex.
/// `box_mesh` meets its `max` corner with five triangles; turning the top
/// face's diagonal leaves four, an even count, so a point strictly inside
/// whose ray runs through that corner read as OUTSIDE and its legitimate
/// interior face was swept. How often a hit on a corner counts is up to the
/// parity test, so this asserts only that the face stays; the rule that two
/// rays must agree has its own test in `parity.rs`.
///
/// Positions are `f32`, so the corner sits at the origin and the host is
/// 1 km on a side: the probe point, 1 m back along the ray, rounds by
/// ~4e-8 m, inside a 1e-9 barycentric slack of a 1 km facet, which reaches
/// all four corner facets (near 10 m the rounding misses the corner).
#[test]
fn drop_faces_outside_host_keeps_an_interior_face_whose_ray_grazes_a_corner() {
    let mut host = box_mesh((-1000.0, -1000.0, -1000.0), (0.0, 0.0, 0.0));
    // The top face is vertices 4..8 (corners 4, 5, 6, 7): split it along 5-7
    // instead of 4-6, so corner 6 = (0, 0, 0) is in one top triangle.
    host.indices[6..12].copy_from_slice(&[4, 5, 7, 5, 6, 7]);
    let dir = super::super::parity::PARITY_RAY_DIR;
    let grazing = Point3::new(-dir[0], -dir[1], -dir[2]);
    let n = Vector3::new(0.0, 0.0, 1.0);
    let mut result = Mesh::with_capacity(6, 6);
    result.add_vertex(grazing, n);
    result.add_vertex(Point3::new(-5.0, -5.0, -5.0), n);
    result.add_vertex(Point3::new(-5.0, -6.0, -5.0), n);
    result.add_triangle(0, 1, 2);
    // Anchor: inside, so the all-dropped bailout cannot mask a wrong drop.
    result.add_vertex(Point3::new(-2.0, -2.0, -2.0), n);
    result.add_vertex(Point3::new(-3.0, -2.0, -2.0), n);
    result.add_vertex(Point3::new(-2.0, -3.0, -2.0), n);
    result.add_triangle(3, 4, 5);
    let out = drop_faces_outside_host(result, &host);
    assert_eq!(out.triangle_count(), 2, "an interior face is never a shard");
}

/// The component-overlap gate compares every pair of components, a cost the
/// result x host budget does not bound. Past that budget it reports overlap,
/// which skips the sweep, instead of comparing ~2e6 pairs.
#[test]
fn overlapping_components_bails_past_the_pair_budget() {
    let tetra = |x: f64| {
        let n = Vector3::new(0.0, 0.0, 1.0);
        let mut m = Mesh::with_capacity(4, 12);
        m.add_vertex(Point3::new(x, 0.0, 0.0), n);
        m.add_vertex(Point3::new(x + 0.5, 0.0, 0.0), n);
        m.add_vertex(Point3::new(x, 0.5, 0.0), n);
        m.add_vertex(Point3::new(x, 0.0, 0.5), n);
        for t in [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]] {
            m.add_triangle(t[0], t[1], t[2]);
        }
        m
    };
    let disjoint = |count: usize| {
        let mut m = Mesh::new();
        for i in 0..count {
            m.merge(&tetra(i as f64));
        }
        m
    };
    assert!(!overlapping_components(&disjoint(3)), "disjoint components do not overlap");
    // 2001 components make 2_001_000 pairs, one past SWEEP_COST_BUDGET.
    assert!(overlapping_components(&disjoint(2001)), "over the pair budget the sweep is skipped");
}
