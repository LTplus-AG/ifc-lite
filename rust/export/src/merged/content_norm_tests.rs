// SPDX-License-Identifier: MPL-2.0
//! Unit tests for cross-unit and cross-schema content-key normalisation.

use super::{factors_for_models, keyed_record, normalize_record, KeySource, UnitFactors};
use super::scale::format_scaled_real;
use super::super::super::units::{resolve_model_modes, UnitReconciliation};
use super::super::super::MergedModel;

/// Normalise `bytes` from an IFC4 model whose records are `model`, under `factors`.
fn normalize(bytes: &[u8], factors: UnitFactors) -> String {
    let src = KeySource { schema: "IFC4", target_schema: "IFC4", factors, record: &|_| None, time_scale: &|| None };
    String::from_utf8(normalize_record(bytes, &src).expect("normalizes").into_owned()).unwrap()
}

const MM_TO_M: UnitFactors = UnitFactors { length: 0.001, area: 1e-6, volume: 1e-9, mass_per_length: 1000.0, moment_of_inertia: 1e-12, section_modulus: 1e-9, warping_constant: 1e-18 };

const METRE_HEADER: &[u8] = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

const MILLI_HEADER: &[u8] = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

const METRE_SQMM_HEADER: &[u8] = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#2=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);\n\
#3=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);\n\
#4=IFCUNITASSIGNMENT((#1,#2,#3));\n\
#5=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#4);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

#[test]
fn equal_length_models_keep_identity_factors_even_with_different_area_volume_units() {
    let models = [
        MergedModel::new(METRE_HEADER),
        MergedModel::new(METRE_SQMM_HEADER),
    ];
    let norm_modes = resolve_model_modes(&models, UnitReconciliation::Normalize, 1.0);
    let norm_factors = factors_for_models(&models, &norm_modes, true);
    assert!(norm_factors[0].is_identity());
    assert!(norm_factors[1].is_identity(), "equal-length fast path must keep area/volume factors at 1");
}

#[test]
fn assume_shared_keeps_identity_factors_while_normalize_computes_ratio() {
    let models = [
        MergedModel::new(METRE_HEADER),
        MergedModel::new(MILLI_HEADER),
    ];
    let assume_modes = resolve_model_modes(&models, UnitReconciliation::AssumeShared, 1.0);
    let assume_factors = factors_for_models(&models, &assume_modes, false);
    assert!(assume_factors[0].is_identity());
    assert!(assume_factors[1].is_identity(), "assume-shared must not scale raw content");

    let norm_modes = resolve_model_modes(&models, UnitReconciliation::Normalize, 1.0);
    let norm_factors = factors_for_models(&models, &norm_modes, true);
    assert!(norm_factors[0].is_identity());
    assert!((norm_factors[1].length - 0.001).abs() < 1e-12);
    assert!((norm_factors[1].area - 1e-6).abs() < 1e-18);
    assert!((norm_factors[1].volume - 1e-9).abs() < 1e-21);
}

#[test]
fn normalize_record_scales_mm_door_quantity_and_property_into_metres() {
    let door = normalize(b"#20=IFCDOOR('3333333333333333333333',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);", MM_TO_M);
    assert_eq!(door, "#20=IFCDOOR('3333333333333333333333',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);");
    let qty = normalize(b"#30=IFCQUANTITYLENGTH('Height',$,$,2100.,$);", MM_TO_M);
    assert_eq!(qty, "#30=IFCQUANTITYLENGTH('Height',$,$,2.1,$);");
    // Explicit unit override (#99) suppresses project-unit rescaling of the value.
    let qty_override = normalize(b"#31=IFCQUANTITYLENGTH('Height',$,#99,2100.,$);", MM_TO_M);
    assert_eq!(qty_override, "#31=IFCQUANTITYLENGTH('Height',$,#99,2100.,$);");
    let prop = normalize(b"#40=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(2100.),$);", MM_TO_M);
    assert_eq!(prop, "#40=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(2.1),$);");
}

#[test]
fn exact_decimal_ties_round_away_from_zero_like_to_precision() {
    // 1234.619140625 is exactly representable: its 13th digit is a tie.
    assert_eq!(format_scaled_real(1234.619140625).as_deref(), Some("1234.61914063"));
    assert_eq!(format_scaled_real(-1234.619140625).as_deref(), Some("-1234.61914063"));
    assert_eq!(format_scaled_real(0.5).as_deref(), Some("0.5"));
    // 999999999999.5 rounds up into a new decade.
    assert_eq!(format_scaled_real(999_999_999_999.5).as_deref(), Some("1000000000000."));
    // Not a tie: the nearest double to 1.0000000000005 lies below it.
    assert_eq!(format_scaled_real(1.000_000_000_000_5).as_deref(), Some("1."));
    assert_eq!(format_scaled_real(2.1).as_deref(), Some("2.1"));
}

const MM_GRAM_HEADER: &[u8] = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#4=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);\n\
#2=IFCUNITASSIGNMENT((#1,#4));\n\
#3=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

#[test]
fn mass_per_length_scales_by_the_mass_ratio_over_the_length_ratio() {
    let models = [MergedModel::new(METRE_HEADER), MergedModel::new(MM_GRAM_HEADER), MergedModel::new(MILLI_HEADER)];
    let modes = resolve_model_modes(&models, UnitReconciliation::Normalize, 1.0);
    let factors = factors_for_models(&models, &modes, true);
    // 1 g/mm is 1 kg/m; 1 kg/mm is 1000 kg/m.
    assert!((factors[1].mass_per_length - 1.0).abs() < 1e-12, "{factors:?}");
    assert!((factors[2].mass_per_length - 1000.0).abs() < 1e-9, "{factors:?}");
    let line = b"#40=IFCPROPERTYSINGLEVALUE('LinearMass',$,IFCMASSPERLENGTHMEASURE(1.),$);";
    assert_eq!(normalize(line, factors[1]), "#40=IFCPROPERTYSINGLEVALUE('LinearMass',$,IFCMASSPERLENGTHMEASURE(1.),$);");
    assert_eq!(normalize(line, factors[2]), "#40=IFCPROPERTYSINGLEVALUE('LinearMass',$,IFCMASSPERLENGTHMEASURE(1000.),$);");
}

/// A wall type whose property set holds one enumerated length selection `value`,
/// from an enumeration of `values` in `unit` (`$` inherits the project unit).
fn wall_type_key(value: &str, values: &str, unit: &str, factors: UnitFactors) -> Option<String> {
    let records = [
        format!("#5=IFCPROPERTYENUMERATION('Widths',({values}),{unit});"),
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);".to_owned(),
        format!("#7=IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLENGTHMEASURE({value})),#5);"),
        "#8=IFCPROPERTYSET('2222222222222222222222',$,'Pset_Own',$,(#7));".to_owned(),
        "#9=IFCWALLTYPE('1111111111111111111111',$,'WT',$,$,(#8),$,$,$,.STANDARD.);".to_owned(),
    ];
    let record = |id: u32| records.iter().find(|r| r.starts_with(&format!("#{id}="))).map(String::as_bytes);
    let src = KeySource { schema: "IFC4", target_schema: "IFC4", factors, record: &record, time_scale: &|| None };
    keyed_record(record(9).unwrap(), &src)
}

#[test]
fn an_enumerated_selection_with_an_explicit_unit_keys_unscaled_12720() {
    // The primary (metre) selects 1., the millimetre copy 1000.: emission writes both raw,
    // as the enumeration declares millimetres, so the edited type must not key as the primary.
    let mm = "IFCLENGTHMEASURE(1000.),IFCLENGTHMEASURE(2000.)";
    let primary = wall_type_key("1.", mm, "#6", UnitFactors::IDENTITY);
    let edited = wall_type_key("1000.", mm, "#6", MM_TO_M);
    assert!(primary.is_some() && edited.is_some());
    assert_ne!(primary, edited, "an explicit-unit selection must not be rescaled into a match");
    assert_eq!(edited, wall_type_key("1000.", mm, "#6", UnitFactors::IDENTITY));
    // A selection inheriting the project unit still scales: 1000 mm is 1 m.
    let m = "IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(2.)";
    assert_eq!(wall_type_key("1000.", mm, "$", MM_TO_M), wall_type_key("1.", m, "$", UnitFactors::IDENTITY));
}

#[test]
fn declared_profile_units_match_typescript_content_keys_12720() {
    #[derive(serde::Deserialize)]
    struct Record {
        source: String,
        expected: String,
    }

    #[derive(serde::Deserialize)]
    struct Fixture {
        primary: Vec<String>,
        secondary: Vec<String>,
        records: Vec<Record>,
    }

    fn file(lines: &[String]) -> String {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
            lines.join("\n")
        )
    }

    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../tests/fixtures/merged_content_scale_parity_vectors.json"
    )).unwrap();
    let primary = file(&fixture.primary);
    let secondary = file(&fixture.secondary);
    let models = [MergedModel::new(primary.as_bytes()), MergedModel::new(secondary.as_bytes())];
    let modes = resolve_model_modes(&models, UnitReconciliation::Normalize, 1.0);
    let factors = factors_for_models(&models, &modes, true);
    let src = KeySource {
        schema: "IFC2X3", target_schema: "IFC2X3", factors: factors[1],
        record: &|_| None, time_scale: &|| None,
    };
    let target = KeySource { factors: factors[0], ..src };
    for record in &fixture.records {
        let expected = keyed_record(record.expected.as_bytes(), &target).expect("verifiable target");
        assert_eq!(keyed_record(record.source.as_bytes(), &src).as_deref(), Some(expected.as_str()), "{}", record.source);
    }

    // The fixture declares an area unit of 0.0002 m². Only AreaValue changes.
    let area = keyed_record(b"#19=IFCQUANTITYAREA('Area',$,$,15000.);", &src)
        .expect("verifiable area");
    let edited_area = keyed_record(b"#19=IFCQUANTITYAREA('Area',$,$,20000.);", &src)
        .expect("verifiable edited area");
    assert_ne!(area, edited_area, "distinct AreaValue values must produce distinct keys");
    assert_eq!(area, "#=IFCQUANTITYAREA('Area',$,$,3);");
}

#[test]
fn unresolved_area_and_volume_scales_keep_inherited_quantities_unverified_12720() {
    for (unit, quantity, value) in [
        ("AREAUNIT", "IFCQUANTITYAREA", "1000000."),
        ("VOLUMEUNIT", "IFCQUANTITYVOLUME", "1000000000."),
    ] {
        let mm = std::str::from_utf8(MILLI_HEADER).unwrap()
            .replace("#2=IFCUNITASSIGNMENT((#1));", &format!(
                "#2=IFCUNITASSIGNMENT((#1,#40));\n#40=IFCCONVERSIONBASEDUNIT(*,.{unit}.,'unknown',#41);"
            ));
        let models = [MergedModel::new(METRE_HEADER), MergedModel::new(mm.as_bytes())];
        let modes = resolve_model_modes(&models, UnitReconciliation::Normalize, 1.0);
        let factors = factors_for_models(&models, &modes, true)[1];
        let src = KeySource { schema: "IFC4", target_schema: "IFC4", factors, record: &|_| None, time_scale: &|| None };
        let line = format!("#20={quantity}('Net',$,$,{value},$);");
        assert!(normalize_record(line.as_bytes(), &src).is_none(), "{unit}");
    }
}

#[test]
fn nonzero_length_that_scales_to_zero_is_unverified_12720() {
    let src = KeySource { schema: "IFC4", target_schema: "IFC4", factors: MM_TO_M, record: &|_| None, time_scale: &|| None };
    assert!(normalize_record(b"#20=IFCCARTESIANPOINT((1.E-323,0.));", &src).is_none());
    assert_eq!(normalize(b"#20=IFCCARTESIANPOINT((0.,0.));", MM_TO_M), "#20=IFCCARTESIANPOINT((0.,0.));");
}

#[test]
fn ifc2x3_space_program_uses_its_area_slots_for_the_key_12720() {
    let src = KeySource { schema: "IFC2X3", target_schema: "IFC2X3", factors: MM_TO_M, record: &|_| None, time_scale: &|| None };
    let line = b"#10=IFCSPACEPROGRAM('program000000000000000',$,'Program',$,$,'P',2000000.,$,$,$);";
    let expected = b"#10=IFCSPACEPROGRAM('program000000000000000',$,'Program',$,$,'P',2.,$,$,$);";
    assert_eq!(normalize_record(line, &src).unwrap().as_ref(), expected);
}
