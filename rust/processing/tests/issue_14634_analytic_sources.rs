// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: extrusion and swept-disk sources of a file whose projects differ in
//! their length or angle unit.

#[path = "support/mixed_unit_projects.rs"]
mod mixed;

use std::collections::HashSet;

use ifc_lite_processing::{extract_extrusion_definitions, extract_swept_disk_definitions};
use mixed::{close, conversion, degrees, plain, project_id, two_projects, wall, wall_place, with_unit, MILLI, NEAR, ORDERS};

#[test]
fn extrusion_sources_carry_the_scale_of_their_own_project() {
    for units in ORDERS {
        let ifc = plain(units);
        let ids = HashSet::from([wall(0), wall(1)]);
        let view = extract_extrusion_definitions(ifc.as_bytes(), Some(&ids));
        assert!(view.diagnostics.is_empty(), "{:?}", view.diagnostics);
        for (project, unit) in units.iter().enumerate() {
            let instance = &view.instances[&wall(project)][0];
            let scale = 1.0 / unit.per_metre;
            assert_eq!(instance.source.length_unit_scale_bits, format!("{:016x}", scale.to_bits()));
            let (east, _) = wall_place(NEAR, project, 0);
            let matrix = instance.world_from_source.expect("a world matrix");
            assert!(close(matrix[0], scale) && close(matrix[12], east), "{units:?} project {project}: {matrix:?}");
        }
    }
}

/// Two millimetre projects, radians in the first and degrees in the second, with a
/// rod in each. Both rods have the one representation of the first project, with
/// `solid` in it, so that they name the same source.
fn shared_solid(solid: &str) -> String {
    let ifc = two_projects([MILLI, MILLI], |_, p, _| {
        let id = |k: u32| p + 60 + k;
        let body = project_id(0) + 60;
        let shared = if p == project_id(0) {
            format!("{solid}#{body}=IFCSHAPEREPRESENTATION(#{},'Body','AdvancedSweptSolid',(#90));\n", p + 3)
        } else {
            String::new()
        };
        format!(
            "{shared}#{0}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));\n#{1}=IFCMEMBER('{1:022}',$,'Rod',$,$,#{place},#{0},$,$);\n\
             #{2}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{2:022}',$,$,$,(#{1}),#{storey});\n",
            id(1), id(2), id(3), place = p + 103, storey = p + 5,
        )
    });
    let p = project_id(1);
    with_unit(&ifc, 1, &format!("#{}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n{}", p + 1, degrees(p + 30)))
        .replace(&format!("#{}=IFCUNITASSIGNMENT((#{}));", p + 2, p + 1), &format!("#{}=IFCUNITASSIGNMENT((#{},#{}));", p + 2, p + 1, p + 30))
}

/// A quarter circle of 500 mm in degrees, and another arc in radians.
fn arc(placement: &str) -> String {
    format!(
        "#91=IFCCIRCLE({placement},500.);\n\
         #92=IFCTRIMMEDCURVE(#91,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);\n"
    )
}

/// The key of a source names its length unit but not its angle unit, so a
/// product that reads the shared solid otherwise must not point to it.
#[test]
fn a_solid_shared_across_angle_units_is_not_the_source_of_both() {
    let rods = [project_id(0) + 62, project_id(1) + 62];
    let only = HashSet::from(rods);
    let disk = shared_solid(&format!("{}#90=IFCSWEPTDISKSOLID(#92,20.,$,$,$);\n", arc("#5")));
    let view = extract_swept_disk_definitions(disk.as_bytes(), Some(&only));
    assert!(view.instances[&rods[0]][0].world_from_source.is_some());
    assert!(view.instances[&rods[1]][0].world_from_source.is_none(), "the arc of the radian project");

    // The arc and its chord: closed in degrees only.
    let half = "#93=IFCCARTESIANPOINT((0.,500.));\n#94=IFCCARTESIANPOINT((500.,0.));\n#95=IFCPOLYLINE((#93,#94));\n\
        #96=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#92);\n#97=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#95);\n\
        #98=IFCCOMPOSITECURVE((#96,#97),.F.);\n#99=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#98);\n\
        #90=IFCEXTRUDEDAREASOLID(#99,#5,#6,3000.);\n";
    let view = extract_extrusion_definitions(shared_solid(&format!("{}{half}", arc("#8"))).as_bytes(), Some(&only));
    assert!(view.instances[&rods[1]][0].world_from_source.is_none(), "the profile of the radian project");
}

/// The counter-case: a shared solid without an angle keeps its one source.
#[test]
fn a_solid_that_reads_the_same_in_both_angle_units_stays_shared() {
    let rods = [project_id(0) + 62, project_id(1) + 62];
    let only = HashSet::from(rods);
    let block = "#91=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8,200.,300.);\n#90=IFCEXTRUDEDAREASOLID(#91,#5,#6,3000.);\n";
    let view = extract_extrusion_definitions(shared_solid(block).as_bytes(), Some(&only));
    assert_eq!(view.sources.len(), 1);
    assert!(rods.iter().all(|rod| view.instances[rod][0].world_from_source.is_some()));
    let rod = "#91=IFCCARTESIANPOINT((0.,0.,900.));\n#92=IFCPOLYLINE((#4,#91));\n#90=IFCSWEPTDISKSOLID(#92,20.,$,$,$);\n";
    let view = extract_swept_disk_definitions(shared_solid(rod).as_bytes(), Some(&only));
    assert_eq!(view.sources.len(), 1);
    assert!(rods.iter().all(|rod| view.instances[rod][0].world_from_source.is_some()));
}

/// The project whose length unit cannot be read loses its products, wherever it stands in the file.
#[test]
fn a_project_without_a_readable_length_unit_has_no_extrusion_sources() {
    for broken in 0..2 {
        let p = project_id(broken);
        let zero = conversion(p + 1, "LENGTHUNIT", "SPAN", "(1,0,0,0,0,0,0)", "IFCLENGTHMEASURE(0.)", ".METRE.");
        let ifc = with_unit(&plain([MILLI, MILLI]), broken, &zero);
        let view = extract_extrusion_definitions(ifc.as_bytes(), Some(&HashSet::from([wall(0), wall(1)])));
        assert!(!view.instances.contains_key(&wall(broken)), "project {broken}: {:?}", view.diagnostics);
        assert!(!view.diagnostics.is_empty(), "project {broken}");
        let matrix = view.instances[&wall(1 - broken)][0].world_from_source.expect("the readable project");
        assert!(close(matrix[0], 0.001), "project {broken}: {matrix:?}");
    }
}
