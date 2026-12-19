// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for `georef.rs`.
//!
//! Split out per the repo convention for modules whose bulk is test code
//! (see `rust/export/src/geom.rs` / `geom_tests.rs`), which also keeps
//! `georef.rs` inside its module-size ratchet budget.

use super::*;

#[test]
fn georef_discovery_does_not_retain_unrelated_property_sets() {
    // Cold-load invariant: searching once for two georeferencing property sets
    // must not retain every other property set in the model's decoder cache.
    let mut source = String::from("DATA;\n");
    let mut types = Vec::new();
    for id in 1..=1000 {
        source.push_str(&format!("#{id}=IFCPROPERTYSET('g',$,'Unrelated',$,(#2001));\n"));
        types.push((id, IfcType::IfcPropertySet));
    }
    source.push_str("#1001=IFCPROPERTYSET('g',$,'ePsEt_MapConversion',$,(#2001));\n#2001=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(42.),$);\nENDSEC;");
    types.push((1001, IfcType::IfcPropertySet));
    let mut decoder = EntityDecoder::new(&source);
    let geo = GeoRefExtractor::extract(&mut decoder, &types).unwrap().unwrap();
    assert_eq!(geo.eastings, 42.0);
    assert_eq!(geo.source, Some(GeoRefSource::EPSetMapConversion));
    assert!(decoder.cache_size() <= 2, "only the selected set and its value should be retained");
    assert_eq!(decoder.decode_by_id(500).unwrap().get_string(2), Some("Unrelated"));
}

#[test]
fn test_georef_local_to_map() {
    let mut georef = GeoReference::new();
    georef.eastings = 500000.0;
    georef.northings = 5000000.0;
    georef.orthogonal_height = 100.0;

    let (e, n, h) = georef.local_to_map(10.0, 20.0, 5.0);
    assert!((e - 500010.0).abs() < 1e-10);
    assert!((n - 5000020.0).abs() < 1e-10);
    assert!((h - 105.0).abs() < 1e-10);
}

#[test]
fn test_georef_map_to_local() {
    let mut georef = GeoReference::new();
    georef.eastings = 500000.0;
    georef.northings = 5000000.0;
    georef.orthogonal_height = 100.0;

    let (x, y, z) = georef.map_to_local(500010.0, 5000020.0, 105.0);
    assert!((x - 10.0).abs() < 1e-10);
    assert!((y - 20.0).abs() < 1e-10);
    assert!((z - 5.0).abs() < 1e-10);
}

#[test]
fn test_georef_with_rotation() {
    let mut georef = GeoReference::new();
    georef.eastings = 0.0;
    georef.northings = 0.0;
    // 90 degree rotation
    georef.x_axis_abscissa = 0.0;
    georef.x_axis_ordinate = 1.0;

    let (e, n, _) = georef.local_to_map(10.0, 0.0, 0.0);
    // After 90 degree rotation: (10, 0) -> (0, 10)
    assert!(e.abs() < 1e-10);
    assert!((n - 10.0).abs() < 1e-10);
}

/// `local_to_map`'s rotation must be `e = cos*x - sin*y`, `n = sin*x +
/// cos*y` — a genuine 2D rotation, not `cos*x + sin*y` for both.
///
/// `test_georef_with_rotation` above uses `x_axis_ordinate` (sin) = 1
/// with `y = 0`, and `test_georef_local_to_map` uses `sin = 0` with a
/// nonzero `y` — in both, `cos*x - sin*y` and `cos*x + sin*y` are
/// numerically identical, so a `-` to `+` typo in the `e` term left both
/// green. Only a fixture with a non-axis-aligned rotation AND nonzero x
/// *and* y forces the two terms apart.
#[test]
fn test_georef_local_to_map_rotation_sign_is_a_true_rotation() {
    let mut georef = GeoReference::new();
    georef.eastings = 0.0;
    georef.northings = 0.0;
    // 45 degrees: cos == sin, so only the +/- distinguishes e from n.
    let c = std::f64::consts::FRAC_1_SQRT_2;
    georef.x_axis_abscissa = c;
    georef.x_axis_ordinate = c;

    let (e, n, _) = georef.local_to_map(10.0, 4.0, 0.0);
    assert!((e - c * 6.0).abs() < 1e-10, "e = cos*x - sin*y, got {e}");
    assert!((n - c * 14.0).abs() < 1e-10, "n = sin*x + cos*y, got {n}");
}

#[test]
fn test_georef_map_to_local_with_rotation_round_trips_local_to_map() {
    // `test_georef_with_rotation` above only exercises local_to_map, and
    // only with y=0 -- so it cannot catch a sign error in the sin_r*y
    // term (multiplied by zero either way). `test_georef_map_to_local`
    // only exercises the identity rotation (sin_r=0), so it cannot catch
    // a sign error in map_to_local's sin_r*dx / sin_r*dy terms either.
    // Pin map_to_local under a genuine rotation with BOTH local
    // coordinates nonzero, and cross-check it inverts local_to_map.
    let mut georef = GeoReference::new();
    georef.eastings = 500000.0;
    georef.northings = 4000000.0;
    georef.orthogonal_height = 50.0;
    georef.scale = 2.0;
    let angle = std::f64::consts::FRAC_PI_6; // 30 degrees
    georef.x_axis_abscissa = angle.cos();
    georef.x_axis_ordinate = angle.sin();

    let (lx, ly, lz) = (12.0, -7.0, 3.0);
    let (e, n, h) = georef.local_to_map(lx, ly, lz);
    let (x, y, z) = georef.map_to_local(e, n, h);

    assert!((x - lx).abs() < 1e-9, "map_to_local must invert local_to_map (x), got {x}");
    assert!((y - ly).abs() < 1e-9, "map_to_local must invert local_to_map (y), got {y}");
    assert!((z - lz).abs() < 1e-9, "map_to_local must invert local_to_map (z), got {z}");
}

/// The `-0` leniency (#3546 residual): a writer that signs a zero-magnitude
/// degree component of `IfcSite.RefLatitude`/`RefLongitude` (e.g. `(-0, 30,
/// 0)` for 0°30'S) must still land the site in the correct hemisphere.
///
/// Unlike the TS `parseFloat`-based tokenizer (which keeps IEEE-754 `-0`),
/// the Rust STEP tokenizer's `integer()` parses `-0` through
/// `lexical_core::parse::<i64>`, which has no negative-zero representation,
/// so `AttributeValue::Integer` never sees the sign at all —
/// `compound_plane_angle_to_degrees` alone cannot recover it.
/// `extract_from_site` closes the gap by re-scanning the entity's raw
/// record bytes for the literal `-0` token, without touching the shared
/// tokenizer. TS parity: the equivalent fixture in
/// `packages/parser/test/georef-extractor.test.ts`.
#[test]
fn test_extract_from_site_honours_negative_zero_degree_ref3546() {
    let ifc_content = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Test'),'2;1');
FILE_NAME('test.ifc','2024-01-01',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(-0,30,0),(-0,45,0),0.,$,$);
ENDSEC;
END-ISO-10303-21;
"#;

    let mut decoder = EntityDecoder::new(ifc_content);
    let entity_types = vec![(1u32, IfcType::IfcSite)];

    let georef = GeoRefExtractor::extract(&mut decoder, &entity_types)
        .expect("decode ok")
        .expect("legacy site georeference extracted");

    assert_eq!(georef.source, Some(GeoRefSource::SiteLocation));
    assert!(
        (georef.northings - (-0.5)).abs() < 1e-9,
        "expected northings -0.5 (0°30'S), got {}",
        georef.northings
    );
    assert!(
        (georef.eastings - (-0.75)).abs() < 1e-9,
        "expected eastings -0.75 (0°45'W), got {}",
        georef.eastings
    );
}

/// The leniency applies to every component, matching the TypeScript parser:
/// writers which carry a hemisphere sign on a zero-magnitude minute, second,
/// or millionth-second component must not have that sign discarded by the
/// Rust integer tokenizer.
#[test]
fn test_extract_from_site_honours_negative_zero_in_each_compound_angle_component_ref3546() {
    let cases = [
        // A negative-zero minute signs the following non-zero seconds.
        ("(0,-0,30)", -(30.0 / 3600.0)),
        // A negative-zero second signs the following non-zero millionths.
        ("(0,0,-0,30)", -(30.0 / 1_000_000.0 / 3600.0)),
        // A negative-zero millionth-second signs the preceding non-zero seconds.
        ("(0,0,30,-0)", -(30.0 / 3600.0)),
    ];

    for (angle, expected_northings) in cases {
        let ifc_content = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Test'),'2;1');\nFILE_NAME('test.ifc','2024-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,{angle},(14,28,0),0.,$,$);\nENDSEC;\nEND-ISO-10303-21;\n"
        );
        let mut decoder = EntityDecoder::new(&ifc_content);
        let georef = GeoRefExtractor::extract(&mut decoder, &[(1, IfcType::IfcSite)])
            .expect("decode ok")
            .expect("legacy site georeference extracted");

        assert!(
            (georef.northings - expected_northings).abs() < 1e-12,
            "{angle} should produce {expected_northings}, got {}",
            georef.northings
        );
    }
}

/// Control: the spec-canonical encoding (sign on the first NON-ZERO
/// component) must keep working exactly as before — the `-0` leniency must
/// never flip an already-correct sign.
#[test]
fn test_extract_from_site_canonical_negative_degree_unaffected() {
    let ifc_content = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Test'),'2;1');
FILE_NAME('test.ifc','2024-01-01',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(-50,2,20),(14,28,0),0.,$,$);
ENDSEC;
END-ISO-10303-21;
"#;

    let mut decoder = EntityDecoder::new(ifc_content);
    let entity_types = vec![(1u32, IfcType::IfcSite)];

    let georef = GeoRefExtractor::extract(&mut decoder, &entity_types)
        .expect("decode ok")
        .expect("legacy site georeference extracted");

    let expected_lat = -(50.0 + 2.0 / 60.0 + 20.0 / 3600.0);
    let expected_lon = 14.0 + 28.0 / 60.0;
    assert!((georef.northings - expected_lat).abs() < 1e-9);
    assert!((georef.eastings - expected_lon).abs() < 1e-9);
}

/// Adversarial: a `Name`/`Description` string containing a literal comma or
/// parenthesis must not throw off the raw-byte attribute-index walk that
/// recovers the `-0` sign — the walk must be quote-aware, not just counting
/// top-level commas blindly.
#[test]
fn test_extract_from_site_negative_zero_scan_ignores_commas_inside_quoted_strings() {
    let ifc_content = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Test'),'2;1');
FILE_NAME('test.ifc','2024-01-01',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSITE('1abc',$,'Site, (annex)',$,$,$,$,$,.ELEMENT.,(-0,30,0),(-0,45,0),0.,$,$);
ENDSEC;
END-ISO-10303-21;
"#;

    let mut decoder = EntityDecoder::new(ifc_content);
    let entity_types = vec![(1u32, IfcType::IfcSite)];

    let georef = GeoRefExtractor::extract(&mut decoder, &entity_types)
        .expect("decode ok")
        .expect("legacy site georeference extracted");

    assert!((georef.northings - (-0.5)).abs() < 1e-9);
    assert!((georef.eastings - (-0.75)).abs() < 1e-9);
}

/// #4687: a comment is trivia for the `-0` scan. A comma in one shifted
/// every later attribute, an apostrophe in one opened a string for the rest
/// of the record, and one beside the component hid the `-0`.
#[test]
fn issue_4687_negative_zero_scan_treats_comments_as_trivia() {
    for site in [
        "#1=IFCSITE('1abc',$,/* a, b */'Site',$,$,$,$,$,.ELEMENT.,(-0,30,0),(-0,45,0),0.,$,$);",
        "#1=IFCSITE('1abc',$,/* it's */'Site',$,$,$,$,$,.ELEMENT.,(-0,30,0),(-0,45,0),0.,$,$);",
        "#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(-0 /* deg */,30,0),( /* deg */ -0,45,0),0.,$,$);",
    ] {
        let ifc_content = format!("DATA;\n{site}\nENDSEC;\n");
        let mut decoder = EntityDecoder::new(&ifc_content);
        let georef = GeoRefExtractor::extract(&mut decoder, &[(1u32, IfcType::IfcSite)])
            .expect("decode ok")
            .expect("legacy site georeference extracted");
        assert!((georef.northings - (-0.5)).abs() < 1e-9, "{site}: {}", georef.northings);
        assert!((georef.eastings - (-0.75)).abs() < 1e-9, "{site}: {}", georef.eastings);
    }
}

fn ifc4x3_with_conversion(map_conversion_line: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Test'),'2;1');\nFILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n#4=IFCCARTESIANPOINT((0.,0.,0.));\n#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n#10=IFCPROJECTEDCRS('EPSG:32632',$,$,$,$,$,$);\n{map_conversion_line}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn extract_map_conversion(map_conversion_line: &str) -> Option<GeoReference> {
    // Both the plain and the Scaled spelling are classified as
    // `IfcMapConversion` by `GeoRefExtractor::candidate_type`; the decoder
    // reads the record's own attribute count either way.
    extract_map_conversion_as(map_conversion_line, IfcType::IfcMapConversion)
}

fn extract_map_conversion_as(map_conversion_line: &str, conversion_type: IfcType) -> Option<GeoReference> {
    let content = ifc4x3_with_conversion(map_conversion_line);
    let mut decoder = EntityDecoder::new(&content);
    let types = vec![(11u32, conversion_type), (10, IfcType::IfcProjectedCRS)];
    GeoRefExtractor::extract(&mut decoder, &types).expect("decode ok")
}

/// `IfcMapConversionScaled.FactorX/Y/Z` (attributes 8..10) are the only
/// reason the subtype exists and nothing read them: a feet-authored scaled
/// conversion (factors 0.3048, Scale absent) shipped a transform with
/// diagonal [1, 1, 1]. The existing scaled test uses factors of 1.0 and so
/// cannot tell "applied" from "ignored"; this one cannot pass either way.
#[test]
fn scaled_map_conversion_factors_scale_each_axis() {
    let geo = extract_map_conversion(
        "#11=IFCMAPCONVERSIONSCALED(#2,#10,1000.,2000.,42.,1.,0.,$,0.3048,0.3048,0.3048);",
    )
    .expect("scaled conversion is a georeference");

    assert_eq!((geo.factor_x, geo.factor_y, geo.factor_z), (0.3048, 0.3048, 0.3048));
    assert_eq!(geo.scale, 1.0, "the inherited uniform Scale stays at its default");

    let (e, n, h) = geo.local_to_map(10.0, 20.0, 5.0);
    assert!((e - 1003.048).abs() < 1e-9, "e = {e}");
    assert!((n - 2006.096).abs() < 1e-9, "n = {n}");
    assert!((h - 43.524).abs() < 1e-9, "h = {h}");

    let m = geo.to_matrix();
    assert!((m[0] - 0.3048).abs() < 1e-12 && (m[5] - 0.3048).abs() < 1e-12 && (m[10] - 0.3048).abs() < 1e-12,
        "matrix diagonal must carry the factors, got [{}, {}, {}]", m[0], m[5], m[10]);

    // Round trip through the inverse, per axis.
    let (x, y, z) = geo.map_to_local(e, n, h);
    assert!((x - 10.0).abs() < 1e-9 && (y - 20.0).abs() < 1e-9 && (z - 5.0).abs() < 1e-9);
}

/// Anisotropic factors under rotation: the factor is applied on the LOCAL
/// axis before the rotation, so with factor_x != factor_y the rotated
/// result differs from "rotate then scale". Pins the order.
#[test]
fn scaled_map_conversion_applies_factors_before_rotation() {
    // 90 degrees: local x maps onto map north.
    let geo = extract_map_conversion(
        "#11=IFCMAPCONVERSIONSCALED(#2,#10,0.,0.,0.,0.,1.,2.,3.,5.,7.);",
    )
    .expect("georeference");
    let (e, n, h) = geo.local_to_map(1.0, 1.0, 1.0);
    // x: 1 * 2 * 3 = 6 lands on north; y: 1 * 2 * 5 = 10 lands on -east.
    assert!((e + 10.0).abs() < 1e-9, "e = {e}");
    assert!((n - 6.0).abs() < 1e-9, "n = {n}");
    assert!((h - 14.0).abs() < 1e-9, "h = {h}");
    let (x, y, z) = geo.map_to_local(e, n, h);
    assert!((x - 1.0).abs() < 1e-9 && (y - 1.0).abs() < 1e-9 && (z - 1.0).abs() < 1e-9);
}

/// `GeoRefExtractor::extract` is public, and a caller that types the record
/// with `IfcType::from_str` hands it `IfcMapConversionScaled`, not the
/// supertype. Matching only `IfcMapConversion` dropped such a file to "no
/// georeferencing", factors and all.
#[test]
fn scaled_map_conversion_typed_as_its_own_type_is_extracted() {
    let geo = extract_map_conversion_as(
        "#11=IFCMAPCONVERSIONSCALED(#2,#10,1000.,2000.,42.,1.,0.,$,0.3048,0.3048,0.3048);",
        IfcType::from_str("IFCMAPCONVERSIONSCALED"),
    )
    .expect("a scaled conversion typed as itself is a georeference");
    assert_eq!(geo.source, Some(GeoRefSource::MapConversion));
    let (e, _, _) = geo.local_to_map(10.0, 20.0, 5.0);
    assert!((e - 1003.048).abs() < 1e-9, "factors applied, e = {e}");
}

/// A plain `IfcMapConversion` (eight attributes) leaves every factor at 1.0
/// and keeps the uniform-scale behaviour byte-for-byte.
#[test]
fn plain_map_conversion_keeps_unit_factors() {
    let geo = extract_map_conversion("#11=IFCMAPCONVERSION(#2,#10,1000.,2000.,42.,1.,0.,2.);")
        .expect("georeference");
    assert_eq!((geo.factor_x, geo.factor_y, geo.factor_z), (1.0, 1.0, 1.0));
    assert_eq!(geo.scale, 2.0);
    assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1020.0, 2040.0, 52.0));
}

/// A zero-length X-axis direction (`XAxisAbscissa = XAxisOrdinate = 0.`) must
/// reset to the identity direction, not pass through: used as cos/sin it
/// collapsed every local point to `(Eastings, Northings)`.
#[test]
fn zero_length_axis_direction_resets_to_identity() {
    let geo = extract_map_conversion("#11=IFCMAPCONVERSION(#2,#10,1000.,2000.,42.,0.,0.,1.);")
        .expect("georeference");
    assert_eq!((geo.x_axis_abscissa, geo.x_axis_ordinate), (1.0, 0.0));
    assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1010.0, 2020.0, 47.0));
    // Two distinct local points must map to two distinct map points.
    assert_ne!(geo.local_to_map(1.0, 0.0, 0.0), geo.local_to_map(2.0, 0.0, 0.0));

}

/// A component that overflows the double range (`1.0E999` parses to
/// infinity) refuses the WHOLE conversion, as the TS twin's
/// `extractMapConversion` does, instead of one component being replaced by
/// its default: an infinite abscissa used to divide into a NaN axis, and a
/// reset axis would still place the model with a rotation the file did not
/// state. The IfcProjectedCRS still claims georeferencing (TS: no
/// `transformMatrix`); without one, the IfcSite fallback runs.
#[test]
fn map_conversion_with_a_non_finite_component_is_refused_whole() {
    for slot in 2..=10 {
        let mut values = [
            "1000.", "2000.", "42.", "1.", "0.", "1.", "1.", "1.", "1.",
        ];
        values[slot - 2] = "1.0E999";
        let line = format!("#11=IFCMAPCONVERSIONSCALED(#2,#10,{});", values.join(","));
        let geo = extract_map_conversion(&line).expect("the IfcProjectedCRS still claims georeferencing");
        assert!(!geo.has_map_conversion, "slot {slot}: conversion must be refused");
        assert_eq!(geo.crs_name.as_deref(), Some("EPSG:32632"));
        assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (10.0, 20.0, 5.0), "slot {slot}");
    }

    // No IfcProjectedCRS in the candidate list: nothing else claims georeferencing.
    let content = ifc4x3_with_conversion(
        "#11=IFCMAPCONVERSION(#2,#10,1000.,2000.,42.,1.0E999,0.,1.);\n#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(51,30,0),(14,28,0),0.,$,$);",
    );
    let mut decoder = EntityDecoder::new(&content);
    let types = [(11u32, IfcType::IfcMapConversion), (1, IfcType::IfcSite)];
    let geo = GeoRefExtractor::extract(&mut decoder, &types)
        .expect("decode ok")
        .expect("with no CRS, the IfcSite fallback answers");
    assert_eq!(geo.source, Some(GeoRefSource::SiteLocation));
}

/// An explicit `Scale` of 0 collapsed every local point onto
/// `(Eastings, Northings)`, the same failure as a zero axis. A zero scaled-axis
/// factor has the same effect on that axis. Both reset to 1.0.
#[test]
fn zero_scale_or_factor_resets_to_one() {
    let geo = extract_map_conversion("#11=IFCMAPCONVERSION(#2,#10,1000.,2000.,42.,1.,0.,0.);")
        .expect("georeference");
    assert_eq!(geo.scale, 1.0);
    assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1010.0, 2020.0, 47.0));

    let geo = extract_map_conversion(
        "#11=IFCMAPCONVERSIONSCALED(#2,#10,1000.,2000.,42.,1.,0.,$,3.,0.,2.);",
    )
    .expect("georeference");
    assert_eq!((geo.factor_x, geo.factor_y, geo.factor_z), (3.0, 1.0, 2.0));
    assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1030.0, 2020.0, 52.0));
}

/// A rotation-only conversion (zero offsets, 30 degrees to grid north, no
/// `IfcProjectedCRS`) is a georeference: the TS twin reports one whenever a
/// map conversion parsed, and the value-based test dropped it.
#[test]
fn rotation_only_map_conversion_is_reported() {
    let content = ifc4x3_with_conversion(
        "#11=IFCMAPCONVERSION(#2,#12,0.,0.,0.,0.8660254037844387,0.5,1.);\n#12=IFCGEOGRAPHICCRS('EPSG:4326',$,$,$,$,$,$);",
    );
    let mut decoder = EntityDecoder::new(&content);
    // No CRS candidate, but the conversion's own TargetCRS is an
    // IfcGeographicCRS: the CRS read is the operation's target (TS parity),
    // so its Name is reported. This used to read only the first
    // IfcProjectedCRS candidate and left the name None.
    let geo = GeoRefExtractor::extract(&mut decoder, &[(11u32, IfcType::IfcMapConversion)])
        .expect("decode ok")
        .expect("a parsed map conversion is a georeference even with zero offsets");
    assert!(geo.has_map_conversion);
    assert_eq!(geo.crs_name.as_deref(), Some("EPSG:4326"));
    assert_eq!(geo.map_unit.as_deref(), Some("DEGREE"));
    assert!((geo.rotation().to_degrees() - 30.0).abs() < 1e-9);
}

/// A non-numeric component in a compound plane angle refuses the WHOLE
/// angle. Compacting the list first re-indexed `($,51,30,0)` as 51 deg 30
/// min and placed the site instead of skipping it.
#[test]
fn compound_plane_angle_with_non_numeric_component_is_refused() {
    let angles = ["($,51,30,0)", "(51,$,30,0)", "(51,30,$,0)", "(51,30,0,$)"];
    for angle in angles {
        let content = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Test'),'2;1');\nFILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,{angle},(14,28,0),0.,$,$);\nENDSEC;\nEND-ISO-10303-21;\n"
        );
        let mut decoder = EntityDecoder::new(&content);
        let geo = GeoRefExtractor::extract(&mut decoder, &[(1, IfcType::IfcSite)]).expect("decode ok");
        assert!(geo.is_none(), "{angle} must be refused, got {:?}", geo.map(|g| g.northings));
    }

    // Control: the numeric four-component form still resolves by position.
    let content = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Test'),'2;1');\nFILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(51,30,0,500000),(14,28,0),0.,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let mut decoder = EntityDecoder::new(content);
    let geo = GeoRefExtractor::extract(&mut decoder, &[(1, IfcType::IfcSite)])
        .expect("decode ok")
        .expect("numeric angle resolves");
    let expected = 51.0 + 30.0 / 60.0 + 0.5 / 3600.0;
    assert!((geo.northings - expected).abs() < 1e-12, "got {}", geo.northings);
}

/// A CRS the decoder cannot read declares nothing on its own: with no
/// conversion the site fallback still answers, as it did before a CRS-only
/// file started holding the fallbacks back. Beside a parsed conversion the
/// CRS may carry the MapUnit that scales it, so there it stays an error
/// (#4695).
#[test]
fn undecodable_projected_crs_blocks_nothing_without_a_conversion() {
    let file = |conversion: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Test'),'2;1');\nFILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,$,$);\n#2=IFCPROJECTEDCRS(%%%);\n{conversion}\n#4=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(51,30,0),(14,28,0),0.,$,$);\nENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    let content = file("");
    let mut decoder = EntityDecoder::new(&content);
    let types = [(2, IfcType::IfcProjectedCRS), (4, IfcType::IfcSite)];
    let geo = GeoRefExtractor::extract(&mut decoder, &types)
        .expect("an undecodable CRS alone is not an extraction error")
        .expect("the site fallback answers");
    assert_eq!(geo.source, Some(GeoRefSource::SiteLocation));

    let content = file("#3=IFCMAPCONVERSION(#1,#2,1000.,2000.,42.,1.,0.,1.);");
    let mut decoder = EntityDecoder::new(&content);
    let types = [
        (2, IfcType::IfcProjectedCRS),
        (3, IfcType::IfcMapConversion),
        (4, IfcType::IfcSite),
    ];
    assert!(GeoRefExtractor::extract(&mut decoder, &types).is_err());
}

/// #7678 (CORE-14): an ePSet_MapConversion offset the double range cannot hold
/// (`IFCLENGTHMEASURE(1.E400)`) used to be assigned straight in, so
/// `eastings == inf`, `has_georef() == true` and every `local_to_map` result
/// was infinite. It now refuses the placement whole, the rule the
/// IfcMapConversion path and the TS twin (`extractEPSetMapConversion`)
/// apply: with an ePSet_ProjectedCRS the CRS claim survives and there is no
/// offset; with no CRS the IfcSite fallback answers.
#[test]
fn epset_map_conversion_with_an_overflowing_offset_is_refused_whole() {
    let pset = |name: &str, literal: &str, crs: bool| {
        let mut s = format!(
            "DATA;\n#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(51,30,0),(14,28,0),0.,$,$);\n\
             #10=IFCPROPERTYSET('g',$,'ePSet_MapConversion',$,(#11,#12));\n\
             #11=IFCPROPERTYSINGLEVALUE('{name}',$,IFCLENGTHMEASURE({literal}),$);\n\
             #12=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(2000.),$);\n"
        );
        if crs {
            s.push_str("#20=IFCPROPERTYSET('h',$,'ePSet_ProjectedCRS',$,(#21));\n#21=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:32632'),$);\n");
        }
        s.push_str("ENDSEC;\n");
        s
    };
    let with_crs = [
        (1u32, IfcType::IfcSite),
        (10, IfcType::IfcPropertySet),
        (20, IfcType::IfcPropertySet),
    ];
    let types = &with_crs[..2];
    for name in ["Eastings", "Northings", "OrthogonalHeight", "XAxisAbscissa", "XAxisOrdinate", "Scale"] {
        for literal in ["1.E400", "-1.E400"] {
            let content = pset(name, literal, true);
            let mut decoder = EntityDecoder::new(&content);
            let geo = GeoRefExtractor::extract(&mut decoder, &with_crs)
                .expect("decode ok")
                .expect("the ePSet_ProjectedCRS still claims georeferencing");
            let case = format!("{name}={literal}");
            assert_eq!(geo.crs_name.as_deref(), Some("EPSG:32632"), "{case}");
            assert_eq!(geo.source, None, "{case}: no placement source");
            assert!(!geo.has_map_conversion, "{case}");
            assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (10.0, 20.0, 5.0), "{case}");

            let content = pset(name, literal, false);
            let mut decoder = EntityDecoder::new(&content);
            let geo = GeoRefExtractor::extract(&mut decoder, types)
                .expect("decode ok")
                .expect("with no CRS, the IfcSite fallback answers");
            assert_eq!(geo.source, Some(GeoRefSource::SiteLocation), "{case}");
            assert!(geo.eastings.is_finite() && geo.northings.is_finite(), "{case}");
        }
    }

    // Negative control: the same set with a finite Eastings is a placement.
    let content = pset("Eastings", "1000.", false);
    let mut decoder = EntityDecoder::new(&content);
    let geo = GeoRefExtractor::extract(&mut decoder, types).unwrap().unwrap();
    assert_eq!(geo.source, Some(GeoRefSource::EPSetMapConversion));
    assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1010.0, 2020.0, 5.0));
    // Only the six placement fields refuse, as in TS: an unrepresentable
    // number in another member (here `TargetCRS`) leaves the placement alone.
    let content = pset("Eastings", "1000.", false)
        .replace("(#11,#12));", "(#11,#12,#13));")
        .replace("ENDSEC;", "#13=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCREAL(1.E400),$);\nENDSEC;");
    let mut decoder = EntityDecoder::new(&content);
    let geo = GeoRefExtractor::extract(&mut decoder, types).unwrap().unwrap();
    assert_eq!(geo.source, Some(GeoRefSource::EPSetMapConversion));
    assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1010.0, 2020.0, 5.0));
    // -0. is a finite offset, not a refusal.
    let content = pset("Eastings", "-0.", true);
    let mut decoder = EntityDecoder::new(&content);
    let geo = GeoRefExtractor::extract(&mut decoder, &with_crs).unwrap().unwrap();
    assert_eq!(geo.source, Some(GeoRefSource::EPSetMapConversion));
    assert!(geo.eastings == 0.0 && geo.eastings.is_sign_negative());
}

/// A conversion-based plane-angle unit whose factor refers back to itself has
/// no resolvable size: the rigid operation is refused (the CRS still claims
/// presence) instead of recursing without end.
#[test]
fn rigid_operation_with_cyclic_angle_unit_is_refused() {
    let content = ifc4x3_with_conversion(
        "#20=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(1.),#21);\n\
         #21=IFCCONVERSIONBASEDUNIT(*,.PLANEANGLEUNIT.,'LOOP',#20);\n\
         #12=IFCGEOGRAPHICCRS('EPSG:4326',$,$,$,#21,$);\n\
         #11=IFCRIGIDOPERATION(#2,#12,IFCPLANEANGLEMEASURE(13.),IFCPLANEANGLEMEASURE(52.),$);",
    );
    let mut decoder = EntityDecoder::new(&content);
    let types = [(11u32, IfcType::IfcRigidOperation), (12, IfcType::IfcGeographicCRS)];
    let (geo, details) = GeoRefExtractor::extract_with_details(&mut decoder, &types)
        .expect("decode ok")
        .expect("the named geographic CRS still claims georeferencing");
    assert_eq!(geo.source, None);
    assert_eq!(details.operation, None);
    assert_eq!(details.source_label(geo.source), None);
    assert_eq!(geo.crs_name.as_deref(), Some("EPSG:4326"));
    assert_eq!((geo.eastings, geo.northings), (0.0, 0.0));
}


/// PR #8170: preserve the old placement API while retaining exact provenance.
#[test]
fn rigid_operation_details_preserve_compatible_zero_translation() {
    let content = ifc4x3_with_conversion(
        "#11=IFCRIGIDOPERATION(#2,$,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),$);",
    );
    let types = [(11, IfcType::IfcRigidOperation)];
    let (geo, details) = GeoRefExtractor::extract_with_details(
        &mut EntityDecoder::new(&content), &types,
    ).unwrap().unwrap();
    assert_eq!(geo.source, Some(GeoRefSource::MapConversion));
    assert!(!geo.has_map_conversion, "exporters must not treat a rigid operation as IfcMapConversion");
    assert!(geo.has_georef(), "a zero translation still places the model");
    assert_eq!(details.operation, Some(CoordinateOperationKind::RigidOperation));
    assert_eq!(details.source_label(geo.source), Some("rigidOperation"));
    let legacy = GeoRefExtractor::extract(&mut EntityDecoder::new(&content), &types)
        .unwrap().unwrap();
    assert_eq!(legacy.source, geo.source);
    assert_eq!(legacy.to_matrix(), geo.to_matrix());
    assert!(!legacy.has_map_conversion);
}

/// PR #8170: WKT declares a CRS without adding fields to GeoReference.
#[test]
fn wkt_only_crs_without_an_operation_declares_nothing() {
    // A CRS defined only by IfcWellKnownText is claimed through a parsed
    // coordinate operation; on its own it places nothing, so the fallbacks run
    // and no nameless, sourceless identity record is returned (#8170 review).
    let content = ifc4x3_with_conversion(
        "#12=IFCPROJECTEDCRS($,$,$,$,$,$,$);\n\
         #13=IFCWELLKNOWNTEXT(' PROJCRS[\"local\"] ',#12);",
    );
    let types = [(12, IfcType::IfcProjectedCRS), (13, IfcType::IfcWellKnownText)];
    assert!(GeoRefExtractor::extract_with_details(&mut EntityDecoder::new(&content), &types)
        .unwrap()
        .is_none());
    assert!(GeoRefExtractor::extract(&mut EntityDecoder::new(&content), &types).unwrap().is_none());
}

fn context_file(contexts: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCDIRECTION((-0.5,0.8660254037844386));\n\
         #4=IFCDIRECTION((0.,0.,1.));\n#5=IFCDIRECTION((0.,0.));\n{contexts}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// The Rhino earth anchor (spec `rhino-3dm-export.md`) reads TrueNorth from
/// the `Model` context, skipping a `Plan` context listed before it.
#[test]
fn model_true_north_reads_the_model_context() {
    let file = context_file(
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#2,#4);\n\
         #11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,#3);",
    );
    let n = model_true_north(file.as_bytes(), &mut EntityDecoder::new(file.as_bytes())).expect("authored TrueNorth");
    assert!((n[0] + 0.5).abs() < 1e-12 && (n[1] - 0.866_025_403_784_438_6).abs() < 1e-12, "{n:?}");
}

#[test]
fn model_true_north_absent_or_degenerate_is_none() {
    let absent = context_file("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);");
    assert_eq!(model_true_north(absent.as_bytes(), &mut EntityDecoder::new(absent.as_bytes())), None);
    let zero = context_file("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,#5);");
    assert_eq!(model_true_north(zero.as_bytes(), &mut EntityDecoder::new(zero.as_bytes())), None);
    // A vertical direction has no XY part.
    let vertical = context_file("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,#4);");
    assert_eq!(model_true_north(vertical.as_bytes(), &mut EntityDecoder::new(vertical.as_bytes())), None);
}

/// TrueNorth goes through the counted `IfcDirection` leaf rule (#9416
/// review): a malformed direction, another type, or a non-reference in the
/// slot is a counted refusal, never a north read from its first two values.
#[test]
fn model_true_north_refuses_a_malformed_direction() {
    for (label, leaf, north) in [
        ("non-numeric third ratio", "#20=IFCDIRECTION((1.,0.,'x'));", "#20"),
        ("too many ratios", "#20=IFCDIRECTION((1.,0.,0.,0.));", "#20"),
        ("not a direction", "#20=IFCCARTESIANPOINT((1.,0.));", "#20"),
        ("non-reference slot", "", "'x'"),
    ] {
        let file = context_file(&format!("{leaf}\n#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,{north});"));
        let mut decoder = EntityDecoder::new(file.as_bytes());
        assert_eq!(model_true_north(file.as_bytes(), &mut decoder), None, "{label}");
        assert_eq!(decoder.refused_records(), 1, "{label}");
    }
}

/// `IfcProjectedCRS.MapUnit` may be an `IfcConversionBasedUnitWithOffset`
/// (an `IfcConversionBasedUnit` subtype). With a zero offset it is a plain
/// ratio and reads like its supertype; it used to fall to the METRE/1.0
/// default, a silent 3.28x error for a foot. A non-zero offset is not a
/// length scale and keeps the default (TS parity, #10382 review).
#[test]
fn map_unit_conversion_based_unit_with_offset_reads_its_factor() {
    let read = |offset: &str| {
        let content = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Test'),'2;1');\nFILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n#4=IFCCARTESIANPOINT((0.,0.,0.));\n#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#7);\n#9=IFCCONVERSIONBASEDUNITWITHOFFSET(#6,.LENGTHUNIT.,'FOOT',#8,{offset});\n#10=IFCPROJECTEDCRS('EPSG:2236',$,$,$,$,$,#9);\n#11=IFCMAPCONVERSION(#2,#10,600000.,200000.,10.,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n"
        );
        let mut decoder = EntityDecoder::new(&content);
        let types = vec![(11u32, IfcType::IfcMapConversion), (10, IfcType::IfcProjectedCRS)];
        GeoRefExtractor::extract(&mut decoder, &types).expect("decode ok").expect("georef")
    };
    let zero = read("0.");
    assert_eq!(zero.map_unit.as_deref(), Some("FOOT"));
    assert!((zero.map_unit_scale.unwrap() - 0.3048).abs() < 1e-12);
    let offset = read("5.");
    assert_eq!(offset.map_unit.as_deref(), Some("METRE"));
    assert_eq!(offset.map_unit_scale, Some(1.0));
}

const SITE_AND_EPSET: &str = "DATA;\n#1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(51,30,0),(14,28,0),0.,$,$);\n\
#10=IFCPROPERTYSET('g',$,'ePSet_MapConversion',$,(#11,#12));\n\
#11=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1000.),$);\n\
#12=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(2000.),$);\n\
#13=IFCWALL('w',$,$,$,$,$,$,$,$);\nENDSEC;\n";

fn extract_both(content: &str) -> [Option<GeoReference>; 2] {
    let types = GeoRefExtractor::scan_candidates(content.as_bytes());
    let mut decoder = EntityDecoder::new(content);
    let default = GeoRefExtractor::extract_with_details(&mut decoder, &types).unwrap();
    let mut decoder = EntityDecoder::new(content);
    let skipping = GeoRefExtractor::extract_with_details_skipping_property_sets(&mut decoder, &types).unwrap();
    [default.map(|(g, _)| g), skipping.map(|(g, _)| g)]
}

#[test]
fn scan_candidates_lists_what_the_extractor_reads_in_file_order() {
    let content = format!("{SITE_AND_EPSET}#20=ifcmapconversionscaled($,$,0.,0.,0.,$,$,$,1.,1.,1.);\n");
    assert_eq!(
        GeoRefExtractor::scan_candidates(content.as_bytes()),
        [(1, IfcType::IfcSite), (10, IfcType::IfcPropertySet), (20, IfcType::IfcMapConversion)]
    );
}

#[test]
fn skipping_property_sets_answers_with_the_site() {
    let [default, skipping] = extract_both(SITE_AND_EPSET);
    let default = default.expect("default answer");
    assert_eq!(default.source, Some(GeoRefSource::EPSetMapConversion));
    assert_eq!((default.eastings, default.northings), (1000.0, 2000.0));
    let skipping = skipping.expect("site answer");
    assert_eq!(skipping.source, Some(GeoRefSource::SiteLocation));
    assert_eq!(skipping.northings, 51.5);
}

#[test]
fn skipping_property_sets_leaves_nothing_when_only_sets_answer() {
    let content = SITE_AND_EPSET.replace(".ELEMENT.,(51,30,0),(14,28,0),0.", ".ELEMENT.,$,$,$");
    let [default, skipping] = extract_both(&content);
    assert_eq!(default.and_then(|g| g.source), Some(GeoRefSource::EPSetMapConversion));
    assert!(skipping.is_none());
}

#[test]
fn skipping_property_sets_keeps_an_entity_map_conversion() {
    let content = SITE_AND_EPSET.replace(
        "#13=",
        "#14=IFCPROJECTEDCRS('EPSG:32632',$,$,$,$,$,$);\n#15=IFCMAPCONVERSION($,#14,5.,6.,7.,$,$,$);\n#13=",
    );
    let [default, skipping] = extract_both(&content);
    let default = default.expect("entity answer");
    assert_eq!(default.source, Some(GeoRefSource::MapConversion));
    assert_eq!((default.eastings, default.crs_name.as_deref()), (5.0, Some("EPSG:32632")));
    assert_eq!(format!("{skipping:?}"), format!("{:?}", Some(default)));
}

fn close(a: (f64, f64, f64), b: (f64, f64, f64)) -> bool {
    (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9 && (a.2 - b.2).abs() < 1e-9
}

/// A short X-axis direction is still a direction. `f64::EPSILON` was taken as
/// the smallest usable length, so `(1.E-17, 1.E-17)` (45°, as the TS twin's
/// `atan2` reads it) was reset to no rotation at all (#14048).
#[test]
fn a_short_axis_direction_keeps_its_rotation() {
    let geo = extract_map_conversion("#11=IFCMAPCONVERSION(#2,#10,0.,0.,0.,1.E-17,1.E-17,1.);")
        .expect("georeference");
    assert!((geo.rotation().to_degrees() - 45.0).abs() < 1e-9, "{}", geo.rotation().to_degrees());
    let h = std::f64::consts::FRAC_1_SQRT_2;
    assert!(close(geo.local_to_map(1.0, 0.0, 0.0), (h, h, 0.0)), "{:?}", geo.local_to_map(1.0, 0.0, 0.0));
}

/// `map_to_local` must undo `local_to_map`'s scale. A per-axis scale below
/// `f64::EPSILON` (here `1.E-9 * 1.E-9`) was replaced by 1.0 on the way back
/// only, so the round trip came back off by that factor (#14048).
#[test]
fn map_to_local_inverts_a_small_axis_scale() {
    let geo = GeoReference { scale: 1e-9, factor_x: 1e-9, factor_y: 1e-9, factor_z: 1e-9, ..GeoReference::new() };
    let (e, n, h) = geo.local_to_map(3.0, 4.0, 5.0);
    let back = geo.map_to_local(e, n, h);
    assert!((back.0 - 3.0).abs() < 1e-6 && (back.1 - 4.0).abs() < 1e-6 && (back.2 - 5.0).abs() < 1e-6, "{back:?}");
    // A scale that has no inverse still reads as 1.0.
    let zero = GeoReference { scale: 0.0, ..GeoReference::new() };
    assert_eq!(zero.map_to_local(1.0, 2.0, 3.0), (1.0, 2.0, 3.0));
}

/// XAxisAbscissa and XAxisOrdinate are a direction only as a pair, as in the
/// TS twin. One alone defaulted the other: a lone abscissa of `-1.` turned the
/// model 180°, a lone ordinate of `1.` turned it 45° (#14048).
#[test]
fn a_lone_axis_component_is_no_rotation() {
    for axes in ["-1.,$", "$,1.", "$,$"] {
        let line = format!("#11=IFCMAPCONVERSION(#2,#10,1000.,2000.,0.,{axes},1.);");
        let geo = extract_map_conversion(&line).expect("georeference");
        assert_eq!(geo.rotation(), 0.0, "{axes}");
        assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1010.0, 2020.0, 5.0), "{axes}");
    }
    let geo = extract_map_conversion("#11=IFCMAPCONVERSION(#2,#10,0.,0.,0.,-1.,0.,1.);").expect("georeference");
    assert!(close(geo.local_to_map(1.0, 0.0, 0.0), (-1.0, 0.0, 0.0)), "a full pair still rotates");
}

/// A CRS with a blank Name declares nothing, so the IfcSite fallback answers.
/// Its WKT and MapUnit reading leaked into that answer's details, describing a
/// CRS the site's `EPSG:4326` is not; the TS twin's fallback carries neither
/// (#14048).
#[test]
fn site_fallback_does_not_carry_a_blank_crs_provenance() {
    let content = ifc4x3_with_conversion(
        "#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#12=IFCPROJECTEDCRS('',$,$,$,$,$,#7);\n\
         #13=IFCWELLKNOWNTEXT('PROJCRS[\"local\"]',#12);\n\
         #1=IFCSITE('1abc',$,'Site',$,$,$,$,$,.ELEMENT.,(51,30,0),(14,28,0),0.,$,$);",
    );
    let types = [(12, IfcType::IfcProjectedCRS), (13, IfcType::IfcWellKnownText), (1, IfcType::IfcSite)];
    let (geo, details) = GeoRefExtractor::extract_with_details(&mut EntityDecoder::new(&content), &types)
        .unwrap()
        .expect("the site answers");
    assert_eq!(geo.source, Some(GeoRefSource::SiteLocation));
    assert_eq!(details, GeoReferenceDetails::default());
}

fn projected_crs_with_map_unit(unit_lines: &str) -> (GeoReference, GeoReferenceDetails) {
    let content = ifc4x3_with_conversion(&format!(
        "{unit_lines}\n#12=IFCPROJECTEDCRS('EPSG:2236',$,$,$,$,$,#9);\n#11=IFCMAPCONVERSION(#2,#12,1.,2.,3.,$,$,$);"
    ));
    let types = [(11, IfcType::IfcMapConversion), (12, IfcType::IfcProjectedCRS)];
    GeoRefExtractor::extract_with_details(&mut EntityDecoder::new(&content), &types).unwrap().expect("georef")
}

/// MapUnit prefixes are folded before the lookup, as the label beside them
/// and the TS twin fold them: `.milli.` read as no prefix, so a millimetre
/// MapUnit scaled by 1.0 (and a millimetre conversion factor by 1000x) (#14048).
#[test]
fn map_unit_prefix_case_is_not_significant() {
    let (geo, details) = projected_crs_with_map_unit("#9=IFCSIUNIT(*,.LENGTHUNIT.,.milli.,.METRE.);");
    assert_eq!((geo.map_unit.as_deref(), geo.map_unit_scale), (Some("MILLIMETRE"), Some(0.001)));
    assert_eq!(details.map_unit_resolved, Some(true));
    let (geo, _) = projected_crs_with_map_unit(
        "#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#7=IFCSIUNIT(*,.LENGTHUNIT.,.Milli.,.METRE.);\n\
         #8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#7);\n#9=IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,'LINK',#8);",
    );
    assert!((geo.map_unit_scale.unwrap() - 0.3048).abs() < 1e-12, "{:?}", geo.map_unit_scale);
}

/// A conversion-based MapUnit with a blank Name names no unit: it keeps the
/// METRE label, unresolved (TS: `if (name)`), not an empty label reported as
/// a reading. Its declared factor still scales (#14048).
#[test]
fn map_unit_with_a_blank_name_is_not_a_reading() {
    let (geo, details) = projected_crs_with_map_unit(
        "#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#7);\n#9=IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,' ',#8);",
    );
    assert_eq!(geo.map_unit.as_deref(), Some("METRE"));
    assert_eq!(geo.map_unit_scale, Some(0.3048));
    assert_eq!(details.map_unit_resolved, Some(false));
}

/// The ePSet path follows the same pair rule as `IfcMapConversion` (#14048):
/// a lone `XAxisAbscissa` of `-1.` still turned the model 180° there, and a
/// lone `XAxisOrdinate` of `1.` 45°, where the TS twin rotates by neither.
#[test]
fn a_lone_epset_axis_component_is_no_rotation() {
    for (axis, value) in [("XAxisAbscissa", "-1."), ("XAxisOrdinate", "1.")] {
        let content = SITE_AND_EPSET
            .replace("(#11,#12)", "(#11,#12,#14)")
            .replace("#13=", &format!("#14=IFCPROPERTYSINGLEVALUE('{axis}',$,IFCREAL({value}),$);\n#13="));
        let [geo, _] = extract_both(&content);
        let geo = geo.expect("ePSet answer");
        assert_eq!(geo.source, Some(GeoRefSource::EPSetMapConversion), "{axis}");
        assert_eq!(geo.rotation(), 0.0, "{axis}");
        assert_eq!(geo.local_to_map(10.0, 20.0, 5.0), (1010.0, 2020.0, 5.0), "{axis}");
    }
    let content = SITE_AND_EPSET.replace("(#11,#12)", "(#11,#12,#14,#15)").replace(
        "#13=",
        "#14=IFCPROPERTYSINGLEVALUE('XAxisAbscissa',$,IFCREAL(-1.),$);\n\
         #15=IFCPROPERTYSINGLEVALUE('XAxisOrdinate',$,IFCREAL(0.),$);\n#13=",
    );
    let [geo, _] = extract_both(&content);
    let (e, n, _) = geo.expect("ePSet answer").local_to_map(10.0, 20.0, 5.0);
    assert!((e - 990.0).abs() < 1e-9 && (n - 1980.0).abs() < 1e-9, "a full pair still rotates: ({e}, {n})");
}

/// A subnormal axis direction is still a direction (#14048). `hypot` of two
/// subnormal components is rounded to the subnormal grid (`hypot(5.E-324,
/// 5.E-324)` is `5.E-324`), so dividing by it gave `(1, 1)` and mapped
/// `(1,0,0)` to `(1,1,0)` instead of the TS twin's 45° `(0.7071, 0.7071, 0)`.
#[test]
fn a_subnormal_axis_direction_is_normalised() {
    let geo = extract_map_conversion("#11=IFCMAPCONVERSION(#2,#10,0.,0.,0.,5.E-324,5.E-324,1.);")
        .expect("georeference");
    let h = std::f64::consts::FRAC_1_SQRT_2;
    assert!(close(geo.local_to_map(1.0, 0.0, 0.0), (h, h, 0.0)), "{:?}", geo.local_to_map(1.0, 0.0, 0.0));
    assert!((geo.x_axis_abscissa.hypot(geo.x_axis_ordinate) - 1.0).abs() < 1e-15);
}

/// `map_to_local` divides by a subnormal scale rather than multiplying by its
/// reciprocal, which overflows (#14048): with `Scale = 1.E-310`, `(1,0,1)`
/// came back as `(1.E-310, 0, 1.E-310)`.
#[test]
fn map_to_local_inverts_a_subnormal_scale() {
    let geo = GeoReference { scale: 1e-310, ..GeoReference::new() };
    let (e, n, h) = geo.local_to_map(1.0, 0.0, 1.0);
    assert_eq!(geo.map_to_local(e, n, h), (1.0, 0.0, 1.0));
}
