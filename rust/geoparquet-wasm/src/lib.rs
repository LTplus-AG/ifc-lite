// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Independently loaded GeoParquet footprint exporter. Arrow and Parquet stay
//! out of the default geometry engine and out of the Rhino/CityJSON export
//! payload; this one is fetched only when a GeoParquet export runs.
use js_sys::{Array, Object, Reflect};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const GEOPARQUET_TYPES: &str = r#"
export interface GeoParquetExportJs {
  /** The GeoParquet 1.1 file: one row per entity, WKB `Footprint` column. */
  parquet: Uint8Array;
  /** `EPSG:<code>` when the footprints are in map coordinates, else null. */
  crs: string | null;
  warnings: string[];
  /** Entities with a footprint. */
  elements: number;
  /** Footprints written as a convex hull (mesh too dense to outline). */
  approximated: number;
}
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "GeoParquetExportJs")]
    pub type GeoParquetExportJs;
}

fn set(target: &Object, key: &str, value: impl Into<JsValue>) -> Result<(), JsValue> {
    Reflect::set(target, &JsValue::from_str(key), &value.into()).map(|_| ())
}

/// Export `content`'s entities with their plan footprints as one GeoParquet
/// file. Georeferencing that cannot be resolved is not an error: the
/// footprints are then in IFC world metres and `warnings` says why.
#[wasm_bindgen(js_name = exportGeoParquet)]
pub fn export_geoparquet(content: &[u8]) -> Result<GeoParquetExportJs, JsValue> {
    let export = ifc_lite_export::export_geoparquet(content)
        .map_err(|e| JsValue::from(js_sys::Error::new(&e.to_string())))?;
    let out = Object::new();
    set(&out, "parquet", js_sys::Uint8Array::from(export.parquet.as_slice()))?;
    set(&out, "crs", export.crs.map_or(JsValue::NULL, JsValue::from))?;
    set(&out, "warnings", export.warnings.into_iter().map(JsValue::from).collect::<Array>())?;
    set(&out, "elements", export.elements as f64)?;
    set(&out, "approximated", export.approximated as f64)?;
    Ok(JsValue::from(out).into())
}
