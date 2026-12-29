// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #13091: behavior invariants, independent of tessellator triangle ordering.
use ifc_lite_city_model::{parse_cityjson, CityModel, ParseOptions};
use serde_json::{json, Value};

fn source(boundaries: Value, kind: &str) -> Value {
    json!({"type":"CityJSON","version":"2.0","CityObjects":{"building":{
        "type":"Building","attributes":{"name":"Surveyed","height":3},
        "geometry":[{"type":kind,"lod":"2.2","boundaries":boundaries}]}},
        "vertices":[[0,0,0],[10,0,0],[10,10,0],[0,10,0],[2,2,0],[2,4,0],[4,4,0],[4,2,0]],
        "metadata":{"referenceSystem":"https://www.opengis.net/def/crs/EPSG/0/7415"}})
}
fn parse(value: &Value) -> CityModel {
    parse_cityjson(
        &serde_json::to_vec(value).unwrap(),
        &ParseOptions::default(),
    )
    .unwrap()
}
fn area(model: &CityModel) -> f64 {
    let m = &model.features[0].mesh;
    m.indices
        .chunks_exact(3)
        .map(|t| {
            let p = |i: u32| {
                let k = i as usize * 3;
                [
                    m.positions[k] as f64,
                    m.positions[k + 1] as f64,
                    m.positions[k + 2] as f64,
                ]
            };
            let a = p(t[0]);
            let b = p(t[1]);
            let c = p(t[2]);
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let n = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            n.iter().map(|v| v * v).sum::<f64>().sqrt() * 0.5
        })
        .sum()
}
#[test]
fn issue_13091_surface_forms_holes_and_semantic_provenance() {
    for (kind, depth) in [
        ("MultiSurface", 1),
        ("CompositeSurface", 1),
        ("Solid", 2),
        ("MultiSolid", 3),
        ("CompositeSolid", 3),
    ] {
        let mut boundaries = json!([[0, 1, 2, 3], [4, 5, 6, 7]]);
        let mut values = json!(0);
        for _ in 0..depth {
            boundaries = json!([boundaries]);
            values = json!([values]);
        }
        let mut value = source(boundaries, kind);
        value["CityObjects"]["building"]["geometry"][0]["semantics"] =
            json!({"surfaces":[{"type":"RoofSurface","material":"brick"}],"values":values});
        let model = parse(&value);
        assert!(model.complete, "{:?}", model.diagnostics);
        assert!((area(&model) - 96.0).abs() < 1e-8);
        let part = &model.features[0].mesh.parts[0];
        assert_eq!(part.name, "RoofSurface");
        assert_eq!(part.semantic.as_ref().unwrap()["material"], "brick");
        assert_eq!(part.boundary_path.len(), depth);
        assert_eq!(part.index_count, model.features[0].mesh.indices.len());
    }
}
#[test]
fn issue_13091_transform_origin_and_vertical_winding() {
    let mut value = source(json!([[[0, 1, 2, 3]]]), "MultiSurface");
    value["vertices"] = json!([[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]]);
    value["transform"] =
        json!({"scale":[0.1,0.1,0.1],"translate":[4_000_000.125,2_000_000.25,40.5]});
    let model = parse(&value);
    let f = &model.features[0];
    assert!(model.complete);
    assert_eq!(f.origin, [4_000_000.125, 2_000_000.25, 40.5]);
    assert_eq!(&f.mesh.positions[0..3], &[0.0, 0.0, 0.0]);
    assert!((area(&model) - 1.0).abs() < 1e-8);
    assert!(f
        .mesh
        .normals
        .chunks_exact(3)
        .all(|n| n == [0.0, -1.0, 0.0]));
    // The index buffer has to wind that way too, not only the stored normals.
    for t in f.mesh.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
            let k = i as usize * 3;
            [f.mesh.positions[k], f.mesh.positions[k + 2]]
        });
        let y = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
        assert!(y < 0.0, "triangle {t:?} winds against its normal");
    }
    assert_eq!(
        model.metadata["referenceSystem"],
        "https://www.opengis.net/def/crs/EPSG/0/7415"
    );
}
#[test]
fn issue_13091_lod_hierarchy_and_attributes() {
    let mut value = source(json!([[[0, 1, 2, 3]]]), "MultiSurface");
    let mut low = value["CityObjects"]["building"]["geometry"][0].clone();
    low["lod"] = json!(1.0);
    low["boundaries"] = json!([[[0, 1, 2]]]);
    value["CityObjects"]["building"]["geometry"]
        .as_array_mut()
        .unwrap()
        .push(low);
    value["CityObjects"]["building"]["children"] = json!(["part"]);
    value["CityObjects"]["part"] =
        json!({"type":"BuildingPart","parents":["building"],"attributes":{"source":"survey"}});
    let model = parse(&value);
    assert!(model.complete);
    assert_eq!(model.features[0].id, "building");
    assert_eq!(model.features[0].children, ["part"]);
    assert_eq!(model.features[0].attributes["height"], 3);
    assert_eq!(model.features[0].mesh.parts[0].lod.as_deref(), Some("2.2"));
    assert_eq!(area(&model), 100.0);
    let options = ParseOptions {
        preferred_lod: Some("1.0".into()),
        ..Default::default()
    };
    let model = parse_cityjson(&serde_json::to_vec(&value).unwrap(), &options).unwrap();
    assert_eq!(model.features[0].mesh.parts[0].lod.as_deref(), Some("1.0"));
    assert_eq!(area(&model), 50.0);
}
/// #14048: a geometry without a LoD was skipped silently beside one that has one.
#[test]
fn a_geometry_left_out_for_want_of_a_lod_is_reported() {
    let with = |lods: &[Value], preferred: Option<&str>| {
        let mut v = source(json!([[[0, 1, 2, 3]]]), "MultiSurface");
        let geometry = v["CityObjects"]["building"]["geometry"][0].clone();
        let geometries = lods.iter().map(|lod| {
            let mut geometry = geometry.clone();
            geometry["lod"] = lod.clone();
            if lod.is_null() {
                geometry.as_object_mut().unwrap().remove("lod");
            }
            geometry
        });
        v["CityObjects"]["building"]["geometry"] = geometries.collect();
        let options = ParseOptions {
            preferred_lod: preferred.map(str::to_owned),
            ..Default::default()
        };
        let model = parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options).unwrap();
        assert_eq!(model.complete, model.diagnostics.is_empty());
        assert!(model.diagnostics.iter().all(|d| d.code == "missing_lod"));
        let messages = model.diagnostics.into_iter().map(|d| d.message);
        (
            model.features[0].mesh.parts.len(),
            messages.collect::<Vec<_>>(),
        )
    };
    let left_out = |n: usize| format!("Geometries without a LoD left out: {n}");
    for preferred in [None, Some("2.2")] {
        let found = with(&[json!("2.2"), json!(null)], preferred);
        assert_eq!(found, (1, vec![left_out(1)]));
    }
    // One message for the object, however many there are.
    let found = with(&[json!(null), json!("2.2"), json!(null), json!(null)], None);
    assert_eq!(found, (1, vec![left_out(3)]));
    let message = format!(
        r#"Requested LoD Some("2.2") is unavailable. {}"#,
        left_out(2)
    );
    let found = with(&[json!(null), json!(null)], Some("2.2"));
    assert_eq!(found, (0, vec![message]));
    let message = r#"Requested LoD Some("3") is unavailable"#.to_owned();
    assert_eq!(with(&[json!("2.2")], Some("3")), (0, vec![message]));
    // Without any LoD there is nothing to choose, and another LoD is a choice.
    assert_eq!(with(&[json!(null), json!(null)], None), (2, Vec::new()));
    assert_eq!(with(&[json!("2.2"), json!("1.3")], None), (1, Vec::new()));
}
/// #14048: CityJSON gives a GeometryInstance no LoD. The type is what is wrong with it.
#[test]
fn a_geometry_instance_is_unsupported_whatever_lod_is_selected() {
    let mut v = source(json!([[[0, 1, 2, 3]]]), "MultiSurface");
    v["CityObjects"]["building"]["geometry"][0]["lod"] = json!("2.2");
    let instance = json!({"type": "GeometryInstance", "template": 0, "boundaries": [0]});
    let geometries = v["CityObjects"]["building"]["geometry"]
        .as_array_mut()
        .unwrap();
    geometries.push(instance);
    for (preferred, parts, codes) in [
        (None, 1, vec!["unsupported_geometry"]),
        (Some("2.2"), 1, vec!["unsupported_geometry"]),
        (Some("3"), 0, vec!["unsupported_geometry", "missing_lod"]),
    ] {
        let options = ParseOptions {
            preferred_lod: preferred.map(str::to_owned),
            ..Default::default()
        };
        let model = parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options).unwrap();
        let found: Vec<_> = model.diagnostics.iter().map(|d| d.code.as_str()).collect();
        assert_eq!(found, codes, "{preferred:?}");
        assert_eq!(model.features[0].mesh.parts.len(), parts);
        assert!(!model.complete);
    }
}
#[test]
fn issue_13091_refusals_are_explicit_and_negative_indices_never_alias() {
    let mut value = source(json!([[[-1, 1, 2, 3]]]), "MultiSurface");
    let model = parse(&value);
    assert!(!model.complete);
    assert!(model.features[0].mesh.indices.is_empty());
    assert_eq!(model.diagnostics[0].code, "surface_refused");
    value["CityObjects"]["building"]["geometry"][0]["type"] = json!("GeometryInstance");
    value["geometry-templates"] = json!({});
    value["extensions"] = json!({"+test":{}});
    let model = parse(&value);
    for code in [
        "unsupported_templates",
        "unsupported_extensions",
        "unsupported_geometry",
    ] {
        assert!(model.diagnostics.iter().any(|d| d.code == code));
    }
    assert!(!model.complete);
}
/// Overture outlines rely on this: a refused surface never moves the ones that are kept.
#[test]
fn origin_is_the_first_accepted_surface_and_zero_without_one() {
    // The first surface is a line along y = 0; the second is the square from (2, 2) to (4, 4).
    let mut value = source(json!([[[0, 1, 8]], [[4, 5, 6, 7]]]), "MultiSurface");
    value["vertices"]
        .as_array_mut()
        .unwrap()
        .push(json!([20, 0, 0]));
    let model = parse(&value);
    let feature = &model.features[0];
    assert_eq!(model.diagnostics.len(), 1);
    assert_eq!(model.diagnostics[0].code, "surface_refused");
    assert_eq!(feature.origin, [2.0, 2.0, 0.0]);
    let placed: Vec<[f64; 2]> = feature
        .mesh
        .positions
        .chunks_exact(3)
        .map(|p| {
            [
                feature.origin[0] + f64::from(p[0]),
                feature.origin[1] + f64::from(p[1]),
            ]
        })
        .collect();
    assert_eq!(placed, [[2.0, 2.0], [2.0, 4.0], [4.0, 4.0], [4.0, 2.0]]);

    value["CityObjects"]["building"]["geometry"][0]["boundaries"] = json!([[[0, 1, 8]]]);
    let model = parse(&value);
    assert!(model.features[0].mesh.positions.is_empty());
    assert_eq!(model.features[0].origin, [0.0; 3]);
}
#[test]
fn issue_13091_allocation_and_expansion_budgets_reject() {
    let value = source(json!([[[0, 1, 2, 3]]]), "MultiSurface");
    let bytes = serde_json::to_vec(&value).unwrap();
    for field in 0..10 {
        let mut o = ParseOptions::default();
        match field {
            0 => o.limits.max_bytes = 1,
            1 => o.limits.max_nesting = 2,
            2 => o.limits.max_values = 2,
            3 => o.limits.max_vertices = 2,
            4 => o.limits.max_objects = 0,
            5 => o.limits.max_references = 2,
            6 => o.limits.max_surfaces = 0,
            7 => o.limits.max_polygon_vertices = 2,
            8 => o.limits.max_output_vertices = 2,
            _ => o.limits.max_output_indices = 2,
        }
        assert!(
            matches!(
                parse_cityjson(&bytes, &o),
                Err(ifc_lite_city_model::CityError::Limit(_))
            ),
            "budget {field}"
        );
    }
}
#[test]
fn issue_13091_ordinary_json_versions_and_malformed_semantics_reject() {
    assert!(parse_cityjson(br#"{"type":"SomethingElse"}"#, &ParseOptions::default()).is_err());
    let mut v = source(json!([[[0, 1, 2, 3]]]), "MultiSurface");
    v["version"] = json!("1.0");
    assert!(parse_cityjson(&serde_json::to_vec(&v).unwrap(), &ParseOptions::default()).is_err());
    v["version"] = json!("1.1");
    v["CityObjects"]["building"]["geometry"][0]["semantics"] = json!({"values":[5],"surfaces":[]});
    assert!(parse_cityjson(&serde_json::to_vec(&v).unwrap(), &ParseOptions::default()).is_err());
}

#[test]
fn issue_13091_pinned_cjio_delft_source_world_coordinates() {
    // Research source: cityjson/cjio commit 35728539127f71b1d5ae458169ff84050e5e20ad,
    // tests/data/delft_1b.json, SHA256
    // 801108bbd09fa0e62bceeaeaf3cf15c379041ae11489828190584914841e0cda.
    // Redistribution rights are unreviewed, so supply the local research copy.
    let Ok(path) = std::env::var("CITYJSON_DELFT_FIXTURE") else {
        eprintln!("SKIP real CityJSON source: set CITYJSON_DELFT_FIXTURE to the pinned cjio delft_1b.json (research-only; not in pnpm fixtures)");
        return;
    };
    let bytes = std::fs::read(path).unwrap();
    let source: Value = serde_json::from_slice(&bytes).unwrap();
    let model = parse_cityjson(&bytes, &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features.len(), 1);
    let feature = &model.features[0];
    assert_eq!(feature.id, "b1105d28c-00ba-11e6-b420-2bdcc4ab5d7f");
    let source_geometry = &source["CityObjects"][&feature.id]["geometry"][0];
    let shells = source_geometry["boundaries"].as_array().unwrap();
    let surfaces: Vec<_> = shells.iter().flat_map(|s| s.as_array().unwrap()).collect();
    assert_eq!(
        feature.mesh.parts.len(),
        surfaces.len(),
        "every source surface survives"
    );
    for (part, surface) in feature.mesh.parts.iter().zip(surfaces) {
        let ring = surface[0].as_array().unwrap();
        let mut expected = Vec::new();
        for index in ring {
            let raw = &source["vertices"][index.as_u64().unwrap() as usize];
            expected.push(std::array::from_fn::<_, 3, _>(|k| {
                raw[k].as_f64().unwrap() * source["transform"]["scale"][k].as_f64().unwrap()
                    + source["transform"]["translate"][k].as_f64().unwrap()
            }));
        }
        for &index in &feature.mesh.indices[part.first_index..part.first_index + part.index_count] {
            let i = index as usize * 3;
            let actual = std::array::from_fn::<_, 3, _>(|k| {
                feature.origin[k] + feature.mesh.positions[i + k] as f64
            });
            assert!(
                expected
                    .iter()
                    .any(|p| (0..3).all(|k| (p[k] - actual[k]).abs() < 0.00001)),
                "triangle vertex must match an independently transformed source ring vertex"
            );
        }
    }
}

#[test]
fn issue_13091_repeated_semantic_attributes_cannot_expand_without_budget() {
    let mut v = source(
        json!([[[0, 1, 2, 3]], [[0, 1, 2, 3]], [[0, 1, 2, 3]]]),
        "MultiSurface",
    );
    v["CityObjects"]["building"]["geometry"][0]["semantics"] =
        json!({"surfaces":[{"type":"RoofSurface","large":"x".repeat(200)}],"values":[0,0,0]});
    let mut options = ParseOptions::default();
    options.limits.max_output_metadata_bytes = 600;
    assert!(matches!(
        parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options),
        Err(ifc_lite_city_model::CityError::Limit(_))
    ));
}

#[test]
fn issue_13862_f32_quantization_collapse_marks_surface_incomplete() {
    let mut v = source(json!([[[0, 1, 2, 3]], [[4, 5, 6]]]), "MultiSurface");
    v["vertices"] = json!([
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.0, 1.0, 0.0],
        [1_000_000.0, 0.0, 0.0],
        [1_000_000.01, 0.0, 0.0],
        [1_000_000.0, 1.0, 0.0]
    ]);
    let model = parse(&v);
    assert!(
        !model.complete,
        "f32-collapsed triangle must never claim complete coverage"
    );
    assert!(
        model
            .diagnostics
            .iter()
            .any(|d| d.message.contains("f32 coordinate quantization")),
        "expected f32 collapse diagnostic, got {:?}",
        model.diagnostics
    );
}

/// #14197: the pinned Delft building has slivers whose area changes by more
/// than 0.01 % when its vertices move by micrometres. This is that shape without
/// the research file: a 2 mm strip 30 m from the feature origin.
#[test]
fn slivers_survive_sub_millimetre_f32_rounding() {
    let mut v = source(json!([[[0, 1, 2, 3]], [[4, 5, 6, 7]]]), "MultiSurface");
    v["vertices"] = json!([
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.0, 1.0, 0.0],
        [30.1, 0.0, 0.0],
        [30.102, 0.0, 0.0],
        [30.102, 5.0, 0.0],
        [30.1, 5.0, 0.0]
    ]);
    let rounded = f64::from(30.102f32) - f64::from(30.1f32);
    assert!(
        (rounded - 0.002).abs() > 0.002 * 1e-4,
        "the strip must change area noticeably, or this proves nothing"
    );
    let model = parse(&v);
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features[0].mesh.parts.len(), 2);
}

/// The sideways limit is relative to each surface, so it holds for degrees too:
/// 1e-4 degrees is 11 m, and f32 moves it by a few percent at longitude 100.
#[test]
fn small_surfaces_in_degrees_far_from_the_feature_origin_are_refused() {
    let mut v = source(json!([[[0, 1, 2]], [[3, 4, 5]]]), "MultiSurface");
    v["vertices"] = json!([
        [0.0, 0.0, 0.0],
        [0.0001, 0.0, 0.0],
        [0.0, 0.0001, 0.0],
        [100.000003, 0.0, 0.0],
        [100.000103, 0.0, 0.0],
        [100.000003, 0.0001, 0.0]
    ]);
    let model = parse(&v);
    assert!(!model.complete);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
}

/// #14197: heights are metres even where the plan is in degrees. Rounding a
/// height must not be judged against a plan size, nor the other way round.
#[test]
fn plan_degrees_and_metre_heights_are_judged_separately() {
    for k in 0..40 {
        let z = 1.37 + 1.713 * f64::from(k);
        let mut v = source(json!([[[0, 1, 2]], [[3, 4, 5]]]), "MultiSurface");
        v["vertices"] = json!([
            [8.5, 47.3, 0.0],
            [8.50001, 47.3, 0.0],
            [8.5, 47.30001, 0.0],
            [8.50002, 47.30002, z],
            [8.50003, 47.30002, z],
            [8.50002, 47.30003, z]
        ]);
        let model = parse(&v);
        assert!(model.complete, "z {z}: {:?}", model.diagnostics);
    }
    // A raised corner does not excuse a 0.3 m sideways shift.
    let mut v = source(json!([[[0, 1, 2]], [[3, 4, 5]]]), "MultiSurface");
    v["vertices"] = json!([
        [0.0, 0.0, 0.0],
        [0.0001, 0.0, 0.0],
        [0.0, 0.0001, 0.0],
        [100.000003, 0.0, 0.0],
        [100.000103, 0.0, 0.0],
        [100.000003, 0.0001, 1.0]
    ]);
    assert!(!parse(&v).complete);
}

/// #14197: far from the origin a narrow hole or slit can close although every
/// triangle around it stays large.
#[test]
fn surfaces_whose_hole_or_slit_would_close_in_f32_are_refused() {
    let far = |x0: f64, slit: bool| {
        let boundaries = if slit {
            json!([[[0, 1, 2]], [[3, 4, 5, 8, 9, 6]]])
        } else {
            json!([[[0, 1, 2]], [[3, 4, 5, 6], [7, 8, 9, 10]]])
        };
        let mut v = source(boundaries, "MultiSurface");
        v["vertices"] = if slit {
            json!([
                [0, 0, 0], [1, 0, 0], [0, 1, 0],
                [x0, 0.0, 0.0], [x0 + 10.0, 0.0, 0.0], [x0 + 10.0, 10.0, 0.0],
                [x0, 10.0, 0.0], [0, 0, 0],
                [x0 + 5.01, 10.0, 0.0], [x0 + 5.0, 1.0, 0.0]
            ])
        } else {
            json!([
                [0, 0, 0], [1, 0, 0], [0, 1, 0],
                [x0, 0.0, 0.0], [x0 + 10.0, 0.0, 0.0], [x0 + 10.0, 10.0, 0.0], [x0, 10.0, 0.0],
                [x0 + 4.99, 5.0, 0.0], [x0 + 5.0, 9.0, 0.0], [x0 + 5.01, 5.0, 0.0], [x0 + 5.0, 1.0, 0.0]
            ])
        };
        parse(&v)
    };
    assert!(far(100.0, false).complete, "{:?}", far(100.0, false).diagnostics);
    let hole = far(1_000_000.0, false);
    assert!(!hole.complete);
    assert_eq!(hole.features[0].mesh.parts.len(), 1);
    assert!(far(100.0, true).complete, "{:?}", far(100.0, true).diagnostics);
}

/// #14197: a refused surface is not in the result, so it must not use up the
/// limits of the surfaces that are.
#[test]
fn refused_surfaces_leave_the_output_limits_alone() {
    let mut v = source(json!([[[0, 1, 2]], [[3, 4, 5]], [[0, 1, 2]]]), "MultiSurface");
    v["vertices"] = json!([
        [0, 0, 0], [1, 0, 0], [0, 1, 0],
        [16777216, 0, 0], [16777217, 0, 0], [16777216, 1, 0]
    ]);
    v["CityObjects"]["building"]["geometry"][0]["semantics"] = json!({
        "surfaces":[{"type":"RoofSurface"},{"type":"WallSurface","large":"x".repeat(5000)}],
        "values":[0,1,0]
    });
    let mut options = ParseOptions::default();
    options.limits.max_output_vertices = 6;
    options.limits.max_output_indices = 6;
    options.limits.max_output_metadata_bytes = 2000;
    let model = parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options).unwrap();
    assert!(!model.complete);
    assert_eq!(model.features[0].mesh.parts.len(), 2);
    assert_eq!(model.diagnostics.len(), 1);
    // The index itself is still checked, whether or not the surface survives.
    v["CityObjects"]["building"]["geometry"][0]["semantics"]["values"] = json!([0, 7, 0]);
    assert!(parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options).is_err());
}

/// #14197: every refusal copies the object id into its diagnostic.
#[test]
fn diagnostics_count_towards_the_metadata_limit() {
    let mut v = source(json!(vec![json!([[0, 0, 0]]); 100]), "MultiSurface");
    let building = v["CityObjects"]["building"].take();
    v["CityObjects"] = json!({ "b".repeat(1000): building });
    let mut options = ParseOptions::default();
    let bytes = serde_json::to_vec(&v).unwrap();
    assert_eq!(parse_cityjson(&bytes, &options).unwrap().diagnostics.len(), 100);
    options.limits.max_output_metadata_bytes = 50_000;
    assert!(matches!(
        parse_cityjson(&bytes, &options),
        Err(ifc_lite_city_model::CityError::Limit(_))
    ));
}

/// #14048: a caller can look up each object with a problem, however many there are.
#[test]
fn every_problem_is_listed_with_its_object() {
    let mut v = source(json!([[[0, 0, 0]]]), "MultiSurface");
    let building = v["CityObjects"]["building"].take();
    let objects = (0..1234).map(|i| (format!("b{i:04}"), building.clone()));
    v["CityObjects"] = Value::Object(objects.collect());
    let model = parse(&v);
    let found: Vec<_> = model
        .diagnostics
        .iter()
        .map(|d| (d.code.as_str(), d.object_id.clone().unwrap()))
        .collect();
    let wanted: Vec<_> = (0..1234)
        .map(|i| ("surface_refused", format!("b{i:04}")))
        .collect();
    assert_eq!(found, wanted);
}

/// #14197: every surface repeats its LoD, so a long one multiplies.
#[test]
fn part_names_and_lods_count_towards_the_metadata_limit() {
    let mut v = source(json!(vec![json!([[0, 1, 2, 3]]); 100]), "MultiSurface");
    let mut options = ParseOptions::default();
    options.limits.max_output_metadata_bytes = 50_000;
    assert!(parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options).is_ok());
    v["CityObjects"]["building"]["geometry"][0]["lod"] = json!("2".repeat(1000));
    assert!(matches!(
        parse_cityjson(&serde_json::to_vec(&v).unwrap(), &options),
        Err(ifc_lite_city_model::CityError::Limit(_))
    ));
}

/// #14197: one null may stand for all surfaces of a shell or solid.
#[test]
fn a_null_stands_for_every_surface_below_it() {
    let mut v = source(json!([[[[0, 1, 2, 3]], [[0, 1, 2, 3]]]]), "Solid");
    for values in [json!(null), json!([null]), json!([[null, null]])] {
        v["CityObjects"]["building"]["geometry"][0]["semantics"] = json!({"values": values, "surfaces": []});
        let model = parse(&v);
        assert!(model.features[0].mesh.parts.iter().all(|p| p.semantic.is_none()));
        assert_eq!(model.features[0].mesh.parts.len(), 2);
    }
    // Semantics that miss a required member are malformed, not absent.
    for semantics in [json!({}), json!("oops"), json!(null), json!({"surfaces": []}), json!({"values": null}), json!({"surfaces": 1, "values": null})] {
        for version in ["1.1", "2.0"] {
            v["version"] = json!(version);
            v["CityObjects"]["building"]["geometry"][0]["semantics"] = semantics.clone();
            let refused = parse_cityjson(&serde_json::to_vec(&v).unwrap(), &ParseOptions::default()).is_err();
            assert!(refused, "{version} {semantics}");
        }
    }
}
