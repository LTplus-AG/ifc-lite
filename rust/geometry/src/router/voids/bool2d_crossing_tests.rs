// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Mixed hosts whose through openings cross in plan (#13918). The expected
//! volumes come from the rectangles themselves, clipped here, not from
//! i_overlay or another cut.

use super::super::prism_cut::PrismCut;
use super::super::{topology_defect_count, CutterKind, VoidContext};
use super::{mesh_signed_volume, tests::mixed_overlap_fixture, Bool2dCut};
use crate::csg::CsgCensus;
use crate::extrusion::extrude_profile_watertight;
use crate::profile::Profile2D;
use crate::program::openings::execute::Execution;
use crate::{GeometryRouter, Mesh};
use nalgebra::{Matrix4, Point2, Point3, Vector2, Vector3};

type Ring = Vec<Point2<f64>>;

/// A rectangle about `(x, y)`, turned by `angle`, counter-clockwise.
fn rect([x, y]: [f64; 2], [hx, hy]: [f64; 2], angle: f64) -> Ring {
    let (s, c) = angle.sin_cos();
    [(-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)]
        .map(|(u, v)| Point2::new(x + u * c - v * s, y + u * s + v * c))
        .to_vec()
}

fn area(ring: &[Point2<f64>]) -> f64 {
    (0..ring.len())
        .map(|i| ring[i].coords.perp(&ring[(i + 1) % ring.len()].coords))
        .sum::<f64>()
        * 0.5
}

/// Area shared by two convex counter-clockwise rings, by half-plane clipping.
fn shared_area(a: &Ring, b: &Ring) -> f64 {
    let mut kept = a.clone();
    for i in 0..b.len() {
        let (p, q) = (b[i], b[(i + 1) % b.len()]);
        let side = |r: &Point2<f64>| (q - p).perp(&(r - p));
        let ring = std::mem::take(&mut kept);
        for k in 0..ring.len() {
            let (r, s) = (ring[k], ring[(k + 1) % ring.len()]);
            let (dr, ds) = (side(&r), side(&s));
            if dr >= 0.0 {
                kept.push(r);
            }
            if (dr >= 0.0) != (ds >= 0.0) {
                kept.push(r + (s - r) * (dr / (dr - ds)));
            }
        }
    }
    area(&kept)
}

/// Whether a convex counter-clockwise ring holds the point.
fn holds(ring: &Ring, [x, y]: [f64; 2]) -> bool {
    let p = Point2::new(x, y);
    (0..ring.len()).all(|i| (ring[(i + 1) % ring.len()] - ring[i]).perp(&(p - ring[i])) > 0.0)
}

/// Length of material on the vertical line through `(x, y)`: the heights of
/// the faces that look up, minus those of the faces that look down.
fn material(mesh: &Mesh, [x, y]: [f64; 2]) -> f64 {
    let corner = |index: u32| -> [f64; 3] {
        let first = index as usize * 3;
        [0, 1, 2].map(|axis| f64::from(mesh.positions[first + axis]) + mesh.origin[axis])
    };
    let side = |p: [f64; 3], q: [f64; 3]| (p[0] - x) * (q[1] - y) - (p[1] - y) * (q[0] - x);
    let mut length = 0.0;
    for triangle in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (corner(triangle[0]), corner(triangle[1]), corner(triangle[2]));
        let (wa, wb, wc) = (side(b, c), side(c, a), side(a, b));
        let doubled = wa + wb + wc;
        if doubled.abs() > 1.0e-12 && [wa, wb, wc].iter().all(|w| w * doubled > 0.0) {
            length += (wa * a[2] + wb * b[2] + wc * c[2]) / doubled.abs();
        }
    }
    length.abs()
}

/// What [`host_with`] leaves on the vertical line through `p`: nothing in a
/// through opening, half the slab in the recess.
fn material_left(crossing: &[Ring], p: [f64; 2]) -> f64 {
    let square = |lo: f64, hi: f64| (lo..hi).contains(&p[0]) && (lo..hi).contains(&p[1]);
    if square(2.0, 4.0) || crossing.iter().any(|ring| holds(ring, p)) {
        0.0
    } else if square(1.0, 3.0) {
        0.5
    } else {
        1.0
    }
}

/// The 10 x 10 x 1 host of [`mixed_overlap_fixture`] with its half-depth recess
/// over [1, 3]² and one through opening over [2, 4]², which together remove
/// 5.5, and `crossing` as further through openings.
fn host_with(crossing: &[Ring]) -> (Mesh, VoidContext) {
    let (host, mut context) = mixed_overlap_fixture();
    let recess = context.openings.last().expect("the fixture's recess").clone();
    let mut footprints = vec![rect([3.0, 3.0], [1.0, 1.0], 0.0)];
    footprints.extend_from_slice(crossing);
    let below = Matrix4::new_translation(&Vector3::new(0.0, 0.0, -1.0));
    let mut openings: Vec<CutterKind> = footprints
        .iter()
        .map(|ring| {
            let mesh =
                extrude_profile_watertight(&Profile2D::new(ring.clone()), 3.0, Some(below)).unwrap();
            let (lo, hi) = mesh.bounds();
            CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), Some(Vector3::z()))
        })
        .collect();
    openings.push(recess);
    context.merged_openings = openings.clone();
    context.openings = openings;
    context.bool2d.as_mut().unwrap().footprints = footprints;
    (host, context)
}

fn staged(host: &Mesh, cut: &Bool2dCut) -> Option<Mesh> {
    let execution = Execution::new(crate::TessellationQuality::default());
    crate::telemetry_transaction::capture(|| {
        assert!(
            execution.try_bool2d_cut(host, cut).is_none(),
            "premise: the precursor is refused as it stands"
        );
        execution.try_staged_bool2d(host, cut, 13918)
    })
    .0
}

/// Before #13918 all three went to the exact kernel.
#[test]
fn crossing_openings_commit_through_the_planar_route_13918() {
    let square = rect([6.5, 6.5], [1.5, 1.5], 0.0);
    for (what, other) in [
        ("corner over corner", rect([7.5, 7.5], [1.5, 1.5], 0.0)),
        // The shape of slab #12381's pair: an overlap a few millimetres wide.
        ("a turned rectangle over a narrow strip", rect([8.19, 6.5], [0.2, 1.0], 0.1)),
        ("a bar across", rect([6.5, 6.3], [2.0, 0.25], 0.03)),
    ] {
        let through = area(&square) + area(&other) - shared_area(&square, &other);
        let pair = [square.clone(), other];
        let (host, context) = host_with(&pair);
        let cut = staged(&host, context.bool2d.as_ref().unwrap())
            .unwrap_or_else(|| panic!("{what}: refused"));
        let volume = mesh_signed_volume(&cut).abs();
        assert!(
            (volume - (100.0 - 5.5 - through)).abs() < 1.0e-4,
            "{what}: volume {volume}, through openings {through}"
        );
        assert_eq!(
            topology_defect_count(&cut),
            topology_defect_count(&host),
            "{what}: no new defect"
        );
        assert!(crate::mesh_check::closed_or_hairline(&cut), "{what}: closed");
        // The openings are where their outlines are, not merely as large: 2 cm
        // either side of every edge of the pair, and once in the recess.
        let mut probes = vec![[1.4, 1.7]];
        for ring in &pair {
            for i in 0..ring.len() {
                let along = ring[(i + 1) % ring.len()] - ring[i];
                let out = Vector2::new(along.y, -along.x).normalize() * 0.02;
                for at in [0.3, 0.7] {
                    let on_edge = ring[i] + along * at;
                    probes.extend([on_edge + out, on_edge - out].map(|p| [p.x, p.y]));
                }
            }
        }
        for probe in probes {
            let (found, left) = (material(&cut, probe), material_left(&pair, probe));
            assert!((found - left).abs() < 1.0e-4, "{what}: {found} at {probe:?}, not {left}");
        }
        // The production entry point takes the same route.
        let routed = GeometryRouter::new().apply_void_context(host, &context, 13918);
        assert_eq!((routed.positions, routed.indices), (cut.positions, cut.indices), "{what}");
    }
}

/// A chain of three has one outline too, and a host wound inward is cut to the
/// same solid as one wound outward.
#[test]
fn a_chain_of_three_and_an_inward_wound_host_13918() {
    let chain = [
        rect([6.0, 6.0], [1.0, 1.0], 0.0),
        rect([7.0, 7.0], [0.75, 0.75], 0.0),
        rect([8.0, 6.75], [0.5, 0.5], 0.0),
    ];
    // Shared: 0.75 x 0.75 by the first two, 0.25 x 1.0 by the last two.
    let through = 4.0 + 2.25 + 1.0 - 0.5625 - 0.25;
    let (host, context) = host_with(&chain);
    let mut inward = host.clone();
    inward.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
    let cuts = [host, inward].map(|host| {
        staged(&host, context.bool2d.as_ref().unwrap()).expect("one outline")
    });
    for cut in &cuts {
        let volume = mesh_signed_volume(cut);
        assert!((volume - (100.0 - 5.5 - through)).abs() < 1.0e-4, "volume {volume}");
        assert!(crate::mesh_check::closed_or_hairline(cut), "closed");
    }
    assert_eq!(cuts[0].positions, cuts[1].positions);
    assert_eq!(cuts[0].indices, cuts[1].indices);
}

/// Four crossing trenches cut a core free of the host. One outline cannot say
/// that, so the host keeps the cut it had: the mesh is the one it gets without
/// a planar route.
#[test]
fn trenches_around_a_core_still_take_the_exact_cut_13918() {
    let frame = [
        rect([6.75, 5.25], [2.25, 0.25], 0.0),
        rect([6.75, 8.25], [2.25, 0.25], 0.0),
        rect([5.25, 6.75], [0.25, 2.25], 0.0),
        rect([8.25, 6.75], [0.25, 2.25], 0.0),
    ];
    let (host, mut context) = host_with(&frame);
    assert!(staged(&host, context.bool2d.as_ref().unwrap()).is_none(), "the planar route refuses");
    let cut = GeometryRouter::new().apply_void_context(host.clone(), &context, 13918);
    context.bool2d = None;
    let plain = GeometryRouter::new().apply_void_context(host, &context, 13918);
    assert_eq!(
        (&cut.positions, &cut.indices),
        (&plain.positions, &plain.indices),
        "the host's own path"
    );
    // Four trenches of 2.25 share four corners of 0.25.
    let volume = mesh_signed_volume(&cut).abs();
    assert!((volume - (100.0 - 5.5 - 8.0)).abs() < 1.0e-3, "volume {volume}");
}

/// The merged outline is only worth it if the recesses then need no kernel. A
/// refused retry leaves the host as if there were no planar route (#13918).
#[test]
fn a_retry_that_needs_the_kernel_is_refused_13918() {
    let pair = [rect([6.5, 6.5], [1.5, 1.5], 0.0), rect([7.5, 7.5], [1.5, 1.5], 0.0)];
    // Beside what the fixture and the pair remove: 5.5 and 14.
    for (what, lo, hi, extra) in [
        ("over the edge of another recess", [0.5, 1.5], [1.5, 2.5], 0.125),
        ("an edge partly on a wall of the pair", [7.5, 5.5], [9.5, 6.0], 0.1875),
    ] {
        let (host, mut context) = host_with(&pair);
        let recess = CutterKind::Rectangular(
            Point3::new(lo[0], lo[1], -1.0),
            Point3::new(hi[0], hi[1], 0.25),
            Some(Vector3::z()),
        );
        context.openings.push(recess.clone());
        context.merged_openings.push(recess.clone());
        let residual = context.bool2d.as_mut().unwrap().residual.as_mut().unwrap();
        residual.openings.push(recess.clone());
        residual.merged_openings.push(recess);
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::take();
        let kernel = CsgCensus::new();
        let refused = kernel.with_scope(|| staged(&host, context.bool2d.as_ref().unwrap()));
        assert!(refused.is_none(), "{what}: refused");
        assert!(kernel.take().is_empty(), "{what}: before any kernel cut");
        #[cfg(feature = "opening-perf-trace")]
        {
            let work = crate::opening_perf_trace::take();
            assert_eq!(
                (work.staged_residual_refusals, work.staged_commits),
                (1, 0),
                "{what}: the refusal is counted"
            );
        }
        let routed = GeometryRouter::new().apply_void_context(host.clone(), &context, 13918);
        context.bool2d = None;
        let plain = GeometryRouter::new().apply_void_context(host, &context, 13918);
        assert_eq!(
            (&routed.positions, &routed.indices),
            (&plain.positions, &plain.indices),
            "{what}: the host's own path"
        );
        let volume = mesh_signed_volume(&routed).abs();
        assert!((volume - (100.0 - 5.5 - 14.0 - extra)).abs() < 1.0e-3, "{what}: volume {volume}");
    }
}

/// Closed outward-wound tetrahedron: not a stepped-extrusion prism, so the
/// prism stage always leaves it as a residual opening.
fn tetrahedron_cutter(verts: [Point3<f64>; 4]) -> CutterKind {
    let mut mesh = Mesh::new();
    for p in verts {
        mesh.add_vertex(p, Vector3::z());
    }
    for [a, b, c] in [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]] {
        mesh.add_triangle(a, b, c);
    }
    assert!(mesh_signed_volume(&mesh) > 0.0, "premise: outward-wound tetrahedron");
    let (lo, hi) = mesh.bounds();
    CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), None)
}

/// A residual that hits `PrismCut::GuardedPartial` (extended coplanar prism cut
/// plus a non-prism residual) must be refused BEFORE `finish_guarded_partial`
/// can invoke downstream stages or the exact boolean kernel (#13918).
#[test]
fn guarded_partial_residual_is_refused_before_kernel_13918() {
    let pair = [rect([6.5, 6.5], [1.5, 1.5], 0.0), rect([7.5, 7.5], [1.5, 1.5], 0.0)];
    let (host, mut context) = host_with(&pair);
    // Full-depth prism flush along the x = 2.0 wall of the [2, 4]^2 hole,
    // extending past both y = 2 and y = 4 into solid slab so profile-edge
    // extension is blocked. Both caps clear z in [0, 1] so no cap plane crosses
    // the coplanar wall; extended coplanar handling removes the flush wall
    // cleanly while the base pass retains it and fails closure.
    let coplanar_cut = CutterKind::Rectangular(
        Point3::new(1.2, 1.5, -0.5),
        Point3::new(2.0, 4.5, 1.5),
        Some(Vector3::z()),
    );
    // Disjoint non-prism cutter on the top face so `residual_len == 1`.
    let tet = tetrahedron_cutter([
        Point3::new(0.6, 7.6, 0.4),
        Point3::new(1.4, 7.6, 0.4),
        Point3::new(1.0, 8.4, 0.4),
        Point3::new(1.0, 7.9, 1.4),
    ]);
    // Replace the fixture's default recess with the GuardedPartial pair.
    context.openings.pop();
    context.openings.push(coplanar_cut.clone());
    context.openings.push(tet.clone());
    context.merged_openings = context.openings.clone();
    let residual = context.bool2d.as_mut().unwrap().residual.as_mut().unwrap();
    residual.openings = vec![coplanar_cut, tet];
    residual.merged_openings = residual.openings.clone();

    let cut = context.bool2d.as_ref().unwrap();
    let residual = cut.residual.as_deref().unwrap();
    let execution = Execution::new(crate::TessellationQuality::default());
    let (holed, _) = crate::telemetry_transaction::capture(|| {
        execution.try_merged_bool2d_cut(&host, cut)
    })
    .0
    .expect("premise: merged planar cut succeeds");
    assert!(
        matches!(
            crate::telemetry_transaction::capture(|| {
                execution.try_prism_cut_guarded(&holed, residual, false)
            })
            .0,
            Some(PrismCut::GuardedPartial { .. })
        ),
        "premise: residual must trigger PrismCut::GuardedPartial"
    );
    assert!(
        crate::telemetry_transaction::capture(|| {
            execution.cut_all_as_prisms(&holed, residual, 13918)
        })
        .0
        .is_none(),
        "cut_all_as_prisms must refuse GuardedPartial"
    );

    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::take();
    let kernel = CsgCensus::new();
    let refused = kernel.with_scope(|| staged(&host, cut));
    assert!(refused.is_none(), "GuardedPartial residual must refuse the retry");
    assert!(
        kernel.take().is_empty(),
        "must refuse before finish_guarded_partial invokes the kernel"
    );
    #[cfg(feature = "opening-perf-trace")]
    {
        let work = crate::opening_perf_trace::take();
        assert_eq!(
            (work.staged_residual_refusals, work.staged_commits),
            (1, 0),
            "GuardedPartial refusal is counted without committing"
        );
    }

    let routed = GeometryRouter::new().apply_void_context(host.clone(), &context, 13918);
    context.bool2d = None;
    let plain = GeometryRouter::new().apply_void_context(host, &context, 13918);
    assert_eq!(
        (&routed.positions, &routed.indices),
        (&plain.positions, &plain.indices),
        "falls back cleanly to the host's own path"
    );
}

/// Past `MAX_FAST_OPENINGS` footprints, the staged retry refuses before ring
/// construction even when two footprints cross, and the host falls back to its
/// own path unchanged (#13918).
#[test]
fn above_fast_opening_cap_falls_back_without_merging_13918() {
    let cap = crate::rect_fast::MAX_FAST_OPENINGS;
    let pair = [rect([6.5, 6.5], [1.5, 1.5], 0.0), rect([7.5, 7.5], [1.5, 1.5], 0.0)];
    let (host, mut context) = host_with(&pair);
    let extra_ring = rect([8.5, 1.5], [0.5, 0.5], 0.0);
    let extra_cutter = CutterKind::Rectangular(
        Point3::new(8.0, 1.0, -1.0),
        Point3::new(9.0, 2.0, 2.0),
        Some(Vector3::z()),
    );
    context.openings.push(extra_cutter.clone());
    context.merged_openings.push(extra_cutter);
    context.bool2d.as_mut().unwrap().footprints.push(extra_ring.clone());
    assert!(
        staged(&host, context.bool2d.as_ref().unwrap()).is_some(),
        "premise: below MAX_FAST_OPENINGS the crossing pair with the extra merges"
    );

    // Push `cut.footprints` past `MAX_FAST_OPENINGS` with coincident extras.
    context
        .bool2d
        .as_mut()
        .unwrap()
        .footprints
        .resize(cap + 1, extra_ring);
    let cut = context.bool2d.as_ref().unwrap();
    assert_eq!(cut.footprints.len(), cap + 1);

    let execution = Execution::new(crate::TessellationQuality::default());
    assert!(
        crate::telemetry_transaction::capture(|| execution.try_merged_bool2d_cut(&host, cut))
            .0
            .is_none(),
        "above MAX_FAST_OPENINGS, try_merged_bool2d_cut refuses before ring construction"
    );

    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::take();
    let kernel = CsgCensus::new();
    let refused = kernel.with_scope(|| staged(&host, cut));
    assert!(refused.is_none(), "above MAX_FAST_OPENINGS, staged retry refuses");
    assert!(kernel.take().is_empty(), "no kernel work during refused retry");
    #[cfg(feature = "opening-perf-trace")]
    {
        let work = crate::opening_perf_trace::take();
        assert_eq!(
            (work.staged_planar_refusals, work.staged_residual_calls, work.staged_commits),
            (1, 0, 0),
            "refused before residual cutting"
        );
    }

    let routed = GeometryRouter::new().apply_void_context(host.clone(), &context, 13918);
    context.bool2d = None;
    let plain = GeometryRouter::new().apply_void_context(host, &context, 13918);
    assert_eq!(
        (&routed.positions, &routed.indices),
        (&plain.positions, &plain.indices),
        "falls back cleanly to the host's own path"
    );
    let volume = mesh_signed_volume(&routed).abs();
    assert!((volume - (100.0 - 5.5 - 14.0 - 1.0)).abs() < 1.0e-3, "volume {volume}");
}
