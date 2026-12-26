// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parquet serialization for IFC data model (entities, properties, relationships, spatial hierarchy).

use crate::services::data_model::DataModel;
#[cfg(test)]
use crate::services::data_model::{
    ClassificationAssociation, DocumentAssociation, EntityMetadata, Relationship,
    SpatialHierarchyData,
};
#[cfg(test)]
use arrow::array::{StringArray, UInt32Array};
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::basic::Compression;
use parquet::file::properties::WriterProperties;
use std::io::Cursor;
use thiserror::Error;

mod associations;
mod core_tables;
#[path = "parquet_data_model_materials.rs"]
mod materials;
mod spatial;

use associations::{serialize_classifications_table, serialize_documents_table};
use core_tables::{
    serialize_entities_table, serialize_properties_table, serialize_quantities_table,
    serialize_relationships_table,
};
use materials::serialize_materials_table;
use spatial::serialize_spatial_hierarchy;

/// Errors during data model Parquet serialization.
#[derive(Debug, Error)]
pub enum DataModelParquetError {
    #[error("Arrow error: {0}")]
    Arrow(#[from] arrow::error::ArrowError),
    #[error("Parquet error: {0}")]
    Parquet(#[from] parquet::errors::ParquetError),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    /// The data model hit a size budget during extraction ([`DataModel::refused`]).
    #[error("data model refused: {0}")]
    Refused(String),
    /// A section over the `u32` length prefix of the wire format.
    #[error(transparent)]
    Framing(#[from] crate::services::ParquetError),
}

/// Serialize data model to Parquet format.
///
/// Creates 5 Parquet tables:
/// 1. Entities (entity_id, type_name, global_id, name, has_geometry)
/// 2. Properties (pset_id, pset_name, property_name, property_value, property_type)
/// 3. Quantities (qset_id, qset_name, method_of_measurement, quantity_name, quantity_value, quantity_type)
/// 4. Relationships (rel_type, relating_id, related_id)
/// 5. Spatial (entity_id, parent_id, level, path, type_name, name, elevation, children_ids, element_ids)
///    Plus lookup tables: element_to_storey, element_to_building, element_to_site, element_to_space
pub fn serialize_data_model_to_parquet(
    data_model: &DataModel,
) -> Result<Vec<u8>, DataModelParquetError> {
    if let Some(reason) = &data_model.refused {
        return Err(DataModelParquetError::Refused(reason.clone()));
    }
    // Serialize all tables in parallel using rayon
    let (entities_data, ((properties_data, quantities_data), (relationships_data, spatial_data))) =
        rayon::join(
            || serialize_entities_table(&data_model.entities),
            || {
                rayon::join(
                    || {
                        rayon::join(
                            || serialize_properties_table(&data_model.property_sets),
                            || serialize_quantities_table(&data_model.quantity_sets),
                        )
                    },
                    || {
                        rayon::join(
                            || serialize_relationships_table(&data_model.relationships),
                            || serialize_spatial_hierarchy(&data_model.spatial_hierarchy),
                        )
                    },
                )
            },
        );

    let entities_data = entities_data?;
    let properties_data = properties_data?;
    let quantities_data = quantities_data?;
    let relationships_data = relationships_data?;
    let spatial_data = spatial_data?;

    // Classification / material / document tables (issue #900). Appended after
    // the original five so older decoders that stop at `spatial` simply ignore
    // the trailing bytes — the format stays backward compatible.
    let ((classifications_data, materials_data), documents_data) = rayon::join(
        || {
            rayon::join(
                || serialize_classifications_table(&data_model.classifications),
                || serialize_materials_table(&data_model.materials),
            )
        },
        || serialize_documents_table(&data_model.documents),
    );
    let classifications_data = classifications_data?;
    let materials_data = materials_data?;
    let documents_data = documents_data?;

    // Write format: [entities_len][entities_data][properties_len][properties_data][quantities_len][quantities_data][relationships_len][relationships_data][spatial_len][spatial_data][classifications_len][...][materials_len][...][documents_len][...]
    // Each length is a wire-format u32: `check_u32_len` refuses a section past
    // 4 GiB instead of writing a wrapped prefix that would misframe every later
    // table on the client (#7675, SERVER-14).
    let sections: [(&str, &[u8]); 8] = [
        ("entities", &entities_data),
        ("properties", &properties_data),
        ("quantities", &quantities_data),
        ("relationships", &relationships_data),
        ("spatial", &spatial_data),
        ("classifications", &classifications_data),
        ("materials", &materials_data),
        ("documents", &documents_data),
    ];
    check_section_lengths(sections.iter().map(|(name, bytes)| (*name, bytes.len())))?;
    let mut result = Vec::with_capacity(sections.iter().map(|(_, bytes)| 4 + bytes.len()).sum());
    for (_, bytes) in sections {
        result.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        result.extend_from_slice(bytes);
    }

    Ok(result)
}

/// Every section's length against the `u32` wire prefix, by length alone, so
/// the guard is testable without a 4 GiB section (#7675, SERVER-14).
fn check_section_lengths<'a>(lengths: impl Iterator<Item = (&'a str, usize)>) -> Result<(), DataModelParquetError> {
    for (name, len) in lengths {
        crate::services::parquet::check_u32_len(name, len)?;
    }
    Ok(())
}

/// Write a RecordBatch to a Parquet buffer with LZ4_RAW compression.
fn write_parquet_batch(batch: RecordBatch) -> Result<Vec<u8>, DataModelParquetError> {
    let mut buffer = Vec::new();
    let cursor = Cursor::new(&mut buffer);

    let props = WriterProperties::builder()
        .set_compression(Compression::LZ4_RAW)
        .build();

    let mut writer = ArrowWriter::try_new(cursor, batch.schema(), Some(props))?;
    writer.write(&batch)?;
    writer.close()?;

    Ok(buffer)
}

#[cfg(test)]
#[path = "parquet_data_model_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "parquet_data_model_refused_tests.rs"]
mod refused_tests;
#[cfg(test)]
#[path = "parquet_data_model_units_tests.rs"]
mod units_tests;
