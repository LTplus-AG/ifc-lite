// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rust STEP log parity with TypeScript #15529 (`select-qualification.ts`):
//! positional edits and created-entity slots targeting SELECT attributes (#14996).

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

fn export(schema: &str, body: &str, log_json: Value, merge: bool) -> (String, Vec<String>) {
    let file = doc(schema, body);
    let log: MutationLog = serde_json::from_value(log_json).expect("log parses");
    if merge {
        let models = [MergedModel { content: file.as_bytes(), id: "m0".into(), included: None }];
        let opts = MergedOptions { schema: Some(schema.to_string()), ..MergedOptions::default() };
        let (text, stats) =
            export_merged_models_with_logs(&models, &[Some(&log)], &opts).expect("merged export");
        (text, stats.warnings)
    } else {
        let opts = StepOptions { schema: Some(schema.to_string()), ..StepOptions::default() };
        let (text, stats) = export_step_with_log(file.as_bytes(), &opts, &log).expect("step export");
        (text, stats.warnings)
    }
}

fn pos(id: &str, entity_id: u32, slot: usize, value: Value) -> Value {
    json!({
        "id": id,
        "type": "UPDATE_POSITIONAL_ATTRIBUTE",
        "timestamp": 0,
        "modelId": "m",
        "entityId": entity_id,
        "attributeName": format!("@{slot}"),
        "oldValue": null,
        "newValue": value,
    })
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

#[test]
fn retains_previous_members_and_omits_refused_initial_slots() {
    let body = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(0.5),IFCLENGTHMEASURE(2.),#3);\n"
    );
    let log = json!({
        "mutations": [
            pos("m1", 5, 3, json!(0.5)),
            pos("m2", 5, 4, json!(1)),
            pos("m3", 9, 2, json!("0.5")),
            pos("m4", 9, 3, json!({ "typed": { "type": "IfcParameterValue", "value": 0.75 } })),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcCurveSegment", "attributes": [".CONTINUOUS.", "#8", 0.5, 1, "#3"] },
            { "expressId": 101, "type": "IfcFixedReferenceSweptAreaSolid", "attributes": ["#2", null, "#3", "0.5", { "typed": { "type": "IfcLengthMeasure", "value": 4 } }, "#4"] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, log.clone(), merge);
        assert!(entity_line(&text, 5).contains("IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.)"));
        assert!(entity_line(&text, 9).contains("IFCPARAMETERVALUE(0.5),IFCPARAMETERVALUE(0.75)"));
        assert!(entity_line(&text, 100).contains("(.CONTINUOUS.,#8,$,$,#3);"));
        assert!(entity_line(&text, 101).contains("(#2,$,#3,$,IFCLENGTHMEASURE(4.),#4);"));

        let refused = refused_warnings(&warnings);
        assert_eq!(refused.len(), 6, "merge={merge}: {refused:?}");
        for suffix in [
            "entity #5: attribute StartParam not written - \"0.5\" needs a member type for IfcCurveMeasureSelect",
            "entity #5: attribute EndParam not written - \"1\" needs a member type for IfcCurveMeasureSelect",
            "entity #9: attribute SegmentStart not written - \"0.5\" needs a member type for IfcCurveMeasureSelect",
            "entity #100: attribute SegmentStart not written - \"0.5\" needs a member type for IfcCurveMeasureSelect",
            "entity #100: attribute SegmentLength not written - \"1\" needs a member type for IfcCurveMeasureSelect",
            "entity #101: attribute StartParam not written - \"0.5\" needs a member type for IfcCurveMeasureSelect",
        ] {
            assert!(refused.iter().any(|w| w.ends_with(suffix)), "merge={merge} missing: {suffix}");
        }
    }
}

#[test]
fn refuses_references_in_value_only_select_while_allowing_entity_bearing_select() {
    let body = format!(
        "{GEOMETRY}\
         #10=IFCCOLOURRGB($,1.,0.,0.);\n\
         #11=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);\n\
         #12=IFCSURFACESTYLERENDERING(#10,$,$,$,$,$,$,$,.NOTDEFINED.);\n"
    );
    let log = json!({
        "mutations": [
            pos("m1", 11, 3, json!("#4")),
            pos("m2", 12, 2, json!("#10")),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcFixedReferenceSweptAreaSolid", "attributes": ["#2", null, "#3", "#4", null, "#4"] },
            { "expressId": 101, "type": "IfcSurfaceStyleRendering", "attributes": ["#10", null, "#10", null, null, null, null, null, ".NOTDEFINED."] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, log.clone(), merge);
        assert!(entity_line(&text, 11).contains("IFCPARAMETERVALUE(0.25),$,#4);"));
        assert!(entity_line(&text, 100).contains("(#2,$,#3,$,$,#4);"));
        assert!(entity_line(&text, 12).starts_with("#12=IFCSURFACESTYLERENDERING(#10,$,#10,"));
        assert!(entity_line(&text, 101).starts_with("#101=IFCSURFACESTYLERENDERING(#10,$,#10,"));

        let refused = refused_warnings(&warnings);
        assert_eq!(refused.len(), 2, "merge={merge}: {refused:?}");
        for id in [11, 100] {
            let suffix = format!(
                "entity #{id}: attribute StartParam not written - \"#4\" is not a valid member of IfcCurveMeasureSelect"
            );
            assert!(refused.iter().any(|w| w.ends_with(&suffix)), "merge={merge} missing: {suffix}");
        }
    }
}

#[test]
fn refuses_text_in_measure_only_select_but_qualifies_descriptive_text() {
    let body = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);\n\
         #9=IFCCURVESTYLE($,$,$,$,$);\n"
    );
    let log = json!({
        "mutations": [
            pos("m1", 5, 3, json!("high")),
            pos("m2", 9, 2, json!("thick")),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcCurveSegment", "attributes": [".CONTINUOUS.", "#8", "high", { "typed": { "type": "IfcLengthMeasure", "value": 2 } }, "#3"] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, log.clone(), merge);
        assert!(entity_line(&text, 5).contains("IFCPARAMETERVALUE(0.25),$,#4);"));
        assert!(entity_line(&text, 9).contains("IFCDESCRIPTIVEMEASURE('thick')"));
        assert!(entity_line(&text, 100).contains("(.CONTINUOUS.,#8,$,IFCLENGTHMEASURE(2.),#3);"));

        let refused = refused_warnings(&warnings);
        assert_eq!(refused.len(), 2, "merge={merge}: {refused:?}");
        for (id, attr) in [(5, "StartParam"), (100, "SegmentStart")] {
            let suffix = format!(
                "entity #{id}: attribute {attr} not written - \"high\" is not a valid member of IfcCurveMeasureSelect"
            );
            assert!(refused.iter().any(|w| w.ends_with(&suffix)), "merge={merge} missing: {suffix}");
        }
    }
}

#[test]
fn keeps_explicit_real_markers_in_ifc_value_while_rejecting_bare_numbers() {
    let body = "\
#2=IFCPROPERTYSINGLEVALUE('Edited',$,IFCLENGTHMEASURE(12.5),$);\n\
#3=IFCPROPERTYSINGLEVALUE('Bare',$,IFCLENGTHMEASURE(7.),$);\n";
    let log = json!({
        "mutations": [
            pos("m1", 2, 2, json!({ "real": 3 })),
            pos("m2", 3, 2, json!(3)),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcPropertySingleValue", "attributes": ["Created", null, { "real": 3 }, null] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4", body, log.clone(), merge);
        assert_eq!(entity_line(&text, 2), "#2=IFCPROPERTYSINGLEVALUE('Edited',$,3.,$);");
        assert_eq!(entity_line(&text, 3), "#3=IFCPROPERTYSINGLEVALUE('Bare',$,IFCLENGTHMEASURE(7.),$);");
        assert_eq!(entity_line(&text, 100), "#100=IFCPROPERTYSINGLEVALUE('Created',$,3.,$);");

        let refused = refused_warnings(&warnings);
        assert_eq!(refused.len(), 1, "merge={merge}: {refused:?}");
        assert!(refused[0].ends_with(
            "entity #3: attribute NominalValue not written - \"3\" needs a member type for IfcValue"
        ));
    }
}

#[test]
fn checks_real_and_literal_markers_without_interpreting_quoted_text_as_syntax() {
    let body = format!(
        "{GEOMETRY}\
         #5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#3);\n\
         #9=IFCCURVESTYLE($,$,$,$,$);\n\
         #10=IFCCOLOURRGB($,1.,0.,0.);\n\
         #11=IFCSURFACESTYLERENDERING(#10,$,$,$,$,$,$,$,.NOTDEFINED.);\n"
    );
    let log = json!({
        "mutations": [
            pos("m1", 5, 2, json!({ "real": 2 })),
            pos("m2", 5, 3, json!({ "literal": "high" })),
            pos("m3", 9, 2, json!({ "literal": "#10" })),
            pos("m4", 11, 2, json!({ "real": 0.5 })),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcCurveSegment", "attributes": [".CONTINUOUS.", "#8", { "literal": "high" }, { "real": 2 }, "#3"] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", &body, log.clone(), merge);
        assert!(entity_line(&text, 5).contains("IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.)"));
        assert!(entity_line(&text, 100).contains("(.CONTINUOUS.,#8,$,$,#3);"));
        assert!(entity_line(&text, 9).contains("IFCDESCRIPTIVEMEASURE('#10')"));
        assert!(entity_line(&text, 11).contains("IFCNORMALISEDRATIOMEASURE(0.5)"));

        let refused = refused_warnings(&warnings);
        assert_eq!(refused.len(), 4, "merge={merge}: {refused:?}");
        let real = "\"2\" needs a member type for IfcCurveMeasureSelect";
        let lit = "\"high\" is not a valid member of IfcCurveMeasureSelect";
        for (id, attr, reason) in [
            (5, "SegmentStart", real),
            (5, "SegmentLength", lit),
            (100, "SegmentStart", lit),
            (100, "SegmentLength", real),
        ] {
            let suffix = format!("entity #{id}: attribute {attr} not written - {reason}");
            assert!(refused.iter().any(|w| w.ends_with(&suffix)), "merge={merge} missing: {suffix}");
        }
    }
}

#[test]
fn preserves_ifc4_real_text_references_and_changes_member_for_same_number() {
    let body_ifc4 = format!(
        "{GEOMETRY}\
         #5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);\n\
         #9=IFCCURVESTYLE($,$,$,$,$);\n\
         #10=IFCCOLOURRGB($,1.,0.,0.);\n\
         #11=IFCSURFACESTYLERENDERING(#10,$,$,$,$,$,$,$,.NOTDEFINED.);\n"
    );
    let log_ifc4 = json!({
        "mutations": [
            pos("m1", 5, 3, json!(2)),
            pos("m2", 5, 4, json!({ "real": 4 })),
            pos("m3", 9, 2, json!("thick")),
            pos("m4", 11, 2, json!(0.5)),
            pos("m5", 11, 6, json!("#10")),
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4", &body_ifc4, log_ifc4.clone(), merge);
        assert!(entity_line(&text, 5).contains("#3,2.,4.,#4);"));
        assert!(entity_line(&text, 9).contains("IFCDESCRIPTIVEMEASURE('thick')"));
        assert!(entity_line(&text, 11).contains("IFCNORMALISEDRATIOMEASURE(0.5),$,$,$,#10,$,.NOTDEFINED."));
        assert!(refused_warnings(&warnings).is_empty(), "merge={merge}: {warnings:?}");
    }

    let body_4x3 = "\
#3=IFCPOLYLINE((#6,#7));\n\
#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(2.),IFCLENGTHMEASURE(4.),#3);\n\
#6=IFCCARTESIANPOINT((0.,0.,0.));\n\
#7=IFCCARTESIANPOINT((0.,0.,5.));\n\
#8=IFCAXIS2PLACEMENT3D(#6,$,$);\n";
    let log_4x3 = json!({
        "mutations": [
            pos("m1", 5, 2, json!({ "typed": { "type": "IfcLengthMeasure", "value": 2 } })),
            pos("m2", 5, 3, json!({ "literal": "4" })),
            pos("m3", 100, 2, json!({ "typed": { "type": "IfcParameterValue", "value": 2 } })),
        ],
        "newEntities": [
            { "expressId": 100, "type": "IfcCurveSegment", "attributes": [
                ".CONTINUOUS.",
                "#8",
                { "typed": { "type": "IfcLengthMeasure", "value": 2 } },
                { "typed": { "type": "IfcParameterValue", "value": 4 } },
                "#3",
            ] },
        ],
    });
    for merge in [false, true] {
        let (text, warnings) = export("IFC4X3", body_4x3, log_4x3.clone(), merge);
        assert!(entity_line(&text, 5).contains("IFCLENGTHMEASURE(2.),IFCLENGTHMEASURE(4.)"));
        assert!(entity_line(&text, 100).contains("IFCPARAMETERVALUE(2.),IFCPARAMETERVALUE(4.)"));
        let refused = refused_warnings(&warnings);
        assert_eq!(refused.len(), 1, "merge={merge}: {refused:?}");
        assert!(refused[0].ends_with(
            "entity #5: attribute SegmentLength not written - \"4\" is not a valid member of IfcCurveMeasureSelect"
        ));
    }
}
