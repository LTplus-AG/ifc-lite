// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_city_model::{
    parse_3dbag_cityjson, parse_cityjson, CityFeature, CityModel, ParseOptions,
};
use serde_json::{json, Value};

fn page(lift: i64) -> Value {
    json!({
        "type": "CityJSON",
        "version": "2.0",
        "metadata": {"referenceSystem": "https://www.opengis.net/def/crs/EPSG/0/7415"},
        "transform": {"scale": [0.001, 0.001, 0.001], "translate": [120600, 487100, -1]},
        "vertices": [
            [0,0,0], [10000,0,0], [10000,10000,lift], [0,10000,0],
            [3000,3000,0], [3000,7000,0], [7000,7000,0], [7000,3000,0],
            [10000,0,-3000], [10000,10000,-3000]
        ],
        "CityObjects": {
            "parent": {
                "type": "Building", "children": ["part"],
                "geometry": [{"type": "MultiSurface", "lod": "0", "boundaries": [[[0,1,3]]]}]
            },
            "part": {
                "type": "BuildingPart", "parents": ["parent"],
                "geometry": [{"type": "Solid", "lod": "2.2", "boundaries": [
                    [[[0,1,2,3], [4,5,6,7]], [[2,1,8,9]]]
                ]}]
            }
        }
    })
}

fn bag(page: &Value) -> CityModel {
    parse_3dbag_cityjson(&serde_json::to_vec(page).unwrap(), &ParseOptions::default()).unwrap()
}

fn object<'a>(model: &'a CityModel, id: &str) -> &'a CityFeature {
    model.features.iter().find(|f| f.id == id).unwrap()
}

fn point(part: &CityFeature, index: u32) -> [f64; 3] {
    std::array::from_fn(|axis| {
        part.origin[axis] + f64::from(part.mesh.positions[index as usize * 3 + axis])
    })
}

#[test]
fn one_cell_roof_preserves_courtyard_winding_and_shared_wall_edge() {
    let input = page(1);
    let strict = parse_cityjson(
        &serde_json::to_vec(&input).unwrap(),
        &ParseOptions::default(),
    )
    .unwrap();
    assert_eq!(object(&strict, "part").mesh.parts.len(), 1);
    assert_eq!(strict.diagnostics[0].code, "surface_refused");
    assert!(!object(&strict, "parent").mesh.indices.is_empty());

    let model = bag(&input);
    assert!(model.complete);
    let parent = object(&model, "parent");
    assert_eq!(parent.children, ["part"]);
    assert!(parent.mesh.indices.is_empty());
    assert!(model
        .diagnostics
        .iter()
        .any(|d| d.code == "parent_footprint_suppressed"));

    let part = object(&model, "part");
    assert_eq!(part.mesh.parts.len(), 2);
    let roof = &part.mesh.parts[0];
    assert_eq!(roof.boundary_path, [0, 0]);
    assert_eq!(roof.lod.as_deref(), Some("2.2"));
    assert!(model
        .diagnostics
        .iter()
        .any(|d| d.code == "surface_quantization_accepted"));
    let mut area = 0.0;
    let mut roof_edge = None;
    for triangle in part.mesh.indices[..roof.index_count].chunks_exact(3) {
        let [a, b, c] = [triangle[0], triangle[1], triangle[2]].map(|i| point(part, i));
        let cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        assert!(cross > 0.0);
        area += cross * 0.5;
        for (p, q) in [(a, b), (b, c), (c, a)] {
            if p[0] == 120610.0 && q[0] == 120610.0 {
                roof_edge = Some((p, q));
            }
        }
    }
    assert!((area - 84.0).abs() < 1e-9);
    let (a, b) = roof_edge.unwrap();
    assert!((b[2] - a[2] - 0.001).abs() < 1e-9);
    assert!(part.mesh.indices[roof.index_count..]
        .chunks_exact(3)
        .any(|t| { (0..3).any(|i| point(part, t[i]) == b && point(part, t[(i + 1) % 3]) == a) }));
}

#[test]
fn absolute_grid_bound_rejects_warp_even_when_relative_test_passes() {
    let mut input = page(5);
    let warped = bag(&input);
    assert!(!warped.complete);
    assert!(warped
        .diagnostics
        .iter()
        .any(|d| d.message.contains("exceeds 3DBAG plane band")));
    assert_eq!(object(&warped, "part").mesh.parts.len(), 1);

    for v in input["vertices"].as_array_mut().unwrap() {
        for axis in 0..2 {
            v[axis] = json!(v[axis].as_i64().unwrap() * 1000);
        }
    }
    let bytes = serde_json::to_vec(&input).unwrap();
    assert!(
        parse_cityjson(&bytes, &ParseOptions::default())
            .unwrap()
            .complete
    );
    assert!(!bag(&input).complete);
}

#[test]
fn rejects_degenerate_normals_and_keeps_footprint_when_no_solid_draws() {
    let mut input = page(1);
    input["CityObjects"]["part"]["geometry"][0]["boundaries"] = json!([[[[0, 1, 0, 1]]]]);
    let model = bag(&input);
    assert!(!model.complete);
    assert_eq!(model.diagnostics.len(), 1);
    assert!(model.diagnostics[0]
        .message
        .contains("no finite plane normal"));
    assert!(object(&model, "part").mesh.indices.is_empty());
    assert!(!object(&model, "parent").mesh.indices.is_empty());
}

#[test]
fn requires_declared_metric_grid_and_uses_axis_specific_precision() {
    let mut input = page(10);
    input["transform"]["scale"][2] = json!(0.0001);
    assert!(bag(&input)
        .diagnostics
        .iter()
        .any(|d| d.message.contains("exceeds 3DBAG plane band")));
    for (path, value) in [
        ("/transform/scale/1", json!(0.01)),
        ("/metadata/referenceSystem", json!("EPSG:28992")),
        ("/vertices/0/0", json!(0.25)),
        ("/transform", Value::Null),
    ] {
        let mut bad = page(1);
        *bad.pointer_mut(path).unwrap() = value;
        assert!(
            parse_3dbag_cityjson(&serde_json::to_vec(&bad).unwrap(), &ParseOptions::default())
                .is_err()
        );
    }
}

#[test]
fn requires_a_reciprocal_part_link_to_hide_the_parent() {
    let mut input = page(1);
    input["CityObjects"]["part"]
        .as_object_mut()
        .unwrap()
        .remove("parents");
    assert!(!object(&bag(&input), "parent").mesh.indices.is_empty());
}

/// #14487: a source can repeat these notes, so each one is charged in full. Neither makes the model incomplete.
#[test]
fn notes_count_towards_the_metadata_limit() {
    let least = |input: &Value| {
        let bytes = serde_json::to_vec(input).unwrap();
        let fits = |&max_output_metadata_bytes: &usize| {
            let mut options = ParseOptions::default();
            options.limits.max_output_metadata_bytes = max_output_metadata_bytes;
            parse_3dbag_cityjson(&bytes, &options).is_ok()
        };
        (0..10_000).find(fits).unwrap()
    };
    let noted = page(1);
    let mut shown = page(1);
    shown["CityObjects"]["parent"]["geometry"][0]["lod"] = json!("1");
    let model = bag(&noted);
    assert!(model.complete);
    for (code, without) in [
        ("parent_footprint_suppressed", shown),
        ("surface_quantization_accepted", page(0)),
    ] {
        assert!(bag(&without).diagnostics.iter().all(|d| d.code != code));
        let note = model.diagnostics.iter().find(|d| d.code == code).unwrap();
        let text = code.len() + note.object_id.as_ref().unwrap().len() + note.message.len();
        assert_eq!(least(&noted) - least(&without), text, "{code}");
    }
}

/// #14048: a page follows the same rules as any other CityJSON.
#[test]
fn a_geometry_without_a_lod_in_a_page_is_reported() {
    let mut input = page(1);
    let geometries = input["CityObjects"]["part"]["geometry"]
        .as_array_mut()
        .unwrap();
    let mut without = geometries[0].clone();
    without.as_object_mut().unwrap().remove("lod");
    geometries.push(without);
    let model = bag(&input);
    assert!(!model.complete);
    let found: Vec<_> = model
        .diagnostics
        .iter()
        .filter(|d| d.code == "missing_lod")
        .collect();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].object_id.as_deref(), Some("part"));
}
