// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{
    metadata_json, payload_tables, row_named, scale_at, status_at, symbol_at, MIXED_UNITS_IFC,
};

fn append_records(ifc: &str, records: &str) -> String {
    replace_required(ifc, "\nENDSEC;\nEND-ISO", &format!("\n{records}\nENDSEC;\nEND-ISO"))
}

fn replace_required(src: &str, from: &str, to: &str) -> String {
    assert!(src.contains(from), "fixture needle missing: {from:?}");
    src.replace(from, to)
}

#[test]
fn issue_15311_review_si_celsius_has_a_symbol_and_no_scale() {
    let ifc = MIXED_UNITS_IFC
        .replace("#5,#7,#8", "#5,#7,#8,#90")
        .replace(
            "IFCLENGTHMEASURE(5.),#6",
            "IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),#90",
        )
        .replace(
            "IFCLENGTHMEASURE(3000.),$",
            "IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),$",
        );
    let ifc = append_records(&ifc, "#90=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);");
    let (properties, _, _) = payload_tables(&ifc);
    for name in ["OwnMetreHeight", "ProjectHeight"] {
        let row = row_named(&properties, "property_name", name);
        assert_eq!(status_at(&properties, row), "not_convertible", "{name}");
        assert_eq!(scale_at(&properties, row), None, "{name}");
        assert_eq!(symbol_at(&properties, row).as_deref(), Some("°C"), "{name}");
    }
}

#[test]
fn issue_15311_review_unknown_prefix_does_not_become_a_base_unit() {
    let ifc = MIXED_UNITS_IFC.replace(
        "IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)",
        "IFCSIUNIT(*,.AREAUNIT.,.BOGUS.,.SQUARE_METRE.)",
    );
    let metadata = metadata_json(&ifc);
    assert_eq!(metadata["area_unit_status"], "unreadable");
    assert!(metadata["area_unit_scale"].is_null());
    let (_, quantities, _) = payload_tables(&ifc);
    let row = row_named(&quantities, "quantity_name", "NetArea");
    assert_eq!(status_at(&quantities, row), "unreadable");
    assert_eq!(scale_at(&quantities, row), None);
}

#[test]
fn issue_15311_review_dangling_unit_assignment_does_not_become_undeclared() {
    let ifc = replace_required(MIXED_UNITS_IFC, "'Pmm',$,$,$,$,$,#2", "'Pmm',$,$,$,$,$,#999");
    let metadata = metadata_json(&ifc);
    assert_eq!(metadata["area_unit_status"], "unreadable");
    assert!(metadata["area_unit_scale"].is_null());
    for (status_key, scale_key) in [
        ("volume_unit_status", "volume_unit_scale"),
        ("time_unit_status", "time_unit_scale"),
        ("mass_unit_status", "mass_unit_scale"),
    ] {
        assert_eq!(metadata[status_key], "unreadable", "{status_key}");
        assert!(metadata[scale_key].is_null(), "{scale_key}");
    }
    let projects = metadata["projects"].as_array().expect("projects");
    assert_eq!(projects[0]["length_unit_status"], "unreadable");
    assert!(projects[0]["length_unit_scale"].is_null());
    assert_eq!(projects[0]["area_unit_status"], "unreadable");
    assert_eq!(projects[0]["volume_unit_status"], "unreadable");
    assert_eq!(projects[1]["length_unit_status"], "declared");
    assert_eq!(projects[1]["length_unit_scale"], 1.0);
    let (properties, quantities, _) = payload_tables(&ifc);
    let row = row_named(&quantities, "quantity_name", "NetArea");
    assert_eq!(status_at(&quantities, row), "unreadable");
    assert_eq!(scale_at(&quantities, row), None);
    for name in ["HeightMm", "Duration", "Mass"] {
        let q = row_named(&quantities, "quantity_name", name);
        assert_eq!(status_at(&quantities, q), "unreadable", "{name}");
        assert_eq!(scale_at(&quantities, q), None, "{name}");
    }
    let prop = row_named(&properties, "property_name", "ProjectHeight");
    assert_eq!(status_at(&properties, prop), "unreadable");
    assert_eq!(scale_at(&properties, prop), None);
    let own = row_named(&quantities, "quantity_name", "OwnMetre");
    assert_eq!(status_at(&quantities, own), "declared");
    assert_eq!(scale_at(&quantities, own), Some(1.0));
}

#[test]
fn issue_15311_review_out_of_range_derived_scales_are_unreadable() {
    for exponent in [-1000, 1000] {
        let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLINEARVELOCITYMEASURE(5.),#91");
        let ifc = append_records(
            &ifc,
            &format!("#90=IFCDERIVEDUNITELEMENT(#3,{exponent});\n#91=IFCDERIVEDUNIT((#90),.LINEARVELOCITYUNIT.,$);"),
        );
        let (properties, _, _) = payload_tables(&ifc);
        let row = row_named(&properties, "property_name", "OwnMetreHeight");
        assert_eq!(status_at(&properties, row), "unreadable", "{exponent}");
        assert_eq!(scale_at(&properties, row), None, "{exponent}");
    }
}

#[test]
fn issue_15311_review_enumerations_use_their_own_unit() {
    let ifc = MIXED_UNITS_IFC.replace(
        "IFCPROPERTYSINGLEVALUE('OwnMetreHeight',$,IFCLENGTHMEASURE(5.),#6)",
        "IFCPROPERTYENUMERATEDVALUE('OwnMetreHeight',$,(IFCLENGTHMEASURE(5.)),#90)",
    );
    let ifc = append_records(
        &ifc,
        "#90=IFCPROPERTYENUMERATION('HeightOptions',(IFCLENGTHMEASURE(5.)),#6);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "declared");
    assert_eq!(scale_at(&properties, row), Some(1.0));
    assert_eq!(symbol_at(&properties, row).as_deref(), Some("m"));

    let missing = ifc.replace("(IFCLENGTHMEASURE(5.)),#90", "(IFCLENGTHMEASURE(5.)),#999");
    let (properties, _, _) = payload_tables(&missing);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
}

#[test]
fn issue_15311_review_explicit_unit_must_match_the_measure_dimension() {
    let ifc = MIXED_UNITS_IFC
        .replace("IFCQUANTITYAREA('NetArea',$,$,12.5)", "IFCQUANTITYAREA('NetArea',$,#3,12.5)")
        .replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),#4");
    let (properties, quantities, _) = payload_tables(&ifc);
    let area = row_named(&quantities, "quantity_name", "NetArea");
    let length = row_named(&properties, "property_name", "OwnMetreHeight");
    for (table, row) in [(&quantities, area), (&properties, length)] {
        assert_eq!(status_at(table, row), "unreadable");
        assert_eq!(scale_at(table, row), None);
        assert_eq!(symbol_at(table, row), None);
    }
}

#[test]
fn issue_15311_review_nested_objects_resolve_to_their_project() {
    let ifc = MIXED_UNITS_IFC.replace("#43=IFCRELAGGREGATES", "#43=IFCRELNESTS");
    let (_, quantities, _) = payload_tables(&ifc);
    let height = row_named(&quantities, "quantity_name", "HeightMm");
    assert_eq!(status_at(&quantities, height), "declared");
    assert_eq!(scale_at(&quantities, height), Some(0.001));
}

#[test]
fn issue_15311_review_multiple_project_parents_are_unknown_in_both_orders() {
    const OTHER_PARENT: &str = "#90=IFCRELAGGREGATES('Agg000000000000000090',$,$,$,#50,(#40));";
    let before = MIXED_UNITS_IFC.replace("#43=", &format!("{OTHER_PARENT}\n#43="));
    let after = append_records(MIXED_UNITS_IFC, OTHER_PARENT);
    let results = [before, after].map(|ifc| {
        let (_, quantities, _) = payload_tables(&ifc);
        let height = row_named(&quantities, "quantity_name", "HeightMm");
        (status_at(&quantities, height), scale_at(&quantities, height))
    });
    assert_eq!(
        results,
        [("unknown".to_owned(), None), ("unknown".to_owned(), None)],
    );

    let same_project = append_records(
        MIXED_UNITS_IFC,
        "#90=IFCRELNESTS('Nest000000000000000001',$,$,$,#1,(#41));",
    );
    let (_, quantities, _) = payload_tables(&same_project);
    let height = row_named(&quantities, "quantity_name", "HeightMm");
    assert_eq!(status_at(&quantities, height), "declared");
    assert_eq!(scale_at(&quantities, height), Some(0.001));
}

#[test]
fn issue_15311_review_followup_derived_property_slots_are_unreadable() {
    let direct = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),*");
    let enumerated = MIXED_UNITS_IFC.replace(
        "IFCPROPERTYSINGLEVALUE('OwnMetreHeight',$,IFCLENGTHMEASURE(5.),#6)",
        "IFCPROPERTYENUMERATEDVALUE('OwnMetreHeight',$,(IFCLENGTHMEASURE(5.)),#90)",
    );
    let reference = enumerated.replace("(IFCLENGTHMEASURE(5.)),#90", "(IFCLENGTHMEASURE(5.)),*");
    let unit = append_records(
        &enumerated,
        "#90=IFCPROPERTYENUMERATION('HeightOptions',(IFCLENGTHMEASURE(5.)),*);",
    );
    let results = [direct, reference, unit].map(|ifc| {
        let (properties, _, _) = payload_tables(&ifc);
        let row = row_named(&properties, "property_name", "OwnMetreHeight");
        (status_at(&properties, row), scale_at(&properties, row))
    });
    assert_eq!(
        results,
        [
            ("unreadable".to_owned(), None),
            ("unreadable".to_owned(), None),
            ("unreadable".to_owned(), None),
        ],
    );
}

#[test]
fn issue_15311_review_followup_derived_si_prefix_is_unreadable() {
    let ifc = MIXED_UNITS_IFC.replace(
        "IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)",
        "IFCSIUNIT(*,.AREAUNIT.,*,.SQUARE_METRE.)",
    );
    let metadata = metadata_json(&ifc);
    assert_eq!(metadata["area_unit_status"], "unreadable");
    assert!(metadata["area_unit_scale"].is_null());
}

#[test]
fn issue_15311_review_followup_derived_units_in_context_is_unreadable() {
    let ifc = replace_required(MIXED_UNITS_IFC, "'Pmm',$,$,$,$,$,#2", "'Pmm',$,$,$,$,$,*");
    let metadata = metadata_json(&ifc);
    assert_eq!(metadata["area_unit_status"], "unreadable");
    assert!(metadata["area_unit_scale"].is_null());
    assert_eq!(metadata["volume_unit_status"], "unreadable");
    assert_eq!(metadata["time_unit_status"], "unreadable");
    assert_eq!(metadata["mass_unit_status"], "unreadable");
    let projects = metadata["projects"].as_array().expect("projects");
    assert_eq!(projects[0]["length_unit_status"], "unreadable");
    assert!(projects[0]["length_unit_scale"].is_null());
    let (_, quantities, _) = payload_tables(&ifc);
    let row = row_named(&quantities, "quantity_name", "NetArea");
    assert_eq!(status_at(&quantities, row), "unreadable");
    assert_eq!(scale_at(&quantities, row), None);
}

#[test]
fn issue_15311_review_followup_si_name_must_agree_with_the_kind() {
    let ifc = MIXED_UNITS_IFC
        .replace("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)", "IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.METRE.)")
        .replace("IFCLENGTHMEASURE(5.),#6", "IFCAREAMEASURE(5.),#4");
    let metadata = metadata_json(&ifc);
    let (properties, quantities, _) = payload_tables(&ifc);
    let area = row_named(&quantities, "quantity_name", "NetArea");
    let override_row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(
        (
            metadata["area_unit_status"].as_str(),
            status_at(&quantities, area),
            status_at(&properties, override_row),
        ),
        (Some("unreadable"), "unreadable".to_owned(), "unreadable".to_owned()),
    );
    assert!(metadata["area_unit_scale"].is_null());
    assert_eq!(scale_at(&quantities, area), None);
    assert_eq!(scale_at(&properties, override_row), None);
}

#[test]
fn issue_15311_review_followup_explicit_si_unit_needs_a_declared_kind() {
    let ifc = MIXED_UNITS_IFC.replace(
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)",
        "#6=IFCSIUNIT(*,$,$,.METRE.)",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let height = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, height), "unreadable");
    assert_eq!(scale_at(&properties, height), None);
}

#[test]
fn issue_15311_review_followup_conversion_factor_must_use_the_same_kind() {
    let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),#91");
    let ifc = append_records(
        &ifc,
        "#89=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#90=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(2.),#4);\n#91=IFCCONVERSIONBASEDUNIT(#89,.LENGTHUNIT.,'CustomLength',#90);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let height = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, height), "unreadable");
    assert_eq!(scale_at(&properties, height), None);

    let valid = ifc.replace("IFCLENGTHMEASURE(2.),#4", "IFCLENGTHMEASURE(2.),#6");
    let (properties, _, _) = payload_tables(&valid);
    let height = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, height), "declared");
    assert_eq!(scale_at(&properties, height), Some(2.0));
}

fn plain_temperature_units(ifc: &str, name: &str, factor: f64) -> String {
    append_records(
        ifc,
        &format!(
            "#89=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);\n\
             #90=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n\
             #91=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE({factor}),#90);\n\
             #92=IFCCONVERSIONBASEDUNIT(#89,.THERMODYNAMICTEMPERATUREUNIT.,'{name}',#91);"
        ),
    )
}

#[test]
fn issue_15311_review_final_temperature_override_needs_a_zero_point() {
    let ifc = MIXED_UNITS_IFC.replace(
        "IFCLENGTHMEASURE(5.),#6",
        "IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#92",
    );
    let fahrenheit = plain_temperature_units(&ifc, "DEGREE FAHRENHEIT", 5.0 / 9.0);
    let (properties, _, _) = payload_tables(&fahrenheit);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "not_convertible");
    assert_eq!(scale_at(&properties, row), None);
    assert_eq!(symbol_at(&properties, row).as_deref(), Some("DEGREE FAHRENHEIT"));

    let anchored = plain_temperature_units(&ifc, "mK", 0.001);
    let (properties, _, _) = payload_tables(&anchored);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "declared");
    assert_eq!(scale_at(&properties, row), Some(0.001));

    let nested = fahrenheit.replace("68.),#92", "68.),#94");
    let nested = append_records(
        &nested,
        "#93=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(1.),#92);\n#94=IFCCONVERSIONBASEDUNIT(#89,.THERMODYNAMICTEMPERATUREUNIT.,'K',#93);",
    );
    let (properties, _, _) = payload_tables(&nested);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
}

#[test]
fn issue_15311_review_final_project_temperature_needs_a_zero_point() {
    let ifc = MIXED_UNITS_IFC
        .replace("#5,#7,#8", "#5,#7,#8,#92")
        .replace("IFCLENGTHMEASURE(3000.),$", "IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),$");
    let ifc = plain_temperature_units(&ifc, "CELSIUS", 1.0);
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "ProjectHeight");
    assert_eq!(status_at(&properties, row), "not_convertible");
    assert_eq!(scale_at(&properties, row), None);
    assert_eq!(symbol_at(&properties, row).as_deref(), Some("CELSIUS"));
}

#[test]
fn issue_15311_review_final_unknown_component_kind_cannot_supply_a_length_factor() {
    let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),#93");
    let ifc = append_records(
        &ifc,
        "#90=IFCMEASUREWITHUNIT(IFCAREAMEASURE(2.),#4);\n\
         #91=IFCCONVERSIONBASEDUNIT(*,.USERDEFINED.,'CustomArea',#90);\n\
         #92=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(3.),#91);\n\
         #93=IFCCONVERSIONBASEDUNIT(*,.LENGTHUNIT.,'CustomLength',#92);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
}

#[test]
fn issue_15311_review_final_missing_property_unit_slots_are_unreadable() {
    let direct = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.)");
    let enumeration = MIXED_UNITS_IFC.replace(
        "IFCPROPERTYSINGLEVALUE('OwnMetreHeight',$,IFCLENGTHMEASURE(5.),#6)",
        "IFCPROPERTYENUMERATEDVALUE('OwnMetreHeight',$,(IFCLENGTHMEASURE(5.)),#90)",
    );
    let missing_reference = enumeration.replace("(IFCLENGTHMEASURE(5.)),#90", "(IFCLENGTHMEASURE(5.))");
    let missing_unit = append_records(
        &enumeration,
        "#90=IFCPROPERTYENUMERATION('HeightOptions',(IFCLENGTHMEASURE(5.)));",
    );
    let results = [direct, missing_reference, missing_unit].map(|ifc| {
        let (properties, _, _) = payload_tables(&ifc);
        let row = row_named(&properties, "property_name", "OwnMetreHeight");
        (status_at(&properties, row), scale_at(&properties, row))
    });
    assert_eq!(
        results,
        [
            ("unreadable".to_owned(), None),
            ("unreadable".to_owned(), None),
            ("unreadable".to_owned(), None),
        ],
    );
}

#[test]
fn issue_15311_review_final_compatible_pressure_and_energy_units_keep_their_scales() {
    let ifc = MIXED_UNITS_IFC
        .replace("IFCLENGTHMEASURE(5.),#6", "IFCMODULUSOFELASTICITYMEASURE(5.),#90")
        .replace("IFCLENGTHMEASURE(3000.),$", "IFCTORQUEMEASURE(3.),#91");
    let ifc = append_records(
        &ifc,
        "#90=IFCSIUNIT(*,.PRESSUREUNIT.,.MEGA.,.PASCAL.);\n#91=IFCSIUNIT(*,.ENERGYUNIT.,.KILO.,.JOULE.);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    for (name, scale, symbol) in [("OwnMetreHeight", 1e6, "MPa"), ("ProjectHeight", 1e3, "kJ")] {
        let row = row_named(&properties, "property_name", name);
        assert_eq!(status_at(&properties, row), "declared", "{name}");
        assert_eq!(scale_at(&properties, row), Some(scale), "{name}");
        assert_eq!(symbol_at(&properties, row).as_deref(), Some(symbol), "{name}");
    }
}

#[test]
fn issue_15311_review_final_monetary_measure_cannot_use_a_length_unit() {
    let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCMONETARYMEASURE(5.),#3");
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
}

#[test]
fn issue_15311_review_wrong_unit_assignment_and_broken_list_entries_are_unreadable() {
    let wrong_target = replace_required(MIXED_UNITS_IFC, "'Pmm',$,$,$,$,$,#2", "'Pmm',$,$,$,$,$,#10");
    let null_list = replace_required(
        MIXED_UNITS_IFC,
        "#2=IFCUNITASSIGNMENT((#3,#4,#5,#7,#8));",
        "#2=IFCUNITASSIGNMENT($);",
    );
    let derived_list = replace_required(
        MIXED_UNITS_IFC,
        "#2=IFCUNITASSIGNMENT((#3,#4,#5,#7,#8));",
        "#2=IFCUNITASSIGNMENT(*);",
    );
    for (label, ifc) in [
        ("wrong_target", wrong_target),
        ("null_list", null_list),
        ("derived_list", derived_list),
    ] {
        let metadata = metadata_json(&ifc);
        for key in ["area_unit_status", "volume_unit_status", "time_unit_status", "mass_unit_status"] {
            assert_eq!(metadata[key], "unreadable", "{label}:{key}");
        }
        assert_eq!(metadata["projects"][0]["length_unit_status"], "unreadable", "{label}:length");
        let (_, quantities, _) = payload_tables(&ifc);
        let row = row_named(&quantities, "quantity_name", "HeightMm");
        assert_eq!(status_at(&quantities, row), "unreadable", "{label}:HeightMm");
        assert_eq!(scale_at(&quantities, row), None, "{label}:HeightMm");
    }

    // A dangling member alongside a valid LENGTHUNIT still marks omitted kinds unreadable,
    // while keeping the explicitly declared LENGTHUNIT readable.
    let partial = replace_required(
        MIXED_UNITS_IFC,
        "#2=IFCUNITASSIGNMENT((#3,#4,#5,#7,#8));",
        "#2=IFCUNITASSIGNMENT((#3,#999));",
    );
    let metadata = metadata_json(&partial);
    assert_eq!(metadata["projects"][0]["length_unit_status"], "declared");
    assert_eq!(metadata["projects"][0]["length_unit_scale"], 0.001);
    assert_eq!(metadata["area_unit_status"], "unreadable");
    assert_eq!(metadata["volume_unit_status"], "unreadable");
    assert_eq!(metadata["time_unit_status"], "unreadable");
    assert_eq!(metadata["mass_unit_status"], "unreadable");
}

#[test]
fn issue_15311_review_project_lookup_ignores_string_decoys_and_reads_legal_trivia() {
    let decoy_before = replace_required(
        MIXED_UNITS_IFC,
        "#1=IFCPROJECT(",
        "#99=IFCWALL('Decoy00000000000000001',$,'note; #3=IFCPROJECT(',$,$,$,$,$,$);\n#1=IFCPROJECT(",
    );
    let missing_decoy = replace_required(
        MIXED_UNITS_IFC,
        "#1=IFCPROJECT(",
        "#99=IFCWALL('Decoy00000000000000001',$,'note; #999=IFCPROJECT(',$,$,$,$,$,$);\n#1=IFCPROJECT(",
    );
    let real_id_decoy_before = replace_required(
        MIXED_UNITS_IFC,
        "#1=IFCPROJECT(",
        "#99=IFCWALL('Decoy00000000000000001',$,'note; #50=IFCPROJECT(',$,$,$,$,$,$);\n#1=IFCPROJECT(",
    );
    let mixed_space_only_first = replace_required(MIXED_UNITS_IFC, "#1=IFCPROJECT(", "#1=IFCPROJECT (");
    let mixed_comment_only_first = replace_required(MIXED_UNITS_IFC, "#1=IFCPROJECT(", "#1 /* c */ = IFCPROJECT(");
    let space_before_paren = replace_required(
        &replace_required(MIXED_UNITS_IFC, "#1=IFCPROJECT(", "#1=IFCPROJECT ("),
        "#50=IFCPROJECT(",
        "#50=IFCPROJECT (",
    );
    let comment_around_eq = replace_required(
        &replace_required(MIXED_UNITS_IFC, "#1=IFCPROJECT(", "#1 /* c */ = IFCPROJECT("),
        "#50=IFCPROJECT(",
        "#50 /* c */ = IFCPROJECT(",
    );
    let duplicate_project = replace_required(
        MIXED_UNITS_IFC,
        "#1=IFCPROJECT('Proj0000000000000000001',$,'Pmm',$,$,$,$,$,#2);",
        "#1=IFCPROJECT('Proj0000000000000000001',$,'Old',$,$,$,$,$,#51);\n#1=IFCPROJECT('Proj0000000000000000001',$,'Pmm',$,$,$,$,$,#2);",
    );

    for (label, ifc) in [
        ("decoy_before", decoy_before),
        ("missing_decoy", missing_decoy),
        ("real_id_decoy_before", real_id_decoy_before),
        ("mixed_space_only_first", mixed_space_only_first),
        ("mixed_comment_only_first", mixed_comment_only_first),
        ("space_before_paren", space_before_paren),
        ("comment_around_eq", comment_around_eq),
        ("duplicate_project", duplicate_project),
    ] {
        let metadata = metadata_json(&ifc);
        assert_eq!(metadata["area_unit_status"], "declared", "{label}");
        assert_eq!(metadata["area_unit_scale"], 1.0, "{label}");
        assert_eq!(metadata["time_unit_status"], "declared", "{label}");
        assert_eq!(metadata["mass_unit_status"], "declared", "{label}");
        let projects = metadata["projects"].as_array().expect("projects");
        assert_eq!(projects.len(), 2, "{label}: {projects:?}");
        assert_eq!(projects[0]["project_id"], 1, "{label}");
        assert_eq!(projects[0]["length_unit_scale"], 0.001, "{label}");
        assert_eq!(projects[1]["project_id"], 50, "{label}");
        assert_eq!(projects[1]["length_unit_scale"], 1.0, "{label}");
        let (_, quantities, _) = payload_tables(&ifc);
        let height_mm = row_named(&quantities, "quantity_name", "HeightMm");
        assert_eq!(status_at(&quantities, height_mm), "declared", "{label}");
        assert_eq!(scale_at(&quantities, height_mm), Some(0.001), "{label}");
        let height_m = row_named(&quantities, "quantity_name", "HeightM");
        assert_eq!(status_at(&quantities, height_m), "declared", "{label}");
        assert_eq!(scale_at(&quantities, height_m), Some(1.0), "{label}");
    }
}

#[test]
fn issue_15311_review_unnamed_offset_unit_is_unreadable() {
    let ifc = replace_required(
        MIXED_UNITS_IFC,
        "IFCLENGTHMEASURE(5.),#6",
        "IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),#92",
    );
    let ifc = append_records(
        &ifc,
        "#89=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);\n\
         #90=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n\
         #91=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(1.),#90);\n\
         #92=IFCCONVERSIONBASEDUNITWITHOFFSET(#89,.THERMODYNAMICTEMPERATUREUNIT.,$,#91,273.15);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
    assert_eq!(symbol_at(&properties, row), None);
}

#[test]
fn issue_15025_only_the_unreadable_project_loses_its_scale() {
    for (name, assignment, id) in [("Pmm", 2, 1), ("Pm", 51, 50)] {
        let ifc = replace_required(MIXED_UNITS_IFC, &format!("'{name}',$,$,$,$,$,#{assignment}"),
            &format!("'{name}',$,$,$,$,$,#999"));
        let metadata = metadata_json(&ifc);
        if id == 1 {
            assert_eq!(metadata["length_unit_refused"], 1);
            assert!(metadata["length_unit_scale"].is_null());
        } else {
            assert!(metadata["length_unit_refused"].is_null());
            assert_eq!(metadata["length_unit_scale"], 0.001);
        }
        let rows = metadata["projects"].as_array().unwrap();
        let unreadable = rows.iter().find(|row| row["project_id"] == id).unwrap();
        assert_eq!(unreadable["length_unit_status"], "unreadable");
        let (_, quantities, _) = payload_tables(&ifc);
        let own = row_named(&quantities, "quantity_name", "OwnMetre");
        assert_eq!(status_at(&quantities, own), "declared");
        assert_eq!(scale_at(&quantities, own), Some(1.0));
    }
}
