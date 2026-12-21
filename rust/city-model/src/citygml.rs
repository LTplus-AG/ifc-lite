// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::citygml_geometry;
use crate::limits::{check, Budget};
use crate::xml_tree::{self, invalid, Node, Tree, GML, XLINK};
use crate::{CityError, CityFeature, CityMesh, CityModel, ParseOptions};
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
/// Record a CityGML problem, capped in number and (by the budget) in size.
pub(crate) fn report(
    budget: &mut Budget<'_>,
    out: &mut CityModel,
    id: Option<&str>,
    code: &str,
    message: impl Into<String>,
) -> Result<(), CityError> {
    check(out.diagnostics.len() + 1, 1000, "CityGML diagnostics")?;
    budget.diagnose(out, id, code, message)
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
fn attrs(tree: &Tree, root: usize) -> Value {
    let mut attributes = Map::new();
    let mut generics = Map::new();
    for &child in &tree.nodes[root].children {
        let n = &tree.nodes[child];
        if n.children.is_empty()
            && (city_namespace(&n.namespace) || *n.namespace == *GML)
            && !n.text.trim().is_empty()
        {
            let value = json!({"value":n.text.trim(),"uom":n.attr("","uom"),"codeSpace":n.attr("","codeSpace"),"namespace":&*n.namespace});
            attributes.insert(n.name.clone(), value);
        } else if n.namespace.contains("/generics/") && n.name.ends_with("Attribute") {
            if let Some(name) = n.attr("", "name") {
                if let Some(value) = n
                    .children
                    .iter()
                    .map(|&i| &tree.nodes[i])
                    .find(|v| v.name == "value" && v.namespace == n.namespace)
                {
                    generics.insert(
                        name.into(),
                        json!({"value":value.text.trim(),"type":n.name}),
                    );
                }
            }
        }
    }
    attributes.insert("sourceNode".into(), json!(root));
    attributes.insert("sourceId".into(), json!(tree.nodes[root].attr(GML, "id")));
    // Generic names are free text: one that repeats a modelled property or a
    // source identity field is kept beside it, never instead of it.
    for (name, value) in generics {
        let mut key = name;
        while attributes.contains_key(&key) {
            key.insert_str(0, "generic:");
        }
        attributes.insert(key, value);
    }
    Value::Object(attributes)
}
fn unsupported(tree: &Tree, budget: &mut Budget<'_>, out: &mut CityModel) -> Result<(), CityError> {
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    for node in &tree.nodes {
        if node.namespace.contains("/appearance/") {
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
                format!("Unsupported XML application namespace {}", node.namespace),
            )?;
        }
        if city_namespace(&node.namespace) && node.name == "cityObjectMember" {
            if let Some(href) = node.attr(XLINK, "href") {
                report(
                    budget,
                    out,
                    None,
                    "unresolved_city_object_member",
                    format!("Unsupported or unresolved cityObjectMember xlink:href {href}"),
                )?;
            }
            for &child in &node.children {
                let target = &tree.nodes[child];
                if !building(target) {
                    report(
                        budget,
                        out,
                        None,
                        "unsupported_city_object",
                        format!("Unsupported CityGML object {}", target.name),
                    )?;
                }
            }
        }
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
        let attributes = attrs(&tree, i);
        budget.metadata(&attributes)?;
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
    Ok(out)
}
