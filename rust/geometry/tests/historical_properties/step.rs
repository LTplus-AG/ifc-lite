// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::parser::EntityScanner;
use ifc_lite_core::schema_family::SchemaFamily;
use ifc_lite_core::{AttributeValue, EntityDecoder};
use proptest::prelude::*;
use std::fmt::Write;

fn step_file(schema: &str, records: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{records}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn text_atom() -> impl Strategy<Value = (String, char)> {
    prop_oneof![
        (b' '..=b'~').prop_map(|byte| {
            let text = char::from(byte);
            let encoded = match text {
                '\'' => "''".into(),
                '\\' => r"\X\5C".into(),
                _ => text.to_string(),
            };
            (encoded, text)
        }),
        (0x20u8..=0x7e).prop_map(|byte| (
            format!(r"\PA\\S\{}", char::from(byte)),
            char::from(byte + 128)
        )),
        (0xa0u8..=0xff).prop_map(|byte| (format!(r"\X\{byte:02X}"), char::from(byte))),
        (0x400u32..=0x4ff)
            .prop_map(|cp| (format!(r"\X2\{cp:04X}\X0\"), char::from_u32(cp).unwrap())),
        (0x1f300u32..=0x1f6ff)
            .prop_map(|cp| (format!(r"\X4\{cp:08X}\X0\"), char::from_u32(cp).unwrap())),
    ]
}

proptest! {
    #![proptest_config(super::config())]

    // #2323, #7589: decoding text must not change where the next attribute begins.
    #[test]
    fn mixed_step_string_forms_preserve_text_and_record_boundaries(
        atoms in proptest::collection::vec(text_atom(), 0..20),
        id in 1u32..10_000,
    ) {
        // Two independently encoded apostrophes must remain two characters;
        // a PAGE directive with a quote operand must not end the literal.
        let mut literal = String::from(r"\X\27\X\27\PA\\S\'");
        let mut expected = String::from("''§");
        for (encoded, character) in atoms {
            literal.push_str(&encoded);
            expected.push(character);
        }
        let file = step_file("IFC4", &format!("#{id}=IFCPROPERTYSINGLEVALUE('{literal}',$,IFCINTEGER({id}),$);"));
        let mut decoder = EntityDecoder::new(&file);
        let value = decoder.decode_by_id(id).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(value.get_string(0), Some(expected.as_str()));
        prop_assert_eq!(value.get(2).and_then(AttributeValue::as_int), Some(i64::from(id)));
    }

    // #865, #3789: lexical trivia can contain tokens without changing the record.
    #[test]
    fn step_trivia_preserves_record_ids_and_typed_values(
        id in 1u32..1000,
        digits in 1i64..1000,
        trivia in proptest::sample::select(vec![" ", "\t\r\n", "/* #9999=IFCWALL(); ( */", "/* ; $# ) ' */\n"]),
        lowercase in any::<bool>(),
    ) {
        let (entity, value_type) = if lowercase {
            ("ifcpropertysinglevalue", "ifclengthmeasure")
        } else {
            ("IFCPROPERTYSINGLEVALUE", "IFCLENGTHMEASURE")
        };
        let file = step_file("IFC4", &format!(
            "#{id}{trivia}={trivia}{entity}{trivia}('a;#,()',$,{value_type}{trivia}(+{digits}.e-1),$){trivia};"
        ));
        let mut scanner = EntityScanner::new(&file);
        prop_assert_eq!(scanner.next_entity().map(|record| record.0), Some(id));
        prop_assert!(scanner.next_entity().is_none());
        let value = EntityDecoder::new(&file).decode_by_id(id).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let (name, value) = value.get(2).and_then(AttributeValue::as_typed)
            .ok_or_else(|| TestCaseError::fail("typed nominal value was lost"))?;
        prop_assert_eq!(name, "IFCLENGTHMEASURE");
        prop_assert_eq!(value.as_float(), Some(digits as f64 / 10.0));
    }

    // #3796: a list can have no members. Trivia before the closing
    // parenthesis cannot become an argument or invalidate the containing record.
    #[test]
    fn delimited_step_lists_preserve_empty_and_nonempty_members(
        ids in proptest::collection::vec(2u32..10_000, 0..8),
        trivia in proptest::sample::select(vec![" ", "\n\t", "/* () #0 */", "/* ' , */\r\n"]),
    ) {
        use ifc_lite_core::parser::{parse_entity, Token};
        let members = ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
        let record = format!("#1=IFCUNITASSIGNMENT(({trivia}{members}{trivia}));");
        let (_, _, values) = parse_entity(&record).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected = Token::List(ids.into_iter().map(Token::EntityRef).collect());
        prop_assert_eq!(values.as_slice(), &[expected]);
    }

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

    // #12080: a supported schema must win over an unrecognized identifier and
    // over a conflicting schema name inside an ordinary header string.
    #[test]
    fn schema_family_comes_from_declared_identifiers(
        (label, expected) in proptest::sample::select(vec![
            ("IFC2X3_TC1", SchemaFamily::Ifc2x3),
            ("IFC4_ADD2", SchemaFamily::Ifc4),
            ("IFC4X3_ADD2", SchemaFamily::Ifc4x3),
            ("IFC4X4_DEV_20250101", SchemaFamily::Ifc4x3),
        ]),
        lowercase in any::<bool>(),
        pad in 0usize..8,
    ) {
        let label = if lowercase { label.to_ascii_lowercase() } else { label.to_string() };
        let space = " ".repeat(pad);
        let file = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('IFC4'), '2;1');\n\
             FILE_SCHEMA(('UNKNOWN','{space}{label}{space}'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;"
        );
        prop_assert_eq!(SchemaFamily::detect(file.as_bytes()), Some(expected));
    }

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
