// SPDX-License-Identifier: MPL-2.0
use serde_json::{Map, Value};
use std::{collections::BTreeMap, path::{Path, PathBuf}};

type Error = Box<dyn std::error::Error>;

/// Each top-level key is one immutable preregistration, never a deep merge.
pub fn load(directory: &Path) -> Result<Value, Error> {
    let fragments = directory.join("tolerances.d");
    let mut files = match std::fs::read_dir(&fragments) {
        Ok(entries) => entries.map(|entry| entry.map(|e| e.path())).collect::<Result<Vec<_>, _>>()?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error.into()),
    };
    files.retain(|path| path.extension().is_some_and(|ext| ext == "json"));
    files.sort();
    files.insert(0, directory.join("tolerances.json"));
    let mut merged = Map::new();
    let mut owners = BTreeMap::<String, PathBuf>::new();
    for file in files {
        let text = std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        let value = serde_json::from_slice::<Unique>(&text).map_err(|e| format!("{}: {e}", file.display()))?.0;
        let values = value.as_object().ok_or_else(|| format!("{}: expected a tolerance object", file.display()))?;
        for (key, value) in values {
            if let Some(previous) = owners.get(key) {
                return Err(format!("Duplicate tolerance {key}: {} and {}; never redefine existing keys", previous.display(), file.display()).into());
            }
            owners.insert(key.clone(), file.clone());
            merged.insert(key.clone(), value.clone());
        }
    }
    Ok(Value::Object(merged))
}

/// A JSON value whose objects, at every depth, name each key once. `Value` keeps the
/// last of repeated keys, which would let a file silently redefine its own tolerance.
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
                return Err(serde::de::Error::custom(format!("Duplicate tolerance key {key} within one file")));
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

pub fn registered() -> Result<Value, Error> {
    load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/cli-retained"))
}
