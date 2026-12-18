// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::limits::{check, Budget};
use crate::xml_tree::{invalid, Tree, GML, XLINK};
use crate::CityError;
use serde_json::{json, Value};

fn positions(tree: &Tree, i: usize, budget: &mut Budget<'_>) -> Result<Vec<[f64; 3]>, CityError> {
    let n = &tree.nodes[i];
    if !n.children.is_empty() {
        return Err(invalid("coordinate text contains child elements"));
    }
    let dimension = tree
        .inherited(i, "srsDimension")
        .map(str::parse::<usize>)
        .transpose()
        .map_err(|_| invalid("invalid srsDimension"))?
        .unwrap_or(3);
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
    if let Some(count) = n.attr("", "count") {
        if count.parse::<usize>().ok() != Some(points.len()) {
            return Err(invalid("posList count does not match coordinates"));
        }
    }
    budget.references(points.len())?;
    Ok(points)
}

pub(crate) fn polygon(
    tree: &Tree,
    root: usize,
    budget: &mut Budget<'_>,
) -> Result<(Value, Vec<[f64; 3]>), CityError> {
    let mut rings = Vec::new();
    let mut vertices = Vec::new();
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
    Ok((json!(rings), vertices))
}

pub(crate) fn supported_gml(name: &str) -> bool {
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
