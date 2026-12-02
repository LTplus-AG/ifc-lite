// SPDX-License-Identifier: MPL-2.0
use super::{explicit_code, CrsDeclaration};

/// `name, description, datum, projection, zone` with blanks as absent.
fn crs(fields: [&str; 5]) -> CrsDeclaration {
    let opt = |s: &str| (!s.is_empty()).then(|| s.to_string());
    CrsDeclaration {
        name: fields[0].to_string(),
        description: opt(fields[1]),
        geodetic_datum: opt(fields[2]),
        map_projection: opt(fields[3]),
        map_zone: opt(fields[4]),
        ..CrsDeclaration::default()
    }
}

#[test]
fn every_spelling_that_states_a_code_resolves() {
    let cases: &[([&str; 5], u32, &str)] = &[
        // Name spelled as an EPSG identifier.
        (["EPSG:2056", "", "", "", ""], 2056, "Name"),
        (["epsg:2056", "", "", "", ""], 2056, "Name"),
        (["EPSG: 28992", "", "", "", ""], 28992, "Name"),
        (["EPSG 2056", "", "", "", ""], 2056, "Name"),
        (["EPSG::2056", "", "", "", ""], 2056, "Name"),
        (["urn:ogc:def:crs:EPSG::2056", "", "", "", ""], 2056, "Name"),
        (["urn:ogc:def:crs:EPSG:9.9.1:2056", "", "", "", ""], 2056, "Name"),
        (["http://www.opengis.net/def/crs/EPSG/0/2056", "", "", "", ""], 2056, "Name"),
        (["https://www.opengis.net/def/crs/EPSG/0/7415", "", "", "", ""], 7415, "Name"),
        // A bare number, qualified by MapProjection or Description.
        (["2056", "", "", "EPSG", ""], 2056, "Name, with MapProjection or Description 'EPSG'"),
        (["2056", "EPSG code", "", "", ""], 2056, "Name, with MapProjection or Description 'EPSG'"),
        // Bentley OpenRoads (fixture AB22): the code is in MapZone.
        (["NC83", "NAD83 North Carolina State Plane, Meter", "NAD83", "EPSG", "32119"], 32119, "MapProjection and MapZone"),
        (["NC83", "", "", "epsg", " 32119 "], 32119, "MapProjection and MapZone"),
        (["Local", "", "", "", "EPSG:2056"], 2056, "MapZone"),
        (["Local", "EPSG:2056", "", "", ""], 2056, "Description"),
        // UTM from projection, zone and datum.
        (["Site grid", "", "WGS84", "UTM", "32N"], 32632, "MapProjection, MapZone and GeodeticDatum (UTM)"),
        (["Site grid", "", "WGS 84", "UTM", "60 south"], 32760, "MapProjection, MapZone and GeodeticDatum (UTM)"),
        (["Site grid", "", "World Geodetic System 1984", "Universal Transverse Mercator", "zone 1 north"], 32601, "MapProjection, MapZone and GeodeticDatum (UTM)"),
        (["Site grid", "", "ETRS89", "UTM", "32N"], 25832, "MapProjection, MapZone and GeodeticDatum (UTM)"),
        (["Site grid", "", "EPSG:4258", "UTM zone 33N", ""], 25833, "MapProjection, MapZone and GeodeticDatum (UTM)"),
        (["Site grid", "", "NAD83", "UTM", "17N"], 26917, "MapProjection, MapZone and GeodeticDatum (UTM)"),
        // EPSG CRS names.
        (["WGS 84 / UTM zone 32N", "", "", "", ""], 32632, "Name (an EPSG CRS name)"),
        (["ETRS89 / UTM zone 32N", "", "", "", ""], 25832, "Name (an EPSG CRS name)"),
        (["nad83 /  utm zone 18n", "", "", "", ""], 26918, "Name (an EPSG CRS name)"),
        (["CH1903+ / LV95", "", "", "", ""], 2056, "Name (an EPSG CRS name)"),
        (["NAD83 / North Carolina", "", "", "", ""], 32119, "Name (an EPSG CRS name)"),
        // Several places stating the same code agree.
        (["EPSG:32632", "", "WGS 84", "UTM", "32N"], 32632, "Name, MapProjection, MapZone and GeodeticDatum (UTM)"),
        // Fixture linear-placement-of-signal: GeodeticDatum 'EPSG:4670' is
        // not one of the UTM datums, so only the Name states a code.
        (["EPSG:3065", "Istituto Geografico Militare 1995 (IGM95)", "EPSG:4670", "UTM", "33N"], 3065, "Name"),
        // buildingSMART samples: a Description that only starts with the code.
        (["EPSG:32760", "EPSG:32760 - WGS 84 / UTM zone 60S", "WGS 84", "", ""], 32760, "Name"),
    ];
    for (fields, code, source) in cases {
        let got = crs(*fields).epsg().unwrap_or_else(|reason| panic!("{fields:?}: {reason}"));
        assert_eq!((got.code, got.source.as_str()), (*code, *source), "{fields:?}");
    }
}

#[test]
fn nothing_is_guessed_from_a_label_or_an_incomplete_utm() {
    let cases: &[([&str; 5], &str)] = &[
        // AB22's Name alone: a label, not an EPSG name.
        (["NC83", "", "", "", ""], "does not state an EPSG code"),
        (["NC83", "NAD83 North Carolina State Plane, Meter", "NAD83", "", ""], "does not state an EPSG code"),
        (["2056", "", "", "", ""], "bare number"),
        (["EPSG2056", "", "", "", ""], "does not state"),
        (["EPSG:", "", "", "", ""], "does not state"),
        (["EPSG:12ab", "", "", "", ""], "does not state"),
        (["EPSG:0", "", "", "", ""], "does not state"),
        (["NC83", "", "", "EPSG", "North Carolina"], "MapZone 'North Carolina' is not a code"),
        // UTM without an unambiguous datum, hemisphere or EPSG code.
        (["Grid", "", "", "UTM", "32N"], "GeodeticDatum is not given"),
        (["Grid", "", "NAD83(2011)", "UTM", "17N"], "is not WGS 84, ETRS89 or NAD83"),
        (["Grid", "", "WSG84", "UTM", "33N"], "is not WGS 84, ETRS89 or NAD83"),
        (["Grid", "", "WGS84", "UTM", "32"], "hemisphere"),
        (["Grid", "", "WGS84", "UTM", "32U"], "hemisphere"),
        (["Grid", "", "WGS84", "UTM", "61N"], "hemisphere"),
        (["Grid", "", "ETRS89", "UTM", "32 south"], "ETRS89 has no EPSG UTM CRS for zone 32S"),
        // `S` may be the latitude band 32-40°N, not the south.
        (["Grid", "", "WGS84", "UTM", "33S"], "hemisphere"),
        (["Grid", "", "ETRS89", "UTM", "38N"], "ETRS89 has no EPSG UTM CRS"),
        (["Grid", "", "NAD83", "UTM", "25N"], "NAD83 has no EPSG UTM CRS"),
        (["ETRS89 / UTM zone 32N (N-E)", "", "", "", ""], "does not state"),
        (["Grid", "", "WGS84", "Transverse Mercator", "33N"], "does not state"),
    ];
    for (fields, reason) in cases {
        let err = crs(*fields).epsg().map(|e| e.code).expect_err(&format!("{fields:?}"));
        assert!(err.contains(reason), "{fields:?}: {err}");
    }
}

/// Without a code spelled in the Name, places that disagree leave the CRS
/// unresolved: none is picked.
#[test]
fn places_that_disagree_without_a_name_code_leave_the_crs_unresolved() {
    let cases: &[[&str; 5]] = &[
        ["WGS 84 / UTM zone 32N", "", "ETRS89", "UTM", "32N"],
        ["Grid", "EPSG:32632", "ETRS89", "UTM", "32N"],
        ["Grid", "EPSG:2056", "", "EPSG", "21781"],
        ["2056", "", "", "EPSG", "21781"],
        ["CH1903+ / LV95", "EPSG:21781", "", "", ""],
    ];
    for fields in cases {
        let err = crs(*fields).epsg().map(|e| e.code).expect_err(&format!("{fields:?}"));
        assert!(err.contains("conflicting EPSG codes") && err.contains("none is picked"), "{fields:?}: {err}");
    }
}

/// A code the Name spells wins over every other place: the export keeps the
/// CRS it had when only the Name was read, and the other codes are reported.
#[test]
fn a_code_spelled_in_the_name_wins_and_reports_the_others() {
    let cases: &[([&str; 5], u32, &[&str])] = &[
        (["EPSG:2056", "", "", "EPSG", "21781"], 2056, &["MapProjection and MapZone says EPSG:21781"]),
        (["EPSG:25832", "", "WGS84", "UTM", "32N"], 25832, &["MapProjection, MapZone and GeodeticDatum (UTM) says EPSG:32632"]),
        (["urn:ogc:def:crs:EPSG::6339", "", "NAD83", "UTM", "10N"], 6339, &["MapProjection, MapZone and GeodeticDatum (UTM) says EPSG:26910"]),
        (["EPSG:2056", "EPSG:21781", "", "", "EPSG:4326"], 2056, &["Description says EPSG:21781", "MapZone says EPSG:4326"]),
        (["EPSG:2056+5728", "", "", "", "EPSG:21781+5728"], 2056, &["MapZone says EPSG:21781"]),
    ];
    for (fields, code, overruled) in cases {
        let got = crs(*fields).epsg().unwrap_or_else(|reason| panic!("{fields:?}: {reason}"));
        assert_eq!((got.code, got.from_name, got.source.as_str()), (*code, true, "Name"), "{fields:?}");
        assert_eq!(got.overruled, *overruled, "{fields:?}");
    }
    // Agreeing places are not reported.
    assert!(crs(["EPSG:32632", "", "WGS 84", "UTM", "32N"]).epsg().unwrap().overruled.is_empty());
}

#[test]
fn well_known_text_states_its_own_top_level_code() {
    let with = |name: &str, wkt: &str| CrsDeclaration { name: name.to_string(), well_known_text: Some(wkt.to_string()), ..CrsDeclaration::default() };
    let wkt2 = r#"PROJCRS["CH1903+ / LV95",BASEGEOGCRS["CH1903+",DATUM["CH1903+",ELLIPSOID["Bessel 1841",6377397.155,299.1528128],ID["EPSG",6150]],ID["EPSG",4150]],CONVERSION["Swiss Oblique Mercator 1995",METHOD["Hotine Oblique Mercator (variant B)",ID["EPSG",9815]]],CS[Cartesian,2],ID["EPSG",2056]]"#;
    let wkt1 = r#"PROJCS["NAD83 / North Carolina",GEOGCS["NAD83",DATUM["North_American_Datum_1983",AUTHORITY["EPSG","6269"]],AUTHORITY["EPSG","4269"]],PROJECTION["Lambert_Conformal_Conic_2SP"],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AUTHORITY["EPSG","32119"]]"#;
    let got = with("Site", wkt2).epsg().unwrap();
    assert_eq!((got.code, got.source.as_str()), (2056, "IfcWellKnownText"));
    // AB22's Name with a WKT1 definition beside its MapZone: they agree.
    let mut ab22 = with("NC83", wkt1);
    ab22.map_projection = Some("EPSG".to_string());
    ab22.map_zone = Some("32119".to_string());
    assert_eq!(ab22.epsg().unwrap().code, 32119);
    // No top-level identifier: nothing from the nested ones.
    let bare = r#"PROJCS["x",GEOGCS["y",AUTHORITY["EPSG","4326"]]]"#;
    assert!(with("Site", bare).epsg().is_err());
    // A WKT whose own code differs from the Name: the Name wins.
    let named = with("EPSG:21781", wkt2).epsg().unwrap();
    assert_eq!((named.code, named.overruled), (21781, vec!["IfcWellKnownText says EPSG:2056".to_string()]));
    // From a label, it does not.
    assert!(with("Site", wkt2).epsg().is_ok());
    let mut labelled = with("Site", wkt2);
    labelled.map_zone = Some("EPSG:21781".to_string());
    assert!(labelled.epsg().unwrap_err().contains("conflicting"));
    // A compound or geographic WKT is not a projected CRS.
    let compound = r#"COMPOUNDCRS["CH1903+ / LV95 + LN02 height",PROJCRS["x",ID["EPSG",2056]],ID["EPSG",2056]]"#;
    assert!(with("Site", compound).epsg().unwrap_err().contains("not a projected CRS"));
}

#[test]
fn compound_names_resolve_to_their_horizontal_part() {
    let got = crs(["EPSG:2056+5728", "", "", "", ""]).epsg().unwrap();
    assert_eq!((got.code, got.compound), (2056, true));
    // `+` in a datum name is not a compound.
    let got = crs(["CH1903+ / LV95", "", "", "", ""]).epsg().unwrap();
    assert_eq!((got.code, got.compound), (2056, false));
}

#[test]
fn explicit_codes() {
    assert_eq!(explicit_code("EPSG:2056+5728"), Some((2056, true)));
    assert_eq!(explicit_code("urn:ogc:def:crs:EPSG:0:2056"), Some((2056, false)));
    assert_eq!(explicit_code("EPSG:2056 (LV95)"), None);
}

/// Only a Name that spells the code counts as read from the Name: a bare
/// number qualified by MapProjection still gets a note on where it came from.
#[test]
fn from_name_is_only_an_explicit_name() {
    assert!(crs(["EPSG:2056", "", "", "EPSG", "2056"]).epsg().unwrap().from_name);
    assert!(!crs(["2056", "", "", "EPSG", ""]).epsg().unwrap().from_name);
    assert!(!crs(["NC83", "", "", "EPSG", "32119"]).epsg().unwrap().from_name);
}

/// A compound URN, or a compound code outside Name, is still compound; a
/// compound URN whose horizontal part is not EPSG states no EPSG code; a
/// Description that only mentions EPSG does not qualify a bare Name.
#[test]
fn compound_outside_name_and_description_that_only_mentions_epsg() {
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728"), Some((2056, true)));
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720"), None);
    let got = crs(["SWEREF", "", "", "", "EPSG:3006+5613"]).epsg().unwrap();
    assert_eq!((got.code, got.compound), (3006, true));
    assert!(crs(["2056", "local grid, not EPSG", "", "", ""]).epsg().is_err());
    assert!(crs(["2056", "converted from EPSG 21781", "", "", ""]).epsg().is_err());
}

/// #12200 review: an identifier inside a Description or MapZone remark is
/// not a CRS claim; only a value that is wholly an identifier is.
#[test]
fn a_remark_mentioning_an_identifier_is_not_a_claim() {
    let got = crs(["EPSG:2056", "Converted from urn:ogc:def:crs:EPSG::21781", "", "", ""]).epsg().unwrap();
    assert_eq!((got.code, got.overruled.len()), (2056, 0));
    let got = crs(["NC83", "see https://www.opengis.net/def/crs/EPSG/0/2056", "", "EPSG", "32119"]).epsg().unwrap();
    assert_eq!((got.code, got.overruled.len()), (32119, 0));
    assert_eq!(crs(["Grid", "urn:ogc:def:crs:EPSG::2056", "", "", ""]).epsg().unwrap().code, 2056);
    // A value that starts with one identifier and mentions another states
    // neither; in a Name the remark costs the Name its code.
    for remark in ["EPSG:2056 was urn:ogc:def:crs:EPSG::21781", "EPSG:2056 see http://www.opengis.net/def/crs/EPSG/0/21781", "urn:ogc:def:crs:EPSG::2056 ex urn:ogc:def:crs:EPSG::21781"] {
        assert_eq!(explicit_code(remark), None, "{remark}");
        let got = crs(["EPSG:2056", remark, "", "", ""]).epsg().unwrap();
        assert_eq!((got.code, got.overruled.len()), (2056, 0), "{remark}");
    }
    let got = crs(["EPSG:2056 ex urn:ogc:def:crs:EPSG::21781", "", "", "EPSG", "2056"]).epsg().unwrap();
    assert_eq!((got.code, got.from_name), (2056, false));
    // A scheme-less OGC URL is still an identifier.
    assert_eq!(crs(["Site grid", "", "", "", "www.opengis.net/def/crs/EPSG/0/2056"]).epsg().unwrap().code, 2056);
    assert_eq!(explicit_code("urn:ogc:def:crs:EPSG:2056"), Some((2056, false)));
    // An identifier after a different one, or after a word, in a remark.
    for remark in ["http://www.opengis.net/def/crs/EPSG/0/2056 was urn:ogc:def:crs:EPSG::21781", "urn:ogc:def:crs:OGC:1.3:CRS84 ex urn:ogc:def:crs:EPSG::2056"] {
        assert_eq!(crs(["Grid", remark, "", "", ""]).epsg().map(|e| e.code), Err(crs(["Grid", "", "", "", ""]).epsg().unwrap_err()), "{remark}");
    }
    // `EPSG` followed by a URN or URL is that URN or URL.
    assert_eq!(explicit_code("EPSG: urn:ogc:def:crs:EPSG::2056"), Some((2056, false)));
    assert_eq!(explicit_code("EPSG http://www.opengis.net/def/crs/EPSG/0/2056"), Some((2056, false)));
    // A comma after a single URN is not a compound.
    assert_eq!(explicit_code("urn:ogc:def:crs:EPSG::2056,LV95"), None);
    assert_eq!(explicit_code("urn:ogc:def:crs:EPSG::2056, ex urn:ogc:def:crs:EPSG::21781"), None);
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728"), Some((2056, true)));
}

/// Local CodeRabbit review of #12200, one case per finding.
#[test]
fn coderabbit_cli_findings() {
    // NAD83 UTM CRSs outside 26901-26923 (EPSG dataset 12.054).
    for (zone, code) in [("24N", 9712), ("59N", 3372), ("60N", 3373)] {
        assert_eq!(crs(["Grid", "", "NAD83", "UTM", zone]).epsg().unwrap().code, code, "{zone}");
    }
    assert_eq!(crs(["NAD83 / UTM zone 59N", "", "", "", ""]).epsg().unwrap().code, 3372);
    assert!(crs(["Grid", "", "NAD83", "UTM", "25N"]).epsg().is_err());
    // A compound suffix in a Description must be one whole vertical code.
    let got = crs(["CH1903+ / LV95", "EPSG:21781+5728 (previous CRS)", "", "", ""]).epsg().unwrap();
    assert_eq!((got.code, got.overruled.len()), (2056, 0));
    assert_eq!(crs(["Grid", "EPSG:21781+5728", "", "", ""]).epsg().map(|e| (e.code, e.compound)), Ok((21781, true)));
    assert!(crs(["Grid", "EPSG:21781+", "", "", ""]).epsg().is_err());
    // A zone is one number: `3.2N` is not zone 32.
    assert!(crs(["Grid", "", "WGS84", "UTM", "3.2N"]).epsg().is_err());
    // #12200 review: a signed zone is no zone.
    for signed in ["-32N", "+32N", "zone -32N", "- 32N", "\u{2212}32N", "\u{2013}32N"] {
        assert!(crs(["Grid", "", "WGS84", "UTM", signed]).epsg().unwrap_err().contains("unsigned"), "{signed}");
    }
    // A hyphen joining words is no sign.
    assert_eq!(crs(["Grid", "", "WGS84", "UTM", "Zone-32N"]).epsg().unwrap().code, 32632);
    assert_eq!(crs(["Grid", "", "WGS84", "UTM-32N", ""]).epsg().unwrap().code, 32632);
    assert_eq!(crs(["Grid", "", "WGS84", "UTM", "32 N"]).epsg().unwrap().code, 32632);
    assert_eq!(crs(["Grid", "", "WGS84", "UTM", "zone 32 north"]).epsg().unwrap().code, 32632);
    // A compound URN is checked to its end.
    let got = crs(["CH1903+ / LV95", "urn:ogc:def:crs,crs:EPSG::21781,crs:EPSG::5728 used previously", "", "", ""]).epsg().unwrap();
    assert_eq!((got.code, got.overruled.len()), (2056, 0));
    assert_eq!(crs(["Grid", "urn:ogc:def:crs,crs:EPSG::21781,crs:EPSG::5728", "", "", ""]).epsg().map(|e| (e.code, e.compound)), Ok((21781, true)));
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:EPSG::2056,"), None);
    // The version slot is optional, the vertical part may carry its
    // authority, and an EPSG component needs a code. No spelling, in a Name
    // either, may be followed by a remark: a Name that mentions an earlier
    // CRS does not overrule a correct MapZone.
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:EPSG:2056,crs:EPSG:5728"), Some((2056, true)));
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728 x"), None);
    let got = crs(["urn:ogc:def:crs,crs:EPSG::21781,crs:EPSG::5728 used previously", "", "", "EPSG", "2056"]).epsg().unwrap();
    assert_eq!((got.code, got.from_name), (2056, false));
    assert_eq!(crs(["Grid", "", "", "", "EPSG:2056+EPSG:5728"]).epsg().map(|e| (e.code, e.compound)), Ok((2056, true)));
    assert!(crs(["Grid", "urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::junk", "", "", ""]).epsg().is_err());
}

/// #12200: a compound URN whose horizontal part is not EPSG states no code,
/// and the reason says why (main read its vertical EPSG:5720 as the map CRS).
#[test]
fn a_compound_urn_led_by_another_authority_says_why_it_states_no_code() {
    let err = crs(["urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720", "", "", "", ""]).epsg().unwrap_err();
    assert!(err.contains("compound URN whose first (horizontal) component is not an EPSG CRS"), "{err}");
    // Other failures do not get that reason.
    for other in ["urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::junk", "urn:ogc:def:crs,crs:IGNF::LAMB93,crs:IGNF::NGF"] {
        let err = crs([other, "", "", "", ""]).epsg().unwrap_err();
        assert!(!err.contains("compound URN"), "{other}: {err}");
    }
    // Forms main resolved still resolve: spaces after commas, and a lone
    // component (main: 2056 for the lone one; the spaced one now gives the
    // horizontal 2056 where main gave the vertical 5728).
    assert_eq!(explicit_code("urn:ogc:def:crs, crs:EPSG::2056, crs:EPSG::5728"), Some((2056, true)));
    assert_eq!(explicit_code("urn:ogc:def:crs,crs:EPSG::2056"), Some((2056, false)));
}

/// #12200 local CodeRabbit: inputs that used to give a wrong (vertical or
/// remark) code now give none.
#[test]
fn inputs_that_gave_a_wrong_code_give_none() {
    // An `EPSG:` prefix before a compound URN led by another authority.
    let err = crs(["EPSG: urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720", "", "", "", ""]).epsg().unwrap_err();
    assert!(err.contains("does not state an EPSG code"), "{err}");
    assert_eq!(explicit_code("x urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720"), None);
    // ... while an `EPSG:` prefix before an EPSG-led compound URN still reads it.
    assert_eq!(explicit_code("EPSG: urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728"), Some((2056, true)));
    // A projected WKT followed by a separate vertical CRS.
    let mut wkt = crs(["Site", "", "", "", ""]);
    wkt.well_known_text = Some(r#"PROJCRS["x",BASEGEOGCRS["y",ID["EPSG",4326]]] VERTCRS["h",ID["EPSG",5783]]"#.to_string());
    assert!(wkt.epsg().is_err());
    wkt.well_known_text = Some(r#"PROJCRS["x",ID["EPSG",2056]] VERTCRS["h",ID["EPSG",5783]]"#.to_string());
    assert_eq!(wkt.epsg().unwrap().code, 2056);
    // A remark in a Description URN's version slot.
    let got = crs(["Grid", "urn:ogc:def:crs:EPSG: retired grid, see code:21781", "", "EPSG", "2056"]).epsg().unwrap();
    assert_eq!((got.code, got.overruled.len()), (2056, 0));
    assert_eq!(crs(["Grid", "urn:ogc:def:crs:EPSG:9.9.1:2056", "", "", ""]).epsg().unwrap().code, 2056);
    // The same remark in a Name, whose code would win: no code (main: 21781).
    let got = crs(["urn:ogc:def:crs:EPSG:2056 (was:21781)", "", "", "EPSG", "2056"]).epsg().unwrap();
    assert_eq!((got.code, got.from_name), (2056, false));
}

/// The forms #12200 deferred: each resolves, or says why it does not.
#[test]
fn forms_deferred_from_12200() {
    // A UTM zone written only in MapProjection, long or short.
    for projection in ["Universal Transverse Mercator zone 32N", "universal transverse mercator 32 north", "UTM zone 32N", "UTM 32N"] {
        let got = crs(["Grid", "", "WGS 84", projection, ""]).epsg().unwrap_or_else(|reason| panic!("{projection}: {reason}"));
        assert_eq!((got.code, got.source.as_str()), (32632, "MapProjection, MapZone and GeodeticDatum (UTM)"), "{projection}");
    }
    assert_eq!(crs(["Grid", "", "ETRS89", "Universal Transverse Mercator zone 33N", ""]).epsg().unwrap().code, 25833);
    // A lone `S` is still the MGRS band, not the south.
    assert!(crs(["Grid", "", "WGS 84", "Universal Transverse Mercator zone 33S", ""]).epsg().unwrap_err().contains("hemisphere"));
    // MapProjection and MapZone naming different zones: two claims, so
    // neither is picked, and another place does not break the tie.
    for (projection, zone) in [("UTM zone 33N", "32N"), ("Universal Transverse Mercator zone 32N", "32 south")] {
        let err = crs(["Grid", "", "WGS 84", projection, zone]).epsg().unwrap_err();
        assert!(err.contains("conflicting EPSG codes") && err.contains("MapProjection's own zone"), "{projection} / {zone}: {err}");
        let err = crs(["Grid", "EPSG:32632", "WGS 84", projection, zone]).epsg().unwrap_err();
        assert!(err.contains("conflicting EPSG codes"), "{projection} / {zone}: {err}");
    }
    // A Name code still wins, and reports the projection's zone too.
    let got = crs(["EPSG:2056", "", "WGS 84", "UTM zone 33N", "32N"]).epsg().unwrap();
    assert_eq!(got.overruled, ["MapProjection, MapZone and GeodeticDatum (UTM) says EPSG:32632", "MapProjection's own zone and GeodeticDatum (UTM) says EPSG:32633"]);
    // A projection zone the datum has no code for: no UTM code, and no other
    // place resolves the CRS past the contradiction; a Name code still does.
    let err = crs(["Grid", "", "ETRS89", "UTM zone 38N", "32N"]).epsg().unwrap_err();
    assert!(err.contains("does not state") && err.contains("name different UTM zones"), "{err}");
    let err = crs(["Grid", "EPSG:25832", "ETRS89", "UTM zone 38N", "32N"]).epsg().unwrap_err();
    assert!(err.contains("conflicting EPSG codes") && err.contains("name different UTM zones"), "{err}");
    assert_eq!(crs(["EPSG:25832", "", "ETRS89", "UTM zone 38N", "32N"]).epsg().unwrap().code, 25832);
    // CodeRabbit (local, #12360): without a usable datum the zones still
    // contradict, so another place does not resolve past them.
    for datum in ["", "NAD83(2011)"] {
        let err = crs(["Grid", "EPSG:32632", datum, "UTM zone 33N", "32N"]).epsg().unwrap_err();
        assert!(err.contains("name different UTM zones"), "{datum}: {err}");
    }
    assert_eq!(crs(["Grid", "EPSG:32632", "", "UTM zone 32N", "32N"]).epsg().unwrap().code, 32632);
    // ... in either order: MapZone's zone without a code blocks the same way.
    let err = crs(["Grid", "EPSG:25832", "ETRS89", "UTM zone 32N", "38N"]).epsg().unwrap_err();
    assert!(err.contains("conflicting EPSG codes") && err.contains("name different UTM zones"), "{err}");
    // ... while the same zone in both agrees.
    assert_eq!(crs(["Grid", "", "WGS 84", "UTM zone 32N", "32 north"]).epsg().unwrap().code, 32632);

    // The same top-level WKT identifier given twice is one code.
    let with = |wkt: &str| CrsDeclaration { name: "Site".to_string(), well_known_text: Some(wkt.to_string()), ..CrsDeclaration::default() };
    let twice = r#"PROJCRS["CH1903+ / LV95",BASEGEOGCRS["CH1903+",ID["EPSG",4150]],ID["EPSG",2056],ID["EPSG",2056,9]]"#;
    assert_eq!(with(twice).epsg().unwrap().code, 2056);
    let wkt1 = r#"PROJCS["x",GEOGCS["y",AUTHORITY["EPSG","4326"]],AUTHORITY["EPSG","32632"],AUTHORITY["EPSG","32632"]]"#;
    assert_eq!(with(wkt1).epsg().unwrap().code, 32632);
    // Different ones, in either order, are still refused.
    for several in [r#"PROJCRS["x",ID["EPSG",2056],ID["EPSG",21781]]"#, r#"PROJCRS["x",ID["EPSG",2056],ID["EPSG",21781],ID["EPSG",2056]]"#] {
        assert!(with(several).epsg().unwrap_err().contains("several top-level identifiers"), "{several}");
    }

    // A compound URN after other text in a Name stays unresolved, and says
    // why: the text may name an earlier CRS, and a Name code wins.
    for name in ["was urn:ogc:def:crs,crs:EPSG::21781,crs:EPSG::5728", "LV95 urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728"] {
        let err = crs([name, "", "", "", ""]).epsg().unwrap_err();
        assert!(err.contains("compound URN after other text"), "{name}: {err}");
        // A correct MapZone beside it is read, not overruled.
        let got = crs([name, "", "", "EPSG", "2056"]).epsg().unwrap();
        assert_eq!((got.code, got.from_name, got.overruled.len()), (2056, false, 0), "{name}");
    }
    // Led by another authority, wherever it sits, it says that instead.
    let err = crs(["x urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720", "", "", "", ""]).epsg().unwrap_err();
    assert!(err.contains("first (horizontal) component is not an EPSG CRS"), "{err}");
    // An `EPSG:` prefix is not other text.
    let err = crs(["EPSG: urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720", "", "", "", ""]).epsg().unwrap_err();
    assert!(!err.contains("after other text"), "{err}");
    // `EPSG` run into the URN is not that prefix.
    let err = crs(["EPSGurn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728", "", "", "", ""]).epsg().unwrap_err();
    assert!(err.contains("after other text"), "{err}");
}
