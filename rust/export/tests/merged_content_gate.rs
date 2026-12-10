// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A later record that repeats an earlier model's GlobalId is unified onto it
//! only when it is a container or its content matches (#12648). Before, any
//! repeat was unified, so merging a file with an edited copy of itself lost the
//! edit without a word. The twin of
//! `packages/export/src/merged-exporter.content.test.ts`.

use ifc_lite_core::EntityScanner;
use ifc_lite_export::{export_merged_models, ContainerMergeStrategy, MergedModel, MergedOptions, StoreyMergeStrategy, UnitReconciliation};

fn guid(label: &str) -> String {
    format!("{label:0<22}")
}

fn file(schema: &str, lines: &[String]) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n")
    )
}

struct Building<'a> {
    unit: &'a str,
    wall_name: &'a str,
    storey_name: &'a str,
    door: String,
}

impl Default for Building<'_> {
    fn default() -> Self {
        Self { unit: "$", wall_name: "Wall", storey_name: "Level 1", door: door("2.1,0.9,.DOOR.,$,$") }
    }
}

fn door(tail: &str) -> String {
    format!("#7=IFCDOOR('{}',$,'Door',$,$,$,$,$,{tail});", guid("door"))
}

/// A project in `unit` with a storey, a wall and a door.
fn building(tag: &str, b: &Building) -> Vec<String> {
    vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("p{tag}"))),
        format!("#2=IFCSIUNIT(*,.LENGTHUNIT.,{},.METRE.);", b.unit),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCBUILDINGSTOREY('{}',$,'{}',$,$,$,$,$,.ELEMENT.,0.);", guid("storey"), b.storey_name),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("ra{tag}"))),
        format!("#6=IFCWALL('{}',$,'{}',$,$,$,$,'W-1',.STANDARD.);", guid("wall"), b.wall_name),
        b.door.clone(),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6,#7),#4);", guid(&format!("rc{tag}"))),
    ]
}

fn merge(files: &[(String, String)], opts: &MergedOptions) -> (String, Vec<String>) {
    let models: Vec<MergedModel> =
        files.iter().map(|(id, text)| MergedModel { content: text.as_bytes(), id: id.clone(), included: None }).collect();
    let (out, stats) = export_merged_models(&models, opts);
    (out, stats.warnings.into_iter().filter(|w| w.contains("(#12648)")).collect())
}

fn ifc4() -> MergedOptions {
    MergedOptions { schema: Some("IFC4".into()), ..Default::default() }
}

/// References no line defines; string literals and comments left out.
fn dangling(out: &str) -> Vec<String> {
    let lines: Vec<&str> = out.lines().filter(|l| l.starts_with('#') && l.contains('=')).collect();
    let defined: std::collections::HashSet<&str> = lines.iter().map(|l| &l[1..l.find('=').unwrap()]).collect();
    let mut named = Vec::new();
    for line in &lines {
        let (body, mut quoted, mut comment) = (&line[line.find('=').unwrap()..], false, false);
        let bytes = body.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                b'\'' if !comment => quoted = !quoted,
                b'/' if !quoted && bytes.get(i + 1) == Some(&b'*') => comment = true,
                b'*' if comment && bytes.get(i + 1) == Some(&b'/') => comment = false,
                b'#' if !quoted && !comment => {
                    let digits: String = body[i + 1..].chars().take_while(char::is_ascii_digit).collect();
                    if !digits.is_empty() && !defined.contains(digits.as_str()) {
                        named.push(digits);
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }
    named
}

/// The records of `ty`, however the head is spelled (`#6=IFCWALL(`, `#6 = ifcwall (`).
fn lines_of<'a>(out: &'a str, ty: &str) -> Vec<&'a str> {
    let mut scanner = EntityScanner::new(out);
    std::iter::from_fn(|| scanner.next_entity())
        .filter(|(_, keyword, _, _)| keyword.eq_ignore_ascii_case(ty))
        .map(|(_, _, start, end)| &out[start..end])
        .collect()
}

fn pair(a: Vec<String>, b: Vec<String>) -> Vec<(String, String)> {
    vec![("a".into(), file("IFC4", &a)), ("b".into(), file("IFC4", &b))]
}

#[test]
fn an_edited_copy_of_a_wall_is_kept_apart_restamped_and_named() {
    let edited = Building { wall_name: "Wall (edited)", ..Default::default() };
    let (out, warnings) = merge(&pair(building("a", &Building::default()), building("b", &edited)), &ifc4());
    let walls = lines_of(&out, "IFCWALL");
    assert_eq!(walls.len(), 2, "{out}");
    let wall = guid("wall");
    let original: Vec<_> = walls.iter().filter(|l| l.contains(&format!("'{wall}'"))).collect();
    assert_eq!(original.len(), 1);
    assert!(original[0].contains("'Wall'"));
    assert!(walls.iter().any(|l| !l.contains(&format!("'{wall}'")) && l.contains("'Wall (edited)'")));
    assert_eq!(lines_of(&out, "IFCDOOR").len(), 1, "unedited, so still unified");
    assert_eq!(warnings, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {wall}"
    )]);
}

#[test]
fn an_unedited_copy_still_unifies_however_it_is_spelled() {
    let mut respelled = building("b", &Building::default());
    respelled[5] = format!("#6 = ifcwall( '{}' , $ ,'Wall',/* same wall */$,$,#99,$,'W-1',.standard.);", guid("wall"));
    respelled[6] = door("2.10E0,.900,.DOOR.,$,$"); // `.900` is `0.9`: the shared STEP number reader
    respelled.push("#99=IFCLOCALPLACEMENT($,$);".into());
    assert_eq!(lines_of(&respelled[5], "IFCWALL").len(), 1); // the count would see the copy if it were written
    let (out, warnings) = merge(&pair(building("a", &Building::default()), respelled), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALL").len(), 1, "{out}");
    assert_eq!(lines_of(&out, "IFCDOOR").len(), 1);
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_storey_whose_name_differs_unifies_containers_are_shared_on_purpose() {
    let a = file("IFC4", &building("a", &Building::default()));
    let b = file("IFC4", &building("b", &Building { storey_name: "L1 (structure)", ..Default::default() }));
    let opts = MergedOptions { merge_storeys: StoreyMergeStrategy::ByName, ..ifc4() };
    let (out, stats) = export_merged_models(
        &[
            MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b.as_bytes(), id: "b".into(), included: None },
        ],
        &opts,
    );
    assert_eq!(lines_of(&out, "IFCBUILDINGSTOREY").len(), 1, "{out}");
    assert_eq!(lines_of(&out, "IFCWALL").len(), 1);
    assert!(stats.warnings.iter().all(|w| !w.contains("(#12648)")), "{:?}", stats.warnings);
    assert_eq!(
        stats.warnings.iter().filter(|w| w.contains("(#12661)")).cloned().collect::<Vec<_>>(),
        vec![format!(
            "1 spatial container(s) unified by GlobalId with differing attributes; the earlier model's attributes were kept (#12661): IfcBuildingStorey {} from model b",
            guid("storey"),
        )],
    );
}

#[test]
fn the_warning_names_the_three_lowest_globalids_and_counts_every_record() {
    let extra = |tag: &str, name: &str| {
        let mut lines: Vec<String> = (4..=6).map(|n| format!("#{}=IFCCOLUMN('{}',$,'{name}',$,$,$,$,$,$);", 10 + n, guid(&format!("col{n}")))).collect();
        lines.extend(building(tag, &Building { wall_name: name, ..Default::default() }));
        lines
    };
    let (_, warnings) = merge(&pair(extra("a", "A"), extra("b", "B")), &ifc4());
    assert_eq!(warnings, vec![format!(
        "4 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}, {}, {}",
        guid("col4"), guid("col5"), guid("col6"),
    )]);
}

#[test]
fn same_schema_edits_lost_in_an_ifc2x3_downgrade_stay_apart_12720() {
    let wall = guid("wall");
    let input = |tag, schema, predefined| {
        let mut lines = building(tag, &Building::default())[..3].to_vec();
        lines.push(format!("#6=IFCWALLSTANDARDCASE('{wall}',$,'Wall',$,$,$,$,'W-1'{predefined});"));
        (tag.to_owned(), file(schema, &lines))
    };
    let a = input("a", "IFC4", ",$");
    let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    for (schema, predefined, count) in [("IFC4", ",$", 1), ("IFC4", ",.STANDARD.", 2), ("IFC2X3", "", 1)] {
        let (out, warnings) = merge(&[a.clone(), input("b", schema, predefined)], &opts);
        assert_eq!(lines_of(&out, "IFCWALLSTANDARDCASE").len(), count, "{out}");
        assert_eq!(warnings.iter().any(|w| w.contains(&wall)), count == 2, "{warnings:?}");
    }
}

#[test]
fn compares_converted_content_across_ifc2x3_and_ifc4_12720() {
    let base = building("a", &Building::default());
    let mut ifc2x3 = base[..5].to_vec();
    ifc2x3.push(format!("#6=IFCWALLSTANDARDCASE('{}',$,'Wall',$,$,$,$,'W-1');", guid("wall")));
    ifc2x3.push(door("2.1,0.9"));
    ifc2x3.push(base[7].clone());

    let mut ifc4_same = building("b", &Building { storey_name: "L1 (IFC4)", ..Default::default() });
    ifc4_same[5] = format!("#6=IFCWALLSTANDARDCASE('{}',$,'Wall',$,$,$,$,'W-1',$);", guid("wall"));
    ifc4_same[6] = door("2.1,0.9,$,$,$");
    // By name only: the renamed storey unifies by GlobalId, not by the elevation fallback.
    let by_name = MergedOptions { merge_storeys: StoreyMergeStrategy::ByName, ..ifc4() };
    let files_same = vec![("a".into(), file("IFC2X3", &ifc2x3)), ("b".into(), file("IFC4", &ifc4_same))];
    let (out_same, w_same) = merge(&files_same, &by_name);
    assert_eq!(lines_of(&out_same, "IFCBUILDINGSTOREY").len(), 1, "{out_same}");
    assert_eq!(lines_of(&out_same, "IFCWALLSTANDARDCASE").len(), 1, "{out_same}");
    assert_eq!(lines_of(&out_same, "IFCDOOR").len(), 1, "{out_same}");
    assert!(w_same.is_empty(), "{w_same:?}");

    let mut ifc4_edit = building("b", &Building { storey_name: "L1 (IFC4)", ..Default::default() });
    ifc4_edit[5] = format!("#6=IFCWALLSTANDARDCASE('{}',$,'Wall (edited)',$,$,$,$,'W-1',$);", guid("wall"));
    ifc4_edit[6] = door("2.4,0.9,$,$,$");
    let files_edit = vec![("a".into(), file("IFC2X3", &ifc2x3)), ("b".into(), file("IFC4", &ifc4_edit))];
    let (out_edit, w_edit) = merge(&files_edit, &by_name);
    assert_eq!(lines_of(&out_edit, "IFCBUILDINGSTOREY").len(), 1, "{out_edit}");
    assert_eq!(lines_of(&out_edit, "IFCWALLSTANDARDCASE").len(), 2, "{out_edit}");
    assert_eq!(lines_of(&out_edit, "IFCDOOR").len(), 2, "{out_edit}");
    assert_eq!(w_edit, vec![format!(
        "2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}, {}",
        guid("door"), guid("wall"),
    )]);

    // Downgrade target (IFC4 + IFC2X3 -> IFC2X3): trailing IFC4 slots trim before keying.
    let mut ifc4_src = building("a", &Building::default());
    ifc4_src[5] = format!("#6=IFCWALLSTANDARDCASE('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall"));
    let down_files = vec![("a".into(), file("IFC4", &ifc4_src)), ("b".into(), file("IFC2X3", &ifc2x3))];
    let (out_down, w_down) = merge(&down_files, &MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() });
    assert_eq!(lines_of(&out_down, "IFCWALLSTANDARDCASE").len(), 1, "{out_down}");
    assert_eq!(lines_of(&out_down, "IFCDOOR").len(), 1, "{out_down}");
    assert!(w_down.is_empty(), "{w_down:?}");

    // Quantity set members convert across schemas too (IFC2X3 4-slot vs IFC4 5-slot IfcQuantityLength).
    let qto_guid = guid("qschema");
    let mut q2x3 = ifc2x3.clone();
    q2x3.extend([
        "#20=IFCQUANTITYLENGTH('Width',$,$,1.5);".into(),
        format!("#30=IFCELEMENTQUANTITY('{qto_guid}',$,'Qto_Wall',$,$,(#20));"),
        format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid("rq2x3")),
    ]);
    let q4 = |len: &str| {
        let mut lines = ifc4_same.clone();
        lines.extend([
            format!("#20=IFCQUANTITYLENGTH('Width',$,$,{len},$);"),
            format!("#30=IFCELEMENTQUANTITY('{qto_guid}',$,'Qto_Wall',$,$,(#20));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid("rq4")),
        ]);
        lines
    };
    let (qs_out, qs_w) = merge(&[("a".into(), file("IFC2X3", &q2x3)), ("b".into(), file("IFC4", &q4("1.5")))], &ifc4());
    assert_eq!(lines_of(&qs_out, "IFCELEMENTQUANTITY").len(), 1, "{qs_out}");
    assert!(qs_w.is_empty(), "{qs_w:?}");
    let (qe_out, qe_w) = merge(&[("a".into(), file("IFC2X3", &q2x3)), ("b".into(), file("IFC4", &q4("2.5")))], &ifc4());
    assert_eq!(lines_of(&qe_out, "IFCELEMENTQUANTITY").len(), 2, "{qe_out}");
    assert!(qe_w[0].contains(&qto_guid), "{qe_w:?}");
}

#[test]
fn native_normalize_federates_metre_and_millimetre_repeats_12720() {
    let mm = Building { unit: ".MILLI.", door: door("2100.,900.,.DOOR.,$,$"), ..Default::default() };
    let files = pair(building("a", &Building::default()), building("b", &mm));
    let models: Vec<_> = files.iter().map(|(id, text)| MergedModel {
        content: text.as_bytes(), id: id.clone(), included: None,
    }).collect();
    let options = MergedOptions { unit_reconciliation: UnitReconciliation::Normalize, ..ifc4() };
    let (out, stats) = export_merged_models(&models, &options);
    assert!(stats.unit_rescale_required);
    assert_eq!(lines_of(&out, "IFCPROJECT").len(), 2);
    let doors = lines_of(&out, "IFCDOOR");
    assert_eq!(doors.len(), 2);
    assert!(doors[0].contains(",2.1,0.9,"));
    assert!(doors[1].contains(",2100.,900.,"));

    let auto = MergedOptions { unit_reconciliation: UnitReconciliation::Auto, ..ifc4() };
    let (out, stats) = export_merged_models(&models, &auto);
    assert_eq!(lines_of(&out, "IFCPROJECT").len(), 2);
    assert!(!stats.unit_rescale_required);
}

#[test]
fn compares_raw_content_across_m_and_mm_under_assume_shared_12720() {
    // Under AssumeShared emission does not rescale values, so content keys stay
    // unscaled: a caller supplying pre-normalized raw 2.1/0.9 values under a
    // .MILLI. declaration stays unified, while edited raw 2.4/0.9 splits.
    let opts = MergedOptions { unit_reconciliation: UnitReconciliation::AssumeShared, merge_storeys: StoreyMergeStrategy::ByName, ..ifc4() };
    let mm_same_raw = Building { unit: ".MILLI.", storey_name: "L1 (mm)", door: door("2.1,0.9,.DOOR.,$,$"), ..Default::default() };
    let (out_same, w_same) = merge(&pair(building("a", &Building::default()), building("b", &mm_same_raw)), &opts);
    assert_eq!(lines_of(&out_same, "IFCBUILDINGSTOREY").len(), 1, "{out_same}");
    assert_eq!(lines_of(&out_same, "IFCWALL").len(), 1, "{out_same}");
    assert_eq!(lines_of(&out_same, "IFCDOOR").len(), 1, "{out_same}");
    assert!(w_same.is_empty(), "{w_same:?}");

    let mm_edit_raw = Building {
        unit: ".MILLI.",
        storey_name: "L1 (mm)",
        wall_name: "Wall (edited)",
        door: door("2.4,0.9,.DOOR.,$,$"),
    };
    let (out_edit, w_edit) = merge(&pair(building("a", &Building::default()), building("b", &mm_edit_raw)), &opts);
    assert_eq!(lines_of(&out_edit, "IFCBUILDINGSTOREY").len(), 1, "{out_edit}");
    assert_eq!(lines_of(&out_edit, "IFCWALL").len(), 2, "{out_edit}");
    assert_eq!(lines_of(&out_edit, "IFCDOOR").len(), 2, "{out_edit}");
    assert_eq!(w_edit, vec![format!(
        "2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}, {}",
        guid("door"), guid("wall"),
    )]);

    // Raw 2100. vs 2.1 is NOT rescaled under AssumeShared, so both raw records stay apart.
    let mm_unscaled = Building { unit: ".MILLI.", door: door("2100.,900.,.DOOR.,$,$"), ..Default::default() };
    let (out_unscaled, w_unscaled) = merge(&pair(building("a", &Building::default()), building("b", &mm_unscaled)), &opts);
    assert_eq!(lines_of(&out_unscaled, "IFCWALL").len(), 1, "{out_unscaled}");
    assert_eq!(lines_of(&out_unscaled, "IFCDOOR").len(), 2, "{out_unscaled}");
    assert_eq!(w_unscaled, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("door"),
    )]);
}

/// A wall with Pset_Own (A = `value`), its member at `member`, as a re-export would number it.
fn with_pset(tag: &str, value: &str, member: u32) -> Vec<String> {
    let mut lines = building(tag, &Building::default());
    lines.push(format!("#{member}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('{value}'),$);"));
    lines.push(format!("#30=IFCPROPERTYSET('{}',$,'Pset_Own',$,(#{member}));", guid("pset")));
    lines.push(format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid("rdp")));
    lines
}

#[test]
fn distinct_large_ifcintegers_keep_both_property_sets_12648() {
    let integer_set = |tag: &str, value: &str| {
        let lines: Vec<_> = with_pset(tag, "placeholder", 20).into_iter()
            .map(|line| line.replace("IFCLABEL('placeholder')", &format!("IFCINTEGER({value})"))).collect();
        (tag.to_owned(), file("IFC4", &lines))
    };
    let models = [integer_set("a", "9007199254740992"), integer_set("b", "9007199254740993"),
                  integer_set("c", "+09007199254740993")];
    let (edited, _) = merge(&models[..2], &ifc4());
    assert_eq!(lines_of(&edited, "IFCPROPERTYSET").len(), 2);
    let (respelled, _) = merge(&models[1..], &ifc4());
    assert_eq!(lines_of(&respelled, "IFCPROPERTYSET").len(), 1);
}

#[test]
fn a_property_set_is_kept_apart_when_only_a_members_value_was_edited() {
    let (out, warnings) = merge(&pair(with_pset("a", "a", 20), with_pset("b", "changed", 21)), &ifc4());
    let sets = lines_of(&out, "IFCPROPERTYSET");
    assert_eq!(sets.len(), 2, "{out}");
    let edited = sets.iter().find(|l| !l.contains(&format!("'{}'", guid("pset")))).unwrap();
    let member = edited.rsplit("(#").next().unwrap().trim_end_matches("));");
    assert!(out.contains(&format!("#{member}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);")), "{out}");
    assert_eq!(lines_of(&out, "IFCWALL").len(), 1);
    // The one wall now carries both sets, each from its own model: kept, and said so.
    assert_eq!(lines_of(&out, "IFCRELDEFINESBYPROPERTIES").len(), 2);
    assert_eq!(warnings, vec![
        format!("1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}", guid("pset")),
        format!("1 element(s) now carry property sets of the same name from different models, all kept (#12648): {} now carries two Pset_Own: from model a and model b", guid("wall")),
    ]);
}

#[test]
fn an_element_with_two_same_name_sets_is_named_when_the_later_one_is_assigned_through_a_definition_set() {
    let typed: Vec<String> = with_pset("b", "changed", 21)
        .into_iter()
        .map(|line| {
            if line.starts_with("#31=") { line.replace(",#30);", ",IFCPROPERTYSETDEFINITIONSET((#30)));") } else { line }
        })
        .collect();
    let (_, warnings) = merge(&pair(with_pset("a", "a", 20), typed), &ifc4());
    assert_eq!(warnings, vec![
        format!("1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}", guid("pset")),
        format!("1 element(s) now carry property sets of the same name from different models, all kept (#12648): {} now carries two Pset_Own: from model a and model b", guid("wall")),
    ]);
}

#[test]
fn an_element_with_two_same_name_sets_is_named_when_the_later_relation_is_wrapped() {
    let wrapped: Vec<String> = with_pset("b", "changed", 21)
        .into_iter()
        .map(|line| if line.starts_with("#31=") { line.replace("$,(#6)", "$,\n(#6)") } else { line })
        .collect();
    let (_, warnings) = merge(&pair(with_pset("a", "a", 20), wrapped), &ifc4());
    assert_eq!(warnings, vec![
        format!("1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}", guid("pset")),
        format!("1 element(s) now carry property sets of the same name from different models, all kept (#12648): {} now carries two Pset_Own: from model a and model b", guid("wall")),
    ]);
}

#[test]
fn a_property_set_whose_members_are_the_same_still_unifies() {
    let (out, warnings) = merge(&pair(with_pset("a", "a", 20), with_pset("b", "a", 21)), &ifc4());
    assert_eq!(lines_of(&out, "IFCPROPERTYSET").len(), 1, "{out}");
    assert_eq!(lines_of(&out, "IFCPROPERTYSINGLEVALUE").len(), 1, "orphaned member from model b must be withheld:\n{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_property_set_whose_members_are_listed_in_another_order_unifies_has_properties_is_a_set() {
    let two_members = |tag: &str, list: &str| {
        let mut lines = building(tag, &Building::default());
        lines.push("#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);".into());
        lines.push("#21=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);".into());
        lines.push(format!("#30=IFCPROPERTYSET('{}',$,'Pset_Own',$,{list});", guid("pset")));
        lines.push(format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid("rdp")));
        lines
    };
    let (out, warnings) = merge(&pair(two_members("a", "(#20,#21)"), two_members("b", "(#21,#20)")), &ifc4());
    assert_eq!(lines_of(&out, "IFCPROPERTYSET").len(), 1, "{out}");
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_copy_whose_text_is_escaped_another_way_unifies() {
    let a = Building { wall_name: r"Wand S\X2\00FC\X0\d", ..Default::default() };
    let b = Building { wall_name: r"Wand S\X\FCd", ..Default::default() }; // both `Wand Süd`
    let (out, warnings) = merge(&pair(building("a", &a), building("b", &b)), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALL").len(), 1, "{out}");
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_later_models_second_copy_of_a_globalid_counts_as_in_typescript() {
    // B repeats A's wall unchanged (unified) and again, edited, under the same GlobalId.
    let mut b = building("b", &Building::default());
    b.push(format!("#9=IFCWALL('{}',$,'Wall (copy)',$,$,$,$,'W-2',.STANDARD.);", guid("wall")));
    let (out, warnings) = merge(&pair(building("a", &Building::default()), b), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALL").len(), 2, "{out}");
    assert_eq!(warnings, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("wall"),
    )]);
}

/// A building whose wall type holds `value`, typing `members`.
fn wall_typed(tag: &str, value: &str, members: &str, extra: &[String]) -> Vec<String> {
    let mut lines = building(tag, &Building::default());
    lines.extend_from_slice(extra);
    lines.push(format!("#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('{value}'),$);"));
    lines.push(format!("#30=IFCPROPERTYSET('{}',$,'Pset_Type',$,(#20));", guid("tpset")));
    lines.push(format!("#40=IFCWALLTYPE('{}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);", guid("walltype")));
    lines.push(format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,({members}),#40);", guid("rdt")));
    lines
}

fn took_type(warnings: &[String]) -> Vec<&str> {
    warnings.iter().map(String::as_str).filter(|w| w.contains("take a later model's edited type")).collect()
}

/// The re-stamped wall type's id and GlobalId.
fn edited_type(out: &str) -> (&str, &str) {
    let walltype = format!("'{}'", guid("walltype"));
    let edited = lines_of(out, "IFCWALLTYPE").into_iter().find(|l| !l.contains(&walltype)).expect("edited type");
    (edited.split('=').next().unwrap(), edited.split('\'').nth(1).unwrap())
}

#[test]
fn a_wall_type_is_restamped_with_its_edited_property_set_so_the_set_is_not_orphaned() {
    let (out, warnings) = merge(&pair(wall_typed("a", "a", "#6", &[]), wall_typed("b", "changed", "#6", &[])), &ifc4());
    let types = lines_of(&out, "IFCWALLTYPE");
    assert_eq!(types.len(), 2, "{out}");
    let (edited_id, edited_guid) = edited_type(&out);
    let edited = types.iter().find(|l| l.starts_with(&format!("{edited_id}="))).unwrap();
    let set_id = edited.split(",(#").nth(1).unwrap().split(')').next().unwrap();
    let set = out.lines().find(|l| l.starts_with(&format!("#{set_id}="))).unwrap();
    assert!(!set.contains(&format!("'{}'", guid("tpset"))), "{set}");
    let member = set.rsplit("(#").next().unwrap().trim_end_matches("));");
    assert!(out.contains(&format!("#{member}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('changed'),$);")), "{out}");
    // The wall unified, and IsTypedBy is SET [0:1] (#5471): it keeps one typing relation, B's to the
    // edited type (#12741). A's relation typed only the wall, so it is not written.
    let typing = lines_of(&out, "IFCRELDEFINESBYTYPE");
    assert!(typing.len() == 1 && typing[0].ends_with(&format!(",(#6),{edited_id});")), "{out}");
    assert_eq!(warnings, vec![format!(
        "2 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}, {}",
        guid("tpset"), guid("walltype"),
    ), format!(
        // The wall changed type: said so.
        "1 occurrence(s) take a later model's edited type over an earlier model's type (#12648): wall {} typed by {} from model b",
        guid("wall"), edited_guid,
    )]);
}

#[test]
fn a_new_column_stays_typed_by_the_edited_type_and_only_the_unified_wall_is_named() {
    let column = format!("#9=IFCCOLUMN('{}',$,'C',$,$,$,$,$,.COLUMN.);", guid("column"));
    let b = wall_typed("b", "changed", "#6,#9", &[column]);
    let (out, warnings) = merge(&pair(wall_typed("a", "a", "#6", &[]), b), &ifc4());
    let (edited_id, edited_guid) = edited_type(&out);
    let column_id = lines_of(&out, "IFCCOLUMN")[0].split('=').next().unwrap();
    let typing_edited: Vec<&str> =
        lines_of(&out, "IFCRELDEFINESBYTYPE").into_iter().filter(|l| l.ends_with(&format!(",{edited_id});"))).collect();
    assert!(typing_edited.len() == 1 && typing_edited[0].contains(&format!(",(#6,{column_id}),")), "{out}");
    assert_eq!(took_type(&warnings), vec![format!(
        "1 occurrence(s) take a later model's edited type over an earlier model's type (#12648): wall {} typed by {edited_guid} from model b",
        guid("wall"),
    )]);
}

#[test]
fn the_model_whose_typing_rel_types_the_wall_is_named_and_an_occurrence_counts_once() {
    // C repeats B's edit, so its type unifies onto B's re-stamped copy: B's rel types the wall, C's repeats it.
    let files: Vec<(String, String)> = [("a", "a"), ("b", "changed"), ("c", "changed")]
        .iter()
        .map(|&(id, value)| (id.to_owned(), file("IFC4", &wall_typed(id, value, "#6", &[]))))
        .collect();
    let (out, warnings) = merge(&files, &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 2, "{out}");
    let (edited_id, edited_guid) = edited_type(&out);
    let typing = lines_of(&out, "IFCRELDEFINESBYTYPE");
    assert!(typing.len() == 1 && typing[0].ends_with(&format!(",(#6),{edited_id});")), "{out}");
    assert_eq!(took_type(&warnings), vec![format!(
        "1 occurrence(s) take a later model's edited type over an earlier model's type (#12648): wall {} typed by {edited_guid} from model b",
        guid("wall"),
    )]);
}

fn typed_with_new_set_guid(tag: &str, set_guid: &str, extra: &[String]) -> Vec<String> {
    let mut lines = building(tag, &Building::default());
    lines.push("#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);".into());
    lines.push(format!("#30=IFCPROPERTYSET('{}',$,'Pset_WallCommon',$,(#20));", guid(set_guid)));
    lines.push(format!("#40=IFCWALLTYPE('{}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);", guid("walltype")));
    lines.extend_from_slice(extra);
    lines
}

#[test]
fn a_type_whose_property_set_only_got_a_new_globalid_unifies_and_writes_that_set_once() {
    let (out, warnings) = merge(&pair(typed_with_new_set_guid("a", "p1", &[]), typed_with_new_set_guid("b", "p2", &[])), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 1, "{out}");
    // The later set and its member are named only by the unified type, so they are not written orphaned.
    let sets = lines_of(&out, "IFCPROPERTYSET");
    assert!(sets.len() == 1 && sets[0].contains(&format!("'{}'", guid("p1"))), "{out}");
    assert_eq!(lines_of(&out, "IFCPROPERTYSINGLEVALUE").len(), 1, "{out}");
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn the_later_set_of_a_unified_type_is_still_written_when_another_kept_record_names_it() {
    let related = [format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid("rdpb"))];
    let (out, _) = merge(&pair(typed_with_new_set_guid("a", "p1", &[]), typed_with_new_set_guid("b", "p2", &related)), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 1, "{out}");
    let later = lines_of(&out, "IFCPROPERTYSET").into_iter().find(|l| l.contains(&format!("'{}'", guid("p2")))).expect("later set written");
    let later_id = later.split('=').next().unwrap();
    assert!(lines_of(&out, "IFCRELDEFINESBYPROPERTIES")[0].ends_with(&format!(",{later_id});")), "{out}");
    assert_eq!(lines_of(&out, "IFCPROPERTYSINGLEVALUE").len(), 2, "{out}");
}

#[test]
fn the_later_set_is_still_written_when_the_record_naming_it_has_an_apostrophe_in_a_comment() {
    let related = [format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,/* it's */$,(#6),#30);", guid("rdpb"))];
    let (out, _) = merge(&pair(typed_with_new_set_guid("a", "p1", &[]), typed_with_new_set_guid("b", "p2", &related)), &ifc4());
    assert_eq!(lines_of(&out, "IFCPROPERTYSET").len(), 2, "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn preserves_an_explicitly_selected_property_set_when_its_duplicate_type_is_excluded_12648() {
    let a = file("IFC4", &typed_with_new_set_guid("a", "p1", &[]));
    let b = file("IFC4", &typed_with_new_set_guid("b", "p2", &[]));
    let models = [
        MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![30]) },
    ];
    let (out, _) = export_merged_models(&models, &ifc4());
    assert!(lines_of(&out, "IFCPROPERTYSET").iter().any(|line| line.contains(&guid("p2"))), "{out}");
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 1);
    assert!(dangling(&out).is_empty());
}

#[test]
fn the_later_set_of_a_unified_type_is_withheld_when_its_only_other_namer_is_not_included() {
    // The type reaches the wall; the relation names only the door, and is outside B's included closure, so it is
    // not written.
    let typing = |tag: &str| format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid(&format!("rdt{tag}")));
    let related = [typing("b"), format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#7),#30);", guid("rdpb"))];
    let (a, b) = (typed_with_new_set_guid("a", "p1", &[typing("a")]), typed_with_new_set_guid("b", "p2", &related));
    let (a, b) = (file("IFC4", &a), file("IFC4", &b));
    let models = [
        MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
        // Roots mirror visibleOnly with #7 hidden: #41 reaches #40 -> #30 -> #20 via forward closure, not direct selection.
        MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 6, 8, 41]) },
    ];
    let (out, _) = export_merged_models(&models, &ifc4());
    assert!(lines_of(&out, "IFCRELDEFINESBYPROPERTIES").is_empty(), "{out}");
    let sets = lines_of(&out, "IFCPROPERTYSET");
    assert!(sets.len() == 1 && sets[0].contains(&format!("'{}'", guid("p1"))), "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn a_third_models_set_is_written_apart_when_the_only_matching_copy_was_a_withheld_type_set() {
    // B's type unifies; its set repeats A's p2 with other content, so it is kept apart, then withheld with the type.
    // C's p2 set matches B's withheld one (1.0 == 1.00 in content_key), which was never written, so C's own set is
    // written apart rather than unifying onto B's. Distinct member ids & equivalent spellings prove rdpc targets C's set.
    let sets = |tag: &str, extra: Vec<String>| {
        let mut lines = building(tag, &Building::default());
        lines.extend(extra);
        file("IFC4", &lines)
    };
    let a = sets("a", vec![
        "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(1.),$);".into(),
        "#21=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(2.),$);".into(),
        format!("#30=IFCPROPERTYSET('{}',$,'Pset_T',$,(#20));", guid("p1")),
        format!("#32=IFCPROPERTYSET('{}',$,'Pset_T',$,(#21));", guid("p2")),
        format!("#33=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#7),#32);", guid("rdpa")),
        format!("#40=IFCWALLTYPE('{}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);", guid("walltype")),
    ]);
    let b = sets("b", vec![
        "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(1.0),$);".into(),
        format!("#30=IFCPROPERTYSET('{}',$,'Pset_T',$,(#20));", guid("p2")),
        format!("#40=IFCWALLTYPE('{}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);", guid("walltype")),
    ]);
    let c = sets("c", vec![
        "#25=IFCPROPERTYSINGLEVALUE('A',$,IFCREAL(1.00),$);".into(),
        format!("#35=IFCPROPERTYSET('{}',$,'Pset_T',$,(#25));", guid("p2")),
        format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#35);", guid("rdpc")),
    ]);
    let files: Vec<(String, String)> =
        [("a", a), ("b", b), ("c", c)].into_iter().map(|(id, f)| (id.to_string(), f)).collect();
    let (out, warnings) = merge(&files, &MergedOptions { drop_empty_containers: true, ..ifc4() });
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 1, "{out}");
    let psets = lines_of(&out, "IFCPROPERTYSET");
    assert_eq!(psets.len(), 3, "{out}");
    let id_of = |line: &str| line[1..line.find('=').unwrap()].to_string();
    let p1_id = id_of(psets.iter().find(|l| l.contains(&format!("'{}'", guid("p1")))).unwrap());
    let p2_id = id_of(psets.iter().find(|l| l.contains(&format!("'{}'", guid("p2")))).unwrap());
    let kept = psets.iter().find(|l| !l.contains(&format!("'{}'", guid("p1"))) && !l.contains(&format!("'{}'", guid("p2")))).unwrap();
    let kept_id = id_of(kept);
    let kept_member_id = &kept[kept.rfind("(#").unwrap() + 2..kept.rfind("));").unwrap()];
    let props = lines_of(&out, "IFCPROPERTYSINGLEVALUE");
    let kept_member = props.iter().find(|l| l.starts_with(&format!("#{kept_member_id}="))).unwrap();
    assert!(kept_member.contains("IFCREAL(1.00)"), "rdpc must target C's emitted set, not B's: {kept} -> {kept_member}");
    assert!(
        !psets.iter().any(|p| {
            let mid = &p[p.rfind("(#").unwrap() + 2..p.rfind("));").unwrap()];
            props.iter().any(|l| l.starts_with(&format!("#{mid}=")) && l.contains("IFCREAL(1.0)"))
        }),
        "B's withheld set must be absent: {out}",
    );
    let rels = lines_of(&out, "IFCRELDEFINESBYPROPERTIES");
    assert_eq!(rels.len(), 2, "{out}");
    assert!(rels.iter().any(|l| l.contains(&guid("rdpa")) && l.ends_with(&format!(",#{p2_id});"))), "{out}");
    assert!(rels.iter().any(|l| l.contains(&guid("rdpc")) && l.ends_with(&format!(",#{kept_id});"))), "{out}");
    assert!(lines_of(&out, "IFCWALLTYPE")[0].contains(&format!("(#{p1_id})")), "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    assert_eq!(warnings, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("p2"),
    )]);
}

#[test]
fn a_merge_whose_type_names_itself_among_its_property_sets_finishes() {
    let looped = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.push(format!("#40=IFCWALLTYPE('{}',$,'T',$,$,(#40),$,$,$,.NOTDEFINED.);", guid("walltype")));
        lines
    };
    let (out, _) = merge(&pair(looped("a"), looped("b")), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 1, "{out}");
}

#[test]
fn a_third_model_unifies_onto_the_second_models_matching_restamped_copy() {
    let edited = Building { wall_name: "Wall (edited)", ..Default::default() };
    let files: Vec<(String, String)> = [("a", building("a", &Building::default())), ("b", building("b", &edited)), ("c", building("c", &edited))]
        .into_iter()
        .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
        .collect();
    let (out, warnings) = merge(&files, &ifc4());
    let walls = lines_of(&out, "IFCWALL");
    assert_eq!(walls.len(), 2, "{out}");
    assert_eq!(walls.iter().filter(|l| l.contains("'Wall (edited)'")).count(), 1);
    assert_eq!(warnings, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("wall"),
    )]);
}

/// A project whose own site holds only an edited copy of the wall.
fn site_with_wall(tag: &str) -> Vec<String> {
    vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,$);", guid(&format!("p{tag}"))),
        format!("#2=IFCSITE('{}',$,'Site {tag}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid(&format!("site{tag}"))),
        format!("#3=IFCRELAGGREGATES('{}',$,$,$,#1,(#2));", guid(&format!("ra{tag}"))),
        format!("#4=IFCWALL('{}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);", guid("wall")),
        format!("#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#4),#2);", guid(&format!("rc{tag}"))),
    ]
}

#[test]
fn the_drop_planner_unifies_onto_a_restamped_copy_as_the_emit_loop_does() {
    // C's wall unifies onto B's re-stamped copy, which B's site already holds,
    // so C's site holds nothing once merged and is dropped.
    let files: Vec<(String, String)> = [("a", building("a", &Building::default())), ("b", site_with_wall("b")), ("c", site_with_wall("c"))]
        .into_iter()
        .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
        .collect();
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&files, &opts);
    assert!(out.contains(&guid("siteb")), "{out}");
    assert!(!out.contains(&guid("sitec")), "{out}");
    assert_eq!(lines_of(&out, "IFCWALL").len(), 2, "{out}");
}

#[test]
fn the_drop_planner_sees_the_copies_a_model_repeating_a_globalid_makes() {
    // B holds the wall twice: edited (kept apart, a copy, in B's site) and unedited. C and D repeat
    // the edit, so both unify onto B's copy, which B's site already holds: their sites hold nothing.
    let mut b = site_with_wall("b");
    b.push(format!("#9=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    let files: Vec<(String, String)> = [("a", building("a", &Building::default())), ("b", b), ("c", site_with_wall("c")), ("d", site_with_wall("d"))]
        .into_iter()
        .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
        .collect();
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&files, &opts);
    assert!(out.contains(&guid("siteb")), "{out}");
    assert!(!out.contains(&guid("sitec")), "{out}");
    assert!(!out.contains(&guid("sited")), "{out}");
    assert_eq!(lines_of(&out, "IFCWALL").iter().filter(|l| l.contains("'Wall (edited)'")).count(), 1, "{out}");
}

#[test]
fn the_drop_planner_reaches_the_same_verdict_as_the_emit_loop() {
    // B's own site holds only an edited copy of A's wall. The emit loop keeps
    // that wall apart and writes B's containment of it, so the planner must
    // not resolve the wall onto A's (whose containment would then make B's
    // edge redundant) and drop B's site as empty.
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&pair(building("a", &Building::default()), site_with_wall("b")), &opts);
    let site_b = lines_of(&out, "IFCSITE").into_iter().find(|l| l.contains(&guid("siteb"))).unwrap();
    let site_b_id = &site_b[1..site_b.find('=').unwrap()];
    let edited = lines_of(&out, "IFCWALL").into_iter().find(|l| l.contains("'Wall (edited)'")).unwrap();
    let id = &edited[1..edited.find('=').unwrap()];
    let holders: Vec<&str> = lines_of(&out, "IFCRELCONTAINEDINSPATIALSTRUCTURE")
        .into_iter()
        .filter(|l| l.contains(&format!("(#{id},")) || l.contains(&format!("(#{id})")) || l.contains(&format!(",#{id},")) || l.contains(&format!(",#{id})")))
        .collect();
    assert_eq!(holders.len(), 1, "{out}");
    assert!(holders[0].ends_with(&format!(",#{site_b_id});")), "edited wall should stay in B's site #{site_b_id}: {}", holders[0]);
}

#[test]
fn an_edited_leaf_inside_a_complex_property_keeps_the_property_set_apart() {
    let pset_guid = guid("psetcomplex");
    let with_complex = |tag: &str, leaf: &str, reversed: bool| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#20=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('{leaf}'),$);"),
            "#21=IFCPROPERTYSINGLEVALUE('Peer',$,IFCLABEL('same'),$);".into(),
            if reversed {
                "#22=IFCCOMPLEXPROPERTY('Inner',$,'Usage',(#21,#20));".into()
            } else {
                "#22=IFCCOMPLEXPROPERTY('Inner',$,'Usage',(#20,#21));".into()
            },
            "#23=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#22));".into(),
            format!("#30=IFCPROPERTYSET('{pset_guid}',$,'Pset_Nested',$,(#23));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rd{tag}"))),
        ]);
        lines
    };

    // Edited child inside nested IfcComplexProperty keeps the property set distinct.
    let (out, warnings) = merge(&pair(with_complex("a", "v1", false), with_complex("b", "v2", false)), &ifc4());
    assert_eq!(lines_of(&out, "IFCPROPERTYSET").len(), 2, "{out}");
    assert!(out.contains("IFCLABEL('v1')") && out.contains("IFCLABEL('v2')"), "{out}");
    assert_eq!(dangling(&out), Vec::<String>::new());
    assert!(warnings.iter().any(|w| w.contains(&pset_guid)), "{warnings:?}");

    // Identical nested IfcComplexProperty (even with reordered child SET) unifies.
    let (same, same_warnings) = merge(&pair(with_complex("a", "v1", false), with_complex("b", "v1", true)), &ifc4());
    assert_eq!(lines_of(&same, "IFCPROPERTYSET").len(), 1, "{same}");
    assert_eq!(same_warnings, Vec::<String>::new());
}

#[test]
fn a_cyclic_complex_property_and_an_edited_complex_quantity_are_handled_safely() {
    let pset_guid = guid("psetcycle");
    let cyclic = |tag: &str, id_a: u32, id_b: u32| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#{id_a}=IFCCOMPLEXPROPERTY('LoopA',$,'Usage',(#{id_b}));"),
            format!("#{id_b}=IFCCOMPLEXPROPERTY('LoopB',$,'Usage',(#{id_a}));"),
            format!("#30=IFCPROPERTYSET('{pset_guid}',$,'Pset_Cycle',$,(#{id_a}));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rcy{tag}"))),
        ]);
        lines
    };
    let (out, warnings) = merge(&pair(cyclic("a", 20, 21), cyclic("b", 50, 51)), &ifc4());
    assert_eq!(lines_of(&out, "IFCPROPERTYSET").len(), 1, "{out}");
    assert_eq!(lines_of(&out, "IFCCOMPLEXPROPERTY").len(), 2, "the later cycle has no owner left (#12718):\n{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    assert_eq!(warnings, Vec::<String>::new());
    // A cycle another written set still names is kept whole.
    let mut named = cyclic("b", 50, 51);
    named.extend([
        format!("#35=IFCPROPERTYSET('{}',$,'Pset_Live',$,(#50));", guid("psetlive")),
        format!("#36=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#7),#35);", guid("rlive")),
    ]);
    let (live, _) = merge(&pair(cyclic("a", 20, 21), named), &ifc4());
    assert_eq!(lines_of(&live, "IFCPROPERTYSET").len(), 2, "{live}");
    assert_eq!(lines_of(&live, "IFCCOMPLEXPROPERTY").len(), 4, "{live}");
    assert!(dangling(&live).is_empty(), "{:?}\n{live}", dangling(&live));

    let qto_guid = guid("qtocomplex");
    let with_qto = |tag: &str, length: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#20=IFCQUANTITYLENGTH('Width',$,$,{length},$);"),
            "#21=IFCPHYSICALCOMPLEXQUANTITY('Sub',$,(#20),'Part',$,$);".into(),
            format!("#30=IFCELEMENTQUANTITY('{qto_guid}',$,'Qto_Nested',$,$,(#21));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rq{tag}"))),
        ]);
        lines
    };
    let (q_out, q_warnings) = merge(&pair(with_qto("a", "1.5"), with_qto("b", "2.5")), &ifc4());
    assert_eq!(lines_of(&q_out, "IFCELEMENTQUANTITY").len(), 2, "{q_out}");
    assert!(q_warnings.iter().any(|w| w.contains(&qto_guid)), "{q_warnings:?}");

    let (q_same, q_same_warnings) = merge(&pair(with_qto("a", "1.5"), with_qto("b", "1.50")), &ifc4());
    assert_eq!(lines_of(&q_same, "IFCELEMENTQUANTITY").len(), 1, "{q_same}");
    assert_eq!(q_same_warnings, Vec::<String>::new());

    // 30-level shared diamond DAG (60 compound records, 2^30 paths): linear-time memoized digest.
    let dag_guid = guid("psetdag");
    let diamond = |tag: &str, leaf: &str| {
        let mut lines = building(tag, &Building::default());
        for level in 0..30u32 {
            let a = 20 + level * 2;
            let b = a + 1;
            let children = if level == 29 { "(#200)".to_owned() } else { format!("(#{},#{})", a + 2, a + 3) };
            lines.push(format!("#{a}=IFCCOMPLEXPROPERTY('A{level}',$,'U',{children});"));
            lines.push(format!("#{b}=IFCCOMPLEXPROPERTY('B{level}',$,'U',{children});"));
        }
        lines.extend([
            format!("#200=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('{leaf}'),$);"),
            format!("#201=IFCPROPERTYSET('{dag_guid}',$,'Pset_Dag',$,(#20,#21));"),
            format!("#202=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#201);", guid(&format!("rdg{tag}"))),
        ]);
        lines
    };
    let (dag_same, dag_same_w) = merge(&pair(diamond("a", "v1"), diamond("b", "v1")), &ifc4());
    assert_eq!(lines_of(&dag_same, "IFCPROPERTYSET").len(), 1, "{dag_same}");
    assert_eq!(dag_same_w, Vec::<String>::new());
    let (dag_edit, dag_edit_w) = merge(&pair(diamond("a", "v1"), diamond("b", "v2")), &ifc4());
    assert_eq!(lines_of(&dag_edit, "IFCPROPERTYSET").len(), 2, "{dag_edit}");
    assert!(dag_edit_w.iter().any(|w| w.contains(&dag_guid)), "{dag_edit_w:?}");
}

#[test]
fn project_library_compares_content_rather_than_unifying_as_a_shared_container() {
    let lib_guid = guid("projlib");
    let with_library = |tag: &str, name: &str| {
        let mut lines = building(tag, &Building::default());
        lines.push(format!("#20=IFCPROJECTLIBRARY('{lib_guid}',$,'{name}',$,$,$,$,(#3),$);"));
        lines
    };

    let (out, warnings) = merge(&pair(with_library("a", "Lib A"), with_library("b", "Lib B")), &ifc4());
    let libs = lines_of(&out, "IFCPROJECTLIBRARY");
    assert_eq!(libs.len(), 2, "{out}");
    assert!(libs.iter().any(|l| l.contains("'Lib A'")) && libs.iter().any(|l| l.contains("'Lib B'")), "{out}");
    assert_eq!(warnings, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {lib_guid}"
    )]);

    let (same, same_warnings) = merge(&pair(with_library("a", "Lib A"), with_library("b", "Lib A")), &ifc4());
    assert_eq!(lines_of(&same, "IFCPROJECTLIBRARY").len(), 1, "{same}");
    assert_eq!(same_warnings, Vec::<String>::new());
}

#[test]
fn a_later_local_duplicate_after_an_edited_copy_is_restamped_not_unified() {
    let mut b = building("b", &Building { wall_name: "Wall (edited)", ..Default::default() });
    b.push(format!("#9=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    let (out, warnings) = merge(&pair(building("a", &Building::default()), b), &ifc4());
    let walls = lines_of(&out, "IFCWALL");
    assert_eq!(walls.len(), 3, "{out}");
    assert_eq!(walls.iter().filter(|l| l.contains("'Wall (edited)'")).count(), 1, "{out}");
    let guids: Vec<&str> = walls.iter().map(|l| {
        let start = l.find('\'').unwrap() + 1;
        &l[start..start + 22]
    }).collect();
    assert_eq!(guids.iter().copied().collect::<std::collections::HashSet<_>>().len(), 3, "all 3 walls must have distinct GlobalIds: {guids:?}");
    assert_eq!(guids.iter().filter(|&&g| g == guid("wall")).count(), 1, "exactly 1 wall retains the original GlobalId: {guids:?}");
    assert_eq!(warnings, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("wall"),
    )]);
}

#[test]
fn ordered_property_set_definitions_and_non_finite_reals_respect_content_gate() {
    let rdp_guid = guid("rdplist");
    let with_rdp = |tag: &str, list: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#20=IFCSECTIONREINFORCEMENTPROPERTIES(0.,10.,$,$,.NOTDEFINED.,(#22));".into(),
            "#21=IFCSECTIONREINFORCEMENTPROPERTIES(10.,20.,$,$,.NOTDEFINED.,(#22));".into(),
            "#22=IFCREINFORCEMENTBARPROPERTIES('B',1.,'S',$,$,$);".into(),
            format!("#30=IFCREINFORCEMENTDEFINITIONPROPERTIES('{rdp_guid}',$,'R',$,'Desc',{list});"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rrd{tag}"))),
        ]);
        lines
    };
    let (rev_out, rev_w) = merge(&pair(with_rdp("a", "(#20,#21)"), with_rdp("b", "(#21,#20)")), &ifc4());
    assert_eq!(lines_of(&rev_out, "IFCREINFORCEMENTDEFINITIONPROPERTIES").len(), 2, "{rev_out}");
    assert!(rev_w.iter().any(|w| w.contains(&rdp_guid)), "{rev_w:?}");
    let (same_out, same_w) = merge(&pair(with_rdp("a", "(#20,#21)"), with_rdp("b", "(#20,#21)")), &ifc4());
    assert_eq!(lines_of(&same_out, "IFCREINFORCEMENTDEFINITIONPROPERTIES").len(), 1, "{same_out}");
    assert!(same_w.is_empty(), "{same_w:?}");

    let (inf_out, inf_w) = merge(
        &pair(
            building("a", &Building { door: door("1.E400,0.9,.DOOR.,$,$"), ..Default::default() }),
            building("b", &Building { door: door("2.E400,0.9,.DOOR.,$,$"), ..Default::default() }),
        ),
        &ifc4(),
    );
    assert_eq!(lines_of(&inf_out, "IFCDOOR").len(), 2, "{inf_out}");
    assert!(inf_w.iter().any(|w| w.contains(&guid("door"))), "{inf_w:?}");
}

#[test]
fn remerging_a_kept_apart_copy_under_its_minted_global_id_unifies() {
    let edited = Building { wall_name: "Wall (edited)", ..Default::default() };
    let (first_out, _) = merge(&pair(building("a", &Building::default()), building("b", &edited)), &ifc4());
    let edited_wall = lines_of(&first_out, "IFCWALL").into_iter().find(|l| l.contains("'Wall (edited)'")).unwrap();
    let start = edited_wall.find('\'').unwrap() + 1;
    let minted = &edited_wall[start..start + 22];
    assert_ne!(minted, guid("wall"));

    // Model C carries the same edited wall already under the minted GlobalId H.
    let mut c = building("c", &edited);
    c[5] = format!("#6=IFCWALL('{minted}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);");
    let files: Vec<(String, String)> = [
        ("ab".to_string(), first_out),
        ("c".to_string(), file("IFC4", &c)),
    ].into();
    let (remerged, warnings) = merge(&files, &ifc4());
    assert_eq!(lines_of(&remerged, "IFCWALL").len(), 2, "{remerged}");
    assert!(warnings.is_empty(), "re-merging under minted GlobalId should unify without warning: {warnings:?}");
}

#[test]
fn shared_compound_at_depth_limit_is_member_order_independent_in_merge() {
    let pset_guid = guid("psetbound");
    let make = |tag: &str, list: &str| {
        let mut lines = building(tag, &Building::default());
        for n in 20..=50u32 {
            lines.push(format!("#{n}=IFCCOMPLEXPROPERTY('L{n}',$,'U',(#{}));", n + 1));
        }
        lines.push("#51=IFCCOMPLEXPROPERTY('L51',$,'U',(#60));".into());
        lines.push("#60=IFCCOMPLEXPROPERTY('Shared',$,'U',(#61));".into());
        lines.push("#61=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('v'),$);".into());
        lines.push(format!("#70=IFCPROPERTYSET('{pset_guid}',$,'Pset_Depth',$,{list});"));
        lines.push(format!("#71=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#70);", guid(&format!("rdp{tag}"))));
        lines
    };
    // Height 33 (#20..#51 -> #60): both member orders exceed MAX_COMPOUND_DEPTH and stay apart.
    let (over_a, _) = merge(&pair(make("a", "(#60,#20)"), make("b", "(#60,#20)")), &ifc4());
    let (over_b, _) = merge(&pair(make("a", "(#20,#60)"), make("b", "(#60,#20)")), &ifc4());
    assert_eq!(lines_of(&over_a, "IFCPROPERTYSET").len(), 2, "{over_a}");
    assert_eq!(lines_of(&over_b, "IFCPROPERTYSET").len(), 2, "{over_b}");
    // Height 32 (#21..#51 -> #60): both member orders stay within limit and unify.
    let (ok, ok_w) = merge(&pair(make("a", "(#60,#21)"), make("b", "(#21,#60)")), &ifc4());
    assert_eq!(lines_of(&ok, "IFCPROPERTYSET").len(), 1, "{ok}");
    assert!(ok_w.is_empty(), "{ok_w:?}");
}

#[test]
fn duplicate_typing_rel_for_same_edited_type_strips_without_false_warning() {
    let wt_guid = guid("walltype");
    let w2_guid = guid("wall2");
    let mut a = building("a", &Building::default());
    a.extend([
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdta")),
    ]);
    let edited_with_w2 = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#10=IFCWALL('{w2_guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);"),
            format!("#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#10),#4);", guid(&format!("rc2{tag}"))),
            format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);"),
            format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#10),#40);", guid(&format!("rdt{tag}"))),
        ]);
        lines
    };
    let files: Vec<(String, String)> = [
        ("a", a),
        ("b", edited_with_w2("b")),
        ("c", edited_with_w2("c")),
    ].into_iter().map(|(id, lines)| (id.to_string(), file("IFC4", &lines))).collect();
    let models: Vec<MergedModel> = files.iter().map(|(id, text)| MergedModel { content: text.as_bytes(), id: id.clone(), included: None }).collect();
    let (out, stats) = export_merged_models(&models, &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 2, "{out}");
    assert_eq!(lines_of(&out, "IFCRELDEFINESBYTYPE").len(), 2, "C's duplicate typing rel is stripped: {out}");
    assert!(
        took_type(&stats.warnings).is_empty(),
        "same-type duplicate rel must not emit a false retype warning: {:?}",
        stats.warnings
    );
}

#[test]
fn excluded_local_duplicate_does_not_block_visible_copy_from_unifying() {
    let a = file("IFC4", &building("a", &Building::default()));
    let mut b_lines = building("b", &Building::default());
    // #6 (same GlobalId, excluded) precedes #9 (same GlobalId, included).
    b_lines[5] = format!("#6=IFCWALL('{}',$,'Hidden Dup',$,$,$,$,'W-H',.STANDARD.);", guid("wall"));
    b_lines[7] = format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#9,#7),#4);", guid("rcb"));
    b_lines.push(format!("#9=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    let b = file("IFC4", &b_lines);
    let models = vec![
        MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 7, 8, 9]) },
    ];
    let (out, stats) = export_merged_models(&models, &ifc4());
    assert_eq!(lines_of(&out, "IFCWALL").len(), 1, "visible #9 should unify onto A's wall: {out}");
    assert!(stats.warnings.iter().all(|w| !w.contains("(#12648)")), "{:?}", stats.warnings);
}

#[test]
fn drop_planner_ignores_excluded_duplicate_of_newly_introduced_global_id() {
    let new_guid = guid("wallnew");
    let a = file("IFC4", &building("a", &Building::default()));
    let mut b_lines = building("b", &Building::default());
    // #60 (excluded) and #61 (included) share a GlobalId unseen in model A.
    b_lines.push(format!("#60=IFCWALL('{new_guid}',$,'Hidden Dup',$,$,$,$,'W-H',.STANDARD.);"));
    b_lines.push(format!("#61=IFCWALL('{new_guid}',$,'New Wall',$,$,$,$,'W-N',.STANDARD.);"));
    b_lines[7] = format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6,#7,#61),#4);", guid("rcb"));
    let b = file("IFC4", &b_lines);
    let c = file("IFC4", &[
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,$);", guid("pc")),
        format!("#2=IFCSITE('{}',$,'Site c',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("sitec")),
        format!("#3=IFCRELAGGREGATES('{}',$,$,$,#1,(#2));", guid("rac")),
        format!("#4=IFCWALL('{new_guid}',$,'New Wall',$,$,$,$,'W-N',.STANDARD.);"),
        format!("#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#4),#2);", guid("rcc")),
    ]);
    let models = vec![
        MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 6, 7, 8, 61]) },
        MergedModel { content: c.as_bytes(), id: "c".into(), included: None },
    ];
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, stats) = export_merged_models(&models, &opts);
    assert!(!out.contains(&guid("sitec")), "C's empty site should be dropped once C's wall unifies onto B's #61: {out}");
    let new_walls: Vec<&str> = lines_of(&out, "IFCWALL").into_iter().filter(|l| l.contains(&new_guid)).collect();
    assert_eq!(new_walls.len(), 1, "{out}");
    assert!(new_walls[0].contains("'New Wall'"), "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    assert!(stats.warnings.iter().all(|w| !w.contains("(#12648)")), "{:?}", stats.warnings);
}

#[test]
fn reports_duplicate_same_name_sets_when_related_objects_contains_inline_comments() {
    let pset_guid = guid("psetcmt");
    let mut a = building("a", &Building::default());
    a.extend([
        "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v1'),$);".into(),
        format!("#30=IFCPROPERTYSET('{pset_guid}',$,'Pset_Comment',$,(#20));"),
        format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#7),#30);", guid("rdpa")),
    ]);
    let mut b = building("b", &Building::default());
    b.extend([
        "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('v2'),$);".into(),
        format!("#30=IFCPROPERTYSET('{pset_guid}',$,/* note */'Pset_Comment',$,(#20));"),
        format!("#31 /* rel */ =IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6,/* note */#7),#30);", guid("rdpb")),
    ]);
    let (out, warnings) = merge(&pair(a, b), &ifc4());
    assert_eq!(lines_of(&out, "IFCPROPERTYSET").len(), 2, "{out}");
    assert_eq!(warnings, vec![
        format!(
            "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {pset_guid}"
        ),
        format!(
            "1 element(s) now carry property sets of the same name from different models, all kept (#12648): {} now carries two Pset_Comment: from model a and model b",
            guid("door"),
        ),
    ]);
}

#[test]
fn preserves_explicitly_selected_property_set_when_its_matching_type_is_also_selected_and_unifies() {
    let with_type = |tag: &str, set_guid: &str, extra: &[String]| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);".into(),
            format!("#30=IFCPROPERTYSET('{}',$,'Pset_T',$,(#20));", guid(set_guid)),
            format!("#40=IFCWALLTYPE('{}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);", guid("walltype")),
        ]);
        lines.extend(extra.iter().cloned());
        file("IFC4", &lines)
    };
    let a = with_type("a", "p1", &[format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdt"))]);
    let b = with_type("b", "p2", &[]);

    // Explicitly selecting both #30 and #40 in B: #40 unifies onto A's #40, but #30 and its member #20 survive.
    let (both, _) = export_merged_models(
        &[
            MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 6, 7, 8, 30, 40]) },
        ],
        &ifc4(),
    );
    assert_eq!(lines_of(&both, "IFCWALLTYPE").len(), 1, "{both}");
    let psets = lines_of(&both, "IFCPROPERTYSET");
    assert_eq!(psets.len(), 2, "{both}");
    assert!(psets.iter().any(|l| l.contains(&format!("'{}'", guid("p2")))), "{both}");
    assert!(dangling(&both).is_empty(), "{:?}\n{both}", dangling(&both));

    // Selecting only #40 (not #30) still withholds #30 when #40 unifies.
    let (type_only, _) = export_merged_models(
        &[
            MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 6, 7, 8, 40]) },
        ],
        &ifc4(),
    );
    assert_eq!(lines_of(&type_only, "IFCWALLTYPE").len(), 1, "{type_only}");
    let only_psets = lines_of(&type_only, "IFCPROPERTYSET");
    assert_eq!(only_psets.len(), 1, "{type_only}");
    assert!(only_psets[0].contains(&format!("'{}'", guid("p1"))), "{type_only}");
    assert!(dangling(&type_only).is_empty(), "{:?}\n{type_only}", dangling(&type_only));
}

#[test]
fn distinguishes_explicit_property_units_from_inherited_and_unifies_equal_explicit_units() {
    let pset_guid = guid("psetunit");
    let with_inherited = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#20=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(1.),$);".into(),
            format!("#30=IFCPROPERTYSET('{pset_guid}',$,'Pset_Unit',$,(#20));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rdu{tag}"))),
        ]);
        lines
    };
    let with_explicit_mm = |tag: &str, unit_id: u32| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#{unit_id}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"),
            format!("#20=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(1.),#{unit_id});"),
            format!("#30=IFCPROPERTYSET('{pset_guid}',$,'Pset_Unit',$,(#20));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rdu{tag}"))),
        ]);
        lines
    };
    let (diff_out, diff_w) = merge(&pair(with_inherited("a"), with_explicit_mm("b", 50)), &ifc4());
    assert_eq!(lines_of(&diff_out, "IFCPROPERTYSET").len(), 2, "{diff_out}");
    assert!(diff_w.iter().any(|w| w.contains(&pset_guid)), "{diff_w:?}");

    let (same_out, same_w) = merge(&pair(with_explicit_mm("a", 50), with_explicit_mm("b", 99)), &ifc4());
    assert_eq!(lines_of(&same_out, "IFCPROPERTYSET").len(), 1, "{same_out}");
    assert!(same_w.is_empty(), "{same_w:?}");
}

#[test]
fn bounds_total_expanded_key_bytes_for_shared_property_list_values() {
    let wt_guid = guid("walltypebig");
    let big_payload = format!("'{}'", "X".repeat(16384));
    let make_big = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.push(format!("#20=IFCPROPERTYLISTVALUE('Big',$,(IFCLABEL({big_payload}),IFCLABEL({big_payload})),$);"));
        let mut set_refs = Vec::new();
        for i in 0..40u32 {
            let id = 100 + i;
            lines.push(format!("#{id}=IFCPROPERTYSET('{}',$,'Pset_{i}',$,(#20));", guid(&format!("bs{tag}{i}"))));
            set_refs.push(format!("#{id}"));
        }
        lines.push(format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT',$,$,({}),$,$,$,.STANDARD.);", set_refs.join(",")));
        lines
    };
    let (out, warnings) = merge(&pair(make_big("a"), make_big("b")), &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 2, "{out}");
    assert!(warnings.iter().any(|w| w.contains(&wt_guid)), "{warnings:?}");
}

#[test]
fn keeps_cross_schema_type_with_different_property_set_apart_and_keeps_its_set_12720() {
    let wt_guid = guid("walltypex");
    let mut a = building("a", &Building::default());
    a.extend([
        "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('30'),$);".into(),
        format!("#30=IFCPROPERTYSET('{}',$,'Pset_WallCommon',$,(#20));", guid("xp1")),
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("xrdta")),
    ]);
    let mut b = building("b", &Building::default());
    b.extend([
        "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('60'),$);".into(),
        format!("#30=IFCPROPERTYSET('{}',$,'Pset_WallCommon',$,(#20));", guid("xp2")),
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);"),
    ]);
    let opts = MergedOptions { schema: Some("IFC4X3".into()), ..Default::default() };
    let (out, warnings) = merge(&[("a".into(), file("IFC4", &a)), ("b".into(), file("IFC4X3", &b))], &opts);
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 2, "{out}");
    assert!(warnings.iter().any(|w| w.contains(&wt_guid)), "{warnings:?}");
    let psets = lines_of(&out, "IFCPROPERTYSET");
    assert_eq!(psets.len(), 2, "{out}");
    let xp2_line = psets.iter().find(|l| l.contains(&format!("'{}'", guid("xp2")))).unwrap_or_else(|| panic!("{out}"));
    let list_open = xp2_line.rfind("(#").expect(xp2_line);
    let member_id: String = xp2_line[list_open + 2..].chars().take_while(|c| c.is_ascii_digit()).collect();
    let member_prefix = format!("#{member_id}=");
    let member_line = out.lines().find(|l| l.starts_with(&member_prefix)).unwrap_or_else(|| panic!("{out}"));
    assert!(member_line.contains("IFCLABEL('60')"), "xp2 target {member_line} must carry '60'\n{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn drops_later_empty_site_when_c_remerges_edited_wall_under_minted_global_id() {
    let site_with_edited_wall = |tag: &str, wall_guid: &str| vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("pm{tag}"))),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site {tag}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid(&format!("sitem{tag}"))),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("ram{tag}"))),
        format!("#6=IFCWALL('{wall_guid}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid(&format!("rcm{tag}"))),
    ];
    let wall = guid("wall");
    let (first_out, _) = merge(&pair(building("a", &Building::default()), site_with_edited_wall("b", &wall)), &ifc4());
    let edited_wall = lines_of(&first_out, "IFCWALL").into_iter().find(|l| l.contains("'Wall (edited)'")).unwrap();
    let start = edited_wall.find('\'').unwrap() + 1;
    let minted = edited_wall[start..start + 22].to_string();
    assert_ne!(minted, wall);

    let files: Vec<(String, String)> = [
        ("a", building("a", &Building::default())),
        ("b", site_with_edited_wall("b", &wall)),
        ("c", site_with_edited_wall("c", &minted)),
        ("d", site_with_edited_wall("d", &wall)),
    ]
    .into_iter()
    .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
    .collect();
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&files, &opts);
    assert!(out.contains(&guid("sitemb")), "{out}");
    assert!(!out.contains(&guid("sitemc")), "{out}");
    assert!(!out.contains(&guid("sitemd")), "{out}");
    assert_eq!(lines_of(&out, "IFCWALL").len(), 2, "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn refuses_underflowing_nonzero_reals_while_unifying_authored_zeroes() {
    let pset_guid = guid("psetuf");
    let with_real = |tag: &str, literal: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#20=IFCPROPERTYSINGLEVALUE('Tiny',$,IFCREAL({literal}),$);"),
            format!("#30=IFCPROPERTYSET('{pset_guid}',$,'Pset_Real',$,(#20));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rduf{tag}"))),
        ]);
        lines
    };
    let (uf_out, uf_w) = merge(&pair(with_real("a", "1.E-400"), with_real("b", "2.E-400")), &ifc4());
    assert_eq!(lines_of(&uf_out, "IFCPROPERTYSET").len(), 2, "{uf_out}");
    assert!(uf_w.iter().any(|w| w.contains(&pset_guid)), "{uf_w:?}");

    let (z_out, z_w) = merge(&pair(with_real("a", "0."), with_real("b", "-0.0E5")), &ifc4());
    assert_eq!(lines_of(&z_out, "IFCPROPERTYSET").len(), 1, "{z_out}");
    assert!(z_w.is_empty(), "{z_w:?}");
}

#[test]
fn records_winning_relating_type_with_leading_comment_trivia_without_false_warning() {
    let wt_guid = guid("walltypecmt");
    let w2_guid = guid("wall2cmt");
    let mut a = building("a", &Building::default());
    a.extend([
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdtca")),
    ]);
    let edited_with_w2 = |tag: &str, type_ref: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#10=IFCWALL('{w2_guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);"),
            format!("#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#10),#4);", guid(&format!("rc2c{tag}"))),
            format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);"),
            format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#10),{type_ref});", guid(&format!("rdtc{tag}"))),
        ]);
        lines
    };
    let files: Vec<(String, String)> = [
        ("a", a),
        ("b", edited_with_w2("b", "/* note */#40")),
        ("c", edited_with_w2("c", "#40")),
    ]
    .into_iter()
    .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
    .collect();
    let models: Vec<MergedModel> = files.iter().map(|(id, text)| MergedModel { content: text.as_bytes(), id: id.clone(), included: None }).collect();
    let (out, stats) = export_merged_models(&models, &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 2, "{out}");
    assert_eq!(lines_of(&out, "IFCRELDEFINESBYTYPE").len(), 2, "{out}");
    assert!(
        took_type(&stats.warnings).is_empty(),
        "commented winning RelatingType must not emit a false retype warning: {:?}",
        stats.warnings
    );
}

#[test]
fn folds_into_and_strips_hidden_members_from_comment_prefixed_relationship_lists() {
    let wt_guid = guid("walltypecf");
    let w2_guid = guid("wall2cf");
    let mut fold_a = building("a", &Building::default());
    fold_a.extend([
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41 /* owner */ =IFCRELDEFINESBYTYPE('{}',$,$,$,/* members */(#6),/* type */#40);", guid("rdtcfa")),
    ]);
    let mut fold_b = building("b", &Building::default());
    fold_b.extend([
        format!("#10=IFCWALL('{w2_guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);"),
        format!("#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#10),#4);", guid("rc2cfb")),
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#10),#40);", guid("rdtcfb")),
    ]);
    let folded_files = pair(fold_a.clone(), fold_b);
    let folded_models: Vec<MergedModel> =
        folded_files.iter().map(|(id, text)| MergedModel { content: text.as_bytes(), id: id.clone(), included: None }).collect();
    let (folded_out, folded_stats) = export_merged_models(&folded_models, &ifc4());
    let folded_rels = lines_of(&folded_out, "IFCRELDEFINESBYTYPE");
    assert_eq!(folded_rels.len(), 1, "{folded_out}");
    assert!(!folded_stats.warnings.iter().any(|w| w.contains("Could not add")), "{:?}", folded_stats.warnings);
    let fold_wall1_line = lines_of(&folded_out, "IFCWALL").into_iter().find(|l| l.contains(&guid("wall"))).unwrap();
    let fold_wall1_id: String = fold_wall1_line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    let wall2_line = lines_of(&folded_out, "IFCWALL").into_iter().find(|l| l.contains(&w2_guid)).unwrap();
    let wall2_id: String = wall2_line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    assert!(folded_rels[0].contains(&format!("/* members */(#{fold_wall1_id},#{wall2_id})")), "{}", folded_rels[0]);
    assert!(dangling(&folded_out).is_empty(), "{:?}\n{folded_out}", dangling(&folded_out));

    // B's edited type takes the wall from A's comment-prefixed rel, which keeps the door (#12741).
    let mut strip_a = fold_a.clone();
    *strip_a.last_mut().unwrap() =
        format!("#41 /* owner */ =IFCRELDEFINESBYTYPE('{}',$,$,$,/* members */(#6,#7),/* type */#40);", guid("rdtcfa"));
    let mut strip_b = building("b", &Building::default());
    strip_b.extend([
        format!("#10=IFCWALL('{w2_guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);"),
        format!("#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#10),#4);", guid("rc2sb")),
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,/* members */(#6,#10),#40);", guid("rdtsb")),
    ]);
    let (strip_out, _) = merge(&pair(strip_a, strip_b), &ifc4());
    let strip_rels = lines_of(&strip_out, "IFCRELDEFINESBYTYPE");
    assert_eq!(strip_rels.len(), 2, "{strip_out}");
    let rel_of = |rel: &str| *strip_rels.iter().find(|l| l.contains(&guid(rel))).unwrap();
    let b_wall2_line = lines_of(&strip_out, "IFCWALL").into_iter().find(|l| l.contains(&w2_guid)).unwrap();
    let b_wall2_id: String = b_wall2_line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    assert!(rel_of("rdtcfa").contains("/* members */(#7)"), "{strip_out}");
    assert!(rel_of("rdtsb").contains(&format!("/* members */(#6,#{b_wall2_id})")), "{strip_out}");

    let mut strip_all_b = building("b", &Building::default());
    strip_all_b.extend([
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,/* members */(#6),#40);", guid("rdtsall")),
    ]);
    // A's comment-prefixed rel typed only the wall, so it is not written, nor a blank line in its place.
    let (all_out, _) = merge(&pair(fold_a, strip_all_b), &ifc4());
    let all_rels = lines_of(&all_out, "IFCRELDEFINESBYTYPE");
    assert!(all_rels.len() == 1 && all_rels[0].contains(&guid("rdtsall")), "{all_out}");
    assert!(!all_out.contains("\n\n") && dangling(&all_out).is_empty(), "{all_out}");
}

#[test]
fn does_not_register_minted_alias_when_uncertain_relationship_collided_with_first_candidate() {
    let wt_guid = guid("walltypeunc");
    let wall = guid("wall");
    let first_candidate = ifc_lite_core::guid::deterministic(&format!("{wall}#b"));
    let second_candidate = ifc_lite_core::guid::deterministic(&format!("{wall}#b#0"));
    let mut a = building("a", &Building::default());
    a.extend([
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdtua")),
    ]);
    let b = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("pub")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site b',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteub")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid("raub")),
        format!("#6=IFCRELDEFINESBYTYPE('{first_candidate}',$,$,$,(#41),#40);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#41),#4);", guid("rcub")),
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCWALL('{wall}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);"),
    ];
    let c = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("puc")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site c',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteuc")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid("rauc")),
        format!("#6=IFCWALL('{second_candidate}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid("rcuc")),
    ];
    let files: Vec<(String, String)> = [("a", a), ("b", b), ("c", c)]
        .into_iter()
        .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
        .collect();
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&files, &opts);
    let walls = lines_of(&out, "IFCWALL");
    assert_eq!(walls.len(), 3, "{out}");
    assert!(walls.iter().any(|l| l.contains(&format!("'{first_candidate}'"))), "{out}");
    assert!(walls.iter().any(|l| l.contains(&format!("'{second_candidate}'"))), "{out}");
    assert!(out.contains(&guid("siteub")), "{out}");
    assert!(out.contains(&guid("siteuc")), "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn keeps_types_apart_when_has_property_sets_carries_non_dollar_property_reference_value() {
    let wt_guid = guid("walltyperef");
    let with_ref_set = |tag: &str, set_guid: &str, mat_name: &str, nested: bool| {
        let mut lines = building(tag, &Building::default());
        lines.push(format!("#50=IFCMATERIAL('{mat_name}',$,$);"));
        lines.push("#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,#50);".into());
        if nested {
            lines.push("#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#20));".into());
        }
        let member = if nested { "#21" } else { "#20" };
        lines.push(format!("#30=IFCPROPERTYSET('{set_guid}',$,'Pset_Ref',$,({member}));"));
        lines.push(format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);"));
        if tag == "a" {
            lines.push(format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdtrefa")));
        }
        lines
    };
    let line_by_id = |out: &str, id: &str| -> String {
        let prefix = format!("#{id}=");
        out.lines().find(|l| l.starts_with(&prefix)).expect("missing record").to_owned()
    };
    let single_list_ref = |line: &str| -> String {
        let open = line.rfind("(#").expect(line);
        line[open + 2..].chars().take_while(|c| c.is_ascii_digit()).collect()
    };
    for nested in [false, true] {
        let (out, _) = merge(
            &pair(with_ref_set("a", &guid("refp1"), "Paint", nested), with_ref_set("b", &guid("refp2"), "Tile", nested)),
            &ifc4(),
        );
        let wall_types = lines_of(&out, "IFCWALLTYPE");
        assert_eq!(wall_types.len(), 2, "{out}");
        let psets = lines_of(&out, "IFCPROPERTYSET");
        assert_eq!(psets.len(), 2, "{out}");
        let refp2_line = psets.iter().find(|l| l.contains(&format!("'{}'", guid("refp2")))).expect("{out}");
        let refp2_id: String = refp2_line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
        // Surviving re-stamped IFCWALLTYPE reaches refp2 -> (optional complex) -> Finish -> IFCMATERIAL('Tile',$,$).
        assert!(wall_types.iter().any(|l| l.contains(&format!("(#{refp2_id})"))), "{out}");
        let mut member = line_by_id(&out, &single_list_ref(refp2_line));
        if nested {
            assert!(member.contains("IFCCOMPLEXPROPERTY("), "{member}");
            member = line_by_id(&out, &single_list_ref(&member));
        }
        assert!(member.contains("IFCPROPERTYREFERENCEVALUE('Finish'"), "{member}");
        let mat_pos = member.rfind(",#").expect(&member);
        let mat_id: String = member[mat_pos + 2..].chars().take_while(|c| c.is_ascii_digit()).collect();
        assert!(line_by_id(&out, &mat_id).contains("IFCMATERIAL('Tile',$,$)"), "{out}");
        assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    }

    // Control 1: unset ($) IfcPropertyReferenceValue still keys normally and unifies/prunes.
    let with_unset_ref = |tag: &str, set_guid: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,$);".into(),
            format!("#30=IFCPROPERTYSET('{set_guid}',$,'Pset_RefUnset',$,(#20));"),
            format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);"),
        ]);
        if tag == "a" {
            lines.push(format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdtrefu")));
        }
        lines
    };
    let (unset_out, _) = merge(&pair(with_unset_ref("a", &guid("ru1")), with_unset_ref("b", &guid("ru2"))), &ifc4());
    assert_eq!(lines_of(&unset_out, "IFCWALLTYPE").len(), 1, "{unset_out}");
    assert_eq!(lines_of(&unset_out, "IFCPROPERTYSET").len(), 1, "{unset_out}");

    // Control 2: matching scalar/unit sets on a unified type still prune cleanly.
    let with_scalar_set = |tag: &str, set_guid: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#50=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
            "#20=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(0.2),#50);".into(),
            format!("#30=IFCPROPERTYSET('{set_guid}',$,'Pset_Scalar',$,(#20));"),
            format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);"),
        ]);
        if tag == "a" {
            lines.push(format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdtsca")));
        }
        lines
    };
    let (scalar_out, _) = merge(&pair(with_scalar_set("a", &guid("scp1")), with_scalar_set("b", &guid("scp2"))), &ifc4());
    assert_eq!(lines_of(&scalar_out, "IFCWALLTYPE").len(), 1, "{scalar_out}");
    assert_eq!(lines_of(&scalar_out, "IFCPROPERTYSET").len(), 1, "{scalar_out}");
    assert!(!scalar_out.contains(&guid("scp2")), "{scalar_out}");
}

#[test]
fn a_later_typing_rel_that_loses_a_pruned_member_still_takes_the_wall() {
    let wt_guid = guid("walltypeom");
    let wall = guid("wall");
    let building_2x3 = |tag: &str| vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("po{tag}"))),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCBUILDINGSTOREY('{}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);", guid(&format!("so{tag}"))),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("rao{tag}"))),
        format!("#6=IFCWALL('{wall}',$,'Wall',$,$,$,$,'W-1');"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid(&format!("rco{tag}"))),
    ];
    let mut a = building_2x3("a");
    a.extend([
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT A',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6),#40);", guid("rdtoma")),
    ]);
    let mut b = building_2x3("b");
    b.extend([
        "#50=IFCCARTESIANPOINT((0.,0.));".into(),
        "#51=IFCCARTESIANPOINT((1.,1.));".into(),
        "#52=IFCBEZIERCURVE(1,(#50,#51),.UNSPECIFIED.,.F.,.F.);".into(),
        "#53=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#54=IFCAXIS2PLACEMENT3D(#53,$,$);".into(),
        "#55=IFCLOCALPLACEMENT($,#54);".into(),
        "#56=IFCGRIDAXIS('U',#52,.T.);".into(),
        "#57=IFCGRIDAXIS('V',#52,.T.);".into(),
        format!("#58=IFCGRID('{}',$,'Dropped',$,$,#55,$,(#56),(#57),$);", guid("gridomit")),
        format!("#40=IFCWALLTYPE('{wt_guid}',$,'WT B',$,$,$,$,$,$,.STANDARD.);"),
        format!("#41=IFCRELDEFINESBYTYPE('{}',$,$,$,(#6,#58),#40);", guid("rdtomb")),
    ]);
    let files: Vec<(String, String)> = [("a", a), ("b", b), ("c", building_2x3("c"))]
        .into_iter()
        .map(|(id, lines)| (id.to_string(), file("IFC2X3", &lines)))
        .collect();
    let (out, warnings) = merge(&files, &ifc4());
    assert_eq!(lines_of(&out, "IFCWALLTYPE").len(), 2, "{out}");
    // Pruning takes the grid out of B's rel; B's rel still takes the wall from A's (#12741).
    let edited = lines_of(&out, "IFCWALLTYPE").into_iter().find(|l| !l.contains(&wt_guid)).expect("edited type");
    let (edited_id, edited_guid) = (edited.split('=').next().unwrap(), edited.split('\'').nth(1).unwrap());
    let typing = lines_of(&out, "IFCRELDEFINESBYTYPE");
    assert!(typing.len() == 1 && typing[0].contains(&guid("rdtomb")) && typing[0].ends_with(&format!(",(#6),{edited_id});")), "{out}");
    assert_eq!(took_type(&warnings).len(), 1, "{warnings:?}");
    assert!(took_type(&warnings)[0].contains(&format!("wall {wall} typed by {edited_guid} from model b")), "{warnings:?}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn retracts_kept_apart_headline_counts_and_guids_when_omitted_by_upgrade_pruning() {
    let grid_guid = guid("0gridomit"); // sorts before WALL so a stale leak appears first
    let wall = guid("wall");
    let building_2x3 = |tag: &str, wall_name: &str| vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("pg{tag}"))),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCBUILDINGSTOREY('{}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);", guid(&format!("sg{tag}"))),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("rag{tag}"))),
        format!("#6=IFCWALL('{wall}',$,'{wall_name}',$,$,$,$,'W-1');"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid(&format!("rcg{tag}"))),
    ];
    let grid_with_curve = |name: &str, bezier: bool| vec![
        "#50=IFCCARTESIANPOINT((0.,0.));".into(),
        "#51=IFCCARTESIANPOINT((1.,1.));".into(),
        if bezier { "#52=IFCBEZIERCURVE(1,(#50,#51),.UNSPECIFIED.,.F.,.F.);" } else { "#52=IFCPOLYLINE((#50,#51));" }.into(),
        "#53=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#54=IFCAXIS2PLACEMENT3D(#53,$,$);".into(),
        "#55=IFCLOCALPLACEMENT($,#54);".into(),
        "#56=IFCGRIDAXIS('U',#52,.T.);".into(),
        "#57=IFCGRIDAXIS('V',#52,.T.);".into(),
        format!("#58=IFCGRID('{grid_guid}',$,'{name}',$,$,#55,$,(#56),(#57),$);"),
    ];
    let mut a = building_2x3("a", "Wall");
    a.extend(grid_with_curve("Grid A", false));

    // (a) All kept-apart records omitted (2-model final prune and 3-model mid-merge release_omitted): zero warning.
    let mut b_only_omitted = building_2x3("b", "Wall");
    b_only_omitted.extend(grid_with_curve("Grid B", true));
    for models in [
        vec![("a", a.clone()), ("b", b_only_omitted.clone())],
        vec![("a", a.clone()), ("b", b_only_omitted), ("c", building_2x3("c", "Wall"))],
    ] {
        let files: Vec<(String, String)> = models.into_iter().map(|(id, lines)| (id.to_string(), file("IFC2X3", &lines))).collect();
        let (out, warnings) = merge(&files, &ifc4());
        assert_eq!(lines_of(&out, "IFCGRID").len(), 1, "{out}");
        assert!(warnings.is_empty(), "all kept-apart records were omitted: {warnings:?}");
        assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    }

    // (b) One kept-apart record omitted (grid_guid) and one survives (wall): headline reports count 1 naming only wall.
    let mut b_partial = building_2x3("b", "Wall (edited)");
    b_partial.extend(grid_with_curve("Grid B", true));
    for models in [
        vec![("a", a.clone()), ("b", b_partial.clone())],
        vec![("a", a), ("b", b_partial), ("c", building_2x3("c", "Wall"))],
    ] {
        let files: Vec<(String, String)> = models.into_iter().map(|(id, lines)| (id.to_string(), file("IFC2X3", &lines))).collect();
        let (out, warnings) = merge(&files, &ifc4());
        assert_eq!(lines_of(&out, "IFCGRID").len(), 1, "{out}");
        assert_eq!(lines_of(&out, "IFCWALL").len(), 2, "{out}");
        assert_eq!(warnings, vec![format!(
            "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {wall}"
        )]);
        assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    }
}

#[test]
fn equal_length_models_keep_area_and_volume_unscaled_under_normalize_12720() {
    let qset_guid = guid("qsetarea");
    let metre_model = |tag: &str, area_prefix: &str, vol_prefix: &str, area_val: &str, vol_val: &str| {
        let mut lines = vec![
            "#100=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
            format!("#101=IFCSIUNIT(*,.AREAUNIT.,{area_prefix},.SQUARE_METRE.);"),
            format!("#102=IFCSIUNIT(*,.VOLUMEUNIT.,{vol_prefix},.CUBIC_METRE.);"),
            "#103=IFCUNITASSIGNMENT((#100,#101,#102));".into(),
            format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#103);", guid("proj")),
        ];
        lines.extend(building(tag, &Building::default()).into_iter().skip(1));
        lines.extend([
            format!("#20=IFCQUANTITYAREA('NetArea',$,$,{area_val},$);"),
            format!("#21=IFCQUANTITYVOLUME('NetVolume',$,$,{vol_val},$);"),
            format!("#30=IFCELEMENTQUANTITY('{qset_guid}',$,'Qto_WallBaseQuantities',$,$,(#20,#21));"),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rdq{tag}"))),
        ]);
        lines
    };

    let opts = MergedOptions { unit_reconciliation: UnitReconciliation::Normalize, ..ifc4() };
    let a = metre_model("a", "$", "$", "1.", "1.");
    let same_raw = metre_model("b", ".MILLI.", ".MILLI.", "1.", "1.");
    let (out_same, w_same) = merge(&pair(a.clone(), same_raw), &opts);
    assert_eq!(lines_of(&out_same, "IFCELEMENTQUANTITY").len(), 1, "identical raw 1. should unify on equal-length fast path: {out_same}");
    assert!(out_same.contains(&format!("IFCELEMENTQUANTITY('{qset_guid}'")), "{out_same}");
    assert!(w_same.is_empty(), "expected no false edit warning: {w_same:?}");

    let edited_area = metre_model("c", ".MILLI.", ".MILLI.", "2.", "1.");
    let (out_area, w_area) = merge(&pair(a.clone(), edited_area), &opts);
    assert_eq!(lines_of(&out_area, "IFCELEMENTQUANTITY").len(), 2, "{out_area}");
    assert!(w_area.iter().any(|w| w.contains(&qset_guid)), "{w_area:?}");

    let edited_vol = metre_model("d", ".MILLI.", ".MILLI.", "1.", "2.");
    let (out_vol, w_vol) = merge(&pair(a, edited_vol), &opts);
    assert_eq!(lines_of(&out_vol, "IFCELEMENTQUANTITY").len(), 2, "{out_vol}");
    assert!(w_vol.iter().any(|w| w.contains(&qset_guid)), "{w_vol:?}");
}

/// A project whose time unit is `minutes` or seconds, with one work-control record.
fn work_control(tag: &str, minutes: bool, record: &str) -> Vec<String> {
    let mut lines = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#2);", guid(&format!("p{tag}"))),
        format!("#2=IFCUNITASSIGNMENT((#3,{}));", if minutes { "#6" } else { "#4" }),
        "#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#4=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);".into(),
    ];
    if minutes {
        lines.extend([
            "#5=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(60.),#4);".into(),
            "#7=IFCDIMENSIONALEXPONENTS(0,0,1,0,0,0,0);".into(),
            "#6=IFCCONVERSIONBASEDUNIT(#7,.TIMEUNIT.,'MINUTE',#5);".into(),
        ]);
    }
    lines.push(record.into());
    lines
}

#[test]
fn an_unedited_ifc2x3_work_plan_in_minutes_unifies_with_its_ifc4_copy_12720() {
    let wp = guid("workplan");
    let legacy = work_control("a", true, &format!("#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,10.,$,$,$,.ACTUAL.,$);"));
    let modern = |duration: &str| work_control("b", false, &format!("#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,'{duration}',$,$,$,.ACTUAL.);"));
    for (duration, plans) in [("PT600S", 1), ("PT10M", 1), ("PT10S", 2)] {
        let files = vec![("a".into(), file("IFC2X3", &legacy)), ("b".into(), file("IFC4", &modern(duration)))];
        let (out, warnings) = merge(&files, &ifc4());
        assert_eq!(lines_of(&out, "IFCWORKPLAN").len(), plans, "{duration}: {out}");
        assert_eq!(warnings.iter().any(|w| w.contains(&wp)), plans == 2, "{duration}: {warnings:?}");
    }
    // Downgrading, the IFC4 duration is written in the output's time unit, so an edit stays apart.
    let files = vec![("a".into(), file("IFC2X3", &legacy)), ("b".into(), file("IFC4", &modern("PT10S")))];
    let (out, warnings) = merge(&files, &MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() });
    assert_eq!(lines_of(&out, "IFCWORKPLAN").len(), 2, "{out}");
    assert!(warnings.iter().any(|w| w.contains(&wp)), "{warnings:?}");
}

#[test]
fn retains_a_legacy_plan_whose_duration_overflows_during_upgrade_12720() {
    let wp = guid("workplan");
    let plan = |tag, duration| work_control(tag, true, &format!(
        "#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,{duration},$,$,$,.ACTUAL.,$);"
    ));
    let a = file("IFC2X3", &plan("a", "$"));
    let b = file("IFC2X3", &plan("b", "1.E308"));
    let (out, stats) = export_merged_models(&[
        MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: b.as_bytes(), id: "b".into(), included: None },
    ], &ifc4());
    assert_eq!(lines_of(&out, "IFCWORKPLAN").len(), 2, "{out}");
    assert!(stats.warnings.iter().any(|w| w.contains("overflowed during project TIMEUNIT conversion")), "{:?}", stats.warnings);
}

#[test]
fn unifies_fractional_ifc2x3_minutes_with_the_exact_ifc4_duration_12720() {
    let wp = guid("workplan");
    let a = work_control("a", true, &format!("#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,3.E-2,$,$,$,.ACTUAL.,$);"));
    for schema in ["IFC2X3", "IFC4"] {
        let opts = MergedOptions { schema: Some(schema.into()), ..Default::default() };
        for (duration, count) in [("PT1.8S", 1), ("PT1.9S", 2)] {
            let b = work_control("b", false, &format!("#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,'{duration}',$,$,$,.ACTUAL.);"));
            let files = vec![("a".into(), file("IFC2X3", &a)), ("b".into(), file("IFC4", &b))];
            let (out, _) = merge(&files, &opts);
            let plans = lines_of(&out, "IFCWORKPLAN");
            assert_eq!(plans.len(), count, "{schema}: {duration}\n{out}");
            if schema == "IFC4" {
                assert!(plans[0].contains("'PT1.8S'"), "{out}");
            }
        }
    }
}

#[test]
fn compares_exact_fractional_durations_and_keeps_lossy_downgrades_12720() {
    let wp = guid("workplan");
    let modern = |id, duration| work_control(id, false, &format!(
        "#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,{duration},$,$,$,.ACTUAL.);"
    ));
    for schema in ["IFC4", "IFC2X3"] {
        let opts = MergedOptions { schema: Some(schema.into()), ..Default::default() };
        let primary = modern("a", "'PT0.03M'");
        for (duration, count) in [("'PT1.8S'", 1), ("'PT1.9S'", 2), ("'PT1.80000000000000001S'", 2)] {
            let (out, _) = merge(&pair(primary.clone(), modern("b", duration)), &opts);
            assert_eq!(lines_of(&out, "IFCWORKPLAN").len(), count, "{schema}: {duration}\n{out}");
        }
    }

    let files = pair(modern("a", "$"), modern("b", "'P1Y'"));
    let models: Vec<_> = files.iter().map(|(id, text)| MergedModel {
        content: text.as_bytes(), id: id.clone(), included: None,
    }).collect();
    let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (out, stats) = export_merged_models(&models, &opts);
    assert_eq!(lines_of(&out, "IFCWORKPLAN").len(), 2, "{out}");
    assert!(stats.warnings.iter().any(|w| w.contains("IFCWORKPLAN.Duration") && w.contains("were dropped")), "{:?}", stats.warnings);
}

#[test]
fn work_plan_downgrade_compares_durations_in_seconds_12720() {
    #[derive(serde::Deserialize)]
    struct Case {
        secondary: String,
        plans: usize,
    }

    #[derive(serde::Deserialize)]
    struct Fixture {
        primary: String,
        cases: Vec<Case>,
    }

    let fixture: Fixture = serde_json::from_str(include_str!(
        "fixtures/merged_work_control_parity_vectors.json"
    )).unwrap();
    let wp = guid("workplan");
    let modern = |id, duration: &str| work_control(id, true, &format!(
        "#10=IFCWORKPLAN('{wp}',$,'Plan',$,$,'id',$,$,$,'{duration}',$,$,$,.ACTUAL.);"
    ));
    let a = modern("a", &fixture.primary);
    let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    for Case { secondary, plans } in fixture.cases {
        let (out, warnings) = merge(&pair(a.clone(), modern("b", &secondary)), &opts);
        assert_eq!(lines_of(&out, "IFCWORKPLAN").len(), plans, "{secondary}: {out}");
        assert_eq!(warnings.iter().any(|w| w.contains(&wp)), plans == 2, "{secondary}: {warnings:?}");
    }
}

#[test]
fn withholds_orphaned_members_of_unified_sets_while_keeping_shared_and_selected_members_12718() {
    // 1. Unified IfcPropertySet with nested IfcComplexProperty drops both complex and leaf orphans.
    let complex_pset = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#20=IFCPROPERTYSINGLEVALUE('Leaf',$,IFCLABEL('v1'),$);".into(),
            "#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#20));".into(),
            format!("#30=IFCPROPERTYSET('{}',$,'Pset_Complex',$,(#21));", guid("psetcmplx")),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rdc{tag}"))),
        ]);
        lines
    };
    let (complex_out, _) = merge(&pair(complex_pset("a"), complex_pset("b")), &ifc4());
    assert_eq!(lines_of(&complex_out, "IFCPROPERTYSET").len(), 1, "{complex_out}");
    assert_eq!(lines_of(&complex_out, "IFCCOMPLEXPROPERTY").len(), 1, "{complex_out}");
    assert_eq!(lines_of(&complex_out, "IFCPROPERTYSINGLEVALUE").len(), 1, "{complex_out}");
    assert!(dangling(&complex_out).is_empty(), "{:?}\n{complex_out}", dangling(&complex_out));

    // 2. Unified IfcElementQuantity with nested IfcPhysicalComplexQuantity drops orphaned quantities.
    let qto_set = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#20=IFCQUANTITYLENGTH('Width',$,$,1.5,$);".into(),
            "#21=IFCPHYSICALCOMPLEXQUANTITY('Sub',$,(#20),'Part',$,$);".into(),
            format!("#30=IFCELEMENTQUANTITY('{}',$,'Qto_Own',$,$,(#21));", guid("qtoown")),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rdq{tag}"))),
        ]);
        lines
    };
    let (qto_out, _) = merge(&pair(qto_set("a"), qto_set("b")), &ifc4());
    assert_eq!(lines_of(&qto_out, "IFCELEMENTQUANTITY").len(), 1, "{qto_out}");
    assert_eq!(lines_of(&qto_out, "IFCPHYSICALCOMPLEXQUANTITY").len(), 1, "{qto_out}");
    assert_eq!(lines_of(&qto_out, "IFCQUANTITYLENGTH").len(), 1, "{qto_out}");
    assert!(dangling(&qto_out).is_empty(), "{:?}\n{qto_out}", dangling(&qto_out));

    // 3. A member shared with a surviving property set stays written.
    let mut shared_b = with_pset("b", "a", 20);
    shared_b.extend([
        format!("#35=IFCPROPERTYSET('{}',$,'Pset_Other',$,(#20));", guid("psetother")),
        format!("#36=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#7),#35);", guid("rdpother")),
    ]);
    let (shared_out, _) = merge(&pair(with_pset("a", "a", 20), shared_b), &ifc4());
    assert_eq!(lines_of(&shared_out, "IFCPROPERTYSET").len(), 2, "{shared_out}");
    assert_eq!(lines_of(&shared_out, "IFCPROPERTYSINGLEVALUE").len(), 2, "{shared_out}");
    assert!(dangling(&shared_out).is_empty(), "{:?}\n{shared_out}", dangling(&shared_out));
    // Each set names its own model's member: a count would not see `Pset_Other` pointing at model a's.
    let member_of = |name: &str| {
        let set = lines_of(&shared_out, "IFCPROPERTYSET").into_iter().find(|line| line.contains(&format!("'{name}'"))).expect(name);
        set.rsplit_once("(#").and_then(|(_, tail)| tail.split_once(')')).map(|(id, _)| id.to_string()).expect(set)
    };
    let (own, other) = (member_of("Pset_Own"), member_of("Pset_Other"));
    assert_ne!(own, other, "{shared_out}");
    for id in [&own, &other] {
        assert!(shared_out.lines().any(|line| line.starts_with(&format!("#{id}=IFCPROPERTYSINGLEVALUE("))), "#{id} in\n{shared_out}");
    }

    // 4. An explicitly selected member survives even when its owning property set unifies.
    let a_str = file("IFC4", &with_pset("a", "a", 20));
    let b_str = file("IFC4", &with_pset("b", "a", 20));
    let (selected_out, _) = export_merged_models(
        &[
            MergedModel { content: a_str.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b_str.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 6, 7, 8, 20, 30, 31]) },
        ],
        &ifc4(),
    );
    assert_eq!(lines_of(&selected_out, "IFCPROPERTYSET").len(), 1, "{selected_out}");
    assert_eq!(lines_of(&selected_out, "IFCPROPERTYSINGLEVALUE").len(), 2, "{selected_out}");
    assert!(dangling(&selected_out).is_empty(), "{:?}\n{selected_out}", dangling(&selected_out));

    // 5. A set naming a non-unit record through IfcPropertyReferenceValue is unverified even when equal: kept apart, nothing withheld.
    let ref_set = |tag: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            "#50=IFCMATERIAL('Paint',$,$);".into(),
            "#20=IFCPROPERTYREFERENCEVALUE('Finish',$,$,#50);".into(),
            "#21=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#20));".into(),
            format!("#30=IFCPROPERTYSET('{}',$,'Pset_Ref',$,(#21));", guid("psetref")),
            format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid(&format!("rdr{tag}"))),
        ]);
        lines
    };
    let (ref_out, _) = merge(&pair(ref_set("a"), ref_set("b")), &ifc4());
    for ty in ["IFCPROPERTYSET", "IFCCOMPLEXPROPERTY", "IFCPROPERTYREFERENCEVALUE", "IFCMATERIAL"] {
        assert_eq!(lines_of(&ref_out, ty).len(), 2, "{ty}:\n{ref_out}");
    }
    assert!(dangling(&ref_out).is_empty(), "{:?}\n{ref_out}", dangling(&ref_out));
}

#[test]
fn re_stamps_the_second_of_two_identical_local_copies_without_warning() {
    let mut b = building("b", &Building::default());
    b.push(format!("#9=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    let (out, warnings) = merge(&pair(building("a", &Building::default()), b), &ifc4());
    let walls = lines_of(&out, "IFCWALL");
    assert_eq!(walls.len(), 2, "{out}");
    let guids: Vec<&str> = walls.iter().map(|l| {
        let start = l.find('\'').unwrap() + 1;
        &l[start..start + 22]
    }).collect();
    assert_eq!(guids.iter().copied().collect::<std::collections::HashSet<_>>().len(), 2, "{guids:?}");
    assert_eq!(guids.iter().filter(|&&g| g == guid("wall")).count(), 1, "{guids:?}");
    assert_eq!(warnings, Vec::<String>::new());
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn follows_source_order_for_first_local_when_express_ids_are_out_of_order() {
    let a = building("a", &Building::default());
    let base_b = building("b", &Building::default());

    // Case 1: #9 (edited) precedes #6 (identical) in source bytes -> #9 kept apart, #6 re-stamped -> 3 walls.
    let mut b_edited_first = base_b[..5].to_vec();
    b_edited_first.push(format!("#9=IFCWALL('{}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    b_edited_first.push(format!("#6=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    b_edited_first.extend_from_slice(&base_b[6..]);
    let (edited_out, edited_w) = merge(&pair(a.clone(), b_edited_first), &ifc4());
    let edited_walls = lines_of(&edited_out, "IFCWALL");
    assert_eq!(edited_walls.len(), 3, "{edited_out}");
    assert_eq!(edited_walls.iter().filter(|l| l.contains("'Wall (edited)'")).count(), 1, "{edited_out}");
    let edited_guids: Vec<&str> = edited_walls.iter().map(|l| {
        let start = l.find('\'').unwrap() + 1;
        &l[start..start + 22]
    }).collect();
    assert_eq!(edited_guids.iter().copied().collect::<std::collections::HashSet<_>>().len(), 3, "{edited_guids:?}");
    assert_eq!(edited_guids.iter().filter(|&&g| g == guid("wall")).count(), 1, "{edited_guids:?}");
    assert_eq!(edited_w, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("wall"),
    )]);

    // Case 2: #9 (identical) precedes #6 (edited) in source bytes -> #9 unifies, #6 kept apart -> 2 walls.
    let mut b_identical_first = base_b[..5].to_vec();
    b_identical_first.push(format!("#9=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    b_identical_first.push(format!("#6=IFCWALL('{}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);", guid("wall")));
    b_identical_first.extend_from_slice(&base_b[6..]);
    let (id_out, id_w) = merge(&pair(a.clone(), b_identical_first), &ifc4());
    let id_walls = lines_of(&id_out, "IFCWALL");
    assert_eq!(id_walls.len(), 2, "{id_out}");
    assert_eq!(id_walls.iter().filter(|l| l.contains("'Wall (edited)'")).count(), 1, "{id_out}");
    let id_guids: Vec<&str> = id_walls.iter().map(|l| {
        let start = l.find('\'').unwrap() + 1;
        &l[start..start + 22]
    }).collect();
    assert_eq!(id_guids.iter().copied().collect::<std::collections::HashSet<_>>().len(), 2, "{id_guids:?}");
    assert_eq!(id_guids.iter().filter(|&&g| g == guid("wall")).count(), 1, "{id_guids:?}");
    assert_eq!(id_w, vec![format!(
        "1 record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        guid("wall"),
    )]);

    // Case 3: #9 (identical, in Site B1) precedes #6 (identical, in Site B2) with drop_empty_containers ->
    // #9 unifies so Site B1 drops, #6 survives so Site B2 stays.
    let b_two_sites = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("pb2")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site B1',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteb1")),
        format!("#5=IFCSITE('{}',$,'Site B2',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteb2")),
        format!("#10=IFCRELAGGREGATES('{}',$,$,$,#1,(#4,#5));", guid("rab2")),
        format!("#9=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")),
        format!("#6=IFCWALL('{}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);", guid("wall")),
        format!("#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#9),#4);", guid("rcb1")),
        format!("#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#5);", guid("rcb2")),
    ];
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (dropped_out, _) = merge(&pair(a, b_two_sites), &opts);
    assert!(!dropped_out.contains(&guid("siteb1")), "{dropped_out}");
    assert!(dropped_out.contains(&guid("siteb2")), "{dropped_out}");
    assert_eq!(lines_of(&dropped_out, "IFCWALL").len(), 2, "{dropped_out}");
    assert!(dangling(&dropped_out).is_empty(), "{:?}\n{dropped_out}", dangling(&dropped_out));
}

#[test]
fn keeps_later_site_when_first_model_introduces_a_repeated_global_id_out_of_order() {
    let dup_guid = guid("dupnew");
    let a = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("pa_dup")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site A',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("sitea_dup")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid("raa_dup")),
        format!("#9=IFCWALL('{dup_guid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#6=IFCWALL('{dup_guid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#9,#6),#4);", guid("rca_dup")),
    ];
    let b = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("pb_dup")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteb_dup")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid("rab_dup")),
        format!("#6=IFCWALL('{dup_guid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid("rcb_dup")),
    ];
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&pair(a, b), &opts);
    assert!(out.contains(&guid("siteb_dup")), "{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn orders_intra_model_kept_apart_copies_by_source_order_so_c_unifies_onto_contained_copy() {
    let a = building("a", &Building::default());
    let b = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("pb_ed2")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteb_ed2")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid("rab_ed2")),
        format!("#9=IFCWALL('{}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);", guid("wall")),
        format!("#6=IFCWALL('{}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);", guid("wall")),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#9),#4);", guid("rcb_ed2")),
    ];
    let c = vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid("pc_ed2")),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'Site C',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("sitec_ed2")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid("rac_ed2")),
        format!("#6=IFCWALL('{}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);", guid("wall")),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid("rcc_ed2")),
        "#20=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('fromC'),$);".into(),
        format!("#30=IFCPROPERTYSET('{}',$,'Pset_FromC',$,(#20));", guid("psetc_ed2")),
        format!("#31=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#6),#30);", guid("rdpc_ed2")),
    ];
    let files: Vec<(String, String)> = [("a", a), ("b", b), ("c", c)]
        .into_iter()
        .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
        .collect();
    let opts = MergedOptions { drop_empty_containers: true, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
    let (out, _) = merge(&files, &opts);
    assert!(out.contains(&guid("siteb_ed2")), "{out}");
    assert!(!out.contains(&guid("sitec_ed2")), "{out}");
    assert_eq!(lines_of(&out, "IFCWALL").len(), 3, "{out}");
    let site_b_rel = lines_of(&out, "IFCRELCONTAINEDINSPATIALSTRUCTURE").into_iter().find(|l| l.contains(&guid("rcb_ed2"))).unwrap();
    let open = site_b_rel.find("(#").unwrap() + 1;
    let close = site_b_rel[open..].find(')').unwrap() + open;
    let contained_ref = &site_b_rel[open..close];
    let rdp_c = lines_of(&out, "IFCRELDEFINESBYPROPERTIES").into_iter().find(|l| l.contains(&guid("rdpc_ed2"))).unwrap();
    assert!(rdp_c.contains(&format!("({contained_ref})")), "C's rel should target {contained_ref}: {rdp_c}\n{out}");
    assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
}

#[test]
fn reserves_a_global_id_a_later_record_of_the_model_writes_so_a_later_model_unifies_onto_it() {
    let g = guid("dupres");
    let h = ifc_lite_core::guid::deterministic(&format!("{g}#a")); // the first mint candidate for G in model `a`
    let site = |tag: &str, name: &str| -> Vec<String> { vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("p{tag}_res"))),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCSITE('{}',$,'{name}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid(&format!("site{tag}_res"))),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("ra{tag}_res"))),
    ] };
    let mut a = site("a", "Site A");
    a.extend([
        format!("#6=IFCWALL('{g}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#9=IFCWALL('{g}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);"),
        format!("#10=IFCWALL('{h}',$,'Wall 3',$,$,$,$,'W-3',.STANDARD.);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6,#9,#10),#4);", guid("rca_res")),
    ]);
    let mut b = site("b", "Site B");
    b.extend([
        format!("#6=IFCWALL('{h}',$,'Wall 3',$,$,$,$,'W-3',.STANDARD.);"),
        format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#6),#4);", guid("rcb_res")),
    ]);
    for drop_empty_containers in [false, true] {
        let opts = MergedOptions { drop_empty_containers, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
        let (out, warnings) = merge(&pair(a.clone(), b.clone()), &opts);
        let walls = lines_of(&out, "IFCWALL");
        assert_eq!(walls.len(), 3, "{out}"); // B's 'Wall 3' unifies onto A's #10
        let guid_named = |name: &str| {
            let line = walls.iter().find(|l| l.contains(&format!("'{name}'"))).unwrap();
            ifc_lite_export::leading_rooted_global_id(line.as_bytes()).unwrap()
        };
        assert_eq!(guid_named("Wall 1"), g);
        assert_eq!(guid_named("Wall 3"), h);
        assert!(![g.as_str(), h.as_str()].contains(&guid_named("Wall 2").as_str()), "{out}");
        assert_eq!(warnings, Vec::<String>::new());
        assert_eq!(out.contains(&guid("siteb_res")), !drop_empty_containers, "{out}");
        assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    }
}

#[test]
fn re_stamps_repeated_copies_in_source_order_so_a_later_repeat_binds_to_the_same_copy() {
    // Twin of the TypeScript test of the same name (#12719).
    let w = guid("wall");
    let (j, k) = (ifc_lite_core::guid::deterministic(&format!("{w}#b")), ifc_lite_core::guid::deterministic(&format!("{w}#b#0")));
    let site = |tag: &str, walls: &[String]| -> Vec<String> {
        let ids: Vec<&str> = walls.iter().map(|l| &l[..l.find('=').unwrap()]).collect();
        let mut lines = vec![
            format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("p{tag}_ord"))),
            "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
            "#3=IFCUNITASSIGNMENT((#2));".into(),
            format!("#4=IFCSITE('{}',$,'Site {tag}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid(&format!("site{tag}_ord"))),
            format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("ra{tag}_ord"))),
        ];
        lines.extend(walls.iter().cloned());
        lines.push(format!("#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,({}),#4);", guid(&format!("rc{tag}_ord")), ids.join(",")));
        lines
    };
    let wall = |id: u32, gid: &str, name: &str| format!("#{id}=IFCWALL('{gid}',$,'{name}',$,$,$,$,'W-1',.STANDARD.);");
    // B lists #9 (X) before #6 (Y), both repeating A's wall: X is re-stamped J and Y is re-stamped K.
    let b = site("b", &[wall(9, &w, "Wall X"), wall(6, &w, "Wall Y"), wall(10, &guid("h_ord"), "Other")]);
    for (repeated, name) in [(&k, "Wall Y"), (&j, "Wall X")] {
        let files: Vec<(String, String)> = [("a", building("a", &Building::default())), ("b", b.clone()), ("c", site("c", &[wall(6, repeated, name)]))]
            .into_iter()
            .map(|(id, lines)| (id.to_string(), file("IFC4", &lines)))
            .collect();
        for drop_empty_containers in [false, true] {
            let opts = MergedOptions { drop_empty_containers, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
            let (out, _) = merge(&files, &opts);
            let walls = lines_of(&out, "IFCWALL");
            let guid_named = |n: &str| -> Vec<String> {
                walls.iter().filter(|l| l.contains(&format!("'{n}'"))).map(|l| ifc_lite_export::leading_rooted_global_id(l.as_bytes()).unwrap()).collect()
            };
            assert_eq!(guid_named("Wall X"), [j.as_str()], "{out}");
            assert_eq!(guid_named("Wall Y"), [k.as_str()], "{out}");
            assert_eq!(walls.len(), 4, "{out}"); // C's wall unifies onto B's copy carrying its GlobalId
            assert_eq!(out.contains(&guid("sitec_ord")), !drop_empty_containers, "{out}");
            assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
        }
    }
}

#[test]
fn re_stamps_a_relationship_and_a_wall_repeating_a_global_id_in_source_order() {
    // Twin of the TypeScript test of the same name (#12719).
    let w = guid("wall");
    let (j, k) = (ifc_lite_core::guid::deterministic(&format!("{w}#b")), ifc_lite_core::guid::deterministic(&format!("{w}#b#0")));
    let rel = |id: u32, wall: u32| format!("#{id}=IFCRELASSOCIATESMATERIAL('{w}',$,$,$,(#{wall}),#10);");
    let wall = |id: u32| format!("#{id}=IFCWALL('{w}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);");
    let material = "#10=IFCMATERIAL('M',$,$);".to_string();
    let head: Vec<String> = building("b", &Building::default())[..5].to_vec();
    // An aggregation carrying the same GlobalId that names only an empty, dropped site: withheld, so it takes no mint.
    let withheld = [
        format!("#11=IFCSITE('{}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);", guid("siteb_rel")),
        format!("#12=IFCRELAGGREGATES('{w}',$,$,$,#1,(#11));"),
    ];
    // Source order rel, wall, material: with ascending ids, with the rel's id above the wall's, and behind a withheld rel.
    for (tail, drop_empty_containers) in [
        (vec![rel(6, 9), wall(9), material.clone()], false),
        (vec![rel(9, 6), wall(6), material.clone()], false),
        (withheld.iter().cloned().chain([rel(6, 9), wall(9), material.clone()]).collect(), true),
    ] {
        let b: Vec<String> = head.iter().cloned().chain(tail).collect();
        let opts = MergedOptions { drop_empty_containers, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
        let (out, _) = merge(&pair(building("a", &Building::default()), b), &opts);
        let guid_of = |l: &&str| ifc_lite_export::leading_rooted_global_id(l.as_bytes()).unwrap();
        assert_eq!(lines_of(&out, "IFCRELASSOCIATESMATERIAL").iter().map(guid_of).collect::<Vec<_>>(), [j.as_str()], "{out}");
        let edited: Vec<String> = lines_of(&out, "IFCWALL").iter().filter(|l| l.contains("'Wall (edited)'")).map(guid_of).collect();
        assert_eq!(edited, [k.as_str()], "{out}");
        assert!(!out.contains(&guid("siteb_rel")), "{out}");
        assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    }
}

#[test]
fn an_unedited_ifc2x3_work_schedule_date_unifies_with_its_ifc4_copy_12720() {
    let ws = guid("workschedule");
    let mut legacy = work_control("a", false, &format!("#10=IFCWORKSCHEDULE('{ws}',$,'S',$,$,'id',#20,$,$,$,$,$,$,.ACTUAL.,$);"));
    legacy.extend([
        "#20=IFCDATEANDTIME(#21,#22);".into(),
        "#21=IFCCALENDARDATE(29,2,2024);".into(),
        "#22=IFCLOCALTIME(10,30,15.,$,$);".into(),
    ]);
    let modern = |date: &str| work_control("b", false, &format!("#10=IFCWORKSCHEDULE('{ws}',$,'S',$,$,'id','{date}',$,$,$,$,$,$,.ACTUAL.);"));
    for (date, schedules) in [("2024-02-29T10:30:15", 1), ("2024-03-01T10:30:15", 2)] {
        let files = vec![("a".into(), file("IFC2X3", &legacy)), ("b".into(), file("IFC4", &modern(date)))];
        let (out, warnings) = merge(&files, &ifc4());
        assert_eq!(lines_of(&out, "IFCWORKSCHEDULE").len(), schedules, "{date}: {out}");
        assert_eq!(warnings.iter().any(|w| w.contains(&ws)), schedules == 2, "{date}: {warnings:?}");
    }
    let downgrade = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    for (date, schedules) in [("2024-02-29T10:30:15", 1), ("2025-01-01T00:00:00", 2)] {
        let files = vec![("a".into(), file("IFC2X3", &legacy)), ("b".into(), file("IFC4", &modern(date)))];
        let (out, warnings) = merge(&files, &downgrade);
        assert_eq!(lines_of(&out, "IFCWORKSCHEDULE").len(), schedules, "{date}: {out}");
        assert_eq!(warnings.iter().any(|w| w.contains(&ws)), schedules == 2, "{warnings:?}");
    }
    // Two IFC4 copies downgraded keep their dates as strings: equal unifies, different stays apart.
    for (date, schedules) in [("2024-02-29T10:30:15", 1), ("2025-01-01T00:00:00", 2)] {
        let files = vec![("a".into(), file("IFC4", &modern("2024-02-29T10:30:15"))), ("b".into(), file("IFC4", &modern(date)))];
        let (out, _) = merge(&files, &MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() });
        assert_eq!(lines_of(&out, "IFCWORKSCHEDULE").len(), schedules, "{date}: {out}");
    }
}

#[test]
fn reserves_no_global_id_for_a_dropped_container() {
    // Twin of the TypeScript test `reserves no GlobalId for a container dropEmptyContainers drops` (#12719).
    let w = guid("wall");
    let (s, next) = (ifc_lite_core::guid::deterministic(&format!("{w}#b")), ifc_lite_core::guid::deterministic(&format!("{w}#b#0")));
    // B's empty site carries S, the first mint candidate for the wall B re-stamps. It comes after the wall, so a
    // kept site is still unwritten when the wall is re-stamped and only the reservation keeps S off the wall.
    let mut b: Vec<String> = building("b", &Building::default())[..3].to_vec();
    b.extend([
        format!("#9=IFCWALL('{w}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#10=IFCSITE('{s}',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);"),
        format!("#11=IFCRELAGGREGATES('{}',$,$,$,#1,(#10));", guid("rab_drop")),
    ]);
    let guid_of = |l: &&str| ifc_lite_export::leading_rooted_global_id(l.as_bytes()).unwrap();
    for (drop_empty_containers, wall_guid, site_guids) in [(false, &next, vec![s.as_str()]), (true, &s, vec![])] {
        let opts = MergedOptions { drop_empty_containers, merge_sites: ContainerMergeStrategy::ByName, ..ifc4() };
        let (out, _) = merge(&pair(building("a", &Building::default()), b.clone()), &opts);
        let edited: Vec<String> = lines_of(&out, "IFCWALL").iter().filter(|l| l.contains("'Wall (edited)'")).map(guid_of).collect();
        assert_eq!(edited, [wall_guid.as_str()], "{out}");
        let sites: Vec<String> = lines_of(&out, "IFCSITE").iter().map(guid_of).collect();
        assert_eq!(sites, site_guids, "{out}");
        assert!(dangling(&out).is_empty(), "{:?}\n{out}", dangling(&out));
    }
}

#[test]
fn does_not_emit_container_diff_warning_for_excluded_or_dropped_empty_container() {
    let with_space = |tag: &str, space_name: &str| {
        let mut lines = building(tag, &Building::default());
        lines.extend([
            format!("#14=IFCSPACE('{}',$,'{space_name}',$,$,$,$,'Office',.ELEMENT.,.INTERNAL.,$);", guid("space1")),
            format!("#15=IFCRELAGGREGATES('{}',$,$,$,#4,(#14));", guid(&format!("ra2{tag}"))),
        ]);
        file("IFC4", &lines)
    };
    let a = with_space("a", "Room A");
    let b = with_space("b", "Room B");
    let (_, hidden_stats) = export_merged_models(
        &[
            MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b.as_bytes(), id: "b".into(), included: Some(vec![1, 4, 5, 6, 7, 8]) },
        ],
        &ifc4(),
    );
    assert!(hidden_stats.warnings.iter().all(|w| !w.contains("(#12661)")), "{:?}", hidden_stats.warnings);

    let empty_storey = |tag: &str, name: &str| vec![
        format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,#3);", guid(&format!("pe{tag}"))),
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#3=IFCUNITASSIGNMENT((#2));".into(),
        format!("#4=IFCBUILDINGSTOREY('{}',$,'{name}',$,$,$,$,$,.ELEMENT.,0.);", guid("emptystorey")),
        format!("#5=IFCRELAGGREGATES('{}',$,$,$,#1,(#4));", guid(&format!("rae{tag}"))),
    ];
    let ea = file("IFC4", &empty_storey("a", "Empty A"));
    let eb = file("IFC4", &empty_storey("b", "Empty B"));
    let empty_models = [
        MergedModel { content: ea.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: eb.as_bytes(), id: "b".into(), included: None },
    ];
    // Kept, the shared empty storey reports its Name diff; dropped, it is never written, so none is reported.
    let (_, kept_stats) = export_merged_models(&empty_models, &ifc4());
    assert_eq!(
        kept_stats.warnings.iter().filter(|w| w.contains("(#12661)")).cloned().collect::<Vec<_>>(),
        vec![format!(
            "1 spatial container(s) unified by GlobalId with differing attributes; the earlier model's attributes were kept (#12661): IfcBuildingStorey {} from model b",
            guid("emptystorey"),
        )],
    );
    let opts = MergedOptions { drop_empty_containers: true, ..ifc4() };
    let (dropped_out, dropped_stats) = export_merged_models(&empty_models, &opts);
    assert!(lines_of(&dropped_out, "IFCBUILDINGSTOREY").is_empty(), "{dropped_out}");
    assert!(dropped_stats.warnings.iter().all(|w| !w.contains("(#12661)")), "{:?}", dropped_stats.warnings);
}

#[test]
fn a_unified_property_set_respects_product_shape_retention_12718() {
    // A shape aspect in a unified IfcDoorLiningProperties names the later wall's
    // shape. Shape retention still depends on whether a surviving wall uses it.
    let wall = |height: &str, extra: &[String]| {
        let mut lines: Vec<String> = vec![
            format!("#1=IFCPROJECT('{}',$,'P',$,$,$,$,(#10),#20);", guid("proj")),
            "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
            "#11=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
            "#12=IFCCARTESIANPOINT((0.,0.,0.));".into(),
            "#20=IFCUNITASSIGNMENT((#21));".into(),
            "#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
            "#30=IFCLOCALPLACEMENT($,#31);".into(),
            "#31=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
            format!("#40=IFCWALL('{}',$,'W',$,$,#30,#50,$,$);", guid("wall")),
            "#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));".into(),
            "#51=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#52));".into(),
            format!("#52=IFCEXTRUDEDAREASOLID(#53,#11,#54,{height});"),
            "#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);".into(),
            "#54=IFCDIRECTION((0.,0.,1.));".into(),
        ];
        lines.extend(extra.iter().cloned());
        lines
    };
    let lining = |aspect: &str, rel: &str| vec![
        format!("#70=IFCDOORLININGPROPERTIES('{}',$,'Lining',$,0.1,$,$,$,$,$,$,$,$,$,{aspect},$,$);", guid("lining")),
        format!("#80=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#40),#70);", guid(rel)),
    ];
    let first = wall("5.", &lining("$", "rl1"));
    for shared in [false, true] {
        let later_wall = |member: &str| {
            let mut extra = lining(member, "rl2");
            if member == "#71" {
                extra.push("#71=IFCSHAPEASPECT((#51),'Lining',$,.T.,#50);".into());
            }
            if shared {
                extra.push(format!("#41=IFCWALL('{}',$,'Shared',$,$,#30,#50,$,$);", guid("shared")));
            }
            // The same shape, so the wall unifies: a differing one would keep it apart (#13040).
            wall("5.", &extra)
        };
        let (baseline, _) = merge(&pair(first.clone(), later_wall("$")), &ifc4());
        assert_eq!(lines_of(&baseline, "IFCPRODUCTDEFINITIONSHAPE").len(), 1 + usize::from(shared), "{baseline}");
        assert_eq!(lines_of(&baseline, "IFCLOCALPLACEMENT").len(), 1 + usize::from(shared), "{baseline}");
        assert_eq!(lines_of(&baseline, "IFCDOORLININGPROPERTIES").len(), 1, "{baseline}");
        assert!(dangling(&baseline).is_empty(), "{:?}\n{baseline}", dangling(&baseline));
        // Exercise the shape aspect and loose references directly to the shape and placement roots.
        for member in ["#71", "#50", "#30"] {
            let (out, _) = merge(&pair(first.clone(), later_wall(member)), &ifc4());
            assert_eq!(out, baseline, "shared={shared}, member={member}");
        }
    }
    // A later wall whose shape differs is kept apart with that shape (#13040): the lining still unifies, its aspect is withheld.
    let mut extra = lining("#71", "rl2");
    extra.push("#71=IFCSHAPEASPECT((#51),'Lining',$,.T.,#50);".into());
    let (apart, _) = merge(&pair(first, wall("3.", &extra)), &ifc4());
    assert_eq!(lines_of(&apart, "IFCWALL").len(), 2, "{apart}");
    assert_eq!(lines_of(&apart, "IFCPRODUCTDEFINITIONSHAPE").len(), 2, "{apart}");
    assert_eq!(lines_of(&apart, "IFCDOORLININGPROPERTIES").len(), 1, "{apart}");
    assert!(lines_of(&apart, "IFCSHAPEASPECT").is_empty(), "{apart}");
    assert!(dangling(&apart).is_empty(), "{:?}\n{apart}", dangling(&apart));
}
