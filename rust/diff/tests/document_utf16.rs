// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use ifc_lite_diff::{JsString, DocumentValue as Value,
    document_serde::{from_document, to_document},
    sidecar_document::{parse_ordered_json, serialize_sidecar}};
use std::collections::{HashMap, HashSet};
fn distinct() -> Vec<JsString> {
    vec![JsString::from_units(vec![0xd800]), JsString::from_units(vec![0xdc00]),
        "�".into(), "\\ud800".into(), "𐀀".into(), "\u{e000}".into()]
}
#[test]
fn issue_8042_string_order_hash_equality_case_and_typed_document_roundtrip() {
    let strings = distinct();
    assert_eq!(strings.iter().cloned().collect::<HashSet<_>>().len(), strings.len());
    let mut ordered = strings.clone(); ordered.sort();
    assert_eq!(ordered, vec![strings[3].clone(), strings[0].clone(), strings[4].clone(), strings[1].clone(), strings[5].clone(), strings[2].clone()]);
    let value = JsString::from_units(vec![0xfeff, 0x61, 0xd800, 0xdf, 0xdc00, 0x20]);
    assert_eq!(value.normalized_class().units(), &[0x41, 0xd800, 0x53, 0x53, 0xdc00]);
    let map: HashMap<JsString, Vec<JsString>> = strings.iter().cloned().map(|s| (s.clone(), vec![s])).collect();
    let doc = to_document(&map).unwrap();
    let decoded: HashMap<JsString, Vec<JsString>> = from_document(doc).unwrap();
    assert_eq!(map, decoded);
    assert!(from_document::<JsString>(Value::Array(vec![])).is_err());
    assert!(strings[0].as_str().is_none());
    assert_eq!(strings[4].as_str(), Some("𐀀"));
}
#[test]
fn issue_8042_document_string_marker_does_not_reinterpret_user_objects() {
    let object = parse_ordered_json(r#"{"ifc-lite::JsString":[55296],"\\ud800":"literal","\ud800":"lone"}"#).unwrap();
    assert_eq!(to_document(&object).unwrap(), object);
    assert!(serde_json::to_string(&distinct()[0]).is_err(), "scalar serde must never silently emit unit arrays");
    assert_eq!(serialize_sidecar(&to_document(&distinct()[0]).unwrap()), "\"\\ud800\"\n");
}

#[test]
fn issue_8042_default_string_has_the_same_identity_and_scalar_view_as_empty() {
    let default = JsString::default();
    let empty: JsString = "".into();
    assert_eq!(default, empty);
    assert_eq!(default.as_str(), Some(""));
    let set: HashSet<_> = [default, empty].into_iter().collect();
    assert_eq!(set.len(), 1);
}

/// A value serialized under the reserved newtype name, as `JsString` does.
struct Tagged<T>(T);
impl<T: serde::Serialize> serde::Serialize for Tagged<T> {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_newtype_struct("ifc-lite::JsString", &self.0)
    }
}
/// A one-entry map keyed by `K`, so the key serializer sees the tag too.
struct Keyed<K>(K);
impl<K: serde::Serialize> serde::Serialize for Keyed<K> {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> { s.collect_map([(&self.0, 1)]) }
}

#[test]
fn issue_8042_reserved_string_tag_rejects_invalid_code_unit_arrays() {
    // Valid units decode losslessly, as a value and as a map key.
    let units = [0xd800, 0x61, 0xffff, 0];
    let expected = JsString::from_units(units.to_vec());
    assert_eq!(to_document(Tagged(units)).unwrap(), Value::String(expected.clone()));
    assert_eq!(to_document(Keyed(Tagged(units))).unwrap(),
        Value::Object(vec![(expected, Value::Number(1.0))]));
    // Out-of-range, fractional and non-finite units never wrap or truncate.
    for bad in [vec![65536.0], vec![-1.0], vec![0.5], vec![f64::NAN], vec![f64::INFINITY], vec![0x61 as f64, 70000.0]] {
        assert!(to_document(Tagged(&bad)).is_err(), "{bad:?}");
        assert!(to_document(Keyed(Tagged(&bad))).is_err(), "key {bad:?}");
    }
    // Elements that are not numbers, and payloads that are not arrays.
    assert!(to_document(Tagged(["a"])).is_err());
    assert!(to_document(Tagged([[1]])).is_err());
    assert!(to_document(Tagged(97)).is_err());
    assert!(to_document(Keyed(Tagged(97))).is_err());
    // Decoding the tag accepts only a string document, never a unit array or number.
    for doc in [Value::Array(vec![Value::Number(97.0)]), Value::Number(97.0), Value::Null] {
        assert!(from_document::<JsString>(doc.clone()).is_err(), "{doc:?}");
    }
}
