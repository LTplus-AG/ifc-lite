// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Core data-model Parquet table serializers (entities, properties, quantities, relationships).

use super::{write_parquet_batch, DataModelParquetError};
use crate::services::data_model::{EntityMetadata, PropertySet, QuantitySet, Relationship};
use arrow::array::{BooleanArray, Float64Array, StringArray, UInt32Array};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use rayon::prelude::*;
use std::sync::Arc;

/// Serialize entities table.
pub(super) fn serialize_entities_table(
    entities: &[EntityMetadata],
) -> Result<Vec<u8>, DataModelParquetError> {
    let count = entities.len();

    // Build arrays in parallel using rayon
    type Row = (
        u32,
        String,
        String,
        String,
        bool,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let results: Vec<Row> = entities
        .par_iter()
        .map(|entity| {
            (
                entity.entity_id,
                entity.type_name.clone(),
                entity.global_id.clone().unwrap_or_default(),
                entity.name.clone().unwrap_or_default(),
                entity.has_geometry,
                entity.description.clone(),
                entity.object_type.clone(),
                entity.tag.clone(),
                entity.predefined_type.clone(),
            )
        })
        .collect();

    // Split into separate vectors
    let mut entity_ids = Vec::with_capacity(count);
    let mut type_names = Vec::with_capacity(count);
    let mut global_ids = Vec::with_capacity(count);
    let mut names = Vec::with_capacity(count);
    let mut has_geometry = Vec::with_capacity(count);
    let mut descriptions = Vec::with_capacity(count);
    let mut object_types = Vec::with_capacity(count);
    let mut tags = Vec::with_capacity(count);
    let mut predefined_types = Vec::with_capacity(count);

    for (id, type_name, global_id, name, has_geom, desc, obj, tag, predef) in results {
        entity_ids.push(id);
        type_names.push(type_name);
        global_ids.push(global_id);
        names.push(name);
        has_geometry.push(has_geom);
        descriptions.push(desc);
        object_types.push(obj);
        tags.push(tag);
        predefined_types.push(predef);
    }

    let schema = Schema::new(vec![
        Field::new("entity_id", DataType::UInt32, false),
        Field::new("type_name", DataType::Utf8, false),
        Field::new("global_id", DataType::Utf8, true),
        Field::new("name", DataType::Utf8, true),
        Field::new("has_geometry", DataType::Boolean, false),
        // Additive nullable columns (issue #1765; data-model cache bumped to
        // v4). `description`/`object_type` were already read by the decoder
        // by name; `tag`/`predefined_type` are new end-to-end.
        Field::new("description", DataType::Utf8, true),
        Field::new("object_type", DataType::Utf8, true),
        Field::new("tag", DataType::Utf8, true),
        Field::new("predefined_type", DataType::Utf8, true),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(entity_ids)),
            Arc::new(StringArray::from(type_names)),
            Arc::new(StringArray::from(global_ids)),
            Arc::new(StringArray::from(names)),
            Arc::new(BooleanArray::from(has_geometry)),
            Arc::new(StringArray::from(descriptions)),
            Arc::new(StringArray::from(object_types)),
            Arc::new(StringArray::from(tags)),
            Arc::new(StringArray::from(predefined_types)),
        ],
    )?;

    write_parquet_batch(batch)
}

/// Serialize properties table.
pub(super) fn serialize_properties_table(
    property_sets: &[PropertySet],
) -> Result<Vec<u8>, DataModelParquetError> {
    // Flatten property sets into rows using parallel iteration
    type Row = (
        u32,
        String,
        String,
        String,
        String,
        Option<String>,
        bool,
        Option<String>,
        Option<f64>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = property_sets
        .par_iter()
        .flat_map_iter(|pset| {
            pset.properties
                .iter()
                .map(move |prop| -> Result<Row, DataModelParquetError> {
                    // Candidate arrays ride as a JSON string in a nullable Utf8
                    // column (issue #1766): the decoder keeps its bulk column
                    // reads and JSON-parses only the sparse multi-value rows. A
                    // serialization failure is propagated, not conflated with
                    // "no candidates" (which would silently drop them from the
                    // cached payload) — though a Vec<String> never fails to encode.
                    let values_json = match &prop.values {
                        Some(v) => Some(serde_json::to_string(v)?),
                        None => None,
                    };
                    Ok((
                        pset.pset_id,
                        pset.pset_name.clone(),
                        prop.property_name.clone(),
                        prop.property_value.clone(),
                        prop.property_type.clone(),
                        prop.data_type.clone(),
                        prop.data_type_mixed,
                        values_json,
                        prop.unit_scale,
                        prop.unit_status.clone(),
                        prop.unit_symbol.clone(),
                    ))
                })
        })
        .collect::<Result<Vec<Row>, _>>()?;

    // Split into separate vectors
    let mut pset_ids = Vec::with_capacity(rows.len());
    let mut pset_names = Vec::with_capacity(rows.len());
    let mut property_names = Vec::with_capacity(rows.len());
    let mut property_values = Vec::with_capacity(rows.len());
    let mut property_types = Vec::with_capacity(rows.len());
    let mut data_types = Vec::with_capacity(rows.len());
    let mut data_types_mixed = Vec::with_capacity(rows.len());
    let mut values_jsons = Vec::with_capacity(rows.len());
    let mut unit_scales = Vec::with_capacity(rows.len());
    let mut unit_statuses = Vec::with_capacity(rows.len());
    let mut unit_symbols = Vec::with_capacity(rows.len());

    for (pset_id, pset_name, prop_name, prop_value, prop_type, data_type, data_type_mixed, values_json, unit_scale, unit_status, unit_symbol) in rows {
        pset_ids.push(pset_id);
        pset_names.push(pset_name);
        property_names.push(prop_name);
        property_values.push(prop_value);
        property_types.push(prop_type);
        data_types.push(data_type);
        data_types_mixed.push(data_type_mixed);
        values_jsons.push(values_json);
        unit_scales.push(unit_scale);
        unit_statuses.push(unit_status);
        unit_symbols.push(unit_symbol);
    }

    let schema = Schema::new(vec![
        Field::new("pset_id", DataType::UInt32, false),
        Field::new("pset_name", DataType::Utf8, false),
        Field::new("property_name", DataType::Utf8, false),
        Field::new("property_value", DataType::Utf8, false),
        Field::new("property_type", DataType::Utf8, false),
        // Additive nullable column (data-model cache bumped to v3). Old decoders
        // that don't request it simply ignore the extra column.
        Field::new("data_type", DataType::Utf8, true),
        // JSON-encoded candidate array (data-model cache bumped to v5).
        Field::new("values_json", DataType::Utf8, true),
        // IfcPropertyTableValue: no single data_type by design (#5224,
        // data-model cache bumped to v7).
        Field::new("data_type_mixed", DataType::Boolean, false),
        // #15311 unit columns (data-model cache bumped to v19).
        Field::new("unit_scale", DataType::Float64, true),
        Field::new("unit_status", DataType::Utf8, true),
        Field::new("unit_symbol", DataType::Utf8, true),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(pset_ids)),
            Arc::new(StringArray::from(pset_names)),
            Arc::new(StringArray::from(property_names)),
            Arc::new(StringArray::from(property_values)),
            Arc::new(StringArray::from(property_types)),
            Arc::new(StringArray::from(data_types)),
            Arc::new(StringArray::from(values_jsons)),
            Arc::new(BooleanArray::from(data_types_mixed)),
            Arc::new(Float64Array::from(unit_scales)),
            Arc::new(StringArray::from(unit_statuses)),
            Arc::new(StringArray::from(unit_symbols)),
        ],
    )?;

    write_parquet_batch(batch)
}

/// Serialize quantities table.
pub(super) fn serialize_quantities_table(
    quantity_sets: &[QuantitySet],
) -> Result<Vec<u8>, DataModelParquetError> {
    // Flatten quantity sets into rows using parallel iteration
    type Row = (u32, String, String, String, f64, String, Option<f64>, Option<String>, Option<String>);
    let rows: Vec<Row> = quantity_sets
        .par_iter()
        .flat_map_iter(|qset| {
            qset.quantities.iter().map(move |quant| {
                (
                    qset.qset_id,
                    qset.qset_name.clone(),
                    qset.method_of_measurement.clone().unwrap_or_default(),
                    quant.quantity_name.clone(),
                    quant.quantity_value,
                    quant.quantity_type.clone(),
                    quant.unit_scale,
                    quant.unit_status.clone(),
                    quant.unit_symbol.clone(),
                )
            })
        })
        .collect();

    // Split into separate vectors
    let mut qset_ids = Vec::with_capacity(rows.len());
    let mut qset_names = Vec::with_capacity(rows.len());
    let mut methods = Vec::with_capacity(rows.len());
    let mut quantity_names = Vec::with_capacity(rows.len());
    let mut quantity_values = Vec::with_capacity(rows.len());
    let mut quantity_types = Vec::with_capacity(rows.len());
    let mut unit_scales = Vec::with_capacity(rows.len());
    let mut unit_statuses = Vec::with_capacity(rows.len());
    let mut unit_symbols = Vec::with_capacity(rows.len());

    for (qset_id, qset_name, method, quant_name, quant_value, quant_type, unit_scale, unit_status, unit_symbol) in rows {
        qset_ids.push(qset_id);
        qset_names.push(qset_name);
        methods.push(method);
        quantity_names.push(quant_name);
        quantity_values.push(quant_value);
        quantity_types.push(quant_type);
        unit_scales.push(unit_scale);
        unit_statuses.push(unit_status);
        unit_symbols.push(unit_symbol);
    }

    let schema = Schema::new(vec![
        Field::new("qset_id", DataType::UInt32, false),
        Field::new("qset_name", DataType::Utf8, false),
        Field::new("method_of_measurement", DataType::Utf8, true),
        Field::new("quantity_name", DataType::Utf8, false),
        Field::new("quantity_value", DataType::Float64, false),
        Field::new("quantity_type", DataType::Utf8, false),
        Field::new("unit_scale", DataType::Float64, true),
        Field::new("unit_status", DataType::Utf8, true),
        Field::new("unit_symbol", DataType::Utf8, true),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(qset_ids)),
            Arc::new(StringArray::from(qset_names)),
            Arc::new(StringArray::from(methods)),
            Arc::new(StringArray::from(quantity_names)),
            Arc::new(Float64Array::from(quantity_values)),
            Arc::new(StringArray::from(quantity_types)),
            Arc::new(Float64Array::from(unit_scales)),
            Arc::new(StringArray::from(unit_statuses)),
            Arc::new(StringArray::from(unit_symbols)),
        ],
    )?;

    write_parquet_batch(batch)
}

/// Serialize relationships table.
pub(super) fn serialize_relationships_table(
    relationships: &[Relationship],
) -> Result<Vec<u8>, DataModelParquetError> {
    let count = relationships.len();

    // Build arrays in parallel
    let results: Vec<(String, u32, u32, u32)> = relationships
        .par_iter()
        .map(|rel| {
            (
                rel.rel_type.clone(),
                rel.relating_id,
                rel.related_id,
                rel.rel_id,
            )
        })
        .collect();

    let mut rel_types = Vec::with_capacity(count);
    let mut relating_ids = Vec::with_capacity(count);
    let mut related_ids = Vec::with_capacity(count);
    let mut rel_ids = Vec::with_capacity(count);

    for (rel_type, relating_id, related_id, rel_id) in results {
        rel_types.push(rel_type);
        relating_ids.push(relating_id);
        related_ids.push(related_id);
        rel_ids.push(rel_id);
    }

    // `rel_id` is appended last (data-model v6 payload, issue #3860): an older
    // client reads the three columns it knows by name and ignores this one,
    // and a newer client treats it as absent when an older server omits it.
    let schema = Schema::new(vec![
        Field::new("rel_type", DataType::Utf8, false),
        Field::new("relating_id", DataType::UInt32, false),
        Field::new("related_id", DataType::UInt32, false),
        Field::new("rel_id", DataType::UInt32, false),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(StringArray::from(rel_types)),
            Arc::new(UInt32Array::from(relating_ids)),
            Arc::new(UInt32Array::from(related_ids)),
            Arc::new(UInt32Array::from(rel_ids)),
        ],
    )?;

    write_parquet_batch(batch)
}
