// SPDX-License-Identifier: MPL-2.0
//! Tests for `attrs.rs`, split out under the house pattern (AGENTS.md).

use super::*;

/// F4 M-export-a (CORE-6): `serializeAttributeValue` recognises a number by
/// core's one grammar, in the value AND in the token it replaces. The regex
/// port refused `.5`, `+1`, `1.E5`, `+1.` and `-0.`, so a slot already written
/// that way was rewritten as a quoted string. These rows are mirrored, with
/// the same expected text, in `packages/export/src/step-serialization.test.ts`.
#[test]
fn attribute_value_reads_numbers_by_the_core_grammar() {
    for (value, current, expected) in [
        ("3", ".5", "3."),
        (".5", "1", "0.5"),
        ("+1", "2", "1"),
        ("1.E5", "2.", "100000."),
        ("2.5", "+1.", "2.5"),
        ("7", "1.E3", "7."),
        ("1E400", "2", "$"),
        ("1..2", "2", "'1..2'"),
        ("12abc", "2", "'12abc'"),
        ("5", "'x'", "'5'"),
        ("5", "$", "'5'"),
    ] {
        assert_eq!(attribute_value(value, current, &mut Notes::new()), expected, "{value} over {current}");
    }
}

/// The enumeration and text attributes are the ones of the file's schema (#14996).
/// The last two rows are IFC4, which the one mask of before already fitted.
#[test]
fn enumerations_and_texts_set_by_name_follow_the_schema_14996() {
    for (schema, class, name, value, expected) in [
        ("IFC2X3", "IFCELECTRICDISTRIBUTIONPOINT", "DistributionPointFunction", "MAINPOWERSWITCHBOARD", ".MAINPOWERSWITCHBOARD."),
        ("IFC2X3", "IFCCONSTRUCTIONMATERIALRESOURCE", "ResourceConsumption", "CONSUMED", ".CONSUMED."),
        ("IFC4X3", "IFCANNOTATION", "PredefinedType", "SURVEY", ".SURVEY."),
        ("IFC4X3", "IFCVIRTUALELEMENT", "PredefinedType", "BOUNDARY", ".BOUNDARY."),
        ("IFC4X3", "IFCROADPART", "UsageType", "LONGITUDINAL", ".LONGITUDINAL."),
        ("IFC2X3", "IFCDISTRIBUTIONCONTROLELEMENT", "ControlElementId", "#7", "'#7'"),
        ("IFC4X3", "IFCALIGNMENTHORIZONTALSEGMENT", "StartTag", "#12", "'#12'"),
        ("IFC4", "IFCCONSTRUCTIONMATERIALRESOURCE", "LongDescription", "CONSUMED", "'CONSUMED'"),
        ("IFC4", "IFCANNOTATION", "ObjectType", "SURVEY", "'SURVEY'"),
    ] {
        let index = attr_index(class, name, schema).unwrap_or_else(|| panic!("{class}.{name} in {schema}"));
        let written = named_attribute(class, name, index, value, "$", WriteAs::own(schema), &mut Notes::new(), &mut None);
        assert_eq!(written.ok().flatten().as_deref(), Some(expected), "{schema} {class}.{name}");
    }
}

/// A reference is written without leading zeros, as `StepExporter` does (#14996).
/// A text of the source stays text.
#[test]
fn a_reference_is_written_without_leading_zeros_14996() {
    for (value, current, expected) in
        [("#0028", "$", "#28"), (" #0028 ", "#5", "#28"), ("#280", "$", "#280"), ("#000", "$", "#0"), ("#0028", "'x'", "'#0028'"), ("#28a", "$", "'#28a'")]
    {
        assert_eq!(attribute_value(value, current, &mut Notes::new()), expected, "{value} over {current}");
    }
}

/// `*` marks an attribute a subtype derives, which no IFC text attribute is,
/// so a name `*` is text (#14669). `$` clears the slot. Mirrored in
/// `packages/export/src/attribute-slot-types.test.ts`.
#[test]
fn only_the_null_marker_is_a_token_in_a_text_slot() {
    for (value, expected) in [("$", "$"), ("*", "'*'"), ("#12", "'#12'"), ("", "''")] {
        assert_eq!(string_slot(value), expected, "{value}");
    }
}

/// Twin of the `1e400` test in `packages/export/src/text-in-number-attribute.test.ts`.
#[test]
fn a_count_no_double_holds_is_refused_in_an_older_file_15053() {
    let set = |value| named_attribute("IFCQUANTITYCOUNT", "CountValue", 3, value, "4.", WriteAs::own("IFC4"), &mut Notes::new(), &mut None);
    assert!(matches!(set("1e400"), Ok(None)));
    assert!(matches!(set("1e21"), Ok(Some(_))));
}

/// Same generated rows and edit orders as aggregate-attribute-order.test.ts.
/// Replay the wire edits before applying them to the source record: directly
/// calling the serializer would miss a stale positional override winning.
#[test]
fn issue_15337_every_aggregate_in_each_edit_order() {
    use crate::step_log::{
        base::BaseSets, pass::{apply_record_edits, RecordEdits}, replay::replay, source::Source, MutationLog,
    };
    use serde_json::json;
    use std::collections::HashMap;

    type Example = (String, Value, String, String, Option<String>);
    #[derive(serde::Deserialize)]
    struct Vectors {
        examples: HashMap<String, Example>,
        slots: Vec<(String, String, String, usize, usize, String)>,
    }
    let cases: Vectors = serde_json::from_str(include_str!("../../tests/fixtures/step_log_aggregates.json")).unwrap();
    assert!(cases.slots.len() > 1400);
    for (version, class, name, index, arity, kind) in cases.slots {
        let schema = match version.as_str() {
            "IFC2X3" => "IFC2X3",
            "IFC4" => "IFC4",
            "IFC4X3" => "IFC4X3",
            _ => panic!("unknown schema {version}"),
        };
        let upper = class.to_uppercase();
        let line = |token: &str| {
            let mut args = vec!["$"; arity];
            args[index] = token;
            format!("#50={upper}({});", args.join(","))
        };
        let (original, values, positional, input, named) = &cases.examples[&kind];
        let record = line(original);
        let content = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{record}\nENDSEC;\nEND-ISO-10303-21;\n");
        let source = Source::index(content.as_bytes());
        let n = json!({"type":"UPDATE_ATTRIBUTE","entityId":50,"attributeName":name,"newValue":input});
        let p = json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":50,"attributeName":format!("@{index}"),"newValue":values});
        for (order, mutations, expected) in [
            ("N", json!([n]), named.as_deref()),
            ("PN", json!([p,n]), named.as_deref()),
            ("NP", json!([n,p]), Some(positional.as_str())),
        ] {
            let log = MutationLog::from_json(&json!({"mutations":mutations}).to_string()).unwrap();
            let mut base = BaseSets::new(&source, schema, &[50].into());
            let overlay = replay(&log, &mut base).unwrap();
            let edits = RecordEdits {
                retype: None,
                named: overlay.attributes.get(&50).map_or(&[], Vec::as_slice),
                positionals: overlay.positionals(50),
                authored: Default::default(),
            };
            let mut warnings = Vec::new();
            let (out, _) = apply_record_edits(50, &record, &upper, edits, WriteAs::own(schema), &|_| false, &mut warnings).unwrap();
            let context = format!("{schema} {class}.{name} {order}");
            assert_eq!(out, line(expected.unwrap_or(if order == "PN" { positional } else { original })), "{context}");
            assert_eq!(warnings.len(), usize::from(expected.is_none()), "{context}: {warnings:?}");
            if let Some(reason) = warnings.first() {
                assert!(reason.contains(&format!("attribute {name} not written")), "{context}: {reason}");
            }
        }
    }
}
