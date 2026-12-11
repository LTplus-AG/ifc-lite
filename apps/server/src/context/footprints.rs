// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Source-preserving footprint intermediate; degrees XY, an explicitly unmeasured Z=0 plane.
use super::index::cancelled;
use arrow::array::{Array, BinaryArray, BooleanArray, Float32Array, Float64Array, ListArray, RecordBatch, StringArray, StructArray};
use ifc_lite_city_model::{parse_cityjson, CityModel, ParseOptions};
use serde_json::{json, Map, Value};
use std::sync::atomic::AtomicBool;

pub fn source_value(array: &dyn Array, row: usize) -> Result<Value, String> {
    source_value_at(array, row, 0)
}
fn source_value_at(array: &dyn Array, row: usize, depth: usize) -> Result<Value, String> {
    if depth > 16 { return Err("provenance nesting cap exceeded".into()); }
    if array.is_null(row) { return Ok(Value::Null); }
    if let Some(a) = array.as_any().downcast_ref::<StringArray>() { return Ok(json!(a.value(row))); }
    if let Some(a) = array.as_any().downcast_ref::<BooleanArray>() { return Ok(json!(a.value(row))); }
    if let Some(a) = array.as_any().downcast_ref::<Float64Array>() {
        return finite(a.value(row));
    }
    if let Some(a) = array.as_any().downcast_ref::<Float32Array>() {
        return finite(f64::from(a.value(row)));
    }
    if let Some(a) = array.as_any().downcast_ref::<ListArray>() {
        let values = a.value(row);
        return (0..values.len()).map(|i| source_value_at(values.as_ref(), i, depth + 1)).collect::<Result<Vec<_>, _>>().map(Value::Array);
    }
    if let Some(a) = array.as_any().downcast_ref::<StructArray>() {
        let mut values = Map::new();
        for (field, column) in a.fields().iter().zip(a.columns()) {
            values.insert(field.name().clone(), source_value_at(column.as_ref(), row, depth + 1)?);
        }
        return Ok(Value::Object(values));
    }
    Err(format!("unsupported provenance value type {}", array.data_type()))
}
fn finite(value: f64) -> Result<Value, String> {
    if !value.is_finite() { return Err("nonfinite source numeric field".into()); }
    Ok(json!(value))
}
fn value(batch: &RecordBatch, name: &str, row: usize) -> Result<Value, String> {
    batch.column_by_name(name).map_or(Ok(Value::Null), |a| source_value(a.as_ref(), row))
}

/// Preparation preserves source records and uses city-model's existing polygon-with-holes tessellator.
/// No CRS transform, terrain placement, or source-height-to-absolute-height conversion is implied.
pub fn prepare_footprints(batches: &[RecordBatch], cancel: &AtomicBool) -> Result<CityModel, String> {
    let mut objects = Map::new();
    let mut vertices = Vec::<[f64; 3]>::new();
    let mut source_vertices = 0usize;
    let mut wkb_bytes = 0usize;
    for batch in batches {
        for row in 0..batch.num_rows() {
            cancelled(cancel)?;
            let id = value(batch, "id", row)?.as_str().ok_or("null/non-string source id")?.to_owned();
            if objects.contains_key(&id) { return Err("duplicate source identity across selected fragments".into()); }
            let geometry = batch.column_by_name("geometry").and_then(|a| a.as_any().downcast_ref::<BinaryArray>()).ok_or("geometry must be WKB Binary")?;
            if geometry.is_null(row) { return Err("null footprint geometry".into()); }
            let wkb = geometry.value(row);
            super::index::bounded_add(&mut wkb_bytes, wkb.len(), 8 * 1024 * 1024, "selected footprint WKB bytes")?;
            let footprint = ifc_lite_context::decode_wkb_footprint(wkb, 1_000_000usize.saturating_sub(source_vertices))?;
            let mut surfaces = Vec::new();
            for polygon in footprint.polygons {
                let mut rings = Vec::new();
                for ring in polygon {
                    if ring.windows(2).any(|p| (p[1][0] - p[0][0]).abs() > 180.0) {
                        return Err("dateline-crossing footprint requires qualified partitioning before planar tessellation".into());
                    }
                    let mut indices = Vec::new();
                    for [x, y] in ring {
                        indices.push(vertices.len());
                        vertices.push([x, y, 0.0]);
                        source_vertices += 1;
                    }
                    rings.push(indices);
                }
                surfaces.push(rings);
            }
            let parent = value(batch, "building_id", row)?;
            let attributes = json!({
                "source_id":id, "source_wkb_hex":hex::encode(wkb),
                "source_height":value(batch,"height",row)?,
                "source_min_height":value(batch,"min_height",row)?,
                "source_has_parts":value(batch,"has_parts",row)?,
                "source_building_id":parent, "sources":value(batch,"sources",row)?,
                "height_policy":"visualization-plane-only; source heights retained, never used as measured elevation",
                "bbox":value(batch,"bbox",row)?
            });
            objects.insert(id, json!({"type":if batch.column_by_name("building_id").is_some(){"BuildingPart"}else{"Building"},
                "attributes":attributes,
                "geometry":[{"type":"MultiSurface","lod":"0","boundaries":surfaces}]}));
        }
    }
    let document = json!({"type":"CityJSON","version":"2.0","CityObjects":objects,"vertices":vertices,
        "metadata":{"artifact_kind":"context-footprint-intermediate-v1", "horizontal_crs":"OGC:CRS84",
            "coordinate_contract":"source longitude degrees, latitude degrees, unmeasured visualization-plane Z=0; meshes relative to f64 feature origin",
            "height_reference":"unknown", "massing":"disabled", "trusted_placement":false}});
    let bytes = super::durable::encode_bounded(&document, 64 * 1024 * 1024)?;
    let mut model = parse_cityjson(&bytes, &ParseOptions::default()).map_err(|e| e.to_string())?;
    if !model.complete { return Err(format!("incomplete footprint tessellation: {:?}", model.diagnostics)); }
    // Source extracts can contain a part whose parent lies outside the selection.
    // Preserve that exact relation without fabricating a parent CityObject.
    for feature in &mut model.features {
        if let Some(parent) = feature.attributes["source_building_id"].as_str() {
            feature.parents.push(parent.to_owned());
        }
    }
    let relations: Vec<_> = model.features.iter().flat_map(|f| f.parents.iter().map(|p| (p.clone(), f.id.clone()))).collect();
    let lookup: std::collections::HashMap<_, _> = model.features.iter().enumerate().map(|(i,f)| (f.id.clone(),i)).collect();
    for (parent, child) in relations {
        if let Some(&index) = lookup.get(&parent) { model.features[index].children.push(child); }
    }
    cancelled(cancel)?;
    Ok(model)
}
