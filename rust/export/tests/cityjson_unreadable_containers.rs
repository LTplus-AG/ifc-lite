// SPDX-License-Identifier: MPL-2.0
//! CityJSON export when a spatial container's STEP record cannot be read
//! (#15026): refused as too wide (>256 attributes) or malformed (syntax error).
#![cfg(feature = "cityjson")]

use serde_json::Value;

use ifc_lite_export::{try_export_cityjson, CityJsonExport, CityJsonOptions};

fn wide() -> String {
    ",$".repeat(260)
}

/// Minimal valid IFC4 model with site #40 (carrying EGRID), building #41,
/// storey #42 (elevation 1.5 m), wall #50 (10 x 4 x 3 m), and an optional
/// second building #301 (`Some(false)` beside #41 under the site, `Some(true)`
/// as a BuildingPart of #41).
fn base_model(second: Option<bool>) -> String {
    let second_block = match second {
        None => String::new(),
        Some(part) => format!(
            "#300=IFCLOCALPLACEMENT(#31,#4);\n\
#301=IFCBUILDING('3Bld2ndBuilding0000002',$,'Annex',$,$,#300,$,$,.ELEMENT.,$,$,$);\n\
#302=IFCRELAGGREGATES('3Rel2ndBuilding0000004',$,$,$,{},(#301));\n",
            if part { "#41" } else { "#40" }
        ),
    };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n\
#7=IFCPROJECT('0Prj0000000000000000P1',$,'Demo',$,$,$,$,(#5),#2);\n\
#20=IFCDIRECTION((0.,0.,1.));\n\
#30=IFCLOCALPLACEMENT($,#4);\n#31=IFCLOCALPLACEMENT(#30,#4);\n#32=IFCLOCALPLACEMENT(#31,#4);\n\
#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);\n\
#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);\n\
#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,1.5);\n\
#100=IFCCARTESIANPOINT((0.,0.));\n#101=IFCCARTESIANPOINT((10.,0.));\n\
#102=IFCCARTESIANPOINT((10.,4.));\n#103=IFCCARTESIANPOINT((0.,4.));\n\
#104=IFCPOLYLINE((#100,#101,#102,#103,#100));\n\
#105=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#104);\n\
#106=IFCEXTRUDEDAREASOLID(#105,#4,#20,3.);\n\
#107=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#106));\n\
#108=IFCPRODUCTDEFINITIONSHAPE($,$,(#107));\n\
#50=IFCWALL('0Wal0000000000000000W1',$,'Wall',$,$,#32,#108,$,.SOLIDWALL.);\n\
#60=IFCRELAGGREGATES('0Rel0000000000000000A1',$,$,$,#7,(#40));\n\
#61=IFCRELAGGREGATES('0Rel0000000000000000A2',$,$,$,#40,(#41));\n\
#62=IFCRELAGGREGATES('0Rel0000000000000000A3',$,$,$,#41,(#42));\n\
#64=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000C1',$,$,$,(#50),#42);\n\
#75=IFCPROPERTYSET('0Pst0000000000000000P3',$,'CH_Parcel',$,(#76));\n\
#76=IFCPROPERTYSINGLEVALUE('EGRID',$,IFCIDENTIFIER('CH123456789012'),$);\n\
#82=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000D3',$,$,$,(#40),#75);\n\
{second_block}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn export(ifc: &str) -> (CityJsonExport, Value) {
    let out = try_export_cityjson(ifc.as_bytes(), &CityJsonOptions::default())
        .unwrap_or_else(|e| panic!("unexpected refusal: {e}"));
    let doc: Value = serde_json::from_str(&out.text).expect("valid json");
    assert_reciprocal_links(&doc);
    (out, doc)
}

fn assert_reciprocal_links(doc: &Value) {
    let objs = doc["CityObjects"].as_object().expect("CityObjects object");
    for (id, o) in objs {
        for p in o.get("parents").and_then(Value::as_array).into_iter().flatten() {
            let parent_id = p.as_str().expect("parent string");
            let parent = objs.get(parent_id).unwrap_or_else(|| panic!("{id}: missing parent {parent_id}"));
            let kids = parent["children"].as_array().unwrap_or_else(|| panic!("{parent_id}: missing children"));
            assert!(kids.iter().any(|c| c == id), "{id} missing from {parent_id}'s children");
        }
        for c in o.get("children").and_then(Value::as_array).into_iter().flatten() {
            let child_id = c.as_str().expect("child string");
            let child = objs.get(child_id).unwrap_or_else(|| panic!("{id}: missing child {child_id}"));
            let parents = child["parents"].as_array().unwrap_or_else(|| panic!("{child_id}: missing parents"));
            assert!(parents.iter().any(|p| p == id), "{id} missing from {child_id}'s parents");
        }
    }
}

fn warned(out: &CityJsonExport, needle: &str) -> bool {
    out.warnings.iter().any(|w| w.contains(needle))
}

#[test]
fn two_buildings_first_refused_keeps_its_place_and_warns_15026() {
    let normal = base_model(Some(false));
    let (norm_out, _) = export(&normal);
    assert_eq!((norm_out.buildings, norm_out.city_objects), (2, 4));

    let refused = normal.replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        &format!("#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,${});", wide()),
    );
    let (out, doc) = export(&refused);
    assert_eq!((out.buildings, out.city_objects), (2, 4), "warnings: {:?}", out.warnings);
    assert!(!warned(&out, "outside every IfcBuilding"), "must not misreport wall as outside building: {:?}", out.warnings);
    assert!(
        out.warnings.iter().any(|w| {
            w.contains("Entity #41")
                && w.contains("IfcBuilding")
                && w.contains("at byte ")
                && w.contains("256 attributes")
        }),
        "must name refused building #41, its type, and offset: {:?}",
        out.warnings
    );

    let objs = doc["CityObjects"].as_object().unwrap();
    let b = &objs["0Bld0000000000000000B1"];
    assert_eq!(b["type"], "Building");
    assert_eq!(b["attributes"]["ifcClass"], "IfcBuilding");
    assert_eq!(b["attributes"]["GlobalId"], "0Bld0000000000000000B1");
    assert_eq!(b["attributes"]["Name"], "Main");
    assert_eq!(b["attributes"]["EGRID"], "CH123456789012");
    assert!((b["attributes"]["measuredHeight"].as_f64().unwrap() - 3.0).abs() < 1e-6);
    assert_eq!(b["geometry"].as_array().unwrap().len(), 2, "LoD0 and LoD1 kept");

    let storey = &objs["0Sty0000000000000000T1"];
    assert_eq!(storey["parents"][0], "0Bld0000000000000000B1");
    let wall = &objs["0Wal0000000000000000W1"];
    assert_eq!(wall["parents"][0], "0Bld0000000000000000B1");
    assert_eq!(wall["attributes"]["ifcBuildingStorey"], "0Sty0000000000000000T1");

    // CityJSONSeq also emits both buildings as features.
    let mut seq_opts = CityJsonOptions::default();
    seq_opts.sequence = true;
    let seq = try_export_cityjson(refused.as_bytes(), &seq_opts)
        .expect("sequence export");
    let lines: Vec<Value> = seq.text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(lines.len(), 3, "header + 2 building features");
    assert!(lines[1..].iter().any(|f| f["id"] == "0Bld0000000000000000B1"));
}

#[test]
fn only_building_refused_keeps_its_place_instead_of_refusing_export_15026() {
    let refused = base_model(None).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        &format!("#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,${});", wide()),
    );
    let (out, doc) = export(&refused);
    assert_eq!((out.buildings, out.city_objects), (1, 3), "warnings: {:?}", out.warnings);
    assert!(!warned(&out, "outside every IfcBuilding"), "{:?}", out.warnings);
    assert!(
        warned(&out, "Entity #41") && warned(&out, "IfcBuilding") && warned(&out, "256 attributes"),
        "{:?}",
        out.warnings
    );
    let b = &doc["CityObjects"]["0Bld0000000000000000B1"];
    assert_eq!(b["type"], "Building");
    assert_eq!(b["attributes"]["Name"], "Main");
    assert!((b["attributes"]["measuredHeight"].as_f64().unwrap() - 3.0).abs() < 1e-6);

    // Without GlobalId or Name on the refused building, City Object id falls back to ifc-41.
    let unnamed = base_model(None).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        &format!("#41=IFCBUILDING($,$,$,$,$,#31,$,$,.ELEMENT.,$,$,${});", wide()),
    );
    let (out, doc) = export(&unnamed);
    assert_eq!((out.buildings, out.city_objects), (1, 3));
    let objs = doc["CityObjects"].as_object().unwrap();
    let b = &objs["ifc-41"];
    assert_eq!(b["type"], "Building");
    assert!(b["attributes"].get("GlobalId").is_none());
    assert!(b["attributes"].get("Name").is_none());
    assert_eq!(objs["0Wal0000000000000000W1"]["parents"][0], "ifc-41");
    assert_eq!(objs["0Sty0000000000000000T1"]["parents"][0], "ifc-41");
}

#[test]
fn refused_building_part_keeps_its_place_and_warns_15026() {
    let refused = base_model(Some(true)).replace(
        "#301=IFCBUILDING('3Bld2ndBuilding0000002',$,'Annex',$,$,#300,$,$,.ELEMENT.,$,$,$);",
        &format!("#301=IFCBUILDING('3Bld2ndBuilding0000002',$,'Annex',$,$,#300,$,$,.ELEMENT.,$,$,${});", wide()),
    );
    let (out, doc) = export(&refused);
    assert_eq!((out.buildings, out.city_objects), (1, 4), "{:?}", out.warnings);
    assert!(
        warned(&out, "Entity #301") && warned(&out, "IfcBuilding") && warned(&out, "256 attributes"),
        "{:?}",
        out.warnings
    );
    let part = &doc["CityObjects"]["3Bld2ndBuilding0000002"];
    assert_eq!(part["type"], "BuildingPart");
    assert_eq!(part["parents"][0], "0Bld0000000000000000B1");
    assert_eq!(part["attributes"]["Name"], "Annex");
}

#[test]
fn refused_storey_keeps_its_place_without_elevation_and_warns_15026() {
    let refused = base_model(None).replace(
        "#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,1.5);",
        &format!("#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,1.5{});", wide()),
    );
    let (out, doc) = export(&refused);
    assert_eq!((out.buildings, out.city_objects), (1, 3), "{:?}", out.warnings);
    assert!(
        warned(&out, "Entity #42") && warned(&out, "IfcBuildingStorey") && warned(&out, "256 attributes"),
        "{:?}",
        out.warnings
    );
    let objs = doc["CityObjects"].as_object().unwrap();
    let storey = &objs["0Sty0000000000000000T1"];
    assert_eq!(storey["type"], "BuildingStorey");
    assert_eq!(storey["parents"][0], "0Bld0000000000000000B1");
    assert_eq!(storey["attributes"]["Name"], "Ground");
    assert!(storey["attributes"].get("Elevation").is_none(), "elevation of refused storey is unknown, never 0");
    assert_eq!(objs["0Wal0000000000000000W1"]["attributes"]["ifcBuildingStorey"], "0Sty0000000000000000T1");
}

#[test]
fn refused_site_keeps_buildings_and_warns_15026() {
    let refused = base_model(None).replace(
        "#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);",
        &format!("#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,${});", wide()),
    );
    let (out, doc) = export(&refused);
    assert_eq!((out.buildings, out.city_objects), (1, 3), "{:?}", out.warnings);
    assert!(
        warned(&out, "Entity #40") && warned(&out, "IfcSite") && warned(&out, "256 attributes"),
        "{:?}",
        out.warnings
    );
    let b = &doc["CityObjects"]["0Bld0000000000000000B1"];
    assert_eq!(b["type"], "Building");
    assert!(b["attributes"].get("EGRID").is_none(), "site property sets unavailable when site is refused");

    // Also when IfcProject is absent and the refused site is the orphan root.
    let no_project = refused
        .replace("#7=IFCPROJECT('0Prj0000000000000000P1',$,'Demo',$,$,$,$,(#5),#2);\n", "")
        .replace("#60=IFCRELAGGREGATES('0Rel0000000000000000A1',$,$,$,#7,(#40));\n", "");
    let (out, _) = export(&no_project);
    assert_eq!((out.buildings, out.city_objects), (1, 3), "{:?}", out.warnings);
    assert!(warned(&out, "Entity #40"), "{:?}", out.warnings);
}

#[test]
fn refused_space_keeps_its_place_and_furniture_parentage_15026() {
    let extra = format!(
        "#52=IFCSPACE('0Spc0000000000000000R1',$,'Room 1',$,$,#32,$,'Living',.ELEMENT.,.INTERNAL.,${});\n\
#54=IFCFURNISHINGELEMENT('0Fur0000000000000000F1',$,'Desk',$,$,#32,$,$);\n\
#63=IFCRELAGGREGATES('0Rel0000000000000000A4',$,$,$,#42,(#52));\n\
#65=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000C2',$,$,$,(#54),#52);\n",
        wide()
    );
    let ifc = base_model(None).replace("ENDSEC;\nEND-ISO", &format!("{extra}ENDSEC;\nEND-ISO"));
    let (out, doc) = export(&ifc);
    assert_eq!((out.buildings, out.city_objects), (1, 5), "{:?}", out.warnings);
    assert!(
        warned(&out, "Entity #52") && warned(&out, "IfcSpace") && warned(&out, "256 attributes"),
        "{:?}",
        out.warnings
    );
    let objs = doc["CityObjects"].as_object().unwrap();
    let room = &objs["0Spc0000000000000000R1"];
    assert_eq!(room["type"], "BuildingRoom");
    assert_eq!(room["attributes"]["Name"], "Room 1");
    assert_eq!(room["attributes"]["ifcBuildingStorey"], "0Sty0000000000000000T1");
    assert!(room["attributes"].get("LongName").is_none());
    assert_eq!(objs["0Fur0000000000000000F1"]["parents"][0], "0Spc0000000000000000R1");
}

#[test]
fn syntax_error_containers_are_not_fabricated_and_name_the_record_15026() {
    // Only building has a syntax error: refusal names #41 instead of claiming no IfcBuilding.
    let only_broken = base_model(None).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        "#41=IFCBUILDING('0Bld0000000000000000B1',!,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
    );
    let err = try_export_cityjson(only_broken.as_bytes(), &CityJsonOptions::default()).unwrap_err();
    assert!(err.reason.contains("Entity #41"), "refusal should name broken building #41: {err}");

    // Two buildings, first has a syntax error: second exports, warning names #41, no false site-element warning.
    let first_broken = base_model(Some(false)).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        "#41=IFCBUILDING('0Bld0000000000000000B1',!,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
    );
    let (out, _) = export(&first_broken);
    assert_eq!((out.buildings, out.city_objects), (1, 1), "{:?}", out.warnings);
    assert!(!warned(&out, "outside every IfcBuilding"), "must not miscount broken building's children: {:?}", out.warnings);
    assert!(warned(&out, "Entity #41"), "must name broken building #41: {:?}", out.warnings);

    // Storey with a syntax error: warning names #42.
    let broken_storey = base_model(None).replace(
        "#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,1.5);",
        "#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',!,'Ground',$,$,#32,$,$,.ELEMENT.,1.5);",
    );
    let (out, doc) = export(&broken_storey);
    assert_eq!(out.buildings, 1);
    assert!(doc["CityObjects"].get("0Sty0000000000000000T1").is_none());
    assert!(warned(&out, "Entity #42"), "must name broken storey #42: {:?}", out.warnings);

    // Site with a syntax error above the only building: refusal names #40.
    let broken_site = base_model(None).replace(
        "#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);",
        "#40=IFCSITE('0Sit0000000000000000S1',!,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);",
    );
    let err = try_export_cityjson(broken_site.as_bytes(), &CityJsonOptions::default()).unwrap_err();
    assert!(err.reason.contains("Entity #40"), "refusal should name broken site #40: {err}");
}

#[test]
fn refused_container_name_crossing_head_limit_is_omitted_not_truncated_15026() {
    let long_name = "n".repeat(4100);
    let refused = base_model(None).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        &format!("#41=IFCBUILDING('0Bld0000000000000000B1',$,'{long_name}',$,$,#31,$,$,.ELEMENT.,$,$,${});", wide()),
    );
    let (out, doc) = export(&refused);
    assert_eq!((out.buildings, out.city_objects), (1, 3));
    let b = &doc["CityObjects"]["0Bld0000000000000000B1"];
    assert_eq!(b["attributes"]["GlobalId"], "0Bld0000000000000000B1");
    assert!(b["attributes"].get("Name").is_none(), "cut name must be omitted, not truncated");
}

#[test]
fn scanner_dropped_missing_semicolon_containers_are_blocked_and_named_15026() {
    // Sole building missing ';': refusal names #41, its type, and byte offset.
    let sole_no_semi = base_model(None).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        "#41 /* dropped */ = IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$)",
    );
    let err = try_export_cityjson(sole_no_semi.as_bytes(), &CityJsonOptions::default()).unwrap_err();
    assert!(
        err.reason.contains("Entity #41")
            && err.reason.contains("IfcBuilding")
            && err.reason.contains("at byte "),
        "refusal should name scanner-dropped building #41 with type and offset: {err}"
    );

    // Two buildings, first missing ';': second exports, descendants excluded, warning names #41.
    let first_no_semi = base_model(Some(false)).replace(
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
        "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$)",
    );
    let (out, doc) = export(&first_no_semi);
    assert_eq!((out.buildings, out.city_objects), (1, 1), "{:?}", out.warnings);
    assert!(doc["CityObjects"].get("3Bld2ndBuilding0000002").is_some());
    assert!(doc["CityObjects"].get("0Wal0000000000000000W1").is_none());
    assert!(
        !warned(&out, "outside every IfcBuilding"),
        "must not miscount scanner-dropped building's descendants: {:?}",
        out.warnings
    );
    assert!(
        out.warnings
            .iter()
            .any(|w| w.contains("Entity #41") && w.contains("IfcBuilding") && w.contains("at byte ")),
        "warning must name scanner-dropped building #41 with type and offset: {:?}",
        out.warnings
    );

    // Sole site missing ';': refusal names #40 and IfcSite.
    let site_no_semi = base_model(None).replace(
        "#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);",
        "#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$)",
    );
    let err = try_export_cityjson(site_no_semi.as_bytes(), &CityJsonOptions::default()).unwrap_err();
    assert!(
        err.reason.contains("Entity #40") && err.reason.contains("IfcSite"),
        "refusal should name scanner-dropped site #40: {err}"
    );

    // Storey missing ';': building exports without storey/wall, warning names #42 and IfcBuildingStorey.
    let storey_no_semi = base_model(None).replace(
        "#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,1.5);",
        "#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,1.5)",
    );
    let (out, doc) = export(&storey_no_semi);
    assert_eq!((out.buildings, out.city_objects), (1, 1), "{:?}", out.warnings);
    assert!(doc["CityObjects"].get("0Sty0000000000000000T1").is_none());
    assert!(doc["CityObjects"].get("0Wal0000000000000000W1").is_none());
    assert!(
        out.warnings
            .iter()
            .any(|w| w.contains("Entity #42") && w.contains("IfcBuildingStorey") && w.contains("at byte ")),
        "warning must name scanner-dropped storey #42: {:?}",
        out.warnings
    );

    // Valid row is preserved even if a later duplicate id is missing ';'.
    let dup_valid = base_model(None).replace(
        "ENDSEC;\nEND-ISO",
        "#41=IFCBUILDING('DupBroken000000000000B1',$,'Broken',$,$,#31,$,$,.ELEMENT.,$,$,$)\nENDSEC;\nEND-ISO",
    );
    let (out, doc) = export(&dup_valid);
    assert_eq!((out.buildings, out.city_objects), (1, 3), "{:?}", out.warnings);
    assert_eq!(doc["CityObjects"]["0Bld0000000000000000B1"]["attributes"]["Name"], "Main");
    assert!(!warned(&out, "Entity #41"), "valid #41 must not be warned as blocked: {:?}", out.warnings);
}

#[test]
fn container_warnings_follow_file_order_across_refused_and_broken_15026() {
    // #40 (refused site) < #41 (missing ';' building) < #301 (refused second building).
    let mixed = base_model(Some(false))
        .replace(
            "#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);",
            &format!("#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,${});", wide()),
        )
        .replace(
            "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);",
            "#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$)",
        )
        .replace(
            "#301=IFCBUILDING('3Bld2ndBuilding0000002',$,'Annex',$,$,#300,$,$,.ELEMENT.,$,$,$);",
            &format!("#301=IFCBUILDING('3Bld2ndBuilding0000002',$,'Annex',$,$,#300,$,$,.ELEMENT.,$,$,${});", wide()),
        );
    let (out, _) = export(&mixed);
    assert_eq!((out.buildings, out.city_objects), (1, 1), "{:?}", out.warnings);
    assert!(!warned(&out, "outside every IfcBuilding"), "{:?}", out.warnings);
    let pos = |needle: &str, ty: &str| {
        out.warnings
            .iter()
            .position(|w| w.contains(needle) && w.contains(ty))
            .unwrap_or_else(|| panic!("missing warning for {needle} ({ty}): {:?}", out.warnings))
    };
    let i40 = pos("Entity #40", "IfcSite");
    let i41 = pos("Entity #41", "IfcBuilding");
    let i301 = pos("Entity #301", "IfcBuilding");
    assert!(i40 < i41 && i41 < i301, "warnings must be in file order: {:?}", out.warnings);
}
