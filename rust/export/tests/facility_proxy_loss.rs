// SPDX-License-Identifier: MPL-2.0
use ifc_lite_core::{attribute_names_for_schema, AttributeValue, EntityDecoder, EntityScanner, IfcType};
use ifc_lite_export::{export_merged_with_stats, export_step_with_diagnostics, MergedOptions, StepOptions};

fn convert(from: &str, to: &str, ty: &str, tail: &str) -> (String, String, usize, usize) {
    let source = format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('test.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{from}'));\nENDSEC;\nDATA;\n#1={ty}('0YvctVUKr0kugbFTf53O9L',$,'sample',$,$,$,$,$,{tail});\nENDSEC;\nEND-ISO-10303-21;");
    let options = StepOptions { schema: Some(to.into()), ..Default::default() };
    let (step, stats, warnings) = export_step_with_diagnostics(source.as_bytes(), &options).unwrap();
    (step.lines().find(|line| line.starts_with("#1=")).unwrap().into(), warnings.join("\n"),
        stats.attribute_values_dropped, stats.enum_values_lost)
}

#[test]
fn direct_facility_usage_has_no_elevation_in_either_target_11589() {
    for to in ["IFC4", "IFC2X3"] {
        let (line, warnings, dropped, _) = convert("IFC4X3", to, "IFCFACILITYPART", ".ELEMENT.,.LATERAL.");
        assert!(line.starts_with("#1=IFCBUILDINGSTOREY(") && line.ends_with(",.ELEMENT.,$);"), "{line}");
        assert!(warnings.contains("IFCFACILITYPART.UsageType"), "{warnings}");
        assert_eq!(dropped, 1);
        let (_, warnings, dropped, _) = convert("IFC4X3", to, "IFCFACILITYPART", ".ELEMENT.,$");
        assert!(!warnings.contains("UsageType"));
        assert_eq!(dropped, 0);
    }
}

#[test]
fn concrete_facility_parts_write_storey_layout_and_name_actual_losses_11589() {
    for to in ["IFC4", "IFC2X3"] {
        let (storey, _, _, _) = convert("IFC4X3", to, "IFCBUILDINGSTOREY", ".ELEMENT.,12.5");
        assert!(storey.ends_with(",12.5);"), "{storey}");
        for ty in ["IFCFACILITYPARTCOMMON", "IFCBRIDGEPART", "IFCROADPART", "IFCRAILWAYPART", "IFCMARINEPART"] {
            for (usage, classification) in [(".LATERAL.", "$"), ("$", ".NOTDEFINED."), (".LATERAL.", ".NOTDEFINED."), ("$", "$")] {
                let (line, warnings, dropped, _) = convert("IFC4X3", to, ty, &format!(".ELEMENT.,{usage},{classification}"));
                assert_eq!(line.split(',').count(), 10, "{line}");
                assert!(line.starts_with("#1=IFCBUILDINGSTOREY(") && line.ends_with(",.ELEMENT.,$);"), "{line}");
                assert_eq!(warnings.contains(&format!("{ty}.UsageType")), usage != "$", "{warnings}");
                assert_eq!(warnings.contains(&format!("{ty}.PredefinedType")), classification != "$", "{warnings}");
                assert_eq!(dropped, usize::from(usage != "$") + usize::from(classification != "$"));
            }
        }
    }
}

#[test]
fn proxy_downgrade_reports_source_classification_and_preserves_compatible_upgrade_11589() {
    let routes: Vec<[String; 3]> = serde_json::from_str(include_str!("fixtures/proxy_classification_routes.json")).unwrap();
    for [from, ty, member] in routes {
        let (line, warnings, _, lost) = convert(&from, "IFC2X3", &ty, &format!("/* classification */ .{member}."));
        assert!(line.starts_with("#1=IFCBUILDINGELEMENTPROXY(") && line.ends_with(",$);"), "{line}");
        assert!(warnings.contains(&format!(".{member}. (source {ty}.PredefinedType)")), "{warnings}");
        assert_eq!(lost, 1);
    }
    let (line, warnings, _, lost) = convert("IFC2X3", "IFC4", "IFCBUILDINGELEMENTPROXY", ".ELEMENT.");
    assert!(line.ends_with(",.ELEMENT.);"), "{line}");
    assert!(!warnings.contains("CompositionType"));
    assert_eq!(lost, 0);
}

fn facility_model(ty: &str, object_type: &str, composition: &str, predefined: &str) -> String {
    format!(
        "ISO-10303-21;\n\
         HEADER;\n\
         FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');\n\
         FILE_NAME('facility.ifc','2026-01-01T00:00:00',('A'),('O'),'t','t','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\n\
         ENDSEC;\n\
         DATA;\n\
         #1=IFCPERSON($,'A',$,$,$,$,$,$);\n\
         #2=IFCORGANIZATION($,'O',$,$,$);\n\
         #3=IFCPERSONANDORGANIZATION(#1,#2,$);\n\
         #4=IFCAPPLICATION(#2,'1','App','App');\n\
         #5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,1700000000);\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #7=IFCUNITASSIGNMENT((#6));\n\
         #8=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #9=IFCAXIS2PLACEMENT3D(#8,$,$);\n\
         #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);\n\
         #11=IFCPROJECT('0Proj00000000000000001',#5,'Project',$,$,$,$,(#10),#7);\n\
         #12=IFCLOCALPLACEMENT($,#9);\n\
         #13=IFCSITE('0Site00000000000000001',#5,'Site',$,$,#12,$,$,.ELEMENT.,$,$,$,$,$);\n\
         #14=IFCRELAGGREGATES('0RelA00000000000000001',#5,$,$,#11,(#13));\n\
         #20={ty}('0Fac000000000000000001',#5,'Facility One','Facility Desc',{object_type},#12,$,'Long Facility',{composition},{predefined});\n\
         #21=IFCBRIDGEPART('0Part00000000000000001',#5,'Deck Span',$,$,#12,$,'Span 1',.ELEMENT.,.LONGITUDINAL.,.SUPERSTRUCTURE.);\n\
         #22=IFCPROPERTYSINGLEVALUE('SpanCount',$,IFCINTEGER(3),$);\n\
         #23=IFCPROPERTYSET('0Pset00000000000000001',#5,'Pset_FacilityInfo',$,(#22));\n\
         #24=IFCWALL('0Wall00000000000000001',#5,'Abutment',$,$,#12,$,'W-1',$);\n\
         #25=IFCRELAGGREGATES('0RelA00000000000000002',#5,$,$,#13,(#20));\n\
         #26=IFCRELAGGREGATES('0RelA00000000000000003',#5,$,$,#20,(#21));\n\
         #27=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelC00000000000000001',#5,$,$,(#24),#20);\n\
         #28=IFCRELDEFINESBYPROPERTIES('0RelP00000000000000001',#5,$,$,(#20),#23);\n\
         ENDSEC;\n\
         END-ISO-10303-21;\n"
    )
}

#[test]
fn concrete_facilities_write_building_layout_report_loss_and_reopen_cleanly() {
    let expected_arity = attribute_names_for_schema("IFC4", "IFCBUILDING").unwrap().len();
    assert_eq!(expected_arity, 12);
    assert_eq!(attribute_names_for_schema("IFC2X3", "IFCBUILDING").unwrap().len(), expected_arity);

    for to in ["IFC4", "IFC2X3"] {
        // Negative control: real IfcBuilding keeps its elevation and address slots intact.
        let (building, warnings, dropped, _) = convert("IFC4X3", to, "IFCBUILDING", ".ELEMENT.,12.5,10.0,#99");
        assert!(building.ends_with(",.ELEMENT.,12.5,10.0,#99);"), "{to}: {building}");
        assert!(!warnings.contains("IFCBUILDING."), "{to}: {warnings}");
        assert_eq!(dropped, 0);

        // Control: direct IfcFacility (9 attrs) still pads to 12-attr IfcBuilding with no loss.
        let (facility, warnings, dropped, _) = convert("IFC4X3", to, "IFCFACILITY", ".ELEMENT.");
        assert!(facility.starts_with("#1=IFCBUILDING(") && facility.ends_with(",.ELEMENT.,$,$,$);"), "{to}: {facility}");
        assert!(!warnings.contains("IFCFACILITY."), "{to}: {warnings}");
        assert_eq!(dropped, 0);

        for (ty, predefined) in [
            ("IFCBRIDGE", ".GIRDER."),
            ("IFCROAD", ".HIGHWAY."),
            ("IFCRAILWAY", ".HIGHSPEED."),
            ("IFCMARINEFACILITY", ".PORT."),
        ] {
            for object_type in ["'AuthoredFacility'", "$"] {
                for value in [predefined, &format!("/* kind */ {predefined}"), "$", "/* none */ $"] {
                    let populated = value.contains(predefined);
                    let source = facility_model(ty, object_type, ".ELEMENT.", value);
                    let options = StepOptions { schema: Some(to.into()), ..Default::default() };
                    let (step, stats, warnings) = export_step_with_diagnostics(source.as_bytes(), &options).unwrap();
                    let warnings_text = warnings.join("\n");
                    assert_eq!(warnings_text.contains(&format!("{ty}.PredefinedType")), populated, "{ty} -> {to} ({value}): {warnings_text}");
                    // #21 (IFCBRIDGEPART) drops UsageType + PredefinedType (2); #20 adds 1 iff populated.
                    assert_eq!(stats.attribute_values_dropped, 2 + usize::from(populated), "{ty} -> {to} ({value})");

                    // Reopen/decode the emitted STEP and verify full IfcBuilding arity, types, and relationships.
                    let mut decoder = EntityDecoder::new(&step);
                    let bldg = decoder.decode_by_id(20).expect("converted facility decodes");
                    assert_eq!(bldg.ifc_type, IfcType::IfcBuilding, "{ty} -> {to}");
                    assert_eq!(bldg.attributes.len(), expected_arity, "{ty} -> {to}: {:?}", bldg.attributes);
                    assert_eq!(bldg.get_string(0), Some("0Fac000000000000000001"));
                    assert_eq!(bldg.get_ref(1), Some(5));
                    assert_eq!(bldg.get_string(2), Some("Facility One"));
                    assert_eq!(bldg.get_string(3), Some("Facility Desc"));
                    let want_obj = (object_type != "$").then_some("AuthoredFacility");
                    assert_eq!(bldg.get_string(4), want_obj, "ObjectType must stay unchanged");
                    assert!(bldg.get_ref(5).is_some(), "ObjectPlacement ref preserved");
                    assert!(matches!(bldg.attributes[6], AttributeValue::Null));
                    assert_eq!(bldg.get_string(7), Some("Long Facility"));
                    assert_eq!(bldg.get_enum(8), Some("ELEMENT"));
                    assert!(matches!(bldg.attributes[9], AttributeValue::Null), "ElevationOfRefHeight must be $");
                    assert!(matches!(bldg.attributes[10], AttributeValue::Null), "ElevationOfTerrain must be $");
                    assert!(matches!(bldg.attributes[11], AttributeValue::Null), "BuildingAddress must be $");

                    let rel_site = decoder.decode_by_id(25).expect("site aggregates building");
                    assert_eq!(rel_site.get_ref(4), Some(13));
                    assert_eq!(rel_site.get_refs(5), Some(vec![20]));
                    let rel_part = decoder.decode_by_id(26).expect("building aggregates storey");
                    assert_eq!(rel_part.get_ref(4), Some(20));
                    assert_eq!(rel_part.get_refs(5), Some(vec![21]));
                    let rel_wall = decoder.decode_by_id(27).expect("building contains wall");
                    assert_eq!(rel_wall.get_refs(4), Some(vec![24]));
                    assert_eq!(rel_wall.get_ref(5), Some(20));
                    let rel_pset = decoder.decode_by_id(28).expect("pset defines building");
                    assert_eq!(rel_pset.get_refs(4), Some(vec![20]));
                    assert_eq!(rel_pset.get_ref(5), Some(23));

                    // Merged exporter must match layout, ObjectType preservation, and warning.
                    if value == predefined {
                        let mopts = MergedOptions { schema: Some(to.into()), ..Default::default() };
                        let (merged, mstats) = export_merged_with_stats(&[source.as_bytes()], &mopts);
                        assert!(mstats.warnings.iter().any(|w| w.contains(&format!("{ty}.PredefinedType"))), "{:?}", mstats.warnings);
                        let mut mdec = EntityDecoder::new(&merged);
                        let mut mscan = EntityScanner::new(&merged);
                        let mut found = None;
                        while let Some((id, _, _, _)) = mscan.next_entity() {
                            let ent = mdec.decode_by_id(id).expect("merged entity decodes");
                            if ent.get_string(0) == Some("0Fac000000000000000001") {
                                found = Some(ent);
                                break;
                            }
                        }
                        let mbldg = found.expect("merged facility present");
                        assert_eq!(mbldg.ifc_type, IfcType::IfcBuilding);
                        assert_eq!(mbldg.attributes.len(), expected_arity);
                        assert_eq!(mbldg.get_string(4), want_obj);
                        assert_eq!(mbldg.get_enum(8), Some("ELEMENT"));
                        assert!(matches!(mbldg.attributes[9], AttributeValue::Null));
                        assert!(matches!(mbldg.attributes[10], AttributeValue::Null));
                        assert!(matches!(mbldg.attributes[11], AttributeValue::Null));
                    }
                }
            }
        }
    }

    // IFC2X3 required-slot check: unset CompositionType on a converted IfcBridge is counted once arity is 12.
    let unset_comp = facility_model("IFCBRIDGE", "$", "$", ".GIRDER.")
        .replace("#20=IFCBRIDGE('0Fac000000000000000001',#5,", "#20=IFCBRIDGE('0Fac000000000000000001',$,");
    let options = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (step, stats, warnings) = export_step_with_diagnostics(unset_comp.as_bytes(), &options).unwrap();
    let mut decoder = EntityDecoder::new(&step);
    let bldg = decoder.decode_by_id(20).unwrap();
    assert_eq!(bldg.ifc_type, IfcType::IfcBuilding);
    assert_eq!(bldg.attributes.len(), expected_arity);
    assert_eq!(bldg.get_ref(1), Some(5));
    assert!(matches!(bldg.attributes[8], AttributeValue::Null));
    assert_eq!(stats.required_slots_unfilled, 1, "mandatory IFC2X3 CompositionType counted");
    assert!(warnings.iter().any(|w| w.contains("IFCBRIDGE.PredefinedType")), "{warnings:?}");

    // Merged export carries the same IFC2X3 required-slot diagnostic in MergedStats.warnings.
    let mopts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (_mstep, mstats) = export_merged_with_stats(&[unset_comp.as_bytes()], &mopts);
    assert!(mstats.warnings.iter().any(|w| w.contains("IFCBRIDGE.PredefinedType")), "{:?}", mstats.warnings);
    assert!(mstats.warnings.iter().any(|w| w.contains("1 slot(s) keep $ where IFC2X3 requires")), "{:?}", mstats.warnings);

    // Negative controls: real IFCBUILDING keeps ElevationOfRefHeight, ElevationOfTerrain, BuildingAddress;
    // direct IFCFACILITY (9 attrs) still pads to 12-attr IFCBUILDING with no loss.
    for to in ["IFC4", "IFC2X3"] {
        let (line, warnings, dropped, _) = convert("IFC4X3", to, "IFCBUILDING", ".ELEMENT.,12.5,10.0,#99");
        assert!(line.starts_with("#1=IFCBUILDING(") && line.ends_with(",.ELEMENT.,12.5,10.0,#99);"), "{line}");
        assert!(!warnings.contains("IFCBUILDING."), "{warnings}");
        assert_eq!(dropped, 0);

        let (fac_line, fac_warnings, fac_dropped, _) = convert("IFC4X3", to, "IFCFACILITY", ".ELEMENT.");
        assert!(fac_line.starts_with("#1=IFCBUILDING(") && fac_line.ends_with(",.ELEMENT.,$,$,$);"), "{fac_line}");
        assert!(!fac_warnings.contains("IFCFACILITY."), "{fac_warnings}");
        assert_eq!(fac_dropped, 0);
    }
}
