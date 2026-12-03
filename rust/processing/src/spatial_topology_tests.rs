// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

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
    let rows = occupancy(10, &[chair], &rooms, &mut 10_000).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].element, 10);
    assert_eq!(rows[0].space, 1);
    assert_eq!(rows[0].samples_inside, rows[0].samples_tested);

    let crossing = block([1., 1.5, 0.1], [1.5, 2.7, 1.]);
    let rows = occupancy(20, &[crossing], &rooms, &mut 10_000).unwrap();
    assert_eq!(rows.iter().map(|row| row.space).collect::<Vec<_>>(), [1, 2]);
    assert!(rows
        .iter()
        .all(|row| row.samples_inside < row.samples_tested));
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
    let row = shared_wall(10, std::slice::from_ref(&wall), &rooms, &mut 10_000)
        .unwrap()
        .unwrap();
    assert_eq!(row.spaces, [1, 2]);
    assert!(shared_wall(10, &[wall], &rooms[..1], &mut 10_000)
        .unwrap()
        .is_none());
}

#[test]
fn sloping_flight_needs_distinct_landing_rooms_and_enables_vertical_routing() {
    let low = block([-2., 0., 0.], [0., 2., 2.]);
    let high = block([4., 0., 2.], [6., 2., 4.]);
    let rooms = [
        (1, SpaceVolume::new(&low).unwrap()),
        (2, SpaceVolume::new(&high).unwrap()),
    ];
    let mut flight = block([0., 0.25, -0.2], [4., 1.75, 0.]);
    for point in flight.positions.chunks_exact_mut(3) {
        point[2] += point[0] / 2.;
    }
    for kind in [CirculationKind::Stair, CirculationKind::Ramp] {
        let result =
            circulation(20, kind, std::slice::from_ref(&flight), &rooms, &mut 10_000).unwrap();
        assert_eq!([result.lower_space, result.upper_space], [Some(1), Some(2)]);
        assert_eq!(result.kind, kind);
        let graph = SpatialTopology {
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
        assert!(
            matches!(graph.route(2, 1), SpatialRoute::Found { spaces, connectors, .. }
            if spaces == [2, 1] && connectors == [20])
        );
    }
    let result = circulation(
        20,
        CirculationKind::Ramp,
        &[flight],
        &rooms[..1],
        &mut 10_000,
    )
    .unwrap();
    assert_eq!([result.lower_space, result.upper_space], [Some(1), None]);
}
