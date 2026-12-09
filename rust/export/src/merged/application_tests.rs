// SPDX-License-Identifier: MPL-2.0
//! The cases of `packages/export/src/merged-application.test.ts`, against the Rust merge.

use super::super::tests::assert_no_dangling;
use super::super::{export_merged_models, MergedModel, MergedOptions};

const SKETCHUP: &str = "'5.3.3','IFC manager for sketchup','su_ifcmanager'";

/// One file: project, owner history naming an application, a wall owned by it.
fn file(tag: &str, app: &str, developer: &str, extra: &str) -> String {
    let g = |label: &str| format!("{label:0<22}");
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('{}',#2,'P',$,$,$,$,$,$);\n\
         #2=IFCOWNERHISTORY(#3,#5,$,.ADDED.,1,#3,#5,1);\n\
         #3=IFCPERSONANDORGANIZATION(#4,#7,$);\n\
         #4=IFCPERSON('u{tag}',$,$,$,$,$,$,$);\n\
         #5=IFCAPPLICATION(#6,{app});\n\
         #6=IFCORGANIZATION($,'{developer}',$,$,$);\n\
         #7=IFCORGANIZATION($,'Owner {tag}',$,$,$);\n\
         #8=IFCWALL('{}',#2,'W{tag}',$,$,$,$,$);\n{extra}ENDSEC;\nEND-ISO-10303-21;\n",
        g(&format!("{tag}p")),
        g(&format!("{tag}w")),
    )
}

fn merge(files: &[String], included: &[Option<Vec<u32>>]) -> String {
    let models: Vec<MergedModel> = files
        .iter()
        .enumerate()
        .map(|(i, f)| MergedModel { content: f.as_bytes(), id: format!("m{i}"), included: included.get(i).cloned().flatten() })
        .collect();
    let (out, _) = export_merged_models(&models, &MergedOptions { schema: Some("IFC4".into()), ..MergedOptions::default() });
    assert!(!out.is_empty(), "merge succeeds");
    out
}

fn lines<'a>(out: &'a str, ty: &str) -> Vec<&'a str> {
    out.lines().filter(|l| l.starts_with('#') && l.split_once('=').is_some_and(|(_, r)| r.starts_with(&format!("{ty}(")))).collect()
}

fn id_of(line: &str) -> &str {
    &line[1..line.find('=').unwrap()]
}

#[test]
fn an_application_repeated_by_a_second_file_is_written_once_and_both_owner_histories_name_it() {
    let out = merge(&[file("a", SKETCHUP, "BIM-Tools", ""), file("b", SKETCHUP, "BIM-Tools", "")], &[]);
    let apps = lines(&out, "IFCAPPLICATION");
    assert_eq!(apps, ["#5=IFCAPPLICATION(#6,'5.3.3','IFC manager for sketchup','su_ifcmanager');"]);
    let histories = lines(&out, "IFCOWNERHISTORY");
    assert_eq!(histories.len(), 2);
    for h in histories {
        assert!(h.contains(",#5,"), "{h}");
    }
    assert_no_dangling(&out);
}

#[test]
fn the_first_developer_is_kept_and_a_repeats_other_developer_is_still_written() {
    let out = merge(&[file("a", SKETCHUP, "BIM-Tools", ""), file("b", SKETCHUP, "Other Vendor", "")], &[]);
    let apps = lines(&out, "IFCAPPLICATION");
    assert_eq!(apps.len(), 1);
    let first = lines(&out, "IFCORGANIZATION").into_iter().find(|l| l.contains("'BIM-Tools'")).map(id_of).unwrap();
    assert!(apps[0].contains(&format!("(#{first},")), "{}", apps[0]);
    assert!(out.contains("'Other Vendor'"));
    assert_no_dangling(&out);
}

#[test]
fn applications_differing_in_any_identifying_attribute_are_both_kept() {
    for other in [
        "'6.0.0','IFC manager for sketchup','su_ifcmanager'",
        "'5.3.3','Other Tool','su_ifcmanager'",
        "'5.3.3','IFC manager for sketchup','other_tool'",
    ] {
        let out = merge(&[file("a", SKETCHUP, "BIM-Tools", ""), file("b", other, "BIM-Tools", "")], &[]);
        assert_eq!(lines(&out, "IFCAPPLICATION").len(), 2, "{other}");
        assert_no_dangling(&out);
    }
}

#[test]
fn a_repeat_inside_one_file_is_left_alone() {
    let twin = format!("#9=IFCAPPLICATION(#6,{SKETCHUP});\n");
    let out = merge(&[file("a", SKETCHUP, "BIM-Tools", &twin)], &[]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 2);
    assert_no_dangling(&out);
    // A later file's repeat follows the first of the two.
    let out = merge(&[file("a", SKETCHUP, "BIM-Tools", &twin), file("b", SKETCHUP, "BIM-Tools", "")], &[]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 2);
    assert!(lines(&out, "IFCOWNERHISTORY").iter().all(|h| h.contains(",#5,")), "{out}");
    assert_no_dangling(&out);
}

#[test]
fn three_files_write_one_application() {
    let files: Vec<String> = ["a", "b", "c"].iter().map(|t| file(t, SKETCHUP, &format!("Dev {t}"), "")).collect();
    let out = merge(&files, &[]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 1);
    assert_eq!(lines(&out, "IFCOWNERHISTORY").len(), 3);
    assert_no_dangling(&out);
}

/// The first file's application is not written when visibility excludes
/// everything that reaches it, so it is no precedent for the second file's.
#[test]
fn an_application_visibility_leaves_unwritten_is_no_precedent() {
    let out = merge(&[file("a", SKETCHUP, "BIM-Tools", ""), file("b", SKETCHUP, "BIM-Tools", "")], &[Some(vec![4])]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 1);
    assert_no_dangling(&out);
}

#[test]
fn applications_whose_identifying_attributes_cannot_be_read_are_not_unified() {
    let stub = "'5.3.3','IFC manager for sketchup'";
    let out = merge(&[file("a", stub, "BIM-Tools", ""), file("b", stub, "BIM-Tools", "")], &[]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 2);
    assert_no_dangling(&out);
}

/// `#0` is no valid instance name, but the reader takes it: it is written, and a repeat after it in the
/// same file is left alone like any other.
#[test]
fn an_application_numbered_zero_is_written() {
    let zero = file("a", SKETCHUP, "BIM-Tools", "").replace("#5", "#0");
    let out = merge(std::slice::from_ref(&zero), &[]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 1, "{out}");
    assert_no_dangling(&out);
    let twin = zero.replace("ENDSEC;\nEND", &format!("#9=IFCAPPLICATION(#6,{SKETCHUP});\nENDSEC;\nEND"));
    let out = merge(&[twin], &[]);
    assert_eq!(lines(&out, "IFCAPPLICATION").len(), 2, "{out}");
    assert_no_dangling(&out);
}

fn file_with_raw_name_byte(tag: &str, byte: u8) -> Vec<u8> {
    let mut bytes = file(tag, "'5.3.3','CafX','su_ifcmanager'", "BIM-Tools", "").into_bytes();
    let pos = bytes.windows(4).position(|w| w == b"CafX").unwrap() + 3;
    bytes[pos] = byte;
    bytes
}

/// Latin-1 STEP inputs whose full names differ only by raw non-UTF-8 bytes
/// (e.g. `0xE9` vs `0xF1`) stay distinct, while identical raw bytes unify (#12422).
#[test]
fn non_utf8_application_names_distinguish_raw_bytes_and_unify_identical_bytes() {
    let e9_a = file_with_raw_name_byte("a", 0xE9);
    let f1_b = file_with_raw_name_byte("b", 0xF1);
    let e9_b = file_with_raw_name_byte("b", 0xE9);

    let distinct_models = [
        MergedModel { content: &e9_a, id: "m0".into(), included: None },
        MergedModel { content: &f1_b, id: "m1".into(), included: None },
    ];
    let (out, _) = export_merged_models(
        &distinct_models,
        &MergedOptions { schema: Some("IFC4".into()), ..MergedOptions::default() },
    );
    let apps = lines(&out, "IFCAPPLICATION");
    assert_eq!(apps.len(), 2, "{out}");
    let app_ids: Vec<&str> = apps.iter().map(|l| id_of(l)).collect();
    let histories = lines(&out, "IFCOWNERHISTORY");
    assert_eq!(histories.len(), 2, "{out}");
    assert!(histories[0].contains(&format!(",#{},", app_ids[0])), "{}", histories[0]);
    assert!(histories[1].contains(&format!(",#{},", app_ids[1])), "{}", histories[1]);
    assert_no_dangling(&out);

    let same_models = [
        MergedModel { content: &e9_a, id: "m0".into(), included: None },
        MergedModel { content: &e9_b, id: "m1".into(), included: None },
    ];
    let (out, _) = export_merged_models(
        &same_models,
        &MergedOptions { schema: Some("IFC4".into()), ..MergedOptions::default() },
    );
    let apps = lines(&out, "IFCAPPLICATION");
    assert_eq!(apps.len(), 1, "{out}");
    let app_id = id_of(apps[0]);
    let histories = lines(&out, "IFCOWNERHISTORY");
    assert_eq!(histories.len(), 2, "{out}");
    for h in histories {
        assert!(h.contains(&format!(",#{app_id},")), "{h}");
    }
    assert_no_dangling(&out);
}
