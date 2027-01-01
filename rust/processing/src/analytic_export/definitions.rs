// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reusable authored source geometry and explicit product occurrences.

use std::collections::BTreeMap;
use ifc_lite_geometry::analytic::{AnalyticBoundarySource, AnalyticCurveSegment, AnalyticStatus,
    AnalyticSweptDisk, OwnedDirectrix};
use serde::Serialize;

use nalgebra::Matrix4;

/// A context is a top-level representation for a direct solid, or the ordered
/// `IfcRepresentationMap` IDs for a mapped solid. MappingTarget IDs are excluded
/// so occurrences of one map share their source definition.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AnalyticSourceContext {
    Direct { representation_id: u32 },
    Mapped { representation_map_path: Vec<u32> },
}

/// Stable within and across reads of the same IFC bytes.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct AnalyticSourceKey {
    pub model_sha256: String,
    pub schema: Option<String>,
    /// Sixteen hex digits preserve f64 identity through JSON/JavaScript.
    pub length_unit_scale_bits: String,
    pub context: AnalyticSourceContext,
    pub solid_id: u32,
}

/// Compatible name for source keys returned by swept-disk APIs.
pub type SweptDiskSourceKey = AnalyticSourceKey;
/// Compatible name for source contexts returned by swept-disk APIs.
pub type SweptDiskSourceContext = AnalyticSourceContext;

/// Original `IfcSweptDiskSolid` geometry in IFC file length units.
#[derive(Debug, Clone, Serialize)]
pub struct SweptDiskDefinition {
    pub key: SweptDiskSourceKey,
    pub directrix_id: u32,
    #[serde(rename = "Radius")]
    pub radius: f64,
    #[serde(rename = "InnerRadius")]
    pub inner_radius: Option<f64>,
    #[serde(rename = "Directrix")]
    pub directrix: Vec<AnalyticCurveSegment>,
    pub status: AnalyticStatus,
    /// Original solid-level parameter bounds, in the directrix's own parameter.
    #[serde(skip)]
    pub start_param: Option<f64>,
    #[serde(skip)]
    pub end_param: Option<f64>,
    /// Original solid/directrix graph and the exact directrix it owns (original
    /// rational coefficients, weights and knot interval in file units). `None`
    /// unless extracted inside `ifc_lite_geometry::analytic::with_source_capture`.
    /// `Directrix` and `status` keep their line/arc interpretation. Not
    /// serialized: export output stays unchanged.
    #[serde(skip)]
    pub source: Option<AnalyticBoundarySource>,
    #[serde(skip)]
    pub owned_directrix: Option<OwnedDirectrix>,
}

/// One use of a source solid. Matrix is column-major f64 and maps raw IFC
/// source coordinates directly to absolute IFC Z-up world metres. It includes
/// model length units, object placement and every enclosing mapping transform.
#[derive(Debug, Clone, Serialize)]
pub struct SweptDiskInstance {
    pub ordinal: usize,
    pub source: SweptDiskSourceKey,
    pub product_id: u32,
    pub solid_id: u32,
    pub mapping_path: Vec<u32>,
    pub source_modified: bool,
    pub world_from_source: Option<[f64; 16]>,
    pub status: AnalyticStatus,
}

/// Bounded source/instance view of authored swept disks.
#[derive(Debug, Clone, Serialize)]
pub struct SweptDiskDefinitions {
    pub up_axis: &'static str,
    pub source_units: &'static str,
    pub world_units: &'static str,
    pub coordinate_space: &'static str,
    pub model_sha256: String,
    pub schema: Option<String>,
    /// Of the first project. A source of another project carries its own
    /// scale in `key.length_unit_scale_bits`.
    pub length_unit_scale: f64,
    pub sources: Vec<SweptDiskDefinition>,
    pub instances: BTreeMap<u32, Vec<SweptDiskInstance>>,
    pub diagnostics: Vec<String>,
}

impl SweptDiskDefinitions {
    pub(super) fn new(content: &[u8], unit_scale: f64) -> Self {
        let model_sha256 = model_sha256(content);
        let schema = ifc_lite_core::declared_schema_bounded(content);
        Self { up_axis: "Z", source_units: "ifc_file_length_units",
            world_units: "m", coordinate_space: "absolute_ifc_world",
            model_sha256, schema, length_unit_scale: unit_scale,
            sources: Vec::new(), instances: BTreeMap::new(), diagnostics: Vec::new() }
    }

    /// `unit_scale` is that of the project that owns the product (#14634).
    pub(super) fn key(&self, unit_scale: f64, context: AnalyticSourceContext, solid_id: u32) -> AnalyticSourceKey {
        source_key(&self.model_sha256, self.schema.as_deref(), unit_scale,
            context, solid_id)
    }
}

impl SweptDiskDefinition {
    pub(super) fn from_disk(key: SweptDiskSourceKey, disk: &AnalyticSweptDisk) -> Self {
        Self { key, directrix_id: disk.directrix_id, radius: disk.radius,
            inner_radius: disk.inner_radius, directrix: disk.segments.clone(),
            status: disk.status.clone(), start_param: disk.start_param,
            end_param: disk.end_param, source: disk.source.clone(),
            owned_directrix: disk.owned_directrix.clone() }
    }

    /// Whether this source, read before in the units of another project, reads the same here.
    pub(super) fn reads_as(&self, disk: &AnalyticSweptDisk) -> bool {
        self.directrix == disk.segments && self.status == disk.status
            && self.source == disk.source && self.owned_directrix == disk.owned_directrix
    }
}

pub(super) fn model_sha256(content: &[u8]) -> String {
    crate::fingerprint::sha256_hex(content)
}

pub(super) fn source_key(
    model_sha256: &str, schema: Option<&str>, length_unit_scale: f64,
    context: AnalyticSourceContext, solid_id: u32,
) -> AnalyticSourceKey {
    AnalyticSourceKey { model_sha256: model_sha256.to_owned(),
        schema: schema.map(str::to_owned),
        length_unit_scale_bits: format!("{:016x}", length_unit_scale.to_bits()),
        context, solid_id }
}

pub(super) fn source_matrix(transform: &Matrix4<f64>, unit_scale: f64) -> Option<[f64; 16]> {
    if !unit_scale.is_finite() || unit_scale <= 0.0 || transform.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let mut matrix = *transform;
    for column in 0..3 {
        for row in 0..3 { matrix[(row, column)] *= unit_scale; }
    }
    matrix
        .iter()
        .all(|v| v.is_finite())
        .then(|| ifc_lite_geometry::math::mat4::col_major_array(&matrix))
}
