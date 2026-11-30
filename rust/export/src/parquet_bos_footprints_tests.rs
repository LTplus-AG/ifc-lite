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

use super::footprints::{ogc_valid, wkb, BBOX_COLUMN, COLUMN};
use super::tests::read_table_with_metadata;
use super::*;
use crate::cityjson::footprint::{signed_area2, Shape};
use crate::cityjson::tests::{model, MAP_IFC4};

const WALL: u32 = 50;
const SLAB: u32 = 51;
const ROOM: u32 = 52;
const OPENING: u32 = 53;

type Polygon = Vec<Vec<[f64; 2]>>;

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

/// Parse ISO WKB (little endian, 2D Polygon / MultiPolygon).
fn parse_wkb(b: &[u8]) -> Vec<Polygon> {
    let mut at = 0;
    let u32_next = |at: &mut usize| {
        let v = u32::from_le_bytes(b[*at..*at + 4].try_into().unwrap());
        *at += 4;
        v
    };
    let header = |at: &mut usize| {
        assert_eq!(b[*at], 1, "little endian");
        *at += 1;
        (u32_next(at), u32_next(at))
    };
    let polygon = |at: &mut usize, rings: u32| -> Polygon {
        (0..rings)
            .map(|_| {
                let n = u32::from_le_bytes(b[*at..*at + 4].try_into().unwrap());
                *at += 4;
                (0..n)
                    .map(|_| {
                        let f = |k: usize| f64::from_le_bytes(b[k..k + 8].try_into().unwrap());
                        let p = [f(*at), f(*at + 8)];
                        *at += 16;
                        p
                    })
                    .collect()
            })
            .collect()
    };
    let (kind, count) = header(&mut at);
    let polys = match kind {
        3 => vec![polygon(&mut at, count)],
        6 => (0..count)
            .map(|_| {
                let (k, rings) = header(&mut at);
                assert_eq!(k, 3, "MultiPolygon member is a Polygon");
                polygon(&mut at, rings)
            })
            .collect(),
        other => panic!("WKB type {other}"),
    };
    assert_eq!(at, b.len(), "no trailing bytes");
    polys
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
    assert_eq!(col["geometry_types"], serde_json::json!(["Polygon"]));
    assert_eq!(
        col.get("crs"),
        Some(&Value::Null),
        "geo.crs is null: no PROJJSON is written"
    );
    assert_eq!(
        col["covering"]["bbox"]["xmin"],
        serde_json::json!([BBOX_COLUMN, "xmin"])
    );
    assert_eq!(
        col["covering"]["bbox"]["ymax"],
        serde_json::json!([BBOX_COLUMN, "ymax"])
    );

    // The CRS is stated in Metadata.json only (see the module doc).
    assert_eq!(e.meta["footprints"]["crs"], "EPSG:2056");
    assert_eq!(e.meta["footprints"]["elements"], 3);
    assert_eq!(e.meta["footprints"]["approximated"], 0);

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
fn wkb_writes_a_multipolygon_with_holes_and_closed_rings() {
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
    assert_eq!(
        parse_wkb(&wkb(&shapes[1..])).len(),
        1,
        "one shape is a Polygon"
    );
}

/// Whether segments `ab` and `cd` cross at a point interior to both (exact
/// predicates, so a crossing at a grazing angle is not missed).
fn properly_cross(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    use geometry_predicates::orient2d;
    // Not `f64::signum`, which is 1 for 0: a shared endpoint is no crossing.
    let side =
        |p: [f64; 2], q: [f64; 2], r: [f64; 2]| orient2d(p, q, r).partial_cmp(&0.0).unwrap() as i8;
    let (d1, d2) = (side(a, b, c), side(a, b, d));
    let (d3, d4) = (side(c, d, a), side(c, d, b));
    d1 * d2 < 0 && d3 * d4 < 0
}

/// Crossing-number point-in-ring, strict enough for a vertex test.
fn inside(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let mut odd = false;
    for w in ring.windows(2) {
        let (a, b) = (w[0], w[1]);
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
        {
            odd = !odd;
        }
    }
    odd
}

/// Whether `p` lies on segment `ab`, strictly between its endpoints.
fn on_segment(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> bool {
    let within = |k: usize| a[k].min(b[k]) <= p[k] && p[k] <= a[k].max(b[k]);
    p != a && p != b && geometry_predicates::orient2d(a, b, p) == 0.0 && within(0) && within(1)
}

/// The defects GEOS reported on these footprints before the final OGC pass:
/// rings that touch themselves, edges that cross, parts of a MultiPolygon
/// that overlap, and holes outside their exterior.
fn assert_ogc_valid(id: u32, polys: &[Polygon]) {
    let rings: Vec<&Vec<[f64; 2]>> = polys.iter().flatten().collect();
    for ring in &rings {
        let open = &ring[..ring.len() - 1];
        let mut seen: Vec<[u64; 2]> = open
            .iter()
            .map(|p| [p[0].to_bits(), p[1].to_bits()])
            .collect();
        seen.sort_unstable();
        assert!(
            seen.windows(2).all(|w| w[0] != w[1]),
            "entity {id}: a ring touches itself at a vertex"
        );
        for &p in open {
            assert!(
                !ring.windows(2).any(|w| on_segment(p, w[0], w[1])),
                "entity {id}: a ring touches itself at {p:?}"
            );
        }
    }
    for poly in polys {
        for hole in &poly[1..] {
            let inner = hole.windows(2).all(|w| {
                let m = [(w[0][0] + w[1][0]) / 2.0, (w[0][1] + w[1][1]) / 2.0];
                inside(m, &poly[0]) || poly[0].windows(2).any(|e| on_segment(m, e[0], e[1]))
            });
            assert!(inner, "entity {id}: a hole leaves its exterior");
        }
    }
    let edges: Vec<([f64; 2], [f64; 2])> = rings
        .iter()
        .flat_map(|r| r.windows(2).map(|w| (w[0], w[1])))
        .collect();
    for (i, e) in edges.iter().enumerate() {
        for f in &edges[i + 1..] {
            assert!(
                !properly_cross(e.0, e.1, f.0, f.1),
                "entity {id}: edges cross {e:?} {f:?}"
            );
        }
    }
    for (i, p) in polys.iter().enumerate() {
        for (j, q) in polys.iter().enumerate() {
            // A vertex may lie on another part's boundary (parts may touch);
            // an edge midpoint inside its area (inside the exterior, outside
            // every hole: an island in a hole is valid) means they overlap.
            let in_area = |m: [f64; 2]| {
                inside(m, &q[0])
                    && !q[1..]
                        .iter()
                        .any(|h| inside(m, h) && !h.windows(2).any(|e| on_segment(m, e[0], e[1])))
            };
            let overlap = i != j
                && p[0]
                    .windows(2)
                    .any(|w| in_area([(w[0][0] + w[1][0]) / 2.0, (w[0][1] + w[1][1]) / 2.0]));
            assert!(!overlap, "entity {id}: parts {i} and {j} overlap");
        }
    }
}

/// The bridge's railing (entity 156) is a rail with posts whose edges lie along
/// the rail's: the outline simplification, run per ring, used to leave the
/// posts overlapping the rail. Every footprint of the georeferenced bridge
/// is checked, in its map coordinates.
#[test]
fn bridge_footprints_are_ogc_valid_in_map_coordinates() {
    let ifc = fixture_or_skip!("buildingsmart/Infra-Bridge.ifc");
    let opts = ParquetBosOptions {
        include_geometry: false,
        ..Default::default()
    };
    let e = export(&ifc, true, &opts);
    assert_eq!(e.meta["footprints"]["crs"], "EPSG:32760");
    let mut checked = 0;
    for &id in &e.ids {
        if let Some(polys) = footprint_of(&e, id) {
            assert_ogc_valid(id, &polys);
            checked += 1;
        }
    }
    assert!(checked > 40, "{checked} footprints");
    assert!(footprint_of(&e, 156).is_some(), "the railing");
}

/// A hole that the ring simplification pushed past its exterior: the part of
/// the hole outside the outline winds -1. It is dropped, not filled (as
/// `FillRule::NonZero` would: 64 m² instead of 52).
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
    let fp = footprints::Footprints::build(
        b"",
        &[vertical, flat, broken],
        MeshFrame::RawIfc,
        [1, 2, 3].into_iter(),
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

/// The validity check accepts an island inside another part's hole (CodeRabbit).
#[test]
fn an_island_in_a_hole_is_valid() {
    let square = |o: f64, s: f64| vec![[o, o], [o + s, o], [o + s, o + s], [o, o + s], [o, o]];
    let mut hole = square(2.0, 6.0);
    hole.reverse();
    assert_ogc_valid(0, &[vec![square(0.0, 10.0), hole], vec![square(3.0, 1.0)]]);
}
