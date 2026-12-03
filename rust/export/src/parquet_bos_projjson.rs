// SPDX-License-Identifier: MPL-2.0
//! The PROJJSON a GeoParquet `crs` holds for an EPSG code.
//!
//! GeoParquet 1.1 requires a full PROJJSON CRS: PROJ, and so GDAL, GeoPandas
//! (pyproj) and DuckDB spatial, rejects one that names only an `id`. This
//! crate has no CRS database, so a definition exists for:
//! - the UTM CRSs of WGS 84, ETRS89 and NAD83 ([`Datum::utm`]), built from
//!   the zone on their geographic base CRS;
//! - the projected CRSs of `parquet_bos_projjson.json`, written by
//!   `scripts/generate-geoparquet-projjson.py` from PROJ's EPSG database.
//!
//! Any other code has none, and the export writes `crs: null` (unknown).
//! Usage extents and scopes are left out; they describe, not define, a CRS.

use serde_json::{json, Value};

use crate::crs_epsg::Datum;

const TABLE: &str = include_str!("parquet_bos_projjson.json");

const SCHEMA: &str = "https://proj.org/schemas/v0.7/projjson.schema.json";

/// The PROJJSON definition of projected CRS `EPSG:<code>`, or `None` when
/// this crate has none.
pub(in crate::parquet_bos) fn projjson(code: u32) -> Option<Value> {
    let mut table: Value = serde_json::from_str(TABLE).expect("parquet_bos_projjson.json is valid JSON");
    let (name, base, conversion, coordinate_system) = match Datum::of_utm(code) {
        Some((datum, zone, north)) => {
            let zone_name = format!("UTM zone {zone}{}", if north { 'N' } else { 'S' });
            (format!("{} / {zone_name}", datum.label()), datum.geographic_code(), utm(&zone_name, zone, north), easting_northing())
        }
        None => {
            let mut row = table["crs"].get_mut(code.to_string())?.take();
            let base = u32::try_from(row["base_crs"].as_u64()?).ok()?;
            (row["name"].as_str()?.to_owned(), base, row["conversion"].take(), row["coordinate_system"].take())
        }
    };
    let base = table["base_crs"].get_mut(base.to_string())?.take();
    Some(json!({
        "$schema": SCHEMA,
        "type": "ProjectedCRS",
        "name": name,
        "base_crs": base,
        "conversion": conversion,
        "coordinate_system": coordinate_system,
        "id": { "authority": "EPSG", "code": code },
    }))
}

/// The Transverse Mercator conversion of a UTM zone.
fn utm(name: &str, zone: u32, north: bool) -> Value {
    let parameter = |name: &str, value: f64, unit: &str, code: u32| {
        json!({ "name": name, "value": value, "unit": unit, "id": { "authority": "EPSG", "code": code } })
    };
    json!({
        "name": name,
        "method": { "name": "Transverse Mercator", "id": { "authority": "EPSG", "code": 9807 } },
        "parameters": [
            parameter("Latitude of natural origin", 0.0, "degree", 8801),
            parameter("Longitude of natural origin", f64::from(zone) * 6.0 - 183.0, "degree", 8802),
            parameter("Scale factor at natural origin", 0.9996, "unity", 8805),
            parameter("False easting", 500_000.0, "metre", 8806),
            parameter("False northing", if north { 0.0 } else { 10_000_000.0 }, "metre", 8807),
        ],
    })
}

/// A UTM CRS's axes: easting, northing, in metres.
fn easting_northing() -> Value {
    let axis = |name: &str, abbreviation: &str, direction: &str| {
        json!({ "name": name, "abbreviation": abbreviation, "direction": direction, "unit": "metre" })
    };
    json!({ "subtype": "Cartesian", "axis": [axis("Easting", "E", "east"), axis("Northing", "N", "north")] })
}
