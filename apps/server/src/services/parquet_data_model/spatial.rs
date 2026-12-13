// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Spatial hierarchy and lookup-table Parquet serialization.

use super::{write_parquet_batch, DataModelParquetError};
use crate::services::data_model::{SpatialHierarchyData, SpatialNode};
use arrow::array::builder::ListBuilder;
use arrow::array::{Float64Array, StringArray, UInt16Array, UInt32Array, UInt32Builder};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use std::sync::Arc;

/// Serialize spatial hierarchy with nodes and lookup tables.
/// Returns combined binary: `[nodes_len][nodes_data][element_to_storey_len][element_to_storey_data]...`
pub(super) fn serialize_spatial_hierarchy(
    hierarchy: &SpatialHierarchyData,
) -> Result<Vec<u8>, DataModelParquetError> {
    let mut result = Vec::new();

    // Serialize nodes table
    let nodes_data = serialize_spatial_nodes_table(&hierarchy.nodes)?;
    result.extend_from_slice(&(nodes_data.len() as u32).to_le_bytes());
    result.extend_from_slice(&nodes_data);

    // Serialize lookup tables
    let element_to_storey_data =
        serialize_lookup_table(&hierarchy.element_to_storey, "element_to_storey")?;
    result.extend_from_slice(&(element_to_storey_data.len() as u32).to_le_bytes());
    result.extend_from_slice(&element_to_storey_data);

    let element_to_building_data =
        serialize_lookup_table(&hierarchy.element_to_building, "element_to_building")?;
    result.extend_from_slice(&(element_to_building_data.len() as u32).to_le_bytes());
    result.extend_from_slice(&element_to_building_data);

    let element_to_site_data =
        serialize_lookup_table(&hierarchy.element_to_site, "element_to_site")?;
    result.extend_from_slice(&(element_to_site_data.len() as u32).to_le_bytes());
    result.extend_from_slice(&element_to_site_data);

    let element_to_space_data =
        serialize_lookup_table(&hierarchy.element_to_space, "element_to_space")?;
    result.extend_from_slice(&(element_to_space_data.len() as u32).to_le_bytes());
    result.extend_from_slice(&element_to_space_data);

    // Add project_id as final u32
    result.extend_from_slice(&hierarchy.project_id.to_le_bytes());

    Ok(result)
}

/// Serialize spatial nodes table with all fields.
fn serialize_spatial_nodes_table(
    spatial_nodes: &[SpatialNode],
) -> Result<Vec<u8>, DataModelParquetError> {
    let count = spatial_nodes.len();
    let mut entity_ids = Vec::with_capacity(count);
    let mut parent_ids: Vec<Option<u32>> = Vec::with_capacity(count);
    let mut levels = Vec::with_capacity(count);
    let mut paths = Vec::with_capacity(count);
    let mut type_names = Vec::with_capacity(count);
    let mut names: Vec<Option<&str>> = Vec::with_capacity(count);
    let mut elevations: Vec<Option<f64>> = Vec::with_capacity(count);

    let children_cap: usize = spatial_nodes.iter().map(|n| n.children_ids.len()).sum();
    let element_cap: usize = spatial_nodes.iter().map(|n| n.element_ids.len()).sum();
    let mut children_builder = ListBuilder::new(UInt32Builder::with_capacity(children_cap));
    let mut element_builder = ListBuilder::new(UInt32Builder::with_capacity(element_cap));

    for node in spatial_nodes {
        entity_ids.push(node.entity_id);
        parent_ids.push(if node.parent_id == 0 {
            None
        } else {
            Some(node.parent_id)
        });
        levels.push(node.level);
        paths.push(node.path.as_str());
        type_names.push(node.type_name.as_str());
        names.push(node.name.as_deref());
        elevations.push(node.elevation);
        children_builder.values().append_slice(&node.children_ids);
        children_builder.append(true);
        element_builder.values().append_slice(&node.element_ids);
        element_builder.append(true);
    }

    let children_list_array = children_builder.finish();
    let element_list_array = element_builder.finish();

    // Schema must match what ListBuilder produces - inner items are nullable by default
    let schema = Schema::new(vec![
        Field::new("entity_id", DataType::UInt32, false),
        Field::new("parent_id", DataType::UInt32, true), // Nullable
        Field::new("level", DataType::UInt16, false),
        Field::new("path", DataType::Utf8, false),
        Field::new("type_name", DataType::Utf8, false),
        Field::new("name", DataType::Utf8, true), // Nullable
        Field::new("elevation", DataType::Float64, true), // Nullable
        Field::new(
            "children_ids",
            DataType::new_list(DataType::UInt32, true),
            false,
        ), // Inner items nullable
        Field::new(
            "element_ids",
            DataType::new_list(DataType::UInt32, true),
            false,
        ), // Inner items nullable
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(entity_ids)),
            Arc::new(UInt32Array::from(parent_ids)),
            Arc::new(UInt16Array::from(levels)),
            Arc::new(StringArray::from(paths)),
            Arc::new(StringArray::from(type_names)),
            Arc::new(StringArray::from(names)),
            Arc::new(Float64Array::from(elevations)),
            Arc::new(children_list_array),
            Arc::new(element_list_array),
        ],
    )?;

    write_parquet_batch(batch)
}

/// Serialize a lookup table (`element_id -> spatial_id` pairs).
fn serialize_lookup_table(
    pairs: &[(u32, u32)],
    _table_name: &str,
) -> Result<Vec<u8>, DataModelParquetError> {
    let count = pairs.len();
    let mut element_ids = Vec::with_capacity(count);
    let mut spatial_ids = Vec::with_capacity(count);

    for (element_id, spatial_id) in pairs {
        element_ids.push(*element_id);
        spatial_ids.push(*spatial_id);
    }

    let schema = Schema::new(vec![
        Field::new("element_id", DataType::UInt32, false),
        Field::new("spatial_id", DataType::UInt32, false),
    ]);

    let batch = RecordBatch::try_new(
        Arc::new(schema),
        vec![
            Arc::new(UInt32Array::from(element_ids)),
            Arc::new(UInt32Array::from(spatial_ids)),
        ],
    )?;

    write_parquet_batch(batch)
}
