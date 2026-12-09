// SPDX-License-Identifier: MPL-2.0
//! `export_bos_with_footprints` on a real georeferenced model, through the
//! public API: the GeoParquet footprints of `buildingsmart/Infra-Bridge.ifc`
//! are in its map CRS (EPSG:32760, eastings near 729 km) and every one is
//! OGC-valid.
//!
//! The bridge's railing (entity 156) is a rail with posts whose edges lie
//! along the rail's. The shared outline code simplifies ring by ring, which
//! left the posts overlapping the rail until the footprint writer's final
//! OGC pass (#12099). Exact predicates, so a crossing at a grazing angle is not
//! missed. The revert oracle reaches these through the declared mutations in
//! `tests/evidence/geoparquet-footprints-*`: the module tests behind the
//! `parquet-bos` gate are not attributable to a cargo target.
#![cfg(feature = "parquet-bos")]

use std::io::Read;
use std::sync::atomic::{AtomicUsize, Ordering};

use arrow::array::{Array, AsArray};
use arrow::datatypes::UInt32Type;
use ifc_lite_export::{export_bos_with_footprints, ParquetBosOptions};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use serde_json::Value;

#[path = "../src/test_support.rs"]
#[allow(dead_code)]
#[macro_use]
mod test_support;
#[path = "support/wkb.rs"]
mod wkb;
use wkb::{parse_wkb, Polygon};

/// `(express id, footprint)` per Entities row with a footprint, and
/// `Metadata.json`.
fn footprints(ifc: &[u8]) -> (Vec<(u32, Vec<Polygon>)>, Value) {
    let opts = ParquetBosOptions {
        include_geometry: false,
        ..Default::default()
    };
    let bos = export_bos_with_footprints(ifc, &opts).expect("bos export");
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bos)).expect("zip");
    let mut entities = Vec::new();
    archive
        .by_name("Entities.parquet")
        .unwrap()
        .read_to_end(&mut entities)
        .unwrap();
    let mut meta = String::new();
    archive
        .by_name("Metadata.json")
        .unwrap()
        .read_to_string(&mut meta)
        .unwrap();
    // Through a file: `std::fs::File` is the ChunkReader this crate's
    // dependency set has.
    static N: AtomicUsize = AtomicUsize::new(0);
    let path = std::env::temp_dir().join(format!(
        "ifc-lite-geoparquet-{}-{}.parquet",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&path, entities).unwrap();
    let batches = ParquetRecordBatchReaderBuilder::try_new(std::fs::File::open(&path).unwrap())
        .unwrap()
        .build()
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    let _ = std::fs::remove_file(&path);
    let mut out = Vec::new();
    for batch in &batches {
        let ids = batch
            .column_by_name("ExpressId")
            .unwrap()
            .as_primitive::<UInt32Type>();
        let wkb = batch
            .column_by_name("Footprint")
            .expect("Footprint column")
            .as_binary::<i32>();
        for r in 0..batch.num_rows() {
            if wkb.is_valid(r) {
                out.push((ids.value(r), parse_wkb(wkb.value(r))));
            }
        }
    }
    (out, serde_json::from_str(&meta).unwrap())
}

#[test]
fn bridge_footprints_are_ogc_valid_in_map_coordinates() {
    let ifc = fixture_or_skip!("buildingsmart/Infra-Bridge.ifc");
    let (rows, meta) = footprints(&ifc);
    assert_eq!(meta["footprints"]["crs"], "EPSG:32760");
    assert!(rows.len() > 40, "{} footprints", rows.len());
    assert!(rows.iter().any(|(id, _)| *id == 156), "the railing");
    // Both one-part and multi-part outlines, and `parse_wkb` took each as
    // a MultiPolygon: the column has one geometry type.
    assert!(rows.iter().any(|(_, p)| p.len() == 1) && rows.iter().any(|(_, p)| p.len() > 1));
    for (id, polys) in &rows {
        // Map coordinates: the conversion's eastings and northings, not the
        // model's local metres.
        for p in polys.iter().flatten().flatten() {
            assert!(
                (700_000.0..760_000.0).contains(&p[0])
                    && (9_000_000.0..9_100_000.0).contains(&p[1]),
                "entity {id}: {p:?} is not in EPSG:32760 near the bridge"
            );
        }
        assert_ogc_valid(*id, polys);
    }
}

/// Bentley OpenRoads (AB22) states its CRS as Name 'NC83', MapProjection
/// 'EPSG', MapZone '32119'. The footprints are now in map coordinates with
/// that CRS; before, the frame did not resolve and they were local metres.
#[test]
fn openroads_map_zone_code_is_the_footprint_crs() {
    let ifc = fixture_or_skip!("AB22.ifc");
    let (rows, meta) = footprints(&ifc);
    assert_eq!(meta["footprints"]["crs"], "EPSG:32119", "{meta}");
    assert!(!rows.is_empty());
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

/// Whether segments `ab` and `cd` lie on one line and share a stretch of
/// positive length (parts sharing an edge, a hole along its exterior, a
/// spike); touching at one point is not that.
fn collinear_overlap(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    use geometry_predicates::orient2d;
    if orient2d(a, b, c) != 0.0 || orient2d(a, b, d) != 0.0 {
        return false;
    }
    // Project on the axis along which `ab` runs furthest.
    let k = usize::from((b[1] - a[1]).abs() > (b[0] - a[0]).abs());
    let (lo, hi) = (a[k].min(b[k]), a[k].max(b[k]));
    let (lo2, hi2) = (c[k].min(d[k]), c[k].max(d[k]));
    lo.max(lo2) < hi.min(hi2)
}

/// Whether `p` is on the closed `ring`: one of its vertices or on an edge.
fn on_boundary(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    ring.windows(2)
        .any(|e| p == e[0] || on_segment(p, e[0], e[1]))
}

/// Strictly inside `ring`: points on it are not inside, whatever the
/// crossing count says.
fn interior(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    inside(p, ring) && !on_boundary(p, ring)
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
                inside(m, &poly[0]) || on_boundary(m, &poly[0])
            });
            assert!(inner, "entity {id}: a hole leaves its exterior");
            // A hole inside another hole of the same polygon bounds nothing.
            for other in poly[1..].iter().filter(|o| !std::ptr::eq(*o, hole)) {
                let nested = hole.windows(2).any(|w| {
                    interior(
                        [(w[0][0] + w[1][0]) / 2.0, (w[0][1] + w[1][1]) / 2.0],
                        other,
                    )
                });
                assert!(!nested, "entity {id}: a hole lies inside another hole");
            }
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
            assert!(
                !collinear_overlap(e.0, e.1, f.0, f.1),
                "entity {id}: edges share a segment {e:?} {f:?}"
            );
        }
    }
    for (i, p) in polys.iter().enumerate() {
        for (j, q) in polys.iter().enumerate() {
            // Parts may touch at points; an edge midpoint strictly inside
            // another part's area (inside its exterior, not inside a hole:
            // an island in a hole is valid) means they overlap.
            // Points on a hole's boundary are outside the area too.
            let in_area = |m: [f64; 2]| {
                interior(m, &q[0]) && !q[1..].iter().any(|h| inside(m, h) || on_boundary(m, h))
            };
            let overlap = i != j
                && p[0]
                    .windows(2)
                    .any(|w| in_area([(w[0][0] + w[1][0]) / 2.0, (w[0][1] + w[1][1]) / 2.0]));
            assert!(!overlap, "entity {id}: parts {i} and {j} overlap");
        }
    }
}

/// The validity check accepts an island inside another part's hole (CodeRabbit, #12099).
#[test]
fn an_island_in_a_hole_is_valid() {
    let square = |o: f64, s: f64| vec![[o, o], [o + s, o], [o + s, o + s], [o, o + s], [o, o]];
    let mut hole = square(2.0, 6.0);
    hole.reverse();
    assert_ogc_valid(0, &[vec![square(0.0, 10.0), hole], vec![square(3.0, 1.0)]]);
}

/// Parts touching at one point, where one part's edge midpoint is the
/// other's vertex, do not overlap (CodeRabbit, #12099).
#[test]
fn parts_touching_at_a_vertex_are_valid() {
    let square = vec![[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]];
    let diamond = vec![[2.0, 1.0], [3.0, 0.0], [4.0, 1.0], [3.0, 2.0], [2.0, 1.0]];
    assert_ogc_valid(0, &[vec![square], vec![diamond]]);
}

/// Parts sharing an edge are one polygon written as two: invalid
/// (CodeRabbit, #12099).
#[test]
#[should_panic(expected = "share a segment")]
fn parts_sharing_an_edge_are_invalid() {
    let unit = |x: f64| vec![[x, 0.0], [x + 1.0, 0.0], [x + 1.0, 1.0], [x, 1.0], [x, 0.0]];
    assert_ogc_valid(0, &[vec![unit(0.0)], vec![unit(1.0)]]);
}

/// Holes nested in one another are invalid; an island touching a concave
/// hole corner at one point is valid (CodeRabbit, #12099).
#[test]
fn nested_holes_are_invalid_and_corner_islands_valid() {
    let ring = |pts: &[[f64; 2]]| {
        let mut r = pts.to_vec();
        r.push(pts[0]);
        r
    };
    let exterior = ring(&[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]);
    let hole = ring(&[
        [2.0, 2.0],
        [2.0, 5.0],
        [5.0, 5.0],
        [5.0, 8.0],
        [8.0, 8.0],
        [8.0, 2.0],
    ]);
    let island = ring(&[[4.0, 4.0], [6.0, 4.0], [6.0, 6.0]]);
    assert_ogc_valid(0, &[vec![exterior.clone(), hole.clone()], vec![island]]);
    let inner = ring(&[[6.0, 3.0], [6.0, 4.0], [7.0, 4.0], [7.0, 3.0]]);
    let nested = std::panic::catch_unwind(|| assert_ogc_valid(0, &[vec![exterior, hole, inner]]));
    assert!(nested.is_err(), "a hole inside another hole must fail");
}
