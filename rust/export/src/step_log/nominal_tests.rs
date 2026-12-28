// SPDX-License-Identifier: MPL-2.0
use serde_json::json;

use super::*;

fn fam(schema: &str) -> Option<SchemaFamily> {
    SchemaFamily::of_file_schema(schema)
}

#[test]
fn a_source_measure_token_survives_regeneration() {
    // #2482: the token IS the unit semantics, so an untouched neighbour keeps it.
    assert_eq!(serialize_nominal_value(&json!(0.25), pvt::REAL, Some("IFCTHERMALTRANSMITTANCEMEASURE")), "IFCTHERMALTRANSMITTANCEMEASURE(0.25)");
    assert_eq!(serialize_nominal_value(&json!("W01"), pvt::STRING, Some("IFCIDENTIFIER")), "IFCIDENTIFIER('W01')");
}

#[test]
fn a_value_outside_a_constrained_member_relaxes_to_its_ancestor() {
    assert_eq!(serialize_nominal_value(&json!(-1), pvt::REAL, Some("IFCPOSITIVELENGTHMEASURE")), "IFCLENGTHMEASURE(-1.)");
    assert_eq!(serialize_nominal_value(&json!(2), pvt::REAL, Some("IFCNORMALISEDRATIOMEASURE")), "IFCRATIOMEASURE(2.)");
    // No unconstrained ancestor inside IfcValue: the shape decides.
    assert_eq!(serialize_nominal_value(&json!(99), pvt::REAL, Some("IFCPHMEASURE")), "IFCREAL(99.)");
}

#[test]
fn a_named_member_outranks_the_source_token() {
    assert_eq!(serialize_nominal_value(&json!("x"), pvt::TEXT, Some("IFCLABEL")), "IFCTEXT('x')");
}

#[test]
fn nominal_integer_vectors_14986() {
    let vectors: Vec<(&str, f64, &str)> =
        serde_json::from_str(include_str!("../../tests/fixtures/nominal_integer_vectors.json"))
            .expect("nominal integer vectors parse");
    for (declared, value, expected) in vectors {
        assert_eq!(
            serialize_nominal_value(&json!(value), pvt::INTEGER, Some(declared)),
            expected,
            "{declared} with input {value}",
        );
    }
}

#[test]
fn shape_fallbacks_match_serialize_property_value() {
    assert_eq!(serialize_property_value(&json!(null), pvt::LOGICAL), "IFCLOGICAL(.U.)");
    assert_eq!(serialize_property_value(&json!(null), pvt::STRING), "$");
    assert_eq!(serialize_property_value(&json!(2.5), pvt::INTEGER), "IFCINTEGER(3)");
    assert_eq!(serialize_property_value(&json!(-2.5), pvt::INTEGER), "IFCINTEGER(-2)");
    assert_eq!(serialize_property_value(&json!(["a", null]), pvt::LIST), "(IFCLABEL('a'),$)");
    assert_eq!(serialize_property_value(&json!("vendor"), pvt::STRING), "IFCLABEL('vendor')");
    // A vendor token is not an IfcValue member: the shape decides.
    assert_eq!(serialize_nominal_value(&json!("X"), pvt::STRING, Some("IFCACMEWIDGETCODE")), "IFCLABEL('X')");
}

/// (#14650) `Number('')` is 0, a value nobody entered.
#[test]
fn blank_text_in_a_numeric_property_states_no_number_14650() {
    for (ty, zero) in [(pvt::REAL, "IFCREAL(0.)"), (pvt::INTEGER, "IFCINTEGER(0)")] {
        for blank in ["", "  ", "\t\n", "\u{feff}"] {
            assert_eq!(serialize_property_value(&json!(blank), ty), "$", "{ty} {blank:?}");
            assert_eq!(serialize_nominal_value(&json!(blank), ty, Some("IFCNUMERICMEASURE")), "$", "{ty} {blank:?}");
        }
        assert_eq!(serialize_property_value(&json!("0"), ty), zero);
        assert_eq!(serialize_property_value(&json!(0), ty), zero);
    }
}

/// (#8142)
#[test]
fn a_real_exponent_needs_its_decimal_point() {
    assert!(check_literal_measure(fam("IFC4"), "IfcLengthMeasure", "1.E5", true).is_ok());
    assert!(check_literal_measure(fam("IFC4"), "IfcLengthMeasure", "1E5", true).is_err());
    assert!(check_literal_measure(fam("IFC5"), "IfcLengthMeasure", "5.", true).is_ok());
}

/// (#8142) A binary is a quoted STEP binary literal: a leading digit 0-3 (the
/// unused bits of the last hex digit) and upper-case hex digits.
#[test]
fn a_binary_literal_must_have_the_step_binary_shape_8142() {
    for ok in ["\"0\"", "\"0A\"", "\"3FF\"", "\"10\""] {
        assert!(check_literal_measure(fam("IFC4"), "IfcBinary", ok, true).is_ok(), "{ok}");
    }
    // With no hex digits there are no unused bits: "3" is not a binary.
    for bad in ["5.", "'0A'", "\"\"", "\"1\"", "\"3\"", "\"4A\"", "\"0a\"", "\"0G\"", "0A", "\"0A", ".T."] {
        assert!(check_literal_measure(fam("IFC4"), "IfcBinary", bad, true).is_err(), "{bad}");
    }
}

/// (#8142) An aggregate member of `IfcValue` is refused for what it is, in
/// every family that declares it, not as an unknown measure.
#[test]
fn an_aggregate_value_type_is_refused_as_an_aggregate_8142() {
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        for measure in ["IFCCOMPLEXNUMBER", "IfcCompoundPlaneAngleMeasure"] {
            let reason = check_literal_measure(fam(schema), measure, "(1,2,3)", true).unwrap_err();
            assert!(reason.contains("is an aggregate value type, which a single-value write cannot carry"), "{schema} {measure}: {reason}");
            let reason = check_real_measure(fam(schema), measure, 1.0, true).unwrap_err();
            assert!(reason.contains("is an aggregate value type, which a single-value write cannot carry"), "{schema} {measure}: {reason}");
        }
    }
}

/// (#14817) `IfcCountMeasure` is a NUMBER in IFC4 and an INTEGER in IFC4X3, so
/// a count is checked and written as a whole number there.
#[test]
fn a_count_is_a_whole_number_in_ifc4x3_14817() {
    assert!(check_literal_measure(fam("IFC4"), "IfcCountMeasure", "3.", true).is_ok());
    assert_eq!(canonical_literal(fam("IFC4"), "IfcCountMeasure", "3"), "3.");
    assert_eq!(check_real_measure(fam("IFC4"), "IfcCountMeasure", 3.5, true), Ok(MeasureNumber::Real));

    assert!(check_literal_measure(fam("IFC4X3"), "IfcCountMeasure", "3", true).is_ok());
    assert!(check_literal_measure(fam("IFC4X3"), "IfcCountMeasure", "3.5", true).is_err());
    assert_eq!(canonical_literal(fam("IFC4X3"), "IfcCountMeasure", "3."), "3");
    assert_eq!(check_real_measure(fam("IFC4X3"), "IfcCountMeasure", 3.0, true), Ok(MeasureNumber::Integer(3)));
    assert!(check_real_measure(fam("IFC4X3"), "IfcCountMeasure", 3.5, true).unwrap_err().contains("takes a whole number in IFC4X3"));

    assert_eq!(serialize_nominal_value(&json!(3), pvt::INTEGER, Some("IFCCOUNTMEASURE")), "IFCCOUNTMEASURE(3.)");
    assert_eq!(super::super::values::typed_marker("IfcCountMeasure", &json!(3)).unwrap(), "IFCCOUNTMEASURE(3.)");
}

/// (#8142) A number for a measure over INTEGER is written as an integer when
/// it is whole, and refused, saying so, when it is not.
#[test]
fn an_integer_measure_takes_a_whole_number_8142() {
    assert_eq!(check_real_measure(fam("IFC4"), "IfcPositiveInteger", 2.0, true), Ok(MeasureNumber::Integer(2)));
    let reason = check_real_measure(fam("IFC4X3"), "IfcPositiveInteger", 2.5, true).unwrap_err();
    assert!(reason.contains("IfcPositiveInteger takes a whole number in IFC4X3"), "{reason}");
    assert!(check_real_measure(fam("IFC4"), "IfcPositiveInteger", 0.0, true).unwrap_err().contains("outside"));
    assert!(check_real_measure(fam("IFC4"), "IfcPositiveInteger", 1e300, true).is_err());
    let reason = check_real_measure(fam("IFC4"), "IfcBoolean", 1.0, true).unwrap_err();
    assert_eq!(reason, "IfcBoolean holds a BOOLEAN value, not a number");
}

#[test]
fn typed_marker_refuses_a_type_name_that_breaks_out_of_the_attribute_list() {
    use super::super::values::typed_marker;
    for bad in ["IfcLabel('x'));\n#999=IFCWALL(", "IfcLabel(", "Ifc Label", "Ifc;", "", "1abc"] {
        assert!(typed_marker(bad, &json!("x")).is_err(), "{bad:?} must be refused");
    }
    assert_eq!(typed_marker("IfcLabel", &json!("x")).unwrap(), "IFCLABEL('x')");
}

#[test]
fn typed_segments_are_lists_of_positive_safe_indices_15337() {
    use super::super::values::typed_marker;
    assert_eq!(typed_marker("IfcLineIndex", &json!([2, 3])).unwrap(), "IFCLINEINDEX((2,3))");
    assert_eq!(typed_marker("ArcIndex", &json!([1, 2.0, 3])).unwrap(), "IFCARCINDEX((1,2,3))");
    assert_eq!(typed_marker("LineIndex", &json!([1, 2, 9_007_199_254_740_991u64])).unwrap(),
        "IFCLINEINDEX((1,2,9007199254740991))");
    for (name, indices) in [
        ("IfcLineIndex", json!([1])), ("IfcArcIndex", json!([1, 2])),
        ("IfcArcIndex", json!([1, 2, 3, 4])), ("IfcLabel", json!([1, 2])),
        ("IfcLineIndex", json!([0, 2])), ("IfcLineIndex", json!([1, -1])),
        ("IfcLineIndex", json!([1, 2.5])), ("IfcArcIndex", json!([1, "2", 3])),
        ("IfcLineIndex", json!([1, 9_007_199_254_740_992u64])),
    ] {
        let err = typed_marker(name, &indices).unwrap_err();
        assert_eq!(err.0, format!("Cannot write {}: expected positive integer segment indices", name.to_uppercase()));
    }
}

#[test]
fn typed_marker_base_lookup_ignores_spelling_8312() {
    use super::super::values::typed_marker;
    for name in ["IfcLengthMeasure", "IFCLENGTHMEASURE", "ifclengthmeasure", "LengthMeasure", "LENGTHMEASURE"] {
        assert_eq!(typed_marker(name, &json!(3)).unwrap(), "IFCLENGTHMEASURE(3.)", "{name:?}");
    }
    assert_eq!(typed_marker("IFCPOSITIVELENGTHMEASURE", &json!(3)).unwrap(), "IFCPOSITIVELENGTHMEASURE(3.)");
    assert_eq!(typed_marker("LABEL", &json!(42)).unwrap(), "IFCLABEL('42')");
    assert_eq!(typed_marker("ifcboolean", &json!("false")).unwrap(), "IFCBOOLEAN(.F.)");
    assert_eq!(typed_marker("COUNTMEASURE", &json!(3)).unwrap(), "IFCCOUNTMEASURE(3.)");
}

/// An INTEGER beyond 2^53 arrives as text and keeps its digits; smaller text
/// and every REAL keep the form they had. Twin of the case in
/// `step-serialization.test.ts`.
#[test]
fn typed_marker_keeps_the_digits_of_a_large_integer() {
    use super::super::values::typed_marker;
    for digits in ["1234567890123456789", "-9007199254740993", "+9007199254740993"] {
        assert_eq!(typed_marker("IfcInteger", &json!(digits)).unwrap(), format!("IFCINTEGER({digits})"));
        assert_eq!(typed_marker("IfcCountMeasure", &json!(digits)).unwrap(), format!("IFCCOUNTMEASURE({digits})"));
    }
    assert_eq!(typed_marker("IfcInteger", &json!("9007199254740991")).unwrap(), "IFCINTEGER(9007199254740991)");
    assert_eq!(typed_marker("IfcCountMeasure", &json!("3")).unwrap(), "IFCCOUNTMEASURE(3.)");
    assert_eq!(typed_marker("IfcReal", &json!("3")).unwrap(), "IFCREAL(3.)");
}

/// The same for a property's value. Twin of the case in
/// `declared-nominal-value-type.test.ts`.
#[test]
fn a_property_keeps_the_digits_of_a_large_integer() {
    let digits = "1234567890123456789";
    let negative = format!("-{digits}");
    for (value, ty, declared, expected) in [
        (digits, pvt::INTEGER, Some("IFCINTEGER"), format!("IFCINTEGER({digits})")),
        (digits, pvt::INTEGER, None, format!("IFCINTEGER({digits})")),
        (digits, pvt::INTEGER, Some("IFCCOUNTMEASURE"), format!("IFCCOUNTMEASURE({digits})")),
        (digits, pvt::INTEGER, Some("IFCPOSITIVEINTEGER"), format!("IFCPOSITIVEINTEGER({digits})")),
        (negative.as_str(), pvt::INTEGER, Some("IFCPOSITIVEINTEGER"), format!("IFCINTEGER(-{digits})")),
        ("5", pvt::INTEGER, Some("IFCINTEGER"), "IFCINTEGER(5)".to_string()),
        (digits, pvt::STRING, Some("IFCLABEL"), format!("IFCLABEL('{digits}')")),
    ] {
        assert_eq!(serialize_nominal_value(&json!(value), ty, declared), expected);
    }
}
