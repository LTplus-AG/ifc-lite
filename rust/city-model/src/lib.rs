// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Owned, bounded CityJSON 1.1/2.0 admission. Coordinates remain source XYZ;
//! renderers add each feature's f64 origin before applying their axis/CRS frame.
mod bag;
mod citygml;
mod citygml_attributes;
mod citygml_geometry;
mod citygml_lookup;
mod decimals;
mod height_grid;
mod height_grid_seam;
mod height_grid_strip;
mod limits;
mod parse;
mod plan_check;
mod quantize;
mod tessellate;
mod xml_tree;

pub use citygml::parse_citygml;
pub use height_grid::{build_height_grid, parse_height_grid, HeightGrid};
pub use height_grid_seam::{build_height_grid_seam, parse_height_grid_seam, GridLatticeKey, SeamBridgeInput, SeamSide};
pub use limits::{Limits, ParseOptions};
pub use parse::{parse_3dbag_cityjson, parse_cityjson};
use serde::{ser::SerializeStruct, Deserialize, Serialize, Serializer};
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
    /// False when something that the reader looks for in the source could not be
    /// represented. The README names what it does not look for.
    pub complete: bool,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Diagnostic {
    pub code: String,
    pub object_id: Option<String>,
    pub message: String,
}
/// The fields, and for `diagnostics_not_listed` its number as `count`.
impl Serialize for Diagnostic {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let count = citygml::not_listed(self);
        let fields = 3 + usize::from(count.is_some());
        let mut out = serializer.serialize_struct("Diagnostic", fields)?;
        out.serialize_field("code", &self.code)?;
        out.serialize_field("object_id", &self.object_id)?;
        out.serialize_field("message", &self.message)?;
        if let Some(count) = count {
            out.serialize_field("count", &count)?;
        }
        out.end()
    }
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
}
