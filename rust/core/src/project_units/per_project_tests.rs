// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::ProjectUnitMap;
use crate::{build_entity_index, find_project_ids, EntityDecoder, UnitScales};

const MM: &str = "#92=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";
const M: &str = "#92=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);";

/// Project #1 in metres with site #3, project #2 with the unit `#92` and site
/// #4; `rest` ties the elements to them.
fn file(second_unit: &str, rest: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('p1',$,'One',$,$,$,$,$,#80);\n\
         #2=IFCPROJECT('p2',$,'Two',$,$,$,$,$,#90);\n\
         #80=IFCUNITASSIGNMENT((#82));\n#82=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #90=IFCUNITASSIGNMENT((#92));\n{second_unit}\n\
         #3=IFCSITE('s1',$,$,$,$,$,$,$,$,$,$,$,$,$);\n#4=IFCSITE('s2',$,$,$,$,$,$,$,$,$,$,$,$,$);\n\
         #5=IFCRELAGGREGATES('a1',$,$,$,#1,(#3));\n#6=IFCRELAGGREGATES('a2',$,$,$,#2,(#4));\n\
         {rest}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn map(ifc: &str) -> Option<ProjectUnitMap> {
    let content = ifc.as_bytes();
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    ProjectUnitMap::resolve(content, &find_project_ids(content), &mut decoder)
}

/// Metres per unit of `id`, or `None` for the first project's units.
fn scale(map: &ProjectUnitMap, id: u32) -> Option<f64> {
    map.scales_for(id).map(|scales| scales.length_unit_scale)
}

#[test]
fn one_project_or_equal_units_need_no_map_14634() {
    assert_eq!(map(&file(M, "")), None);
    let single = file(MM, "").replace("#1=IFCPROJECT", "#1=IFCPERSON");
    assert_eq!(map(&single), None);
}

#[test]
fn elements_follow_containment_and_aggregation_to_their_project_14634() {
    let map = map(&file(
        MM,
        "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('c1',$,$,$,(#10),#3);\n\
         #21=IFCRELCONTAINEDINSPATIALSTRUCTURE('c2',$,$,$,(#11),#4);\n\
         #22=IFCRELAGGREGATES('a3',$,$,$,#11,(#12));",
    ))
    .expect("the units differ");
    assert_eq!(scale(&map, 10), None);
    assert_eq!(scale(&map, 11), Some(0.001));
    assert_eq!(scale(&map, 12), Some(0.001), "a part follows its assembly");
    assert_eq!(scale(&map, 99), None, "an element without a project keeps the first one's units");
    assert_eq!((map.groups().len(), map.in_several_projects()), (1, 0));
}

#[test]
fn openings_fillings_nested_parts_and_types_follow_their_owner_14634() {
    // Written before the containment they depend on: order in the file is free.
    let map = map(&file(
        MM,
        "#20=IFCRELFILLSELEMENT('f',$,$,$,#13,#14);\n\
         #21=IFCRELVOIDSELEMENT('v',$,$,$,#11,#13);\n\
         #22=IFCRELNESTS('n',$,$,$,#11,(#15));\n\
         #23=IFCRELDEFINESBYTYPE('t',$,$,$,(#11,#10),#16);\n\
         #24=IFCRELDECLARES('d',$,$,$,#2,(#17));\n\
         #25=IFCRELPROJECTSELEMENT('p',$,$,$,#11,#18);\n\
         #26=IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(#11),#4);",
    ))
    .expect("the units differ");
    for id in [11, 13, 14, 15, 16, 17, 18] {
        assert_eq!(scale(&map, id), Some(0.001), "#{id}");
    }
}

#[test]
fn the_first_relationship_decides_and_a_second_project_is_counted_14634() {
    let map = map(&file(
        MM,
        "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('c1',$,$,$,(#10,#11),#4);\n\
         #21=IFCRELCONTAINEDINSPATIALSTRUCTURE('c2',$,$,$,(#10),#3);",
    ))
    .expect("the units differ");
    assert_eq!(scale(&map, 10), Some(0.001));
    assert_eq!(map.in_several_projects(), 1);
}

/// #10 is a part of both projects' sites until the containment further down
/// says where it stands: a settled tie is no conflict.
#[test]
fn a_tie_that_a_stronger_link_settles_is_not_counted_14634() {
    let ties = "#20=IFCRELAGGREGATES('a3',$,$,$,#3,(#10));\n#21=IFCRELAGGREGATES('a4',$,$,$,#4,(#10));\n";
    let tied = map(&file(MM, ties)).expect("the units differ");
    assert_eq!((scale(&tied, 10), tied.in_several_projects()), (None, 1), "premise: the tie alone counts");
    // Settled for either project: the later tie, to site #4, leads to the other one once.
    for (site, drawn_at) in [(4, Some(0.001)), (3, None)] {
        let place = format!("{ties}#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(#10),#{site});");
        let settled = map(&file(MM, &place)).expect("the units differ");
        assert_eq!((scale(&settled, 10), settled.in_several_projects()), (drawn_at, 0), "in site #{site}");
    }
}

/// A reader that holds only the projects gets the answer of the whole map, and
/// may ask with records of other kinds among them.
#[test]
fn the_projects_alone_say_whether_their_units_differ_14634() {
    for (unit, differ) in [(MM, true), (M, false)] {
        let file = file(unit, "");
        let mut decoder = EntityDecoder::with_index(file.as_bytes(), build_entity_index(file.as_bytes()));
        assert_eq!(ProjectUnitMap::units_differ(&[80, 1, 3, 2], &mut decoder), differ, "{unit}");
        assert!(!ProjectUnitMap::units_differ(&[80, 1, 3], &mut decoder), "{unit}: one project");
    }
}

/// One owner is one reference. A list there is malformed, and taking one of its
/// members would choose a project's units by chance.
#[test]
fn a_link_with_a_list_where_the_schema_has_one_reference_is_ignored_14634() {
    let map = map(&file(
        MM,
        "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(#10),(#4,#3));\n\
         #21=IFCRELAGGREGATES('a',$,$,$,(#4),(#11));\n\
         #22=IFCRELVOIDSELEMENT('v',$,$,$,#4,(#12,#13));\n\
         #23=IFCRELCONTAINEDINSPATIALSTRUCTURE('ok',$,$,$,(#14),#4);",
    ))
    .expect("the units differ");
    for id in [10, 11, 12, 13] {
        assert_eq!(scale(&map, id), None, "#{id}");
    }
    assert_eq!(scale(&map, 14), Some(0.001), "premise: a well-formed link counts");
}

#[test]
fn a_loop_of_relationships_ends_without_an_owner_14634() {
    let map = map(&file(
        MM,
        "#20=IFCRELAGGREGATES('l1',$,$,$,#10,(#11));\n#21=IFCRELAGGREGATES('l2',$,$,$,#11,(#10));",
    ))
    .expect("the units differ");
    assert_eq!((scale(&map, 10), scale(&map, 11)), (None, None));
}

#[test]
fn an_undeclared_unit_keeps_the_first_project_s_14634() {
    // Project two declares degrees only: its lengths stay in metres.
    let degrees = "#92=IFCCONVERSIONBASEDUNIT($,.PLANEANGLEUNIT.,'DEGREE',#93);\n\
                   #93=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#94);\n\
                   #94=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";
    let map = map(&file(degrees, "")).expect("the angle units differ");
    let site = map.scales_for(4).expect("the site of project two");
    assert_eq!(site.length_unit_scale, 1.0);
    assert!((site.plane_angle_to_radians - 1.0_f64.to_radians()).abs() < 1e-9);
}

/// Project one in centimetres and degrees: neither is a default a reader falls
/// back to.
fn beside_centimetres_and_degrees(second_unit: &str) -> String {
    file(second_unit, "").replace("#82=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);", "#82=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);").replace(
        "#80=IFCUNITASSIGNMENT((#82));",
        "#80=IFCUNITASSIGNMENT((#82,#83));\n#83=IFCCONVERSIONBASEDUNIT($,.PLANEANGLEUNIT.,'DEGREE',#84);\n\
         #84=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#85);\n\
         #85=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
    )
}

#[test]
fn a_project_that_declares_no_readable_unit_record_keeps_the_first_one_s_14634() {
    let file = beside_centimetres_and_degrees(MM);
    assert!(map(&file).is_some(), "premise: millimetres differ");
    for (what, from, to) in [
        ("no unit assignment", "'Two',$,$,$,$,$,#90)", "'Two',$,$,$,$,$,$)"),
        ("an assignment that is not in the file", "#90=IFCUNITASSIGNMENT((#92));\n", ""),
        ("an empty assignment", "#90=IFCUNITASSIGNMENT((#92));", "#90=IFCUNITASSIGNMENT(());"),
        ("a unit that is not in the file", MM, ""),
    ] {
        assert_eq!(file.matches(from).count(), 1, "premise: {what}");
        assert_eq!(map(&file.replace(from, to)), None, "{what}");
    }
}

/// A declared unit is read as in a file of its own, also when its record is
/// unusual: a unit geometry refuses stays refused and does not turn into the
/// first project's.
#[test]
fn a_declared_length_unit_reads_as_in_a_file_of_its_own_14634() {
    for (unit, scale, refused) in [
        ("#92=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METER.);", 0.001, false),
        ("#92=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'FOOT',$);", 0.3048, false),
        ("#92=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUBIT',#93);", 1.0, true),
        (
            "#92=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUBIT',#93);\n\
             #93=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#94);\n#94=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
            1.0,
            true,
        ),
    ] {
        let file = beside_centimetres_and_degrees(unit);
        let map = map(&file).expect("the units differ");
        let read = map.scales_for(4).expect("the site of project two");
        let mut decoder = EntityDecoder::with_index(file.as_bytes(), build_entity_index(file.as_bytes()));
        let alone = UnitScales::resolve_complete(&mut decoder, 2);
        assert_eq!((read.length_unit_scale, read.length_unit_refused), (alone.length_unit_scale, alone.length_unit_refused), "{unit}");
        assert_eq!((read.geometry_length_scale(), read.length_unit_refused.is_some()), (scale, refused), "{unit}");
        assert!((read.plane_angle_to_radians - 1.0_f64.to_radians()).abs() < 1e-9, "{unit}: undeclared angles");
    }
}

/// The fixture's #10 and #11 draw in the context of their own project, #12 and
/// #13 in the other's.
#[test]
fn a_shape_in_the_context_of_another_project_is_counted_14634() {
    let content = include_bytes!("../../tests/fixtures/shape_context_of_other_project_14634.ifc");
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let map = ProjectUnitMap::resolve(content, &find_project_ids(content), &mut decoder)
        .expect("the units differ");
    assert_eq!(map.in_other_context(&[10, 11], &mut decoder), 0);
    assert_eq!(map.in_other_context(&[10, 11, 12, 13], &mut decoder), 2);
    assert_eq!((scale(&map, 12), scale(&map, 13)), (Some(0.001), None), "the project decides");
}

/// `IfcProduct.Representation` may name any `IfcProductRepresentation`, not
/// only the `IfcProductDefinitionShape` most files write.
#[test]
fn a_plain_product_representation_has_its_context_read_14634() {
    let ifc = file(
        MM,
        "#10=IFCWALL('w',$,$,$,$,$,#31,$,$);\n#30=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,$,$);\n\
         #31=IFCPRODUCTREPRESENTATION($,$,(#32));\n#32=IFCSHAPEREPRESENTATION(#30,'Body','SweptSolid',());",
    )
    .replace("'Two',$,$,$,$,$,#90", "'Two',$,$,$,$,(#30),#90");
    let content = ifc.as_bytes();
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let map = ProjectUnitMap::resolve(content, &find_project_ids(content), &mut decoder).expect("the units differ");
    assert_eq!(map.in_other_context(&[10], &mut decoder), 1);
}

/// A type with a shape of its own is drawn like an element, but holds the shape
/// in its maps. #30 is the context of project one, #33 one both projects list.
#[test]
fn the_shape_of_a_type_has_its_context_read_and_a_shared_context_is_none_of_another_project_14634() {
    let ifc = file(
        MM,
        "#10=IFCWALLTYPE('t',$,$,$,$,$,(#41),$,$,.STANDARD.);\n#11=IFCWALLTYPE('u',$,$,$,$,$,(#42),$,$,.STANDARD.);\n\
         #20=IFCRELDECLARES('d',$,$,$,#2,(#10,#11));\n\
         #30=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,$,$);\n#33=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,$,$);\n\
         #41=IFCREPRESENTATIONMAP($,#51);\n#42=IFCREPRESENTATIONMAP($,#52);\n\
         #51=IFCSHAPEREPRESENTATION(#30,'Body','SweptSolid',());\n#52=IFCSHAPEREPRESENTATION(#33,'Body','SweptSolid',());",
    )
    .replace("'One',$,$,$,$,$,#80", "'One',$,$,$,$,(#30,#33),#80")
    .replace("'Two',$,$,$,$,$,#90", "'Two',$,$,$,$,(#33),#90");
    let content = ifc.as_bytes();
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let map = ProjectUnitMap::resolve(content, &find_project_ids(content), &mut decoder).expect("the units differ");
    assert_eq!((scale(&map, 10), scale(&map, 11)), (Some(0.001), Some(0.001)), "premise: both belong to project two");
    assert_eq!(map.in_other_context(&[10], &mut decoder), 1);
    assert_eq!(map.in_other_context(&[11], &mut decoder), 0);
}
