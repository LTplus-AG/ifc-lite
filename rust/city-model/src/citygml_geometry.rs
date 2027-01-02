// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::citygml::{building, city_namespace, report};
use crate::citygml_lookup::{follow, node_lod, selected_lod};
use crate::decimals::Decimals;
use crate::limits::{check, Budget};
use crate::tessellate::{append_surface, Rounding};
use crate::xml_tree::{invalid, Tree, GML, XLINK};
use crate::{CityError, CityFeature, CityMeshPart, CityModel, ParseOptions};
use serde_json::{json, Value};
use std::collections::{hash_map::Entry, HashMap, HashSet};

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
/// The positions of one `pos` or `posList`, charged to the budget.
fn positions(tree: &Tree, i: usize, budget: &mut Budget<'_>) -> Result<Vec<[f64; 3]>, CityError> {
    let n = &tree.nodes[i];
    if !n.children.is_empty() {
        return Err(invalid("coordinate text contains child elements"));
    }
    let declared = tree.inherited(i, "srsDimension");
    let axes = || tree.inherited(i, "axisLabels");
    let axes = declared.is_none().then(axes).flatten();
    let count = n.attr("", "count");
    let texts = [Some(n.text.as_str()), declared, axes, count];
    for text in texts.into_iter().flatten() {
        budget.source_text(text)?;
    }
    let dimension = match declared {
        Some(declared) => declared
            .parse::<usize>()
            .map_err(|_| invalid("invalid srsDimension"))?,
        // CityGML coordinates are 3D. Axis labels that say otherwise leave no
        // safe way to group the numbers.
        None => match axes {
            Some(axes) if axes.split_whitespace().count() != 3 => {
                return Err(invalid(
                    "axisLabels are not three-dimensional and srsDimension is undeclared",
                ))
            }
            _ => 3,
        },
    };
    if dimension != 2 && dimension != 3 {
        return Err(invalid(
            "only explicit two or three dimensional coordinates are supported",
        ));
    }
    let mut points = Vec::new();
    let mut point = [0.0; 3];
    let mut component = 0usize;
    for token in n.text.split_whitespace() {
        point[component] = token
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .ok_or_else(|| invalid("nonfinite or invalid GML coordinate"))?;
        component += 1;
        if component == dimension {
            check(
                points.len() + 1,
                budget.limits.max_polygon_vertices,
                "polygon coordinate vertices",
            )?;
            budget.references(1)?;
            points.push(point);
            point = [0.0; 3];
            component = 0;
        }
    }
    if component != 0 || points.is_empty() {
        return Err(invalid("coordinate count does not match srsDimension"));
    }
    if n.name == "pos" && points.len() != 1 {
        return Err(invalid("gml:pos requires one position"));
    }
    if let Some(count) = count {
        if count.parse::<usize>().ok() != Some(points.len()) {
            return Err(invalid("posList count does not match coordinates"));
        }
    }
    Ok(points)
}
fn polygon(
    tree: &Tree,
    root: usize,
    budget: &mut Budget<'_>,
) -> Result<(Value, Vec<[f64; 3]>, Rounding), CityError> {
    let mut rings = Vec::new();
    let mut vertices = Vec::new();
    let mut decimals = Decimals::default();
    let node = &tree.nodes[root];
    for boundary in &node.children {
        let b = &tree.nodes[*boundary];
        if !b.is(GML, "exterior") && !b.is(GML, "interior") {
            return Err(invalid("unsupported Polygon boundary child"));
        }
        let ring_node = b
            .children
            .first()
            .copied()
            .filter(|_| b.children.len() == 1)
            .ok_or_else(|| invalid("boundary must contain one LinearRing"))?;
        let ring = &tree.nodes[ring_node];
        if !ring.is(GML, "LinearRing") || ring.attr(XLINK, "href").is_some() {
            return Err(invalid("only inline LinearRing boundaries are supported"));
        }
        let mut coordinates = Vec::new();
        for &child in &ring.children {
            let n = &tree.nodes[child];
            if !n.is(GML, "pos") && !n.is(GML, "posList") {
                return Err(invalid("unsupported LinearRing coordinate representation"));
            }
            coordinates.extend(positions(tree, child, budget)?);
            decimals.read(&n.text);
            check(
                coordinates.len(),
                budget.limits.max_polygon_vertices,
                "polygon coordinate vertices",
            )?;
        }
        if coordinates.len() < 4 || coordinates.first() != coordinates.last() {
            return Err(invalid(
                "LinearRing must be explicitly closed with at least four positions",
            ));
        }
        check(
            vertices.len().saturating_add(coordinates.len()),
            budget.limits.max_polygon_vertices,
            "polygon vertices",
        )?;
        let indices: Vec<_> = (vertices.len()..vertices.len() + coordinates.len()).collect();
        vertices.extend(coordinates);
        if b.name == "exterior" {
            if !rings.is_empty() {
                return Err(invalid("exterior must appear once before interiors"));
            }
            rings.insert(0, json!(indices));
        } else {
            if rings.is_empty() {
                return Err(invalid("interior precedes exterior"));
            }
            rings.push(json!(indices));
        }
    }
    check(
        vertices.len(),
        budget.limits.max_vertices,
        "source vertices",
    )?;
    Ok((json!(rings), vertices, decimals.rounding()))
}

pub(crate) fn mesh(
    tree: &Tree,
    root: usize,
    feature: &mut CityFeature,
    options: &ParseOptions,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<(), CityError> {
    let (selected, available, has_lod) = selected_lod(tree, root, options);
    if !available && has_lod {
        report(
            budget,
            out,
            Some(&feature.id),
            "missing_lod",
            format_args!("Requested LoD {selected:?} is unavailable"),
        )?;
    }
    // The flag says whether this occurrence sits inside the selected LoD property.
    // Geometry outside any LoD property has no LoD, so it must not be given one.
    let mut stack = vec![(root, false, false)];
    let mut visited = HashSet::new();
    // Each polygon's mesh part, if it was accepted.
    let mut emitted = HashMap::new();
    let mut undeclared = HashSet::new();
    let mut path = HashSet::new();
    let mut origin = None;
    while let Some((i, exit, in_lod)) = stack.pop() {
        if exit {
            path.remove(&i);
            continue;
        }
        budget.references(1)?;
        if path.contains(&i) {
            report(
                budget,
                out,
                Some(&feature.id),
                "cyclic_xlink",
                "Cyclic local geometry XLink",
            )?;
            continue;
        }
        // A polygon id is a source identity; solid XLinks plus boundedBy
        // definitions describe the same surface, not two accumulated solids.
        if !visited.insert((i, in_lod)) {
            continue;
        }
        let node = &tree.nodes[i];
        if i != root && building(node) {
            continue;
        }
        if *node.namespace != *GML && !city_namespace(&node.namespace) {
            continue;
        }
        // LoD belongs to the referencing property. A referenced Polygon can
        // be defined under another LoD without changing this occurrence's LoD.
        let lod_property = city_namespace(&node.namespace) && node.name.starts_with("lod");
        if lod_property && node_lod(tree, i).as_ref() != selected.as_ref() {
            continue;
        }
        let in_lod = in_lod || lod_property;
        if *node.namespace == *GML && !supported_gml(&node.name) {
            report(
                budget,
                out,
                Some(&feature.id),
                "unsupported_geometry",
                format_args!("Unsupported GML geometry {}", node.name),
            )?;
            continue;
        }
        if city_namespace(&node.namespace) && node.name.contains("ImplicitRepresentation") {
            report(
                budget,
                out,
                Some(&feature.id),
                "unsupported_geometry",
                "Implicit CityGML geometry unsupported",
            )?;
            continue;
        }
        if node.is(GML, "Polygon") {
            if !in_lod && options.preferred_lod.is_some() {
                undeclared.insert(i);
                continue;
            }
            let lod = selected.as_ref().filter(|_| in_lod);
            // Refusals occupy a source ordinal, repeated XLinks do not.
            let ordinal = emitted.len();
            match emitted.entry(i) {
                Entry::Vacant(entry) => {
                    let part = feature.mesh.parts.len();
                    emit_polygon(tree, (i, ordinal), feature, &mut origin, lod.cloned(), budget, out)?;
                    entry.insert((feature.mesh.parts.len() > part).then_some(part));
                }
                // Seen before without a LoD; this occurrence declares it.
                Entry::Occupied(entry) => {
                    if let (Some(lod), Some(part)) = (lod, *entry.get()) {
                        let part = &mut feature.mesh.parts[part];
                        if part.lod.is_none() {
                            budget.text(lod.len())?;
                            part.lod = Some(lod.clone());
                        }
                    }
                }
            }
            continue;
        }
        path.insert(i);
        stack.push((i, true, in_lod));
        if let Some(href) = node.attr(XLINK, "href") {
            let target = follow(tree, href, &feature.id, budget, out)?;
            stack.extend(target.map(|target| (target, false, in_lod)));
        }
        for &child in node.children.iter().rev() {
            stack.push((child, false, in_lod));
        }
    }
    if undeclared.iter().any(|i| !emitted.contains_key(i)) {
        report(
            budget,
            out,
            Some(&feature.id),
            "missing_lod",
            "Geometry without a declared LoD was left out of an exact LoD request",
        )?;
    }
    if selected.is_some() && feature.mesh.parts.is_empty() {
        report(
            budget,
            out,
            Some(&feature.id),
            "empty_geometry",
            "Selected CityGML geometry has no renderable surfaces",
        )?;
    }
    feature.origin = origin.unwrap_or([0.0; 3]);
    Ok(())
}

fn emit_polygon(
    tree: &Tree,
    (i, ordinal): (usize, usize),
    feature: &mut CityFeature,
    origin: &mut Option<[f64; 3]>,
    lod: Option<String>,
    budget: &mut Budget<'_>,
    out: &mut CityModel,
) -> Result<(), CityError> {
    budget.surface()?;
    match polygon(tree, i, budget) {
        Ok((boundaries, vertices, rounding)) => {
            budget.source_vertices(vertices.len())?;
            let first_index = feature.mesh.indices.len();
            match append_surface(&boundaries, &vertices, origin, &mut feature.mesh, budget, rounding) {
                Ok(surface) => {
                    if let Some(band) = surface.accepted_band {
                        let message = format!("XML polygon node {i}: {band}");
                        budget.note(out, Some(&feature.id), "surface_quantization_accepted", message)?;
                        budget.noted += 1;
                    }
                    let mut semantic = semantic(tree, i);
                    semantic["polygonId"] = json!(tree.nodes[i].attr(GML, "id"));
                    let name = semantic["type"].as_str().unwrap_or("Surface");
                    budget.metadata(&semantic)?;
                    budget.text(name.len() + lod.as_ref().map_or(0, String::len))?;
                    feature.mesh.parts.push(CityMeshPart {
                        name: name.into(),
                        first_index,
                        index_count: surface.index_count,
                        geometry_index: 0,
                        surface_index: ordinal,
                        boundary_path: vec![i],
                        lod,
                        semantic: Some(semantic),
                    });
                }
                Err(CityError::Limit(n)) => return Err(CityError::Limit(n)),
                Err(error) => report(
                    budget,
                    out,
                    Some(&feature.id),
                    "surface_refused",
                    format_args!("XML polygon node {i}: {error}"),
                )?,
            }
        }
        Err(CityError::Limit(n)) => return Err(CityError::Limit(n)),
        Err(error) => report(
            budget,
            out,
            Some(&feature.id),
            "surface_refused",
            format_args!("XML polygon node {i}: {error}"),
        )?,
    }
    Ok(())
}

fn supported_gml(name: &str) -> bool {
    matches!(
        name,
        "Polygon"
            | "MultiSurface"
            | "CompositeSurface"
            | "Solid"
            | "MultiSolid"
            | "CompositeSolid"
            | "surfaceMember"
            | "surfaceMembers"
            | "solidMember"
            | "solidMembers"
            | "exterior"
            | "interior"
            | "MultiGeometry"
            | "geometryMember"
            | "geometryMembers"
            | "name"
            | "description"
            | "boundedBy"
            | "Envelope"
            | "lowerCorner"
            | "upperCorner"
            | "metaDataProperty"
            | "descriptionReference"
            | "identifier"
    )
}
