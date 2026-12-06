// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12540: usable door apertures that the fit or the host clearance check
//! refused. Each model is a 4 m wall (y = 0..0.2) between room A (#A) and
//! room B (#B), with one door in one opening.

use ifc_lite_processing::door_topology::{analyze_door_topology, DoorStatus};
use ifc_lite_processing::spatial_topology::analyze_spatial_topology;

/// A box as `[x_min, x_max, y_min, y_max, z_min, z_max]`.
type Cuboid = [f64; 6];

const HOST: Cuboid = [-2.0, 2.0, 0.0, 0.2, 0.0, 3.0];
const ROOM_A: Cuboid = [-2.0, 2.0, -2.0, 0.0, 0.0, 3.0];
const ROOM_B: Cuboid = [-2.0, 2.0, 0.2, 2.2, 0.0, 3.0];

struct Step(Vec<String>);

impl Step {
    fn add(&mut self, record: String) -> usize {
        self.0.push(record);
        self.0.len() + 100
    }

    fn extrusion(&mut self, [x0, x1, y0, y1, z0, z1]: Cuboid) -> usize {
        let base = self.add(format!("IFCCARTESIANPOINT(({:.4},{:.4},{z0:.4}))", (x0 + x1) / 2.0, (y0 + y1) / 2.0));
        let place = self.add(format!("IFCAXIS2PLACEMENT3D(#{base},$,$)"));
        let profile = self.add(format!(
            "IFCRECTANGLEPROFILEDEF(.AREA.,$,#2,{:.4},{:.4})",
            x1 - x0,
            y1 - y0
        ));
        self.add(format!("IFCEXTRUDEDAREASOLID(#{profile},#{place},#3,{:.4})", z1 - z0))
    }

    fn ring(&mut self, corners: [[f64; 2]; 4]) -> usize {
        let mut points: Vec<_> = corners.into_iter().map(|[x, y]| {
            self.add(format!("IFCCARTESIANPOINT(({x:.4},{y:.4}))"))
        }).collect();
        points.push(points[0]);
        let refs = points.iter().map(|id| format!("#{id}")).collect::<Vec<_>>();
        self.add(format!("IFCPOLYLINE(({}))", refs.join(",")))
    }

    fn shape(&mut self, kind: &str, items: &[usize]) -> usize {
        let items: Vec<_> = items.iter().map(|id| format!("#{id}")).collect();
        let rep = self.add(format!("IFCSHAPEREPRESENTATION(#5,'Body','{kind}',({}))", items.join(",")));
        self.add(format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep}))"))
    }

    fn boxes(&mut self, boxes: &[Cuboid]) -> usize {
        let items: Vec<_> = boxes.iter().map(|&cuboid| self.extrusion(cuboid)).collect();
        self.shape("SweptSolid", &items)
    }

    fn faces(&mut self, points: &[[f64; 3]], triangles: &[[usize; 3]]) -> usize {
        let points: Vec<_> = points.iter().map(|[x, y, z]| format!("({x:.4},{y:.4},{z:.4})")).collect();
        let triangles: Vec<_> = triangles
            .iter()
            .map(|[a, b, c]| format!("({},{},{})", a + 1, b + 1, c + 1))
            .collect();
        let list = self.add(format!("IFCCARTESIANPOINTLIST3D(({}),$)", points.join(",")));
        let set = self.add(format!("IFCTRIANGULATEDFACESET(#{list},$,.T.,({}),$)", triangles.join(",")));
        self.shape("Tessellation", &[set])
    }

    fn product(&mut self, record: &str, shape: usize) -> usize {
        let guid = format!("{:022}", self.0.len());
        self.add(record.replace("GUID", &guid).replace("SHAPE", &format!("#{shape}")))
    }

    /// Returns the STEP text and the door, room A and room B ids.
    fn door_between_rooms(mut self, opening_shape: usize) -> (String, [usize; 3]) {
        let wall_shape = self.boxes(&[HOST]);
        let wall = self.product("IFCWALL('GUID',$,'Wall',$,$,#4,SHAPE,$,.NOTDEFINED.)", wall_shape);
        let opening = self.product("IFCOPENINGELEMENT('GUID',$,'Opening',$,$,#4,SHAPE,$,.OPENING.)", opening_shape);
        let door = self.add("IFCDOOR('0000000000000000000door',$,'Door',$,$,#4,$,$,2.,1.,.DOOR.,.NOTDEFINED.,$)".into());
        self.add(format!("IFCRELFILLSELEMENT('0000000000000000000fil',$,$,$,#{opening},#{door})"));
        self.add(format!("IFCRELVOIDSELEMENT('0000000000000000000voi',$,$,$,#{wall},#{opening})"));
        let shape = self.boxes(&[ROOM_A]);
        let a = self.product("IFCSPACE('GUID',$,'A',$,$,#4,SHAPE,$,.ELEMENT.,.INTERNAL.,$)", shape);
        let shape = self.boxes(&[ROOM_B]);
        let b = self.product("IFCSPACE('GUID',$,'B',$,$,#4,SHAPE,$,.ELEMENT.,.INTERNAL.,$)", shape);
        let records: String = self
            .0
            .iter()
            .enumerate()
            .map(|(index, record)| format!("#{}={record};\n", index + 101))
            .collect();
        let step = format!(
            "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Door aperture regression'),'2;1');
FILE_NAME('door.ifc','2026-12-04T00:00:00',(''),(''),'','','');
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
        (step, [door, a, b])
    }
}

fn analyze(opening: impl FnOnce(&mut Step) -> usize) -> (DoorStatus, Option<[u32; 2]>, [u32; 2]) {
    let mut step = Step(Vec::new());
    let shape = opening(&mut step);
    let (model, [door, a, b]) = step.door_between_rooms(shape);
    let graph = analyze_door_topology(model.as_bytes(), 1_000_000);
    let door = graph.doors.iter().find(|row| row.door as usize == door).unwrap();
    (door.status, door.spaces, [a as u32, b as u32])
}

#[test]
fn the_plain_box_opening_still_connects_12540() {
    let (status, spaces, rooms) = analyze(|step| step.boxes(&[[-0.5, 0.5, -0.05, 0.25, 0.0, 2.0]]));
    assert_eq!((status, spaces), (DoorStatus::Connected, Some(rooms)));
}

/// A tessellated 1 m by 0.3 m cutter whose +x reveal face is split into 200
/// strips. Weighting every vertex equally put the major axis through the wall.
#[test]
fn a_finely_subdivided_reveal_does_not_swap_width_and_depth_12540() {
    const STRIPS: usize = 200;
    let (x0, x1, y0, y1, height) = (-0.5, 0.5, -0.05, 0.25, 2.0);
    let mut points = vec![[x0, y0, 0.0], [x0, y1, 0.0], [x0, y1, height], [x0, y0, height]];
    for k in 0..=STRIPS {
        let z = height * k as f64 / STRIPS as f64;
        points.extend([[x1, y0, z], [x1, y1, z]]);
    }
    let near = |k: usize| 4 + 2 * k;
    let far = |k: usize| 5 + 2 * k;
    let mut triangles = vec![[0, 3, 2], [0, 2, 1]];
    triangles.extend([[3, near(STRIPS), far(STRIPS)], [3, far(STRIPS), 2]]);
    triangles.extend([[0, 1, far(0)], [0, far(0), near(0)]]);
    triangles.push([0, near(STRIPS), 3]);
    triangles.push([1, 2, far(STRIPS)]);
    for k in 0..STRIPS {
        triangles.extend([[near(k), far(k), far(k + 1)], [near(k), far(k + 1), near(k + 1)]]);
        triangles.push([0, near(k), near(k + 1)]);
        triangles.push([1, far(k + 1), far(k)]);
    }
    let (status, spaces, rooms) = analyze(|step| step.faces(&points, &triangles));
    assert_eq!((status, spaces), (DoorStatus::Connected, Some(rooms)));
}

/// The cutter's centre (y = 0.3) lies beyond both host faces.
#[test]
fn a_cutter_centred_outside_the_host_still_connects_12540() {
    let (status, spaces, rooms) = analyze(|step| step.boxes(&[[-0.5, 0.5, -0.05, 0.65, 0.0, 2.0]]));
    assert_eq!((status, spaces), (DoorStatus::Connected, Some(rooms)));
}

/// A 1.5 m opening rebated on one side to a 1.125 m throat. The rebate edge
/// sits exactly on the old +0.25 probe lane.
#[test]
fn a_one_sided_rebate_keeps_a_usable_clear_width_12540() {
    let (status, spaces, rooms) = analyze(|step| {
        step.boxes(&[
            [-0.75, 0.75, -0.05, 0.1, 0.0, 2.0],
            [-0.75, 0.375, 0.05, 0.25, 0.0, 2.0],
        ])
    });
    assert_eq!((status, spaces), (DoorStatus::Connected, Some(rooms)));
}

/// The same opening narrowed to a third of its width is still refused.
#[test]
fn a_throat_a_third_of_the_opening_stays_blocked_12540() {
    let (status, spaces, _) = analyze(|step| {
        step.boxes(&[
            [-0.75, 0.75, -0.05, 0.1, 0.0, 2.0],
            [-0.75, -0.25, 0.05, 0.25, 0.0, 2.0],
        ])
    });
    assert_eq!((status, spaces), (DoorStatus::BlockedAperture, None));
}

/// A cutter centred outside the host that stops 50 mm short of the far face
/// leaves a blind recess. Its bottom bounds the aperture and blocks it.
#[test]
fn a_blind_recess_cut_from_outside_stays_blocked_12540() {
    let (status, spaces, _) = analyze(|step| step.boxes(&[[-0.5, 0.5, -0.45, 0.15, 0.0, 2.0]]));
    assert_eq!((status, spaces), (DoorStatus::BlockedAperture, None));
}


// The thin, distant outer ring skips cap triangulation. The mesher still emits
// the exterior inner ring at the door, where it must stop the room probe.
#[test]
fn an_exterior_inner_ring_cannot_be_culled_as_a_distant_wall_12691() {
    let (status, _, _) = analyze(|step| {
        let outer = step.ring([[25., 0.], [125., 0.], [125., 0.005], [25., 0.005]]);
        let inner = step.ring([[-0.75, 0.20], [-0.75, 0.23], [0.75, 0.23], [0.75, 0.20]]);
        let profile = step.add(format!("IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#{outer},(#{inner}))"));
        let solid = step.add(format!("IFCEXTRUDEDAREASOLID(#{profile},#7,#3,3.)"));
        let shape = step.shape("SweptSolid", &[solid]);
        step.product("IFCWALL('GUID',$,'Wall',$,$,#4,SHAPE,$,.PARTITIONING.)", shape);
        step.boxes(&[[-0.5, 0.5, -0.05, 0.25, 0.0, 2.0]])
    });
    assert_eq!(status, DoorStatus::Unresolved);
}

// A refused metre scale prevents meshing. The IDs and authored association
// still provide evidence about the door and rooms.
#[test]
fn a_refused_length_unit_keeps_topology_evidence_12691() {
    let mut step = Step(Vec::new());
    let shape = step.boxes(&[[-0.5, 0.5, -0.05, 0.25, 0.0, 2.0]]);
    let (model, [door, a, b]) = step.door_between_rooms(shape);
    let model = model.replace(
        "ENDSEC;
END-ISO-10303-21;",
        &format!(
            "#9901=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
             #9902=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
             #9903=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E400),#9901);
             #9904=IFCCONVERSIONBASEDUNIT(#9902,.LENGTHUNIT.,'LINK',#9903);
             #9905=IFCUNITASSIGNMENT((#9904));
             #9906=IFCPROJECT('000000000000000000proj',$,'Project',$,$,$,$,(#8),#9905);
             #9907=IFCRELSPACEBOUNDARY('000000000000000000bndr',$,$,$,#{a},#{door},$,.PHYSICAL.,.INTERNAL.);
             ENDSEC;
END-ISO-10303-21;"
        ),
    );
    let bytes = model.as_bytes();
    for graph in [
        analyze_door_topology(bytes, 1_000_000),
        analyze_spatial_topology(bytes, 1_000_000).doors,
    ] {
        assert_eq!(graph.spaces, [a as u32, b as u32]);
        assert_eq!(graph.unavailable_spaces, graph.spaces);
        assert_eq!(graph.doors.len(), 1);
        let row = &graph.doors[0];
        assert_eq!(row.door, door as u32);
        assert_eq!(row.status, DoorStatus::UnusableOpening);
        assert_eq!(row.authored_boundaries.len(), 1);
        assert_eq!(row.authored_boundaries[0].space, a as u32);
    }
}

// In a millimetre model, a separator placed via ObjectPlacement 500 mm along
// the host and flush with its face must stay in metres (0.5 m, not 500 m) so
// nearby-wall culling retains it and the door probe stops at the partition.
#[test]
fn a_millimetre_placed_separator_within_reach_is_not_culled_12691() {
    let model = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Millimetre separator placement regression'),'2;1');
FILE_NAME('mm_door.ifc','2026-12-06T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#7=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#6,$,.MODEL_VIEW.,$);
#8=IFCPROJECT('000000000000000000proj',$,'Project',$,$,$,$,(#6),#2);
#9=IFCCARTESIANPOINT((0.,0.));
#10=IFCAXIS2PLACEMENT2D(#9,$);
#11=IFCDIRECTION((0.,0.,1.));
#20=IFCCARTESIANPOINT((0.,100.,0.));
#21=IFCAXIS2PLACEMENT3D(#20,$,$);
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,4000.,200.);
#23=IFCEXTRUDEDAREASOLID(#22,#21,#11,3000.);
#24=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#26=IFCWALL('000000000000000000host',$,'Host',$,$,#5,#25,$,.NOTDEFINED.);
#30=IFCCARTESIANPOINT((0.,100.,0.));
#31=IFCAXIS2PLACEMENT3D(#30,$,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,1000.,300.);
#33=IFCEXTRUDEDAREASOLID(#32,#31,#11,2000.);
#34=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#36=IFCOPENINGELEMENT('000000000000000000open',$,'Opening',$,$,#5,#35,$,.OPENING.);
#37=IFCDOOR('000000000000000000door',$,'Door',$,$,#5,$,$,2000.,1000.,.DOOR.,.NOTDEFINED.,$);
#38=IFCRELFILLSELEMENT('0000000000000000000fil',$,$,$,#36,#37);
#39=IFCRELVOIDSELEMENT('0000000000000000000voi',$,$,$,#26,#36);
#40=IFCCARTESIANPOINT((0.,-1000.,0.));
#41=IFCAXIS2PLACEMENT3D(#40,$,$);
#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,4000.,2000.);
#43=IFCEXTRUDEDAREASOLID(#42,#41,#11,3000.);
#44=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#43));
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#46=IFCSPACE('00000000000000000roomA',$,'A',$,$,#5,#45,$,.ELEMENT.,.INTERNAL.,$);
#50=IFCCARTESIANPOINT((0.,1230.,0.));
#51=IFCAXIS2PLACEMENT3D(#50,$,$);
#52=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,4000.,2000.);
#53=IFCEXTRUDEDAREASOLID(#52,#51,#11,3000.);
#54=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#56=IFCSPACE('00000000000000000roomB',$,'B',$,$,#5,#55,$,.ELEMENT.,.INTERNAL.,$);
#60=IFCCARTESIANPOINT((500.,215.,0.));
#61=IFCAXIS2PLACEMENT3D(#60,$,$);
#62=IFCLOCALPLACEMENT($,#61);
#63=IFCRECTANGLEPROFILEDEF(.AREA.,$,#10,4000.,30.);
#64=IFCEXTRUDEDAREASOLID(#63,#4,#11,3000.);
#65=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#64));
#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#65));
#67=IFCWALL('000000000000000000part',$,'Partition',$,$,#62,#66,$,.PARTITIONING.);
ENDSEC;
END-ISO-10303-21;";
    let graph = analyze_door_topology(model.as_bytes(), 1_000_000);
    assert_eq!(graph.doors.len(), 1);
    assert_eq!(graph.doors[0].status, DoorStatus::Unresolved);
    assert_eq!(graph.doors[0].sides, Some([Some(46), None]));
}
