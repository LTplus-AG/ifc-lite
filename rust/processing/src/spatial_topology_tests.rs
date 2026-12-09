// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::spatial_wall::shared_wall;
use super::*;
use ifc_lite_geometry::space_volume::SpaceVolume;

fn block(low: [f32; 3], high: [f32; 3]) -> Mesh {
    let [x, y, z] = low;
    let [a, b, c] = high;
    Mesh {
        positions: vec![
            x, y, z, a, y, z, a, b, z, x, b, z, x, y, c, a, y, c, a, b, c, x, b, c,
        ],
        indices: vec![
            0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7,
            6, 3, 0, 4, 3, 4, 7,
        ],
        ..Mesh::default()
    }
}

#[test]
fn occupancy_distinguishes_room_samples_from_crossing_geometry() {
    let a = block([0., 0., 0.], [3., 2., 3.]);
    let b = block([0., 2.2, 0.], [3., 4., 3.]);
    let rooms = [
        (1, SpaceVolume::new(&a).unwrap()),
        (2, SpaceVolume::new(&b).unwrap()),
    ];
    let chair = block([1., 0.5, 0.1], [1.5, 1., 1.]);
    let rows = occupancy(10, &[chair], &SpaceIndex::new(rooms.to_vec()), &mut 10_000).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].element, 10);
    assert_eq!(rows[0].space, 1);
    assert_eq!((rows[0].samples_inside, rows[0].samples_tested), (12, 12));

    let crossing = block([1., 1.5, 0.1], [1.5, 2.7, 1.]);
    let rows = occupancy(20, &[crossing], &SpaceIndex::new(rooms.to_vec()), &mut 10_000).unwrap();
    assert_eq!(rows.iter().map(|row| row.space).collect::<Vec<_>>(), [1, 2]);
    assert_eq!(
        rows.iter().map(|row| (row.samples_inside, row.samples_tested)).collect::<Vec<_>>(),
        [(6, 12), (6, 12)]
    );
}

#[test]
fn shared_wall_requires_rooms_at_both_actual_faces() {
    let a = block([0., 0., 0.], [4., 2., 3.]);
    let b = block([0., 2.2, 0.], [4., 4., 3.]);
    let rooms = [
        (1, SpaceVolume::new(&a).unwrap()),
        (2, SpaceVolume::new(&b).unwrap()),
    ];
    let wall = block([0., 2., 0.], [4., 2.2, 3.]);
    let rows = shared_wall(10, std::slice::from_ref(&wall), &SpaceIndex::new(rooms.to_vec()), &mut 10_000).unwrap();
    assert_eq!(rows.iter().map(|row| row.spaces).collect::<Vec<_>>(), [[1, 2]]);
    assert!(shared_wall(10, &[wall], &SpaceIndex::new(rooms[..1].to_vec()), &mut 10_000)
        .unwrap()
        .is_empty());
}

// Discussion #12430. Straight flights still establish routes through their landings.
#[test]
fn sloping_flight_needs_distinct_landing_rooms_and_enables_vertical_routing() {
    let low = block([-2., 0., 0.], [0., 2., 2.]);
    let high = block([4., 0., 2.], [6., 2., 4.]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let flight = slope([0., 0.25, -0.2], [4., 1.75, 0.], 2.);
    for kind in [CirculationKind::Stair, CirculationKind::Ramp] {
        let result =
            circulation(20, kind, std::slice::from_ref(&flight), &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
        assert_eq!([result.lower_space, result.upper_space], [Some(1), Some(2)]);
        assert_eq!(result.kind, kind);
        let mut graph = SpatialTopology {
            doors: DoorTopology {
                spaces: vec![1, 2],
                doors: vec![],
                unavailable_spaces: vec![],
            },
            occupancy: vec![],
            shared_walls: vec![],
            circulation: vec![result],
            work_limit_reached: false,
        };
        for work_limit_reached in [false, true] {
            graph.work_limit_reached = work_limit_reached;
            assert_eq!(
                serde_json::to_value(graph.route(2, 1)).unwrap(),
                serde_json::json!({
                    "status": "found",
                    "spaces": [2, 1],
                    "connectors": [20],
                    "work_limit_reached": work_limit_reached,
                })
            );
        }
    }
    let result = circulation(
        20,
        CirculationKind::Ramp,
        &[flight],
        &SpaceIndex::new(rooms[..1].to_vec()),
        None,
        &mut 10_000,
    )
    .unwrap();
    assert_eq!([result.lower_space, result.upper_space], [Some(1), None]);
}

fn slope(low: [f32; 3], high: [f32; 3], rise: f32) -> Mesh {
    let mut mesh = block(low, high);
    for point in mesh.positions.chunks_exact_mut(3) {
        point[2] += rise * (point[0] - low[0]) / (high[0] - low[0]);
    }
    mesh
}

fn stair_endpoints(body: &[Mesh], first_room: Mesh, second_room: Mesh) -> [Option<u32>; 2] {
    let rooms = [
        (1, SpaceVolume::new(&first_room).unwrap()),
        (2, SpaceVolume::new(&second_room).unwrap()),
    ];
    let result = circulation(20, CirculationKind::Stair, body, &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
    [result.lower_space, result.upper_space]
}

// Discussion #12430. Parallel room-facing landings do not supply an intervening flight.
#[test]
fn detached_landings_in_one_stair_body_have_no_endpoints() {
    let low = block([-2., 0., 0.], [0., 2., 2.]);
    let high = block([4., 0., 2.], [6., 2., 4.]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let mut body = block([0., 0.25, -0.2], [1., 1.75, 0.]);
    let upper = block([3., 0.25, 1.8], [4., 1.75, 2.]);
    body.indices
        .extend(upper.indices.iter().map(|index| index + 8));
    body.positions.extend(upper.positions);

    let result = circulation(20, CirculationKind::Stair, &[body], &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
    assert_eq!([result.lower_space, result.upper_space], [None, None]);
}

// Discussion #12430. Touching in plan does not bridge a two-metre step.
#[test]
fn touching_landings_with_an_impassable_rise_have_no_run() {
    let body = [
        block([0., 0., -0.2], [2., 1., 0.]),
        block([2., 0., 1.8], [4., 1., 2.]),
    ];
    let low = block([-2., 0., 0.], [0., 1., 2.]);
    let high = block([4., 0., 2.], [6., 1., 4.]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// Discussion #12430. Long runs keep short bins, so one bin cannot hide a storey step.
#[test]
fn long_touching_slabs_with_a_storey_step_have_no_run() {
    let body = [
        block([0., 0., -0.2], [20., 1., 0.]),
        block([20., 0., 1.8], [40., 1., 2.]),
    ];
    let low = block([-2., 0., 0.], [0., 1., 2.]);
    let high = block([40., 0., 2.], [42., 1., 4.]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// #12540: 0.40 m fits inside the bin allowance but requires a rising
// surface. The vertical sides of these two flat slabs cannot supply one.
#[test]
fn flat_slabs_cannot_hide_a_large_step_at_a_bin_boundary_12540() {
    let body = [
        block([0., 0., -0.2], [2.1, 1., 0.]),
        block([2.1, 0., -0.2], [4.2, 1., 0.40]),
    ];
    let low = block([-2., 0., 0.], [0., 1., 2.]);
    let high = block([4.2, 0., 0.4], [6., 1., 2.4]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// #12540: the first bin's raised tread masks the dip just before the jump.
#[test]
fn a_drop_inside_one_bin_cannot_hide_the_next_rise_12540() {
    let body = [
        block([0., 0., -0.2], [0.875, 2., 0.1875]),
        block([0.875, 0., -0.2], [1., 2., 0.]),
        block([1., 0., 0.203125], [2., 2., 0.40625]),
    ];
    let low = block([-2., 0., 0.1875], [0., 2., 2.]);
    let high = block([2., 0., 0.40625], [4., 2., 2.5]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// #12540: an inclined underside stops below the upper walking surface.
#[test]
fn a_sloping_underside_does_not_connect_two_flat_treads_12540() {
    let mut upper = block([2.2, 0., -0.02], [2.38, 1., 0.4]);
    for index in [1, 2] {
        upper.positions[index * 3 + 2] = 0.16;
    }
    let body = [
        block([0., 0., -0.2], [2.2, 1., 0.]),
        upper,
        block([2.38, 0., 0.16], [4.2, 1., 0.4]),
    ];
    let low = block([-2., 0., 0.], [0., 1., 2.]);
    let high = block([4.2, 0., 0.4], [6., 1., 2.4]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// Discussion #12430. A run longer than the bin cap is refused rather than
// sampled with bins wide enough to pass a 0.6 m step.
#[test]
fn overlong_touching_slabs_with_a_step_have_no_run() {
    let body = [
        block([0., 0., -0.2], [100., 1., 0.]),
        block([100., 0., 0.4], [200., 1., 0.6]),
    ];
    let low = block([-2., 0., 0.], [0., 1., 2.]);
    let high = block([200., 0., 0.6], [202., 1., 2.6]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// Discussion #12430. The upper flight hides the lower one in the center section.
#[test]
fn stacked_switchback_has_no_run_from_the_turn_landing() {
    let body = [
        slope([0., 0., -0.2], [3., 1., 0.], 1.),
        block([3., 0., 0.8], [4., 1., 1.]),
        slope([0., 0., 1.8], [3., 1., 2.], -1.),
    ];
    let upper_room = block([-2., 0., 2.], [0., 1., 4.]);
    let turn_room = block([4., 0., 1.], [6., 1., 3.]);
    assert_eq!(stair_endpoints(&body, upper_room, turn_room), [None, None]);
}

// Discussion #12430. Independent solids can form one continuous stair run.
#[test]
fn touching_tread_boxes_allow_normal_risers() {
    // #12540: bins are wider than these treads and can rise twice without
    // either individual riser being too tall, as in the Duplex stair.
    let body: Vec<_> = (0..16)
        .map(|step| {
            let x = step as f32 * 0.25;
            let z = step as f32 * 0.18;
            block([x, 0., z - 0.2], [x + 0.25, 1., z])
        })
        .collect();
    let low = block([-2., 0., 0.], [0., 1., 2.]);
    let high = block([4., 0., 2.7], [6., 1., 4.7]);
    assert_eq!(stair_endpoints(&body, low, high), [Some(1), Some(2)]);
}

// #12540: a manufacturing seam can expose the lower stair base without
// making the actual riser as high as the distance from the base.
#[test]
fn a_narrow_seam_preserves_the_approaching_tread_height_12540() {
    let pieces = |upper| [
        block([0., 0., -0.2], [2., 1., -0.1]),
        block([0., 0., -0.1], [1., 1., 0.]),
        block([1.0005, 0., -0.1], [2., 1., upper]),
    ];
    for (upper, expected) in [(0.18, [Some(1), Some(2)]), (0.32, [None, None])] {
        let low = block([-2., 0., 0.], [0., 1., 2.]);
        let high = block([2., 0., upper], [4., 1., 2. + upper]);
        assert_eq!(stair_endpoints(&pieces(upper), low, high), expected);
    }
}

// #12540: an overlap hides the lower tread endpoint. Its elevation cannot
// turn the large jump from the actual walking surface into a normal riser.
#[test]
fn a_buried_seam_endpoint_does_not_hide_a_large_rise_12540() {
    let mut overlap = block([0.9994, 0., -0.1], [1., 1., 0.3]);
    for index in [5, 6] {
        overlap.positions[index * 3 + 2] = 0.01;
    }
    let body = [
        block([0., 0., -0.2], [0.9995, 1., 0.1875]),
        overlap,
        block([1., 0., 0.21], [2., 1., 0.40625]),
    ];
    let low = block([-2., 0., 0.1875], [0., 1., 2.]);
    let high = block([2., 0., 0.40625], [4., 1., 2.5]);
    assert_eq!(stair_endpoints(&body, low, high), [None, None]);
}

// Discussion #12430. Section slicing uses the work budget even without rooms to probe.
#[test]
fn stair_section_exhaustion_marks_product_evidence_partial() {
    let stair = slope([0., 0., -0.2], [4., 1., 0.], 2.);
    let triangles = stair.indices.len() / 3;
    let meshes = BTreeMap::from([(20, vec![stair])]);
    let products = BTreeMap::from([(20, ProductKind::Circulation(CirculationKind::Stair))]);
    let rooms = SpaceIndex::new(Vec::new());
    let run = |budget: &mut usize| analyze_products(
        products.clone(), &meshes, &rooms, None, Some(&[]), budget,
    );
    let generous = 1_000;
    let mut remaining = generous;
    let evidence = run(&mut remaining);
    assert!(!evidence.work_limit_reached);
    assert_eq!(evidence.circulation.len(), 1);
    let cost = generous - remaining;
    assert!(cost > 2 * triangles, "continuity work is also charged");

    for mut budget in [0, triangles, cost - 1] {
        let evidence = run(&mut budget);
        assert!(evidence.work_limit_reached);
        assert!(evidence.circulation.is_empty());
    }
    let mut budget = cost;
    let evidence = run(&mut budget);
    assert!(!evidence.work_limit_reached);
    assert_eq!(evidence.circulation.len(), 1);
    assert_eq!(budget, 0);
}

// Discussion #12430. Continuous material alone does not establish a rising run.
#[test]
fn a_body_that_rises_and_falls_has_no_endpoints() {
    let low = block([-2., 0., 0.], [0., 2., 2.]);
    let high = block([4., 0., 1.], [6., 2., 3.]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let body = [
        slope([0., 0.25, -0.2], [2., 1.75, 0.], 2.),
        slope([2., 0.25, 1.8], [4., 1.75, 2.], -1.),
    ];
    let result = circulation(20, CirculationKind::Ramp, &body, &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
    assert_eq!([result.lower_space, result.upper_space], [None, None]);
}

// Discussion #12430. The plan fit's long axis points across the ramp.
#[test]
fn wide_short_ramp_uses_the_axis_that_rises() {
    let low = block([-2., 0., 0.], [0., 4., 2.]);
    let high = block([2., 0., 0.2], [4., 4., 2.2]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let ramp = slope([0., 0., -0.1], [2., 4., 0.], 0.2);
    let result = circulation(20, CirculationKind::Ramp, &[ramp], &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
    assert_eq!([result.lower_space, result.upper_space], [Some(1), Some(2)]);
}

// Discussion #12430. A plan fit points toward the intermediate landing at one end.
#[test]
fn switchback_body_has_no_straight_run() {
    let upper_room = block([-2., 0., 2.], [0., 2.2, 4.]);
    let middle_room = block([4., 0., 1.], [6., 2.2, 3.]);
    let rooms = [
        (1, SpaceVolume::new(&upper_room).unwrap()),
        (2, SpaceVolume::new(&middle_room).unwrap()),
    ];
    let body = [
        slope([0., 0., -0.2], [3., 1., 0.], 1.),
        block([3., 0., 0.8], [4., 2.2, 1.]),
        slope([0., 1.2, 1.8], [3., 2.2, 2.], -1.),
    ];
    let result = circulation(20, CirculationKind::Stair, &body, &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
    assert_eq!([result.lower_space, result.upper_space], [None, None]);
}

// Discussion #12430. An unavailable space only withholds the stairs and ramps
// whose landings could reach it.
#[test]
fn unrelated_unavailable_space_keeps_a_vertical_link_12430() {
    let low = block([-2., 0., 0.], [0., 2., 2.]);
    let high = block([4., 0., 2.], [6., 2., 4.]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let flight = slope([0., 0.25, -0.2], [4., 1.75, 0.], 2.);
    let mut open_far = block([20., 20., 0.], [24., 24., 3.]);
    open_far.indices.truncate(30);
    let mut open_at_landing = block([4., 0., 2.], [6., 2., 4.]);
    open_at_landing.indices.truncate(30);
    let ends = |space: Option<Mesh>| {
        let mut meshes = BTreeMap::from([(20, vec![flight.clone()])]);
        if let Some(space) = space {
            meshes.insert(3, vec![space]);
        }
        let unavailable = unavailable_regions(&[3], &meshes);
        let evidence = analyze_products(
            BTreeMap::from([(20, ProductKind::Circulation(CirculationKind::Stair))]),
            &meshes,
            &SpaceIndex::new(rooms.to_vec()),
            None,
            unavailable.as_deref(),
            &mut 10_000,
        );
        let row = &evidence.circulation[0];
        [row.lower_space, row.upper_space]
    };
    assert_eq!(ends(Some(open_far)), [Some(1), Some(2)]);
    assert_eq!(ends(Some(open_at_landing)), [None, None]);
    assert_eq!(ends(None), [None, None]);

    let graph = SpatialTopology {
        doors: DoorTopology {
            spaces: vec![1, 2, 3],
            doors: vec![],
            unavailable_spaces: vec![3],
        },
        occupancy: vec![],
        shared_walls: vec![],
        circulation: vec![Circulation {
            element: 20,
            kind: CirculationKind::Stair,
            lower_space: Some(1),
            upper_space: Some(2),
        }],
        work_limit_reached: false,
    };
    assert_eq!(
        serde_json::to_value(graph.route(1, 2)).unwrap()["connectors"],
        serde_json::json!([20])
    );
}

// #12540. One 6 m wall separates two rooms on one side from a single room
// on the other. Each pair is evidence, found where the rooms face each other.
#[test]
fn a_wall_between_several_rooms_pairs_them_locally_12540() {
    let first = block([0., 0., 0.], [3., 2., 3.]);
    let second = block([3., 0., 0.], [6., 2., 3.]);
    let across = block([0., 2.2, 0.], [6., 4., 3.]);
    let rooms = [
        (1, SpaceVolume::new(&first).unwrap()),
        (2, SpaceVolume::new(&second).unwrap()),
        (3, SpaceVolume::new(&across).unwrap()),
    ];
    let wall = block([0., 2., 0.], [6., 2.2, 3.]);
    let rows = shared_wall(10, std::slice::from_ref(&wall), &SpaceIndex::new(rooms.to_vec()), &mut 100_000).unwrap();
    let pairs: Vec<_> = rows.iter().map(|row| (row.wall, row.spaces)).collect();
    assert_eq!(pairs, [(10, [1, 3]), (10, [2, 3])]);
}

// #12540. A 1.2 m wall with room A along the left two thirds of one face
// and room B along the right two thirds of the other. They face each other
// at one station only, so the three-lane majority still pairs them.
#[test]
fn a_short_wall_with_offset_rooms_still_pairs_them_12540() {
    let a = block([-0.6, -2., 0.], [0.2, 0., 3.]);
    let b = block([-0.2, 0.2, 0.], [0.6, 2.2, 3.]);
    let rooms = [(1, SpaceVolume::new(&a).unwrap()), (2, SpaceVolume::new(&b).unwrap())];
    let wall = block([-0.6, 0., 0.], [0.6, 0.2, 3.]);
    let rows = shared_wall(10, &[wall], &SpaceIndex::new(rooms.to_vec()), &mut 100_000).unwrap();
    assert_eq!(rows.iter().map(|row| row.spaces).collect::<Vec<_>>(), [[1, 2]]);
}

// #12540: the midpoint overlap falls between stations. The right-hand
// pair has station votes, while the first pair comes from the three lanes.
#[test]
fn a_station_pair_keeps_the_narrow_three_lane_pair_12540() {
    let a = block([-3., -2., 0.], [0.05, 0., 3.]);
    let b = block([-0.05, 0.2, 0.], [1.55, 2.2, 3.]);
    let c = block([1.6, -2., 0.], [3., 0., 3.]);
    let d = block([1.6, 0.2, 0.], [3., 2.2, 3.]);
    let volumes = [a, b, c, d];
    let rooms = SpaceIndex::new((1..).zip(volumes.iter().map(|mesh| SpaceVolume::new(mesh).unwrap())).collect());
    let wall = block([-3., 0., 0.], [3., 0.2, 3.]);
    let rows = shared_wall(10, &[wall], &rooms, &mut 100_000).unwrap();
    assert_eq!(rows.iter().map(|row| row.spaces).collect::<Vec<_>>(), [[1, 2], [3, 4]]);
}

/// A 3 m tall prism over a plan outline whose caps are the convex quads
/// `quads` (indices into `outline`, counter-clockwise).
fn prism(outline: &[[f32; 2]], quads: &[[u32; 4]]) -> Mesh {
    let n = outline.len() as u32;
    let mut positions = Vec::new();
    for z in [0., 3.] {
        positions.extend(outline.iter().flat_map(|&[x, y]| [x, y, z]));
    }
    let mut indices = Vec::new();
    for &[a, b, c, d] in quads {
        indices.extend([a, c, b, a, d, c]);
        indices.extend([a + n, b + n, c + n, a + n, c + n, d + n]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        indices.extend([i, j, j + n, i, j + n, i + n]);
    }
    Mesh { positions, indices, ..Mesh::default() }
}

// #12540: thick ends set the fitted faces far beyond the thin middle.
#[test]
fn stations_use_the_wall_face_at_the_probe_12540() {
    let outline = [
        [-3., -0.4], [-1.5, -0.4], [-1.5, -0.125], [1.5, -0.125],
        [1.5, -0.4], [3., -0.4], [3., -0.125], [3., 0.125],
        [3., 0.4], [1.5, 0.4], [1.5, 0.125], [-1.5, 0.125],
        [-1.5, 0.4], [-3., 0.4], [-3., 0.125], [-3., -0.125],
    ];
    // Split at both shoulders so the wall is watertight at each change of width.
    let quads = [[0, 1, 2, 15], [15, 2, 11, 14], [14, 11, 12, 13], [2, 3, 10, 11],
        [4, 5, 6, 3], [3, 6, 7, 10], [10, 7, 8, 9]];
    let wall = prism(&outline, &quads);
    assert!(SpaceVolume::new(&wall).is_some(), "the stepped wall is closed");
    let a = block([-1., -2., 0.], [1., -0.4, 3.]);
    let b = block([-1., 0.4, 0.], [1., 2., 3.]);
    let rooms = SpaceIndex::new(vec![(1, SpaceVolume::new(&a).unwrap()), (2, SpaceVolume::new(&b).unwrap())]);
    assert!(shared_wall(10, &[wall], &rooms, &mut 100_000).unwrap().is_empty());
}

// #12540. A chevron wall fills a quarter of its fitted box. Its legs cross
// the fitted centreline, but the fitted faces lie far from the real ones, so
// probes from them pair rooms the wall does not separate.
#[test]
fn a_chevron_wall_pairs_no_rooms_12540() {
    let outline = [[0., 0.], [3., 1.3], [6., 0.], [6., 0.4], [3., 1.7], [0., 0.4]];
    let wall = prism(&outline, &[[0, 1, 4, 5], [1, 2, 3, 4]]);
    assert!(SpaceVolume::new(&wall).is_some(), "the chevron is closed");
    let a = block([0., -2., 0.], [6., -0.01, 3.]);
    let b = block([0., 1.72, 0.], [6., 3.7, 3.]);
    let rooms = [(1, SpaceVolume::new(&a).unwrap()), (2, SpaceVolume::new(&b).unwrap())];
    let rows = shared_wall(10, &[wall], &SpaceIndex::new(rooms.to_vec()), &mut 1_000_000).unwrap();
    assert!(rows.is_empty(), "{:?}", rows.iter().map(|row| row.spaces).collect::<Vec<_>>());
}

// #12540. A straight 2 m by 2 m ramp has no door-shaped footprint; the
// rising section alone decides its run axis.
#[test]
fn a_near_square_ramp_connects_its_landings_12540() {
    let low = block([-2., 0., 0.], [0., 2., 2.]);
    let high = block([2., 0., 0.3], [4., 2., 2.3]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let ramp = slope([0., 0., -0.2], [2., 2., 0.], 0.3);
    let result = circulation(20, CirculationKind::Ramp, &[ramp], &SpaceIndex::new(rooms.to_vec()), None, &mut 10_000).unwrap();
    assert_eq!([result.lower_space, result.upper_space], [Some(1), Some(2)]);
}
