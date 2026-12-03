// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::parser::EntityScanner;
use ifc_lite_processing::door_topology::{analyze_door_topology, DoorStatus};

// Discussion #12430. FZK Haus's authored boundaries identify three interior
// doors and two exterior doors. Remove the boundaries before running inference.
#[test]
fn archicad_door_topology_without_authored_space_boundaries() {
    let Some(mut bytes) = ifc_lite_testkit::fixture_bytes("ara3d/AC20-FZK-Haus.ifc") else {
        return;
    };
    let mut scanner = EntityScanner::new(&bytes);
    let mut removed = Vec::new();
    while let Some((_, kind, start, end)) = scanner.next_entity() {
        if kind == "IFCRELSPACEBOUNDARY" {
            removed.push(start..end);
        }
    }
    assert_eq!(removed.len(), 81);
    for range in removed {
        bytes[range].fill(b' ');
    }

    let result = analyze_door_topology(&bytes, 1_000_000);
    assert!(result.unavailable_spaces.is_empty());
    let actual: Vec<_> = result
        .doors
        .iter()
        .map(|door| (door.door, door.status, door.spaces))
        .collect();
    assert_eq!(
        actual,
        [
            (17468, DoorStatus::Connected, Some([20909, 34191])),
            (19199, DoorStatus::Connected, Some([21283, 34191])),
            (19504, DoorStatus::Connected, Some([21640, 34191])),
            (27013, DoorStatus::Unresolved, None),
            (31079, DoorStatus::Unresolved, None),
        ]
    );
}

// Discussion #12430. Room proximity alone cannot establish a hosted passage.
#[test]
fn archicad_doors_without_void_relationships_do_not_connect_rooms() {
    let Some(mut bytes) = ifc_lite_testkit::fixture_bytes("ara3d/AC20-FZK-Haus.ifc") else {
        return;
    };
    let mut scanner = EntityScanner::new(&bytes);
    let mut removed = Vec::new();
    while let Some((_, kind, start, end)) = scanner.next_entity() {
        if kind == "IFCRELVOIDSELEMENT" {
            removed.push(start..end);
        }
    }
    assert!(!removed.is_empty());
    for range in removed {
        bytes[range].fill(b' ');
    }

    let result = analyze_door_topology(&bytes, 1_000_000);
    assert_eq!(result.doors.len(), 5);
    for door in result.doors {
        assert!(door.opening.is_some());
        assert!(door.host.is_none());
        assert!(door.spaces.is_none());
        assert_eq!(door.status, DoorStatus::MissingUniqueHost);
    }
}

// Discussion #12430. An authored extra room is evidence of a discrepancy;
// preserving it must not turn that doorway into a routing shortcut.
#[test]
fn routes_around_disputed_doors_and_preserves_parallel_edges() {
    use ifc_lite_processing::door_topology::{AuthoredBoundary, DoorEvidence, DoorTopology};
    use ifc_lite_processing::topology_route::TopologyRoute;

    let door = |id, a, b, authored: Option<u32>| DoorEvidence {
        door: id,
        opening: None,
        host: None,
        routing_eligible: authored.is_none(),
        authored_boundaries: authored
            .into_iter()
            .map(|space| AuthoredBoundary {
                relationship: 99,
                space,
            })
            .collect(),
        spaces: Some([a, b]),
        sides: Some([Some(a), Some(b)]),
        status: DoorStatus::Connected,
    };
    let graph = DoorTopology {
        spaces: vec![1, 2, 3, 4, 5],
        doors: vec![
            door(9, 1, 2, None),
            door(8, 1, 2, None),
            door(7, 2, 3, None),
            door(6, 1, 3, Some(4)),
        ],
        unavailable_spaces: vec![5],
    };
    assert_eq!(
        graph.route(1, 3),
        TopologyRoute::Found {
            spaces: vec![1, 2, 3],
            doors: vec![8, 7],
        }
    );
    assert_eq!(
        graph.route(3, 1),
        TopologyRoute::Found {
            spaces: vec![3, 2, 1],
            doors: vec![7, 8],
        }
    );
    assert_eq!(graph.route(1, 4), TopologyRoute::NoKnownRoute);
    assert_eq!(
        graph.route(1, 5),
        TopologyRoute::UnavailableSpace { space: 5 }
    );
    assert_eq!(graph.route(1, 6), TopologyRoute::UnknownSpace { space: 6 });
    assert_eq!(
        graph.route(1, 1),
        TopologyRoute::Found {
            spaces: vec![1],
            doors: vec![]
        }
    );
}

#[test]
fn archicad_topology_preserves_authored_evidence_and_finds_a_route() {
    use ifc_lite_processing::topology_route::TopologyRoute;
    let Some(bytes) = ifc_lite_testkit::fixture_bytes("ara3d/AC20-FZK-Haus.ifc") else {
        return;
    };
    let result = analyze_door_topology(&bytes, 1_000_000);
    let door = result.doors.iter().find(|door| door.door == 17468).unwrap();
    let authored: std::collections::BTreeSet<_> = door
        .authored_boundaries
        .iter()
        .map(|boundary| boundary.space)
        .collect();
    assert_eq!(authored, [20909, 34191].into_iter().collect());
    assert!(door.routing_eligible);
    assert_eq!(
        result.route(20909, 21283),
        TopologyRoute::Found {
            spaces: vec![20909, 34191, 21283],
            doors: vec![17468, 19199],
        }
    );
}
