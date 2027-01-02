// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Property-set properties as IFCX attributes (#15571), the Rust side of
//! `packages/export/src/ifc5-pset-properties.ts`.
//!
//! - `bsi::ifc::prop::<Name>` only for the names the official schema defines. It
//!   has no place for the set, so when sets disagree the last one's value is there.
//! - `bsi::ifc::v5a::<Set>::<Name>` with a typed value, which every IFCX reader
//!   here puts back into its set. Written for every property when all are asked
//!   for, and otherwise for the values that sets disagree on: this export
//!   returns only the document, so a lost value could not be reported.
//!
//! Neither key can be `bsi::ifc::prop::Name` or `::Description`, which belong to
//! the entity itself.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use crate::json::typed_value;
use crate::model::{PropValue, PropertySet, ValueKind};

/// Property names with official IFC5 schema definitions (prop@v5a.ifcx). The
/// viewer flags "Missing schema" for any other name under the flat key.
const KNOWN_PROPS: &[&str] = &[
    "UsageType",
    "TypeName",
    "IsExternal",
    "RefElevation",
    "ElevationOfRefHeight",
    "ElevationOfTerrain",
    "NumberOfStoreys",
    "Height",
    "Width",
    "Length",
    "Depth",
    "Volume",
    "NetVolume",
    "NetArea",
    "NetSideArea",
    "CrossSectionArea",
    "Station",
];

/// The set of a parametric object's stored inputs (`PARAMETER_VALUES_SET` in
/// `@ifc-lite/data`). An export without parametric data must not claim the name.
const PARAMETER_VALUES_SET: &str = "IfcxParam_Values";

fn is_known(p: &PropValue) -> bool {
    KNOWN_PROPS.contains(&p.name.as_str())
}

/// Write the properties of one entity's `sets` into `attrs`.
pub(crate) fn write_properties(
    attrs: &mut Map<String, Value>,
    sets: &[PropertySet],
    only_known: bool,
) {
    let disputed = if only_known {
        disputed_names(sets)
    } else {
        HashSet::new()
    };
    let scoped = |p: &PropValue| !only_known || disputed.contains(p.name.as_str());
    for set in sets {
        for p in set.properties.iter().filter(|p| is_known(p)) {
            attrs.insert(format!("bsi::ifc::prop::{}", p.name), typed_value(p));
        }
        // A second set of the same name that disagrees with the first goes under
        // `<Set> (2)`, as a whole.
        let mut copy = 1;
        while set
            .properties
            .iter()
            .any(|p| scoped(p) && is_taken(attrs, &scoped_entry(set, copy, p)))
        {
            copy += 1;
        }
        for p in set.properties.iter().filter(|p| scoped(p)) {
            // Not the set's own number: one set can hold a name twice.
            let entry = (copy..)
                .map(|n| scoped_entry(set, n, p))
                .find(|entry| !is_taken(attrs, entry));
            attrs.extend(entry);
        }
    }
}

/// The official names that sets of one entity give different values.
fn disputed_names(sets: &[PropertySet]) -> HashSet<&str> {
    let mut first: HashMap<&str, Value> = HashMap::new();
    let mut disputed = HashSet::new();
    for p in sets
        .iter()
        .flat_map(|set| &set.properties)
        .filter(|p| is_known(p))
    {
        let value = typed_value(p);
        if *first.entry(&p.name).or_insert_with(|| value.clone()) != value {
            disputed.insert(p.name.as_str());
        }
    }
    disputed
}

/// Whether the key already holds another value.
fn is_taken(attrs: &Map<String, Value>, (key, value): &(String, Value)) -> bool {
    attrs.get(key).is_some_and(|held| held != value)
}

/// The key that names the set, and the value under it.
fn scoped_entry(set: &PropertySet, copy: usize, p: &PropValue) -> (String, Value) {
    let numbered = if copy > 1 {
        format!(" ({copy})")
    } else {
        String::new()
    };
    if set.name == PARAMETER_VALUES_SET {
        return (
            format!("user::{}{numbered}::{}", set.name, p.name),
            typed_value(p),
        );
    }
    let name = if set.name.is_empty() {
        "Unnamed property set".to_string()
    } else if set.name.contains("::") || set.name.ends_with(':') {
        // A reader ends the set name at the first `::`.
        set.name.replace(':', "%3A")
    } else {
        set.name.clone()
    };
    (
        format!("bsi::ifc::v5a::{name}{numbered}::{}", p.name),
        typed_record(p),
    )
}

/// `{ type, value }`. The type is the plain one, not the measure: a number is in
/// the file's own unit, and a measure without a unit would be read as SI.
fn typed_record(p: &PropValue) -> Value {
    let value = typed_value(p);
    // Only an integer beyond 2^53 is written from its digits (`typed_value`).
    if value.is_i64() {
        return json!({ "type": "IfcInteger", "value": p.value });
    }
    let ty = match (p.kind, p.value_type.as_str()) {
        (ValueKind::Number, "IFCINTEGER" | "IFCPOSITIVEINTEGER") => "IfcInteger",
        // A number no `f64` holds is text (`finite_json_number`).
        (ValueKind::Number, _) if value.is_number() => "IfcReal",
        (ValueKind::Bool, "IFCLOGICAL") => "IfcLogical",
        (ValueKind::Bool, _) => "IfcBoolean",
        (_, "IFCLABEL") => "IfcLabel",
        (_, "IFCIDENTIFIER") => "IfcIdentifier",
        _ => "IfcText",
    };
    json!({ "type": ty, "value": value })
}
