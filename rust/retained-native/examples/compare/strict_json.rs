// SPDX-License-Identifier: MPL-2.0
//! JSON whose objects, at every depth, name each key once. `serde_json::Value` keeps
//! the last of repeated keys, which would let one document silently redefine (or
//! drop) its own entry: a tolerance, or a manifest fixture.
use serde_json::{Map, Value};

pub fn parse(bytes: &[u8]) -> Result<Value, serde_json::Error> {
    serde_json::from_slice::<Unique>(bytes).map(|unique| unique.0)
}

struct Unique(Value);
impl<'de> serde::Deserialize<'de> for Unique {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(UniqueVisitor)
    }
}
struct UniqueVisitor;
impl<'de> serde::de::Visitor<'de> for UniqueVisitor {
    type Value = Unique;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("JSON without repeated object keys") }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Unique, A::Error> {
        let mut object = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if object.contains_key(&key) {
                return Err(serde::de::Error::custom(format!("Duplicate key {key} within one file")));
            }
            let value = map.next_value::<Unique>()?.0;
            object.insert(key, value);
        }
        Ok(Unique(Value::Object(object)))
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Unique, A::Error> {
        let mut values = Vec::new();
        while let Some(value) = seq.next_element::<Unique>()? { values.push(value.0); }
        Ok(Unique(Value::Array(values)))
    }
    fn visit_bool<E>(self, v: bool) -> Result<Unique, E> { Ok(Unique(Value::Bool(v))) }
    fn visit_i64<E>(self, v: i64) -> Result<Unique, E> { Ok(Unique(Value::from(v))) }
    fn visit_u64<E>(self, v: u64) -> Result<Unique, E> { Ok(Unique(Value::from(v))) }
    fn visit_f64<E>(self, v: f64) -> Result<Unique, E> { Ok(Unique(Value::from(v))) }
    fn visit_str<E>(self, v: &str) -> Result<Unique, E> { Ok(Unique(Value::from(v))) }
    fn visit_string<E>(self, v: String) -> Result<Unique, E> { Ok(Unique(Value::String(v))) }
    fn visit_unit<E>(self) -> Result<Unique, E> { Ok(Unique(Value::Null)) }
}
