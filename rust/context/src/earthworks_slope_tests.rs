// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14219: slopes keep the requested ratio around corners, the ground that they
//! move is reported, and requests that cannot be meant are refused.

use super::closed_tests::{rough, Random};
use super::surface_tests::{faces, pad, rect, solve, strips};
use super::*;
use crate::earthworks_index::PlaceIndex;

fn flat() -> TerrainMeshInput {
    strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0)
}

/// Two edges were joined by one plane, at 1:1.06 instead of 1:1.5 around a right
/// angle and at 1:0.75 around 60 degrees.
#[test]
fn slopes_keep_their_ratio_around_every_corner() {
    let height = 300f64.sqrt();
    let triangle = [[40.0, 40.0], [60.0, 40.0], [50.0, 40.0 + height]];
    let needle = [[40.0, 40.0], [60.0, 40.0], [40.0, 42.0]];
    for (what, ring) in [("square", &rect(40.0, 40.0, 60.0, 60.0)[..]), ("60 degrees", &triangle[..]), ("needle", &needle[..])] {
        for level in [6.0, 14.0] {
            let result = solve(flat(), vec![pad("p", ring, level, Some(1.5))]).unwrap();
            let mut sloped = 0;
            for [a, b, c] in faces(result.graded_mesh.as_ref().unwrap()) {
                let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
                let normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                let ratio = normal[2].abs() / normal[0].hypot(normal[1]);
                if normal[2].abs() < 1e-3 || ratio > 1e3 { continue; }
                assert!((ratio - 1.5).abs() < 1e-2, "{what}, pad at {level}: 1:{ratio}");
                sloped += 1;
            }
            assert!(sloped >= 2 * ring.len(), "{what}: {sloped} sloped faces");
        }
    }
}

/// A pit reported 500 m3, and its surface had 1083 m3 less ground.
#[test]
fn slope_volumes_are_reported_apart_from_the_pads() {
    for (level, sign) in [(5.0, 1.0), (15.0, -1.0)] {
        let result = solve(flat(), vec![pad("p", &rect(40.0, 40.0, 50.0, 50.0), level, Some(1.0))]).unwrap();
        // 40 m of edge with a triangle of 5 m by 5 m, and four corners.
        let slopes = 40.0 * 12.5 + 4.0 * 125.0 * (std::f64::consts::PI / 12.0).tan();
        let pads = [result.total_cut_volume_m3, result.total_fill_volume_m3];
        let around = [result.total_batter_cut_volume_m3, result.total_batter_fill_volume_m3];
        let (own, other) = if sign > 0.0 { (0, 1) } else { (1, 0) };
        assert!((pads[own] - 500.0).abs() < 1e-6 && pads[other] == 0.0, "{pads:?}");
        assert!((around[own] - slopes).abs() < 1e-6 && around[other].abs() < 1e-6, "{around:?}");
        assert!((result.pads[0].batter_cut_volume_m3 - around[0]).abs() < 1e-9);
        assert!((result.pads[0].batter_fill_volume_m3 - around[1]).abs() < 1e-9);
        let without = solve(flat(), vec![pad("p", &rect(40.0, 40.0, 50.0, 50.0), level, Some(0.0))]).unwrap();
        assert_eq!((without.total_batter_cut_volume_m3, without.total_batter_fill_volume_m3), (0.0, 0.0));
    }
}

/// What the summary says was moved is missing from the surface, on rough ground too.
#[test]
fn pads_and_slopes_add_up_to_the_surface() {
    let below = |triangles: &[[[f64; 3]; 3]]| {
        triangles.iter().map(|t| tri_area_2d(t[0], t[1], t[2]) * (t[0][2] + t[1][2] + t[2][2] - 3.0 * 420.0) / 3.0).sum::<f64>()
    };
    let mut random = Random(14219);
    let mut built = 0;
    for case in 0..12 {
        let slope = random.within(-0.3, 0.3);
        let bumps: Vec<f64> = (0..21 * 21).map(|_| random.next() * 2.0).collect();
        let terrain = rough(20, 5.0, |x, y| 20.0 + slope * x + bumps[(y / 5.0) as usize * 21 + (x / 5.0) as usize]);
        let (x, y) = (2_600_000.0 + random.within(35.0, 45.0), 1_200_000.0 + random.within(35.0, 45.0));
        let ring = [[0.0, 0.0], [15.0, 2.0], [13.0, 14.0], [4.0, 11.0]].map(|p| [p[0] + x, p[1] + y]);
        let level = 420.0 + slope * (x - 2_600_000.0) + random.within(-5.0, 5.0);
        let before: Vec<[[f64; 3]; 3]> = terrain.indices.chunks_exact(3).map(|t| {
            [t[0], t[1], t[2]].map(|i| std::array::from_fn(|k| terrain.origin[k] + terrain.positions[i as usize * 3 + k]))
        }).collect();
        let Ok(result) = solve(terrain, vec![pad("p", &ring, level, Some(1.2))]) else { continue };
        let gone = below(&before) - below(&faces(result.graded_mesh.as_ref().unwrap()));
        let told = result.total_net_volume_m3 + result.total_batter_cut_volume_m3 - result.total_batter_fill_volume_m3;
        // f32 may move the 10,000 m2 of ground by a fraction of a millimetre.
        assert!((gone - told).abs() < 0.5, "case {case}: {gone} instead of {told}");
        built += 1;
    }
    assert!(built >= 10, "{built} built");
}

/// The line lookup may leave cells out, but none that the line crosses.
#[test]
fn faces_along_a_line_are_all_found() {
    let terrain = rough(30, 1.0, |_, _| 0.0);
    let triangles: Vec<[[f64; 2]; 3]> = terrain.indices.chunks_exact(3)
        .map(|t| [t[0], t[1], t[2]].map(|i| [0, 1].map(|k| terrain.positions[i as usize * 3 + k]))).collect();
    let index = PlaceIndex::new(triangles.len(), |i| triangles[i].to_vec()).unwrap();
    let mut budget = ClipBudget::reserve(&[], 0).unwrap();
    let mut random = Random(5);
    for case in 0..60 {
        let mut end = || [random.within(-2.0, 32.0), random.within(-2.0, 32.0)];
        let (a, b) = (end(), if case % 10 == 0 { [end()[0], 7.0] } else { end() });
        let found = index.along(a, b, 1e-6, &mut budget).unwrap();
        for step in 0..=100 {
            let t = f64::from(step) / 100.0;
            let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            for (i, face) in triangles.iter().enumerate() {
                let inside = (0..3).all(|k| crate::geom2d::cross_2d(face[k], face[(k + 1) % 3], p) >= 0.0);
                assert!(!inside || found.binary_search(&i).is_ok(), "face {i} at {p:?} between {a:?} and {b:?}");
            }
        }
    }
}

/// The ring runs around a quarter of its ground twice: 500 m3 for 400 m2 by 1 m.
#[test]
fn an_outline_that_covers_ground_twice_is_refused() {
    let ring = [
        [20.0, 20.0], [40.0, 20.0], [40.0, 40.0], [20.0, 40.0],
        [20.0, 20.0], [30.0, 20.0], [30.0, 30.0], [20.0, 30.0],
    ];
    let mut reversed = ring;
    reversed.reverse();
    for ring in [ring, reversed] {
        let err = solve(flat(), vec![pad("p", &ring, 9.0, None)]).unwrap_err();
        assert!(err.contains("same ground twice"), "{err}");
    }
    // A courtyard on a cut between the two rings covers its ground once.
    let courtyard = [
        [20.0, 20.0], [40.0, 20.0], [40.0, 40.0], [20.0, 40.0], [20.0, 20.0],
        [25.0, 25.0], [25.0, 35.0], [35.0, 35.0], [35.0, 25.0], [25.0, 25.0],
    ];
    let result = solve(flat(), vec![pad("p", &courtyard, 9.0, None)]).unwrap();
    assert!((result.total_cut_volume_m3 - 300.0).abs() < 1e-6, "{}", result.total_cut_volume_m3);
}

/// Rounding is allowed about a micrometre of the outline, which was more than all of
/// a thinner pad: it cut nothing, even beside the terrain.
#[test]
fn a_pad_that_rounding_could_hide_is_refused() {
    let beside = |width: f64| solve(flat(), vec![pad("p", &rect(500.0, 0.0, 500.0 + width, 50.0), 9.0, None)]).unwrap_err();
    assert!(beside(1e-6).contains("too thin"), "{}", beside(1e-6));
    assert!(beside(1e-5).contains("not completely on the terrain"), "{}", beside(1e-5));
}

#[test]
fn requests_that_cannot_be_meant_are_refused() {
    let square = || rect(20.0, 20.0, 30.0, 30.0);
    let err = solve(flat(), vec![pad("p", &square(), 9.0, Some(-1.0))]).unwrap_err();
    assert!(err.contains("must not be negative"), "{err}");
    let err = solve(flat(), vec![pad("p", &square(), 9.0, None), pad("p", &rect(50.0, 50.0, 60.0, 60.0), 9.0, None)]).unwrap_err();
    assert!(err.contains("two grading pads have the id 'p'"), "{err}");

    let request = |extra: &str, terrain: &str, pad: &str| {
        serde_json::from_str::<EarthworksRequest>(&format!(
            r#"{{"terrain":{{"origin":[0,0,0],"positions":[],"indices":[]{terrain}}},"pads":[{{"id":"p","polygon_xy":[],"target_elevation_m":1{pad}}}]{extra}}}"#
        ))
    };
    assert!(request("", "", "").is_ok());
    for misspelt in [
        request(r#","include_landXML":true"#, "", ""),
        request("", r#","units":"feet""#, ""),
        request("", "", r#","batter_slope":2"#),
    ] {
        assert!(misspelt.unwrap_err().to_string().contains("unknown field"));
    }
}

/// LandXML 1.2 requires a date, a time and all of these units.
#[test]
fn landxml_has_the_header_that_the_schema_requires() {
    let request = |date: Option<&str>, time: Option<&str>| {
        compute_earthworks(&EarthworksRequest {
            terrain: flat(),
            pads: vec![pad("p", &rect(20.0, 20.0, 30.0, 30.0), 9.0, None)],
            include_graded_mesh: false,
            include_landxml: true,
            landxml_date: date.map(Into::into),
            landxml_time: time.map(Into::into),
        })
    };
    let written = || request(Some("2026-12-22"), Some("07:30:00")).unwrap().landxml_surface.unwrap();
    let xml = written();
    for part in [
        r#"version="1.2" date="2026-12-22" time="07:30:00""#, r#"areaUnit="squareMeter""#, r#"linearUnit="meter""#,
        r#"volumeUnit="cubicMeter""#, r#"temperatureUnit="celsius""#, r#"pressureUnit="milliBars""#,
    ] {
        assert!(xml.contains(part), "{part}");
    }
    assert_eq!(xml, written(), "the same request gives the same file");
    for (date, time) in [(None, None), (Some("2026-12-22"), None), (None, Some("07:30:00"))] {
        let err = request(date, time).unwrap_err();
        assert!(err.contains("landxml_date") && err.contains("landxml_time"), "{err}");
    }
    for date in ["22.12.2026", "2026-13-01", "2026-1-1", "2026-12-22\"", "+026-12-22", "2026-02-30", "2026-02-29", "2100-02-29", "2026-04-31"] {
        assert!(request(Some(date), Some("07:30:00")).unwrap_err().contains("landxml_date"), "{date}");
    }
    for date in ["2028-02-29", "2000-02-29", "2026-12-31"] {
        assert!(request(Some(date), Some("07:30:00")).is_ok(), "{date}");
    }
    assert!(request(Some("2026-12-22"), Some("24:00:00")).unwrap_err().contains("landxml_time"));
}
