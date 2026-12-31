// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::{buckets, conform::{emit_plans, PlanRegion}, ring_ops::Welded, plans, supported_cells::Supported, ConsolidationUse};
use super::*;
use rustc_hash::FxHashSet;

type Tri = [[f32; 3]; 3];

/// The mitre ends at `CORNER` and crosses the cap's diagonal at `CROSSING`.
const CORNER: [f32; 2] = [7.992_187_5, 0.25];
const CROSSING: [f32; 2] = [7.992_195, 0.249_756_1];
const STEP: f32 = SNAP_GRID as f32;

fn mesh_of(tris: &[Tri]) -> Mesh {
    let mut mesh = Mesh::new();
    for tri in tris {
        let [a, b, c] = tri.map(|p| Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2])));
        let normal = (b - a).cross(&(c - a)).normalize();
        let base = mesh.vertex_count() as u32;
        for p in [a, b, c] {
            mesh.add_vertex(p, normal);
        }
        mesh.add_triangle(base, base + 1, base + 2);
    }
    mesh
}

/// The mitred wall as the kernel hands it over: both caps meet the crossing.
fn wall() -> Vec<Tri> {
    let (o, a, b) = ([0.0, 0.0], [8.0, 0.0], [0.0, 0.25]);
    let at = |p: [f32; 2], z: f32| [p[0], p[1], z];
    let mut tris = Vec::new();
    for [p, q, r] in [[o, a, CROSSING], [o, CROSSING, CORNER], [o, CORNER, b]] {
        tris.push([at(p, 2.0), at(q, 2.0), at(r, 2.0)]);
        tris.push([at(p, 0.0), at(r, 0.0), at(q, 0.0)]);
    }
    for [p, q] in [[o, a], [a, CORNER], [CORNER, b], [b, o]] {
        tris.push([at(p, 0.0), at(q, 0.0), at(q, 2.0)]);
        tris.push([at(p, 0.0), at(q, 2.0), at(p, 2.0)]);
    }
    tris
}

/// A closed tetrahedron with its tip at `tip`, reaching away from the wall.
fn shell(tip: [f32; 3]) -> Vec<Tri> {
    let (a, b, c) = ([9.0, -1.0, -1.0], [9.0, -2.0, -1.0], [9.0, -1.0, -2.0]);
    vec![[tip, a, b], [tip, b, c], [tip, c, a], [a, c, b]]
}

fn bits(mesh: &Mesh) -> Vec<u32> {
    mesh.positions.iter().map(|v| v.to_bits()).collect()
}

fn planned(source: &Buckets) -> Vec<PlanBucket> {
    plans::build(source, &FxHashSet::default(), &Supported::default(), 1.0, ConsolidationUse::ClosedOutput).plans
}

fn mitre_face(plans: &[PlanBucket]) -> usize {
    plans.iter().position(|plan| plan.normal.x > 0.9 && plan.normal.y > 0.01).expect("the mitre face")
}

/// The wall's faces merged, with the mitre face a rounding step off in y. Its ring
/// vertices are put where that lift lands, whatever the emitter does with them.
fn torn(plans: &mut [PlanBucket]) -> Mesh {
    let mitre = mitre_face(plans);
    let mut output = Mesh::new();
    for index in 0..plans.len() {
        let (mut face, complete) = emit_plans(&mut plans[index..=index], false);
        assert!(complete);
        if index == mitre {
            plans[index].origin.y -= 3.0e-10;
            let ring: Vec<_> = ring_points(&plans[index], false).map(|p| lift(&plans[index], p)).collect();
            for position in face.positions.chunks_exact_mut(3) {
                let at = Point3::new(f64::from(position[0]), f64::from(position[1]), f64::from(position[2]));
                if let Some(corner) = ring.iter().find(|corner| (*corner - at).norm() < SNAP_GRID) {
                    position.copy_from_slice(&emitted(*corner));
                }
            }
        }
        output.merge(&face);
    }
    assert!(!strict_closed_mesh(&output), "premise: the round trip tears the wall");
    output
}

#[test]
fn both_ends_of_the_cut_edge_go_back_on_their_source() {
    let source = buckets::build(&mesh_of(&wall()));
    let mut plans = planned(&source);
    let output = torn(&mut plans);
    let seated = reseat(output.clone(), &plans, &source, false);
    assert!(strict_closed_mesh(&seated));
    assert_eq!(seated.indices, output.indices);
    let known: FxHashSet<Key> = wall().into_iter().flatten().map(key).collect();
    for (p, before) in seated.positions.chunks_exact(3).zip(output.positions.chunks_exact(3)) {
        assert!(p == before || known.contains(&key([p[0], p[1], p[2]])), "{before:?} moved to {p:?}");
    }
}

/// A second closed shell whose tip is a quarter of a grid step from the end of
/// the cut edge, while its own source is a full step away. The nearest source of
/// the whole mesh would be the wall's corner: the two shells would then touch at
/// a point, and still pair every edge.
#[test]
fn a_separate_shell_beside_the_cut_edge_keeps_its_position() {
    let own_source = shell([8.0 + STEP, 0.0, 0.0]);
    let tris: Vec<Tri> = wall().into_iter().chain(own_source).collect();
    let source = buckets::build(&mesh_of(&tris));
    let mut plans = planned(&source);
    // The wall's faces only: the other shell is emitted by hand below.
    plans.retain(|plan| plan.regions.iter().any(|region| region.outer.len() >= 4));
    let mut output = torn(&mut plans);
    let from = output.positions.len();
    let tip = [8.0 + STEP / 4.0, 0.0, 0.0];
    output.merge(&mesh_of(&shell(tip)));
    let seated = reseat(output.clone(), &plans, &source, false);
    assert!(strict_closed_mesh(&seated), "the wall is still repaired");
    assert_eq!(bits(&seated)[from..], bits(&output)[from..], "the separate shell moved");
}

/// The same shell, with its tip at the very position the wall's corner was put at.
/// No ring names that vertex. Only the wall's own copies of the position move.
#[test]
fn a_separate_shell_at_the_misplaced_position_keeps_it() {
    let torn_wall = |own_source: Vec<Tri>| {
        let tris: Vec<Tri> = wall().into_iter().chain(own_source).collect();
        let source = buckets::build(&mesh_of(&tris));
        let mut plans = planned(&source);
        plans.retain(|plan| plan.regions.iter().any(|region| region.outer.len() >= 4));
        let output = torn(&mut plans);
        (output, plans, source)
    };
    let (output, plans, source) = torn_wall(Vec::new());
    let repaired = reseat(output.clone(), &plans, &source, false);
    let (_, tip) = repaired.positions.chunks_exact(3).zip(output.positions.chunks_exact(3))
        .find(|(after, before)| after != before && before[2].abs() < 0.5)
        .expect("premise: the wall's own repair moves a corner of the lower edge");
    let tip = [tip[0], tip[1], tip[2]];

    let (mut output, plans, source) = torn_wall(shell([tip[0] + STEP, tip[1], tip[2]]));
    let from = output.positions.len();
    output.merge(&mesh_of(&shell(tip)));
    let seated = reseat(output.clone(), &plans, &source, false);
    assert_eq!(bits(&seated)[from..], bits(&output)[from..], "the separate shell moved");
    assert!(strict_closed_mesh(&seated), "the wall is still repaired");
}

/// One more vertex at the misplaced position with the mitre face's own normal, which
/// no ring accounts for: it cannot be told from the corner, so nothing moves.
#[test]
fn a_position_with_a_vertex_no_ring_accounts_for_is_left_alone() {
    let source = buckets::build(&mesh_of(&wall()));
    let mut plans = planned(&source);
    let mut output = torn(&mut plans);
    let normal = plans[mitre_face(&plans)].normal;
    let repaired = reseat(output.clone(), &plans, &source, false);
    let moved: Vec<Point3<f64>> = repaired.positions.chunks_exact(3).zip(output.positions.chunks_exact(3))
        .filter(|(after, before)| after != before)
        .map(|(_, p)| Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2])))
        .collect();
    assert!(!moved.is_empty(), "premise: the repair moves the ends");
    moved.into_iter().for_each(|p| output.add_vertex(p, normal));
    assert_eq!(bits(&reseat(output.clone(), &plans, &source, false)), bits(&output));
}

/// The source corner `c` of two regions of one face, half a grid step above it.
const SHARED: [f32; 3] = [4.0, 0.0, 64.0 + 1.0 / 131_072.0];
/// A step that a coordinate near 4 loses as f32.
const TINY: f64 = 1.0 / 134_217_728.0;

/// Two regions of one face, each the lid of a tetrahedron with a vertex near `SHARED`.
/// The right lid lost a crossing and was lifted `right_y` along y. On the left,
/// choose the lid and side tips independently so both shells can start open.
/// The second mesh has each lid seated on its own sides, by hand.
fn two_lids(
    right_first: bool,
    right_y: f64,
    left_source: [f32; 3],
    left_tip: [f32; 3],
    left_side_tip: [f32; 3],
) -> (Mesh, Mesh, PlanBucket, Buckets) {
    const LEFT: usize = 4 * 9; // Four triangles precede the left lid.
    let near = 4.0 + TINY;
    let p = Point2::new;
    let region = |outer: [Point2<f64>; 3], conformed: [Point2<f64>; 3], welded: Vec<Welded>| {
        let ring = outer.iter().map(|p| [p.x, p.y]).collect();
        let mut region = PlanRegion::from_shapes(&[vec![ring]], 16.0, 1.0).remove(0);
        region.outer = outer.to_vec();
        region.outer_conformed = conformed.to_vec();
        region.outer_welded = welded;
        region
    };
    let regions = |right_first: bool| {
        let right = [p(near, right_y), p(8.0, 0.0), p(8.0, 4.0)];
        let crossing = Welded { kept: right[0], dropped: p(near + 2.0e-4, right_y), before: false };
        assert_eq!(crossing_seam_ends(&right, &[crossing]), [right[1], right[0]], "premise: a qualifying end");
        let (far, back) = (p(0.0, 4.0), p(0.0, 0.0));
        let left = region([back, p(4.0 - 1.0 / 16_384.0, 0.0), far], [back, p(4.0, 0.0), far], Vec::new());
        let mut regions = vec![region(right, right, vec![crossing]), left];
        if !right_first {
            regions.reverse();
        }
        regions
    };
    // Each region's triangle closes a tetrahedron whose other faces lie below.
    let tetrahedron = |face: Tri, tip: [f32; 3], apex: [f32; 3]| {
        let [_, b, d] = face;
        vec![face, [b, tip, apex], [d, b, apex], [tip, d, apex]]
    };
    let mut source = Buckets::new();
    let flat = |tri: Tri| PlaneTri {
        v: tri.map(|p| Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2]))),
        normal: nalgebra::Vector3::z(),
        tag: None,
    };
    let (b, d) = ([8.0, 0.0, 64.0], [8.0, 4.0, 64.0]);
    let (far, back) = ([0.0, 4.0, 64.0], [0.0, 0.0, 64.0]);
    source.insert((0, 0, 1000, 64_000_000), vec![flat([SHARED, b, d]), flat([left_source, far, back])]);

    let plan = PlanBucket {
        bid: 0,
        normal: nalgebra::Vector3::z(),
        origin: Point3::new(0.0, 0.0, 64.0),
        u_axis: nalgebra::Vector3::x(),
        v_axis: nalgebra::Vector3::y(),
        raw: Vec::new(),
        raw_conformed: None,
        regions: regions(right_first),
        retry: None,
    };
    let right_tip = [4.0, right_y as f32, 64.0];
    let mut tris = tetrahedron([right_tip, b, d], SHARED, [6.0, 1.0, 60.0]);
    tris.extend(tetrahedron([left_tip, far, back], left_side_tip, [1.0, 1.0, 60.0]));
    let mut output = mesh_of(&tris);
    // Both faces were emitted with the bucket's normal, whatever their f32 corners say.
    for face in [0, LEFT] {
        for normal in output.normals[face..face + 9].chunks_exact_mut(3) {
            normal.copy_from_slice(&[0.0, 0.0, 1.0]);
        }
    }
    assert!(!strict_closed_mesh(&output), "premise: the right shell is open");
    let mut moved = output.clone();
    moved.positions[..3].copy_from_slice(&SHARED);
    moved.positions[LEFT..LEFT + 3].copy_from_slice(&left_side_tip);
    assert!(strict_closed_mesh(&moved), "premise: seating the lids closes both shells");
    (output, moved, plan, source)
}

fn two_regions(right_first: bool, right_y: f64, left_source: [f32; 3], left_tip: [f32; 3]) -> [Mesh; 3] {
    let (output, moved, plan, source) = two_lids(right_first, right_y, left_source, left_tip, left_tip);
    let seated = reseat(output.clone(), &[plan], &source, true);
    [output, seated, moved]
}

fn separate_plans(mut plan: PlanBucket) -> [PlanBucket; 2] {
    let mut second = super::super::sub_results::clone_plan(&plan);
    second.regions = plan.regions.split_off(1);
    [plan, second]
}

/// #15450. Both regions claim the same source corner in one plan.
#[test]
fn a_corner_two_regions_claim_goes_to_neither() {
    for right_first in [true, false] {
        // Different emitted y values, neither lid at SHARED. The side faces
        // already meet there but have different normals. Moving BOTH closes.
        let (output, moved, plan, source) =
            two_lids(right_first, 2.0 * TINY, SHARED, [4.0, 0.0, 64.0], SHARED);
        let seated = reseat(output.clone(), std::slice::from_ref(&plan), &source, true);
        let split = reseat(output.clone(), &separate_plans(plan), &source, true);
        assert_eq!(bits(&split), bits(&moved), "premise: separate plans can seat both lids");
        assert_eq!(
            bits(&seated), bits(&output),
            "second claimant must veto both moves, right first: {right_first}"
        );

        for left_tip in [SHARED, [4.0, 0.0, 64.0]] {
            let [output, seated, _] = two_regions(right_first, 0.0, SHARED, left_tip);
            assert_eq!(bits(&seated), bits(&output), "right first: {right_first}, left at {left_tip:?}");
        }
    }
}

/// The left region has a source corner of its own, nearer to it than `SHARED`, so only
/// the right vertex claims `SHARED`. It still must not go there while the left vertex is
/// stored at that very position, and it does go there when the left one is not.
#[test]
fn a_corner_the_face_already_has_a_vertex_at_is_not_given_away() {
    let left_source = [4.0, (TINY - 1.0 / 131_072.0) as f32, 64.0];
    for right_first in [true, false] {
        let [output, seated, _] = two_regions(right_first, 2.0 * TINY, left_source, SHARED);
        assert_eq!(bits(&seated), bits(&output), "right first: {right_first}");
        let [_, seated, moved] = two_regions(right_first, 2.0 * TINY, left_source, [4.0, 0.0, 64.0]);
        assert_eq!(bits(&seated), bits(&moved), "right first: {right_first}, the position is free");
    }
}

/// #15450. Two plans emit the same position and normal, once each. The
/// two matching ring occurrences must agree about the source too.
#[test]
fn a_position_shared_with_a_vertex_from_elsewhere_is_left_alone() {
    let (output, moved, plan, mut source) = two_lids(true, 0.0, SHARED, [4.0, 0.0, 64.0], SHARED);
    let mut plans = separate_plans(plan);
    // A parallel face one grid step above the emitted lids. Its corner
    // is in reach, but distinct from SHARED, which is only half a step up.
    let z = 64.0 + STEP;
    let other = buckets::build(&mesh_of(&[[[4.0, 0.0, z], [0.0, 4.0, z], [0.0, 0.0, z]]]));
    source.extend(other);
    let face = source.values().nth(1).expect("a second source plane");
    let tip = Point3::new(4.0, 0.0, 64.0);
    assert_eq!(FaceSources::of(face).nearest(tip).map(emitted), Some([4.0, 0.0, z]));
    let agreed = reseat(output.clone(), &plans, &source, true);
    assert_eq!(bits(&agreed), bits(&moved), "premise: matching sources seat both copies");

    plans[1].bid = 1;
    let seated = reseat(output.clone(), &plans, &source, true);
    assert_eq!(bits(&seated), bits(&output), "a different source must veto both copies");
}

/// A plan the retry regrouped has an id past the last face, so nothing says where its
/// vertices came from.
#[test]
fn a_plan_without_a_face_of_its_own_is_left_alone() {
    let source = buckets::build(&mesh_of(&wall()));
    let mut plans = planned(&source);
    let output = torn(&mut plans);
    let mitre = mitre_face(&plans);
    plans[mitre].bid = u32::MAX;
    assert_eq!(bits(&reseat(output.clone(), &plans, &source, false)), bits(&output));
}

/// The wall misses a triangle, so its corners alone cannot close it.
#[test]
fn a_result_that_does_not_close_is_dropped() {
    let source = buckets::build(&mesh_of(&wall()));
    let mut plans = planned(&source);
    let mut output = torn(&mut plans);
    output.indices.truncate(output.indices.len() - 3);
    let seated = reseat(output.clone(), &plans, &source, false);
    assert_eq!(seated.positions, output.positions);
    assert_eq!(bits(&seated), bits(&output), "restore the original bits on failure");
    assert_eq!(seated.indices, output.indices);
}

/// The nearest source vertex within a grid step, across a cell border too, and
/// none where two are equally near or all are farther off.
#[test]
fn a_tie_or_a_vertex_out_of_reach_has_no_source() {
    let step = SNAP_GRID;
    let at = |x: f64| Point3::new(x, 0.0, 0.0);
    let v = [at(0.0), at(step), at(8.0 * step)];
    let sources = FaceSources::of(&[PlaneTri { v, normal: nalgebra::Vector3::z(), tag: None }]);
    assert_eq!(sources.nearest(at(step * 0.25)), Some(v[0]));
    assert_eq!(sources.nearest(at(step * -0.25)), Some(v[0]));
    assert_eq!(sources.nearest(at(step * 0.75)), Some(v[1]));
    assert_eq!(sources.nearest(at(step * 0.5)), None, "a tie");
    assert_eq!(sources.nearest(at(step * 4.0)), None, "out of reach");
}

/// Two vertices merged onto one corner, one from each of its edges: there is no
/// single crossing, so no edge is repaired. One vertex alone does name its edge,
/// from whichever side it came.
#[test]
fn only_a_lone_crossing_names_an_edge() {
    let p = Point2::new;
    let corners = [p(0.0, 0.0), p(4.0, 0.0), p(4.0, 4.0), p(0.0, 4.0)];
    let (after, before) = (p(1.5e-4, 0.0), p(0.0, 2.0e-4));
    let seams = |ring: &[Point2<f64>]| {
        // The weld leaves a lone crossing to the topology guard: run both (#4692).
        let raw = ring.iter().map(|p| [p.x, p.y]).collect();
        let region = PlanRegion::from_shapes(&[vec![raw]], 16.0, 1.0).remove(0);
        assert_eq!(region.outer, corners);
        crossing_seam_ends(&region.outer, &region.outer_welded)
    };
    let [c0, c1, c2, c3] = corners;
    assert!(seams(&[c0, after, c1, c2, c3, before]).is_empty());
    assert_eq!(seams(&[c0, after, c1, c2, c3]), [c1, c0]);
    assert_eq!(seams(&[c0, c1, c2, c3, before]), [c3, c0]);
    assert!(seams(&corners).is_empty());
    // A corner the ring meets twice.
    let pinched = [c0, c1, c2, c0, c3];
    let gone = Welded { kept: c0, dropped: after, before: false };
    assert!(crossing_seam_ends(&pinched, &[gone]).is_empty());
}

thread_local! {
    pub(super) static SOURCE_BUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// #15450. The same weld is present in both passes, even with cached
/// triangulation. Only the torn output should build the spatial index.
#[test]
fn a_closed_wall_with_a_crossing_skips_source_lookup() {
    let source = buckets::build(&mesh_of(&wall()));
    let mut plans = planned(&source);
    let output = torn(&mut plans);
    let (_, complete) = emit_plans(&mut plans, false);
    assert!(complete && !crossing_seams(&plans).is_empty(), "the cached caps still carry the weld");
    SOURCE_BUILDS.with(|count| count.set(0));
    let seated = reseat(output, &plans, &source, false);
    assert!(strict_closed_mesh(&seated));
    assert!(SOURCE_BUILDS.with(|count| count.replace(0)) > 0);
    let before = bits(&seated);
    let unchanged = reseat(seated, &plans, &source, false);
    assert_eq!(SOURCE_BUILDS.with(std::cell::Cell::get), 0);
    assert_eq!(bits(&unchanged), before);
}

/// #15450. An untouched ring needs no post-emit scan. A hole alone can
/// supply a crossing, even when its outer ring is unchanged.
#[test]
fn baseline_reports_a_weld_in_a_hole_but_skips_untouched_rings() {
    let source = buckets::build(&mesh_of(&wall()));
    let mut plans = planned(&source);
    let outer = vec![[-1.0, -1.0], [10.0, -1.0], [10.0, 5.0], [-1.0, 5.0]];
    let plain = vec![[0.0, 0.0], [0.0, 4.0], [4.0, 4.0], [4.0, 0.0]];
    let mut crossed = plain.clone();
    crossed.push([1.5e-4, 0.0]);
    plans.truncate(1);
    for (hole, expected) in [(plain, false), (crossed, true)] {
        let regions = PlanRegion::from_shapes(&[vec![outer.clone(), hole]], 66.0, 1.0);
        assert_eq!(regions.len(), 1);
        assert_eq!(regions[0].holes.len(), 1);
        assert!(regions[0].outer_welded.is_empty());
        plans[0].regions = regions;
        let (_, complete) = emit_plans(&mut plans, false);
        assert!(complete);
        assert_eq!(!crossing_seams(&plans).is_empty(), expected);
    }
}
