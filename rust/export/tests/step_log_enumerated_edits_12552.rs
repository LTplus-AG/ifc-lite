// SPDX-License-Identifier: MPL-2.0
//! #12552, as `edited-enum-value.test.ts`: an edited `IfcPropertyEnumeratedValue` stays enumerated only when the value names the source enumeration's members one way.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

fn export(members: &str, value: &str, extra_log: &str) -> String {
    export_source(&source(members), value, extra_log)
}

fn source(members: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,$);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,.STANDARD.);\n\
#20=IFCPROPERTYENUMERATION('PEnum_Status',({members}),$);\n\
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n\
#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);\n\
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21,#22));\n\
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
#26=IFCPROPERTYENUMERATION('PEnum_Other',(IFCLABEL('EXISTING')),$);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn export_source(source: &str, value: &str, extra_log: &str) -> String {
    let log = MutationLog::from_json(&format!(
        r#"{{"mutations":[{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Status","oldValue":"NEW","newValue":"{value}","valueType":0}}{extra_log}]}}"#
    ))
    .expect("log");
    export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
        .expect("export")
        .0
}

fn enumerated(out: &str) -> Option<&str> {
    out.lines()
        .find(|l| l.contains("=IFCPROPERTYENUMERATEDVALUE('Status'"))
}
fn single(out: &str) -> bool {
    out.lines()
        .any(|l| l.contains("=IFCPROPERTYSINGLEVALUE('Status'"))
}

#[test]
fn two_wrappers_for_one_string_leave_the_value_single() {
    let out = export("IFCLABEL('ON'),IFCTEXT('ON')", "ON", "");
    assert!(enumerated(&out).is_none() && single(&out), "{out}");
}

#[test]
fn a_value_that_is_one_member_or_two_is_single() {
    let out = export("IFCLABEL('A'),IFCLABEL('B'),IFCLABEL('A, B')", "A, B", "");
    assert!(enumerated(&out).is_none() && single(&out), "{out}");
}

#[test]
fn a_member_containing_the_separator_splits_the_one_way_it_can() {
    let out = export("IFCLABEL('A'),IFCLABEL('B, C')", "A, B, C", "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCLABEL('A'),IFCLABEL('B, C'))")),
        "{out}"
    );
    let out = export("IFCLABEL('A, B'),IFCLABEL('C')", "A, B", "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCLABEL('A, B'))")),
        "{out}"
    );
}

#[test]
fn a_member_pointed_at_another_enumeration_is_single() {
    let members = "IFCLABEL('NEW'),IFCLABEL('EXISTING')";
    let out = export(members, "EXISTING", "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCLABEL('EXISTING'))")) && !single(&out),
        "{out}"
    );
    for edit in [
        r##",{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"EnumerationReference","newValue":"#26"}"##,
        r##",{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":21,"attributeName":"@3","newValue":"#26"}"##,
    ] {
        let out = export(members, "EXISTING", edit);
        assert!(enumerated(&out).is_none() && single(&out), "{edit}: {out}");
    }
}

#[test]
fn a_member_the_session_retyped_to_a_single_value_stays_single() {
    // Twin of `writes a single value when the session retyped the member`: an explicit retype is not undone by the value edit.
    let members = "IFCLABEL('NEW'),IFCLABEL('EXISTING')";
    let retype =
        r##",{"type":"UPDATE_ENTITY_TYPE","entityId":21,"entityType":"IfcPropertySingleValue"}"##;
    let out = export(members, "EXISTING", retype);
    assert!(enumerated(&out).is_none() && single(&out), "{out}");
}

#[test]
fn an_allowed_value_of_many_short_members_stays_enumerated() {
    // 65 separate IFCLABEL members joined by ', ' must stay enumerated without hitting a segment cap.
    let names: Vec<String> = (0..65).map(|i| format!("m{i}")).collect();
    let members = names.iter().map(|n| format!("IFCLABEL('{n}')")).collect::<Vec<_>>().join(",");
    let value = names.join(", ");
    let out = export(&members, &value, "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains(&format!("({members})"))),
        "{out}"
    );
}

#[test]
fn a_value_of_exactly_4096_characters_splits_and_a_longer_one_is_single() {
    // Twin of `splits a value of exactly 4096 characters and writes a longer one as a single value`.
    let at = "x".repeat(4096);
    let out = export(&format!("IFCLABEL('{at}'),IFCLABEL('other')"), &at, "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains(&format!("(IFCLABEL('{at}'))")))
            && !single(&out)
    );
    let over = "x".repeat(4097);
    let out = export(&format!("IFCLABEL('{over}'),IFCLABEL('other')"), &over, "");
    assert!(enumerated(&out).is_none() && single(&out));
}

#[test]
fn a_long_allowed_value_of_many_short_segments_stays_enumerated() {
    let value = format!("{}x", "x, ".repeat(1364)); // 1365 segments, 4093 characters
    let out = export(
        &format!("IFCTEXT('{value}'),IFCTEXT('other')"),
        &value,
        "",
    );
    assert!(
        enumerated(&out).is_some_and(|l| l.contains(&format!("(IFCTEXT('{value}'))")))
            && !single(&out)
    );
}

#[test]
fn an_edited_date_time_or_duration_stays_enumerated() {
    // Twin of `keeps an edited date, time or duration enumerated`.
    let out = export(
        "IFCDATE('2026-12-04'),IFCDATE('2026-12-05')",
        "2026-12-05",
        "",
    );
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCDATE('2026-12-05'))")) && !single(&out),
        "{out}"
    );
    let out = export("IFCDURATION('P1D'),IFCDURATION('P2D')", "P2D", "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCDURATION('P2D'))")) && !single(&out),
        "{out}"
    );
    let out = export(
        "IFCTIME('08:00:00'),IFCDATETIME('2026-12-04T08:00:00')",
        "08:00:00",
        "",
    );
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCTIME('08:00:00'))")) && !single(&out),
        "{out}"
    );
    let out = export(
        "IFCTIME('08:00:00'),IFCDATETIME('2026-12-04T08:00:00')",
        "2026-12-04T08:00:00",
        "",
    );
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCDATETIME('2026-12-04T08:00:00'))"))
            && !single(&out),
        "{out}"
    );
}

#[test]
fn an_edited_descriptive_measure_stays_enumerated() {
    // Twin of `keeps an edited descriptive measure enumerated`.
    let out = export(
        "IFCDESCRIPTIVEMEASURE('NARROW'),IFCDESCRIPTIVEMEASURE('WIDE')",
        "WIDE",
        "",
    );
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCDESCRIPTIVEMEASURE('WIDE'))")),
        "{out}"
    );
}

#[test]
fn an_ambiguous_string_makes_only_itself_a_single_value() {
    // Twin of `an ambiguous string makes only itself a single value`.
    let members = "IFCLABEL('NEW'),IFCLABEL('ON'),IFCTEXT('ON'),IFCLABEL('OFF')";
    let out = export(members, "OFF", "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains("(IFCLABEL('OFF'))")),
        "{out}"
    );
    for value in ["ON", "NEW, ON"] {
        let out = export(members, value, "");
        assert!(enumerated(&out).is_none() && single(&out), "{value}: {out}");
    }
}

#[test]
fn preserves_explicit_unit_unless_enumeration_matches() {
    let run = |enum_unit: &str, prop_unit: &str| {
        let source = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,#5);\n\
#5=IFCUNITASSIGNMENT((#6,#7));\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,.STANDARD.);\n\
#20=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('100'),IFCLABEL('200')),{enum_unit});\n\
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('100')),#20);\n\
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21));\n\
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let unit_field = if prop_unit.is_empty() { String::new() } else { format!(r#","unit":"{prop_unit}""#) };
        let log = MutationLog::from_json(&format!(
            r#"{{"mutations":[{{"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_WallCommon","newValue":[{{"name":"Status","value":"100","type":0{unit_field}}}]}}]}}"#
        ))
        .expect("log");
        export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
            .expect("export")
            .0
    };
    let no_enum_unit = run("$", "METRE");
    assert!(enumerated(&no_enum_unit).is_none(), "{no_enum_unit}");
    assert!(no_enum_unit.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('100'),#6);"), "{no_enum_unit}");

    let other_enum_unit = run("#7", "METRE");
    assert!(enumerated(&other_enum_unit).is_none(), "{other_enum_unit}");
    assert!(other_enum_unit.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('100'),#6);"), "{other_enum_unit}");

    let same_enum_unit = run("#6", "METRE");
    assert!(enumerated(&same_enum_unit).is_some_and(|l| l.contains("(IFCLABEL('100')),#20)")), "{same_enum_unit}");
    assert!(!single(&same_enum_unit), "{same_enum_unit}");

    let value_only = run("$", "");
    assert!(enumerated(&value_only).is_some_and(|l| l.contains("(IFCLABEL('100')),#20)")), "{value_only}");
}

#[test]
fn honours_explicit_value_type_on_enumerated_edit() {
    let run = |members: &str, value: &str, value_type: u8| {
        let source = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,$);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,.STANDARD.);\n\
#20=IFCPROPERTYENUMERATION('PEnum_Status',({members}),$);\n\
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n\
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21));\n\
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let log = MutationLog::from_json(&format!(
            r#"{{"mutations":[{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Status","oldValue":"NEW","newValue":"{value}","valueType":{value_type}}}]}}"#
        ))
        .expect("log");
        export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
            .expect("export")
            .0
    };
    let label_members = "IFCLABEL('NEW'),IFCLABEL('EXISTING')";
    // Text (7) and Identifier (6) mismatch IFCLABEL -> single value.
    let text_out = run(label_members, "EXISTING", 7);
    assert!(enumerated(&text_out).is_none() && text_out.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);"), "{text_out}");
    let id_out = run(label_members, "EXISTING", 6);
    assert!(enumerated(&id_out).is_none() && id_out.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCIDENTIFIER('EXISTING'),$);"), "{id_out}");
    // Real (1) mismatches string enumeration -> single value.
    let real_out = run("IFCLABEL('100'),IFCLABEL('200')", "100", 1);
    assert!(enumerated(&real_out).is_none() && real_out.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCREAL(100.),$);"), "{real_out}");
    // Matching Label (5) on IFCLABEL and Text (7) on IFCTEXT stay enumerated.
    let label_match = run(label_members, "EXISTING", 5);
    assert!(enumerated(&label_match).is_some_and(|l| l.contains("(IFCLABEL('EXISTING')),#20)")), "{label_match}");
    let text_match = run("IFCTEXT('NEW'),IFCTEXT('EXISTING')", "EXISTING", 7);
    assert!(enumerated(&text_match).is_some_and(|l| l.contains("(IFCTEXT('EXISTING')),#20)")), "{text_match}");
    // Heterogeneous IFCDATE enum: String (0) stays IFCDATE, while explicit Label (5) falls through to single IFCLABEL.
    let date_members = "IFCDATE('2026-12-04'),IFCDATE('2026-12-05')";
    let date_str = run(date_members, "2026-12-05", 0);
    assert!(enumerated(&date_str).is_some_and(|l| l.contains("(IFCDATE('2026-12-05')),#20)")), "{date_str}");
    let date_label = run(date_members, "2026-12-05", 5);
    assert!(enumerated(&date_label).is_none() && date_label.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('2026-12-05'),$);"), "{date_label}");
}

#[test]
fn honours_explicit_data_type_on_update_property_enumerated_edit() {
    let run_update = |members: &str, value: &str, value_type: u8, data_type: Option<&str>| {
        let source = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,$);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,.STANDARD.);\n\
#20=IFCPROPERTYENUMERATION('PEnum_Status',({members}),$);\n\
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n\
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21));\n\
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let dt_field = data_type.map_or_else(String::new, |dt| format!(r#","dataType":"{dt}""#));
        let log = MutationLog::from_json(&format!(
            r#"{{"mutations":[{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Status","oldValue":"NEW","newValue":"{value}","valueType":{value_type}{dt_field}}}]}}"#
        ))
        .expect("log");
        export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
            .expect("export")
            .0
    };
    let label_members = "IFCLABEL('NEW'),IFCLABEL('EXISTING')";

    // Explicit incompatible dataType ("IfcText") on IFCLABEL enum routes to single IFCTEXT value.
    let text_override = run_update(label_members, "EXISTING", 0, Some("IfcText"));
    assert!(enumerated(&text_override).is_none(), "{text_override}");
    assert!(text_override.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);"), "{text_override}");

    // Conflicting named valueType (Label) + explicit dataType ("IfcText") routes to single IFCTEXT value.
    let conflict = run_update(label_members, "EXISTING", 5, Some("IfcText"));
    assert!(enumerated(&conflict).is_none(), "{conflict}");
    assert!(conflict.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);"), "{conflict}");

    // Matching dataType ("IfcLabel") stays enumerated with String (0) or Label (5).
    let label_match_str = run_update(label_members, "EXISTING", 0, Some("IfcLabel"));
    assert!(enumerated(&label_match_str).is_some_and(|l| l.contains("(IFCLABEL('EXISTING')),#20)")), "{label_match_str}");
    let label_match_lbl = run_update(label_members, "EXISTING", 5, Some("IfcLabel"));
    assert!(enumerated(&label_match_lbl).is_some_and(|l| l.contains("(IFCLABEL('EXISTING')),#20)")), "{label_match_lbl}");

    // Heterogeneous IFCDATE enum: omitted dataType stays IFCDATE, explicit IfcText falls through to single IFCTEXT.
    let date_members = "IFCDATE('2026-12-04'),IFCDATE('2026-12-05')";
    let date_keep = run_update(date_members, "2026-12-05", 0, None);
    assert!(enumerated(&date_keep).is_some_and(|l| l.contains("(IFCDATE('2026-12-05')),#20)")), "{date_keep}");
    let date_text = run_update(date_members, "2026-12-05", 0, Some("IfcText"));
    assert!(enumerated(&date_text).is_none() && date_text.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('2026-12-05'),$);"), "{date_text}");

    // CREATE_PROPERTY_SET member dataType override also routes through PropMut::data_type.
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,$);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,.STANDARD.);\n\
#20=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('NEW'),IFCLABEL('EXISTING')),$);\n\
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n\
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21));\n\
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let pset_text = MutationLog::from_json(
        r#"{"mutations":[{"type":"CREATE_PROPERTY_SET","entityId":8,"psetName":"Pset_WallCommon","newValue":[{"name":"Status","value":"EXISTING","type":0,"dataType":"IfcText"}]}]}"#,
    )
    .expect("log");
    let out_pset_text = export_step_with_log(source.as_bytes(), &StepOptions::default(), &pset_text)
        .expect("export")
        .0;
    assert!(enumerated(&out_pset_text).is_none(), "{out_pset_text}");
    assert!(out_pset_text.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);"), "{out_pset_text}");
}

// #12585: twins of `which source member an edited name reuses the enumeration of (#12585 review)`.
#[test]
fn a_name_two_source_members_share_reuses_no_enumeration() {
    let members = "IFCLABEL('NEW'),IFCLABEL('EXISTING')";
    let repeated = source(members)
        .replace(
            "#22=",
            "#27=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('GONE')),#26);\n#22=",
        )
        .replace("(#21,#22)", "(#21,#22,#27)")
        .replace("(IFCLABEL('EXISTING')),$)", "(IFCLABEL('EXISTING'),IFCLABEL('GONE')),$)");
    assert!(repeated.contains("(#21,#22,#27)") && repeated.contains("(IFCLABEL('EXISTING'),IFCLABEL('GONE')),$)"), "{repeated}");
    let out = export_source(&repeated, "EXISTING", "");
    assert!(enumerated(&out).is_none(), "{out}");
    assert!(out.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('EXISTING'),$);"), "{out}");
}

const RENAMES: [&str; 2] = [
    r#"{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"Name","newValue":"Phase"}"#,
    r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":21,"attributeName":"@0","newValue":"Phase"}"#,
];

/// `rename`, then `prop` set to `value` on `Pset_WallCommon`, as the session orders them.
fn export_renamed(rename: &str, prop: &str, value: &str) -> String {
    let source = source("IFCLABEL('NEW'),IFCLABEL('EXISTING')");
    let log = MutationLog::from_json(&format!(
        r#"{{"mutations":[{rename},{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"{prop}","oldValue":"NEW","newValue":"{value}","valueType":0}}]}}"#
    ))
    .expect("log");
    export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export").0
}

/// The ids `Pset_WallCommon`'s written set lists.
fn wall_common_members(out: &str) -> Option<&str> {
    let line = out.lines().find(|l| l.contains("=IFCPROPERTYSET(") && l.contains("'Pset_WallCommon'"))?;
    line.rsplit_once(",(")?.1.strip_suffix("));")
}

/// The id of the first line containing `needle`.
fn id_of<'o>(out: &'o str, needle: &str) -> Option<&'o str> {
    out.lines().find(|l| l.contains(needle))?.strip_prefix('#')?.split('=').next()
}

// #12585: a member the session renamed passes no enumeration to a property added under its old name, and stays in the set under its new name.
#[test]
fn a_property_added_under_a_renamed_members_old_name_gets_no_enumeration() {
    for rename in RENAMES {
        let out = export_renamed(rename, "Status", "EXISTING");
        assert!(enumerated(&out).is_none(), "{rename}: {out}");
        let status = id_of(&out, "=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('EXISTING'),$);").unwrap_or_else(|| panic!("{rename}: {out}"));
        assert!(out.contains("#21=IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('NEW')),#20);"), "{rename}: {out}");
        assert_eq!(wall_common_members(&out), Some(format!("#21,#22,#{status}").as_str()), "{rename}: {out}");
    }
}

// #12585: an edit under a renamed member's new name is that member, so it keeps its enumeration.
#[test]
fn a_renamed_member_edited_under_its_new_name_stays_enumerated() {
    for rename in RENAMES {
        let out = export_renamed(rename, "Phase", "EXISTING");
        let phase = id_of(&out, "=IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('EXISTING')),#20);").unwrap_or_else(|| panic!("{rename}: {out}"));
        assert!(!out.contains("('Status'"), "{rename}: {out}");
        assert_eq!(wall_common_members(&out), Some(format!("#{phase},#22").as_str()), "{rename}: {out}");
    }
}

#[test]
fn an_update_carrying_its_prior_data_type_exports_as_without_it() {
    // #12585: `oldDataType` is for the viewer's undo; the log replays forward, so it changes nothing here.
    let run = |extra: &str| {
        let log = MutationLog::from_json(&format!(
            r#"{{"mutations":[{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Note","oldValue":"hello","newValue":"bye","valueType":0,"dataType":"IfcText"{extra}}}]}}"#
        ))
        .expect("log");
        export_step_with_log(source("IFCLABEL('NEW')").as_bytes(), &StepOptions::default(), &log).expect("export").0
    };
    let out = run(r#","oldDataType":"IfcLabel""#);
    assert!(out.contains("IFCPROPERTYSINGLEVALUE('Note',$,IFCTEXT('bye'),$);"), "{out}");
    assert_eq!(out, run(""));
}

#[test]
fn a_deleted_property_set_with_unwritable_has_properties_is_removed_12585() {
    let delete_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":23,"attributeName":"@4","newValue":{"typed":{"type":"IFC;BAD","value":1}}},{"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_WallCommon"}]}"#,
    )
    .expect("log");
    let (out, _) = export_step_with_log(source("IFCLABEL('NEW')").as_bytes(), &StepOptions::default(), &delete_log)
        .expect("deleted set with unwritable HasProperties should export cleanly");
    assert!(!out.contains("Pset_WallCommon"), "{out}");
    assert!(!out.lines().any(|l| l.starts_with("#23=") || l.starts_with("#21=")), "{out}");

    let edit_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":23,"attributeName":"@4","newValue":{"typed":{"type":"IFC;BAD","value":1}}},{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Note","oldValue":"hello","newValue":"changed","valueType":0}]}"#,
    )
    .expect("log");
    let err = export_step_with_log(source("IFCLABEL('NEW')").as_bytes(), &StepOptions::default(), &edit_log)
        .expect_err("regenerated set with unwritable HasProperties must be refused");
    assert!(err.to_string().contains(r#"Cannot write "IFC;BAD" as a STEP type name"#), "{err}");
}

#[test]
fn a_source_set_with_only_empty_named_enumerated_member_keeps_enumeration_after_rename_12585() {
    let base = source("IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH')");
    let only_empty = base
        .replace(
            "#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
            "#21=IFCPROPERTYENUMERATEDVALUE('',$,(IFCLABEL('NEW')),#20);",
        )
        .replace("(#21,#22)", "(#21)");
    for rename in [
        r#"{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"Name","newValue":"Status"}"#,
        r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":21,"attributeName":"@0","newValue":"Status"}"#,
    ] {
        let log = MutationLog::from_json(&format!(
            r#"{{"mutations":[{rename},{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Status","oldValue":"NEW","newValue":"EXISTING","valueType":0}}]}}"#
        ))
        .expect("log");
        let (out, _) = export_step_with_log(only_empty.as_bytes(), &StepOptions::default(), &log).expect("export");
        assert!(!out.contains("IFCPROPERTYSINGLEVALUE('Status'"), "{rename}: {out}");
        assert!(
            out.contains("=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#20);"),
            "{rename}: {out}"
        );
    }

    let two_empty = base
        .replace(
            "#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);",
            "#21=IFCPROPERTYENUMERATEDVALUE('',$,(IFCLABEL('NEW')),#20);",
        )
        .replace(
            "#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
            "#22=IFCPROPERTYSINGLEVALUE('',$,IFCLABEL('hello'),$);",
        );
    let sibling_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"Name","newValue":"Status"},{"type":"UPDATE_ATTRIBUTE","entityId":22,"attributeName":"Name","newValue":"Note"},{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Status","oldValue":"NEW","newValue":"EXISTING","valueType":0}]}"#,
    )
    .expect("log");
    let (sibling_out, _) = export_step_with_log(two_empty.as_bytes(), &StepOptions::default(), &sibling_log).expect("export");
    assert!(!sibling_out.contains("IFCPROPERTYSINGLEVALUE('Status'"), "{sibling_out}");
    let status_id = id_of(&sibling_out, "=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#20);")
        .unwrap_or_else(|| panic!("{sibling_out}"));
    assert!(sibling_out.contains("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);"), "{sibling_out}");
    assert_eq!(wall_common_members(&sibling_out), Some(format!("#{status_id},#22").as_str()), "{sibling_out}");

    let delete_after_edit_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"Name","newValue":"Status"},{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Status","oldValue":"NEW","newValue":"EXISTING","valueType":0},{"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_WallCommon"}]}"#,
    )
    .expect("log");
    let (deleted_after_edit_out, _) =
        export_step_with_log(only_empty.as_bytes(), &StepOptions::default(), &delete_after_edit_log).expect("export");
    assert!(!deleted_after_edit_out.contains("Pset_WallCommon"), "{deleted_after_edit_out}");
    assert!(!deleted_after_edit_out.lines().any(|l| l.starts_with("#21=") || l.starts_with("#23=")), "{deleted_after_edit_out}");

    let delete_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_ATTRIBUTE","entityId":21,"attributeName":"Name","newValue":"Status"},{"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_WallCommon"}]}"#,
    )
    .expect("log");
    let (deleted_out, _) = export_step_with_log(only_empty.as_bytes(), &StepOptions::default(), &delete_log).expect("export");
    assert!(!deleted_out.contains("Pset_WallCommon"), "{deleted_out}");
    assert!(!deleted_out.lines().any(|l| l.starts_with("#21=") || l.starts_with("#23=")), "{deleted_out}");
}

#[test]
fn conflicting_set_names_retain_deferred_unwritable_errors_12585() {
    let duplicate_named = source("IFCLABEL('NEW'),IFCLABEL('EXISTING')").replace(
        "#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);",
        "#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
#27=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('other'),$);\n\
#28=IFCPROPERTYSET('28KOgExr53LPlg5lwhO6kd',$,'Pset_WallCommon',$,(#27));\n\
#29=IFCRELDEFINESBYPROPERTIES('4RvuyBKU97PewBz7cjM$Sj',$,$,$,(#8),#28);",
    );

    let edit_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":23,"attributeName":"@4","newValue":{"typed":{"type":"IFC;BAD","value":1}}},{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_WallCommon","propName":"Note","oldValue":"hello","newValue":"changed","valueType":0}]}"#,
    )
    .expect("log");
    let err = export_step_with_log(duplicate_named.as_bytes(), &StepOptions::default(), &edit_log)
        .expect_err("regenerated conflicting set with unwritable HasProperties must be refused");
    assert!(err.to_string().contains(r#"Cannot write "IFC;BAD" as a STEP type name"#), "{err}");

    let delete_log = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":23,"attributeName":"@4","newValue":{"typed":{"type":"IFC;BAD","value":1}}},{"type":"DELETE_PROPERTY_SET","entityId":8,"psetName":"Pset_WallCommon"}]}"#,
    )
    .expect("log");
    let (deleted_out, _) = export_step_with_log(duplicate_named.as_bytes(), &StepOptions::default(), &delete_log)
        .expect("deleted conflicting set with unwritable HasProperties should export cleanly");
    assert!(!deleted_out.contains("Pset_WallCommon"), "{deleted_out}");
    assert!(!deleted_out.lines().any(|l| l.starts_with("#23=") || l.starts_with("#28=")), "{deleted_out}");
}
