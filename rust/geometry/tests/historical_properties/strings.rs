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
}
