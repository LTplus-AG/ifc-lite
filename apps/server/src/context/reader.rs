// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::index::{bounded_add, cancelled, row_bounds, Limits, QueryPlan, SourceIndex};
use arrow::array::{Array, BooleanArray, RecordBatch, StructArray};
use arrow::datatypes::{DataType, Schema};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use std::sync::atomic::AtomicBool;

pub struct ReadResult {
    pub batches: Vec<RecordBatch>,
    pub scanned_rows: usize,
    pub matched_rows: usize,
    pub retained_array_bytes: usize,
}

pub fn validate_geoparquet(
    metadata: Option<&Vec<parquet::file::metadata::KeyValue>>,
) -> Result<(), String> {
    let geo = metadata
        .and_then(|values| values.iter().find(|v| v.key == "geo"))
        .and_then(|v| v.value.as_deref())
        .ok_or("GeoParquet geo metadata is required")?;
    let value: serde_json::Value = serde_json::from_str(geo).map_err(|e| e.to_string())?;
    if value.get("primary_column").and_then(|v| v.as_str()) != Some("geometry")
        || value
            .pointer("/columns/geometry/encoding")
            .and_then(|v| v.as_str())
            != Some("WKB")
    {
        return Err("pilot requires WKB geometry as primary column".into());
    }
    // GeoParquet's absent crs defaults to OGC:CRS84. An explicit null is unknown.
    if let Some(crs) = value.pointer("/columns/geometry/crs") {
        let authority = crs.pointer("/id/authority").and_then(|v| v.as_str());
        let epsg4326 = authority == Some("EPSG") && crs.pointer("/id/code").and_then(|v| v.as_u64()) == Some(4326);
        let crs84 = authority == Some("OGC") && crs.pointer("/id/code").and_then(|v| v.as_str()) == Some("CRS84");
        if !epsg4326 && !crs84 {
            return Err("pilot requires a declared WGS84 geographic geometry frame".into());
        }
    }
    Ok(())
}

pub fn validate_schema(schema: &Schema, feature_type: &str) -> Result<(), String> {
    for (name, datatype) in [
        ("id", DataType::Utf8),
        ("geometry", DataType::Binary),
    ] {
        if schema.field_with_name(name).ok().map(|v| v.data_type()) != Some(&datatype) {
            return Err(format!("required {name} column has unsupported type"));
        }
    }
    for name in ["height", "min_height"] {
        if !matches!(schema.field_with_name(name).map(|f| f.data_type()), Ok(DataType::Float32 | DataType::Float64)) {
            return Err(format!("{name} requires Float32 or Float64"));
        }
    }
    if !matches!(
        schema.field_with_name("bbox").map(|v| v.data_type()),
        Ok(DataType::Struct(_))
    ) {
        return Err("bbox must be Struct".into());
    }
    if !matches!(
        schema.field_with_name("sources").map(|v| v.data_type()),
        Ok(DataType::List(_))
    ) {
        return Err("sources must be List; source provenance cannot be discarded".into());
    }
    let (name, datatype) = if feature_type == "building_part" {
        ("building_id", DataType::Utf8)
    } else {
        ("has_parts", DataType::Boolean)
    };
    if schema.field_with_name(name).ok().map(|v| v.data_type()) != Some(&datatype) {
        return Err(format!("{name} is required to preserve part relationships"));
    }
    Ok(())
}

impl SourceIndex {
    pub fn read_plan(
        &self,
        plan: &QueryPlan,
        limits: Limits,
        cancel: &AtomicBool,
    ) -> Result<ReadResult, String> {
        cancelled(cancel)?;
        // Recompute the finite plan from its bounds. Never accept forged selections or caps.
        let expected = self.query(plan.bounds, limits)?;
        if serde_json::to_vec(plan).map_err(|e| e.to_string())?
            != serde_json::to_vec(&expected).map_err(|e| e.to_string())?
        {
            return Err("query plan does not match immutable index".into());
        }
        if limits.batch_rows == 0 {
            return Err("batch_rows must be positive".into());
        }
        let mut result = ReadResult {
            batches: Vec::new(),
            scanned_rows: 0,
            matched_rows: 0,
            retained_array_bytes: 0,
        };
        for selection in &plan.selections {
            cancelled(cancel)?;
            let shard = &self.shards[selection.shard];
            let reader = ParquetRecordBatchReaderBuilder::try_new(shard.bytes.clone())
                .map_err(|e| e.to_string())?
                .with_row_groups(selection.groups.clone())
                .with_batch_size(limits.batch_rows)
                .build()
                .map_err(|e| e.to_string())?;
            for batch in reader {
                cancelled(cancel)?;
                let batch = batch.map_err(|e| e.to_string())?;
                if batch.get_array_memory_size() > limits.max_decoded_bytes {
                    return Err("decoded batch bytes cap exceeded".into());
                }
                bounded_add(
                    &mut result.scanned_rows,
                    batch.num_rows(),
                    limits.max_rows,
                    "decoded rows",
                )?;
                let boxes = batch
                    .column_by_name("bbox")
                    .and_then(|v| v.as_any().downcast_ref::<StructArray>())
                    .ok_or("bbox must be Struct")?;
                let mut keep = Vec::with_capacity(batch.num_rows());
                for row in 0..batch.num_rows() {
                    keep.push(row_bounds(boxes, row)?.intersects(plan.bounds));
                }
                let selected =
                    arrow::compute::filter_record_batch(&batch, &BooleanArray::from(keep))
                        .map_err(|e| e.to_string())?;
                bounded_add(
                    &mut result.matched_rows,
                    selected.num_rows(),
                    limits.max_rows,
                    "matched rows",
                )?;
                bounded_add(
                    &mut result.retained_array_bytes,
                    selected.get_array_memory_size(),
                    limits.max_decoded_bytes,
                    "retained array bytes",
                )?;
                if selected.num_rows() > 0 {
                    result.batches.push(selected);
                }
            }
        }
        if result.scanned_rows != plan.scanned_rows {
            return Err("decoded row count differs from admitted index".into());
        }
        Ok(result)
    }
}
