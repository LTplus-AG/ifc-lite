// SPDX-License-Identifier: MPL-2.0

use super::step_file;
use ifc_lite_core::{AttributeValue, EntityDecoder};
use proptest::prelude::*;

proptest! {
    #![proptest_config(super::config())]

    // #7678: typed numeric values and Part 21 sentinels retain distinct meanings.
    #[test]
    fn decoded_attribute_slots_preserve_sentinels_and_numeric_kind(
        id in 1u32..1000,
        integer in -10_000i64..10_000,
        real in -10_000i32..10_000,
    ) {
        let file = step_file("IFC4", &format!(
            "#{id}=IFCPROPERTYSINGLEVALUE('size',$,IFCINTEGER({integer}),$);\n\
             #1000=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #1001=IFCPROPERTYSINGLEVALUE('length',$,IFCLENGTHMEASURE({real}.25),$);"
        ));
        let mut decoder = EntityDecoder::new(&file);
        let discrete = decoder.decode_by_id(id).unwrap();
        let unit = decoder.decode_by_id(1000).unwrap();
        let continuous = decoder.decode_by_id(1001).unwrap();

        prop_assert!(matches!(discrete.get(1), Some(AttributeValue::Null)));
        prop_assert!(matches!(unit.get(0), Some(AttributeValue::Derived)));
        prop_assert!(matches!(unit.get(2), Some(AttributeValue::Null)));
        prop_assert!(matches!(
            discrete.get(2).and_then(AttributeValue::as_typed),
            Some(("IFCINTEGER", AttributeValue::Integer(value))) if *value == integer
        ));
        let expected = f64::from(real) + if real < 0 { -0.25 } else { 0.25 };
        prop_assert!(matches!(
            continuous.get(2).and_then(AttributeValue::as_typed),
            Some(("IFCLENGTHMEASURE", AttributeValue::Float(value))) if *value == expected
        ));
    }
}
