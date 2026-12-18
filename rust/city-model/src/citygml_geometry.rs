// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::citygml::{building, city_namespace, report};
use crate::citygml_polygon::{polygon, supported_gml};
use crate::display::SourcePrecision;
use crate::limits::Budget;
use crate::tessellate::append_surface;
use crate::xml_tree::{Tree, GML, XLINK};
use crate::{CityError, CityFeature, CityMeshPart, CityModel, ParseOptions};
use serde_json::{json, Value};
use std::collections::HashSet;

fn selected_lod(tree: &Tree, root: usize, options: &ParseOptions) -> (Option<String>, bool) {
    let mut values = Vec::new();
    let mut stack = vec![root];
    while let Some(i) = stack.pop() {
        let n = &tree.nodes[i];
        if i != root && building(n) {
            continue;
        }
        if let Some(l) = node_lod(tree, i) {
            values.push(l);
        }
        stack.extend(&n.children);
    }
    let available = options
        .preferred_lod
        .as_ref()
        .is_none_or(|lod| values.is_empty() || values.contains(lod));
    (
        options
            .preferred_lod
            .clone()
            .or_else(|| values.into_iter().max()),
        available,
    )
}
fn node_lod(tree: &Tree, mut i: usize) -> Option<String> {
    loop {
        let n = &tree.nodes[i];
        if city_namespace(&n.namespace) && n.name.starts_with("lod") {
            if let Some(l) = n.name.as_bytes().get(3).filter(|b| b.is_ascii_digit()) { // not-an-attribute: lodN element name byte
                return Some((*l as char).to_string());
            }
        }
        match n.parent {
            Some(parent) => i = parent,
            None => return None,
        }
    }
}
fn semantic(tree: &Tree, mut i: usize) -> Value {
    loop {
        let n = &tree.nodes[i];
        if city_namespace(&n.namespace) && n.name.ends_with("Surface") && !n.name.starts_with("lod")
        {
            return json!({"type":n.name,"sourceId":n.attr(GML,"id")});
        }
        match n.parent {
            Some(parent) => i = parent,
            None => return json!({"type":"Surface"}),
        }
    }
}

pub(crate) fn mesh(
    tree: &Tree,
    root: usize,
    feature: &mut CityFeature,
    options: &ParseOptions,
    precision: Option<SourcePrecision>,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<(), CityError> {
    let (selected, available) = selected_lod(tree, root, options);
    if !available {
        report(
            out,
            Some(&feature.id),
            "missing_lod",
            format!("Requested LoD {selected:?} is unavailable"),
        )?;
    }
    let mut stack = vec![(root, false)];
    let mut visited = HashSet::new();
    let mut path = HashSet::new();
    let mut origin = None;
    while let Some((i, exit)) = stack.pop() {
        if exit {
            path.remove(&i);
            continue;
        }
        budget.references(1)?;
        if path.contains(&i) {
            report(
                out,
                Some(&feature.id),
                "cyclic_xlink",
                "Cyclic local geometry XLink",
            )?;
            continue;
        }
        // A polygon id is a source identity; solid XLinks plus boundedBy
        // definitions describe the same surface, not two accumulated solids.
        if !visited.insert(i) {
            continue;
        }
        let node = &tree.nodes[i];
        if i != root && building(node) {
            continue;
        }
        if node.namespace != GML && !city_namespace(&node.namespace) {
            continue;
        }
        // LoD belongs to the referencing property. A referenced Polygon can
        // be defined under another LoD without changing this occurrence's LoD.
        if city_namespace(&node.namespace)
            && node.name.starts_with("lod")
            && node_lod(tree, i).as_ref() != selected.as_ref()
        {
            continue;
        }
        if node.namespace == GML && !supported_gml(&node.name) {
            report(
                out,
                Some(&feature.id),
                "unsupported_geometry",
                format!("Unsupported GML geometry {}", node.name),
            )?;
            continue;
        }
        if city_namespace(&node.namespace) && node.name.contains("ImplicitRepresentation") {
            report(
                out,
                Some(&feature.id),
                "unsupported_geometry",
                "Implicit CityGML geometry unsupported",
            )?;
            continue;
        }
        if node.is(GML, "Polygon") {
            emit_polygon(
                tree,
                i,
                feature,
                &mut origin,
                selected.clone(),
                precision,
                budget,
                out,
            )?;
            continue;
        }
        path.insert(i);
        stack.push((i, true));
        if let Some(href) = node.attr(XLINK, "href") {
            if let Some(id) = href.strip_prefix('#') {
                if let Some(&target) = tree.ids.get(id) {
                    let n = &tree.nodes[target];
                    if n.namespace == GML
                        && matches!(
                            n.name.as_str(),
                            "Polygon"
                                | "MultiSurface"
                                | "CompositeSurface"
                                | "Solid"
                                | "surfaceMember"
                        )
                    {
                        stack.push((target, false));
                    } else {
                        report(
                            out,
                            Some(&feature.id),
                            "unsupported_xlink_target",
                            format!("Unsupported local target {href}"),
                        )?;
                    }
                } else {
                    report(
                        out,
                        Some(&feature.id),
                        "missing_xlink_target",
                        format!("Missing local target {href}"),
                    )?;
                }
            } else {
                report(
                    out,
                    Some(&feature.id),
                    "remote_xlink",
                    format!("External XLink is not fetched: {href}"),
                )?;
            }
        }
        for &child in node.children.iter().rev() {
            stack.push((child, false));
        }
    }
    if selected.is_some() && feature.mesh.parts.is_empty() {
        report(
            out,
            Some(&feature.id),
            "empty_geometry",
            "Selected CityGML geometry has no renderable surfaces",
        )?;
    }
    feature.origin = origin.unwrap_or([0.0; 3]);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn emit_polygon(
    tree: &Tree,
    i: usize,
    feature: &mut CityFeature,
    origin: &mut Option<[f64; 3]>,
    lod: Option<String>,
    precision: Option<SourcePrecision>,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<(), CityError> {
    budget.surface()?;
    match polygon(tree, i, budget) {
        Ok((boundaries, vertices)) => {
            budget.source_vertices(vertices.len())?;
            let first_index = feature.mesh.indices.len();
            let precision = precision.filter(|grid| grid.matches_grid(&vertices));
            match append_surface(
                &boundaries,
                &vertices,
                origin,
                &mut feature.mesh,
                budget,
                precision,
            ) {
                Ok(surface) => {
                    let mut semantic = semantic(tree, i);
                    semantic["polygonId"] = json!(tree.nodes[i].attr(GML, "id"));
                    budget.metadata(&semantic)?;
                    feature.mesh.parts.push(CityMeshPart {
                        name: semantic["type"].as_str().unwrap_or("Surface").into(),
                        first_index,
                        index_count: surface.index_count,
                        geometry_index: 0,
                        surface_index: feature.mesh.parts.len(),
                        boundary_path: vec![i],
                        lod,
                        semantic: Some(semantic),
                        display_tessellation: surface.accepted_band,
                    });
                }
                Err(CityError::Limit(n)) => return Err(CityError::Limit(n)),
                Err(error) => report(
                    out,
                    Some(&feature.id),
                    "surface_refused",
                    format!("XML polygon node {i}: {error}"),
                )?,
            }
        }
        Err(CityError::Limit(n)) => return Err(CityError::Limit(n)),
        Err(error) => report(
            out,
            Some(&feature.id),
            "surface_refused",
            format!("XML polygon node {i}: {error}"),
        )?,
    }
    Ok(())
}
