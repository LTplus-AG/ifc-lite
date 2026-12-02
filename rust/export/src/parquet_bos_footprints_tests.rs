// SPDX-License-Identifier: MPL-2.0
//! The opt-in GeoParquet footprint columns of `Entities.parquet`, read back
//! with the parquet crate: the `geo` metadata, the plain BYTE_ARRAY column,
//! and the WKB against coordinates computed by hand from the map conversion.
//!
//! The model is the CityJSON test building (`cityjson_tests::model`): a
//! 10 x 4 m wall, a 4 x 4 m slab and a 2 x 2 m room, placed at (1, 2, 0) m,
//! with an `IfcMapConversion` to EPSG:2056 rotated 30 degrees.

use std::io::Read;

use arrow::array::{Array, AsArray};
use arrow::datatypes::{Float64Type, UInt32Type};
use serde_json::Value;

#[path = "../tests/support/wkb.rs"]
mod wkb_reader;
use wkb_reader::{parse_wkb, Polygon};

use super::footprints::{ogc_valid, wkb, BBOX_COLUMN, COLUMN};
use super::tests::read_table_with_metadata;
use super::*;
use crate::cityjson::footprint::{signed_area2, Shape};
use crate::cityjson::tests::{model, MAP_IFC4};

const WALL: u32 = 50;
const SLAB: u32 = 51;
const ROOM: u32 = 52;
const OPENING: u32 = 53;

struct Entities {
    batches: Vec<RecordBatch>,
    /// `ExpressId` per row of the single batch.
    ids: Vec<u32>,
    geo: Option<Value>,
    meta: Value,
}

fn export(ifc: &[u8], footprints: bool, opts: &ParquetBosOptions) -> Entities {
    let write = if footprints {
        export_bos_with_footprints
    } else {
        export_bos
    };
    let bos = write(ifc, opts).expect("bos export");
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bos)).expect("zip");
    let mut bytes = Vec::new();
    archive
        .by_name("Entities.parquet")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    let mut meta = String::new();
    archive
        .by_name("Metadata.json")
        .unwrap()
        .read_to_string(&mut meta)
        .unwrap();
    let (batches, md) = read_table_with_metadata(bytes);
    let geo = md
        .file_metadata()
        .key_value_metadata()
        .and_then(|kv| kv.iter().find(|k| k.key == "geo"))
        .map(|k| serde_json::from_str(k.value.as_deref().unwrap()).expect("geo json"));
    // No native GEOMETRY logical type: Arrow C++ <= 19 refuses the file over it.
    let schema = md.file_metadata().schema_descr();
    for c in (0..schema.num_columns())
        .map(|i| schema.column(i))
        .filter(|c| c.name() == COLUMN)
    {
        assert_eq!(c.logical_type_ref(), None, "{COLUMN} is plain BYTE_ARRAY");
    }
    assert_eq!(batches.len(), 1, "one batch");
    let ids = batches[0]
        .column_by_name("ExpressId")
        .unwrap()
        .as_primitive::<UInt32Type>()
        .values()
        .to_vec();
    Entities {
        batches,
        ids,
        geo,
        meta: serde_json::from_str(&meta).unwrap(),
    }
}

fn row(e: &Entities, id: u32) -> usize {
    e.ids
        .iter()
        .position(|&x| x == id)
        .unwrap_or_else(|| panic!("entity #{id}"))
}

fn footprint_of(e: &Entities, id: u32) -> Option<Vec<Polygon>> {
    let col = e.batches[0]
        .column_by_name(COLUMN)
        .expect("footprint column")
        .as_binary::<i32>();
    let r = row(e, id);
    col.is_valid(r).then(|| parse_wkb(col.value(r)))
}

fn bbox_of(e: &Entities, id: u32) -> Option<[f64; 4]> {
    let col = e.batches[0]
        .column_by_name(BBOX_COLUMN)
        .expect("bbox column")
        .as_struct();
    let r = row(e, id);
    col.is_valid(r).then(|| {
        let f = |n: &str| {
            col.column_by_name(n)
                .unwrap()
                .as_primitive::<Float64Type>()
                .value(r)
        };
        [f("xmin"), f("ymin"), f("xmax"), f("ymax")]
    })
}

/// Signed area of a closed WKB ring (positive counter-clockwise).
fn area(ring: &[[f64; 2]]) -> f64 {
    signed_area2(&ring[..ring.len() - 1]) / 2.0
}

#[test]
fn georeferenced_footprints_are_map_polygons_with_geoparquet_metadata() {
    let e = export(
        model("IFC4", MAP_IFC4, None).as_bytes(),
        true,
        &ParquetBosOptions::default(),
    );

    // GeoParquet 1.1 `geo` metadata.
    let geo = e.geo.as_ref().expect("geo key");
    assert_eq!(geo["version"], "1.1.0");
    assert_eq!(geo["primary_column"], COLUMN);
    let col = &geo["columns"][COLUMN];
    assert_eq!(col["encoding"], "WKB");
    assert_eq!(col["geometry_types"], serde_json::json!(["MultiPolygon"]));
    // The full PROJJSON of EPSG:2056 (see `projjson_tests`).
    assert_eq!(col["crs"]["type"], "ProjectedCRS");
    assert_eq!(col["crs"]["name"], "CH1903+ / LV95");
    assert_eq!(col["crs"]["id"], serde_json::json!({ "authority": "EPSG", "code": 2056 }));
    assert_eq!(col["crs"]["base_crs"]["id"]["code"], 4150);
    assert_eq!(
        col["covering"]["bbox"]["xmin"],
        serde_json::json!([BBOX_COLUMN, "xmin"])
    );
    assert_eq!(
        col["covering"]["bbox"]["ymax"],
        serde_json::json!([BBOX_COLUMN, "ymax"])
    );

    // The code is in Metadata.json too, and no CRS warning is due.
    assert_eq!(e.meta["footprints"]["crs"], "EPSG:2056");
    assert_eq!(e.meta["footprints"]["elements"], 3);
    assert_eq!(e.meta["footprints"]["approximated"], 0);
    assert!(e.meta["footprints"]["warnings"].as_array().unwrap().is_empty(), "{}", e.meta["footprints"]["warnings"]);

    // The wall's corner at IFC world (1, 2) m, by hand from the conversion:
    // E = cos·x − sin·y + 2 600 000, N = sin·x + cos·y + 1 200 000.
    let (c, s) = (0.8660254037844387_f64, 0.5_f64);
    let corner = [
        c * 1.0 - s * 2.0 + 2_600_000.0,
        s * 1.0 + c * 2.0 + 1_200_000.0,
    ];
    let wall = footprint_of(&e, WALL).expect("wall footprint");
    assert_eq!(wall.len(), 1);
    let ring = &wall[0][0];
    assert_eq!(ring.first(), ring.last(), "WKB rings are closed");
    assert_eq!(ring.len(), 5, "a rectangle: four corners, closed");
    assert!(
        ring.iter()
            .any(|p| (p[0] - corner[0]).abs() < 1e-4 && (p[1] - corner[1]).abs() < 1e-4),
        "control corner in {ring:?}"
    );
    assert!((area(ring) - 40.0).abs() < 1e-3, "wall area {}", area(ring));

    for (id, expect) in [(SLAB, 16.0), (ROOM, 4.0)] {
        let fp = footprint_of(&e, id).unwrap_or_else(|| panic!("#{id} footprint"));
        assert!(
            (area(&fp[0][0]) - expect).abs() < 1e-3,
            "#{id} area {}",
            area(&fp[0][0])
        );
    }

    // The bbox column covers its footprint exactly, and the file bbox all of them.
    let b = bbox_of(&e, WALL).unwrap();
    let xs = ring.iter().map(|p| p[0]);
    let ys = ring.iter().map(|p| p[1]);
    assert_eq!(
        b,
        [
            xs.clone().fold(f64::MAX, f64::min),
            ys.clone().fold(f64::MAX, f64::min),
            xs.fold(f64::MIN, f64::max),
            ys.fold(f64::MIN, f64::max)
        ]
    );
    let file_bbox: Vec<f64> = col["bbox"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert!(
        file_bbox[0] <= b[0]
            && file_bbox[1] <= b[1]
            && file_bbox[2] >= b[2]
            && file_bbox[3] >= b[3]
    );

    // No mesh, no footprint: geometry and bbox are null together.
    assert!(footprint_of(&e, OPENING).is_none() && bbox_of(&e, OPENING).is_none());
    assert!(
        footprint_of(&e, 40).is_none() && bbox_of(&e, 40).is_none(),
        "IfcSite without a representation"
    );
}

#[test]
fn unreferenced_model_writes_local_metres_with_no_crs() {
    let e = export(
        model("IFC4", "", None).as_bytes(),
        true,
        &ParquetBosOptions::default(),
    );
    // `null`, not omitted: an omitted `crs` means OGC:CRS84 (lon/lat).
    assert_eq!(
        e.geo.as_ref().unwrap()["columns"][COLUMN].get("crs"),
        Some(&Value::Null)
    );
    assert!(e.meta["footprints"]["crs"].is_null());
    let warnings = e.meta["footprints"]["warnings"].as_array().unwrap();
    assert!(
        warnings
            .iter()
            .any(|w| w.as_str().unwrap().contains("no IfcMapConversion")),
        "{warnings:?}"
    );
    let wall = footprint_of(&e, WALL).unwrap();
    assert!(
        wall[0][0]
            .iter()
            .any(|p| (p[0] - 1.0).abs() < 1e-6 && (p[1] - 2.0).abs() < 1e-6),
        "corner at (1, 2) m"
    );
}

#[test]
fn footprints_are_opt_in_and_leave_the_bos_columns_alone() {
    let ifc = model("IFC4", MAP_IFC4, None);
    let plain = export(ifc.as_bytes(), false, &ParquetBosOptions::default());
    assert!(plain.geo.is_none());
    assert!(plain.meta.get("footprints").is_none());
    let names = |e: &Entities| {
        e.batches[0]
            .schema()
            .fields()
            .iter()
            .map(|f| f.name().clone())
            .collect::<Vec<_>>()
    };
    let with = export(ifc.as_bytes(), true, &ParquetBosOptions::default());
    let mut expect = names(&plain);
    expect.extend([COLUMN.to_string(), BBOX_COLUMN.to_string()]);
    assert_eq!(names(&with), expect, "appended after the BOS columns");
    // The BOS columns are the same values either way.
    for i in 0..names(&plain).len() {
        assert_eq!(
            plain.batches[0].column(i).to_data(),
            with.batches[0].column(i).to_data(),
            "column {i}"
        );
    }
}

#[test]
fn footprints_without_the_mesh_tables_still_run_the_geometry_pass() {
    let opts = ParquetBosOptions {
        include_geometry: false,
        ..Default::default()
    };
    let e = export(model("IFC4", MAP_IFC4, None).as_bytes(), true, &opts);
    assert_eq!(
        e.meta["tables"],
        serde_json::json!(["Entities", "Properties", "Quantities"])
    );
    assert!(footprint_of(&e, WALL).is_some());
}

#[test]
fn wkb_is_always_a_multipolygon_with_closed_rings() {
    let square = |o: f64, s: f64| vec![[o, o], [o + s, o], [o + s, o + s], [o, o + s]];
    let mut hole = square(1.0, 1.0);
    hole.reverse();
    let shapes = vec![vec![square(0.0, 3.0), hole], vec![square(10.0, 1.0)]];
    let polys = parse_wkb(&wkb(&shapes));
    assert_eq!(polys.len(), 2);
    assert_eq!(polys[0].len(), 2, "exterior and hole");
    for ring in polys.iter().flatten() {
        assert_eq!(ring.len(), 5);
        assert_eq!(ring.first(), ring.last());
    }
    assert!((area(&polys[0][0]) - 9.0).abs() < 1e-12 && (area(&polys[0][1]) + 1.0).abs() < 1e-12);
    assert_eq!(parse_wkb(&wkb(&shapes[1..])).len(), 1);
}

/// A hole that the ring simplification pushed past its exterior: the part of
/// the hole outside the outline winds -1. It is dropped, not filled (as
/// `FillRule::NonZero` would: 64 m² instead of 52). #12099.
#[test]
fn a_hole_poking_out_of_its_exterior_adds_no_area() {
    let exterior = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
    let hole = vec![[2.0, 2.0], [2.0, 8.0], [12.0, 8.0], [12.0, 2.0]];
    // Exteriors counter-clockwise, holes clockwise: the signed sum is the area.
    let total =
        |shapes: &[Shape]| -> f64 { shapes.iter().flatten().map(|r| signed_area2(r) / 2.0).sum() };
    let shapes = ogc_valid(&[exterior, hole]);
    assert!(
        (total(&shapes) - (100.0 - 48.0)).abs() < 1e-9,
        "area {}",
        total(&shapes)
    );
}

/// An element with meshes but no plan area (a vertical quad), or with no
/// exportable mesh (normals short of positions), gets no footprint, and is
/// counted rather than silently missing.
#[test]
fn an_element_without_plan_area_is_counted_not_written() {
    use ifc_lite_processing::MeshFrame;
    let quad = |id: u32, positions: Vec<f32>| {
        let normals = vec![0.0; positions.len()];
        MeshData::new(
            id,
            "IfcPlate".into(),
            positions,
            normals,
            vec![0, 1, 2, 0, 2, 3],
            [0.5, 0.5, 0.5, 1.0],
        )
    };
    let vertical = quad(
        1,
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0],
    );
    let flat = quad(
        2,
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0],
    );
    let mut broken = quad(
        3,
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0],
    );
    broken.normals.truncate(3);
    // An orphan type's map is not placed, and an opening cuts rather than
    // builds: no footprint for either, and neither is counted (#12099).
    let mut orphan_type = quad(
        4,
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0],
    );
    orphan_type.geometry_class = crate::mesh_input::GEOM_CLASS_ORPHAN_TYPE;
    let mut opening = quad(
        5,
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0],
    );
    opening.ifc_type = "IfcOpeningElement".into();
    let fp = footprints::Footprints::build(
        b"",
        &[vertical, flat, broken, orphan_type, opening],
        MeshFrame::RawIfc,
        [1, 2, 3, 4, 5].into_iter(),
    );
    let summary = fp.summary();
    assert_eq!(summary["elements"], 1);
    let warnings = summary["warnings"].as_array().unwrap();
    assert!(
        warnings.iter().any(|w| w
            .as_str()
            .unwrap()
            .starts_with("2 element(s) with geometry have no")),
        "{warnings:?}"
    );
}

/// The footprint `crs` and `Metadata.json` warnings for a target CRS `name`
/// in place of the test model's `EPSG:2056`; `footprints.crs` is `EPSG:<code>`.
fn crs_for(name: &str, code: u32) -> (Value, Value) {
    let georef = MAP_IFC4.replace("'EPSG:2056'", &format!("'{name}'"));
    let e = export(model("IFC4", &georef, None).as_bytes(), true, &ParquetBosOptions { include_geometry: false, ..Default::default() });
    let crs = e.geo.unwrap()["columns"][COLUMN].get("crs").cloned().expect("crs key present");
    assert_eq!(e.meta["footprints"]["crs"], format!("EPSG:{code}"));
    (crs, e.meta["footprints"]["warnings"].clone())
}

/// Whether `warnings` says the `crs` is null because `why`.
fn warns_null_crs(warnings: &Value, why: &str) -> bool {
    warnings.as_array().unwrap().iter().any(|w| {
        let w = w.as_str().unwrap();
        w.starts_with("the GeoParquet crs is null (unknown)") && w.ends_with(why)
    })
}

#[test]
fn a_utm_crs_is_written_as_projjson() {
    let (crs, warnings) = crs_for("EPSG:32760", 32760);
    assert_eq!(crs["name"], "WGS 84 / UTM zone 60S");
    assert_eq!(crs["id"]["code"], 32760);
    assert_eq!(crs["base_crs"]["id"]["code"], 4326);
    let params = crs["conversion"]["parameters"].as_array().unwrap();
    assert_eq!(params[1]["value"], 177.0, "central meridian of zone 60");
    assert_eq!(params[4]["value"], 10_000_000.0, "southern hemisphere false northing");
    assert!(!warns_null_crs(&warnings, ""), "{warnings}");
}

#[test]
fn a_compound_crs_is_written_as_unknown() {
    let (crs, warnings) = crs_for("EPSG:2056+5728", 2056);
    assert!(crs.is_null(), "compound: crs null, not the horizontal part");
    assert!(warns_null_crs(&warnings, "it is compound"), "{warnings}");
}

#[test]
fn a_code_without_a_definition_is_written_as_unknown() {
    // ETRS89-extended / LAEA Europe: resolved, but not in the PROJJSON table.
    let (crs, warnings) = crs_for("EPSG:3035", 3035);
    assert!(crs.is_null());
    assert!(warns_null_crs(&warnings, "no PROJJSON definition for it"), "{warnings}");
}

mod projjson_tests {
    use super::super::footprints::projjson::projjson;
    use crate::crs_epsg::{Datum, EPSG_NAMES};

    /// Every table row, every UTM code [`Datum::utm`] numbers and every
    /// code the resolver reads from an EPSG name has a definition naming its
    /// own code; other codes have none.
    #[test]
    fn every_listed_code_has_a_complete_definition() {
        let table: serde_json::Value = serde_json::from_str(include_str!("parquet_bos_projjson.json")).unwrap();
        let rows = table["crs"].as_object().unwrap().keys().map(|k| k.parse::<u32>().unwrap());
        let utm = Datum::utm_codes().map(|(.., code)| code);
        let names = EPSG_NAMES.iter().map(|&(_, code)| code);
        let codes: std::collections::BTreeSet<u32> = rows.chain(utm).chain(names).collect();
        assert!(codes.len() > 160, "{} codes", codes.len());
        for code in codes {
            let crs = projjson(code).unwrap_or_else(|| panic!("EPSG:{code}"));
            assert_eq!(crs["id"]["code"], code);
            for key in ["name", "base_crs", "conversion", "coordinate_system"] {
                assert!(!crs[key].is_null(), "EPSG:{code} {key}");
            }
            assert!(crs["base_crs"]["datum"].is_object() || crs["base_crs"]["datum_ensemble"].is_object(), "EPSG:{code}");
        }
        assert_eq!(Datum::of_utm(25832), Some((Datum::Etrs89, 32, true)));
        assert_eq!(Datum::of_utm(9712), Some((Datum::Nad83, 24, true)));
        assert!(projjson(3035).is_none() && projjson(4326).is_none() && projjson(0).is_none());
    }
}
