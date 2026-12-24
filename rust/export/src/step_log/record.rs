// SPDX-License-Identifier: MPL-2.0
//! `resolveEffectiveEntityRecord` for a record the session created: its
//! attributes as the export will write them — the created payload, re-laid-out
//! for a retype by name, then the named and positional edits on top. The
//! exporter reads the members of a created set through it.

use serde_json::Value;

use super::attrs::schema_names;
use super::pass::Pass;

pub(crate) struct Record {
    pub(crate) names: &'static [&'static str],
    pub(crate) attributes: Vec<Value>,
}

impl Record {
    /// The slot named `name`, if the record's class declares it.
    pub(crate) fn named(&self, name: &str) -> Option<&Value> {
        let i = self.names.iter().position(|n| *n == name)?;
        self.attributes.get(i)
    }
}

/// Write `value` at `index`, growing the record only up to its class's declared
/// `arity`. An index past it has no attribute to address: `named` reads by
/// declared position and both writers skip it, so it is dropped here rather
/// than sizing the vector by a host-supplied `"@N"` (#7675, EXPORT-STEP-8:
/// `@100000000000` asked for ~1e11 slots and aborted the process).
fn put(attributes: &mut Vec<Value>, arity: usize, index: usize, value: Value) {
    if index >= arity {
        return;
    }
    if index >= attributes.len() {
        attributes.resize(index + 1, Value::Null);
    }
    attributes[index] = value;
}

/// Created record `id`; `None` for one the session did not create.
pub(crate) fn effective_record(pass: &Pass<'_, '_>, id: u32) -> Option<Record> {
    let created = pass.overlay.created(id)?;
    let (record_type, attrs) = (created.entity_type.to_uppercase(), created.attributes.clone());
    let effective_type = match pass.overlay.retypes.get(&id) {
        Some((t, _)) => t.to_uppercase(),
        None => record_type.clone(),
    };
    let names = schema_names(&effective_type, pass.schema);
    let mut attributes = if names.is_empty() || effective_type == record_type {
        attrs
    } else {
        let source_names = schema_names(&record_type, pass.schema);
        if source_names.is_empty() {
            attrs
        } else {
            let mut by_name: Vec<(&str, Value)> = Vec::new();
            for (i, name) in source_names.iter().enumerate() {
                let value = attrs.get(i).cloned().unwrap_or(Value::Null);
                match by_name.iter_mut().find(|(n, _)| n == name) {
                    Some(entry) => entry.1 = value,
                    None => by_name.push((name, value)),
                }
            }
            names
                .iter()
                .map(|n| by_name.iter().find(|(m, _)| m == n).map(|(_, v)| v.clone()).unwrap_or(Value::Null))
                .collect()
        }
    };
    for (name, value) in pass.attribute_edits(id).unwrap_or(&[]) {
        if let Some(i) = names.iter().position(|n| n == name) {
            put(&mut attributes, names.len(), i, Value::String(value.clone()));
        }
    }
    for (i, value) in pass.overlay.positionals(id) {
        put(&mut attributes, names.len(), *i, value.clone());
    }
    Some(Record { names, attributes })
}
