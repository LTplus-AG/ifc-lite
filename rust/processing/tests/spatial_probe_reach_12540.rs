// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12540: probes sample 50 mm past a face. A separate partition thinner
//! than that, flush against the face, must stop the probe from reaching the
//! room on its far side. Each case has a control with the same 30 mm gap and
//! no partition, which still connects.

use ifc_lite_processing::door_topology::DoorStatus;
use ifc_lite_processing::spatial_topology::{analyze_spatial_topology, SpatialTopology};

/// A box as `[x_min, x_max, y_min, y_max, z_min, z_max]`.
type Cuboid = [f64; 6];

#[derive(Default)]
struct Step(Vec<String>);

impl Step {
    fn add(&mut self, record: String) -> usize {
        self.0.push(record);
        self.0.len() + 100
    }

    fn body(&mut self, item: usize, kind: &str) -> usize {
        let rep = self.add(format!("IFCSHAPEREPRESENTATION(#5,'Body','{kind}',(#{item}))"));
        self.add(format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep}))"))
    }

    fn cuboid(&mut self, [x0, x1, y0, y1, z0, z1]: Cuboid) -> usize {
        let base = self.add(format!("IFCCARTESIANPOINT(({:.4},{:.4},{z0:.4}))", (x0 + x1) / 2.0, (y0 + y1) / 2.0));
        let place = self.add(format!("IFCAXIS2PLACEMENT3D(#{base},$,$)"));
        let profile = self.add(format!("IFCRECTANGLEPROFILEDEF(.AREA.,$,#2,{:.4},{:.4})", x1 - x0, y1 - y0));
        let solid = self.add(format!("IFCEXTRUDEDAREASOLID(#{profile},#{place},#3,{:.4})", z1 - z0));
        self.body(solid, "SweptSolid")
    }

    /// A plan outline extruded from z = 0 by `height`.
    fn prism(&mut self, outline: &[[f64; 2]], height: f64) -> usize {
        let mut points: Vec<_> = outline.iter().map(|[x, y]| self.add(format!("IFCCARTESIANPOINT(({x:.4},{y:.4}))"))).collect();
        points.push(points[0]);
        let points: Vec<_> = points.iter().map(|point| format!("#{point}")).collect();
        let line = self.add(format!("IFCPOLYLINE(({}))", points.join(",")));
        let profile = self.add(format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{line})"));
        let solid = self.add(format!("IFCEXTRUDEDAREASOLID(#{profile},#7,#3,{height:.4})"));
        self.body(solid, "SweptSolid")
    }

    /// A slab from `x0` to `x1` whose top rises linearly by `rise`.
    fn slope(&mut self, [x0, x1, y0, y1, z0, z1]: Cuboid, rise: f64) -> usize {
        let corners: Vec<_> = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
            .into_iter()
            .map(|(x, y, z)| format!("({x:.4},{y:.4},{:.4})", z + rise * (x - x0) / (x1 - x0)))
            .collect();
        let list = self.add(format!("IFCCARTESIANPOINTLIST3D(({}),$)", corners.join(",")));
        let set = self.add(format!(
            "IFCTRIANGULATEDFACESET(#{list},$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(4,8,7),(4,7,3),(1,5,8),(1,8,4),(2,3,7),(2,7,6)),$)"
        ));
        self.body(set, "Tessellation")
    }

    fn product(&mut self, record: &str, shape: usize) -> u32 {
        let guid = format!("{:022}", self.0.len());
        self.add(record.replace("GUID", &guid).replace("SHAPE", &format!("#{shape}"))) as u32
    }

    fn space(&mut self, cuboid: Cuboid) -> u32 {
        let shape = self.cuboid(cuboid);
        self.product("IFCSPACE('GUID',$,'Room',$,$,#4,SHAPE,$,.ELEMENT.,.INTERNAL.,$)", shape)
    }

    fn wall(&mut self, cuboid: Cuboid) -> u32 {
        let shape = self.cuboid(cuboid);
        self.product(WALL, shape)
    }

    fn analyze(self) -> SpatialTopology {
        let records: String = self.0.iter().enumerate().map(|(i, record)| format!("#{}={record};\n", i + 101)).collect();
        let step = format!(
            "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Probe reach regression'),'2;1');
FILE_NAME('reach.ifc','2026-12-04T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCAXIS2PLACEMENT2D(#1,$);
#3=IFCDIRECTION((0.,0.,1.));
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#4=IFCLOCALPLACEMENT($,#7);
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);
#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#8,$,.MODEL_VIEW.,$);
{records}ENDSEC;
END-ISO-10303-21;"
        );
        analyze_spatial_topology(step.as_bytes(), 1_000_000)
    }
}

const FINISH_WALL: &str = "IFCWALL('GUID',$,'Wall',$,'Lining',#4,SHAPE,$,.USERDEFINED.)";
const WALL: &str = "IFCWALL('GUID',$,'Wall',$,$,#4,SHAPE,$,.NOTDEFINED.)";
const LINING: &str = "IFCCOVERING('GUID',$,'Lining',$,$,#4,SHAPE,$,.CLADDING.)";

const CURTAIN_PANEL: &str = "IFCPLATE('GUID',$,'Panel',$,$,#4,SHAPE,$,.CURTAIN_PANEL.)";

struct DoorAndWall {
    status: DoorStatus,
    sides: Option<[Option<u32>; 2]>,
    /// Shared-wall pairs reported for the host.
    pairs: Vec<[u32; 2]>,
    rooms: [u32; 2],
}

/// Host wall y = 0..0.2 with a door, room A before it, room B from y = 0.23.
/// `flush` is the record of an element filling the 30 mm gap, if any.
fn door_and_wall(flush: Option<&str>) -> DoorAndWall {
    door_and_wall_with_type(flush, false)
}

fn door_and_wall_with_type(flush: Option<&str>, partition_type: bool) -> DoorAndWall {
    let mut step = Step::default();
    let host = step.wall([-2.0, 2.0, 0.0, 0.2, 0.0, 3.0]);
    let shape = step.cuboid([-0.5, 0.5, -0.05, 0.25, 0.0, 2.0]);
    let opening = step.product("IFCOPENINGELEMENT('GUID',$,'Opening',$,$,#4,SHAPE,$,.OPENING.)", shape);
    let door = step.add("IFCDOOR('0000000000000000000door',$,'Door',$,$,#4,$,$,2.,1.,.DOOR.,.NOTDEFINED.,$)".into()) as u32;
    step.add(format!("IFCRELFILLSELEMENT('0000000000000000000fil',$,$,$,#{opening},#{door})"));
    step.add(format!("IFCRELVOIDSELEMENT('0000000000000000000voi',$,$,$,#{host},#{opening})"));
    let a = step.space([-2.0, 2.0, -2.0, 0.0, 0.0, 3.0]);
    let b = step.space([-2.0, 2.0, 0.23, 2.23, 0.0, 3.0]);
    if let Some(record) = flush {
        let shape = step.cuboid([-2.0, 2.0, 0.2, 0.23, 0.0, 3.0]);
        let element = step.product(record, shape);
        if partition_type {
            let type_id = step.add("IFCWALLTYPE('000000000000000000type',$,'Partition',$,$,$,$,$,$,.PARTITIONING.)".into());
            step.add(format!("IFCRELDEFINESBYTYPE('000000000000000000relt',$,$,$,(#{element}),#{type_id})"));
        }
        if record == CURTAIN_PANEL {
            let parent = step.add("IFCCURTAINWALL('000000000000000curtain',$,'Partition',$,$,#4,$,$,.NOTDEFINED.)".into());
            step.add(format!("IFCRELAGGREGATES('00000000000000000agg',$,$,$,#{parent},(#{element}))"));
        }
    }
    let graph = step.analyze();
    let row = graph.doors.doors.iter().find(|row| row.door == door).unwrap();
    let pairs = graph.shared_walls.iter().filter(|row| row.wall == host).map(|row| row.spaces).collect();
    DoorAndWall { status: row.status, sides: row.sides, pairs, rooms: [a, b] }
}

#[test]
fn a_thin_partition_flush_against_a_door_host_stops_the_probe_12540() {
    let open = door_and_wall(None);
    let [a, b] = open.rooms;
    assert_eq!((open.status, open.sides), (DoorStatus::Connected, Some([Some(a), Some(b)])));
    let parted = door_and_wall(Some(WALL));
    assert_eq!((parted.status, parted.sides), (DoorStatus::Unresolved, Some([Some(a), None])));
}

#[test]
fn a_bodyless_curtain_wall_stops_probes_with_its_panels_12540() {
    let result = door_and_wall(Some(CURTAIN_PANEL));
    assert_eq!(result.status, DoorStatus::Unresolved);
    assert!(result.pairs.is_empty());
}

/// A lining has the same geometry as the partition but belongs to the room
/// behind it, so it stops neither the door nor the shared-wall probe.
#[test]
fn a_lining_flush_against_the_host_does_not_stop_the_probe_12540() {
    let lined = door_and_wall(Some(LINING));
    let [a, b] = lined.rooms;
    assert_eq!((lined.status, lined.sides), (DoorStatus::Connected, Some([Some(a), Some(b)])));
    assert_eq!(lined.pairs, [lined.rooms]);
}

#[test]
fn a_thin_partition_flush_against_a_shared_wall_stops_the_probe_12540() {
    let open = door_and_wall(None);
    assert_eq!(open.pairs, [open.rooms]);
    assert_eq!(door_and_wall(Some(WALL)).pairs, Vec::<[u32; 2]>::new());
}

// #12690: identical thin wall geometry, with different IFC classifications.
#[test]
fn only_a_wall_declared_as_a_lining_is_transparent_to_room_probes_12690() {
    let lined = door_and_wall(Some(FINISH_WALL));
    let [a, b] = lined.rooms;
    assert_eq!((lined.status, lined.sides), (DoorStatus::Connected, Some([Some(a), Some(b)])));
    assert_eq!(lined.pairs, [lined.rooms]);

    let partition = "IFCWALL('GUID',$,'Wall',$,'Lining',#4,SHAPE,$,.PARTITIONING.)";
    let parted = door_and_wall(Some(partition));
    assert_eq!((parted.status, parted.sides), (DoorStatus::Unresolved, Some([Some(a), None])));
    assert!(parted.pairs.is_empty());
}

#[test]
fn a_partition_type_keeps_a_finish_named_wall_opaque_12690() {
    let result = door_and_wall_with_type(Some(FINISH_WALL), true);
    assert_eq!(result.status, DoorStatus::Unresolved);
    assert!(result.pairs.is_empty());
}

/// A 0.2 m wall with a 0.1 m pilaster on the B side, so its fitted face
/// lies 0.1 m past its real face along most of its length.
fn pilaster_wall(partition: bool) -> (Vec<[u32; 2]>, [u32; 2]) {
    let mut step = Step::default();
    let outline = [[-2.0, 0.0], [2.0, 0.0], [2.0, 0.2], [0.1, 0.2], [0.1, 0.3], [-0.1, 0.3], [-0.1, 0.2], [-2.0, 0.2]];
    let shape = step.prism(&outline, 3.0);
    let wall = step.product(WALL, shape);
    let a = step.space([-2.0, 2.0, -2.0, 0.0, 0.0, 3.0]);
    let b = step.space([-2.0, 2.0, 0.23, 2.23, 0.0, 3.0]);
    if partition {
        step.wall([-2.0, -0.1, 0.2, 0.23, 0.0, 3.0]);
        step.wall([0.1, 2.0, 0.2, 0.23, 0.0, 3.0]);
    }
    let graph = step.analyze();
    (graph.shared_walls.iter().filter(|row| row.wall == wall).map(|row| row.spaces).collect(), [a, b])
}

#[test]
fn a_thin_partition_flush_with_a_face_inside_the_fitted_one_stops_the_probe_12540() {
    let (pairs, rooms) = pilaster_wall(false);
    assert_eq!(pairs, [rooms]);
    assert_eq!(pilaster_wall(true).0, Vec::<[u32; 2]>::new());
}

/// Sheathing plates flush on both faces of a wall, with the rooms beyond
/// them, do not stop its probes: plates are mostly parts of the probing
/// element.
#[test]
fn sheathing_plates_do_not_stop_the_probe_12540() {
    let mut step = Step::default();
    let wall = step.wall([-2.0, 2.0, 0.0, 0.2, 0.0, 3.0]);
    for [y0, y1] in [[-0.015, 0.0], [0.2, 0.215]] {
        let shape = step.cuboid([-2.0, 2.0, y0, y1, 0.0, 3.0]);
        step.product("IFCPLATE('GUID',$,'Sheathing',$,$,#4,SHAPE,$,.SHEET.)", shape);
    }
    let a = step.space([-2.0, 2.0, -2.0, -0.015, 0.0, 3.0]);
    let b = step.space([-2.0, 2.0, 0.215, 2.215, 0.0, 3.0]);
    let graph = step.analyze();
    let pairs: Vec<_> = graph.shared_walls.iter().filter(|row| row.wall == wall).map(|row| row.spaces).collect();
    assert_eq!(pairs, [[a, b]]);
}

/// A ramp rising 2 m over x = 0..4 between a low and a high room. The high
/// room begins 30 mm past the top end.
fn ramp(partition: Option<&str>) -> ([Option<u32>; 2], [u32; 2]) {
    let mut step = Step::default();
    let low = step.space([-2.0, 0.0, 0.0, 2.0, 0.0, 2.0]);
    let high = step.space([4.03, 6.0, 0.0, 2.0, 2.0, 4.0]);
    let shape = step.slope([0.0, 4.0, 0.25, 1.75, -0.2, 0.0], 2.0);
    let ramp = step.product("IFCRAMPFLIGHT('GUID',$,'Ramp',$,$,#4,SHAPE,$,.STRAIGHT.)", shape);
    if let Some(record) = partition {
        let shape = step.cuboid([4.0, 4.03, -1.0, 3.0, 0.0, 5.0]);
        step.product(record, shape);
    }
    let graph = step.analyze();
    let row = graph.circulation.iter().find(|row| row.element == ramp).unwrap();
    ([row.lower_space, row.upper_space], [low, high])
}

#[test]
fn a_thin_partition_flush_against_a_ramp_end_stops_the_probe_12540() {
    let (ends, [low, high]) = ramp(None);
    assert_eq!(ends, [Some(low), Some(high)]);
    let (ends, [low, _]) = ramp(Some(WALL));
    assert_eq!(ends, [Some(low), None]);
}

#[test]
fn a_finish_wall_still_stops_a_landing_probe_12690() {
    let (ends, [low, _]) = ramp(Some(FINISH_WALL));
    assert_eq!(ends, [Some(low), None]);
}
