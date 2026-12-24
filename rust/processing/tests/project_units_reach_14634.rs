// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the model origin of a file with a metre and a millimetre project,
//! where it is harder to say what an element belongs to: it hangs on its host
//! only, the project record is written with a space or a comment, or no element
//! casts a vote and the placements decide. Everything stands at the same
//! distance, so the origin is there or the wrong units were read.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::{process, Batching, Features, MeshFrame, ProcessingRequest};

/// The unit prefixes of project one and two.
const METRES_FIRST: [&str; 2] = ["$", ".MILLI."];
const MILLIMETRES_FIRST: [&str; 2] = [".MILLI.", "$"];

/// Projects #1 and #2 with sites #110 and #210. Placements #104 and #204 stand
/// `x` metres out.
fn model(prefixes: [&str; 2], x: f64, body: &str) -> String {
    let mut file = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#8));\n#8=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',());\n",
    );
    for (i, prefix) in prefixes.into_iter().enumerate() {
        let (project, size) = (i + 1, if prefix == "$" { 1.0 } else { 0.001 });
        file.push_str(&format!(
            "#{project}=IFCPROJECT('0PrOjEcTpRoJeCtPrOjE{project}',$,'P',$,$,$,$,$,#{project}00);\n\
             #{project}00=IFCUNITASSIGNMENT((#{project}01));\n#{project}01=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n\
             #{project}02=IFCCARTESIANPOINT(({:?},0.,0.));\n#{project}03=IFCAXIS2PLACEMENT3D(#{project}02,$,$);\n\
             #{project}04=IFCLOCALPLACEMENT($,#{project}03);\n\
             #{project}10=IFCSITE('0SiTeSiTeSiTeSiTeSiT{project}',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n\
             #{project}11=IFCRELAGGREGATES('0AgGrEgAtEaGgReGaTeA{project}',$,$,$,#{project},(#{project}10));\n",
            x / size,
        ));
    }
    file.push_str(body);
    file.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    file
}

/// `count` products of `kind` from #`first` on, and the list of their ids.
fn products(kind: &str, first: usize, count: usize, placement: usize) -> (String, String) {
    let ids = first..first + count;
    let records = ids.clone().map(|id| format!("#{id}={kind}('0ElEmEnTeLeMeNtE{id:06}',$,'E',$,$,#{placement},#7,$,$);\n"));
    let list: Vec<String> = ids.map(|id| format!("#{id}")).collect();
    (records.collect(), list.join(","))
}

/// 20 walls in project one and 40 elements of `kind` in project two, tied to it
/// by `link` alone, which gets their list: the vote of 50 sees more of these.
fn linked(prefixes: [&str; 2], kind: &str, link: impl Fn(&str) -> String) -> String {
    let (walls, first) = products("IFCWALL", 1000, 20, 104);
    let (elements, second) = products(kind, 2000, 40, 204);
    model(
        prefixes,
        FAR,
        &format!(
            "{walls}{elements}#112=IFCRELCONTAINEDINSPATIALSTRUCTURE('0CoNtAiNsCoNtAiNsCoN1',$,$,$,({first}),#110);\n{}",
            link(&second)
        ),
    )
}

/// Past the kilometre from which a model is moved to its origin.
const FAR: f64 = 5_000.0;

/// The origin of the drawings, and the one the native meshes are moved to.
fn origins(file: &str) -> [[f64; 3]; 2] {
    let content = file.as_bytes();
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let router = GeometryRouter::with_units(content, &mut decoder);
    let overlay = MeshFrame::for_overlay(&router, content, &mut decoder).rtc_offset();
    let request = ProcessingRequest::default()
        .batching(Batching::new(50, 50))
        .features(Features::default().properties(false).presentation_layers(false))
        .retain_meshes(false);
    [overlay.into(), process(content, &request, &mut ()).metadata.coordinate_info.origin_shift]
}

fn assert_origin(file: &str, x: f64, what: &str) {
    for (origin, of) in origins(file).into_iter().zip(["drawings", "meshes"]) {
        let near = (origin[0] - x).abs() < 1e-6 && origin[1].abs() < 1e-6 && origin[2].abs() < 1e-6;
        assert!(near, "{what}, {of}: {origin:?}, expected {x} m on x");
    }
}

fn contained(list: &str) -> String {
    format!("#212=IFCRELCONTAINEDINSPATIALSTRUCTURE('0CoNtAiNsCoNtAiNsCoN2',$,$,$,({list}),#210);\n")
}

#[test]
fn coverings_and_surface_features_belong_to_the_project_of_their_host() {
    assert_origin(&linked(METRES_FIRST, "IFCWALL", contained), FAR, "premise: contained in the site");
    // Host #300 is a wall or a room of project two without a shape of its own.
    let wall = "#300=IFCWALL('0HoStHoStHoStHoStHoS1',$,'H',$,$,$,$,$,$);\n\
                #301=IFCRELCONTAINEDINSPATIALSTRUCTURE('0HoStHoStHoStHoStHoS2',$,$,$,(#300),#210);\n";
    let room = "#300=IFCSPACE('0HoStHoStHoStHoStHoS1',$,'H',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);\n\
                #301=IFCRELAGGREGATES('0HoStHoStHoStHoStHoS2',$,$,$,#210,(#300));\n";
    for (relation, kind, host) in [
        ("IFCRELCOVERSBLDGELEMENTS", "IFCCOVERING", wall),
        ("IFCRELCOVERSSPACES", "IFCCOVERING", room),
        ("IFCRELADHERESTOELEMENT", "IFCSURFACEFEATURE", wall),
    ] {
        let file = linked(METRES_FIRST, kind, |list| format!("{host}#302={relation}('0HoStHoStHoStHoStHoS3',$,$,$,#300,({list}));\n"));
        assert_origin(&file, FAR, relation);
    }
}

/// STEP allows spaces and comments around the `=` and before the `(`.
#[test]
fn every_way_to_write_a_project_record_counts() {
    let plain = linked(METRES_FIRST, "IFCWALL", contained);
    for project in [1, 2] {
        for spelling in ["=IFCPROJECT (", "= IFCPROJECT\n(", "=IFCPROJECT/* ( */(", " /* = */ =IFCPROJECT(", "= /* a /* b */ IFCPROJECT("] {
            let (from, to) = (format!("#{project}=IFCPROJECT("), format!("#{project}{spelling}"));
            assert_eq!(plain.matches(&from).count(), 1, "premise: project {project}");
            assert_origin(&plain.replace(&from, &to), FAR, &to);
        }
    }
}

/// A project record inside a string is text. Read as a third project it would
/// stand first in the file, and the metres of a project without units would
/// count as the model's.
#[test]
fn a_project_record_inside_a_string_is_no_project() {
    let file = linked(MILLIMETRES_FIRST, "IFCWALL", contained);
    let note = "#5=IFCPERSON($,'a;#6=IFCPROJECT(',$,$,$,$,$,$);\n#6=IFCUNITASSIGNMENT(());\n";
    let noted = file.replacen("DATA;\n", &format!("DATA;\n{note}"), 1);
    assert_origin(&noted, FAR, "a decoy before the projects");
}

/// The same with the number of the second project: read as a record, it would
/// make millimetres the units of the walls that belong to no project.
#[test]
fn a_string_that_names_the_second_project_does_not_make_it_the_first() {
    let (walls, _) = products("IFCWALL", 1000, 40, 104);
    let file = model(METRES_FIRST, FAR, &walls);
    assert_origin(&file, FAR, "premise: walls without a project");
    for note in ["'a;#2=IFCPROJECT ('", "'a;#2=IFCPROJECT('"] {
        let noted = file.replacen("DATA;\n", &format!("DATA;\n#5=IFCPERSON($,{note},$,$,$,$,$,$);\n"), 1);
        assert_origin(&noted, FAR, note);
    }
}

/// Elements with an axis curve only cast no vote, so the placements and the far
/// points of the curves decide.
#[test]
fn the_placements_decide_in_the_units_of_their_project() {
    // One element per project, its curve from the placement to `reach` metres.
    let axes = |x: f64, reach: f64| {
        let mut body = String::new();
        for (project, size) in [(1, 1.0), (2, 0.001)] {
            body.push_str(&format!(
                "#{project}20=IFCCARTESIANPOINT((0.,0.,0.));\n#{project}21=IFCCARTESIANPOINT(({:?},0.,0.));\n\
                 #{project}22=IFCPOLYLINE((#{project}20,#{project}21));\n\
                 #{project}23=IFCSHAPEREPRESENTATION($,'Axis','Curve3D',(#{project}22));\n\
                 #{project}24=IFCPRODUCTDEFINITIONSHAPE($,$,(#{project}23));\n\
                 #{project}25=IFCWALL('0AxIsAxIsAxIsAxIsAxI{project}',$,'A',$,$,#{project}04,#{project}24,$,$);\n\
                 #{project}26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0CoNtAiNsCoNtAiNsCoN{project}',$,$,$,(#{project}25),#{project}10);\n",
                reach / size,
            ));
        }
        model(METRES_FIRST, x, &body)
    };
    assert_origin(&axes(500.0, 1.0), 0.0, "500 m out: too near for a shift");
    // The box reaches from the placements to the ends of the curves.
    assert_origin(&axes(0.0, 6_000.0), 3_000.0, "curves 6 km long");
    // A unit geometry refuses says nothing, also about how far its points are.
    let refused = axes(0.0, 6_000.0).replace(
        "#201=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
        "#201=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUBIT',#209);",
    );
    assert_origin(&refused, 3_000.0, "project two in a unit without a size");
}

/// One wall per project on the one placement #104, 5000 units out: 5 m for the
/// millimetre project and 5 km for the other, whichever the file writes first.
#[test]
fn a_shared_placement_counts_in_the_units_of_each_project() {
    let shared = "#120=IFCCARTESIANPOINT((0.,0.,0.));\n#121=IFCCARTESIANPOINT((1.,0.,0.));\n#122=IFCPOLYLINE((#120,#121));\n\
                  #123=IFCSHAPEREPRESENTATION($,'Axis','Curve3D',(#122));\n#124=IFCPRODUCTDEFINITIONSHAPE($,$,(#123));\n";
    let wall = |project: usize| {
        format!(
            "#{project}25=IFCWALL('0AxIsAxIsAxIsAxIsAxI{project}',$,'A',$,$,#104,#124,$,$);\n\
             #{project}26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0CoNtAiNsCoNtAiNsCoN{project}',$,$,$,(#{project}25),#{project}10);\n"
        )
    };
    for prefixes in [METRES_FIRST, MILLIMETRES_FIRST] {
        // Placement #104 is written in the first project's units.
        let x = if prefixes == METRES_FIRST { 5_000.0 } else { 5.0 };
        for [first, second] in [[1, 2], [2, 1]] {
            let file = model(prefixes, x, &format!("{shared}{}{}", wall(first), wall(second)));
            assert_origin(&file, 2_502.5, &format!("{prefixes:?}, wall of project {first} first"));
        }
    }
}
