// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Additive association Parquet table serializers (classifications and documents).

use super::{write_parquet_batch, DataModelParquetError};
use crate::services::data_model::{ClassificationAssociation, DocumentAssociation};
use arrow::array::{StringArray, UInt32Array};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use std::sync::Arc;

/// Serialize classification associations table.
pub(super) fn serialize_classifications_table(
    rows: &[ClassificationAssociation],
) -> Result<Vec<u8>, DataModelParquetError> {
    let count = rows.len();
    let mut element_ids = Vec::with_capacity(count);
    let mut system_names: Vec<Option<String>> = Vec::with_capacity(count);
    let mut identifications: Vec<Option<String>> = Vec::with_capacity(count);
    let mut names: Vec<Option<String>> = Vec::with_capacity(count);
    let mut locations: Vec<Option<String>> = Vec::with_capacity(count);

    for row in rows {
        element_ids.push(row.element_id);
        system_names.push(row.system_name.clone());
        identifications.push(row.identification.clone());
        names.push(row.name.clone());
        locations.push(row.location.clone());
    }

    let schema = Schema::new(vec![
        Field::new("element_id", DataType::UInt32, false),
        Field::new("system_name", DataType::Utf8, true),
        Field::new("identification", DataType::Utf8, true),
        Field::new("name", DataType::Utf8, true),
        Field::new("location", DataType::Utf8, true),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(element_ids)),
            Arc::new(StringArray::from(system_names)),
            Arc::new(StringArray::from(identifications)),
            Arc::new(StringArray::from(names)),
            Arc::new(StringArray::from(locations)),
        ],
    )?;

    write_parquet_batch(batch)
}

/// Serialize document associations table.
pub(super) fn serialize_documents_table(
    rows: &[DocumentAssociation],
) -> Result<Vec<u8>, DataModelParquetError> {
    let count = rows.len();
    let mut element_ids = Vec::with_capacity(count);
    let mut identifications: Vec<Option<String>> = Vec::with_capacity(count);
    let mut names: Vec<Option<String>> = Vec::with_capacity(count);
    let mut locations: Vec<Option<String>> = Vec::with_capacity(count);
    let mut descriptions: Vec<Option<String>> = Vec::with_capacity(count);

    for row in rows {
        element_ids.push(row.element_id);
        identifications.push(row.identification.clone());
        names.push(row.name.clone());
        locations.push(row.location.clone());
        descriptions.push(row.description.clone());
    }

    let schema = Schema::new(vec![
        Field::new("element_id", DataType::UInt32, false),
        Field::new("identification", DataType::Utf8, true),
        Field::new("name", DataType::Utf8, true),
        Field::new("location", DataType::Utf8, true),
        Field::new("description", DataType::Utf8, true),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(element_ids)),
            Arc::new(StringArray::from(identifications)),
            Arc::new(StringArray::from(names)),
            Arc::new(StringArray::from(locations)),
            Arc::new(StringArray::from(descriptions)),
        ],
    )?;

    write_parquet_batch(batch)
}
