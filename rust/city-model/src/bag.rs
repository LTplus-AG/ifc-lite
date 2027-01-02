// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::limits::Budget;
use crate::{CityError, CityMesh, CityModel};
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::fmt;

#[derive(Clone, Copy)]
pub(crate) struct SourcePrecision([f64; 3]);

#[derive(Debug)]
pub(crate) struct PlaneBand {
    pub(crate) width: f64,
    pub(crate) limit: f64,
}

impl fmt::Display for PlaneBand {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "plane band {:.9} m (grid limit {:.9} m)",
            self.width, self.limit
        )
    }
}

impl SourcePrecision {
    pub(crate) fn from_page(root: &Value, scale: [f64; 3]) -> Result<Self, CityError> {
        if root["metadata"]["referenceSystem"] != "https://www.opengis.net/def/crs/EPSG/0/7415"
            || root.get("transform").is_none()
            || !scale.iter().all(|&s| s > 0.0 && s <= 0.001)
        {
            return Err(CityError::Invalid(
                "3DBAG requires EPSG:7415 and a positive transform scale of at most 1 mm per axis"
                    .into(),
            ));
        }
        Ok(Self(scale))
    }

    pub(crate) fn plane_band(
        self,
        normal: [f64; 3],
        min: f64,
        max: f64,
    ) -> Result<PlaneBand, CityError> {
        // Rounding by at most half a cell on every axis puts a sample within
        // half the projected cell width of a plane. A freely translated plane
        // parallel to Newell's normal can contain the samples in that band
        // exactly when their signed distance range fits in one projected cell.
        let limit = normal
            .iter()
            .zip(self.0)
            .map(|(n, s)| n.abs() * s)
            .sum::<f64>();
        let band = PlaneBand {
            width: max - min,
            limit,
        };
        // A nanometre covers f64 subtraction roundoff at RD New coordinates.
        if band.width <= limit + 1e-9 {
            Ok(band)
        } else {
            Err(CityError::Invalid(format!(
                "non-planar surface exceeds 3DBAG {band}"
            )))
        }
    }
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

pub(crate) fn suppress_parent_footprints(
    objects: &Map<String, Value>,
    budget: &mut Budget<'_>,
    model: &mut CityModel,
) -> Result<(), CityError> {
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
    let suppressed: Vec<_> = model
        .features
        .iter()
        .enumerate()
        .filter(|(_, feature)| {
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
        .map(|(index, feature)| (index, feature.id.clone()))
        .collect();
    for (index, id) in suppressed {
        budget.note(
            model,
            Some(&id),
            "parent_footprint_suppressed",
            "LoD 0 parent footprint omitted because a linked part has drawable solid geometry",
        )?;
        model.features[index].mesh = CityMesh::default();
    }
    Ok(())
}

// A projection can make an original 3D boundary edge appear redundant to the
// triangulator. Keep the boundary exactly so adjacent faces can share it.
pub(crate) fn check_boundary_edges(
    ring_lengths: impl Iterator<Item = usize>,
    indices: &[usize],
) -> Result<(), CityError> {
    let edge = |a: usize, b: usize| (a.min(b), a.max(b));
    let mut boundary = HashSet::new();
    let mut start = 0;
    for len in ring_lengths {
        boundary.extend((0..len).map(|i| edge(start + i, start + (i + 1) % len)));
        start += len;
    }
    let mut interior = HashSet::new();
    let mut paired = HashSet::new();
    for t in indices.chunks_exact(3) {
        for e in [edge(t[0], t[1]), edge(t[1], t[2]), edge(t[2], t[0])] {
            if boundary.remove(&e) || interior.remove(&e) {
                paired.insert(e);
            } else if paired.contains(&e) {
                return Err(CityError::Invalid(
                    "tessellation repeats an edge".into(),
                ));
            } else {
                interior.insert(e);
            }
        }
    }
    if !boundary.is_empty() || !interior.is_empty() {
        return Err(CityError::Invalid(
            "tessellation does not preserve ring edges".into(),
        ));
    }
    Ok(())
}
