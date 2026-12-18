// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::display::SourcePrecision;
use crate::{CityError, CityMesh, CityModel, Diagnostic};
use serde_json::{Map, Value};
use std::collections::HashSet;

pub(crate) fn page_precision(root: &Value, scale: [f64; 3]) -> Result<SourcePrecision, CityError> {
    if root["metadata"]["referenceSystem"] != "https://www.opengis.net/def/crs/EPSG/0/7415"
        || root.get("transform").is_none()
        || !scale.iter().all(|&s| s > 0.0 && s <= 0.001)
    {
        return Err(CityError::Invalid(
            "3DBAG requires EPSG:7415 and a positive transform scale of at most 1 mm per axis"
                .into(),
        ));
    }
    Ok(SourcePrecision::new(scale, "3DBAG"))
}

pub(crate) fn check_grid_vertex(vertex: &Value) -> Result<(), CityError> {
    const MAX_EXACT_INTEGER: i64 = 1 << 53;
    if !vertex.as_array().is_some_and(|p| {
        p.iter().all(|v| {
            v.as_i64()
                .is_some_and(|n| (-MAX_EXACT_INTEGER..=MAX_EXACT_INTEGER).contains(&n))
        })
    }) {
        return Err(CityError::Invalid(
            "3DBAG transform requires exactly representable integer vertices".into(),
        ));
    }
    Ok(())
}

pub(crate) fn suppress_parent_footprints(objects: &Map<String, Value>, model: &mut CityModel) {
    let solid_links: HashSet<_> = model
        .features
        .iter()
        .filter(|feature| {
            feature.object_type == "BuildingPart"
                && feature.mesh.parts.iter().any(|p| {
                    matches!(
                        objects[&feature.id]["geometry"][p.geometry_index]["type"].as_str(),
                        Some("Solid" | "MultiSolid" | "CompositeSolid")
                    )
                })
        })
        .flat_map(|f| {
            f.parents
                .iter()
                .map(|parent| (parent.as_str(), f.id.as_str()))
        })
        .collect();
    let suppressed: HashSet<_> = model
        .features
        .iter()
        .filter(|feature| {
            feature.object_type == "Building"
                && feature
                    .children
                    .iter()
                    .any(|child| solid_links.contains(&(feature.id.as_str(), child.as_str())))
                && !feature.mesh.parts.is_empty()
                && feature.mesh.parts.iter().all(|p| {
                    p.lod.as_deref() == Some("0")
                        && objects[&feature.id]["geometry"][p.geometry_index]["type"]
                            == "MultiSurface"
                })
        })
        .map(|f| f.id.clone())
        .collect();
    for feature in &mut model.features {
        if suppressed.contains(&feature.id) {
            feature.mesh = CityMesh::default();
            model.diagnostics.push(Diagnostic {
                code: "parent_footprint_suppressed".into(),
                object_id: Some(feature.id.clone()),
                message: "LoD 0 parent footprint omitted because a linked part has drawable solid geometry".into(),
            });
        }
    }
}
