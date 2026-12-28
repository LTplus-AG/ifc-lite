// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

const DEGREE: f64 = std::f64::consts::PI / 180.0;

/// Project #1 in metres and radians, #2 in `second` (a length and an angle unit).
fn file(second: &str, relations: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('p1',$,'A',$,$,$,$,$,#10);\n\
         #2=IFCPROJECT('p2',$,'B',$,$,$,$,$,#20);\n\
         #10=IFCUNITASSIGNMENT((#11,#12));\n\
         #11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #12=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
         #20=IFCUNITASSIGNMENT(({second}));\n\
         #21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
         #22=IFCCONVERSIONBASEDUNIT(#23,.PLANEANGLEUNIT.,'DEGREE',#24);\n\
         #23=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
         #24=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#12);\n\
         {relations}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// #100 / #200 are the sites, #101 / #201 the storeys below them.
const TREE: &str = "\
    #300=IFCRELAGGREGATES('r0',$,$,$,#1,(#100));\n\
    #301=IFCRELAGGREGATES('r1',$,$,$,#2,(#200));\n\
    #302=IFCRELAGGREGATES('r2',$,$,$,#100,(#101));\n\
    #303=IFCRELAGGREGATES('r3',$,$,$,#200,(#201));\n\
    #304=IFCRELCONTAINEDINSPATIALSTRUCTURE('r4',$,$,$,(#110,#111),#101);\n\
    #305=IFCRELCONTAINEDINSPATIALSTRUCTURE('r5',$,$,$,(#210),#201);\n\
    #306=IFCRELVOIDSELEMENT('r6',$,$,$,#210,#211);\n\
    #307=IFCRELFILLSELEMENT('r7',$,$,$,#211,#212);\n\
    #308=IFCRELNESTS('r8',$,$,$,#212,(#213));\n\
    #309=IFCRELDECLARES('r9',$,$,$,#2,(#220));";

fn resolve(file: &str) -> ProjectScopes {
    ProjectScopes::resolve(&mut EntityDecoder::new(file))
}

#[test]
fn every_relation_hands_the_project_and_its_units_down() {
    let scopes = resolve(&file("#21,#22", TREE));
    assert!(!scopes.is_uniform());
    for id in [1, 100, 101, 110, 111] {
        assert_eq!((scopes.project_of(id), scopes.class_of(id)), (Some(1), 0), "#{id}");
        assert_eq!(scopes.scales_of(id).length_unit_scale, 1.0, "#{id}");
        assert_eq!(scopes.scales_of(id).plane_angle_to_radians, 1.0, "#{id}");
    }
    for id in [2, 200, 201, 210, 211, 212, 213, 220] {
        assert_eq!((scopes.project_of(id), scopes.class_of(id)), (Some(2), 1), "#{id}");
        assert_eq!(scopes.scales_of(id).length_unit_scale, 0.001, "#{id}");
        assert!((scopes.scales_of(id).plane_angle_to_radians - DEGREE).abs() < f64::EPSILON, "#{id}");
    }
}

#[test]
fn an_angle_unit_alone_makes_another_class() {
    let scopes = resolve(&file("#11,#22", TREE));
    assert_eq!(scopes.classes().len(), 2);
    assert_eq!((scopes.class_of(110), scopes.class_of(210)), (0, 1));
}

/// The common case: no relation is read, and the first project speaks for all.
#[test]
fn projects_in_the_same_units_are_uniform() {
    let scopes = resolve(&file("#11,#12", TREE));
    assert!(scopes.is_uniform());
    assert_eq!((scopes.projects().len(), scopes.classes().len()), (2, 1));
    assert_eq!((scopes.project_of(210), scopes.class_of(210)), (None, 0));
    assert_eq!(scopes.scales_of(210).project_id, Some(1));
}

#[test]
fn an_entity_no_project_reaches_has_the_first_projects_units() {
    let scopes = resolve(&file("#21,#22", TREE));
    assert_eq!((scopes.project_of(999), scopes.class_of(999)), (None, 0));
    assert_eq!(scopes.scales_of(999).project_id, Some(1));
}

/// A cycle ends, an entity under both projects belongs to the first in the file
/// whatever the order of the relations, and one project stays itself below another.
#[test]
fn cycles_and_shared_entities_resolve_to_the_first_project() {
    let relations = "\
        #300=IFCRELAGGREGATES('r0',$,$,$,#2,(#200,#500));\n\
        #301=IFCRELAGGREGATES('r1',$,$,$,#200,(#201));\n\
        #302=IFCRELAGGREGATES('r2',$,$,$,#201,(#200));\n\
        #303=IFCRELAGGREGATES('r3',$,$,$,#1,(#500,#2));";
    let scopes = resolve(&file("#21,#22", relations));
    assert_eq!((scopes.project_of(200), scopes.project_of(201)), (Some(2), Some(2)));
    assert_eq!(scopes.project_of(500), Some(1));
    assert_eq!(scopes.project_of(2), Some(2));
}

#[test]
fn a_file_without_a_project_has_metres_and_radians() {
    let scopes = resolve("DATA;\n#1=IFCWALL('w',$,$,$,$,$,$,$,$);\nENDSEC;\n");
    assert!(scopes.is_uniform() && scopes.projects().is_empty());
    assert_eq!(scopes.scales_of(1), UnitScales::default());
}
