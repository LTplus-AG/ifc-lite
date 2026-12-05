// SPDX-License-Identifier: MPL-2.0
//! #12552, as `edited-enum-value.test.ts`: an edited `IfcPropertyEnumeratedValue` stays enumerated only when the value names the source enumeration's members one way.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

fn export(members: &str, value: &str, extra_log: &str) -> String {
    let source = format!(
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
    );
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
    assert!(enumerated(&out).is_some(), "{out}");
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
    // 65 members joined by ', ' make one allowed IfcLabel: it names itself one way and must not hit a segment cap.
    let joined: Vec<String> = (0..65).map(|i| format!("m{i}")).collect();
    let value = joined.join(", ");
    let members = format!("IFCLABEL('{value}'),IFCLABEL('other')");
    let out = export(&members, &value, "");
    assert!(
        enumerated(&out).is_some_and(|l| l.contains(&format!("(IFCLABEL('{value}'))"))),
        "{out}"
    );
}

#[test]
fn a_value_of_exactly_4096_characters_splits_and_a_longer_one_is_single() {
    // Twin of `splits a value of exactly 4096 characters and writes a longer one as a single value`.
    let at = "x".repeat(4096);
    let out = export(&format!("IFCLABEL('{at}'),IFCLABEL('other')"), &at, "");
    assert!(enumerated(&out).is_some() && !single(&out));
    let over = "x".repeat(4097);
    let out = export(&format!("IFCLABEL('{over}'),IFCLABEL('other')"), &over, "");
    assert!(enumerated(&out).is_none() && single(&out));
}

#[test]
fn a_long_allowed_value_of_many_short_segments_stays_enumerated_without_trying_every_span() {
    let value = format!("{}x", "x, ".repeat(1364)); // 1365 segments, 4093 characters
    let started = std::time::Instant::now();
    let out = export(
        &format!("IFCLABEL('{value}'),IFCLABEL('other')"),
        &value,
        "",
    );
    assert!(enumerated(&out).is_some() && !single(&out));
    // Joining every span of 1365 segments is ~930k joins of thousands of bytes; only the one span of a member's width and length is joined.
    assert!(
        started.elapsed() < std::time::Duration::from_secs(3),
        "{:?}",
        started.elapsed()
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
        enumerated(&out).is_some_and(|l| l.contains("(IFCDATE('2026-12-05'))")),
        "{out}"
    );
    let out = export("IFCDURATION('P1D'),IFCDURATION('P2D')", "P2D", "");
    assert!(enumerated(&out).is_some() && !single(&out), "{out}");
    let out = export(
        "IFCTIME('08:00:00'),IFCDATETIME('2026-12-04T08:00:00')",
        "08:00:00",
        "",
    );
    assert!(enumerated(&out).is_some() && !single(&out), "{out}");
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
