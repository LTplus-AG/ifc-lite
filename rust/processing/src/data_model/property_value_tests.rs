// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

/// CORE-4 (#7776): a member that is a list of two strings is not a typed
/// value. It stringified as its second item, as the typed `IFCLABEL('x')` does.
#[test]
fn a_two_string_list_member_is_not_a_typed_value_core_4_7776() {
    let text = |t: &str| AttributeValue::String(t.to_owned());
    let typed = AttributeValue::Typed { name: "IFCLABEL".into(), value: Box::new(text("x")) };
    let pair = AttributeValue::List(vec![text("a"), text("b")]);
    let members = AttributeValue::List(vec![typed.clone(), pair]);
    assert_eq!(
        super::member_list(Some(&members)),
        Some(vec!["x".to_owned()]),
        "the pair is no scalar member"
    );
    assert_eq!(super::infer_data_type(Some(&typed)).as_deref(), Some("IFCLABEL"));
    assert_eq!(
        super::infer_data_type(Some(&AttributeValue::List(vec![text("a"), text("b")]))),
        None
    );
}

/// B212: a typed wrapper whose value is not a scalar (`IFCLABEL($)`,
/// `IFCBINARY("0FF")`, a typed list) fell out of the typed branch into a
/// `format!("{:?}")` of the whole wrapper, with no measure tag.
#[test]
fn a_typed_non_scalar_value_reads_without_debug_text() {
    let typed = |name: &str, value: AttributeValue| AttributeValue::Typed { name: name.into(), value: Box::new(value) };
    let shown = |v: &AttributeValue| {
        let (value, kind, tag) = resolve_single_value(v);
        (value, kind, tag)
    };
    assert_eq!(shown(&typed("IFCLABEL", AttributeValue::Null)), (String::new(), "null".into(), Some("IFCLABEL".into())));
    assert_eq!(shown(&typed("IFCTEXT", AttributeValue::Derived)), (String::new(), "null".into(), Some("IFCTEXT".into())));
    assert_eq!(
        shown(&typed("IFCBINARY", AttributeValue::Binary("0FF".into()))),
        ("0FF".into(), "string".into(), Some("IFCBINARY".into()))
    );
    let pair = AttributeValue::List(vec![AttributeValue::Float(1.0), AttributeValue::Float(2.5)]);
    assert_eq!(shown(&typed("IFCCOMPLEXNUMBER", pair.clone())), ("1,2.5".into(), "string".into(), Some("IFCCOMPLEXNUMBER".into())));
    assert_eq!(shown(&pair), ("1,2.5".into(), "string".into(), None));
    assert_eq!(shown(&AttributeValue::EntityRef(42)), ("#42".into(), "string".into(), None));
    assert_eq!(shown(&AttributeValue::List(vec![AttributeValue::Null])), (String::new(), "null".into(), None));
}

/// B212: a reference to a class IFC4X3 dropped (`IfcDoorStyle`) read the
/// IFC4X3 layout only, found no `Name` and showed `#<id>`, where the browser's
/// `getAttributeNamesAcrossSchemas` still reads the older schema's layout.
#[test]
fn a_reference_to_a_class_ifc4x3_dropped_reads_its_name() {
    let ifc = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
               #10=IFCDOORSTYLE('2O2Fr$t4X7Zf8NOew3FLOH',$,'Door Style A',$,$,$,$,$,.SINGLE_SWING_LEFT.,.WOOD.,.F.,.F.);\n\
               ENDSEC;\nEND-ISO-10303-21;\n";
    let bytes = ifc.as_bytes();
    let index = std::sync::Arc::new(ifc_lite_core::build_entity_index(bytes));
    let mut decoder = EntityDecoder::with_arc_index(bytes, index);
    assert_eq!(property_reference_label(&mut decoder, 10), "Door Style A");
    assert_eq!(property_reference_label(&mut decoder, 99), "#99", "a dangling target still reads as present");
}

/// #14585: `as_float` rounded an INTEGER beyond 2^53, so the server and the
/// flat exports disagreed with the file. A REAL is a double and stays one.
#[test]
fn an_integer_beyond_2_53_keeps_its_digits() {
    let integer = |name: &str, i: i64| AttributeValue::Typed { name: name.into(), value: Box::new(AttributeValue::Integer(i)) };
    for i in [1_234_567_890_123_456_789, -9_007_199_254_740_993, i64::MAX] {
        assert_eq!(resolve_single_value(&integer("IFCINTEGER", i)), (i.to_string(), "integer".into(), Some("IFCINTEGER".into())));
        assert_eq!(super::number_text(&integer("IFCCOUNTMEASURE", i)), Some(i.to_string()));
    }
    assert_eq!(resolve_single_value(&integer("IFCINTEGER", 7)).0, "7");
    let real = AttributeValue::Typed { name: "IFCREAL".into(), value: Box::new(AttributeValue::Float(2.5)) };
    assert_eq!(resolve_single_value(&real).0, "2.5");
    assert_eq!(super::number_text(&AttributeValue::String("7".into())), None);
}
