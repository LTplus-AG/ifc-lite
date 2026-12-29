// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::processors::BooleanClippingProcessor;
use crate::{GeometryProcessor, TessellationQuality};
use ifc_lite_core::{EntityDecoder, IfcSchema};

/// The raw boolean result of the socketed beam (#14444), in metres.
fn socketed_beam() -> Mesh {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../processing/tests/fixtures/issue_14444_socketed_beam.ifc"
    );
    let content = std::fs::read(path).expect("committed fixture");
    let mut decoder = EntityDecoder::new(&content);
    let item = decoder.decode_by_id(38).expect("the second difference");
    let mut mesh = BooleanClippingProcessor::new()
        .process(&item, &mut decoder, &IfcSchema::new(), TessellationQuality::default())
        .expect("the boolean meshes");
    crate::router::processing::scale_positions(&mut mesh, 1.0e-3);
    mesh
}

fn closed_after_cleanup(mesh: &Mesh) -> bool {
    strict_closed_mesh(&cleaned(mesh))
}

/// The folded and cleaned mesh, before the check that decides whether to keep it.
fn folded(mesh: &Mesh, mut steps: usize) -> Option<Mesh> {
    let mut folded = mesh.clone();
    fold_all(&mut folded, &[], &mut steps).then(|| cleaned(&folded))
}

/// Every triangle by its corner positions from the lowest one, sorted.
fn surface(mesh: &Mesh) -> Vec<[[u32; 3]; 3]> {
    let mut all: Vec<_> = mesh
        .indices
        .chunks_exact(3)
        .map(|t| {
            let t = [t[0], t[1], t[2]].map(|i| {
                let at = i as usize * 3;
                [0, 1, 2].map(|k| (mesh.positions[at + k] + 0.0).to_bits())
            });
            (0..3).map(|k| [t[k], t[(k + 1) % 3], t[(k + 2) % 3]]).min().expect("three starts")
        })
        .collect();
    all.sort_unstable();
    all
}

#[test]
fn issue_14444_folding_keeps_the_boolean_closed_through_the_cleanup() {
    let before = socketed_beam();
    assert!(strict_closed_mesh(&before), "premise: the boolean itself is closed");
    assert!(!closed_after_cleanup(&before), "premise: the cleanup opens it");

    let mut after = before.clone();
    fold_straight_points(&mut after);
    assert!(strict_closed_mesh(&after));
    assert!(!after.needs_degenerate_cleanup(), "nothing is left for the cleanup to drop");
    let change = (signed_volume(&after) - signed_volume(&before)).abs() / signed_volume(&before);
    assert!(change < 1.0e-9, "folding along straight edges is lossless, got {change:e}");
    // Wherever the winding grid falls, no two points of the row share a cell.
    for phase in [0.0f32, 2.5e-6, 5.0e-6, 7.5e-6] {
        let mut moved = after.clone();
        moved.positions.iter_mut().for_each(|c| *c += phase);
        let ledger = EdgeLedger::build(&moved, VertexKey::GridMul(WINDING_CELLS), Degenerate::SkipEdge);
        assert!(ledger.strictly_paired(), "grid phase {phase}");
    }
    let once = after.clone();
    fold_straight_points(&mut after);
    assert_eq!(after.indices, once.indices, "a folded mesh is left alone");
}

#[test]
fn issue_14444_triangle_order_and_start_corner_do_not_change_the_surface() {
    let source = socketed_beam();
    let mut folded = source.clone();
    fold_straight_points(&mut folded);
    let expected = surface(&folded);
    assert!(expected.len() < source.triangle_count());
    let triangles: Vec<[u32; 3]> = source.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect();
    let count = triangles.len();
    // 5 and 468 share no factor, so the stride visits every triangle once.
    for (stride, start) in [(1, 0), (5, 3), (count - 1, 7), (233, 11)] {
        let mut other = source.clone();
        other.indices = (0..count)
            .flat_map(|n| {
                let mut t = triangles[(start + n * stride) % count];
                t.rotate_left(n % 3);
                t
            })
            .collect();
        assert_eq!(surface(&other), surface(&source), "premise: the same triangles");
        fold_straight_points(&mut other);
        assert_eq!(surface(&other), expected, "stride {stride}, start {start}");
    }
}

#[test]
fn issue_14444_real_thin_and_open_meshes_are_left_alone() {
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
    // A closed 4 µm layer: its points are corners, not points on an edge.
    let layer = tris_to_mesh(&box_mesh([0.; 3], [1., 1., 1. / 262144.]));
    assert!(strict_closed_mesh(&layer) && !closed_after_cleanup(&layer), "premise");
    let mut open = socketed_beam();
    open.indices.truncate(open.indices.len() - 3);
    for source in [layer, open] {
        let mut after = source.clone();
        fold_straight_points(&mut after);
        assert_eq!(after.indices, source.indices);
        assert_eq!(after.positions, source.positions);
    }
}

/// µm in metres.
const UM: f64 = 1.0e-6;

fn mesh_of(points: &[[f64; 3]], triangles: &[[u32; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = points.iter().flatten().map(|&c| c as f32).collect();
    mesh.normals = vec![0.0; mesh.positions.len()];
    mesh.indices = triangles.concat();
    mesh
}

/// What folding `points[0]` onto `points[1]` answers. The other points go round
/// the first one from the second, and a far point closes the body.
fn fold_first_onto_second(points: &[[f64; 3]]) -> Option<f64> {
    let far = points.len() as u32;
    let mut triangles = Vec::new();
    for k in 1..far {
        let next = if k + 1 == far { 1 } else { k + 1 };
        triangles.extend([[0, k, next], [far, next, k]]);
    }
    let mesh = mesh_of(&[points, &[[0.0, 0.0, -1.0]]].concat(), &triangles);
    assert!(strict_closed_mesh(&mesh), "premise");
    shift_between(&mesh, points[0], points[1], &[])
}

fn shift_between(mesh: &Mesh, from: Point, to: Point, earlier: &[(Point, f64)]) -> Option<f64> {
    let [from, to] = [from, to].map(|p| p.map(|c| f64::from(c as f32)));
    for p in [&from, &to] {
        assert!((0..mesh.vertex_count()).any(|v| point(mesh, v as u32) == *p), "a point of the mesh");
    }
    let shift = shift_of(mesh, &from, &to, earlier);
    (shift <= MAX_SHIFT && !pinches(mesh, &from, &to, &mut { MAX_STEPS })).then_some(shift)
}

/// A flat fan: the first point lies `above` the line through its fourth and
/// fifth neighbour, the second `below` the first.
fn flat_fan(above: f64, below: f64) -> [[f64; 3]; 6] {
    [
        [0.0; 3],
        [30.0 * UM, -below, 0.0],
        [0.0, 1.0, 0.0],
        [-1.0, -above, 0.0],
        [-0.5, -above, 0.0],
        [0.0, -1.0, 0.0],
    ]
}

#[test]
fn issue_14444_a_fold_in_a_flat_face_moves_nothing() {
    assert_eq!(fold_first_onto_second(&flat_fan(1.0, 0.0)), Some(0.0));
}

#[test]
fn issue_14444_a_fold_does_not_turn_a_triangle_over() {
    assert_eq!(fold_first_onto_second(&flat_fan(5.0 * UM, 8.0 * UM)), None);
}

#[test]
fn issue_14444_a_fold_does_not_make_a_new_thin_triangle() {
    assert_eq!(fold_first_onto_second(&flat_fan(40.0 * UM, 30.0 * UM)), None);
}

#[test]
fn issue_14444_a_fold_does_not_lift_thin_triangles_out_of_their_plane() {
    // Thin triangles have no plane to measure from; only their area tells.
    let mut points = vec![[0.0; 3], [30.0 * UM, 0.0, 14.0 * UM]];
    points.extend((0..12).map(|k| {
        let reach = if k % 2 == 0 { 2.0 } else { 1.0 };
        [-reach, -reach * f64::from(k) * UM, 0.0]
    }));
    assert_eq!(fold_first_onto_second(&points), None);
}

/// A 1 m box with one more upright edge, `along` and `out` of the front face
/// from its left edge.
fn box_with_extra_edge(along: f64, out: f64) -> (Mesh, [f64; 3], [f64; 3]) {
    let outline = [[0.0, 0.0], [along, -out], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
    let points: Vec<[f64; 3]> =
        [0.0, 1.0].iter().flat_map(|&z| outline.map(|[x, y]| [x, y, z])).collect();
    // Both caps fan from the far corner, where no cap triangle is folded flat.
    let mut triangles = Vec::new();
    for [a, b] in [[0, 1], [1, 2], [2, 3]] {
        triangles.extend([[4, b, a], [9, a + 5, b + 5]]);
    }
    for a in 0..5 {
        let b = (a + 1) % 5;
        triangles.extend([[a, b, b + 5], [a, b + 5, a + 5]]);
    }
    let mesh = mesh_of(&points, &triangles);
    assert!(strict_closed_mesh(&mesh), "premise");
    (mesh, points[1], points[0])
}

#[test]
fn issue_14444_a_fold_moves_the_surface_no_further_than_the_limit() {
    let shift = |out: f64| {
        let (mesh, from, to) = box_with_extra_edge(30.0 * UM, out);
        shift_between(&mesh, from, to, &[])
    };
    assert_eq!(shift(0.0), Some(0.0));
    assert!(shift(5.0 * UM).is_some_and(|s| s > 4.0 * UM && s <= MAX_SHIFT));
    assert_eq!(shift(10.0 * UM), None);
}

/// The limit is checked where the fold is made, not only where it is measured.
#[test]
fn issue_14444_a_mesh_is_not_folded_past_the_limit() {
    let folds = |out: f64| folded(&box_with_extra_edge(30.0 * UM, out).0, MAX_STEPS).is_some();
    assert!(folds(5.0 * UM), "premise: the short edges are tried");
    assert!(!folds(10.0 * UM));
}

/// The cleanup drops the one thin triangle here and splits the bottom at its
/// apex, which lies in the front face just above the bottom edge.
#[test]
fn issue_14444_a_mesh_the_cleanup_keeps_closed_is_left_alone() {
    let points = [
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0],
        [0.5, 0.0, 5.0 * UM],
    ];
    let source = mesh_of(&points, &[
        [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], // bottom, top
        [0, 1, 8], [1, 5, 8], [5, 4, 8], [4, 0, 8], // front
        [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
    ]);
    assert!(strict_closed_mesh(&source), "premise");
    assert!(source.needs_degenerate_cleanup() && closed_after_cleanup(&source), "premise: the cleanup copes");
    assert!(folded(&source, MAX_STEPS).is_some_and(|folded| acceptable(&source, &folded)), "premise: it would fold");
    let mut after = source.clone();
    fold_straight_points(&mut after);
    assert_eq!((after.indices, after.positions), (source.indices, source.positions));
}

/// A 1 mm block with its lowest corner at `at`. The top is a fan from a point 80 µm
/// inside the middle of its left edge and 5 µm low; that middle is a point as well.
fn dented_block(at: f64) -> Mesh {
    const MM: f64 = 1.0e-3;
    let points = [
        [0.0, 0.0, 0.0], [MM, 0.0, 0.0], [MM, MM, 0.0], [0.0, MM, 0.0],
        [0.0, 0.0, MM], [MM, 0.0, MM], [MM, MM, MM], [0.0, MM, MM],
        [0.0, 0.5 * MM, MM], [80.0 * UM, 0.5 * MM, MM - 5.0 * UM],
    ]
    .map(|p| p.map(|c| c + at));
    mesh_of(&points, &[
        [0, 2, 1], [0, 3, 2], // bottom
        [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], // front, right, back
        [3, 0, 8], [0, 4, 8], [7, 3, 8], // left
        [4, 5, 9], [5, 6, 9], [6, 7, 9], [7, 8, 9], [8, 4, 9], // top
    ])
}

/// A tetrahedron with one corner at `at` and another 71 µm from it, 5 µm above
/// the base: folding that one leaves nothing of the body.
fn low_tetrahedron(at: Point) -> Mesh {
    let points = [[0.0; 3], [1000.0, 0.0, 0.0], [0.0, 1000.0, 0.0], [50.0, 50.0, 5.0]];
    let points = points.map(|p| [0, 1, 2].map(|k| at[k] + p[k] * UM));
    mesh_of(&points, &[[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]])
}

/// The two in one mesh, in either order.
fn both_orders(a: &Mesh, b: &Mesh) -> [Mesh; 2] {
    [(a, b), (b, a)].map(|(first, second)| {
        let mut both = first.clone();
        both.merge(second);
        assert!(strict_closed_mesh(&both) && !closed_after_cleanup(&both), "premise");
        both
    })
}

/// The part the cleanup opens is repaired as if it were alone, the other is kept.
fn only_the_opened_part_changes(opened: &Mesh, healthy: &Mesh) {
    assert!(strict_closed_mesh(healthy) && closed_after_cleanup(healthy), "premise: a healthy part");
    let mut expected = opened.clone();
    fold_straight_points(&mut expected);
    assert!(closed_after_cleanup(&expected), "premise: the other part is repaired");
    let mut expected = [surface(&expected), surface(healthy)].concat();
    expected.sort_unstable();
    for mut both in both_orders(opened, healthy) {
        fold_straight_points(&mut both);
        assert_eq!(surface(&both), expected);
    }
}

/// The short edge beside the dent is a detail of a part the cleanup copes with.
#[test]
fn issue_14444_a_healthy_part_beside_an_opened_one_keeps_its_details() {
    let block = dented_block(-0.5);
    let flat = folded(&block, MAX_STEPS).expect("premise: its short edge can be folded");
    assert_ne!(surface(&flat), surface(&block), "premise: which takes the dent away");
    only_the_opened_part_changes(&socketed_beam(), &block);
}

#[test]
fn issue_14444_a_dented_block_that_touches_an_opened_part_keeps_its_dent() {
    only_the_opened_part_changes(&box_with_extra_edge(10.0 * UM, 0.0).0, &dented_block(1.0));
}

#[test]
fn issue_14444_a_tetrahedron_that_touches_an_opened_part_keeps_its_volume() {
    only_the_opened_part_changes(&box_with_extra_edge(10.0 * UM, 0.0).0, &low_tetrahedron([1.0; 3]));
}

/// Folding the box's extra edge would take the tip of a spike along. The spike
/// points that way, so its own faces hardly move and do not refuse it.
#[test]
fn issue_14444_a_point_of_two_parts_is_not_moved() {
    let (opened, corner, _) = box_with_extra_edge(10.0 * UM, 0.0);
    // Below and in front of the box, which it touches only at the tip.
    let points = [[0.0; 3], [1000.0, -100.0, -100.0], [1000.0, -100.0, -400.0], [1000.0, -400.0, -100.0]];
    let points = points.map(|p| [0, 1, 2].map(|k| corner[k] + p[k] * UM));
    let spike = mesh_of(&points, &[[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]]);
    assert!(strict_closed_mesh(&spike) && closed_after_cleanup(&spike), "premise: a healthy part");
    for source in both_orders(&opened, &spike) {
        let mut after = source.clone();
        fold_straight_points(&mut after);
        assert_eq!((after.indices, after.positions), (source.indices, source.positions));
    }
}

/// A closed speck of thin triangles only: the cleanup removes it whole, and no
/// fold could mend it.
#[test]
fn issue_14444_a_speck_the_cleanup_removes_does_not_stop_the_repair() {
    let points = [[0.0; 3], [10.0 * UM, 0.0, 0.0], [0.0, 10.0 * UM, 0.0], [0.0, 0.0, 10.0 * UM]];
    let points = points.map(|p| p.map(|c| c - 0.5)); // beside the beam
    let speck = mesh_of(&points, &[[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]]);
    assert!(strict_closed_mesh(&speck) && cleaned(&speck).indices.is_empty(), "premise");
    let beam = socketed_beam();
    let mut expected = beam.clone();
    fold_straight_points(&mut expected);
    for mut both in both_orders(&beam, &speck) {
        fold_straight_points(&mut both);
        assert_eq!(surface(&both), surface(&expected));
    }
}

/// Folding the extra edge changes the 1 m box by 1.5e-6 of its volume. Beside a
/// block of 8 m³ that is little, but the box is no less changed.
#[test]
fn issue_14444_the_limits_hold_for_each_part() {
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
    let mut source = box_with_extra_edge(10.0 * UM, 3.0 * UM).0;
    assert!(!closed_after_cleanup(&source), "premise: the cleanup opens the box");
    source.merge(&tris_to_mesh(&box_mesh([2.; 3], [4.; 3])));
    assert!(strict_closed_mesh(&source), "premise");
    let whole = folded(&source, MAX_STEPS).expect("premise: the box can be folded");
    assert!(acceptable(&source, &whole), "premise: the two together would pass");
    let mut after = source.clone();
    fold_straight_points(&mut after);
    assert_eq!((after.indices, after.positions), (source.indices, source.positions));
}

#[test]
fn issue_14444_folds_next_to_each_other_add_up() {
    let (mesh, from, to) = box_with_extra_edge(30.0 * UM, 5.0 * UM);
    assert!(shift_between(&mesh, from, to, &[]).is_some(), "premise");
    let from_f32 = from.map(|c| f64::from(c as f32));
    assert_eq!(shift_between(&mesh, from, to, &[(from_f32, 4.0 * UM)]), None);
    assert!(shift_between(&mesh, from, to, &[([1.0; 3], 4.0 * UM)]).is_some(), "another point's shift");
}

#[test]
fn issue_14444_a_fold_does_not_pinch_the_surface_or_flatten_a_body() {
    // The first point stands between the second and the far corner, almost on
    // their line, so folding it keeps the area and hardly moves a face:
    // nothing else here would refuse.
    let (a, b, far) = ([0.0; 3], [-30.0 * UM, 3.0 * UM, 0.0], [1.0, 0.0, 0.0]);
    let (up, down) = ([0.3, 0.5, 1.0], [0.3, 0.5, -1.0]);
    // Two tetrahedra on one base: the ends also meet over the base's far
    // corner, which is on neither triangle of the edge.
    let double = mesh_of(
        &[a, b, far, up, down],
        &[[0, 1, 3], [1, 2, 3], [2, 0, 3], [1, 0, 4], [2, 1, 4], [0, 2, 4]],
    );
    // A single one has no third corner, and nothing is left of it.
    let single = mesh_of(&[a, b, far, up], &[[0, 1, 3], [1, 2, 3], [2, 0, 3], [1, 0, 2]]);
    for mesh in [double, single] {
        assert!(strict_closed_mesh(&mesh), "premise");
        assert_eq!(shift_between(&mesh, a, b, &[]), None);
    }
}

/// Two flat fans side by side: every neighbour of one centre is compared with
/// every neighbour of the other, so that search has to stop at the budget too.
/// Going on past it would take more steps than are left, which panics.
#[test]
fn issue_14444_the_neighbour_search_stops_when_the_steps_run_out() {
    const SIDE: u32 = 100;
    // The rim from the top over the left to the bottom and back over the right.
    let rim = 2 * SIDE;
    let mut points = vec![[0.0; 3], [4.0 * UM, 0.0, 0.0], [0.0, 0.0, -1.0]];
    points.extend((0..rim).map(|k| {
        let (sin, cos) = (std::f64::consts::PI * f64::from(k) / f64::from(SIDE)).sin_cos();
        [-sin, cos, 0.0]
    }));
    let mut triangles = vec![[0, 1, 3], [1, 0, 3 + SIDE]];
    for k in 0..rim {
        let (a, b) = (3 + k, 3 + (k + 1) % rim);
        triangles.extend([[u32::from(k >= SIDE), a, b], [2, b, a]]);
    }
    let mesh = mesh_of(&points, &triangles);
    assert!(strict_closed_mesh(&mesh), "premise");
    let [from, to] = [0, 1].map(|v| point(&mesh, v));

    let mut steps = MAX_STEPS;
    assert!(!pinches(&mesh, &from, &to, &mut steps), "premise: only the steps are in the way");
    let needed = MAX_STEPS - steps;
    assert!(needed > 100 * 100, "premise: one step per comparison, got {needed}");
    let mut steps = needed / 10;
    assert!(pinches(&mesh, &from, &to, &mut steps));
    assert_eq!(steps, 0);
}

#[test]
fn issue_14444_running_out_of_steps_leaves_the_mesh_alone() {
    let mesh = socketed_beam();
    assert!(folded(&mesh, MAX_STEPS).is_some(), "premise");
    assert!(folded(&mesh, 100_000).is_none());
    let mut after = mesh.clone();
    fold_within(&mut after, 100_000);
    assert_eq!((&after.indices, &after.positions, &after.normals), (&mesh.indices, &mesh.positions, &mesh.normals));
}

/// Each of these passes every other part of the gate.
#[test]
fn issue_14444_a_folded_mesh_is_kept_only_if_nothing_else_changed() {
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
    let block = |lo: [f64; 3], hi: [f64; 3]| tris_to_mesh(&box_mesh(lo, hi));
    let cube = block([0.; 3], [1.; 3]);
    assert!(acceptable(&cube, &cube));

    // The same area with another volume: a low roof, raised or pressed in.
    let roofed = |rise: f64| {
        let points = [
            [0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.],
            [0., 0., 1.], [1., 0., 1.], [1., 1., 1.], [0., 1., 1.],
            [0.5, 0.5, 1. + rise],
        ];
        let mesh = mesh_of(&points, &[
            [0, 2, 1], [0, 3, 2],
            [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
            [4, 5, 8], [5, 6, 8], [6, 7, 8], [7, 4, 8],
        ]);
        assert!(acceptable(&mesh, &mesh), "premise");
        mesh
    };
    assert!(!acceptable(&roofed(0.25), &roofed(-0.25)), "volume");

    // The same volume with another area.
    assert!(!acceptable(&cube, &block([0.; 3], [2., 1., 0.5])), "area");

    // One corner is 1 µm off in one triangle: open, but not on the winding grid.
    let mut cracked = cube.clone();
    let corner = cracked.indices[0] as usize * 3;
    let copy = [0, 1, 2].map(|k| cracked.positions[corner + k] + if k == 2 { 1.0e-6 } else { 0.0 });
    cracked.indices[0] = (cracked.positions.len() / 3) as u32;
    cracked.positions.extend(copy);
    cracked.normals.extend([0.0; 3]);
    assert!(!acceptable(&cube, &cracked), "open");

    // Two blocks 4 µm apart, which the winding pass merges.
    let mut near = cube.clone();
    near.merge(&block([1.0 + 4.0 * UM, 0., 0.], [2., 1., 1.]));
    assert!(strict_closed_mesh(&near) && closed_after_cleanup(&near), "premise");
    assert!(!acceptable(&near, &near), "winding merge");
}
