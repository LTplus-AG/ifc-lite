// SPDX-License-Identifier: MPL-2.0
//! Tests for [`super::ifc5`]. Split out of `ifc5.rs` to keep that module
//! under the 400-line rule (AGENTS.md), matching the `schema_convert.rs` /
//! `schema_convert_tests.rs` pattern.

use super::*;

#[test]
fn duplex_exports_valid_ifcx() {
    let s = export_ifc5(&fixture_or_skip!("ara3d/duplex.ifc"), &Ifc5Options::default());
    let v: Value = serde_json::from_str(&s).expect("valid JSON");
    assert_eq!(v["header"]["ifcxVersion"], IFCX_VERSION);
    assert_eq!(v["imports"][0]["uri"], IMPORT_CORE);

    let data = v["data"].as_array().expect("data array");
    assert!(data.len() > 20, "expected a populated node graph, got {}", data.len());

    // Every node has a non-empty, unique path; classes are bsi::ifc::*.
    // Paths are the entity's own GlobalId when it has one (see
    // `globalid_survives_ifc_to_ifcx_conversion` below) or a UUID-shaped
    // fallback otherwise — not uniformly hyphenated.
    let paths: HashSet<&str> = data.iter().filter_map(|n| n["path"].as_str()).collect();
    assert_eq!(paths.len(), data.len(), "paths are unique");
    for n in data {
        assert!(!n["path"].as_str().unwrap().is_empty(), "non-empty path");
    }

    // A project root exists and its class is IfcProject.
    let has_project = data
        .iter()
        .any(|n| n["attributes"]["bsi::ifc::class"]["code"] == "IfcProject");
    assert!(has_project, "project node present");

    // Children dict values reference real node paths (no dangling spatial edges).
    for n in data {
        if let Some(ch) = n["children"].as_object() {
            for (_k, cpath) in ch {
                assert!(paths.contains(cpath.as_str().unwrap()), "child path resolves");
            }
        }
    }

    // At least one node carries a known IFC5 property in the bsi::ifc::prop:: namespace.
    let has_prop = data.iter().any(|n| {
        n["attributes"].as_object().is_some_and(|a| {
            a.keys().any(|k| k.starts_with("bsi::ifc::prop::") && k != "bsi::ifc::prop::Name")
        })
    });
    assert!(has_prop, "expected a typed IFC5 property somewhere");
}

/// The header key a READER looks for, which is not the same thing as the
/// key this exporter happens to write.
///
/// The assertion above was previously `header.version`, mirroring the
/// implementation — so it passed while every exported file was rejected by
/// `@ifc-lite/ifcx` ("missing or invalid header.ifcxVersion") and did not
/// match buildingSMART's own reference files either. Pinning the absence of
/// the old key is what makes that regression fail here instead of at the
/// other end of a round-trip.
#[test]
fn header_uses_the_key_readers_look_for() {
    let s = export_ifc5(&fixture_or_skip!("ara3d/duplex.ifc"), &Ifc5Options::default());
    let v: Value = serde_json::from_str(&s).expect("valid JSON");

    let header = v["header"].as_object().expect("header object");
    assert!(
        header.contains_key("ifcxVersion"),
        "header must carry ifcxVersion; got keys {:?}",
        header.keys().collect::<Vec<_>>(),
    );
    assert!(
        !header.contains_key("version"),
        "the old `version` key is what readers ignore — it must not come back",
    );
    // Readers match case-insensitively on the substring "ifcx".
    assert!(
        header["ifcxVersion"].as_str().unwrap().to_lowercase().contains("ifcx"),
        "ifcxVersion must contain 'ifcx'",
    );
}

#[test]
fn unknown_props_filtered_by_default() {
    let s = export_ifc5(&fixture_or_skip!("ara3d/duplex.ifc"), &Ifc5Options::default());
    // 'LoadBearing' / 'Reference' are IFC4 props NOT in the IFC5 known set.
    assert!(!s.contains("bsi::ifc::prop::LoadBearing"));
    assert!(!s.contains("bsi::ifc::prop::Reference\""));
}

/// Element identity (RED on unmodified `upstream/main`, GREEN after the fix).
///
/// `duplex.ifc`'s products already carry real IFC `GlobalId`s. Converting
/// to IFCX must not mint a fresh one: the source element's GlobalId is
/// exactly how a BCF topic, a diff tool, or any other external reference
/// keyed on the IFC file finds it again after conversion. Before this fix
/// `path_for_id` didn't exist and every product's path came from
/// `uuid_from_id(express_id)` — a hash unrelated to the source GlobalId —
/// so this assertion failed for every element in the fixture.
#[test]
fn globalid_survives_ifc_to_ifcx_conversion() {
    let bytes = fixture_or_skip!("ara3d/duplex.ifc");
    let model = build_export_model(&bytes);
    let wall = model
        .entities
        .iter()
        .find(|e| e.ifc_type == "IfcWall" && e.global_id.as_deref().is_some_and(|g| !g.is_empty()))
        .expect("fixture has a walled IfcWall with a GlobalId");
    let source_global_id = wall.global_id.clone().unwrap();

    let s = export_ifc5(&bytes, &Ifc5Options::default());
    let v: Value = serde_json::from_str(&s).expect("valid JSON");
    let data = v["data"].as_array().expect("data array");

    let paths: HashSet<&str> = data.iter().filter_map(|n| n["path"].as_str()).collect();
    assert!(
        paths.contains(source_global_id.as_str()),
        "expected the source IfcWall's GlobalId {source_global_id:?} to survive as an \
         IFCX node path — identity must not be regenerated for an element that already had one",
    );
}

/// An IFC4 file with these `DATA` records.
fn file(data: &str) -> Vec<u8> {
    format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n").into_bytes()
}

/// The nodes of the exported document.
fn nodes(content: &[u8], only_known_properties: bool) -> Vec<Value> {
    let opts = Ifc5Options {
        only_known_properties,
        ..Ifc5Options::default()
    };
    let doc: Value = serde_json::from_str(&export_ifc5(content, &opts)).expect("valid JSON");
    doc["data"].as_array().expect("data array").clone()
}

/// The attributes of the one wall of a file with this wall name and these
/// property sets, each given as `(name, properties)`.
fn wall_attributes(sets: &[(&str, &[&str])], only_known_properties: bool) -> Map<String, Value> {
    let mut data =
        String::from("#1=IFCWALL('0Wall00000000000000001',$,'North','Outer',$,$,$,$,$);\n");
    let mut id = 100;
    for (name, properties) in sets {
        let set = id;
        let members: Vec<String> = (1..=properties.len())
            .map(|n| format!("#{}", set + n))
            .collect();
        for (member, property) in members.iter().zip(*properties) {
            data += &format!("{member}=IFCPROPERTYSINGLEVALUE({property},$);\n");
        }
        data += &format!(
            "#{set}=IFCPROPERTYSET('0Pset{set:017}',$,{name},$,({}));\n",
            members.join(",")
        );
        data += &format!(
            "#{}=IFCRELDEFINESBYPROPERTIES('0Rel0{set:017}',$,$,$,(#1),#{set});\n",
            set + 50
        );
        id += 100;
    }
    let nodes = nodes(&file(&data), only_known_properties);
    assert_eq!(nodes.len(), 1, "{nodes:?}");
    nodes[0]["attributes"]
        .as_object()
        .expect("attributes")
        .clone()
}

/// The property attributes by key, without the class, Name and Description.
fn properties(attributes: &Map<String, Value>) -> Value {
    let own = [
        "bsi::ifc::class",
        "bsi::ifc::prop::Name",
        "bsi::ifc::prop::Description",
    ];
    attributes
        .iter()
        .filter(|(k, _)| !own.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// #15569: every file that numbers its project `#1` exported the same project
/// path, and none the project's Name and Description.
#[test]
fn the_project_keeps_its_globalid_name_and_description_15569() {
    let project = |record: &str| {
        let nodes = nodes(&file(record), true);
        assert_eq!(nodes.len(), 1, "{nodes:?}");
        nodes[0].clone()
    };
    assert_eq!(
        project("#1=IFCPROJECT('0000000000000000000001',$,'North','Phase A',$,$,$,$,$);"),
        json!({ "path": "0000000000000000000001", "attributes": {
            "bsi::ifc::class": { "code": "IfcProject" },
            "bsi::ifc::prop::Name": "North",
            "bsi::ifc::prop::Description": "Phase A",
        }}),
    );
    // An absent or empty text is no attribute, as for a product.
    assert_eq!(
        project("#1=IFCPROJECT('0000000000000000000002',$,'S\\X2\\00FC\\X0\\d','',$,$,$,$,$);"),
        json!({ "path": "0000000000000000000002", "attributes": {
            "bsi::ifc::class": { "code": "IfcProject" },
            "bsi::ifc::prop::Name": "Süd",
        }}),
    );
}

/// Control: a project without a GlobalId of its own gets a stable path. One
/// that a product repeats is not its own: both nodes would be one, and the
/// project its own child.
#[test]
fn a_project_without_its_own_globalid_gets_the_fallback_path() {
    let site = "#2=IFCSITE('0Site00000000000000002',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n\
                #3=IFCRELAGGREGATES('0Agg000000000000000003',$,$,$,#1,(#2));";
    for global_id in ["$", "''", "'0Site00000000000000002'"] {
        let content = file(&format!(
            "#1=IFCPROJECT({global_id},$,'Pj',$,$,$,$,$,$);\n{site}"
        ));
        let nodes = nodes(&content, true);
        let paths: Vec<&str> = nodes.iter().map(|n| n["path"].as_str().unwrap()).collect();
        assert_eq!(
            paths,
            [uuid_from_id(1).as_str(), "0Site00000000000000002"],
            "{global_id}"
        );
        assert_eq!(
            nodes[0]["children"],
            json!({ "Site_2": "0Site00000000000000002" }),
            "{global_id}"
        );
    }
}

/// #15571: two sets that disagree on an official name left only the last value,
/// and nothing said which set it was from.
#[test]
fn a_value_that_sets_disagree_on_is_kept_under_each_set_15571() {
    let sets: [(&str, &[&str]); 2] = [
        (
            "'Pset_A'",
            &[
                "'Height',$,IFCREAL(1.)",
                "'Width',$,IFCREAL(5.)",
                "'Custom',$,IFCLABEL('a')",
            ],
        ),
        (
            "'Pset_B'",
            &["'Height',$,IFCREAL(2.)", "'Width',$,IFCREAL(5.)"],
        ),
    ];
    // `Width` is the same in both and `Custom` has no official name.
    assert_eq!(
        properties(&wall_attributes(&sets, true)),
        json!({
            "bsi::ifc::prop::Height": 2.0,
            "bsi::ifc::prop::Width": 5.0,
            "bsi::ifc::v5a::Pset_A::Height": { "type": "IfcReal", "value": 1.0 },
            "bsi::ifc::v5a::Pset_B::Height": { "type": "IfcReal", "value": 2.0 },
        }),
    );
}

/// Control: without a disagreement the default export has official keys only.
#[test]
fn sets_that_agree_need_only_the_official_key() {
    let sets: [(&str, &[&str]); 2] = [
        ("'Pset_A'", &["'Height',$,IFCREAL(1.)"]),
        ("'Pset_B'", &["'Height',$,IFCREAL(1.)"]),
    ];
    assert_eq!(
        properties(&wall_attributes(&sets, true)),
        json!({ "bsi::ifc::prop::Height": 1.0 })
    );
}

/// #15571: with all properties asked for, a set's `Name` replaced the wall's.
#[test]
fn a_set_cannot_replace_the_name_of_the_element_15571() {
    let attributes = wall_attributes(
        &[
            (
                "'Pset_Custom'",
                &[
                    "'Name',$,IFCLABEL('South')",
                    "'Description',$,IFCTEXT('Inner')",
                    "'IsExternal',$,IFCBOOLEAN(.T.)",
                ],
            ),
            (
                "'Pset_Other'",
                &[
                    "'Name',$,IFCIDENTIFIER('W1')",
                    "'Rate',$,IFCINTEGER(3)",
                    "'Digits',$,IFCINTEGER(1234567890123456789)",
                ],
            ),
        ],
        false,
    );
    assert_eq!(attributes["bsi::ifc::prop::Name"], "North");
    assert_eq!(attributes["bsi::ifc::prop::Description"], "Outer");
    assert_eq!(
        properties(&attributes),
        json!({
            "bsi::ifc::prop::IsExternal": true,
            "bsi::ifc::v5a::Pset_Custom::Name": { "type": "IfcLabel", "value": "South" },
            "bsi::ifc::v5a::Pset_Custom::Description": { "type": "IfcText", "value": "Inner" },
            "bsi::ifc::v5a::Pset_Custom::IsExternal": { "type": "IfcBoolean", "value": true },
            "bsi::ifc::v5a::Pset_Other::Name": { "type": "IfcIdentifier", "value": "W1" },
            "bsi::ifc::v5a::Pset_Other::Rate": { "type": "IfcInteger", "value": 3.0 },
            "bsi::ifc::v5a::Pset_Other::Digits": { "type": "IfcInteger", "value": "1234567890123456789" },
        }),
    );
}

/// #15571: sets whose names alone do not give each value a key of its own.
#[test]
fn sets_with_repeated_missing_or_colon_names_lose_no_value_15571() {
    let label = |value: &str| json!({ "type": "IfcLabel", "value": value });
    let attributes = wall_attributes(
        &[
            (
                "'Pset_A'",
                &["'Mark',$,IFCLABEL('1')", "'Note',$,IFCLABEL('x')"],
            ),
            (
                "'Pset_A'",
                &[
                    "'Note',$,IFCLABEL('x')",
                    "'Mark',$,IFCLABEL('2')",
                    "'Mark',$,IFCLABEL('3')",
                ],
            ),
            ("$", &["'Mark',$,IFCLABEL('4')"]),
            ("'a'", &["'b::Mark',$,IFCLABEL('5')"]),
            ("'a::b'", &["'Mark',$,IFCLABEL('6')"]),
            ("'IfcxParam_Values'", &["'Mark',$,IFCLABEL('7')"]),
        ],
        false,
    );
    assert_eq!(
        properties(&attributes),
        json!({
            "bsi::ifc::v5a::Pset_A::Mark": label("1"),
            "bsi::ifc::v5a::Pset_A::Note": label("x"),
            "bsi::ifc::v5a::Pset_A (2)::Mark": label("2"),
            "bsi::ifc::v5a::Pset_A (2)::Note": label("x"),
            "bsi::ifc::v5a::Pset_A (3)::Mark": label("3"),
            "bsi::ifc::v5a::Unnamed property set::Mark": label("4"),
            "bsi::ifc::v5a::a::b::Mark": label("5"),
            "bsi::ifc::v5a::a%3A%3Ab::Mark": label("6"),
            "user::IfcxParam_Values::Mark": "7",
        }),
    );
}
