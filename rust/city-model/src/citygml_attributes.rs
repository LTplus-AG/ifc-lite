// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a CityGML object says about itself: scalar properties and generic
//! attributes. A name can occur more than once, and every value is kept.

use crate::citygml::{city_namespace, report};
use crate::limits::Budget;
use crate::xml_tree::{Node, Tree, GML};
use crate::{CityError, CityModel};
use serde_json::{json, Map, Value};

/// Beside the last value of a repeated name: the ones before it, in document order.
const EARLIER: &str = "earlierValues";

/// At least the bytes that a record can add beside its name and own members:
/// the punctuation, and the keys of `attributes` and `earlierValues`.
const RECORD: usize = 40;

/// Charge `entry` and add it as the value of `name`. The `members` of a set are
/// charged already. An earlier value moves into the new one's list, so each value
/// is in the result once.
fn keep(
    budget: &mut Budget<'_>,
    attributes: &mut Map<String, Value>,
    name: &str,
    mut entry: Value,
    members: Option<Map<String, Value>>,
) -> Result<(), CityError> {
    budget.metadata(&entry)?;
    budget.text(name.len() + RECORD)?;
    if let Some(members) = members {
        entry["attributes"] = Value::Object(members);
    }
    let Some(kept) = attributes.get_mut(name) else {
        attributes.insert(name.into(), entry);
        return Ok(());
    };
    let mut previous = std::mem::replace(kept, entry);
    let mut earlier = match previous.as_object_mut().and_then(|p| p.remove(EARLIER)) {
        Some(Value::Array(values)) => values,
        _ => Vec::new(),
    };
    earlier.push(previous);
    kept[EARLIER] = Value::Array(earlier);
    Ok(())
}

fn generic(node: &Node) -> bool {
    node.namespace.contains("/generics/")
        && (node.name.ends_with("Attribute") || node.name == "genericAttributeSet")
}

/// A generic attribute and the ones inside it.
fn count(tree: &Tree, attribute: usize) -> usize {
    let children = tree.nodes[attribute].children.iter();
    let inside = children.filter(|&&child| generic(&tree.nodes[child]));
    1 + inside.map(|&child| count(tree, child)).sum::<usize>()
}

/// The generic attributes directly below `parent`. A set is one attribute that
/// holds its members, which can be sets again. `lost` counts the ones without a
/// name or a value, and all that a set without a name holds.
fn generics(
    tree: &Tree,
    parent: usize,
    lost: &mut usize,
    budget: &mut Budget<'_>,
) -> Result<Map<String, Value>, CityError> {
    let mut attributes = Map::new();
    for &child in &tree.nodes[parent].children {
        let node = &tree.nodes[child];
        if !generic(node) {
            continue;
        }
        let Some(name) = node.attr("", "name") else {
            *lost += count(tree, child);
            continue;
        };
        let mut found = false;
        if node.name == "genericAttributeSet" {
            let members = generics(tree, child, lost, budget)?;
            let mut entry = json!({"type": node.name});
            if let Some(code_space) = node.attr("", "codeSpace") {
                entry["codeSpace"] = json!(code_space);
            }
            keep(budget, &mut attributes, name, entry, Some(members))?;
            found = true;
        }
        for value in node.children.iter().map(|&i| &tree.nodes[i]) {
            if value.name != "value" || value.namespace != node.namespace {
                continue;
            }
            let mut entry = json!({"value": value.text.trim(), "type": node.name});
            if let Some(unit) = value.attr("", "uom") {
                entry["uom"] = json!(unit);
            }
            keep(budget, &mut attributes, name, entry, None)?;
            found = true;
        }
        if !found {
            *lost += 1;
        }
    }
    Ok(attributes)
}

/// Read and charge the attributes of the object `id` at node `root`.
pub(crate) fn read(
    tree: &Tree,
    root: usize,
    id: &str,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<Value, CityError> {
    let mut attributes = Map::new();
    for n in tree.nodes[root].children.iter().map(|&i| &tree.nodes[i]) {
        if n.children.is_empty()
            && !generic(n)
            && (city_namespace(&n.namespace) || *n.namespace == *GML)
            && !n.text.trim().is_empty()
        {
            let entry = json!({
                "value": n.text.trim(),
                "uom": n.attr("", "uom"),
                "codeSpace": n.attr("", "codeSpace"),
                "namespace": &*n.namespace,
            });
            keep(budget, &mut attributes, &n.name, entry, None)?;
        }
    }
    let mut lost = 0;
    let generics = generics(tree, root, &mut lost, budget)?;
    if lost > 0 {
        report(
            budget,
            out,
            Some(id),
            "attribute_refused",
            format_args!(
                "Generic attributes left out because they or their set lack a name or a value: {lost}"
            ),
        )?;
    }
    let identity = json!({"sourceNode": root, "sourceId": tree.nodes[root].attr(GML, "id")});
    budget.metadata(&identity)?;
    if let Value::Object(identity) = identity {
        attributes.extend(identity);
    }
    // Generic names are free text: one that repeats a modelled property or a
    // source identity field is kept beside it, never instead of it.
    for (name, value) in generics {
        let mut key = name;
        while attributes.contains_key(&key) {
            budget.text("generic:".len())?;
            key.insert_str(0, "generic:");
        }
        attributes.insert(key, value);
    }
    Ok(Value::Object(attributes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{xml_tree, Limits, ParseOptions};

    /// #14048: the metadata limit covers generic attributes.
    #[test]
    fn the_metadata_limit_covers_generic_attributes() {
        let value = format!("<n:value>{}</n:value>", "x".repeat(1000));
        let source = format!(
            r#"<n:genericAttributeSet xmlns:n="http://www.opengis.net/citygml/generics/2.0"><n:stringAttribute name="a">{}</n:stringAttribute><n:stringAttribute/></n:genericAttributeSet>"#,
            value.repeat(3)
        );
        let options = ParseOptions::default();
        let mut budget = Budget::new(&options.limits);
        let tree = xml_tree::read(source.as_bytes(), &options, &mut budget).unwrap();
        let read = |max_output_metadata_bytes| {
            let limits = Limits {
                max_output_metadata_bytes,
                ..Limits::default()
            };
            let mut lost = 0;
            let found = generics(&tree, 0, &mut lost, &mut Budget::new(&limits));
            (found, lost)
        };
        let (found, lost) = read(10_000);
        assert_eq!(found.unwrap()["a"][EARLIER].as_array().unwrap().len(), 2);
        assert_eq!(lost, 1);
        let (found, lost) = read(2500);
        assert!(matches!(found, Err(CityError::Limit(_))));
        assert_eq!(lost, 0);
    }
}
