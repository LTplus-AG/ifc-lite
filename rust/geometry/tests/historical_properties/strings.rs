// SPDX-License-Identifier: MPL-2.0

use super::step_file;
use ifc_lite_core::EntityDecoder;
use proptest::prelude::*;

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
        let unit = id + 10_000;
        let file = step_file("IFC4", &format!("#{id}=IFCPROPERTYSINGLEVALUE('{literal}',$,IFCINTEGER({id}),#{unit});"));
        let mut decoder = EntityDecoder::new(&file);
        let value = decoder.decode_by_id(id).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(value.get_string(0), Some(expected.as_str()));
        prop_assert_eq!(value.get_ref(3), Some(unit));
    }

    // #7591: an unescaped stray apostrophe inside a record's string literal
    // must not invert scanner string state or swallow subsequent valid records.
    #[test]
    fn stray_apostrophe_recovers_subsequent_records(
        before_id in 10u32..50,
        bad_id in 51u32..100,
        after_count in 1u32..6,
        second_stray in any::<bool>(),
        word_a in "[A-Za-z]{1,6}",
        word_b in "[A-Za-z]{1,6}",
    ) {
        use ifc_lite_core::parser::EntityScanner;
        use std::fmt::Write;

        let mut records = format!(
            "#{before_id}=IFCWALL('ok0',$,'Before',$,$,$,$,$,$);\n\
             #{bad_id}=IFCWALL('bad1',$,'{word_a}'{word_b}',$,$,$,$,$,$);\n"
        );
        let mut expected_ids = vec![before_id];
        for i in 0..after_count {
            let id = 200 + i * 3;
            writeln!(records, "#{id}=IFCWALL('ok{i}',$,'After {i}',$,$,$,$,$,$);").unwrap();
            expected_ids.push(id);
        }
        if second_stray {
            writeln!(
                records,
                "#900=IFCWALL('bad2',$,'{word_b}'{word_a}',$,$,$,$,$,$);\n\
                 #901=IFCCARTESIANPOINT((1.,2.,3.));"
            )
            .unwrap();
            expected_ids.push(901);
        }
        let file = step_file("IFC4", &records);
        let mut scanner = EntityScanner::new(&file);
        let ids: Vec<u32> = std::iter::from_fn(|| scanner.next_entity().map(|e| e.0)).collect();
        for id in expected_ids {
            prop_assert!(ids.contains(&id), "scanner dropped valid record #{id}; got {ids:?}");
        }
    }
}
