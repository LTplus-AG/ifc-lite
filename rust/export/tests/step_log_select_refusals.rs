// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The values a measure SELECT refuses, and the value a refused edit leaves in place, as the TypeScript
//! writer has them (`select-measure-named-edit.test.ts`, #14996): positional, named and initial slots.

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog,
    StepOptions,
};
use serde_json::{json, Value};

const GEOMETRY: &str = "\
#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);\n\
#3=IFCPOLYLINE((#6,#7));\n\
#4=IFCDIRECTION((1.,0.,0.));\n\
#6=IFCCARTESIANPOINT((0.,0.,0.));\n\
#7=IFCCARTESIANPOINT((0.,0.,5.));\n\
#8=IFCAXIS2PLACEMENT3D(#6,$,$);\n";

fn doc(schema: &str, body: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','',(''),(''),'','','');\n\
         FILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);\n\
         {body}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn try_export(schema: &str, body: &str, log_json: &Value, merge: bool) -> std::io::Result<(String, Vec<String>)> {
    let file = doc(schema, body);
    let log: MutationLog = serde_json::from_value(log_json.clone()).expect("log parses");
    if merge {
        let models = [MergedModel { content: file.as_bytes(), id: "m0".into(), included: None }];
        let opts = MergedOptions { schema: Some(schema.to_string()), ..MergedOptions::default() };
        export_merged_models_with_logs(&models, &[Some(&log)], &opts).map(|(text, stats)| (text, stats.warnings))
    } else {
        let opts = StepOptions { schema: Some(schema.to_string()), ..StepOptions::default() };
        export_step_with_log(file.as_bytes(), &opts, &log).map(|(text, stats)| (text, stats.warnings))
    }
}

fn export(schema: &str, body: &str, log: &Value, merge: bool) -> (String, Vec<String>) {
    try_export(schema, body, log, merge).unwrap_or_else(|error| panic!("merge={merge} {log}: {error}"))
}

fn edit(kind: &str, entity_id: u32, attribute: &str, value: Value) -> Value {
    json!({
        "id": format!("{kind}-{entity_id}-{attribute}-{value}"),
        "type": kind,
        "timestamp": 0,
        "modelId": "m",
        "entityId": entity_id,
        "attributeName": attribute,
        "oldValue": null,
        "newValue": value,
    })
}

fn pos(entity_id: u32, slot: usize, value: Value) -> Value {
    edit("UPDATE_POSITIONAL_ATTRIBUTE", entity_id, &format!("@{slot}"), value)
}

fn named(entity_id: u32, attribute: &str, value: &str) -> Value {
    edit("UPDATE_ATTRIBUTE", entity_id, attribute, json!(value))
}

fn typed(member: &str, value: Value) -> Value {
    json!({ "typed": { "type": member, "value": value } })
}

fn entity_line(text: &str, id: u32) -> &str {
    let prefix = format!("#{id}=");
    text.lines()
        .find(|line| line.starts_with(&prefix))
        .unwrap_or_else(|| panic!("missing #{id} in:\n{text}"))
}

fn refused_warnings(warnings: &[String]) -> Vec<&str> {
    warnings.iter().map(String::as_str).filter(|w| w.contains("not written")).collect()
}

/// One refusal of `attribute` on `#id`, for `reason`.
fn assert_refused(warnings: &[String], id: u32, attribute: &str, reason: &str) {
    let place = format!("entity #{id}: attribute {attribute} not written - ");
    let found: Vec<_> = refused_warnings(warnings).into_iter().filter(|w| w.contains(&place)).collect();
    assert_eq!(found.len(), 1, "{place}{reason}: {warnings:#?}");
    assert!(found[0].ends_with(&format!("{place}{reason}")), "{place}{reason}: {found:?}");
}

#[test]
fn a_measure_select_refuses_every_value_that_is_no_member_of_it() {
    let body = format!(
        "{GEOMETRY}#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);\n"
    );
    let cases = [
        (json!(".T."), ".T."),
        (json!(".F."), ".F."),
        (json!(".U."), ".U."),
        (json!(".HIGH."), ".HIGH."),
        (json!(true), ".T."),
        (json!(false), ".F."),
        (json!([1, 2]), "list"),
        (json!([]), "list"),
        (typed("IfcMassMeasure", json!(3)), "IfcMassMeasure"),
        (typed("IfcLabel", json!("wrong")), "IfcLabel"),
        (typed("IfcLengthMeasure", json!([2])), "IfcLengthMeasure"),
        (typed("IfcLengthMeasure", json!("0x10")), "0x10"),
        (typed("IfcLengthMeasure", json!("")), ""),
        (typed("IfcLengthMeasure", json!(true)), "true"),
        (typed("IfcLengthMeasure", Value::Null), "null"),
        (json!("high"), "high"),
        (json!("#4"), "#4"),
    ];
    for (bad, shown) in cases {
        let log = json!({
            "mutations": [pos(5, 2, bad.clone()), pos(5, 3, bad.clone()), pos(100, 3, bad.clone())],
            "newEntities": [{ "expressId": 100, "type": "IfcCurveSegment",
                "attributes": [".CONTINUOUS.", "#8", bad.clone(), typed("IfcParameterValue", json!(2)), "#3"] }],
        });
        let reason = format!("{} is not a valid member of IfcCurveMeasureSelect", json!(shown));
        for merge in [false, true] {
            let (text, warnings) = export("IFC4X3", &body, &log, merge);
            let source = "#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);";
            assert_eq!(entity_line(&text, 5), source, "{bad} merge={merge}");
            // A new record has no earlier value for its first slot.
            let created = "#100=IFCCURVESEGMENT(.CONTINUOUS.,#8,$,IFCPARAMETERVALUE(2.),#3);";
            assert_eq!(entity_line(&text, 100), created, "{bad} merge={merge}");
            assert_eq!(refused_warnings(&warnings).len(), 4, "{bad} merge={merge}: {warnings:#?}");
            for id in [5, 100] {
                assert_refused(&warnings, id, "SegmentStart", &reason);
                assert_refused(&warnings, id, "SegmentLength", &reason);
            }
        }
    }
}

#[test]
fn a_named_edit_of_a_measure_select_refuses_the_same_values() {
    let body = format!(
        "{GEOMETRY}#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);\n"
    );
    for bad in [".T.", ".F.", ".U.", ".HIGH.", "true", "high", "#4", "IFCMASSMEASURE(3.)", "IFCLENGTHMEASURE('x')", "(1.,2.)", "", "  "] {
        let log = json!({
            "mutations": [
                named(5, "SegmentStart", bad), named(100, "SegmentStart", bad),
                named(5, "SegmentLength", bad), named(100, "SegmentLength", bad),
            ],
            "newEntities": [{ "expressId": 100, "type": "IfcCurveSegment",
                "attributes": [".CONTINUOUS.", "#8", typed("IfcLengthMeasure", json!(1)), typed("IfcParameterValue", json!(2)), "#3"] }],
        });
        let reason = format!("{} is not a valid member of IfcCurveMeasureSelect", json!(bad));
        for merge in [false, true] {
            let (text, warnings) = export("IFC4X3", &body, &log, merge);
            for id in [5, 100] {
                let kept = format!("#{id}=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);");
                assert_eq!(entity_line(&text, id), kept, "{bad} merge={merge}");
                assert_refused(&warnings, id, "SegmentStart", &reason);
                assert_refused(&warnings, id, "SegmentLength", &reason);
            }
        }
    }
}

#[test]
fn blank_text_in_a_named_edit_clears_only_an_optional_measure() {
    let body = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);\n\
         #11=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);\n"
    );
    let log = json!({ "mutations": [
        named(5, "StartParam", "  "),
        named(5, "EndParam", ""),
        // The refused blank leaves the earlier edit in place.
        named(9, "SegmentLength", "IFCLENGTHMEASURE(5.)"),
        named(9, "SegmentLength", ""),
        // `$` is an explicit clear, as in a positional edit.
        named(11, "SegmentLength", "$"),
    ] });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, &log, merge);
        assert_eq!(entity_line(&text, 5), "#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);", "merge={merge}");
        assert_eq!(
            entity_line(&text, 9),
            "#9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(5.),#3);",
            "merge={merge}"
        );
        assert_eq!(
            entity_line(&text, 11),
            "#11=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),$,#3);",
            "merge={merge}"
        );
        assert_eq!(refused_warnings(&warnings).len(), 1, "merge={merge}: {warnings:#?}");
        assert_refused(&warnings, 9, "SegmentLength", "\"\" is not a valid member of IfcCurveMeasureSelect");
    }
}

/// The shared vector `typed-real-with-no-finite-value` has the same refusal: no file is written for a typed
/// number that is none.
#[test]
fn a_typed_measure_without_a_number_stops_the_export() {
    let body = format!(
        "{GEOMETRY}#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);\n"
    );
    let wrong = typed("IfcLengthMeasure", json!("wrong"));
    let created = json!({ "expressId": 100, "type": "IfcCurveSegment",
        "attributes": [".CONTINUOUS.", "#8", wrong.clone(), typed("IfcParameterValue", json!(2)), "#3"] });
    let logs = [
        json!({ "mutations": [pos(5, 2, wrong.clone())] }),
        // A later refusal does not hide it.
        json!({ "mutations": [pos(5, 2, wrong), pos(5, 2, json!(true))] }),
        json!({ "mutations": [], "newEntities": [created] }),
    ];
    for log in &logs {
        for merge in [false, true] {
            let error = try_export("IFC4X3", &body, log, merge).expect_err("no STEP spelling").to_string();
            assert!(error.contains("Cannot write NaN as a STEP REAL"), "merge={merge} {log}: {error}");
        }
    }
}

#[test]
fn blank_text_clears_an_optional_measure_and_is_refused_in_a_required_one() {
    let body = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(2.),IFCLENGTHMEASURE(4.),#3);\n\
         #10=IFCCURVESTYLE('s',$,$,$,$);\n\
         #11=IFCFILLAREASTYLEHATCHING(#10,IFCPOSITIVELENGTHMEASURE(0.5),$,$,0.);\n\
         #12=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(7.),$,$,$,#3);\n"
    );
    let log = json!({
        "mutations": [
            pos(9, 2, json!("   ")),
            pos(9, 3, json!("")),
            pos(5, 4, json!("   ")),
            pos(11, 1, json!("")),
            pos(12, 0, json!(" ")),
            pos(100, 3, json!("  ")),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcCurveSegment",
                "attributes": [".CONTINUOUS.", "#8", "\t ", typed("IfcLengthMeasure", json!(2)), "#3"] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, &log, merge);
        assert!(entity_line(&text, 9).contains("IFCPARAMETERVALUE(2.),IFCLENGTHMEASURE(4.)"));
        assert!(entity_line(&text, 5).contains("IFCPARAMETERVALUE(0.25),$,#4);"));
        assert!(entity_line(&text, 11).contains("(#10,IFCPOSITIVELENGTHMEASURE(0.5),"));
        assert!(entity_line(&text, 12).contains("(IFCLENGTHMEASURE(7.),"));
        assert!(entity_line(&text, 100).contains("(.CONTINUOUS.,#8,$,IFCLENGTHMEASURE(2.),#3);"));
        assert_eq!(refused_warnings(&warnings).len(), 6, "merge={merge}: {warnings:#?}");
        for (id, attribute, value, select) in [
            (9, "SegmentStart", "   ", "IfcCurveMeasureSelect"),
            (9, "SegmentLength", "", "IfcCurveMeasureSelect"),
            (11, "StartOfNextHatchLine", "", "IfcHatchLineDistanceSelect"),
            (12, "DistanceAlong", " ", "IfcCurveMeasureSelect"),
            (100, "SegmentStart", "\t ", "IfcCurveMeasureSelect"),
            (100, "SegmentLength", "  ", "IfcCurveMeasureSelect"),
        ] {
            assert_refused(&warnings, id, attribute, &format!("{} is not a valid member of {select}", json!(value)));
        }
    }
}

#[test]
fn positional_edits_keep_the_last_writable_measure_and_an_explicit_clear() {
    let body = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);\n"
    );
    let mut edits = Vec::new();
    for id in [5, 100] {
        edits.extend([
            pos(id, 3, typed("IfcLengthMeasure", json!(4))),
            pos(id, 3, typed("IfcLabel", json!("wrong"))),
            pos(id, 3, json!(2)),
            pos(id, 4, Value::Null),
            pos(id, 4, json!([1, 2])),
            pos(id, 4, json!(true)),
        ]);
    }
    let created = json!([{ "expressId": 100, "type": "IfcFixedReferenceSweptAreaSolid",
        "attributes": ["#2", null, "#3", null, typed("IfcLengthMeasure", json!(3)), "#4"] }]);
    let log = json!({ "mutations": edits, "newEntities": created });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, &log, merge);
        for id in [5, 100] {
            assert!(entity_line(&text, id).ends_with("(#2,$,#3,IFCLENGTHMEASURE(4.),$,#4);"), "merge={merge}: {text}");
            assert_refused(&warnings, id, "StartParam", "\"2\" needs a member type for IfcCurveMeasureSelect");
            assert_refused(&warnings, id, "EndParam", "\".T.\" is not a valid member of IfcCurveMeasureSelect");
        }
        assert_eq!(refused_warnings(&warnings).len(), 4, "merge={merge}: {warnings:#?}");
    }
}

/// `edits` of one slot of source record #2 and created record #100, both `line` with its token at `@`.
fn check_chain(line: &str, new_type: &str, attributes: Value, edits: &dyn Fn(u32) -> Vec<Value>, expected: &str, refused: Option<(&str, &str)>) {
    let body = format!("#2={};\n", line.replace('@', "$"));
    let mutations: Vec<Value> = [2, 100].into_iter().flat_map(edits).collect();
    let log = json!({ "mutations": mutations, "newEntities": [{ "expressId": 100, "type": new_type, "attributes": attributes }] });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4", &body, &log, merge);
        for id in [2, 100] {
            assert_eq!(entity_line(&text, id), format!("#{id}={};", line.replace('@', expected)), "merge={merge}: {mutations:?}");
            if let Some((attribute, reason)) = refused {
                assert_refused(&warnings, id, attribute, reason);
            }
        }
        assert_eq!(refused_warnings(&warnings).len(), refused.map_or(0, |_| 2), "merge={merge}: {warnings:#?}");
    }
}

#[test]
fn a_kept_value_without_a_named_spelling_survives_refused_edits() {
    let property = |edits: &dyn Fn(u32) -> Vec<Value>, expected: &str, refused: Option<&str>| {
        let refused = refused.map(|reason| ("NominalValue", reason));
        check_chain("IFCPROPERTYSINGLEVALUE('p',$,@,$)", "IfcPropertySingleValue", json!(["p", null, null, null]), edits, expected, refused);
    };
    let real = json!({ "real": 3 });
    let bare = "\"4\" needs a member type for IfcValue";
    property(&|id| vec![pos(id, 2, real.clone()), pos(id, 2, json!(4))], "3.", Some(bare));
    property(&|id| vec![pos(id, 2, real.clone()), pos(id, 2, json!([1])), pos(id, 2, json!(4))], "3.", Some(bare));
    property(&|id| vec![pos(id, 2, json!("plain")), pos(id, 2, json!(4))], "'plain'", Some(bare));
    // A named refusal after a positional one, and the reverse.
    let high = "\".HIGH.\" is not a valid member of IfcValue";
    property(&|id| vec![pos(id, 2, real.clone()), pos(id, 2, json!(4)), named(id, "NominalValue", ".HIGH.")], "3.", Some(high));
    property(&|id| vec![pos(id, 2, real.clone()), named(id, "NominalValue", ".HIGH."), pos(id, 2, json!(4))], "3.", Some(bare));
    // A later writable value replaces both, in either spelling.
    let kept = |id| vec![pos(id, 2, real.clone()), pos(id, 2, json!(4))];
    let then = |id, last: Value| kept(id).into_iter().chain([last]).collect::<Vec<_>>();
    property(&|id| then(id, pos(id, 2, typed("IfcReal", json!(5)))), "IFCREAL(5.)", None);
    property(&|id| then(id, pos(id, 2, Value::Null)), "$", None);
    property(&|id| then(id, named(id, "NominalValue", "IFCLABEL('new')")), "IFCLABEL('new')", None);
}

#[test]
fn named_edits_keep_the_last_writable_member_of_a_select_with_text() {
    let width = |edits: &dyn Fn(u32) -> Vec<Value>, expected: &str, refused: Option<&str>| {
        let refused = refused.map(|reason| ("CurveWidth", reason));
        check_chain("IFCCURVESTYLE('s',$,@,$,$)", "IfcCurveStyle", json!(["s", null, null, null, null]), edits, expected, refused);
    };
    let set = |id, value: &str| named(id, "CurveWidth", value);
    let bare = "\"2\" needs a member type for IfcSizeSelect";
    width(&|id| vec![set(id, "IFCLENGTHMEASURE(4.)"), set(id, ".HIGH."), set(id, "2")], "IFCLENGTHMEASURE(4.)", Some(bare));
    width(&|id| vec![set(id, "IFCDESCRIPTIVEMEASURE('O''Brien')"), set(id, "2")], "IFCDESCRIPTIVEMEASURE('O''Brien')", Some(bare));
    width(&|id| vec![set(id, "thick"), set(id, "2")], "IFCDESCRIPTIVEMEASURE('thick')", Some(bare));
    width(&|id| vec![set(id, ""), set(id, "2")], "$", Some(bare));
    // Across the two spellings.
    let boolean = "\".T.\" is not a valid member of IfcSizeSelect";
    width(&|id| vec![set(id, "IFCLENGTHMEASURE(4.)"), set(id, "2"), pos(id, 2, json!(true))], "IFCLENGTHMEASURE(4.)", Some(boolean));
    width(&|id| vec![pos(id, 2, typed("IfcLengthMeasure", json!(4))), pos(id, 2, json!(true)), set(id, "2")], "IFCLENGTHMEASURE(4.)", Some(bare));
    width(&|id| vec![set(id, "IFCLENGTHMEASURE(4.)"), set(id, "2"), set(id, "IFCLENGTHMEASURE(5.)")], "IFCLENGTHMEASURE(5.)", None);
}

#[test]
fn an_undone_edit_is_not_the_value_a_refusal_keeps() {
    let mut undone = pos(5, 3, typed("IfcLengthMeasure", json!(5)));
    undone["undone"] = json!(true);
    let body = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);\n"
    );
    let log = json!({ "mutations": [
        pos(5, 3, typed("IfcLengthMeasure", json!(4))),
        pos(5, 3, typed("IfcLabel", json!("wrong"))),
        undone,
    ] });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, &log, merge);
        assert!(entity_line(&text, 5).contains("#3,IFCLENGTHMEASURE(4.),$,#4);"), "merge={merge}: {text}");
        assert_refused(&warnings, 5, "StartParam", "\"IfcLabel\" is not a valid member of IfcCurveMeasureSelect");
    }
}

#[test]
fn booleans_take_the_member_the_select_has_for_them() {
    let body = "\
#2=IFCCURVESTYLE('s',$,IFCPOSITIVELENGTHMEASURE(0.5),$,$);\n\
#5=IFCBOUNDARYNODECONDITION('bc',$,$,IFCBOOLEAN(.T.),$,$,$);\n\
#6=IFCPROPERTYSINGLEVALUE('test',$,$,$);\n\
#7=IFCPROPERTYSINGLEVALUE('typed',$,$,$);\n";
    let log = json!({
        "mutations": [
            pos(2, 2, json!(true)),
            pos(100, 2, json!(false)),
            pos(5, 1, json!(".T.")),
            pos(5, 2, json!(".F.")),
            pos(5, 3, json!(".U.")),
            pos(5, 4, json!(false)),
            pos(5, 5, typed("IfcBoolean", json!("false"))),
            pos(5, 6, typed("IfcBoolean", json!("maybe"))),
            pos(6, 2, json!(".U.")),
            pos(7, 2, typed("IfcLogical", json!("unknown"))),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcCurveStyle", "attributes": ["new", null, null, null, null] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4", body, &log, merge);
        assert_eq!(entity_line(&text, 2), "#2=IFCCURVESTYLE('s',$,IFCPOSITIVELENGTHMEASURE(0.5),$,$);");
        assert_eq!(entity_line(&text, 100), "#100=IFCCURVESTYLE('new',$,$,$,$);");
        assert_eq!(
            entity_line(&text, 5),
            "#5=IFCBOUNDARYNODECONDITION('bc',IFCBOOLEAN(.T.),IFCBOOLEAN(.F.),IFCBOOLEAN(.T.),IFCBOOLEAN(.F.),IFCBOOLEAN(.F.),$);"
        );
        assert_eq!(entity_line(&text, 6), "#6=IFCPROPERTYSINGLEVALUE('test',$,IFCLOGICAL(.U.),$);");
        assert_eq!(entity_line(&text, 7), "#7=IFCPROPERTYSINGLEVALUE('typed',$,IFCLOGICAL(.U.),$);");
        assert_eq!(refused_warnings(&warnings).len(), 4, "merge={merge}: {warnings:#?}");
        assert_refused(&warnings, 2, "CurveWidth", "\".T.\" is not a valid member of IfcSizeSelect");
        assert_refused(&warnings, 100, "CurveWidth", "\".F.\" is not a valid member of IfcSizeSelect");
        let stiffness = |shown: &str, select: &str| format!("\"{shown}\" is not a valid member of {select}");
        assert_refused(&warnings, 5, "TranslationalStiffnessZ", &stiffness(".U.", "IfcTranslationalStiffnessSelect"));
        assert_refused(&warnings, 5, "RotationalStiffnessZ", &stiffness("maybe", "IfcRotationalStiffnessSelect"));
    }
}

/// The TypeScript writer keeps a bare boolean in this one initial slot, and refuses it as an edit.
#[test]
fn ifc2x3_applied_value_keeps_an_initial_boolean() {
    let log = json!({
        "mutations": [pos(2, 2, json!(true))],
        "newEntities": [
            { "expressId": 100, "type": "IfcAppliedValue", "attributes": ["v", null, true, null, null, null] },
            { "expressId": 101, "type": "IfcCostValue", "attributes": ["v", null, true, null, null, null, "c", null] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC2X3", "#2=IFCAPPLIEDVALUE('s',$,IFCRATIOMEASURE(0.5),$,$,$);\n", &log, merge);
        assert_eq!(entity_line(&text, 2), "#2=IFCAPPLIEDVALUE('s',$,IFCRATIOMEASURE(0.5),$,$,$);");
        assert_eq!(entity_line(&text, 100), "#100=IFCAPPLIEDVALUE('v',$,.T.,$,$,$);");
        assert_eq!(entity_line(&text, 101), "#101=IFCCOSTVALUE('v',$,$,$,$,$,'c',$);");
        assert_eq!(refused_warnings(&warnings).len(), 2, "merge={merge}: {warnings:#?}");
        for id in [2, 101] {
            assert_refused(&warnings, id, "AppliedValue", "\".T.\" is not a valid member of IfcAppliedValueSelect");
        }
    }
}
