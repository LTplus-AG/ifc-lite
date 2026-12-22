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

/// Each case as its name, its file text and the size of its unit in radians.
fn cases() -> Vec<(String, String, f64)> {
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
    let cases: Vec<_> = doc["cases"]
        .as_array()
        .expect("cases is an array")
        .iter()
        .map(|case| {
            let name = case["name"].as_str().expect("a name").to_string();
            let file = source.replace("{units}", &lines(&case["units"]));
            (name, file, case["radians"].as_f64().expect("a number"))
        })
        .collect();
    assert_eq!(cases.len(), 6, "the whole fixture");
    cases
}

/// The cases where `read` disagrees with the fixture, all of them at once.
fn assert_all(read: impl Fn(&str) -> f64) {
    let wrong: Vec<String> = cases()
        .iter()
        .filter_map(|(name, file, radians)| {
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
    assert_all(|file| {
        ProjectUnits::resolve(&mut EntityDecoder::new(file), PROJECT)
            .unit_for_measure("IFCPLANEANGLEMEASURE")
            .expect("a declared unit")
            .si_scale
    });
}
