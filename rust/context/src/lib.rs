/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Shared bounded EXT_structural_metadata decoding. No provider or IFC runtime dependency.
pub mod coverage;
pub mod corridor;
pub mod earthworks;
pub mod geoid;
pub mod massing;
pub mod solar_shadow;
pub mod terrain_clip;
mod footprint;
mod earthworks_batter;
mod earthworks_corners;
mod earthworks_edges;
mod earthworks_ground;
mod earthworks_index;
mod earthworks_input;
mod earthworks_mesh;
mod earthworks_toe;
mod earthworks_volume;
mod earthworks_walls;
mod earthworks_work;
pub(crate) mod geom2d;
mod geom2d_clip;
mod landxml_tin;
mod overlap;
// Shared as source: depending on the crate would pull in the IFC geometry runtime.
#[allow(dead_code)]
#[path = "../../city-model/src/plan_check.rs"]
mod plan_check;
mod rounding;
pub use footprint::{decode_wkb_footprint, Footprint};
mod property;
mod scalar;

use serde::Serialize;
use serde_json::{Map, Value};

pub(crate) const MAX_ROWS: usize = 100_000;
pub(crate) const MAX_CELLS: usize = 1_000_000;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_JSON: usize = 4 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataTable {
    pub class: String,
    pub rows: Vec<Map<String, Value>>,
}
#[derive(Debug, Serialize)]
pub struct MetadataResult {
    pub tables: Vec<MetadataTable>,
    pub issues: Vec<String>,
    pub complete: bool,
}

pub(crate) fn index(value: Option<&Value>, what: &str) -> Result<usize, String> {
    value.and_then(Value::as_u64).and_then(|v| usize::try_from(v).ok())
        .ok_or_else(|| format!("{what}: expected unsigned bounded integer"))
}
pub(crate) fn obj<'a>(value: Option<&'a Value>, what: &str) -> Result<&'a Map<String, Value>, String> {
    value.and_then(Value::as_object).ok_or_else(|| format!("{what}: expected object"))
}
pub(crate) fn view<'a>(views: &'a [&[u8]], id: Option<&Value>) -> Result<&'a [u8], String> {
    let id = index(id, "bufferView")?;
    views.get(id).copied().ok_or_else(|| format!("bufferView {id} missing"))
}

/// Decode the embedded schema/property tables. External schemas and textures are reported, never fetched.
/// Limits apply across all tables and properties, before row/value allocations.
pub fn decode_property_tables(extension_json: &str, views: &[&[u8]]) -> Result<MetadataResult, String> {
    if extension_json.len() > MAX_JSON { return Err("metadata JSON exceeds 4 MiB".into()); }
    if views.len() > 4096 || views.iter().try_fold(0usize, |n, v| n.checked_add(v.len())).is_none_or(|n| n > MAX_BYTES) {
        return Err("metadata buffer budget exceeded".into());
    }
    let extension: Value = serde_json::from_str(extension_json).map_err(|e| format!("metadata JSON: {e}"))?;
    let extension = obj(Some(&extension), "metadata extension")?;
    let mut issues = Vec::new();
    if extension.contains_key("schemaUri") { issues.push("external schemaUri is unsupported".into()); }
    if extension.contains_key("propertyTextures") || extension.contains_key("propertyAttributes") {
        issues.push("property textures/attributes are unsupported".into());
    }
    let classes = extension.get("schema").and_then(|s| s.get("classes")).and_then(Value::as_object);
    let empty = Vec::new();
    let tables = match extension.get("propertyTables") {
        None => &empty,
        Some(Value::Array(v)) if v.len() <= 64 => v,
        _ => return Err("propertyTables must be an array of at most 64 tables".into()),
    };
    let mut output = Vec::new();
    let mut rows_used = 0usize;
    let mut cells_used = 0usize;
    let mut expanded_bytes = 0usize;
    for (table_index, table) in tables.iter().enumerate() {
        let table = obj(Some(table), "property table")?;
        let count = index(table.get("count"), "property table count")?;
        if count == 0 { return Err("property table count must be positive".into()); }
        rows_used = rows_used.checked_add(count).ok_or("row count overflow")?;
        if rows_used > MAX_ROWS { return Err("metadata row budget exceeded".into()); }
        let class = table.get("class").and_then(Value::as_str).ok_or("table class missing")?;
        let schema = classes.and_then(|c| c.get(class)).and_then(|c| c.get("properties")).and_then(Value::as_object);
        let Some(schema) = schema else {
            issues.push(format!("table {table_index}: class {class} has no embedded schema"));
            output.push(MetadataTable { class: class.into(), rows: Vec::new() });
            continue;
        };
        if schema.keys().any(|k| k.len() > 256) { return Err("property name byte budget exceeded".into()); }
        if schema.len() > 64 { return Err("metadata property budget exceeded".into()); }
        cells_used = cells_used.checked_add(count.checked_mul(schema.len()).ok_or("cell count overflow")?).ok_or("cell count overflow")?;
        if cells_used > MAX_CELLS { return Err("metadata cell budget exceeded".into()); }
        let properties = match table.get("properties") {
            None => None,
            Some(v) => Some(obj(Some(v), "table properties")?),
        };
        let mut rows: Vec<Map<String, Value>> = (0..count).map(|_| Map::new()).collect();
        for (name, definition) in schema {
            // Commit property storage only on success. The schema slots for
            // this table were reserved above and stay charged on refusal.
            let mut cells = cells_used;
            let mut expanded = expanded_bytes;
            let result = property::expand(&mut expanded, name.len(), count, "property name")
                .and_then(|()| property::decode(definition, properties.and_then(|p| p.get(name)), count, views, &mut cells, &mut expanded));
            match result {
                Ok(values) => {
                    cells_used = cells;
                    expanded_bytes = expanded;
                    for (row, value) in rows.iter_mut().zip(values) { row.insert(name.clone(), value); }
                }
                Err(error) => issues.push(format!("table {table_index} property {name}: {error}")),
            }
        }
        if let Some(properties) = properties {
            for name in properties.keys().filter(|name| !schema.contains_key(*name)) {
                issues.push(format!("table {table_index}: property {name} lacks schema"));
            }
        }
        output.push(MetadataTable { class: class.into(), rows });
    }
    Ok(MetadataResult { tables: output, complete: issues.is_empty(), issues })
}

/// Small standalone wasm boundary: one JSON description, packed views, and checked [offset,length] spans.
#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn decode_context_metadata(extension_json: &str, bytes: &[u8], spans_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    fn run(extension_json: &str, bytes: &[u8], spans_json: &str) -> Result<String, String> {
        if bytes.len() > MAX_BYTES || spans_json.len() > 128 * 1024 { return Err("metadata boundary budget exceeded".into()); }
        let spans: Vec<[usize; 2]> = serde_json::from_str(spans_json).map_err(|e| e.to_string())?;
        if spans.len() > 4096 { return Err("bufferView count budget exceeded".into()); }
        let views = spans.into_iter().map(|[offset, length]| {
            let end = offset.checked_add(length).ok_or("bufferView span overflow")?;
            bytes.get(offset..end).ok_or("bufferView span outside packed bytes")
        }).collect::<Result<Vec<_>, _>>()?;
        let result = decode_property_tables(extension_json, &views)?;
        serde_json::to_string(&result).map_err(|e| e.to_string())
    }
    run(extension_json, bytes, spans_json).map_err(|e| wasm_bindgen::JsValue::from_str(&e))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn plan_context_corridor(input_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    corridor::plan_polyline_corridor_json(input_json)
        .and_then(|plan| serde_json::to_string(&plan).map_err(|e| e.to_string()))
        .map_err(|e| wasm_bindgen::JsValue::from_str(&e))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn extrude_context_massing(input_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    if input_json.len() > MAX_BYTES {
        return Err(wasm_bindgen::JsValue::from_str("massing input exceeds 32 MiB"));
    }
    let inputs: Vec<massing::MassingFeatureInput> =
        serde_json::from_str(input_json).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))?;
    let meshes: Vec<massing::MassingMesh> = inputs
        .iter()
        .map(massing::extrude_footprint_massing)
        .collect::<Result<_, _>>()
        .map_err(|e| wasm_bindgen::JsValue::from_str(&e))?;
    serde_json::to_string(&meshes).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn compute_context_earthworks(input_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    if input_json.len() > MAX_BYTES { return Err(wasm_bindgen::JsValue::from_str("earthworks input exceeds 32 MiB")); }
    let req: earthworks::EarthworksRequest = serde_json::from_str(input_json).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))?;
    let res = earthworks::compute_earthworks(&req).map_err(|e| wasm_bindgen::JsValue::from_str(&e))?;
    serde_json::to_string(&res).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn analyze_context_shadows(input_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    if input_json.len() > MAX_BYTES { return Err(wasm_bindgen::JsValue::from_str("solar shadow input exceeds 32 MiB")); }
    let req: solar_shadow::SolarShadowRequest = serde_json::from_str(input_json).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))?;
    let res = solar_shadow::analyze_solar_shadows(&req).map_err(|e| wasm_bindgen::JsValue::from_str(&e))?;
    serde_json::to_string(&res).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn evaluate_geoid_grid_points(grid_bytes: &[u8], expected_sha256: Option<String>, points_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    geoid::evaluate_geoid_grid_points_json(grid_bytes, expected_sha256.as_deref(), points_json)
        .map_err(|e| wasm_bindgen::JsValue::from_str(&e))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn certify_geodetic_controls(input_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    if input_json.len() > MAX_JSON { return Err(wasm_bindgen::JsValue::from_str("geodetic control input exceeds 4 MiB")); }
    let req: geoid::ControlCertificationRequest = serde_json::from_str(input_json).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))?;
    let receipt = geoid::certify_control_points(&req).map_err(|e| wasm_bindgen::JsValue::from_str(&e))?;
    serde_json::to_string(&receipt).map_err(|e| wasm_bindgen::JsValue::from_str(&e.to_string()))
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
