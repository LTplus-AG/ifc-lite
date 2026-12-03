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
