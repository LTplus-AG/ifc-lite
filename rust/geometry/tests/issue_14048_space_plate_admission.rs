// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: the editable space plate (`space_dcel`) and the wall portal probe,
//! driven through their public API. Each test fails with its fix reverted.

use ifc_lite_geometry::space_dcel::{BuildOptions, EditError, FaceId, InputSegment, SpacePlate};
use ifc_lite_geometry::space_index::SpaceIndex;
use ifc_lite_geometry::space_portal::{PortalRefusal, SpacePortal};
use ifc_lite_geometry::Mesh;

type Pt = [f64; 2];

fn rect(lo: Pt, hi: Pt, half_thickness: f64) -> Vec<InputSegment> {
    let c = [lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]];
    (0..4)
        .map(|i| InputSegment::new(c[i], c[(i + 1) % 4], Some(i as u32)).with_half_thickness(half_thickness))
        .collect()
}

fn opts(snap_tolerance: f64, min_area: f64) -> BuildOptions {
    BuildOptions { snap_tolerance, min_area }
}

fn signed_area(poly: &[Pt]) -> f64 {
    let n = poly.len();
    (0..n).map(|i| poly[i][0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * poly[i][1]).sum::<f64>() / 2.0
}

fn only_room(plate: &SpacePlate) -> FaceId {
    let rooms: Vec<FaceId> = plate.rooms().collect();
    assert_eq!(rooms.len(), 1, "expected exactly one room");
    rooms[0]
}

fn assert_same_ring(got: &[Pt], want: &[Pt], what: &str) {
    assert_eq!(got.len(), want.len(), "{what}: {got:?} vs {want:?}");
    for (g, w) in got.iter().zip(want) {
        assert!((g[0] - w[0]).abs() < 1e-9 && (g[1] - w[1]).abs() < 1e-9, "{what}: {got:?} vs {want:?}");
    }
}

#[test]
fn a_nan_snap_tolerance_still_joins_corners_that_meet_exactly_14048() {
    // NaN failed every snap distance test, so even coincident corners stayed
    // four loose segments and the room vanished.
    for snap in [f64::NAN, -0.1, 0.0] {
        let plate = SpacePlate::build(&rect([0.0, 0.0], [4.0, 3.0], 0.0), opts(snap, 0.5));
        assert_eq!(plate.room_count(), 1, "snap {snap}");
        assert!((plate.face_area(only_room(&plate)) - 12.0).abs() < 1e-9, "snap {snap}");
    }
}

#[test]
fn a_negative_half_thickness_is_centreline_only_14048() {
    // A negative half-thickness pulled the "gross" outline inside the axis.
    let plate = SpacePlate::build(&rect([0.0, 0.0], [4.0, 3.0], -0.2), opts(0.1, 0.5));
    let f = only_room(&plate);
    assert_same_ring(&plate.net_outline(f, false), &plate.face_outline(f), "gross outline");
    assert_same_ring(&plate.net_outline(f, true), &plate.face_outline(f), "net outline");
}

#[test]
fn a_nan_half_thickness_cannot_weld_walls_of_different_thickness_14048() {
    // The build's collinear cleanup refuses to weld two walls of different
    // thickness. A NaN thickness slipped past that comparison and the node
    // between them was dissolved; as centreline-only (0) it differs from 0.1.
    for (left, kept) in [(0.05, true), (0.1, false), (f64::NAN, true)] {
        let mut segs = vec![
            InputSegment::new([0.0, 0.0], [2.0, 0.0], Some(10)).with_half_thickness(left),
            InputSegment::new([2.0, 0.0], [4.0, 0.0], Some(11)).with_half_thickness(0.1),
        ];
        segs.extend(rect([0.0, 0.0], [4.0, 3.0], 0.1).into_iter().skip(1));
        let plate = SpacePlate::build(&segs, opts(0.1, 0.5));
        assert_eq!(plate.room_count(), 1);
        assert_eq!(plate.find_vertex_near(2.0, 0.0, 1e-6).is_some(), kept, "left half-thickness {left}");
    }
}

#[test]
fn crossings_snapped_onto_a_nearby_node_are_chained_in_place_14048() {
    // A 10 x 5 room cut by four walls that cross its south wall within the
    // 0.1 m snap of each other and of their own mutual crossings. A crossing
    // snapped onto an existing node used to be ordered along the wall by its
    // raw position, so the wall's pieces could run back over themselves:
    // in the first layout the rooms overlapped (areas summing past 50 m²),
    // in the second one room came out self-intersecting.
    let layouts: [[[Pt; 2]; 4]; 2] = [
        [
            [[5.134465531730104, -1.0], [4.845409717579553, 6.0]],
            [[5.330482927805954, -1.0], [3.480520689557631, 6.0]],
            [[4.620553594166823, -1.0], [7.529756768671543, 6.0]],
            [[4.774957706846501, -1.0], [6.2790677902974155, 6.0]],
        ],
        [
            [[5.613874646138034, -1.0], [2.195313973287319, 6.0]],
            [[4.9374099762068, -1.0], [5.682897895850993, 6.0]],
            [[4.375804703914385, -1.0], [9.3470372220951, 6.0]],
            [[4.857407101589613, -1.0], [5.506301637418128, 6.0]],
        ],
    ];
    for (k, walls) in layouts.iter().enumerate() {
        let mut segs = rect([0.0, 0.0], [10.0, 5.0], 0.0);
        segs.extend(walls.iter().zip(10..).map(|(w, src)| InputSegment::new(w[0], w[1], Some(src))));
        let plate = SpacePlate::build(&segs, opts(0.1, 0.001));
        let patches = plate.room_patches();
        let total: f64 = patches.iter().map(|p| p.area).sum();
        assert!((total - 50.0).abs() < 1e-5, "layout {k}: rooms cover {total} m² of a 50 m² outline");
        assert!(patches.iter().all(|p| p.simple), "layout {k}: a room is self-intersecting");
    }
}

#[test]
fn add_face_refuses_a_ring_pinched_at_one_point_14048() {
    // Two triangles meeting at (1, 1): every edge pair either misses or meets
    // at a shared endpoint, so the old screen called it simple.
    let mut plate = SpacePlate::build(&[], BuildOptions::default());
    let bowtie = [[0.0, 0.0], [1.0, 1.0], [2.0, 0.0], [2.0, 2.0], [1.0, 1.0], [0.0, 2.0]];
    assert_eq!(plate.add_face(&bowtie, None), Err(EditError::InvalidPolygon));
    // The same outline without the pinch, in either winding, is still a room.
    let square = [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];
    assert!(plate.add_face(&square, None).is_ok());
    let cw: Vec<Pt> = square.iter().rev().copied().collect();
    assert!(plate.add_face(&cw, None).is_ok());
    assert_eq!(plate.room_count(), 2);
}

#[test]
fn split_face_leaves_a_bridge_end_on_the_side_of_the_cut_14048() {
    // A 10 x 10 room holding a 2 x 2 island tied to the west wall by a wall
    // along y = 5. The ring room's boundary passes (0, 5) twice, once on each
    // side of that wall. A cut from (0, 5) must leave through the visit on its
    // own side; taking the last visit for both cuts got one of them wrong.
    let mut segs = rect([0.0, 0.0], [10.0, 10.0], 0.0);
    segs.extend(rect([4.0, 4.0], [6.0, 6.0], 0.0));
    segs.push(InputSegment::new([0.0, 5.0], [4.0, 5.0], Some(9)));
    let plate = SpacePlate::build(&segs, opts(0.1, 0.5));
    let ring = plate
        .rooms()
        .find(|&f| (plate.face_area(f) - 96.0).abs() < 1e-9)
        .expect("ring room around the island");
    let va = plate.find_vertex_near(0.0, 5.0, 1e-6).expect("bridge end");
    for corner in [[10.0, 0.0], [10.0, 10.0]] {
        let mut cut = plate.clone();
        let vb = cut.find_vertex_near(corner[0], corner[1], 1e-6).expect("corner");
        let patches = cut.split_face(ring, va, vb, None).expect("cut");
        let mut areas: Vec<f64> = patches.iter().map(|p| p.area).collect();
        areas.sort_by(f64::total_cmp);
        assert!(
            (areas[0] - 25.0).abs() < 1e-9 && (areas[1] - 71.0).abs() < 1e-9,
            "cut to {corner:?} split 96 into {areas:?}, not 25 + 71"
        );
    }
}

#[test]
fn an_inset_never_turns_a_narrow_room_inside_out_14048() {
    // 1.2 m walls round a 1 m wide room: insetting each side by 0.6 m crosses
    // the opposite one. Mirrored on one axis (1 x 3) the ring wound clockwise;
    // on both (1 x 1) it kept its winding with every edge reversed. Both
    // passed the old area/simplicity checks and came back as the net outline.
    for hi in [[1.0, 3.0], [1.0, 1.0]] {
        let plate = SpacePlate::build(&rect([0.0, 0.0], hi, 0.6), opts(0.1, 0.1));
        let f = only_room(&plate);
        let centre = plate.face_outline(f);
        assert_same_ring(&plate.net_outline(f, true), &centre, "net outline");
        // A negative factor insets the same way.
        assert_same_ring(&plate.gap_boundary(f, -1.0), &centre, "gap boundary");
    }
    // A room wider than its walls still insets.
    let plate = SpacePlate::build(&rect([0.0, 0.0], [4.0, 3.0], 0.1), opts(0.1, 0.5));
    let f = only_room(&plate);
    assert!((signed_area(&plate.net_outline(f, true)) - 3.8 * 2.8).abs() < 1e-9);
    assert!((signed_area(&plate.gap_boundary(f, -1.0)) - 3.8 * 2.8).abs() < 1e-9);
}

fn room<const N: usize>(pts: [Pt; N], half: [f64; N], snap: f64) -> SpacePlate {
    let segs: Vec<InputSegment> = (0..N)
        .map(|i| InputSegment::new(pts[i], pts[(i + 1) % N], Some(i as u32)).with_half_thickness(half[i]))
        .collect();
    SpacePlate::build(&segs, opts(snap, 0.5))
}

// #14211. Exercise each offset path separately so either regression is visible.
fn assert_inset_refused(plate: SpacePlate, gap: bool) {
    let f = only_room(&plate);
    let ring = if gap {
        plate.gap_boundary(f, -1.0)
    } else {
        plate.net_outline(f, true)
    };
    assert_same_ring(&ring, &plate.face_outline(f), if gap { "gap" } else { "net" });
}

fn notched_room() -> SpacePlate {
    // Every inset vertex is inside. Two horizontal edges cross the exterior notch.
    room(
        [[0., 0.], [10., 0.], [10., 6.], [6., 6.], [6., 3.], [4., 3.], [4., 6.], [0., 6.]],
        [4., 8., 5., 1., 1., 1., 2.5, 8.],
        0.01,
    )
}

fn passage(half: f64) -> SpacePlate {
    // At 0.25 m per side the half-metre passage collapses to a doubled segment.
    room(
        [
            [0., 0.], [3., 0.], [3., 1.25], [5., 1.25], [5., 0.], [8., 0.],
            [8., 3.], [5., 3.], [5., 1.75], [3., 1.75], [3., 3.], [0., 3.],
        ],
        [half; 12],
        0.01,
    )
}

fn inverted_split() -> SpacePlate {
    // The short piece still points east, but the whole south wall runs west.
    room(
        [[0., 0.], [0.125, 0.], [1., 0.], [1., 1.], [0., 1.]],
        [0.8125, 0.6875, 0.75, 0.75, 0.75],
        0.01,
    )
}

#[test]
fn net_edge_cannot_cross_a_notch_14211() {
    assert_inset_refused(notched_room(), false);
}

#[test]
fn gap_edge_cannot_cross_a_notch_14211() {
    assert_inset_refused(notched_room(), true);
}

#[test]
fn net_passage_cannot_collapse_to_a_bridge_14211() {
    assert_inset_refused(passage(0.25), false);
}

#[test]
fn gap_passage_cannot_collapse_to_a_bridge_14211() {
    assert_inset_refused(passage(0.25), true);
}

#[test]
fn net_split_cannot_hide_an_inversion_14211() {
    assert_inset_refused(inverted_split(), false);
}

#[test]
fn gap_split_cannot_hide_an_inversion_14211() {
    assert_inset_refused(inverted_split(), true);
}

#[test]
fn an_open_passage_and_an_authored_bridge_survive_an_inset_14211() {
    let plate = passage(0.24);
    let f = only_room(&plate);
    let expected = 2.0 * 2.52 * 2.52 + 2.48 * 0.02;
    for ring in [plate.net_outline(f, true), plate.gap_boundary(f, -1.0)] {
        assert!((signed_area(&ring) - expected).abs() < 1e-9, "{ring:?}");
    }

    // The tie to the island already traverses the same segment twice.
    let mut segs = rect([0., 0.], [8., 6.], 0.25);
    segs.extend(rect([3., 2.], [5., 4.], 0.0));
    segs.push(InputSegment::new([5., 3.], [8., 3.], Some(9)));
    let plate = SpacePlate::build(&segs, opts(0.01, 0.5));
    let f = plate.rooms().find(|&f| (plate.face_area(f) - 44.).abs() < 1e-9).unwrap();
    for ring in [plate.net_outline(f, true), plate.gap_boundary(f, -1.0)] {
        assert!((signed_area(&ring) - (7.5 * 5.5 - 4.)).abs() < 1e-9, "{ring:?}");
    }
}

#[test]
fn a_gap_inset_falls_back_when_a_narrow_arm_folds_over_14048() {
    let plate = room(
        [[0.0, 0.0], [8.0, 0.0], [8.0, 0.4], [4.0, 0.4], [4.0, 4.0], [0.0, 4.0]],
        [0.25; 6],
        0.01,
    );
    let f = only_room(&plate);
    assert_same_ring(&plate.gap_boundary(f, -1.0), &plate.face_outline(f), "folded arm");
}

#[test]
fn a_gap_inset_falls_back_when_a_chamfer_crosses_its_neighbours_14048() {
    let plate = room(
        [[0.0, 0.0], [9.9, 0.0], [10.0, 0.1], [10.0, 5.0], [0.0, 5.0]],
        [0.25; 5],
        0.01,
    );
    let f = only_room(&plate);
    assert_same_ring(&plate.gap_boundary(f, -1.0), &plate.face_outline(f), "crossed chamfer");
}

#[test]
fn an_inset_falls_back_when_a_simple_jog_leaves_the_room_14048() {
    // The miter at x = 0.08 - 0.52 lies outside even though the ring is simple.
    let plate = room(
        [[0.0, 0.0], [0.08, 0.0], [0.08, 0.06], [1.17, 0.06], [1.17, 3.7], [0.0, 3.7]],
        [0.43, 0.52, 0.05, 0.05, 0.79, 0.39],
        0.01,
    );
    let f = only_room(&plate);
    let centre = plate.face_outline(f);
    assert_same_ring(&plate.net_outline(f, true), &centre, "outside net corner");
    assert_same_ring(&plate.gap_boundary(f, -1.0), &centre, "outside gap corner");
}

#[test]
fn an_inset_can_stay_on_zero_or_infinite_thickness_walls_14048() {
    // East and north stay on the boundary. South and west must still inset.
    for half in [0.0, f64::INFINITY, f64::NEG_INFINITY] {
        let plate = room(
            [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]],
            [0.25, half, half, 0.5],
            0.1,
        );
        let f = only_room(&plate);
        for ring in [plate.net_outline(f, true), plate.gap_boundary(f, -1.0)] {
            assert!((signed_area(&ring) - 3.5 * 2.75).abs() < 1e-9, "{half}: {ring:?}");
            assert!(ring.contains(&[4.0, 3.0]));
        }
    }
}

/// A 10 x 5 room whose south wall is 0.5 m thick for x < 5 and 0.1 m beyond,
/// with a `jog` m step in its axis between the two.
fn stepped_room(jog: f64) -> SpacePlate {
    room(
        [[0.0, 0.0], [5.0, 0.0], [5.0, jog], [10.0, jog], [10.0, 5.0], [0.0, 5.0]],
        [0.25, 0.05, 0.05, 0.05, 0.05, 0.05],
        0.1,
    )
}

#[test]
fn an_inset_keeps_the_jog_between_walls_of_different_thickness_14048() {
    // The thick wall's face lands at y = 0.25 and the thin one's at y = 0.20,
    // so the short jog edge of the net ring runs back against its axis edge.
    // The ring is simple and keeps its winding: it is the net outline, not an
    // inverted one, and must not fall back to the centreline (49.25 m²).
    let plate = stepped_room(0.15);
    let f = only_room(&plate);
    let net = 9.9 * 4.75 - 4.9 * 0.05;
    assert!((signed_area(&plate.net_outline(f, true)) - net).abs() < 1e-9, "net outline");
    assert!((signed_area(&plate.gap_boundary(f, -1.0)) - net).abs() < 1e-9, "gap boundary");
    // Faces exactly flush: the jog edge has zero length, still no inversion.
    let plate = stepped_room(0.20);
    let f = only_room(&plate);
    assert!((signed_area(&plate.net_outline(f, true)) - 9.9 * 4.7).abs() < 1e-9, "flush net outline");
}

#[test]
fn a_wall_rect_plate_recovers_a_stepped_net_room_14048() {
    // The viewer path: `fromWallRects` then `netOutline(face, true)`. The
    // south wall is a 0.5 m wall standing 0.05 m proud of a 0.1 m one. The
    // lifted axis ring's jog sits at x = 4.75 and insets by its 0.25 m wall
    // to x = 4.5, so the net ring's jog runs back against its axis edge:
    // 10 x 5 less a 4.5 x 0.05 strip. This pins the existing 49.775 m²
    // approximation against the 52.23 m² axis fallback. The actual wall
    // faces step at x = 5.0, enclosing 49.75 m².
    let r = |x0: f64, y0: f64, x1: f64, y1: f64| [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let rects = [
        r(-0.1, -0.5, 0.0, 5.1),
        r(10.0, -0.1, 10.1, 5.1),
        r(-0.1, 5.0, 10.1, 5.1),
        r(-0.1, -0.45, 5.0, 0.05),
        r(5.0, -0.1, 10.1, 0.0),
    ];
    let plate = SpacePlate::build_from_wall_rects(&rects, opts(0.01, 0.5));
    let f = only_room(&plate);
    let net = signed_area(&plate.net_outline(f, true));
    assert!((net - (50.0 - 4.5 * 0.05)).abs() < 1e-6, "net outline {net} m²");
}

#[test]
fn find_vertex_near_finds_nothing_within_a_negative_tolerance_14048() {
    // Squaring the tolerance turned -1 into a 1 m search radius.
    let plate = SpacePlate::build(&rect([0.0, 0.0], [4.0, 3.0], 0.0), opts(0.1, 0.5));
    assert!(plate.find_vertex_near(0.1, 0.1, -1.0).is_none());
    assert!(plate.find_vertex_near(0.1, 0.1, f64::NAN).is_none());
    assert!(plate.find_vertex_near(0.1, 0.1, 1.0).is_some());
    assert!(plate.find_vertex_near(0.0, 0.0, 0.0).is_some());
}

#[test]
fn probe_wall_refuses_a_non_finite_lane_14048() {
    // A NaN lane gave NaN probe paths. Where they crossed no wall face they
    // read as "no room" on both sides, instead of refusing as the other
    // probes do; the refusal must not depend on the wall's triangles.
    let portal = SpacePortal { center: [0.0, 0.0, 0.5], across: [1.0, 0.0], width: 1.0, depth: 0.2, height: 1.0 };
    let slab = Mesh {
        positions: vec![-1.0, 0.1, 0.0, 1.0, 0.1, 0.0, 0.0, 0.1, 2.0, -1.0, -0.1, 0.0, 1.0, -0.1, 0.0, 0.0, -0.1, 2.0],
        indices: vec![0, 1, 2, 3, 5, 4],
        ..Mesh::default()
    };
    let rooms = SpaceIndex::new(Vec::new());
    for wall in [Mesh::default(), slab] {
        for lane in [f64::NAN, f64::INFINITY] {
            assert_eq!(portal.probe_wall([lane], &wall, 0, &rooms, &mut 10_000), Err(PortalRefusal::InvalidPortal));
        }
        assert!(portal.probe_wall([0.0], &wall, 0, &rooms, &mut 10_000).is_ok());
    }
}
