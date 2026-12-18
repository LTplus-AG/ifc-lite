// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Owned, bounded CityJSON 1.1/2.0 admission. Coordinates remain source XYZ;
//! renderers add each feature's f64 origin before applying their axis/CRS frame.
mod bag;
mod citygml;
mod citygml_geometry;
mod citygml_polygon;
mod display;
mod height_grid;
mod height_grid_seam;
mod limits;
mod parse;
mod tessellate;
mod xml_tree;

pub use citygml::{parse_citygml, parse_citygml_display, CityGmlDisplaySource};
pub use height_grid::{build_height_grid, parse_height_grid, HeightGrid};
pub use height_grid_seam::{
    build_height_grid_seam, parse_height_grid_seam, GridLatticeKey, SeamBridgeInput, SeamSide,
};
pub use limits::{Limits, ParseOptions};
pub use parse::{parse_3dbag_cityjson, parse_cityjson};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, thiserror::Error)]
pub enum CityError {
    #[error("CityJSON limit exceeded: {0}")]
    Limit(String),
    #[error("Invalid CityJSON: {0}")]
    Invalid(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CityModel {
    pub version: String,
    pub metadata: Value,
    pub features: Vec<CityFeature>,
    /// False when any source geometry could not be represented.
    pub complete: bool,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Diagnostic {
    pub code: String,
    pub object_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CityFeature {
    /// Exact CityObjects key, never a synthetic IFC identity.
    pub id: String,
    pub object_type: String,
    pub parents: Vec<String>,
    pub children: Vec<String>,
    pub attributes: Value,
    pub origin: [f64; 3],
    pub mesh: CityMesh,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CityMesh {
    /// Flat source-XYZ coordinates relative to CityFeature::origin.
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub uvs: Vec<f32>,
    pub indices: Vec<u32>,
    pub parts: Vec<CityMeshPart>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CityMeshPart {
    pub name: String,
    pub first_index: usize,
    pub index_count: usize,
    pub geometry_index: usize,
    /// Stable flattened surface ordinal within the source geometry.
    pub surface_index: usize,
    /// Boundary path (solid, shell, surface as applicable).
    pub boundary_path: Vec<usize>,
    pub lod: Option<String>,
    /// Full referenced semantic surface, including its custom attributes.
    pub semantic: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_tessellation: Option<DisplayTessellation>,
}

/// A surface recovered for display using a bounded source grid plane band.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisplayTessellation {
    pub plane_band_m: f64,
    pub grid_limit_m: f64,
}
