// SPDX-License-Identifier: MPL-2.0

use super::step_file;
use ifc_lite_core::EntityDecoder;
use proptest::prelude::*;
use std::fmt::Write;

proptest! {
    #![proptest_config(super::config())]

    // #1367: units declared at the end of a file also apply when streaming is
    // still holding an index of just the opening records.
    #[test]
    fn conversion_scale_survives_partial_index_and_si_prefix(
        (prefix, scale) in proptest::sample::select(vec![("$", 1.0), (".MILLI.", 0.001), (".CENTI.", 0.01), (".KILO.", 1000.0)]),
        factor in 1u32..1000,
        coordinate in -1000i32..1000,
    ) {
        use ifc_lite_core::project_units::UnitScales;
        let mut records = format!(
            "#1=IFCPROJECT('0000000000000000000000',$,$,$,$,$,$,(),#2);\n\
             #2=IFCUNITASSIGNMENT((#3));\n#10=IFCCARTESIANPOINT(({coordinate}.));\n"
        );
        let prefix_file = step_file("IFC4", &records);
        write!(records,
            "#3=IFCCONVERSIONBASEDUNIT(#4,.LENGTHUNIT.,'Test unit',#5);\n\
             #4=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
             #5=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({factor}.),#6);\n\
             #6=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);"
        ).unwrap();
        let file = step_file("IFC4", &records);
        let index = ifc_lite_core::build_entity_index(&prefix_file);
        let mut decoder = EntityDecoder::with_index(&file, index);
        let resolved = UnitScales::resolve(file.as_bytes(), None, &mut decoder);
        prop_assert_eq!(resolved.project_id, Some(1));
        prop_assert_eq!(resolved.length_unit_refused, None);
        prop_assert!((resolved.length_unit_scale - f64::from(factor) * scale).abs() < 1e-9);
    }
}
