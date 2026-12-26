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
