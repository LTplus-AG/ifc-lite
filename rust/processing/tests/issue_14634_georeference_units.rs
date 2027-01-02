// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the server answer names the length unit of a later project its
//! georeference belongs to, and guesses nothing when that project's units
//! cannot be read. The TS twin is `georef-later-project-14634.test.ts`.
//! Read through the serialised metadata, as a client of the server does.

use ifc_lite_processing::{extract_georeferencing, process, Georeferencing, ProcessingRequest};

const LATER: u32 = 1_000_000;

/// One project in `unit` (`m`, `mm`, `none`, `unreadable`) with plane-angle
/// unit `angle` (`degree`, `radian`, `none`, `unreadable`), georeferenced by
/// `georef` (`conversion`, `epset`, `site`, `rigid`, `none`).
fn project(index: u32, unit: &str, georef: &str, angle: &str) -> String {
    let id = |n: u32| format!("#{}", n + index * LATER);
    let mut units = Vec::new();
    match unit {
        "m" => units.push(format!("{}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);", id(3))),
        "mm" => units.push(format!("{}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);", id(3))),
        "unreadable" => units.push(format!("{}=IFCCONVERSIONBASEDUNIT({},.LENGTHUNIT.,'ROD',{});", id(3), id(9), id(999))),
        _ => {}
    }
    match angle {
        "degree" => units.push(format!(
            "{}=IFCCONVERSIONBASEDUNIT({},.PLANEANGLEUNIT.,'DEGREE',{});\n{}=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),{});\n{}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
            id(4), id(9), id(8), id(8), id(7), id(7)
        )),
        "radian" => units.push(format!("{}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);", id(4))),
        "unreadable" => units.push(format!("{}=IFCCONVERSIONBASEDUNIT({},.PLANEANGLEUNIT.,'GRADIAN',{});", id(4), id(9), id(998))),
        _ => {}
    }
    let listed: Vec<String> = [(unit != "none").then(|| id(3)), (angle != "none").then(|| id(4))].into_iter().flatten().collect();
    let in_unit = |m: f64| format!("{}.", if unit == "mm" { m * 1000.0 } else { m });
    let scale = if unit == "mm" { "0.001" } else { "1." };
    let site = if georef == "site" { format!("(47,30,0,0),(8,15,0,0),{}", in_unit(400.0)) } else { "$,$,$".into() };
    let mut lines = vec![
        // A project that declares no unit at all saves `$`: an empty assignment is not one.
        format!("{}=IFCPROJECT('{index}project0000000000000',$,'P',$,$,$,$,({}),{});", id(1), id(10), if listed.is_empty() { "$".to_string() } else { id(2) }),
        if listed.is_empty() { String::new() } else { format!("{}=IFCUNITASSIGNMENT(({}));", id(2), listed.join(",")) },
        units.join("\n"),
        format!("{}=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);", id(9)),
        format!("{}=IFCCARTESIANPOINT((0.,0.,0.));\n{}=IFCAXIS2PLACEMENT3D({},$,$);", id(5), id(6), id(5)),
        format!("{}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,{},$);", id(10), id(6)),
        format!("{}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,{},$,.MODEL_VIEW.,$);", id(11), id(10)),
        format!("{}=IFCSITE('{index}site0000000000000000',$,'S',$,$,$,$,$,.ELEMENT.,{site},$,$);", id(20)),
        format!("{}=IFCRELAGGREGATES('{index}aggregates00000000000',$,$,$,{},({}));", id(21), id(1), id(20)),
    ];
    match georef {
        "conversion" => lines.push(format!(
            "{}=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,{});\n{}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n{}=IFCMAPCONVERSION({},{},2600000.,1200000.,400.,$,$,{scale});",
            id(30), id(31), id(31), id(32), id(11), id(30)
        )),
        "epset" => lines.push(format!(
            "{}=IFCPROPERTYSET('{index}mapconversion00000000',$,'ePSet_MapConversion',$,({},{}));\n{}=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE({}),$);\n{}=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE({}),$);\n{}=IFCPROPERTYSET('{index}projectedcrs000000000',$,'ePSet_ProjectedCRS',$,({}));\n{}=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);\n{}=IFCRELDEFINESBYPROPERTIES('{index}defines0000000000000',$,$,$,({}),{});",
            id(40), id(41), id(42), id(41), in_unit(2_600_000.0), id(42), in_unit(1_200_000.0), id(45), id(46), id(46), id(47), id(20), id(40)
        )),
        "rigid" => {
            let (lon, lat) = if angle == "radian" { (0.15, 0.8) } else { (8.594366926962348, 45.83662361046586) };
            lines.push(format!(
                "{}=IFCGEOGRAPHICCRS('EPSG:4326',$,'WGS84',$,$,$);\n{}=IFCRIGIDOPERATION({},{},IFCPLANEANGLEMEASURE({lon}),IFCPLANEANGLEMEASURE({lat}),0.);",
                id(50), id(51), id(10), id(50)
            ));
        }
        _ => {}
    }
    lines.join("\n")
}

fn file(projects: &[String]) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('g','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n", projects.join("\n"))
}

/// What the answer says of the units of the georeference's project.
#[derive(Debug, Default, PartialEq)]
struct Units {
    length_unit_scale: Option<f64>,
    refused: Option<u32>,
}

fn answer(projects: &[String]) -> (Georeferencing, Units) {
    let text = file(projects);
    let response = process(text.as_bytes(), &ProcessingRequest::default(), &mut ());
    let metadata = serde_json::to_value(&response.metadata).expect("metadata");
    let geo: Georeferencing = serde_json::from_value(metadata["georeferencing"].clone()).expect("georeferencing");
    assert_eq!(extract_georeferencing(&text).as_ref(), Some(&geo));
    let units = Units {
        length_unit_scale: metadata["georeferencing_length_unit_scale"].as_f64(),
        refused: metadata["georeferencing_units_refused"].as_u64().map(|id| id as u32),
    };
    (geo, units)
}

#[test]
fn a_later_projects_georeference_names_its_length_unit_14634() {
    for georef in ["conversion", "epset"] {
        let (_, alone) = answer(&[project(0, "mm", georef, "none")]);
        assert_eq!(alone.length_unit_scale, None, "{georef}");
        for (first, later, scale) in [("m", "mm", 0.001), ("mm", "m", 1.0)] {
            let (joined, units) = answer(&[project(0, first, "none", "none"), project(1, later, georef, "none")]);
            assert_eq!(units.length_unit_scale, Some(scale), "{georef}: {first} then {later}");
            assert_eq!(units.refused, None);
            let (own, _) = answer(&[project(0, later, georef, "none")]);
            assert_eq!((joined.eastings, joined.scale), (own.eastings, own.scale), "{georef}");
        }
    }
    let (site, units) = answer(&[project(0, "m", "none", "none"), project(1, "mm", "site", "none")]);
    assert_eq!((site.source.as_deref(), units.length_unit_scale), (Some("siteLocation"), Some(0.001)));
}

#[test]
fn the_same_unit_or_one_project_adds_nothing_14634() {
    for projects in [
        vec![project(0, "mm", "conversion", "none")],
        vec![project(0, "mm", "none", "none"), project(1, "mm", "conversion", "none")],
        vec![project(0, "m", "none", "none"), project(1, "none", "conversion", "none")],
    ] {
        let (geo, units) = answer(&projects);
        assert_eq!(units, Units::default());
        assert_eq!(geo.source.as_deref(), Some("mapConversion"));
    }
}

#[test]
fn an_unreadable_owner_unit_places_nothing_and_keeps_the_crs_14634() {
    for georef in ["conversion", "epset"] {
        let (geo, units) = answer(&[project(0, "m", "site", "none"), project(1, "unreadable", georef, "none")]);
        assert_eq!(units.refused, Some(LATER + 1), "{georef}");
        assert_eq!((geo.source.as_deref(), geo.eastings, geo.northings), (None, 0.0, 0.0), "{georef}");
        assert_eq!(geo.crs_name.as_deref(), Some("EPSG:2056"), "{georef}");
    }
    let (site, units) = answer(&[project(0, "m", "none", "none"), project(1, "unreadable", "site", "none")]);
    assert_eq!((site.source.as_deref(), site.orthogonal_height, units.refused), (Some("siteLocation"), 0.0, Some(LATER + 1)));
}

#[test]
fn a_later_rigid_operation_reads_the_plane_angle_unit_of_its_project_14634() {
    let place = |(geo, _): (Georeferencing, Units)| [(geo.eastings * 1e9).round(), (geo.northings * 1e9).round()];
    let expected = [8_594_366_927.0, 45_836_623_610.0];
    // Its own unit.
    assert_eq!(place(answer(&[project(0, "m", "none", "degree"), project(1, "m", "rigid", "radian")])), expected);
    assert_eq!(place(answer(&[project(0, "m", "none", "radian"), project(1, "m", "rigid", "degree")])), expected);
    // None declared: the first project's, as for its objects.
    assert_eq!(place(answer(&[project(0, "m", "none", "degree"), project(1, "m", "rigid", "none")])), expected);
    // One that cannot be read: nothing placed, the CRS kept, the first project's site not taken instead.
    let (geo, units) = answer(&[project(0, "m", "site", "degree"), project(1, "m", "rigid", "unreadable")]);
    assert_eq!((geo.source.as_deref(), units.refused), (None, Some(LATER + 1)));
    assert_eq!(geo.crs_name.as_deref(), Some("EPSG:4326"));
}

/// A unit reference to no record may be the plane-angle unit: radians would
/// be a guess. For the entities and for the property sets.
#[test]
fn a_rigid_operation_beside_a_dangling_unit_places_nothing_14634() {
    let id = |n: u32| n + LATER;
    let dangling = |text: String| {
        let out = text.replace(&format!("(#{},#{})", id(3), id(4)), &format!("(#{},#{})", id(3), id(999)));
        assert_ne!(out, text);
        out
    };
    let sets = |angle_unit: &str| {
        let (unit, member) = if angle_unit.is_empty() { (String::new(), String::new()) } else {
            (format!("\n#{}=IFCPROPERTYSINGLEVALUE('AngleUnit',$,{angle_unit},$);", id(65)), format!(",#{}", id(65)))
        };
        format!(
            "#{}=IFCPROPERTYSET('1rigidset0000000000000',$,'ePSet_RigidOperation',$,(#{},#{}));\n#{}=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(0.15),$);\n#{}=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(0.8),$);\n#{}=IFCPROPERTYSET('1geographicset000000000',$,'ePSet_GeographicCRS',$,(#{}{member}));\n#{}=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);{unit}\n#{}=IFCRELDEFINESBYPROPERTIES('1rigidrel0000000000000',$,$,$,(#{}),#{});",
            id(60), id(61), id(62), id(61), id(62), id(63), id(64), id(64), id(66), id(20), id(60)
        )
    };
    let first = || project(0, "m", "site", "degree");
    for later in [vec![dangling(project(1, "m", "rigid", "radian"))], vec![dangling(project(1, "m", "none", "radian")), sets("")]] {
        let (geo, units) = answer(&[vec![first()], later].concat());
        assert_eq!((geo.source.as_deref(), geo.eastings, units.refused), (None, 0.0, Some(LATER + 1)));
        assert_eq!(geo.crs_name.as_deref(), Some("EPSG:4326"));
    }
    // A unit stated for the coordinates themselves needs none of the project.
    let (geo, units) = answer(&[first(), dangling(project(1, "m", "none", "degree")), sets("IFCLABEL('RADIAN')")]);
    assert_eq!(((geo.eastings * 1e9).round(), units.refused), (8_594_366_927.0, None));
}

/// Attached to an object in no project first: the next object tells whose the set is.
#[test]
fn an_object_in_no_project_is_passed_over_14634() {
    let orphan = "#77=IFCBUILDINGELEMENTPROXY('0orphan000000000000000',$,'O',$,$,$,$,$,$);";
    // The objects the relationship attaches the set to.
    let site = format!("(#{}),#{});", LATER + 20, LATER + 40);
    for (first, later, scale) in [("m", "mm", 0.001), ("mm", "m", 1.0)] {
        let set = project(1, later, "epset", "none");
        // In the same relationship, and in one of its own before it.
        let mixed = set.replace(&site, &format!("(#77,#{}),#{});", LATER + 20, LATER + 40));
        let before = format!("#78=IFCRELDEFINESBYPROPERTIES('0orphanrel0000000000000',$,$,$,(#77),#{});\n{set}", LATER + 40);
        for text in [mixed, before] {
            let (_, units) = answer(&[project(0, first, "none", "none"), orphan.to_string(), text]);
            assert_eq!(units.length_unit_scale, Some(scale), "{first} then {later}");
        }
        // Attached to nothing in a project: the first project's unit, as before.
        let (_, units) = answer(&[project(0, first, "none", "none"), orphan.to_string(), set.replace(&site, &format!("(#77),#{});", LATER + 40))]);
        assert_eq!(units, Units::default());
    }
}

/// The first project's unreadable length unit is not the second project's.
#[test]
fn an_unreadable_first_unit_is_not_the_later_projects_14634() {
    let first = || project(0, "unreadable", "none", "none");
    // None declared: nothing is refused, and no scale is named.
    let (geo, units) = answer(&[first(), project(1, "none", "conversion", "none")]);
    assert_eq!((geo.source.as_deref(), geo.eastings, units), (Some("mapConversion"), 2_600_000.0, Units::default()));
    // Metres declared: named, though equal to the placeholder of the unit that cannot be read.
    for (later, scale) in [("m", 1.0), ("mm", 0.001)] {
        let (geo, units) = answer(&[first(), project(1, later, "conversion", "none")]);
        assert_eq!((geo.source.as_deref(), units.length_unit_scale, units.refused), (Some("mapConversion"), Some(scale), None), "{later}");
    }
}

/// With both operation sets, the plain one tells whose they are, as in the TS twin.
#[test]
fn the_plain_operation_set_names_the_project_14634() {
    let scaled = "#70=IFCPROPERTYSET('0scaled000000000000000',$,'ePSet_MapConversionScaled',$,(#71));\n#71=IFCPROPERTYSINGLEVALUE('FactorX',$,IFCREAL(1.),$);\n#72=IFCRELDEFINESBYPROPERTIES('0scaledrel000000000000',$,$,$,(#20),#70);";
    let (_, units) = answer(&[project(0, "m", "none", "none"), scaled.to_string(), project(1, "mm", "epset", "none")]);
    assert_eq!(units.length_unit_scale, Some(0.001));
}

/// A conversion factor that overflows is no unit either: the first project's
/// does not hide the later one's, and the later project's own is refused.
#[test]
fn an_overflowing_length_factor_is_unreadable_14634() {
    let overflow = |text: String, project: u32| {
        let id = |n: u32| n + project * LATER;
        let si = format!("#{}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);", id(3));
        assert!(text.contains(&si));
        text.replace(&si, &format!("#{}=IFCCONVERSIONBASEDUNIT(#{},.LENGTHUNIT.,'ROD',#{});\n#{}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E400),#{});\n#{}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);", id(3), id(9), id(91), id(91), id(92), id(92)))
    };
    let (geo, units) = answer(&[overflow(project(0, "m", "none", "none"), 0), project(1, "mm", "conversion", "none")]);
    assert_eq!((geo.eastings, units.length_unit_scale, units.refused), (2_600_000.0, Some(0.001), None));
    let (geo, units) = answer(&[project(0, "m", "none", "none"), overflow(project(1, "m", "conversion", "none"), 1)]);
    assert_eq!((geo.source, units.length_unit_scale, units.refused), (None, None, Some(LATER + 1)));
}

#[test]
fn a_property_set_named_with_leading_zeros_is_found_14634() {
    let set = project(1, "mm", "epset", "none");
    let padded = set.replace(&format!("),#{});", LATER + 40), &format!("),#000{});", LATER + 40));
    assert_ne!(padded, set);
    assert_eq!(answer(&[project(0, "m", "none", "none"), padded]).1.length_unit_scale, Some(0.001));
    for zero in ["#0", "#00"] {
        let text = set.replace(&format!("#{}=", LATER + 40), "#0=").replace(&format!("),#{});", LATER + 40), &format!("),{zero});"));
        assert!(text.contains("#0=IFCPROPERTYSET") && text.contains(&format!("),{zero});")));
        assert_eq!(answer(&[project(0, "m", "none", "none"), text]).1.length_unit_scale, Some(0.001), "{zero}");
    }
}

#[test]
fn a_property_set_named_in_a_definition_set_is_found_14634() {
    let set = project(1, "mm", "epset", "none");
    let (one, other) = (LATER + 40, LATER + 45);
    for definitions in [format!("IFCPROPERTYSETDEFINITIONSET((#{one}))"), format!("IFCPROPERTYSETDEFINITIONSET((#{other},#{one}))"), format!("(#{other},#{one})")] {
        let text = set.replace(&format!("),#{one});"), &format!("),{definitions});"));
        assert_ne!(text, set);
        assert_eq!(answer(&[project(0, "m", "none", "none"), text]).1.length_unit_scale, Some(0.001), "{definitions}");
    }
}

/// Lengths against a geographic CRS are refused for themselves: no angle unit
/// is missing, and the site of the first project places the file.
#[test]
fn sets_with_length_coordinates_need_no_angle_unit_14634() {
    let id = |n: u32| n + LATER;
    let sets = |measure: &str| format!(
        "#{}=IFCPROPERTYSET('1rigidset0000000000000',$,'ePSet_RigidOperation',$,(#{},#{}));\n#{}=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,{measure}(1.),$);\n#{}=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,{measure}(1.),$);\n#{}=IFCPROPERTYSET('1geographicset000000000',$,'ePSet_GeographicCRS',$,());\n#{}=IFCRELDEFINESBYPROPERTIES('1rigidrel0000000000000',$,$,$,(#{}),#{});",
        id(60), id(61), id(62), id(61), id(62), id(63), id(66), id(20), id(60)
    );
    let read = |angle: &str, measure: &str| {
        let (geo, units) = answer(&[project(0, "m", "site", "degree"), project(1, "m", "none", angle), sets(measure)]);
        (geo.source, units.refused)
    };
    for angle in ["radian", "unreadable"] {
        assert_eq!(read(angle, "IFCLENGTHMEASURE"), (Some("siteLocation".into()), None), "{angle}");
    }
    assert_eq!(read("unreadable", "IFCPLANEANGLEMEASURE"), (None, Some(LATER + 1)));
}

/// The plain set of the first project, in metres, states no northing; the
/// scaled set of the second one does, in its own unit.
#[test]
fn a_scaled_set_completes_the_plain_one_only_in_the_same_length_unit_14634() {
    let plain = "#40=IFCPROPERTYSET('0mapconversion00000000',$,'ePSet_MapConversion',$,(#41));\n#41=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);\n#47=IFCRELDEFINESBYPROPERTIES('0defines0000000000000',$,$,$,(#1),#40);";
    for (unit, northings) in [("mm", 0.0), ("m", 1_200_000.0)] {
        let scaled = project(1, unit, "epset", "none").replace("'ePSet_MapConversion'", "'ePSet_MapConversionScaled'");
        let (geo, units) = answer(&[project(0, "m", "none", "none"), plain.to_string(), scaled]);
        assert_eq!((geo.eastings, geo.northings, units), (2_600_000.0, northings, Units::default()), "{unit}");
    }
}
