// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15104: quantity edits on an `IfcTypeObject` reach the quantity sets it owns
//! through `HasPropertySets`, matching the TypeScript STEP exporter.

use std::io::ErrorKind;

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const HEADER_IFC4: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\nFILE_NAME('src.ifc','2024-05-01T10:00:00',('Author'),('Org'),'Tool 1.0','Tool','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const FOOTER: &str = "ENDSEC;\nEND-ISO-10303-21;\n";

fn ifc4(body: &str) -> String {
    format!("{HEADER_IFC4}{body}{FOOTER}")
}

fn export(source: &str, log_json: &str, opts: &StepOptions) -> (String, ifc_lite_export::LogExportStats) {
    let log = MutationLog::from_json(log_json).expect("log parses");
    export_step_with_log(source.as_bytes(), opts, &log).expect("export succeeds")
}

#[test]
fn noop_edit_on_type_owned_quantity_records_zero_modifications() {
    // A no-op must not normalize the whitespace in HasPropertySets (#15104).
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,( #20 ),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n",
    );
    let log = r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":4,"quantityType":0}]}"#;
    let (out, stats) = export(&source, log, &StepOptions::default());

    assert_eq!(stats.modified_entities, 0);
    assert_eq!(stats.new_entities, 0);
    assert!(out.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));"), "{out}");
    assert!(
        out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,( #20 ),$,$,$,.STANDARD.);"),
        "{out}"
    );
}

const CREATE_LENGTH_SET: &str = r#"{"type":"CREATE_QUANTITY","entityId":10,"psetName":"Q_New","newValue":[{"name":"Length","quantityType":0,"value":10,"unit":"mm"}]}"#;
const MILLIMETRES: &str = "#40=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n";

fn type_in_metre_project(extra: &str) -> String {
    ifc4(&format!(
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCPROJECT('0ProjectGlobalId000003',$,'Project',$,$,$,$,$,#2);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,$,$,$,$,.STANDARD.);\n\
{extra}"
    ))
}

#[test]
fn recreating_a_deleted_type_set_keeps_the_row_unit() {
    // #14918, #14673: the set made again after a deletion keeps the unit it names.
    let source = type_in_metre_project(MILLIMETRES);
    let delete = r#"{"type":"DELETE_QUANTITY_SET","entityId":10,"psetName":"Q_New"}"#;
    let log = format!(r#"{{"mutations":[{CREATE_LENGTH_SET},{delete},{CREATE_LENGTH_SET}]}}"#);
    let (out, stats) = export(&source, &log, &StepOptions::default());
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert_eq!(out.matches("=IFCQUANTITYLENGTH('Length',$,#40,10.,$);").count(), 1, "{out}");
}

#[test]
fn a_changed_type_owned_quantity_keeps_the_unit_of_the_file() {
    // The project uses metres. The type states its length in a foot of 0.3 m,
    // which no standard unit matches, so only record #42 can carry it.
    let source = type_in_metre_project(
        "#40=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#41=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3),#1);\n\
#42=IFCCONVERSIONBASEDUNIT(#40,.LENGTHUNIT.,'FOOT',#41);\n\
#21=IFCQUANTITYLENGTH('Length',$,#42,30.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n",
    )
    .replace("'Basic Wall',$,$,$,", "'Basic Wall',$,$,(#20),");
    for unit in ["", r#","unit":"ft","unitFromFile":true,"unitSiScale":0.3"#] {
        let log = format!(
            r#"{{"mutations":[{{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0{unit}}}]}}"#
        );
        let (out, stats) = export(&source, &log, &StepOptions::default());
        assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
        assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,#42,31.,$);"), "{unit}: {out}");
    }
}

#[test]
fn relationship_attached_type_quantity_edits_are_refused() {
    let related = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,$,$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Rel',$,$,(#21));\n\
#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),#20);\n",
    );
    let log_rel = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","newValue":9,"quantityType":0}]}"#,
    )
    .unwrap();
    let err = export_step_with_log(related.as_bytes(), &StepOptions::default(), &log_rel).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidInput);
    assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");

    let multi_set = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,$,$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Rel',$,$,(#21));\n\
#31=IFCQUANTITYVOLUME('Volume',$,$,3.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q_Other',$,$,(#31));\n\
#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#20,#30)));\n",
    );
    let err = export_step_with_log(multi_set.as_bytes(), &StepOptions::default(), &log_rel).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidInput);
    assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");
}

#[test]
fn relationship_attached_type_unit_edits_preserve_noop_identity() {
    let opts = StepOptions::default();
    for rel_line in [
        "#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),#20);\n",
        "#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#30,#20)));\n",
    ] {
        let src = ifc4(&format!(
            "#40=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,$,$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,#40,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Rel',$,$,(#21));\n\
#31=IFCQUANTITYVOLUME('Volume',$,$,3.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q_Other',$,$,(#31));\n\
{rel_line}"
        ));
        for refusal_json in [
            r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","oldValue":4,"newValue":4,"quantityType":0,"unitRemoved":true}]}"#,
            r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","oldValue":4,"newValue":4,"quantityType":0,"unit":"cm"}]}"#,
        ] {
            let log = MutationLog::from_json(refusal_json).unwrap();
            let err = export_step_with_log(src.as_bytes(), &opts, &log).unwrap_err();
            assert_eq!(err.kind(), ErrorKind::InvalidInput);
            assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");
        }
        let (out_noop, stats_noop) = export(
            &src,
            r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","oldValue":4,"newValue":4,"quantityType":0,"unit":"mm","unitFromFile":true}]}"#,
            &opts,
        );
        assert_eq!(stats_noop.modified_entities, 0, "{out_noop}");
        assert_eq!(stats_noop.new_entities, 0, "{out_noop}");
        assert!(out_noop.contains("#20=IFCELEMENTQUANTITY("), "{out_noop}");
    }
}

#[test]
fn recorded_unit_scales_are_checked_against_the_file() {
    let opts = StepOptions::default();
    // Cross-file unitSiScale mismatch (0.3 m custom foot vs 0.3048 m international foot) is refused; matching 0.3 m foot keeps #42.
    let foot_file = |factor: &str| {
        ifc4(&format!(
            "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#40=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#41=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({factor}),#1);\n\
#42=IFCCONVERSIONBASEDUNIT(#40,.LENGTHUNIT.,'FOOT',#41);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,#42,30.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n"
        ))
    };
    let log_odd = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitFromFile":true,"unitSiScale":0.3}]}"#,
    ).unwrap();
    let err_scale = export_step_with_log(foot_file("0.3048").as_bytes(), &opts, &log_odd).unwrap_err();
    assert_eq!(err_scale.kind(), ErrorKind::InvalidInput);
    assert!(err_scale.to_string().contains(r#"the recorded "ft" is 0.3 in SI units"#), "{err_scale}");

    // Invalid unitSiScale (0 or -1) is refused for both unitFromFile:true and repeated named units (never silently dropped to None).
    for invalid_log in [
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitFromFile":true,"unitSiScale":0}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitFromFile":true,"unitSiScale":-1}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitSiScale":0}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitSiScale":-1}]}"#,
    ] {
        let log = MutationLog::from_json(invalid_log).unwrap();
        let err = export_step_with_log(foot_file("0.3048").as_bytes(), &opts, &log).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidInput);
        assert!(err.to_string().contains("Cannot restore the unit of quantity"), "{err}");
    }
}
