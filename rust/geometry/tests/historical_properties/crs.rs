// SPDX-License-Identifier: MPL-2.0

use super::step_file;
use ifc_lite_core::{parser::EntityScanner, EntityDecoder};
use proptest::prelude::*;

proptest! {
    #![proptest_config(super::config())]

    // #12421: a projected CRS set opts in to its own WKT description by
    // naming WKT. Ordinary metadata must leave an existing definition intact.
    #[test]
    fn coordinate_operation_keeps_the_effective_crs_definition(
        east in 100u32..100_000,
        north in 100u32..100_000,
        label in "[A-Z]{1,8}",
        has_wkt in any::<bool>(),
    ) {
        use ifc_lite_core::{georef::GeoRefExtractor, IfcType};
        let native = format!(r#"PROJCRS["Native {label}"]"#);
        let projected = format!(r#"PROJCRS["Projected {label}"]"#);
        let (name, expected) = if has_wkt { ("WKT", &projected) } else { ("EPSG:25832", &native) };
        let file = step_file("IFC4X3_ADD2", &format!(
            "#1=IFCPROJECTEDCRS('',$,$,$,$,$,$);\n\
             #2=IFCWELLKNOWNTEXT('{native}',#1);\n\
             #3=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE({east}.),$);\n\
             #4=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE({north}.),$);\n\
             #5=IFCPROPERTYSET('0000000000000000000001',$,'ePSet_MapConversion',$,(#3,#4));\n\
             #6=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('{name}'),$);\n\
             #7=IFCPROPERTYSINGLEVALUE('Description',$,IFCTEXT('{projected}'),$);\n\
             #8=IFCPROPERTYSET('0000000000000000000002',$,'ePSet_ProjectedCRS',$,(#6,#7));"
        ));
        let mut scanner = EntityScanner::new(&file);
        let entities = std::iter::from_fn(|| scanner.next_entity())
            .map(|(id, name, _, _)| (id, IfcType::from_str(name)))
            .collect::<Vec<_>>();
        let (georef, details) = GeoRefExtractor::extract_with_details(&mut EntityDecoder::new(&file), &entities)
            .map_err(|e| TestCaseError::fail(e.to_string()))?
            .ok_or_else(|| TestCaseError::fail("map conversion was lost"))?;
        prop_assert_eq!(georef.eastings, f64::from(east));
        prop_assert_eq!(georef.northings, f64::from(north));
        prop_assert_eq!(details.well_known_text.as_deref(), Some(expected.as_str()));
    }
}
