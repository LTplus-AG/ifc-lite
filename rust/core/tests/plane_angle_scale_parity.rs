// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pins the plane-angle readers to the shared cross-language vectors in
//! `tests/fixtures/plane_angle_scale_vectors.json`. The TypeScript readers in
//! `packages/parser/src/plane-angle-scale.parity.test.ts` and
//! `apps/viewer/src/lib/unbounded/plane-angle-scale.parity.test.ts` are held to
//! the same fixture.

use ifc_lite_core::{
    build_entity_index, extract_plane_angle_to_radians, try_extract_plane_angle_to_radians,
    EntityDecoder, ProjectUnits, UnitScales,
};

/// The `IFCPROJECT` of every case.
const PROJECT: u32 = 1;

/// Name, file, scale in radians and whether all SI prefixes are known.
fn cases() -> Vec<(String, String, f64, bool)> {
    let cases = cases_in("cases");
    assert_eq!(cases.len(), 14, "the whole fixture");
    cases
}

/// The cases of the list `key`, see the fixture for what each one holds.
fn cases_in(key: &str) -> Vec<(String, String, f64, bool)> {
    let doc: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/plane_angle_scale_vectors.json"))
            .expect("fixture is valid JSON");
    let lines = |value: &serde_json::Value| {
        let lines = value.as_array().expect("a list of lines").iter();
        lines
            .map(|line| line.as_str().expect("a line"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let source = lines(&doc["source"]);
    doc[key]
        .as_array()
        .expect("a list of cases")
        .iter()
        .map(|case| {
            let name = case["name"].as_str().expect("a name").to_string();
            let assigned = case["assigned"].as_str().unwrap_or("(#3)");
            let file = source
                .replace("(#3)", assigned)
                .replace("{units}", &lines(&case["units"]));
            let known = case.get("unknownPrefix").is_none();
            (name, file, case["radians"].as_f64().expect("a number"), known)
        })
        .collect()
}

/// The cases where `read` disagrees with the fixture, all of them at once.
fn assert_all(read: impl Fn(&str) -> f64) {
    let wrong: Vec<String> = cases()
        .iter()
        .filter_map(|(name, file, radians, _)| {
            let got = read(file);
            let agrees = (got / radians - 1.0).abs() < 1e-12;
            (!agrees).then(|| format!("{name}: got {got}, want {radians}"))
        })
        .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn the_geometry_reader_takes_the_whole_unit_chain() {
    assert_all(|file| {
        extract_plane_angle_to_radians(&mut EntityDecoder::new(file), PROJECT).expect("resolves")
    });
}

/// Chains past the limit, loops and unusable factors, which geometry reads as
/// some number and a displayed unit may leave out.
#[test]
fn the_geometry_readers_agree_on_chains_without_a_displayed_unit() {
    let cases = cases_in("geometryCases");
    assert!(!cases.is_empty(), "the list has cases");
    for (name, file, radians, _) in cases {
        let read = extract_plane_angle_to_radians(&mut EntityDecoder::new(&file), PROJECT);
        let import = UnitScales::resolve(
            file.as_bytes(),
            Some(PROJECT),
            &mut EntityDecoder::new(&file),
        );
        for got in [read.expect("resolves"), import.plane_angle_to_radians] {
            assert!(
                (got / radians - 1.0).abs() < 1e-12,
                "{name}: got {got}, want {radians}"
            );
        }
    }
}

/// The scales every mesh is built with, from a whole index and from one that
/// ends right after the project's own unit: a reader that has only seen the
/// head of the file must not settle for less than the whole chain.
#[test]
fn the_import_scales_take_the_whole_unit_chain_from_any_index() {
    assert_all(|file| {
        let whole = UnitScales::resolve(
            file.as_bytes(),
            Some(PROJECT),
            &mut EntityDecoder::new(file),
        );
        let mut head = build_entity_index(file);
        head.retain(|id, _| *id <= 4);
        let mut head_decoder = EntityDecoder::with_index(file, head);
        let early = UnitScales::resolve(file.as_bytes(), Some(PROJECT), &mut head_decoder);
        assert_eq!(
            early.plane_angle_to_radians, whole.plane_angle_to_radians,
            "a partial index changes the scale"
        );
        whole.plane_angle_to_radians
    });
}

/// The early reader answers with the size of the unit or not at all.
#[test]
fn the_early_reader_never_contradicts_the_whole_chain() {
    assert_all(|file| {
        let mut decoder = EntityDecoder::new(file);
        try_extract_plane_angle_to_radians(&mut decoder, PROJECT).unwrap_or_else(|| {
            extract_plane_angle_to_radians(&mut decoder, PROJECT).expect("resolves")
        })
    });
}

#[test]
fn the_displayed_unit_has_the_scale_the_geometry_uses() {
    for (name, file, radians, known) in cases() {
        let unit = ProjectUnits::resolve(&mut EntityDecoder::new(&file), PROJECT)
            .unit_for_measure("IFCPLANEANGLEMEASURE");
        // Geometry assumes a scale for an unknown prefix. Display leaves the unit blank (#15057).
        assert_eq!(unit.is_some(), known, "{name}");
        assert!(unit.is_none_or(|unit| (unit.si_scale / radians - 1.0).abs() < 1e-12), "{name}");
    }
}

/// A minute of 1/60 `DEGREE` whose degree has an unusable factor has no known
/// size, as a unit whose own factor is unusable has none: it is skipped, and
/// the next angle unit answers, or the radian when there is none.
#[test]
fn a_unit_with_an_unusable_factor_in_its_chain_is_skipped() {
    let file = |assigned: &str, own: &str, inner: &str| {
        format!(
            "DATA;\n#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);\n\
             #2=IFCUNITASSIGNMENT({assigned});\n\
             #3=IFCCONVERSIONBASEDUNIT(#8,.PLANEANGLEUNIT.,'MINUTE',#4);\n\
             #4=IFCMEASUREWITHUNIT({own},#5);\n\
             #5=IFCCONVERSIONBASEDUNIT(#8,.PLANEANGLEUNIT.,'DEGREE',#6);\n\
             #6=IFCMEASUREWITHUNIT({inner},#9);\n\
             #8=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
             #9=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
             #10=IFCSIUNIT(*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.);\nENDSEC;\n"
        )
    };
    let read = |file: &str| {
        let whole = extract_plane_angle_to_radians(&mut EntityDecoder::new(file), PROJECT);
        let import = UnitScales::resolve(
            file.as_bytes(),
            Some(PROJECT),
            &mut EntityDecoder::new(file),
        );
        (whole.expect("resolves"), import.plane_angle_to_radians)
    };
    const MINUTE: &str = "IFCRATIOMEASURE(0.016666666666666666)";
    const DEGREE: &str = "IFCPLANEANGLEMEASURE(0.017453292519943295)";
    let sound = read(&file("(#3,#10)", MINUTE, DEGREE));
    assert!((sound.0 / 0.0002908882086657216 - 1.0).abs() < 1e-12, "premise: {sound:?}");

    for broken in ["0.", "-1.", "1.E400"].map(|value| format!("IFCPLANEANGLEMEASURE({value})")) {
        for (own, inner) in [(MINUTE, broken.as_str()), (broken.as_str(), DEGREE)] {
            let next = read(&file("(#3,#10)", own, inner));
            assert_eq!(next, (0.001, 0.001), "{own} over {inner}, then a milliradian");
            let alone = read(&file("(#3)", own, inner));
            assert_eq!(alone, (1.0, 1.0), "{own} over {inner} alone");
        }
    }
}
