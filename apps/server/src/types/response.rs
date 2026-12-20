// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Response types for the API.
//!
//! Shared types (ParseResponse, ModelMetadata, CoordinateInfo, ProcessingStats) are
//! re-exported from the `ifc-lite-processing` crate. Server-only types remain here.

use super::MeshData;
use ifc_lite_processing::SymbolicDataWithProvenance;
use serde::{Deserialize, Serialize};

// Re-export shared types from the processing crate
pub use ifc_lite_processing::{MeshCoordinateSpace, ModelMetadata, ParseResponse, ProcessingStats};

/// Metadata-only response (no geometry).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataResponse {
    /// Total number of entities.
    pub entity_count: usize,
    /// Geometry jobs a default parse schedules: the parse response's
    /// `metadata.geometry_entity_count` for the same file (#8341).
    pub geometry_count: usize,
    /// IFC schema version.
    pub schema_version: String,
    /// File size in bytes.
    pub file_size: usize,
    /// Records the scan refused because their instance name does not fit
    /// `u32` (#3395). Non-zero means `entity_count` is short by this many —
    /// the file declares records this response does not count.
    pub oversized_id_count: usize,
    /// Whether the scan dropped a record with no terminating `;` of its own
    /// (an unterminated or unescaped string, an unterminated comment, or a
    /// truncated file — #3695, #4179, #7541).
    /// `true` means `entity_count` is short: a partial view of the file, not
    /// a smaller file. The scan resumes where a real boundary remains (the
    /// record's own `)`, or for a misread quote the next declaration that
    /// begins a line) and stops where none does (an unterminated comment).
    pub malformed_record_found: bool,
}

/// Server-Sent Event types for streaming.
// Variant sizes differ because the payload events carry buffers; boxing them
// would complicate the SSE serialization path for no runtime benefit here.
//
// `Deserialize` reads a non-batch event back off the parse worker's wire;
// batches cross as `parse_worker::mesh_codec`, which keeps `baked_basis`.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    /// Initial event with estimated totals.
    Start {
        /// Estimated number of geometry entities.
        total_estimate: usize,
    },

    /// Progress update.
    Progress {
        /// Number of entities processed.
        processed: usize,
        /// Total entities to process.
        total: usize,
        /// Current entity type being processed.
        current_type: String,
    },

    /// Batch of processed meshes.
    Batch {
        /// Meshes in this batch.
        meshes: Vec<MeshData>,
        /// Batch sequence number.
        batch_number: usize,
        /// Row-major `native_to_baked` for the frame these meshes are baked
        /// in (#5407): what the stream's shape collator needs to verify a
        /// site-rotated model's repeats (#4118). Server-internal; never on the
        /// wire.
        #[serde(skip)]
        baked_basis: Option<[f64; 16]>,
    },

    /// Processing complete.
    Complete {
        /// Final processing statistics.
        stats: ProcessingStats,
        /// Model metadata.
        metadata: ModelMetadata,
        /// Coordinate space of the mesh vertices; the wire spelling is
        /// [`MeshCoordinateSpace`]'s.
        #[serde(skip_serializing_if = "Option::is_none")]
        mesh_coordinate_space: Option<MeshCoordinateSpace>,
        /// IfcSite ObjectPlacement as a column-major 4×4 matrix (metres).
        #[serde(skip_serializing_if = "Option::is_none")]
        site_transform: Option<Vec<f64>>,
        /// IfcBuilding ObjectPlacement as a column-major 4×4 matrix (metres).
        #[serde(skip_serializing_if = "Option::is_none")]
        building_transform: Option<Vec<f64>>,
        /// 2D symbol data extracted from `IfcAnnotation` and `IfcGrid`
        /// entities — mirrors the inline field on `POST /api/v1/parse`
        /// (issue #843) so the streaming paths reach parity (issue #900).
        #[serde(default, skip_serializing_if = "SymbolicDataWithProvenance::is_empty")]
        symbolic_data: SymbolicDataWithProvenance,
    },

    /// Error occurred.
    Error {
        /// Error message.
        message: String,
        /// The error's stable code when the parse itself failed, as the
        /// envelope's `code` (`PARSE_MEMORY_LIMIT`, `PARSE_WORKER_DIED`, ...):
        /// a stream has answered `200` before the parse can fail.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
}

impl StreamEvent {
    /// The error event for a failed parse, carrying its code.
    pub fn failed(error: &crate::error::ApiError) -> Self {
        StreamEvent::Error {
            message: error.to_string(),
            code: Some(error.status_and_code().1.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The `Option` fields on `StreamEvent::Complete` are omitted from the
    /// wire when absent (`skip_serializing_if = "Option::is_none"`) — older
    /// clients / cached blobs never carried them, and re-adding the key
    /// unconditionally would be a silent shape change nothing else pins.
    #[test]
    fn complete_omits_absent_optional_fields_from_the_wire() {
        let event = StreamEvent::Complete {
            stats: ProcessingStats::default(),
            metadata: ModelMetadata::default(),
            mesh_coordinate_space: None,
            site_transform: None,
            building_transform: None,
            symbolic_data: SymbolicDataWithProvenance::default(),
        };
        let json = serde_json::to_value(&event).unwrap();
        let obj = json.as_object().unwrap();
        assert!(
            !obj.contains_key("mesh_coordinate_space"),
            "None mesh_coordinate_space must be omitted, got: {json}"
        );
        assert!(
            !obj.contains_key("site_transform"),
            "None site_transform must be omitted, got: {json}"
        );
        assert!(
            !obj.contains_key("building_transform"),
            "None building_transform must be omitted, got: {json}"
        );
        assert!(
            !obj.contains_key("symbolic_data"),
            "empty symbolic_data must be omitted, got: {json}"
        );
    }

    /// The inverse: when present, each optional field MUST actually reach
    /// the wire (an over-eager `skip_serializing_if` predicate would drop a
    /// real value silently).
    #[test]
    fn complete_includes_present_optional_fields_on_the_wire() {
        let event = StreamEvent::Complete {
            stats: ProcessingStats::default(),
            metadata: ModelMetadata::default(),
            mesh_coordinate_space: Some(MeshCoordinateSpace::SiteLocal),
            site_transform: Some(vec![1.0; 16]),
            building_transform: Some(vec![2.0; 16]),
            symbolic_data: SymbolicDataWithProvenance::default(),
        };
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["mesh_coordinate_space"], "site_local");
        assert_eq!(json["site_transform"].as_array().unwrap().len(), 16);
        assert_eq!(json["building_transform"].as_array().unwrap().len(), 16);
    }
}
