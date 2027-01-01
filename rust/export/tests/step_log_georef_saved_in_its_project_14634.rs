// SPDX-License-Identifier: MPL-2.0
//! #14634: a georeference saved into a file with several projects is written,
//! and reads back, in the length unit of the project it belongs to. The twin
//! of `georef-saved-in-its-project-14634.test.ts`.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use ifc_lite_processing::{process, Features, ProcessingRequest};
use serde_json::Value;

const ORDERS: [(&str, &str); 2] = [("m", "mm"), ("mm", "m")];
const EDITED: [f64; 4] = [2_600_010.0, 1_200_020.0, 430.0, 1.0];

fn metres(unit: &str) -> f64 {
    if unit == "mm" { 0.001 } else { 1.0 }
}

struct Shape<'a> {
    a: &'a str,
    /// `None`: project B declares no length unit, so it is in the first project's.
    b: Option<&'a str>,
    /// The context of an `IfcMapConversion` in the file, if any.
    conversion_on: Option<&'a str>,
    /// The objects the set is attached to.
    hosts: &'a str,
    /// With an `ePSet_ProjectedCRS` that names metres.
    crs_set: bool,
}

fn sets_only<'a>(a: &'a str, b: &'a str) -> Shape<'a> {
    Shape { a, b: Some(b), conversion_on: None, hosts: "#140", crs_set: false }
}

/// Project A (context #10) in `a`, then project B (context #110, site #140)
/// in `b` with an `ePSet_MapConversion` on its site.
fn file(shape: &Shape<'_>) -> String {
    let si = |unit: &str| format!("IFCSIUNIT(*,.LENGTHUNIT.,{},.METRE.)", if unit == "mm" { ".MILLI." } else { "$" });
    let own = metres(shape.b.unwrap_or(shape.a));
    let offset = |m: f64| format!("{:?}", if shape.crs_set { m } else { (m / own).round() });
    let mut lines = vec![
        "#1=IFCPROJECT('0ProjectA0000000000001',$,'A',$,$,$,$,(#10),#2);".to_string(),
        format!("#2=IFCUNITASSIGNMENT((#3));\n#3={};", si(shape.a)),
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n#11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#40=IFCSITE('0SiteA0000000000000001',$,'Site A',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n#41=IFCRELAGGREGATES('0AggregatesA000000001',$,$,$,#1,(#40));".into(),
        format!("#101=IFCPROJECT('0ProjectB0000000000001',$,'B',$,$,$,$,(#110),{});", if shape.b.is_some() { "#102" } else { "$" }),
        shape.b.map_or(String::new(), |b| format!("#102=IFCUNITASSIGNMENT((#103));\n#103={};", si(b))),
        "#110=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        "#140=IFCSITE('0SiteB0000000000000001',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n#141=IFCRELAGGREGATES('0AggregatesB000000001',$,$,$,#101,(#140));".into(),
        // In no project: it says nothing about whose set it carries.
        "#142=IFCBUILDINGELEMENTPROXY('0Orphan000000000000001',$,'Orphan',$,$,$,$,$,$);".into(),
        format!("#150=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE({}),$);", offset(2_600_000.0)),
        format!("#151=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE({}),$);", offset(1_200_000.0)),
        format!("#152=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE({}),$);", offset(400.0)),
        format!("#153=IFCPROPERTYSINGLEVALUE('Scale',$,IFCREAL({:?}),$);", if shape.crs_set { own } else { 1.0 }),
        "#154=IFCPROPERTYSET('0ConversionB000000001',$,'ePSet_MapConversion',$,(#150,#151,#152,#153));".into(),
        format!("#155=IFCRELDEFINESBYPROPERTIES('0ConversionRelB000001',$,$,$,({}),#154);", shape.hosts),
    ];
    if shape.crs_set {
        lines.push("#160=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);\n#161=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);\n#162=IFCPROPERTYSET('0ProjectedCrsB0000001',$,'ePSet_ProjectedCRS',$,(#160,#161));\n#163=IFCRELDEFINESBYPROPERTIES('0ProjectedRelB0000001',$,$,$,(#140),#162);".into());
    }
    if let Some(context) = shape.conversion_on {
        let local = if context == "#10" { metres(shape.a) } else { own };
        lines.push(format!(
            "#130=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#131);\n#131=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#132=IFCMAPCONVERSION({context},#130,2600000.,1200000.,400.,$,$,{local:?});"
        ));
    }
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n")
    )
}

/// The saved file, and the warnings about its georeference.
fn save(text: &str, scale: Option<f64>) -> (String, Vec<String>) {
    save_after("", text, scale)
}

/// [`save`] in a session that also made the edits `mutations`.
fn save_after(mutations: &str, text: &str, scale: Option<f64>) -> (String, Vec<String>) {
    let scale = scale.map_or(String::new(), |scale| format!(",\"scale\":{scale}"));
    let crs = if scale.is_empty() { "" } else { "\"projectedCRS\":{\"name\":\"EPSG:2056\",\"mapUnit\":\"METRE\"}," };
    let log = format!("{{\"mutations\":[{mutations}],\"georefMutations\":{{{crs}\"mapConversion\":{{\"eastings\":2600010,\"northings\":1200020,\"orthogonalHeight\":430{scale}}}}}}}");
    let (text, stats) = export_step_with_log(text.as_bytes(), &StepOptions::default(), &MutationLog::from_json(&log).expect("edits")).expect("export");
    (text, stats.warnings)
}

/// Where the georeference `text` reads as places the model: offsets in metres,
/// and metres on the map per metre of the model. `file_unit` is project A's.
fn place(text: &str, file_unit: f64) -> [f64; 4] {
    let request = ProcessingRequest::default().features(Features::default().properties(false));
    let metadata = serde_json::to_value(process(text.as_bytes(), &request, &mut ()).metadata).expect("metadata");
    assert_eq!(metadata.get("georeferencing_units_refused").filter(|id| !id.is_null()), None, "{text}");
    let geo = |name: &str| metadata["georeferencing"][name].as_f64();
    let stated = |name: &str| geo(name).unwrap_or_else(|| panic!("no {name} in {}", metadata["georeferencing"]));
    let local = metadata.get("georeferencing_length_unit_scale").and_then(Value::as_f64).unwrap_or(file_unit);
    let map = geo("map_unit_scale").unwrap_or(local);
    [stated("eastings") * map, stated("northings") * map, stated("orthogonal_height") * map, stated("scale") * map / local].map(|v| (v * 1e6).round() / 1e6)
}

/// The place the written `IfcMapConversion` states, and, with that record and
/// its CRS taken out again, the one the property sets state.
fn reread(text: &str, file_unit: f64) -> ([f64; 4], [f64; 4]) {
    let sets: Vec<&str> = text.lines().filter(|line| !line.contains("=IFCMAPCONVERSION(") && !line.contains("=IFCPROJECTEDCRS(")).collect();
    (place(text, file_unit), place(&sets.join("\n"), file_unit))
}

#[test]
fn property_sets_of_the_second_project_are_saved_in_its_unit_14634() {
    for (a, b) in ORDERS {
        for hosts in ["#140", "#142,#140", "#101"] {
            for crs_set in [false, true] {
                let (text, warnings) = save(&file(&Shape { hosts, crs_set, ..sets_only(a, b) }), Some(metres(b)));
                assert!(warnings.is_empty(), "{warnings:?}");
                assert!(text.contains("=IFCMAPCONVERSION(#110,"), "{a} then {b}, {hosts}: {text}");
                assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}, {hosts}, {crs_set}\n{text}");
            }
        }
    }
}

#[test]
fn a_conversion_of_the_first_project_and_a_set_of_the_second_say_the_same_place_14634() {
    for (a, b) in ORDERS {
        for crs_set in [false, true] {
            let (text, warnings) = save(&file(&Shape { conversion_on: Some("#10"), crs_set, ..sets_only(a, b) }), None);
            assert!(warnings.is_empty(), "{warnings:?}");
            assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}, {crs_set}\n{text}");
        }
    }
}

/// The site, and so its set, moved to the first project in this session.
#[test]
fn a_set_on_a_moved_site_is_saved_in_the_unit_of_its_new_project_14634() {
    let move_site = [
        r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":141,"attributeName":"@4","newValue":"#1"}"##,
        r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":41,"attributeName":"@5","newValue":["#40","#140"]},{"type":"DELETE_ENTITY","entityId":141}"##,
    ];
    for (a, b) in ORDERS {
        for (mutations, crs_set) in [(move_site[0], false), (move_site[0], true), (move_site[1], false), (move_site[1], true)] {
            let (text, warnings) = save_after(mutations, &file(&Shape { conversion_on: Some("#10"), crs_set, ..sets_only(a, b) }), Some(metres(a)));
            assert!(warnings.is_empty(), "{warnings:?}");
            assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}, {crs_set}\n{text}");
        }
    }
}

/// The host states every value, Scale included, in the unit of the project the
/// opened file names, so a moved site must not take the new map conversion
/// with it. Its set is stated in the unit it is now read in.
#[test]
fn sets_on_a_moved_site_leave_the_new_conversion_in_its_project_14634() {
    let move_site = r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":141,"attributeName":"@4","newValue":"#1"}"##;
    for (a, b) in ORDERS {
        for crs_set in [false, true] {
            let (text, warnings) = save_after(move_site, &file(&Shape { crs_set, ..sets_only(a, b) }), Some(metres(b)));
            assert!(warnings.is_empty(), "{warnings:?}");
            assert!(text.contains("=IFCMAPCONVERSION(#110,"), "{a} then {b}: {text}");
            assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}, {crs_set}\n{text}");
        }
    }
}

/// The context the project has once the session exchanged them.
#[test]
fn values_in_the_unit_of_a_deleted_project_stay_in_it_or_are_not_written_14634() {
    let delete = |ids: &[u32]| ids.iter().map(|id| format!("{{\"type\":\"DELETE_ENTITY\",\"entityId\":{id}}}")).collect::<Vec<_>>().join(",");
    let bare = |shape: &Shape<'_>| file(shape).lines().filter(|line| !line.starts_with("#154=") && !line.starts_with("#155=")).collect::<Vec<_>>().join("\n");
    // The save also reports the relationships that named the deleted project.
    let silent = |warnings: &[String]| !warnings.iter().any(|w| w.contains("IfcMapConversion"));
    for (a, b) in ORDERS {
        let (text, warnings) = save_after(&delete(&[1]), &file(&sets_only(a, b)), Some(metres(b)));
        assert!(silent(&warnings), "{warnings:?}");
        assert_eq!(reread(&text, metres(b)), (EDITED, EDITED), "{a} then {b}");
        // With its contexts left behind, with them gone, and for a georeference of its own.
        let none = bare(&sets_only(a, b));
        for (source, unit, ids) in [(&none, a, &[1][..]), (&none, a, &[1, 10]), (&file(&sets_only(a, b)), b, &[101])] {
            let (text, warnings) = save_after(&delete(ids), source, Some(metres(unit)));
            assert!(!text.contains("IFCMAPCONVERSION("), "{text}");
            assert!(warnings.iter().any(|w| w.contains("an IfcProject this session deleted")), "{warnings:?}");
        }
        // A project in the same unit, or in none of its own beside metres, takes them as before.
        for other in [Some(a), None].into_iter().filter(|other| a == "m" || other.is_some()) {
            let (text, warnings) = save_after(&delete(&[1]), &bare(&Shape { b: other, ..sets_only(a, b) }), Some(metres(a)));
            assert!(silent(&warnings), "{warnings:?}");
            assert!(text.contains("IFCMAPCONVERSION(#10,"), "{text}");
        }
    }
}

#[test]
fn exchanged_contexts_are_taken_from_their_new_project_14634() {
    let swap = r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":1,"attributeName":"@7","newValue":["#110"]},{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":101,"attributeName":"@7","newValue":["#10"]}"##;
    for (a, b) in ORDERS {
        let (text, warnings) = save_after(swap, &file(&sets_only(a, b)), Some(metres(b)));
        assert!(warnings.is_empty(), "{warnings:?}");
        assert!(text.contains("=IFCMAPCONVERSION(#10,"), "{a} then {b}: {text}");
        assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}\n{text}");
        // No georeference yet: the values are in the unit of the first project, which now has the other context.
        let bare: Vec<String> = file(&sets_only(a, b)).lines().filter(|line| !line.starts_with("#154=") && !line.starts_with("#155=")).map(str::to_string).collect();
        let (text, _) = save_after(swap, &bare.join("\n"), Some(metres(a)));
        assert!(text.contains("=IFCMAPCONVERSION(#110,"), "{a} then {b}: {text}");
        assert_eq!(place(&text, metres(a)), EDITED, "{a} then {b}\n{text}");
    }
}

#[test]
fn a_set_named_in_a_definition_set_is_saved_in_its_project_14634() {
    for (a, b) in ORDERS {
        for definitions in ["IFCPROPERTYSETDEFINITIONSET((#154))", "IFCPROPERTYSETDEFINITIONSET((#170,#154))", "(#170,#154)"] {
            let named = |text: String| text.replace("(#140),#154);", &format!("(#140),{definitions});\n#170=IFCPROPERTYSET('0OtherB000000000000001',$,'Pset_Other',$,(#153));"));
            let (text, warnings) = save(&named(file(&Shape { conversion_on: Some("#10"), ..sets_only(a, b) })), None);
            assert!(warnings.is_empty(), "{warnings:?}");
            assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}, {definitions}\n{text}");
            let (text, _) = save(&named(file(&sets_only(a, b))), Some(metres(b)));
            assert!(text.contains("=IFCMAPCONVERSION(#110,"), "{a} then {b}, {definitions}: {text}");
            assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}, {definitions}\n{text}");
        }
    }
}

#[test]
fn a_second_project_without_a_length_unit_is_saved_in_the_first_ones_14634() {
    let (text, warnings) = save(&file(&Shape { b: None, conversion_on: Some("#110"), ..sets_only("mm", "mm") }), None);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(reread(&text, 0.001), (EDITED, EDITED), "{text}");
}

#[test]
fn projects_in_the_same_unit_are_saved_on_the_first_context_14634() {
    for unit in ["m", "mm"] {
        let (text, _) = save(&file(&sets_only(unit, unit)), Some(metres(unit)));
        assert!(text.contains("=IFCMAPCONVERSION(#10,"), "{text}");
        assert_eq!(reread(&text, metres(unit)), (EDITED, EDITED), "{text}");
    }
}

#[test]
fn a_second_project_without_a_context_gets_no_conversion_on_the_first_ones_14634() {
    let text = file(&sets_only("m", "mm")).replace("(#110),#102", "$,#102").replace("#110=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);\n", "");
    let (text, warnings) = save(&text, Some(0.001));
    assert!(!text.contains("IFCMAPCONVERSION("), "{text}");
    // There is a context, of the other project: the reason is its unit.
    assert!(warnings.iter().any(|w| w.contains("differs from that of the georeference")), "{warnings:?}");
    // No georeference yet, and only the second project has a context; then none at all.
    let bare: Vec<String> = file(&sets_only("m", "mm")).replace("(#10),#2)", "$,#2)").lines().filter(|line| !["#10=", "#154=", "#155="].iter().any(|id| line.starts_with(id))).map(str::to_string).collect();
    let none: Vec<String> = bare.iter().filter(|line| !line.starts_with("#110=")).map(|line| line.replace("(#110),#102)", "$,#102)")).collect();
    for (lines, reason) in [(bare, "differs from that of the georeference"), (none, "no IfcGeometricRepresentationContext is available")] {
        let (text, warnings) = save(&lines.join("\n"), Some(1.0));
        assert!(!text.contains("IFCMAPCONVERSION("), "{text}");
        assert!(warnings.iter().any(|w| w.contains(reason)), "{warnings:?}");
    }
}

/// B's plain set, which readers prefer, without a height, and A's scaled set
/// with one: A's cannot complete B's, and each says the place in its own unit.
#[test]
fn a_set_in_each_project_is_saved_in_its_own_unit_14634() {
    for (a, b) in ORDERS {
        let in_a = |m: f64| format!("{:?}", (m / metres(a)).round());
        let scaled = format!(
            "#50=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE({}),$);\n#51=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE({}),$);\n#54=IFCPROPERTYSET('0ConversionA000000001',$,'ePSet_MapConversionScaled',$,(#50,#51));\n#55=IFCRELDEFINESBYPROPERTIES('0ConversionRelA000001',$,$,$,(#40),#54);\n#101=IFCPROJECT",
            in_a(2_600_000.0), in_a(400.0)
        );
        let text = file(&sets_only(a, b)).replace("#101=IFCPROJECT", &scaled).replace("(#150,#151,#152,#153)", "(#150,#151,#153)");
        let (text, warnings) = save(&text, Some(metres(b)));
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(reread(&text, metres(a)), (EDITED, EDITED), "{a} then {b}\n{text}");
        // A's set, with B's taken out.
        let own: Vec<&str> = text.lines().filter(|line| !["#154=", "#155=", "#101="].iter().any(|id| line.starts_with(id))).collect();
        let [easting, _, height, _] = reread(&own.join("\n"), metres(a)).1;
        assert_eq!([easting, height], [EDITED[0], EDITED[2]], "{a} then {b}\n{text}");
    }
}

#[test]
fn a_set_named_with_leading_zeros_is_saved_in_its_project_14634() {
    let text = file(&Shape { conversion_on: Some("#10"), ..sets_only("m", "mm") }).replace("(#140),#154);", "(#140),#000154);");
    let (text, _) = save(&text, None);
    assert_eq!(reread(&text, 1.0), (EDITED, EDITED), "{text}");
}
