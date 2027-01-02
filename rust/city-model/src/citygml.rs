// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::limits::{check, Budget};
use crate::xml_tree::{self, invalid, Node, Tree, GML, XLINK};
use crate::{citygml_attributes, citygml_geometry};
use crate::{CityError, CityFeature, CityMesh, CityModel, Diagnostic, ParseOptions};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn city_namespace(ns: &str) -> bool {
    let Some(tail) = ns.strip_prefix("http://www.opengis.net/citygml/") else {
        return false;
    };
    if matches!(tail, "1.0" | "2.0") {
        return true;
    }
    tail.rsplit_once('/').is_some_and(|(module, version)| {
        matches!(version, "1.0" | "2.0")
            && matches!(
                module,
                "building"
                    | "appearance"
                    | "bridge"
                    | "cityfurniture"
                    | "cityobjectgroup"
                    | "generics"
                    | "landuse"
                    | "relief"
                    | "transportation"
                    | "tunnel"
                    | "vegetation"
                    | "waterbody"
                    | "texturedsurface"
            )
    })
}
pub(crate) fn building(node: &Node) -> bool {
    matches!(node.name.as_str(), "Building" | "BuildingPart")
        && matches!(
            &*node.namespace,
            "http://www.opengis.net/citygml/building/1.0"
                | "http://www.opengis.net/citygml/building/2.0"
        )
}
/// The most problems that are listed one by one.
const MAX_LISTED: usize = 1000;
/// Record a CityGML problem, capped in number and (by the budget) in size. The
/// ones past the cap are counted, and [`report_unlisted`] gives their number.
/// Pass the message as `format_args!`.
pub(crate) fn report(
    budget: &mut Budget<'_>,
    out: &mut CityModel,
    id: Option<&str>,
    code: &str,
    message: impl std::fmt::Display,
) -> Result<(), CityError> {
    if out.diagnostics.len().saturating_sub(budget.noted) >= MAX_LISTED {
        budget.unlisted += 1;
        return Ok(());
    }
    budget.diagnose(out, id, code, message.to_string())
}
const NOT_LISTED: &str = "diagnostics_not_listed";
const NOT_LISTED_TEXT: &str = "Problems found but not listed: ";
/// The number in the diagnostic of [`report_unlisted`]. A new public field of
/// [`Diagnostic`] would break its users, so the text is where the number is kept.
pub(crate) fn not_listed(diagnostic: &Diagnostic) -> Option<usize> {
    if diagnostic.code != NOT_LISTED {
        return None;
    }
    let number = diagnostic.message.strip_prefix(NOT_LISTED_TEXT)?;
    number.parse().ok()
}
fn report_unlisted(budget: &mut Budget<'_>, out: &mut CityModel) -> Result<(), CityError> {
    if budget.unlisted == 0 {
        return Ok(());
    }
    let message = format!("{NOT_LISTED_TEXT}{}", budget.unlisted);
    budget.diagnose(out, None, NOT_LISTED, message)
}
fn coordinates(tree: &Tree, budget: &mut Budget<'_>) -> Result<Value, CityError> {
    let mut declarations = Vec::new();
    let mut crs = BTreeSet::new();
    let mut axes = BTreeSet::new();
    let mut units = BTreeSet::new();
    for (i, node) in tree.nodes.iter().enumerate() {
        let mut d = Map::new();
        for name in ["srsName", "srsDimension", "axisLabels", "uomLabels"] {
            if let Some(value) = node.attr("", name) {
                d.insert(name.into(), json!(value));
                match name {
                    "srsName" => {
                        crs.insert(value);
                    }
                    "axisLabels" => {
                        axes.insert(value);
                    }
                    "uomLabels" => {
                        units.insert(value);
                    }
                    _ => {}
                }
            }
        }
        if !d.is_empty() {
            d.insert("sourceNode".into(), json!(i));
            let value = Value::Object(d);
            budget.metadata(&value)?;
            declarations.push(value);
        }
    }
    if crs.len() > 1 || axes.len() > 1 || units.len() > 1 {
        return Err(invalid(
            "mixed CityGML CRS/axis/unit declarations cannot share one coordinate frame",
        ));
    }
    // The shared labels are copied once more, beside the declarations charged above.
    let mut metadata = json!({"format":"CityGML","referenceSystem":crs.first(),"axisLabels":axes.first(),"uomLabels":units.first(),"coordinateDeclarations":[]});
    budget.metadata(&metadata)?;
    budget.text(declarations.len())?; // the commas between them
    metadata["coordinateDeclarations"] = Value::Array(declarations);
    Ok(metadata)
}
fn appearance(node: &Node) -> bool {
    node.namespace.contains("/appearance/")
}
/// Whether a node holds objects of the city, in CityGML's own member property or
/// in one of GML's general ones.
fn member(node: &Node) -> bool {
    (city_namespace(&node.namespace) && node.name == "cityObjectMember")
        || node.is(GML, "featureMember")
        || node.is(GML, "featureMembers")
}
/// Whether `href` leads to a building of this file. Every one of them is loaded.
fn loaded(tree: &Tree, href: &str) -> bool {
    let target = href.strip_prefix('#').and_then(|id| tree.ids.get(id));
    target.is_some_and(|&target| building(&tree.nodes[target]))
}
/// Whether `target` in the member `node` is no unsupported object of its own: an
/// appearance is reported once for the file, and addresses are not reported.
fn passed_over(node: &Node, target: &Node) -> bool {
    let address = city_namespace(&target.namespace) && target.name == "Address";
    *node.namespace == *GML && (address || appearance(target))
}
fn unsupported(tree: &Tree, budget: &mut Budget<'_>, out: &mut CityModel) -> Result<(), CityError> {
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let mut objects: BTreeMap<&str, usize> = BTreeMap::new();
    let mut unresolved: Vec<(&str, &str)> = Vec::new();
    for node in &tree.nodes {
        if appearance(node) {
            if seen.insert("appearance") {
                report(
                    budget,
                    out,
                    None,
                    "unsupported_appearance",
                    "CityGML materials and textures are unsupported",
                )?;
            }
        } else if !city_namespace(&node.namespace)
            && !matches!(
                &*node.namespace,
                GML | "urn:oasis:names:tc:ciq:xsdschema:xAL:2.0"
            )
            && seen.insert(&node.namespace)
        {
            report(
                budget,
                out,
                None,
                "unsupported_ade",
                format_args!("Unsupported XML application namespace {}", node.namespace),
            )?;
        }
        if member(node) {
            let href = node.attr(XLINK, "href").filter(|href| !loaded(tree, href));
            unresolved.extend(href.map(|href| (node.name.as_str(), href)));
            for &child in &node.children {
                let target = &tree.nodes[child];
                if !building(target) && !passed_over(node, target) {
                    *objects.entry(&target.name).or_default() += 1;
                }
            }
        }
    }
    // One line per type: a city can have more trees than buildings. They come
    // before the links.
    for (name, count) in objects {
        let mut message = format!("Unsupported CityGML object {name}");
        if count > 1 {
            message.push_str(&format!(" ({count} objects)"));
        }
        report(budget, out, None, "unsupported_city_object", message)?;
    }
    for (name, href) in unresolved {
        report(
            budget,
            out,
            None,
            "unresolved_city_object_member",
            format_args!("Unsupported or unresolved {name} xlink:href {href}"),
        )?;
    }
    Ok(())
}

/// Parse a bounded building-focused CityGML 1.0/2.0 subset. XML namespaces are
/// resolved by quick-xml; DTDs and remote/entity expansion are refused. Source
/// coordinates and axis/unit declarations are preserved, never guessed.
pub fn parse_citygml(bytes: &[u8], options: &ParseOptions) -> Result<CityModel, CityError> {
    let mut budget = Budget::new(&options.limits);
    let tree = xml_tree::read(bytes, options, &mut budget)?;
    let root = &tree.nodes[0];
    if root.name != "CityModel"
        || !matches!(
            &*root.namespace,
            "http://www.opengis.net/citygml/1.0" | "http://www.opengis.net/citygml/2.0"
        )
    {
        return Err(invalid(
            "expected CityGML 1.0/2.0 namespace-qualified CityModel",
        ));
    }
    let version = if root.namespace.ends_with("/1.0") {
        "1.0"
    } else {
        "2.0"
    };
    let metadata = coordinates(&tree, &mut budget)?;
    let mut out = CityModel {
        version: version.into(),
        metadata,
        features: Vec::new(),
        complete: true,
        diagnostics: Vec::new(),
    };
    unsupported(&tree, &mut budget, &mut out)?;
    let mut identities = BTreeMap::new();
    // Explicit ids are unique (the reader refuses duplicates), so a generated
    // one only has to avoid them.
    let explicit: BTreeSet<_> = tree.nodes.iter().filter_map(|n| n.attr(GML, "id")).collect();
    for (i, n) in tree.nodes.iter().enumerate().filter(|(_, n)| building(n)) {
        check(
            identities.len() + 1,
            options.limits.max_objects,
            "CityGML objects",
        )?;
        identities.insert(
            i,
            n.attr(GML, "id")
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    let mut id = format!("citygml-node-{i}");
                    while explicit.contains(id.as_str()) {
                        id.push('_');
                    }
                    id
                }),
        );
    }
    for (&i, id) in &identities {
        let mut parents = Vec::new();
        let mut parent = tree.nodes[i].parent;
        while let Some(p) = parent {
            if let Some(id) = identities.get(&p) {
                // Copied twice: as this feature's parent and that one's child.
                budget.text(id.len().saturating_add(identities[&i].len()))?;
                parents.push(id.clone());
                break;
            }
            parent = tree.nodes[p].parent;
        }
        let attributes = citygml_attributes::read(&tree, i, id, &mut budget, &mut out)?;
        budget.text(id.len() + tree.nodes[i].name.len())?;
        let mut feature = CityFeature {
            id: id.clone(),
            object_type: tree.nodes[i].name.clone(),
            parents,
            children: Vec::new(),
            attributes,
            origin: [0.0; 3],
            mesh: CityMesh::default(),
        };
        citygml_geometry::mesh(&tree, i, &mut feature, options, &mut budget, &mut out)?;
        out.features.push(feature);
    }
    let mut children: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in &out.features {
        for p in &f.parents {
            children.entry(p.clone()).or_default().push(f.id.clone());
        }
    }
    for f in &mut out.features {
        f.children = children.remove(&f.id).unwrap_or_default();
    }
    report_unlisted(&mut budget, &mut out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// #14048: at most `MAX_LISTED` problems are listed, and the others are counted.
    #[test]
    fn problems_past_the_listed_ones_are_only_counted() {
        struct Text<'a>(&'a Cell<usize>);
        impl std::fmt::Display for Text<'_> {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                self.0.set(self.0.get() + 1);
                f.write_str("problem")
            }
        }
        let options = ParseOptions::default();
        let mut budget = Budget::new(&options.limits);
        let mut out = CityModel {
            version: "2.0".into(),
            metadata: Value::Null,
            features: Vec::new(),
            complete: true,
            diagnostics: Vec::new(),
        };
        let built = Cell::new(0);
        for _ in 0..MAX_LISTED + 5 {
            report(&mut budget, &mut out, None, "code", Text(&built)).unwrap();
        }
        assert_eq!(built.get(), MAX_LISTED);
        assert_eq!(out.diagnostics.len(), MAX_LISTED);
        assert_eq!(budget.unlisted, 5);
    }
}
