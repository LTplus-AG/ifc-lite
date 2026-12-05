// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::parser::EntityScanner;
use ifc_lite_processing::door_topology::{analyze_door_topology, DoorStatus};
use ifc_lite_processing::topology_route::TopologyRoute;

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
    let mut graph = DoorTopology {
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
            work_limit_reached: false,
        }
    );
    assert_eq!(
        graph.route(3, 1),
        TopologyRoute::Found {
            spaces: vec![3, 2, 1],
            doors: vec![7, 8],
            work_limit_reached: false,
        }
    );
    assert_eq!(
        graph.route(1, 4),
        TopologyRoute::NoKnownRoute { work_limit_reached: false }
    );
    assert_eq!(
        graph.route(1, 5),
        TopologyRoute::UnavailableSpace { space: 5 }
    );
    assert_eq!(graph.route(1, 6), TopologyRoute::UnknownSpace { space: 6 });
    assert_eq!(
        graph.route(1, 1),
        TopologyRoute::Found {
            spaces: vec![1],
            doors: vec![],
            work_limit_reached: false,
        }
    );
    // Analysis ran out of budget on a door that could have provided a shortcut.
    let mut unknown = door(10, 1, 3, None);
    unknown.status = DoorStatus::WorkLimit;
    unknown.spaces = None;
    unknown.sides = None;
    unknown.routing_eligible = false;
    graph.doors.push(unknown);
    assert_eq!(
        serde_json::to_value(graph.route(1, 3)).unwrap(),
        serde_json::json!({
            "status": "found", "spaces": [1, 2, 3], "doors": [8, 7],
            "work_limit_reached": true
        })
    );
}

#[test]
fn archicad_topology_preserves_authored_evidence_and_finds_a_route() {
    let Some(bytes) = ifc_lite_testkit::fixture_bytes("ara3d/AC20-FZK-Haus.ifc") else {
        return;
    };
    let result = analyze_door_topology(&bytes, 1_000_000);
    let connected: Vec<_> = result.doors.iter()
        .filter(|door| door.status == DoorStatus::Connected)
        .map(|door| door.door)
        .collect();
    assert_eq!(connected, [17468, 19199, 19504]);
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
            work_limit_reached: false,
        }
    );
}

// Discussion #12430. The host runs from y=0 to y=0.2, with a room at each face.
const TWO_ROOMS: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Door topology regression'),'2;1');
FILE_NAME('door.ifc','2026-12-03T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#4,$,.MODEL_VIEW.,$);
#6=IFCDIRECTION((0.,0.,1.));

#10=IFCCARTESIANPOINT((0.,0.1));
#11=IFCAXIS2PLACEMENT2D(#10,$);
#12=IFCRECTANGLEPROFILEDEF(.AREA.,$,#11,4.,0.2);
#13=IFCEXTRUDEDAREASOLID(#12,#2,#6,3.);
#14=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCWALL('0000000000000000000001',$,'Wall',$,$,#3,#15,$,.NOTDEFINED.);

#20=IFCCARTESIANPOINT((0.,0.100));
#21=IFCAXIS2PLACEMENT2D(#20,$);
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,1.,0.200);
#23=IFCEXTRUDEDAREASOLID(#22,#2,#6,2.);
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#26=IFCOPENINGELEMENT('0000000000000000000002',$,'Opening',$,$,#3,#25,$,.OPENING.);
#27=IFCDOOR('0000000000000000000003',$,'Door',$,$,#3,$,$,2.,1.,.DOOR.,.NOTDEFINED.,$);
#28=IFCRELFILLSELEMENT('0000000000000000000004',$,$,$,#26,#27);
#29=IFCRELVOIDSELEMENT('0000000000000000000005',$,$,$,#16,#26);

#30=IFCCARTESIANPOINT((0.,-1.));
#31=IFCAXIS2PLACEMENT2D(#30,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,$,#31,4.,2.);
#33=IFCEXTRUDEDAREASOLID(#32,#2,#6,3.);
#34=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#36=IFCSPACE('0000000000000000000006',$,'A',$,$,#3,#35,$,.ELEMENT.,.INTERNAL.,$);

#40=IFCCARTESIANPOINT((0.,1.2));
#41=IFCAXIS2PLACEMENT2D(#40,$);
#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#41,4.,2.);
#43=IFCEXTRUDEDAREASOLID(#42,#2,#6,3.);
#44=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#43));
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#46=IFCSPACE('0000000000000000000007',$,'B',$,$,#3,#45,$,.ELEMENT.,.INTERNAL.,$);
ENDSEC;
END-ISO-10303-21;";

#[test]
fn through_opening_routes_but_an_unmarked_blind_recess_does_not_12430() {
    let through = analyze_door_topology(TWO_ROOMS.as_bytes(), 100_000);
    assert_eq!(through.doors[0].status, DoorStatus::Connected);
    assert_eq!(
        through.route(36, 46),
        TopologyRoute::Found {
            spaces: vec![36, 46],
            doors: vec![27],
            work_limit_reached: false,
        }
    );

    let blind = TWO_ROOMS.replace("(0.,0.100)", "(0.,0.085)").replace("1.,0.200", "1.,0.170");
    let graph = analyze_door_topology(blind.as_bytes(), 100_000);
    assert_eq!(graph.doors[0].status, DoorStatus::BlockedAperture);
    assert!(!graph.doors[0].routing_eligible);
    assert_eq!(graph.route(36, 46), TopologyRoute::NoKnownRoute { work_limit_reached: false });
}

#[test]
fn a_mid_height_slot_does_not_clear_the_full_aperture_12430() {
    // The narrow jamb slots establish the overall opening width and height.
    // Only the central horizontal slot spans the three probe lanes.
    let model = TWO_ROOMS.replace(
        "#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));",
        "#50=IFCCARTESIANPOINT((0.,0.,0.95));
#51=IFCAXIS2PLACEMENT3D(#50,$,$);
#52=IFCEXTRUDEDAREASOLID(#22,#51,#6,0.1);
#53=IFCCARTESIANPOINT((-0.46,0.1));
#54=IFCAXIS2PLACEMENT2D(#53,$);
#55=IFCRECTANGLEPROFILEDEF(.AREA.,$,#54,0.04,0.2);
#56=IFCEXTRUDEDAREASOLID(#55,#2,#6,2.);
#57=IFCCARTESIANPOINT((0.46,0.1));
#58=IFCAXIS2PLACEMENT2D(#57,$);
#59=IFCRECTANGLEPROFILEDEF(.AREA.,$,#58,0.04,0.2);
#60=IFCEXTRUDEDAREASOLID(#59,#2,#6,2.);
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#52,#56,#60));",
    );
    let graph = analyze_door_topology(model.as_bytes(), 100_000);
    assert_eq!(graph.doors[0].status, DoorStatus::BlockedAperture);
    assert!(!graph.doors[0].routing_eligible);
}

#[test]
fn deep_cutter_probes_the_host_face_without_jumping_a_partition_12430() {
    let deep = TWO_ROOMS.replace("1.,0.200", "1.2,0.800");
    let through = analyze_door_topology(deep.as_bytes(), 100_000);
    assert_eq!(through.doors[0].spaces, Some([36, 46]));
    assert!(through.doors[0].routing_eligible);

    let beyond_partition = deep.replace("(0.,1.2)", "(0.,1.45)").replace(
        "ENDSEC;\nEND-ISO",
        "#50=IFCCARTESIANPOINT((0.,0.385));
#51=IFCAXIS2PLACEMENT2D(#50,$);
#52=IFCRECTANGLEPROFILEDEF(.AREA.,$,#51,4.,0.13);
#53=IFCEXTRUDEDAREASOLID(#52,#2,#6,3.);
#54=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#56=IFCWALL('0000000000000000000008',$,'Separate partition',$,$,#3,#55,$,.NOTDEFINED.);
ENDSEC;
END-ISO",
    );
    let graph = analyze_door_topology(beyond_partition.as_bytes(), 100_000);
    assert_eq!(graph.doors[0].status, DoorStatus::Unresolved);
    assert_eq!(graph.doors[0].sides, Some([Some(36), None]));
    assert!(!graph.doors[0].routing_eligible);
}

#[test]
fn a_cutter_centered_on_the_near_host_face_still_connects_12430() {
    let model = TWO_ROOMS.replace("(0.,0.100)", "(0.,0.)").replace("1.,0.200", "1.,0.400");
    let graph = analyze_door_topology(model.as_bytes(), 100_000);
    assert_eq!(graph.doors[0].spaces, Some([36, 46]));
    assert!(graph.doors[0].routing_eligible);
}

#[test]
fn non_spatial_and_dangling_boundaries_do_not_veto_routes_12430() {
    let model = TWO_ROOMS.replace(
        "ENDSEC;\nEND-ISO",
        "#50=IFCRELSPACEBOUNDARY('0000000000000000000008',$,$,$,#16,#27,$,.PHYSICAL.,.INTERNAL.);
#51=IFCRELSPACEBOUNDARY('0000000000000000000009',$,$,$,#999,#27,$,.PHYSICAL.,.INTERNAL.);
ENDSEC;
END-ISO",
    );
    let graph = analyze_door_topology(model.as_bytes(), 100_000);
    assert_eq!(graph.doors[0].spaces, Some([36, 46]));
    assert!(graph.doors[0].authored_boundaries.is_empty());
    assert!(graph.doors[0].routing_eligible);
}

#[test]
fn authored_recess_is_blocked_even_with_through_geometry_12430() {
    let ifc4 = TWO_ROOMS.replace(".OPENING.", ".RECESS.");
    let ifc2x3 = TWO_ROOMS
        .replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))")
        .replace("'Opening',$,$,#3,#25,$,.OPENING.", "'Opening',$,'Recess',#3,#25,$")
        .replace(",$,.NOTDEFINED.);", ",$);")
        .replace("2.,1.,.DOOR.,.NOTDEFINED.,$", "2.,1.");
    for model in [ifc4, ifc2x3] {
        let graph = analyze_door_topology(model.as_bytes(), 100_000);
        assert_eq!(graph.doors[0].status, DoorStatus::BlockedAperture);
    }
}

#[test]
fn external_authored_boundary_vetoes_inferred_pair_without_adding_a_node_12430() {
    let model = TWO_ROOMS.replace(
        "ENDSEC;\nEND-ISO",
        "#50=IFCEXTERNALSPATIALELEMENT('0000000000000000000008',$,'Outside',$,$,#3,$,$,.EXTERNAL.);
#51=IFCRELSPACEBOUNDARY('0000000000000000000009',$,$,$,#50,#27,$,.PHYSICAL.,.EXTERNAL.);
ENDSEC;
END-ISO",
    );
    let graph = analyze_door_topology(model.as_bytes(), 100_000);
    let door = &graph.doors[0];
    assert_eq!(door.status, DoorStatus::Connected);
    assert_eq!(door.spaces, Some([36, 46]));
    assert_eq!(door.authored_boundaries.len(), 1);
    assert_eq!(door.authored_boundaries[0].space, 50);
    assert!(!door.routing_eligible);
    assert_eq!(graph.spaces, [36, 46]);
    assert_eq!(graph.route(36, 50), TopologyRoute::UnknownSpace { space: 50 });
    assert_eq!(graph.route(36, 46), TopologyRoute::NoKnownRoute { work_limit_reached: false });
}

#[test]
fn missing_host_mesh_cannot_establish_clearance_12430() {
    let model = TWO_ROOMS.replace("'Wall',$,$,#3,#15", "'Wall',$,$,#3,$");
    let graph = analyze_door_topology(model.as_bytes(), 100_000);
    assert_eq!(graph.doors[0].host, Some(16));
    assert_eq!(graph.doors[0].status, DoorStatus::UnavailableHostGeometry);
    assert!(!graph.doors[0].routing_eligible);
}

#[test]
fn missing_route_reports_when_host_checks_exhaust_the_triangle_budget_12430() {
    let graph = analyze_door_topology(TWO_ROOMS.as_bytes(), 0);
    assert_eq!(graph.doors[0].status, DoorStatus::WorkLimit);
    let route = graph.route(36, 46);
    assert_eq!(route, TopologyRoute::NoKnownRoute { work_limit_reached: true });
    assert_eq!(
        serde_json::to_value(route).unwrap(),
        serde_json::json!({ "status": "no_known_route", "work_limit_reached": true })
    );
}

#[test]
fn spatial_route_reports_a_door_that_reached_the_work_limit_12430() {
    let graph = ifc_lite_processing::spatial_topology::analyze_spatial_topology(TWO_ROOMS.as_bytes(), 0);
    assert_eq!(graph.doors.doors[0].status, DoorStatus::WorkLimit);
    assert!(graph.work_limit_reached);
    assert_eq!(
        serde_json::to_value(graph.route(36, 46)).unwrap(),
        serde_json::json!({ "status": "no_known_route", "work_limit_reached": true })
    );
}
