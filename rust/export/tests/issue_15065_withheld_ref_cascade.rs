// SPDX-License-Identifier: MPL-2.0
//! A record withheld by the export counts as missing for every record that
//! names it, across multiple steps, created records, cycles, schema
//! conversions, and merged exports (#15065).

use std::collections::BTreeSet;

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog,
    StepOptions,
};
use serde_json::{json, Value};

const BASE_DATA: &str = "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n\
#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#5=IFCSPACE('0OSuGGYUFyIf0LtE29OSu5',$,'Space',$,$,$,$,$,.ELEMENT.,$,$);\n\
#6=IFCRELSPACEBOUNDARY('0OSuGGYUFyIf0LtE29OSu6',$,$,$,#5,$,$,.VIRTUAL.,.NOTDEFINED.);\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n\
#10=IFCCARTESIANPOINT((0.,0.,0.));\n\
#11=IFCCARTESIANPOINT((1.,0.,0.));\n\
#12=IFCSTYLEDITEM(#10,(#13),$);\n\
#13=IFCSURFACESTYLE('S',.BOTH.,(#14));\n\
#14=IFCSURFACESTYLESHADING(#15,$);\n\
#15=IFCCOLOURRGB($,1.,0.,0.);\n\
#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12,#11),$);\n";

fn step_file(schema: &str, data: &str) -> String {
    format!(
        "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('{schema}'));\n\
ENDSEC;\n\
DATA;\n\
{data}\
ENDSEC;\n\
END-ISO-10303-21;\n"
    )
}

fn make_log(mutations: Value, new_entities: Value) -> MutationLog {
    serde_json::from_value(json!({ "mutations": mutations, "newEntities": new_entities }))
        .expect("log parses")
}

fn delete_entity(id: u32) -> Value {
    json!([{ "id": "m1", "timestamp": 0, "modelId": "m", "type": "DELETE_ENTITY", "entityId": id }])
}

/// Every `#N` reference in the DATA section that has no `#N=` definition.
fn dangling_refs(text: &str) -> Vec<String> {
    let body = text.find("DATA;").map_or(text, |i| &text[i..]);
    let lines: Vec<&str> = body.lines().filter(|l| l.starts_with('#')).collect();
    let defined: BTreeSet<&str> = lines.iter().filter_map(|l| l.split('=').next()).collect();
    let mut found = Vec::new();
    for line in &lines {
        let Some(eq) = line.find('=') else { continue };
        let bytes = line.as_bytes();
        let mut i = eq + 1;
        let mut in_string = false;
        while i < bytes.len() {
            if bytes[i] == b'\'' {
                if in_string && bytes.get(i + 1) == Some(&b'\'') {
                    i += 2;
                    continue;
                }
                in_string = !in_string;
                i += 1;
                continue;
            }
            if in_string {
                i += 1;
                continue;
            }
            if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                if let Some(end) = line[i + 2..].find("*/") {
                    i = i + 2 + end + 2;
                } else {
                    break;
                }
                continue;
            }
            if bytes[i] == b'#' {
                let mut j = i + 1;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                if j > i + 1 {
                    let r = &line[i..j];
                    if !defined.contains(r) {
                        found.push(format!("{r} in {line}"));
                    }
                    i = j;
                    continue;
                }
            }
            i += 1;
        }
    }
    found
}

const PAIRS: [(&str, &str); 6] = [
    ("IFC4", "IFC4"),
    ("IFC4", "IFC2X3"),
    ("IFC4X3", "IFC4"),
    ("IFC4X3", "IFC2X3"),
    ("IFC2X3", "IFC4"),
    ("IFC2X3", "IFC4X3"),
];

#[test]
fn source_layer_drops_withheld_source_style_across_schemas_15065() {
    for (from, to) in PAIRS {
        let file = step_file(from, BASE_DATA);
        let opts = StepOptions { schema: Some(to.into()), ..Default::default() };
        let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), json!([])))
            .expect("export succeeds");

        assert!(dangling_refs(&out).is_empty(), "{from}>{to}: {:?}\n{out}", dangling_refs(&out));
        assert!(!out.contains("#12="), "{from}>{to}: {out}");
        assert!(
            out.contains("#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#11),$);"),
            "{from}>{to}: {out}"
        );
        assert!(
            stats.warnings.iter().any(|w| w.contains("Entity #12 (IfcStyledItem) was withheld")),
            "{from}>{to}: {:?}",
            stats.warnings
        );
    }
}

#[test]
fn created_layers_drop_or_withhold_when_style_is_withheld_15065() {
    let entities = json!([
        { "expressId": 60, "type": "IfcStyledItem", "attributes": ["#10", ["#13"], null] },
        { "expressId": 61, "type": "IfcPresentationLayerAssignment", "attributes": ["New", null, ["#60", "#11"], null] },
        { "expressId": 62, "type": "IfcPresentationLayerAssignment", "attributes": ["OnlyWithheld", null, ["#60"], null] },
        { "expressId": 63, "type": "IfcPresentationLayerAssignment", "attributes": ["FromSourceStyle", null, ["#12", "#11"], null] },
    ]);
    for (from, to) in [("IFC4", "IFC4"), ("IFC4", "IFC2X3"), ("IFC4X3", "IFC4"), ("IFC4X3", "IFC2X3")] {
        let file = step_file(from, BASE_DATA);
        let opts = StepOptions { schema: Some(to.into()), ..Default::default() };
        let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), entities.clone()))
            .expect("export succeeds");

        assert!(dangling_refs(&out).is_empty(), "{from}>{to}: {:?}\n{out}", dangling_refs(&out));
        assert!(!out.contains("#60="), "{from}>{to}: {out}");
        assert!(!out.contains("#62="), "{from}>{to}: {out}");
        assert!(out.contains("#61=IFCPRESENTATIONLAYERASSIGNMENT('New',$,(#11),$);"), "{from}>{to}: {out}");
        assert!(out.contains("#63=IFCPRESENTATIONLAYERASSIGNMENT('FromSourceStyle',$,(#11),$);"), "{from}>{to}: {out}");
        assert!(stats.warnings.iter().any(|w| w.contains("Entity #60 (IfcStyledItem) was withheld")), "{:?}", stats.warnings);
        assert!(stats.warnings.iter().any(|w| w.contains("Entity #62 (IfcPresentationLayerAssignment) was withheld")), "{:?}", stats.warnings);
        assert_eq!(stats.new_entities, 2, "{from}>{to}: only kept created layers count");
    }
}

#[test]
fn multistep_reverse_order_chain_cascades_through_non_style_records_15065() {
    let data = "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n\
#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,#25,$,$);\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#19));\n\
#19=IFCSTYLEDREPRESENTATION(#2,'Style','Style',(#12));\n\
#17=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS17',$,$,$,(#16),#18);\n\
#18=IFCDOCUMENTREFERENCE($,$,'Doc',$,$);\n\
#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12),$);\n\
#12=IFCSTYLEDITEM(#10,(#13),$);\n\
#13=IFCSURFACESTYLE('S',.BOTH.,(#14));\n\
#14=IFCSURFACESTYLESHADING(#15,$);\n\
#15=IFCCOLOURRGB($,1.,0.,0.);\n\
#10=IFCCARTESIANPOINT((0.,0.,0.));\n";

    for (from, to) in [("IFC4", "IFC4"), ("IFC4", "IFC2X3")] {
        let file = step_file(from, data);
        let opts = StepOptions { schema: Some(to.into()), ..Default::default() };
        let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), json!([])))
            .expect("export succeeds");

        assert!(dangling_refs(&out).is_empty(), "{from}>{to}: {:?}\n{out}", dangling_refs(&out));
        for id in [10, 12, 16, 17, 19, 25] {
            assert!(!out.contains(&format!("#{id}=")), "{from}>{to}: #{id} must be withheld\n{out}");
        }
        assert!(out.contains("#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',"), "{out}");
        assert!(!out.contains("#25"), "{out}");
        for expected in [
            "Entity #12 (IfcStyledItem) was withheld",
            "Entity #16 (IfcPresentationLayerAssignment) was withheld",
            "Relationship #17 (IfcRelAssociatesDocument) was withheld",
            "Entity #19 (IfcStyledRepresentation) was withheld",
            "Entity #25 (IfcProductDefinitionShape) was withheld",
        ] {
            assert!(
                stats.warnings.iter().any(|w| w.contains(expected)),
                "{from}>{to}: missing {expected} in {:?}",
                stats.warnings
            );
        }
        if to == "IFC2X3" {
            // Only surviving rooted records (#1, #8) lack OwnerHistory — cascade-withheld #17 must not be counted.
            assert_eq!(stats.step.owner_history_unfilled, 2, "{:?}", stats.warnings);
        }
    }
}

#[test]
fn cycles_terminate_and_leave_no_dangling_refs_15065() {
    let data = format!(
        "{BASE_DATA}\
#18=IFCDOCUMENTREFERENCE($,$,'Doc',$,$);\n\
#20=IFCPRESENTATIONLAYERASSIGNMENT('LiveA',$,(#21,#11),$);\n\
#21=IFCPRESENTATIONLAYERASSIGNMENT('LiveB',$,(#20,#11),$);\n\
#22=IFCPRESENTATIONLAYERASSIGNMENT('HitA',$,(#12,#23),$);\n\
#23=IFCPRESENTATIONLAYERASSIGNMENT('HitB',$,(#22),$);\n\
#30=IFCSTYLEDITEM(#10,(#31),$);\n\
#31=IFCSTYLEDITEM(#30,(#32),$);\n\
#32=IFCPRESENTATIONLAYERASSIGNMENT('Loop',$,(#31),$);\n\
#40=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS40',$,$,$,(#41),#10);\n\
#41=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS41',$,$,$,(#40),#18);\n"
    );
    let file = step_file("IFC4", &data);
    let opts = StepOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), json!([])))
        .expect("export succeeds");

    assert!(dangling_refs(&out).is_empty(), "{:?}\n{out}", dangling_refs(&out));
    assert!(out.contains("#20=IFCPRESENTATIONLAYERASSIGNMENT('LiveA',$,(#21,#11),$);"), "{out}");
    assert!(out.contains("#21=IFCPRESENTATIONLAYERASSIGNMENT('LiveB',$,(#20,#11),$);"), "{out}");
    assert!(out.contains("#22=IFCPRESENTATIONLAYERASSIGNMENT('HitA',$,(#23),$);"), "{out}");
    assert!(out.contains("#23=IFCPRESENTATIONLAYERASSIGNMENT('HitB',$,(#22),$);"), "{out}");
    for id in [30, 31, 32, 40, 41] {
        assert!(!out.contains(&format!("#{id}=")), "#{id} must be withheld\n{out}");
    }
    assert_eq!(stats.warnings.iter().filter(|w| w.contains("#31 (")).count(), 1);
    assert_eq!(stats.warnings.iter().filter(|w| w.contains("#32 (")).count(), 1);
    assert_eq!(stats.warnings.iter().filter(|w| w.contains("#41 (")).count(), 1);
}

#[test]
fn upgrade_cascades_past_withheld_boundary_relationship_15065() {
    let entities = json!([
        { "expressId": 60, "type": "IfcRelAssociatesDocument", "attributes": ["0OSuGGYUFyIf0LtE29OS60", null, null, null, ["#6"], "#61"] },
        { "expressId": 61, "type": "IfcDocumentReference", "attributes": [null, null, "Doc", null, null] },
        { "expressId": 62, "type": "IfcRelAssociatesDocument", "attributes": ["0OSuGGYUFyIf0LtE29OS62", null, null, null, ["#60"], "#61"] },
    ]);
    for (from, to) in [("IFC2X3", "IFC4"), ("IFC2X3", "IFC4X3")] {
        let file = step_file(from, BASE_DATA);
        let opts = StepOptions { schema: Some(to.into()), ..Default::default() };
        let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(json!([]), entities.clone()))
            .expect("export succeeds");

        assert!(dangling_refs(&out).is_empty(), "{from}>{to}: {:?}\n{out}", dangling_refs(&out));
        assert!(!out.contains("#60="), "{from}>{to}: {out}");
        assert!(!out.contains("#62="), "{from}>{to}: {out}");
        assert!(stats.warnings.iter().any(|w| w.contains("Relationship #60 (IfcRelAssociatesDocument) was withheld")));
        assert!(stats.warnings.iter().any(|w| w.contains("Relationship #62 (IfcRelAssociatesDocument) was withheld")));
    }
}

#[test]
fn merge_cascades_withheld_styles_and_forwards_warnings_15065() {
    let first = step_file("IFC4", BASE_DATA);
    let second = step_file("IFC4", &BASE_DATA.replace("0OSu", "1OSu"));
    let entities = json!([
        { "expressId": 60, "type": "IfcStyledItem", "attributes": ["#10", ["#13"], null] },
        { "expressId": 61, "type": "IfcPresentationLayerAssignment", "attributes": ["New", null, ["#60", "#11"], null] },
        { "expressId": 62, "type": "IfcPresentationLayerAssignment", "attributes": ["OnlyWithheld", null, ["#60"], null] },
    ]);
    let log = make_log(delete_entity(10), entities);
    for schema in ["IFC4", "IFC2X3"] {
        let models = [
            MergedModel { content: first.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: second.as_bytes(), id: "b".into(), included: None },
        ];
        let opts = MergedOptions { schema: Some(schema.into()), ..Default::default() };
        let (out, stats) =
            export_merged_models_with_logs(&models, &[None, Some(&log)], &opts).expect("merge succeeds");

        assert!(dangling_refs(&out).is_empty(), "{schema}: {:?}\n{out}", dangling_refs(&out));
        assert!(!out.contains("'OnlyWithheld'"), "{schema}: {out}");
        assert!(out.contains("'New'"), "{schema}: {out}");
        for expected in [
            "Model \"b\": Entity #12 (IfcStyledItem) was withheld",
            "Model \"b\": Entity #60 (IfcStyledItem) was withheld",
            "Model \"b\": Entity #62 (IfcPresentationLayerAssignment) was withheld",
        ] {
            assert!(
                stats.warnings.iter().any(|w| w.contains(expected)),
                "{schema}: missing {expected} in {:?}",
                stats.warnings
            );
        }
    }
}

#[test]
fn deep_reverse_chain_in_large_model_scales_linearly_15065() {
    let mut data = BASE_DATA.to_string();
    let chain_len = 400u32;
    let chain_base = 2000u32;
    for i in 0..chain_len {
        let id = chain_base + i;
        let target = if i == chain_len - 1 { 12 } else { id + 1 };
        data.push_str(&format!("#{id}=IFCPRESENTATIONLAYERASSIGNMENT('C{i}',$,(#{target}),$);\n"));
    }
    for i in 0..1500u32 {
        data.push_str(&format!("#{}=IFCCARTESIANPOINT(({i}.,0.,0.));\n", 5000 + i));
    }
    let file = step_file("IFC4", &data);
    let opts = StepOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), json!([])))
        .expect("export succeeds");

    assert!(dangling_refs(&out).is_empty(), "{:?}", dangling_refs(&out));
    assert!(!out.contains(&format!("#{chain_base}=")));
    assert!(!out.contains(&format!("#{}=", chain_base + chain_len - 1)));
    assert!(out.contains("#5000=IFCCARTESIANPOINT((0.,0.,0.));"));
    assert!(out.contains("#6499=IFCCARTESIANPOINT((1499.,0.,0.));"));
    assert_eq!(
        stats.warnings.iter().filter(|w| w.contains("was withheld from the export")).count(),
        chain_len as usize + 1
    );
}

#[test]
fn ifc2x3_narrows_select_typed_aggregate_and_withholds_when_empty_15065() {
    let data = format!(
        "{BASE_DATA}\
#21=IFCGEOMETRICSET((#12,#11));\n\
#22=IFCGEOMETRICSET((#12));\n"
    );
    let file = step_file("IFC2X3", &data);
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), json!([])))
        .expect("export succeeds");

    assert!(dangling_refs(&out).is_empty(), "{:?}\n{out}", dangling_refs(&out));
    assert!(out.contains("#21=IFCGEOMETRICSET((#11));"), "{out}");
    assert!(!out.contains("#22="), "{out}");
    assert!(
        stats.warnings.iter().any(|w| w.contains("Entity #22 (IfcGeometricSet) was withheld")),
        "{:?}",
        stats.warnings
    );
}

#[test]
fn cascades_unedited_retype_withheld_type_assignment_without_deletions_15065() {
    let data = "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n\
#9=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSu9',$,'WT',$,$,$,$,$,$,.STANDARD.);\n\
#18=IFCDOCUMENTREFERENCE($,$,'Doc',$,$);\n\
#20=IFCRELDEFINESBYTYPE('0OSuGGYUFyIf0LtE29OS20',$,$,$,(#8),#9);\n\
#22=IFCRELASSOCIATESDOCUMENT('0OSuGGYUFyIf0LtE29OS22',$,$,$,(#20),#18);\n";
    let file = step_file("IFC4", data);
    let log = make_log(
        json!([{ "id": "m1", "timestamp": 0, "modelId": "m", "type": "UPDATE_ENTITY_TYPE", "entityId": 8, "entityType": "IfcSlab" }]),
        json!([]),
    );
    let opts = StepOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &log).expect("export succeeds");

    assert!(dangling_refs(&out).is_empty(), "{:?}\n{out}", dangling_refs(&out));
    assert!(!out.contains("#20="), "{out}");
    assert!(!out.contains("#22="), "{out}");
    assert!(
        stats.warnings.iter().any(|w| w.contains("Relationship #22 (IfcRelAssociatesDocument) was withheld")),
        "{:?}",
        stats.warnings
    );
}

#[test]
fn drops_rounded_warnings_for_cascade_withheld_record_without_conversion_15065() {
    let file = step_file("IFC4", BASE_DATA);
    let entities = json!([
        { "expressId": 65, "type": "IfcIndexedTriangleTextureMap", "attributes": [["#13"], "#12", "#11", [[2.5, 1, 2]]] }
    ]);
    let opts = StepOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, stats) = export_step_with_log(file.as_bytes(), &opts, &make_log(delete_entity(10), entities))
        .expect("export succeeds");

    assert!(dangling_refs(&out).is_empty(), "{:?}\n{out}", dangling_refs(&out));
    assert!(!out.contains("#65="), "{out}");
    assert!(
        stats.warnings.iter().any(|w| w.contains("Entity #65 (IfcIndexedTriangleTextureMap) was withheld")),
        "{:?}",
        stats.warnings
    );
    assert!(
        !stats.warnings.iter().any(|w| w.contains("was written as")),
        "{:?}",
        stats.warnings
    );
}
