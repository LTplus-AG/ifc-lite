// SPDX-License-Identifier: MPL-2.0
//! #14634: a save writes no georeferencing edit into a map conversion of a
//! later project whose length unit cannot be read. The twin of
//! `georef-unreadable-project-14634.test.ts`.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const METRE: &str = "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)";
const MILLIMETRE: &str = "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)";
/// Declared, and its factor names no record.
const UNREADABLE: &str = "IFCCONVERSIONBASEDUNIT(#9,.LENGTHUNIT.,'ROD',#999)";
const WHOLE: &str = r#"{"projectedCRS":{"name":"EPSG:2056","mapUnit":"METRE"},"mapConversion":{"eastings":2600010,"northings":1200020,"orthogonalHeight":430,"scale":1}}"#;
const EASTING: &str = r#"{"mapConversion":{"eastings":2600010}}"#;

/// Project A (context #10) in `a`, then project B (context #110) in `b`, or
/// without a unit; the map conversion is on `conversion_on`, if on any.
fn file(a: &str, b: Option<&str>, conversion_on: Option<&str>) -> String {
    let units = b.map_or("$", |_| "#102");
    let b = b.map_or(String::new(), |b| format!("#102=IFCUNITASSIGNMENT((#103));\n#103={b};\n"));
    let conversion = conversion_on.map_or(String::new(), |context| {
        format!("#130=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#131);\n#131={METRE};\n#132=IFCMAPCONVERSION({context},#130,2600000.,1200000.,400.,$,$,1.);\n")
    });
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0ProjectA0000000000001',$,'A',$,$,$,$,(#10),#2);\n#2=IFCUNITASSIGNMENT((#3));\n#3={a};\n#9=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n#11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
#101=IFCPROJECT('0ProjectB0000000000001',$,'B',$,$,$,$,(#110),{units});\n{b}\
#110=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n{conversion}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// The saved file, or the refusal.
fn save(text: &str, mutations: &str, georef: &str) -> Result<String, String> {
    let log = MutationLog::from_json(&format!("{{\"mutations\":[{mutations}],\"georefMutations\":{georef}}}")).expect("edits");
    export_step_with_log(text.as_bytes(), &StepOptions::default(), &log).map(|(text, _)| text).map_err(|error| error.to_string())
}

#[test]
fn edits_of_a_conversion_in_an_unreadable_unit_are_refused_14634() {
    let text = file(METRE, Some(UNREADABLE), Some("#110"));
    for edits in [WHOLE, EASTING, r#"{"projectedCRS":{"name":"EPSG:2056"}}"#] {
        let refusal = save(&text, "", edits).expect_err(edits);
        assert!(refusal.contains("Georeferencing was not exported: Cannot edit the file's georeference: it belongs to an IfcProject whose length unit cannot be read"), "{refusal}");
    }
}

/// A reference to no record, a member that is no reference or does not say
/// its kind, or no list: units nobody can read, not a project without one.
#[test]
fn edits_beside_a_unit_that_cannot_be_read_are_refused_14634() {
    for list in ["(#998)", "$", "($)", "(#104)"] {
        let text = file(METRE, Some(METRE), Some("#110"))
            .replace("#102=IFCUNITASSIGNMENT((#103))", &format!("#104=IFCCONTEXTDEPENDENTUNIT(#9,$,'PIECE');\n#102=IFCUNITASSIGNMENT({list})"));
        assert!(text.contains(&format!("IFCUNITASSIGNMENT({list})")));
        let refusal = save(&text, "", EASTING).expect_err(list);
        assert!(refusal.contains("belongs to an IfcProject whose length unit cannot be read"), "{list}: {refusal}");
    }
    // A currency, or a unit of another kind, is none: the first project's length unit applies.
    for unit in ["IFCMONETARYUNIT('CHF')", "IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)"] {
        let saved = save(&file(METRE, Some(unit), Some("#110")), "", EASTING).expect(unit);
        assert!(saved.contains(",#130,2600010.,"), "{saved}");
    }
}

#[test]
fn a_save_that_asks_for_nothing_is_not_refused_14634() {
    let text = file(METRE, Some(UNREADABLE), Some("#110"));
    for edits in ["{}", r#"{"mapConversion":{}}"#, r#"{"projectedCRS":{},"mapConversion":{}}"#] {
        let saved = save(&text, "", edits).expect("export");
        assert!(saved.contains("#132=IFCMAPCONVERSION(#110,#130,2600000.,"), "{saved}");
    }
}

#[test]
fn a_readable_inherited_repaired_or_first_projects_unit_is_still_edited_14634() {
    let repair = r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":102,"attributeName":"@0","newValue":["#3"]}"##;
    for (text, mutations) in [
        (file(METRE, Some(UNREADABLE), Some("#110")), repair),
        (file(METRE, Some(MILLIMETRE), Some("#110")), ""),
        (file(UNREADABLE, None, Some("#110")), ""),
        (file(UNREADABLE, Some(METRE), Some("#10")), ""),
        (file(METRE, Some(UNREADABLE), Some("#10")), ""),
    ] {
        let saved = save(&text, mutations, EASTING).unwrap_or_else(|refusal| panic!("{refusal}\n{text}"));
        assert!(saved.contains(",#130,2600010.,"), "{saved}");
    }
}

#[test]
fn a_new_conversion_goes_on_no_context_of_such_a_project_14634() {
    // A has a 2D context only, so B's 3D one would be preferred: taken where B is in A's unit, in which the values are.
    for (b, context) in [(UNREADABLE, "#10"), (MILLIMETRE, "#10"), (METRE, "#110")] {
        let text = file(METRE, Some(b), None).replacen("'Model',3,", "'Plan',2,", 1);
        let saved = save(&text, "", WHOLE).expect("export");
        assert!(saved.contains(&format!("=IFCMAPCONVERSION({context},")), "{saved}");
    }
}

/// The georeference of project B as property sets on the project, `set` the
/// name of the operation set; no map conversion record.
fn file_with_sets(set: &str) -> String {
    file(METRE, Some(UNREADABLE), None).replace(
        "ENDSEC;\nEND-ISO",
        &format!(
            "#140=IFCPROPERTYSET('1mapconversion00000000',$,'{set}',$,(#141,#142));\n#141=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);\n\
#142=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);\n#145=IFCPROPERTYSET('1projectedcrs000000000',$,'ePSet_ProjectedCRS',$,(#146));\n\
#146=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);\n#147=IFCRELDEFINESBYPROPERTIES('1defines0000000000000',$,$,$,(#101),#140);\n\
#148=IFCRELDEFINESBYPROPERTIES('1definescrs0000000000',$,$,$,(#101),#145);\nENDSEC;\nEND-ISO"
        ),
    )
}

const SET: &str = "ePSet_MapConversion";

/// Written as a new conversion on the first project, an edit that started
/// from numbers in the unknown unit would be read in metres.
#[test]
fn edits_of_property_sets_in_an_unreadable_unit_create_no_conversion_14634() {
    let edited = r#"{"type":"UPDATE_PROPERTY","entityId":101,"psetName":"ePSet_MapConversion","propName":"Eastings","newValue":5}"#;
    for (set, mutations) in [(SET, ""), ("ePSet_MapConversionScaled", ""), (SET, edited)] {
        for edits in [WHOLE, r#"{"projectedCRS":{"name":"EPSG:2056"}}"#] {
            let refusal = save(&file_with_sets(set), mutations, edits).expect_err(set);
            assert!(refusal.contains("belongs to an IfcProject whose length unit cannot be read"), "{refusal}");
        }
    }
}

#[test]
fn a_planned_repaired_or_deleted_property_set_lets_the_conversion_be_written_14634() {
    let text = file_with_sets(SET);
    let planned = WHOLE.replacen('{', r#"{"sourceCrs":[10],"#, 1);
    let deleted = r#"{"type":"DELETE_PROPERTY_SET","entityId":101,"psetName":"ePSet_MapConversion"}"#;
    let repair = r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":102,"attributeName":"@0","newValue":["#3"]}"##;
    for (mutations, edits, context) in [("", planned.as_str(), "#10"), (deleted, WHOLE, "#10"), (repair, WHOLE, "#110")] {
        let saved = save(&text, mutations, edits).expect("export");
        assert!(saved.contains(&format!("=IFCMAPCONVERSION({context},")), "{saved}");
    }
}
