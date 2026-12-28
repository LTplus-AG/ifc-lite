// SPDX-License-Identifier: MPL-2.0
//! A number set by name in a SELECT of measures is either qualified with its
//! unambiguous member type or refused with a warning, keeping the old value
//! (#14985). Twin of `packages/export/src/select-measure-named-edit.test.ts`.

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog,
    StepOptions,
};
use serde_json::{json, Value};

fn doc(schema: &str, lines: &[&str]) -> String {
    let mut out = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n"
    );
    for line in lines {
        out.push_str(line);
        out.push('\n');
    }
    out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    out
}

fn run_export(
    schema: &str,
    lines: &[&str],
    edits: &[(u32, &str, &str)],
    new_entities: Value,
    merge: bool,
) -> (String, Vec<String>) {
    let mutations: Vec<Value> = edits
        .iter()
        .enumerate()
        .map(|(i, (id, name, val))| {
            json!({
                "id": format!("m{i}"),
                "timestamp": 0,
                "modelId": "m",
                "type": "UPDATE_ATTRIBUTE",
                "entityId": id,
                "attributeName": name,
                "newValue": val,
            })
        })
        .collect();
    let log: MutationLog =
        serde_json::from_value(json!({ "mutations": mutations, "newEntities": new_entities }))
            .unwrap();
    let content = doc(schema, lines);
    if merge {
        let models = [MergedModel { content: content.as_bytes(), id: "a".into(), included: None }];
        let options = MergedOptions { schema: Some(schema.into()), ..Default::default() };
        let (text, stats) = export_merged_models_with_logs(&models, &[Some(&log)], &options).unwrap();
        return (text, stats.warnings);
    }
    let options = StepOptions { schema: Some(schema.into()), ..Default::default() };
    let (text, stats) = export_step_with_log(content.as_bytes(), &options, &log).unwrap();
    (text, stats.warnings)
}

#[test]
fn ifc4x3_start_param_bare_number_refused_and_ifc4_kept_14985() {
    let lines = [
        "#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);",
        "#3=IFCPOLYLINE((#6,#7));",
        "#4=IFCDIRECTION((1.,0.,0.));",
        "#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);",
        "#6=IFCCARTESIANPOINT((0.,0.,0.));",
        "#7=IFCCARTESIANPOINT((0.,0.,5.));",
    ];
    let created = json!([
        {
            "expressId": 20,
            "type": "IfcFixedReferenceSweptAreaSolid",
            "attributes": ["#2", null, "#3", { "typed": { "type": "IfcLengthMeasure", "value": 0.5 } }, null, "#4"]
        }
    ]);
    for merge in [false, true] {
        // IFC4X3: StartParam is IfcCurveMeasureSelect -> bare number refused, keeping prior values.
        let (text, warnings) = run_export(
            "IFC4X3",
            &lines,
            &[(5, "StartParam", "1.5"), (20, "StartParam", "1.5")],
            created.clone(),
            merge,
        );
        assert!(text.contains("#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);"), "{text}");
        assert!(text.contains("#20=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCLENGTHMEASURE(0.5),$,#4);"), "{text}");
        let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
        assert_eq!(refused.len(), 2, "{warnings:?}");
        for id in [5, 20] {
            let expected = format!(
                "entity #{id}: attribute StartParam not written - \"1.5\" needs a member type for IfcCurveMeasureSelect"
            );
            assert!(refused.iter().any(|w| w.ends_with(&expected)), "{expected} not in {warnings:?}");
        }

        // IFC4: StartParam is plain IfcParameterValue -> bare REAL written.
        let (text4, warnings4) = run_export(
            "IFC4",
            &lines,
            &[(5, "StartParam", "1.5"), (5, "EndParam", "2")],
            json!([]),
            merge,
        );
        assert!(text4.contains("#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,1.5,2.,#4);"), "{text4}");
        assert!(warnings4.iter().all(|w| !w.contains("not written")), "{warnings4:?}");
    }
}

#[test]
fn explicit_qualified_and_unambiguous_select_measures_14985() {
    let lines4x3 = [
        "#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);",
        "#3=IFCPOLYLINE((#6,#7));",
        "#4=IFCDIRECTION((1.,0.,0.));",
        "#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.5),IFCLENGTHMEASURE(1.),#4);",
        "#6=IFCCARTESIANPOINT((0.,0.,0.));",
        "#7=IFCCARTESIANPOINT((0.,0.,5.));",
        "#8=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.5),$,#4);",
        "#9=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);",
    ];
    let (text, warnings) = run_export(
        "IFC4X3",
        &lines4x3,
        &[
            (5, "StartParam", "IFCPARAMETERVALUE(1.5)"),
            (5, "EndParam", "IFCLENGTHMEASURE(3)"),
            (8, "StartParam", "$"),
            (9, "StartParam", "IFCAREAMEASURE(1.5)"),
        ],
        json!([]),
        false,
    );
    assert!(text.contains("#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(1.5),IFCLENGTHMEASURE(3.),#4);"), "{text}");
    assert!(text.contains("#8=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);"), "{text}");
    assert!(text.contains("#9=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);"), "{text}");
    let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
    assert_eq!(refused.len(), 1, "{warnings:?}");
    assert!(refused[0].ends_with("entity #9: attribute StartParam not written - \"IFCAREAMEASURE(1.5)\" is not a valid member of IfcCurveMeasureSelect"));

    let lines4 = [
        "#2=IFCCOLOURRGB($,1.,0.,0.);",
        "#3=IFCSURFACESTYLERENDERING(#2,$,$,$,$,$,$,$,.NOTDEFINED.);",
        "#4=IFCCURVESTYLE('s',$,$,$,$);",
        "#5=IFCBOUNDARYNODECONDITION('bc',$,$,$,$,$,$);",
        "#6=IFCLAGTIME('lag',$,$,$,.WORKTIME.);",
        "#7=IFCCURVESTYLE($,$,$,$,$);",
        "#8=IFCFILLAREASTYLEHATCHING(#7,$,$,$,0.);",
    ];
    let (text4, warnings4) = run_export(
        "IFC4",
        &lines4,
        &[
            (3, "DiffuseColour", "0.5"),
            (3, "SpecularColour", "#0002"),
            (3, "SpecularHighlight", "2.5"),
            (4, "CurveWidth", "thick"),
            (5, "TranslationalStiffnessX", "2000"),
            (5, "TranslationalStiffnessY", "true"),
            (6, "LagValue", "0.25"),
            (8, "StartOfNextHatchLine", "0.5"),
        ],
        json!([]),
        false,
    );
    assert!(text4.contains("#3=IFCSURFACESTYLERENDERING(#2,$,IFCNORMALISEDRATIOMEASURE(0.5),$,$,$,#2,$,.NOTDEFINED.);"), "{text4}");
    assert!(text4.contains("#4=IFCCURVESTYLE('s',$,IFCDESCRIPTIVEMEASURE('thick'),$,$);"), "{text4}");
    assert!(text4.contains("#5=IFCBOUNDARYNODECONDITION('bc',IFCLINEARSTIFFNESSMEASURE(2000.),IFCBOOLEAN(.T.),$,$,$,$);"), "{text4}");
    assert!(text4.contains("#6=IFCLAGTIME('lag',$,$,IFCRATIOMEASURE(0.25),.WORKTIME.);"), "{text4}");
    assert!(text4.contains("#8=IFCFILLAREASTYLEHATCHING(#7,IFCPOSITIVELENGTHMEASURE(0.5),$,$,0.);"), "{text4}");
    let refused4: Vec<&String> = warnings4.iter().filter(|w| w.contains("not written")).collect();
    assert_eq!(refused4.len(), 1, "{warnings4:?}");
    assert!(refused4[0].ends_with("entity #3: attribute SpecularHighlight not written - \"2.5\" needs a member type for IfcSpecularHighlightSelect"));
}

#[test]
fn explicit_select_string_escapes_and_whitespace_before_paren_14985() {
    let lines = [
        "#2=IFCPROPERTYSINGLEVALUE('p1',$,IFCLABEL('keep'),$);",
        "#3=IFCPROPERTYSINGLEVALUE('p2',$,$,$);",
        "#4=IFCCURVESTYLE('s1',$,IFCLENGTHMEASURE(2.),$,$);",
        "#5=IFCCURVESTYLE('s2',$,$,$,$);",
        "#6=IFCCURVESTYLE('s3',$,$,$,$);",
        "#7=IFCCURVESTYLE('s4',$,$,$,$);",
    ];
    for merge in [false, true] {
        let (text, warnings) = run_export(
            "IFC4",
            &lines,
            &[
                (2, "NominalValue", r"IFCLABEL('x\S\')"),
                (3, "NominalValue", r"IFCLABEL('Para \S\' 5')"),
                (4, "CurveWidth", r"IFCDESCRIPTIVEMEASURE('\S\')"),
                (5, "CurveWidth", r"IFCDESCRIPTIVEMEASURE('5\S\'')"),
                (6, "CurveWidth", "IFCLENGTHMEASURE (1.5)"),
                (7, "CurveWidth", "thick (2mm)"),
            ],
            json!([]),
            merge,
        );
        assert!(text.contains("#2=IFCPROPERTYSINGLEVALUE('p1',$,IFCLABEL('keep'),$);"), "{text}");
        assert!(text.contains(r"#3=IFCPROPERTYSINGLEVALUE('p2',$,IFCLABEL('Para \S\' 5'),$);"), "{text}");
        assert!(text.contains("#4=IFCCURVESTYLE('s1',$,IFCLENGTHMEASURE(2.),$,$);"), "{text}");
        assert!(text.contains(r"#5=IFCCURVESTYLE('s2',$,IFCDESCRIPTIVEMEASURE('5\S\''),$,$);"), "{text}");
        assert!(text.contains("#6=IFCCURVESTYLE('s3',$,IFCLENGTHMEASURE(1.5),$,$);"), "{text}");
        assert!(text.contains("#7=IFCCURVESTYLE('s4',$,IFCDESCRIPTIVEMEASURE('thick (2mm)'),$,$);"), "{text}");
        let refused: Vec<&String> = warnings.iter().filter(|w| w.contains("not written")).collect();
        assert_eq!(refused.len(), 2, "{warnings:?}");
        assert!(refused.iter().any(|w| w.ends_with(
            r#"entity #2: attribute NominalValue not written - "IFCLABEL('x\\S\\')" is not a valid member of IfcValue"#
        )), "{warnings:?}");
        assert!(refused.iter().any(|w| w.ends_with(
            r#"entity #4: attribute CurveWidth not written - "IFCDESCRIPTIVEMEASURE('\\S\\')" is not a valid member of IfcSizeSelect"#
        )), "{warnings:?}");
    }
}
