// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{payload_tables, row_named, scale_at, status_at, symbol_at, MIXED_UNITS_IFC};

fn append_records(ifc: &str, records: &str) -> String {
    ifc.replace("\nENDSEC;\nEND-ISO", &format!("\n{records}\nENDSEC;\nEND-ISO"))
}

fn thermal_transmittance(temperature: &str) -> (String, Option<f64>, Option<String>) {
    let ifc = MIXED_UNITS_IFC.replace(
        "IFCLENGTHMEASURE(5.),#6",
        "IFCTHERMALTRANSMITTANCEMEASURE(5.),#95",
    );
    let ifc = append_records(
        &ifc,
        &format!(
            "#86=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);\n\
             #87=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n\
             #88=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.555555555555556),#87);\n\
             #90=IFCSIUNIT(*,.POWERUNIT.,$,.WATT.);\n\
             {temperature}\n\
             #92=IFCDERIVEDUNITELEMENT(#90,1);\n\
             #93=IFCDERIVEDUNITELEMENT(#6,-2);\n\
             #94=IFCDERIVEDUNITELEMENT(#91,-1);\n\
             #95=IFCDERIVEDUNIT((#92,#93,#94),.THERMALTRANSMITTANCEUNIT.,$);"
        ),
    );
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    (status_at(&properties, row), scale_at(&properties, row), symbol_at(&properties, row))
}

#[test]
fn issue_15311_review_delta_derived_fahrenheit_uses_the_temperature_difference() {
    let (status, scale, symbol) = thermal_transmittance(
        "#91=IFCCONVERSIONBASEDUNIT(#86,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#88);",
    );
    assert_eq!(status, "declared");
    assert!((scale.expect("Fahrenheit difference scale") - 1.8).abs() < 1e-12);
    assert_eq!(symbol.as_deref(), Some("W/(m²·DEGREE FAHRENHEIT)"));

    let (status, scale, _) = thermal_transmittance(
        "#91=IFCCONVERSIONBASEDUNITWITHOFFSET(#86,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#88,255.372222222222);",
    );
    assert_eq!(status, "declared");
    assert!((scale.expect("Fahrenheit difference scale") - 1.8).abs() < 1e-12);
}

#[test]
fn issue_15311_review_delta_derived_celsius_uses_the_temperature_difference() {
    let (status, scale, symbol) = thermal_transmittance(
        "#91=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);",
    );
    assert_eq!(status, "declared");
    assert_eq!(scale, Some(1.0));
    assert_eq!(symbol.as_deref(), Some("W/(m²·°C)"));
}

#[test]
fn issue_15311_review_delta_userdefined_area_is_not_a_length_override() {
    let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),#91");
    let ifc = append_records(
        &ifc,
        "#90=IFCMEASUREWITHUNIT(IFCAREAMEASURE(2.),#4);\n\
         #91=IFCCONVERSIONBASEDUNIT(*,.USERDEFINED.,'CustomArea',#90);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
}

#[test]
fn issue_15311_review_delta_conversion_factor_measure_must_fit_its_unit() {
    let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),#91");
    let ifc = append_records(
        &ifc,
        "#90=IFCMEASUREWITHUNIT(IFCAREAMEASURE(2.),#6);\n\
         #91=IFCCONVERSIONBASEDUNIT(*,.LENGTHUNIT.,'CustomLength',#90);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);
}

#[test]
fn issue_15311_review_delta_compatible_named_si_units_keep_their_scales() {
    let cases = [
        ("IFCSHEARMODULUSMEASURE", ".PRESSUREUNIT.,.MEGA.,.PASCAL.", 1e6, "MPa"),
        ("IFCPLANARFORCEMEASURE", ".PRESSUREUNIT.,.MEGA.,.PASCAL.", 1e6, "MPa"),
        ("IFCMODULUSOFLINEARSUBGRADEREACTIONMEASURE", ".PRESSUREUNIT.,.MEGA.,.PASCAL.", 1e6, "MPa"),
        ("IFCSOUNDPOWERMEASURE", ".POWERUNIT.,.KILO.,.WATT.", 1e3, "kW"),
        ("IFCROTATIONALFREQUENCYMEASURE", ".FREQUENCYUNIT.,.KILO.,.HERTZ.", 1e3, "kHz"),
        ("IFCSECTIONMODULUSMEASURE", ".VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.", 1e-9, "mm³"),
    ];
    for (measure, unit, expected_scale, expected_symbol) in cases {
        let ifc = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", &format!("{measure}(5.),#90"));
        let ifc = append_records(&ifc, &format!("#90=IFCSIUNIT(*,{unit});"));
        let (properties, _, _) = payload_tables(&ifc);
        let row = row_named(&properties, "property_name", "OwnMetreHeight");
        assert_eq!(status_at(&properties, row), "declared", "{measure}");
        assert!((scale_at(&properties, row).expect("compatible scale") - expected_scale).abs() < 1e-12);
        assert_eq!(symbol_at(&properties, row).as_deref(), Some(expected_symbol), "{measure}");
    }
}

#[test]
fn issue_15311_coderabbit_conversion_unit_dimensions_must_match_kind() {
    let base = MIXED_UNITS_IFC.replace("IFCLENGTHMEASURE(5.),#6", "IFCLENGTHMEASURE(5.),#92");
    for bad_dims in [
        "#90=IFCDIMENSIONALEXPONENTS(0,0,1,0,0,0,0);\n#91=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#6);\n#92=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'FOOT',#91);",
        "#91=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#6);\n#92=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'FOOT',#91);",
    ] {
        let ifc = append_records(&base, bad_dims);
        let (properties, _, _) = payload_tables(&ifc);
        let row = row_named(&properties, "property_name", "OwnMetreHeight");
        assert_eq!(status_at(&properties, row), "unreadable");
        assert_eq!(scale_at(&properties, row), None);
    }
    let valid = append_records(
        &base,
        "#90=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
         #91=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#6);\n\
         #92=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'FOOT',#91);",
    );
    let (properties, _, _) = payload_tables(&valid);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "declared");
    assert!((scale_at(&properties, row).expect("foot scale") - 0.3048).abs() < 1e-12);
    assert_eq!(symbol_at(&properties, row).as_deref(), Some("ft"));
}

#[test]
fn issue_15311_coderabbit_derived_unit_dimensions_must_match_kind() {
    let base = MIXED_UNITS_IFC.replace(
        "IFCLENGTHMEASURE(5.),#6",
        "IFCLINEARVELOCITYMEASURE(5.),#92",
    );
    let bad = append_records(
        &base,
        "#90=IFCDERIVEDUNITELEMENT(#3,2);\n\
         #92=IFCDERIVEDUNIT((#90),.LINEARVELOCITYUNIT.,$);",
    );
    let (properties, _, _) = payload_tables(&bad);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "unreadable");
    assert_eq!(scale_at(&properties, row), None);

    let good = append_records(
        &base,
        "#90=IFCDERIVEDUNITELEMENT(#3,1);\n\
         #91=IFCDERIVEDUNITELEMENT(#7,-1);\n\
         #92=IFCDERIVEDUNIT((#90,#91),.LINEARVELOCITYUNIT.,$);",
    );
    let (properties, _, _) = payload_tables(&good);
    let row = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, row), "declared");
    assert!((scale_at(&properties, row).expect("mm/s scale") - 0.001).abs() < 1e-12);
}

#[test]
fn issue_15311_coderabbit_declares_and_voids_preserve_project_ownership() {
    let ifc = append_records(
        MIXED_UNITS_IFC,
        "#90=IFCPROPERTYSINGLEVALUE('DeclaredTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #91=IFCPROPERTYSET('PsetType0000000000001',$,'Pset_TypeOnly',$,(#90));\n\
         #92=IFCWALLTYPE('TypeOnly0000000000001',$,'UnusedWallType',$,$,(#91),$,$,$,.STANDARD.);\n\
         #93=IFCRELDECLARES('Decl00000000000000001',$,$,$,#1,(#92));\n\
         #94=IFCQUANTITYLENGTH('OpeningWidth',$,$,900.);\n\
         #95=IFCELEMENTQUANTITY('QsetOpen0000000000001',$,'Qto_Opening',$,$,(#94));\n\
         #96=IFCOPENINGELEMENT('Open00000000000000001',$,'Opening',$,$,$,$,$,$);\n\
         #97=IFCRELDEFINESBYPROPERTIES('RelOpen00000000000001',$,$,$,(#96),#95);\n\
         #98=IFCRELVOIDSELEMENT('Void00000000000000001',$,$,$,#10,#96);",
    );
    let (properties, quantities, _) = payload_tables(&ifc);
    let type_row = row_named(&properties, "property_name", "DeclaredTypeWidth");
    assert_eq!(status_at(&properties, type_row), "declared");
    assert_eq!(scale_at(&properties, type_row), Some(0.001));
    assert_eq!(symbol_at(&properties, type_row).as_deref(), Some("mm"));

    let opening_row = row_named(&quantities, "quantity_name", "OpeningWidth");
    assert_eq!(status_at(&quantities, opening_row), "declared");
    assert_eq!(scale_at(&quantities, opening_row), Some(0.001));
    assert_eq!(symbol_at(&quantities, opening_row).as_deref(), Some("mm"));
}

#[test]
fn issue_15311_review_project_library_units_override_or_inherit_parent_context() {
    // Project #50 is in metres (#51); library #216 declares millimetres (#2);
    // library #217 declares no units ($) and inherits #50 (metres);
    // nested library #218 ($) inside #216 (mm) inherits #216 (mm);
    // nested library #219 (mm) inside #217 ($) overrides with mm;
    // library #220 has a dangling UnitsInContext (#99999) and must stay unreadable.
    let ifc = append_records(
        MIXED_UNITS_IFC,
        "#216=IFCPROJECTLIBRARY('LibMm0000000000000001',$,'LibMm',$,$,$,$,$,#2);\n\
         #217=IFCPROJECTLIBRARY('LibNo0000000000000001',$,'LibNoUnits',$,$,$,$,$,$);\n\
         #218=IFCPROJECTLIBRARY('LibIn0000000000000001',$,'LibNestedNoUnits',$,$,$,$,$,$);\n\
         #219=IFCPROJECTLIBRARY('LibOv0000000000000001',$,'LibNestedMm',$,$,$,$,$,#2);\n\
         #220=IFCPROJECTLIBRARY('LibBd0000000000000001',$,'LibBadUnits',$,$,$,$,$,#99999);\n\
         #230=IFCRELDECLARES('DeclLib00000000000001',$,$,$,#50,(#216,#217,#220));\n\
         #231=IFCRELDECLARES('DeclLib00000000000002',$,$,$,#216,(#218));\n\
         #232=IFCRELDECLARES('DeclLib00000000000003',$,$,$,#217,(#219));\n\
         #240=IFCWALLTYPE('TypeLibMm000000000001',$,'TMm',$,$,$,$,$,$,.STANDARD.);\n\
         #241=IFCWALLTYPE('TypeLibNo000000000001',$,'TNo',$,$,$,$,$,$,.STANDARD.);\n\
         #242=IFCWALLTYPE('TypeLibIn000000000001',$,'TIn',$,$,$,$,$,$,.STANDARD.);\n\
         #243=IFCWALLTYPE('TypeLibOv000000000001',$,'TOv',$,$,$,$,$,$,.STANDARD.);\n\
         #244=IFCWALLTYPE('TypeLibBd000000000001',$,'TBd',$,$,$,$,$,$,.STANDARD.);\n\
         #233=IFCRELDECLARES('DeclTyp00000000000001',$,$,$,#216,(#240));\n\
         #234=IFCRELDECLARES('DeclTyp00000000000002',$,$,$,#217,(#241));\n\
         #235=IFCRELDECLARES('DeclTyp00000000000003',$,$,$,#218,(#242));\n\
         #236=IFCRELDECLARES('DeclTyp00000000000004',$,$,$,#219,(#243));\n\
         #237=IFCRELDECLARES('DeclTyp00000000000005',$,$,$,#220,(#244));\n\
         #250=IFCPROPERTYSINGLEVALUE('LibOwnUnitsWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #251=IFCPROPERTYSINGLEVALUE('LibNoUnitsWidth',$,IFCLENGTHMEASURE(2.),$);\n\
         #252=IFCPROPERTYSINGLEVALUE('NestedInheritLibWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #253=IFCPROPERTYSINGLEVALUE('NestedOverrideLibWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #254=IFCPROPERTYSINGLEVALUE('LibBadUnitsWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #260=IFCPROPERTYSET('PsLib0000000000000001',$,'Pset_Lib1',$,(#250));\n\
         #261=IFCPROPERTYSET('PsLib0000000000000002',$,'Pset_Lib2',$,(#251));\n\
         #262=IFCPROPERTYSET('PsLib0000000000000003',$,'Pset_Lib3',$,(#252));\n\
         #263=IFCPROPERTYSET('PsLib0000000000000004',$,'Pset_Lib4',$,(#253));\n\
         #264=IFCPROPERTYSET('PsLib0000000000000005',$,'Pset_Lib5',$,(#254));\n\
         #270=IFCRELDEFINESBYPROPERTIES('RlLib0000000000000001',$,$,$,(#240),#260);\n\
         #271=IFCRELDEFINESBYPROPERTIES('RlLib0000000000000002',$,$,$,(#241),#261);\n\
         #272=IFCRELDEFINESBYPROPERTIES('RlLib0000000000000003',$,$,$,(#242),#262);\n\
         #273=IFCRELDEFINESBYPROPERTIES('RlLib0000000000000004',$,$,$,(#243),#263);\n\
         #274=IFCRELDEFINESBYPROPERTIES('RlLib0000000000000005',$,$,$,(#244),#264);",
    );
    let (properties, _, _) = payload_tables(&ifc);

    for (name, expected_status, expected_scale, expected_symbol) in [
        ("LibOwnUnitsWidth", "declared", Some(0.001), Some("mm")),
        ("LibNoUnitsWidth", "declared", Some(1.0), Some("m")),
        ("NestedInheritLibWidth", "declared", Some(0.001), Some("mm")),
        ("NestedOverrideLibWidth", "declared", Some(0.001), Some("mm")),
        ("LibBadUnitsWidth", "unreadable", None, None),
    ] {
        let row = row_named(&properties, "property_name", name);
        assert_eq!(status_at(&properties, row), expected_status, "{name}");
        assert_eq!(scale_at(&properties, row), expected_scale, "{name}");
        assert_eq!(symbol_at(&properties, row).as_deref(), expected_symbol, "{name}");
    }
}

#[test]
fn issue_15311_review_conflicting_type_declaration_and_occurrence_is_unknown() {
    let ifc = append_records(
        MIXED_UNITS_IFC,
        "#90=IFCPROPERTYSINGLEVALUE('ConflictTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #91=IFCPROPERTYSET('PsetConf0000000000001',$,'Pset_ConflictType',$,(#90));\n\
         #92=IFCWALLTYPE('TypeConf0000000000001',$,'ConflictingWallType',$,$,(#91),$,$,$,.STANDARD.);\n\
         #93=IFCRELDECLARES('DeclConf0000000000001',$,$,$,#1,(#92));\n\
         #94=IFCRELDEFINESBYTYPE('RdbtConf0000000000001',$,$,$,(#60),#92);\n\
         #95=IFCPROPERTYSINGLEVALUE('DualDeclTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #96=IFCPROPERTYSET('PsetDual0000000000001',$,'Pset_DualDecl',$,(#95));\n\
         #97=IFCWALLTYPE('TypeDual0000000000001',$,'DualDeclWallType',$,$,(#96),$,$,$,.STANDARD.);\n\
         #98=IFCRELDECLARES('DeclDual0000000000001',$,$,$,#1,(#97));\n\
         #99=IFCRELDECLARES('DeclDual0000000000002',$,$,$,#50,(#97));\n\
         #100=IFCRELDEFINESBYTYPE('RdbtDual0000000000001',$,$,$,(#60),#97);",
    );
    let (properties, _, _) = payload_tables(&ifc);
    for name in ["ConflictTypeWidth", "DualDeclTypeWidth"] {
        let row = row_named(&properties, "property_name", name);
        assert_eq!(status_at(&properties, row), "unknown", "{name}");
        assert_eq!(scale_at(&properties, row), None, "{name}");
        assert_eq!(symbol_at(&properties, row), None, "{name}");
    }
}

#[test]
fn issue_15311_review_shared_assignment_and_orphan_library_preserve_declared_units() {
    // 1. Library #216 shares #2 (IfcUnitAssignment) with project #1, declares type #240,
    //    and occurrence #10 sits in project #1 -> same unit assignment, must stay declared.
    // 2. Orphan `$` library #217 has no parent (and even names #1 as a child, like
    //    wall-with-opening-and-window.ifc): type #241 with occurrence #10 uses project #1;
    //    unused type #242 stays unknown.
    // 3. Library #218 (mm, #2) hangs under m project #50 via IfcRelAggregates only;
    //    `$` sub-library #219 declared inside #218 inherits #218's mm, not #50's m.
    let ifc = append_records(
        MIXED_UNITS_IFC,
        "#216=IFCPROJECTLIBRARY('LibSh0000000000000001',$,'LibShared',$,$,$,$,$,#2);\n\
         #217=IFCPROJECTLIBRARY('LibOr0000000000000001',$,'LibOrphan',$,$,$,$,$,$);\n\
         #218=IFCPROJECTLIBRARY('LibAg0000000000000001',$,'LibAggMm',$,$,$,$,$,#2);\n\
         #219=IFCPROJECTLIBRARY('LibSb0000000000000001',$,'LibSubNoUnits',$,$,$,$,$,$);\n\
         #230=IFCRELDECLARES('DeclSh000000000000001',$,$,$,#1,(#216));\n\
         #231=IFCRELAGGREGATES('AggLib000000000000001',$,$,$,#50,(#218));\n\
         #232=IFCRELDECLARES('DeclSub00000000000001',$,$,$,#218,(#219));\n\
         #240=IFCWALLTYPE('TypeSh000000000000001',$,'TShared',$,$,(#260),$,$,$,.STANDARD.);\n\
         #241=IFCWALLTYPE('TypeOrU00000000000001',$,'TOrphanUsed',$,$,(#261),$,$,$,.STANDARD.);\n\
         #242=IFCWALLTYPE('TypeOrN00000000000001',$,'TOrphanUnused',$,$,(#262),$,$,$,.STANDARD.);\n\
         #243=IFCWALLTYPE('TypeAg000000000000001',$,'TAggSub',$,$,(#263),$,$,$,.STANDARD.);\n\
         #233=IFCRELDECLARES('DeclTSh00000000000001',$,$,$,#216,(#240));\n\
         #234=IFCRELDECLARES('DeclTOr00000000000001',$,$,$,#217,(#1,#241,#242));\n\
         #235=IFCRELDECLARES('DeclTAg00000000000001',$,$,$,#219,(#243));\n\
         #236=IFCRELDEFINESBYTYPE('RdbtSh000000000000001',$,$,$,(#10),#240);\n\
         #237=IFCRELDEFINESBYTYPE('RdbtOr000000000000001',$,$,$,(#10),#241);\n\
         #250=IFCPROPERTYSINGLEVALUE('SharedAssignmentTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #251=IFCPROPERTYSINGLEVALUE('OrphanLibUsedTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #252=IFCPROPERTYSINGLEVALUE('OrphanLibUnusedTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #253=IFCPROPERTYSINGLEVALUE('AggregatedLibSubTypeWidth',$,IFCLENGTHMEASURE(200.),$);\n\
         #260=IFCPROPERTYSET('PsSh00000000000000001',$,'Pset_Shared',$,(#250));\n\
         #261=IFCPROPERTYSET('PsOrU0000000000000001',$,'Pset_OrphanUsed',$,(#251));\n\
         #262=IFCPROPERTYSET('PsOrN0000000000000001',$,'Pset_OrphanUnused',$,(#252));\n\
         #263=IFCPROPERTYSET('PsAg00000000000000001',$,'Pset_AggSub',$,(#253));",
    );
    let (properties, _, _) = payload_tables(&ifc);

    for (name, expected_status, expected_scale, expected_symbol) in [
        ("SharedAssignmentTypeWidth", "declared", Some(0.001), Some("mm")),
        ("OrphanLibUsedTypeWidth", "declared", Some(0.001), Some("mm")),
        ("OrphanLibUnusedTypeWidth", "unknown", None, None),
        ("AggregatedLibSubTypeWidth", "declared", Some(0.001), Some("mm")),
    ] {
        let row = row_named(&properties, "property_name", name);
        assert_eq!(status_at(&properties, row), expected_status, "{name}");
        assert_eq!(scale_at(&properties, row), expected_scale, "{name}");
        assert_eq!(symbol_at(&properties, row).as_deref(), expected_symbol, "{name}");
    }
}

#[test]
fn issue_15311_review_offset_unit_with_wrong_dimensions_is_unreadable() {
    let base = MIXED_UNITS_IFC.replace(
        "IFCLENGTHMEASURE(5.),#6",
        "IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#92",
    );
    for unit_decl in [
        "#92=IFCCONVERSIONBASEDUNIT(#89,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#91);",
        "#92=IFCCONVERSIONBASEDUNITWITHOFFSET(#89,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#91,255.372222222222);",
    ] {
        let ifc = append_records(
            &base,
            &format!(
                "#89=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
                 #90=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n\
                 #91=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.555555555555556),#90);\n\
                 {unit_decl}"
            ),
        );
        let (properties, _, _) = payload_tables(&ifc);
        let row = row_named(&properties, "property_name", "OwnMetreHeight");
        assert_eq!(status_at(&properties, row), "unreadable");
        assert_eq!(scale_at(&properties, row), None);
        assert_eq!(symbol_at(&properties, row), None);
    }
}

#[test]
fn issue_15311_derived_unit_cannot_drop_an_unnamed_component() {
    for unit in [
        "#91=IFCCONVERSIONBASEDUNIT(#86,.THERMODYNAMICTEMPERATUREUNIT.,' ',#88);",
        "#91=IFCCONVERSIONBASEDUNITWITHOFFSET(#86,.THERMODYNAMICTEMPERATUREUNIT.,$,#88,459.67);",
    ] {
        let (status, scale, symbol) = thermal_transmittance(unit);
        assert_eq!(status, "unreadable");
        assert_eq!(scale, None);
        assert_eq!(symbol, None);
    }
}

#[test]
fn issue_15311_ratio_and_count_cannot_be_measured_in_metres() {
    for measure in ["IFCRATIOMEASURE", "IFCPOSITIVERATIOMEASURE", "IFCNORMALISEDRATIOMEASURE", "IFCCOUNTMEASURE"] {
        let ifc = MIXED_UNITS_IFC
            .replace("IFCLENGTHMEASURE(5.),#6", &format!("{measure}(0.5),#6"))
            .replace("IFCQUANTITYLENGTH('OwnMetre',$,#6,5.)", "IFCQUANTITYCOUNT('Items',$,#6,5.)");
        let (properties, quantities, _) = payload_tables(&ifc);
        for (table, column, name) in [
            (&properties, "property_name", "OwnMetreHeight"),
            (&quantities, "quantity_name", "Items"),
        ] {
            let row = row_named(table, column, name);
            assert_eq!(status_at(table, row), "unreadable", "{measure} {name}");
            assert_eq!(scale_at(table, row), None);
            assert_eq!(symbol_at(table, row), None);
        }
    }
}

#[test]
fn issue_15311_sets_declared_directly_take_their_context_units() {
    let ifc = MIXED_UNITS_IFC.lines()
        .filter(|line| !line.starts_with("#47=") && !line.starts_with("#48="))
        .collect::<Vec<_>>().join("\n");
    let ifc = append_records(&ifc, "#99=IFCRELDECLARES('Decl000000000000000001',$,$,$,#1,(#20,#30));");
    let (properties, quantities, _) = payload_tables(&ifc);
    for (table, column, name) in [
        (&properties, "property_name", "ProjectHeight"),
        (&quantities, "quantity_name", "HeightMm"),
    ] {
        let row = row_named(table, column, name);
        assert_eq!(status_at(table, row), "declared");
        assert_eq!(scale_at(table, row), Some(0.001));
    }
}

#[test]
fn issue_15311_ph_rejects_length_but_context_dependent_measure_keeps_it() {
    let ifc = MIXED_UNITS_IFC
        .replace("IFCLENGTHMEASURE(5.),#6", "IFCPHMEASURE(7.),#6")
        .replace("IFCLENGTHMEASURE(3000.),$", "IFCCONTEXTDEPENDENTMEASURE(7.),#6");
    let (properties, _, _) = payload_tables(&ifc);
    let context = row_named(&properties, "property_name", "ProjectHeight");
    assert_eq!(status_at(&properties, context), "declared");
    assert_eq!(scale_at(&properties, context), Some(1.0));
    assert_eq!(symbol_at(&properties, context).as_deref(), Some("m"));

    let ph = row_named(&properties, "property_name", "OwnMetreHeight");
    assert_eq!(status_at(&properties, ph), "unreadable");
    assert_eq!(scale_at(&properties, ph), None);
    assert_eq!(symbol_at(&properties, ph), None);
}
