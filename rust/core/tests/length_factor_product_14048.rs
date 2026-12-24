// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A conversion factor times its component's prefix can leave the double range
//! although both parts are in it (#14048). Geometry refuses the product as it
//! refuses a factor that is out of range on its own.

use ifc_lite_core::{resolve_length_unit, EntityDecoder, LengthUnit};

fn unit_of(value: &str, prefix: &str) -> LengthUnit {
    let file = format!(
        "ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n\
         #1=IFCPROJECT('guid',$,'P',$,$,$,$,$,#2);\n\
         #2=IFCUNITASSIGNMENT((#3));\n\
         #3=IFCCONVERSIONBASEDUNIT(#4,.LENGTHUNIT.,'CUSTOM_UNIT',#5);\n\
         #4=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
         #5=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({value}),#6);\n\
         #6=IFCSIUNIT(*,.LENGTHUNIT.,.{prefix}.,.METRE.);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    );
    resolve_length_unit(&mut EntityDecoder::new(&file), 1).unwrap()
}

#[test]
fn a_product_past_the_double_range_is_refused_for_geometry() {
    let unit = unit_of("1.E308", "KILO");
    assert_eq!(unit.unusable_factor, Some(5));
    assert!(unit.for_geometry().is_err());
    // Data readers keep the overflow, as for a factor of 1.E400.
    assert_eq!(unit.scale, f64::INFINITY);
}

#[test]
fn a_product_that_rounds_to_zero_is_refused_for_geometry() {
    let unit = unit_of("1.E-320", "ATTO");
    assert_eq!(unit.unusable_factor, Some(5));
    assert!(unit.for_geometry().is_err());
    assert_eq!(unit.scale, 1.0);
}

#[test]
fn an_ordinary_product_is_usable() {
    let unit = unit_of("25.4", "MILLI");
    assert_eq!(unit.unusable_factor, None);
    assert!((unit.scale - 0.0254).abs() < 1e-15);
}
