// SPDX-License-Identifier: MPL-2.0
//! Unit tests for cross-unit and cross-schema content-key normalisation.

use super::{factors_for_models, normalize_record, UnitFactors};
use super::super::super::units::{resolve_model_modes, UnitReconciliation};
use super::super::super::MergedModel;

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
    let mm_to_m = UnitFactors { length: 0.001, area: 1e-6, volume: 1e-9 };

    let door = normalize_record(
        b"#20=IFCDOOR('3333333333333333333333',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);",
        "IFC4",
        "IFC4",
        mm_to_m,
    )
    .expect("door normalizes");
    assert_eq!(
        std::str::from_utf8(&door).unwrap(),
        "#20=IFCDOOR('3333333333333333333333',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);"
    );

    let qty = normalize_record(
        b"#30=IFCQUANTITYLENGTH('Height',$,$,2100.,$);",
        "IFC4",
        "IFC4",
        mm_to_m,
    )
    .expect("quantity normalizes");
    assert_eq!(
        std::str::from_utf8(&qty).unwrap(),
        "#30=IFCQUANTITYLENGTH('Height',$,$,2.1,$);"
    );

    // Explicit unit override (#99) suppresses project-unit rescaling of the value.
    let qty_override = normalize_record(
        b"#31=IFCQUANTITYLENGTH('Height',$,#99,2100.,$);",
        "IFC4",
        "IFC4",
        mm_to_m,
    )
    .expect("unit-overridden quantity preserves its explicit-unit value");
    assert_eq!(
        std::str::from_utf8(&qty_override).unwrap(),
        "#31=IFCQUANTITYLENGTH('Height',$,#99,2100.,$);"
    );

    let prop = normalize_record(
        b"#40=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(2100.),$);",
        "IFC4",
        "IFC4",
        mm_to_m,
    )
    .expect("property normalizes");
    assert_eq!(
        std::str::from_utf8(&prop).unwrap(),
        "#40=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(2.1),$);"
    );
}
