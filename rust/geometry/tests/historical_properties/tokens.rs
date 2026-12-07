// SPDX-License-Identifier: MPL-2.0

use super::step_file;
use ifc_lite_core::parser::{parse_entity, EntityScanner, Token};
use proptest::prelude::*;

proptest! {
    #![proptest_config(super::config())]

    // #865, #3789: lexical trivia can contain tokens without changing the record.
    #[test]
    fn step_trivia_preserves_record_ids_and_typed_values(
        id in 1u32..1000,
        digits in 1i64..1000,
        trivia in proptest::array::uniform5(proptest::sample::select(vec![
            " ", "\t\r\n", "/* #9999=IFCWALL(); ( */", "/* ; $# ) ' */\n",
        ])),
        lowercase in any::<bool>(),
    ) {
        let (entity, value_type) = if lowercase {
            ("ifcpropertysinglevalue", "ifclengthmeasure")
        } else {
            ("IFCPROPERTYSINGLEVALUE", "IFCLENGTHMEASURE")
        };
        let [before_eq, after_eq, before_args, before_value, before_end] = trivia;
        let file = step_file("IFC4", &format!(
            "#{id}{before_eq}={after_eq}{entity}{before_args}('a;#,()',$,{value_type}{before_value}(+{digits}.e-1),$){before_end};"
        ));
        let mut scanner = EntityScanner::new(&file);
        let (found, _, start, end) = scanner.next_entity()
            .ok_or_else(|| TestCaseError::fail("scanner lost the record"))?;
        prop_assert_eq!(found, id);
        prop_assert!(scanner.next_entity().is_none());
        let (_, _, values) = parse_entity(&file.as_bytes()[start..end])
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let Some(Token::TypedValue(name, arguments)) = values.get(2) else {
            return Err(TestCaseError::fail("tokenizer lost the typed value"));
        };
        prop_assert!(name.eq_ignore_ascii_case(b"IFCLENGTHMEASURE"));
        prop_assert_eq!(arguments.as_slice(), &[Token::Float(digits as f64 / 10.0)]);
    }

    // #3796: a list can have no members. Trivia before the closing
    // parenthesis cannot become an argument or invalidate the containing record.
    #[test]
    fn delimited_step_lists_preserve_empty_and_nonempty_members(
        ids in proptest::collection::vec(2u32..10_000, 0..8),
        trivia in proptest::sample::select(vec![" ", "\n\t", "/* () #0 */", "/* ' , */\r\n"]),
    ) {
        let members = ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
        let record = format!("#1=IFCUNITASSIGNMENT(({trivia}{members}{trivia}));");
        let (_, _, values) = parse_entity(&record).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected = Token::List(ids.into_iter().map(Token::EntityRef).collect());
        prop_assert_eq!(values.as_slice(), &[expected]);
    }

    // D18: the leading digit describes unused bits. Byte-aligned binary
    // values preserve leading zeroes and both spellings of hexadecimal.
    #[test]
    fn step_binary_preserves_bytes_without_consuming_the_next_token(
        bytes in proptest::collection::vec(any::<u8>(), 0..64),
        lowercase in any::<bool>(),
        next_id in 1u32..10_000,
    ) {
        use ifc_lite_core::step_encoding::decode_step_binary;
        use std::fmt::Write;
        let mut hex = String::from("0");
        for byte in &bytes {
            if lowercase {
                write!(hex, "{byte:02x}").unwrap();
            } else {
                write!(hex, "{byte:02X}").unwrap();
            }
        }
        let file = format!(
            "#10000=IFCBLOBTEXTURE(.T.,.T.,$,$,$,'PNG',\"{hex}\");\n\
             #{next_id}=IFCCARTESIANPOINT((0.,0.,0.));"
        );
        let mut scanner = EntityScanner::new(&file);
        let (id, _, start, end) = scanner.next_entity()
            .ok_or_else(|| TestCaseError::fail("scanner lost the texture record"))?;
        prop_assert_eq!(id, 10_000);
        prop_assert_eq!(scanner.next_entity().map(|record| record.0), Some(next_id));
        let (_, _, values) = parse_entity(&file.as_bytes()[start..end])
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let Some(Token::Binary(raw)) = values.get(6) else {
            return Err(TestCaseError::fail("tokenizer lost the binary literal"));
        };
        prop_assert_eq!(decode_step_binary(raw), Some(bytes));
    }

}
