// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{buildings, check};
use serde_json::{json, Value};

fn node(x: f64, y: f64) -> Value {
    json!({ "lat": y / 111_319.490_793_273_58, "lon": x / 111_319.490_793_273_58 })
}

fn ring(x: f64, y: f64, width: f64, depth: f64) -> Vec<Value> {
    vec![
        node(x, y),
        node(x + width, y),
        node(x + width, y + depth),
        node(x, y + depth),
        node(x, y),
    ]
}

fn way(id: u32, tags: Value, geometry: Vec<Value>) -> Value {
    json!({ "type": "way", "id": id, "tags": tags, "geometry": geometry })
}

fn input(elements: Vec<Value>) -> Value {
    json!({
        "osm": { "elements": elements },
        "latitude": 0, "longitude": 0,
        "east": [1, 0, 0], "north": [0, 0, -1], "origin": [100, 10, 200],
        "radius": 100, "excluded": [], "overrides": {}, "footprints": [],
        "ground": { "size": 3, "step": 10, "heights": [0,1,2, 10,11,12, 20,21,22] }
    })
}

fn triangles(row: &Value) -> Vec<f64> {
    row["triangles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n.as_f64().unwrap())
        .collect()
}

#[test]
fn applies_override_and_interpolated_terrain_in_viewer_coordinates() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes","name":"East Hall","height":"20 ft"}),
        ring(0., 0., 10., 10.),
    )]);
    scene["overrides"]["way/1"] = json!(12);
    let rows = buildings(&scene).unwrap();
    let row = &rows[0];
    assert_eq!(row["name"], "East Hall");
    assert_eq!(row["height"], 12.0);
    assert_eq!(row["estimated"], false);
    let mesh = triangles(row);
    assert_eq!(mesh.len(), 90);
    for vertex in mesh.chunks_exact(3) {
        assert!((100.0 - 1e-7..=110.0 + 1e-7).contains(&vertex[0]));
        assert!((190.0 - 1e-7..=200.0 + 1e-7).contains(&vertex[2]));
        assert!((vertex[1] - 26.5).abs() < 1e-7 || (vertex[1] - 38.5).abs() < 1e-7);
    }
}

#[test]
fn stitches_reversed_members_and_leaves_the_courtyard_open() {
    let outer = ring(-10., -10., 20., 20.);
    let hole = ring(-5., -5., 10., 10.);
    let relation = json!({
        "type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","building:levels":"2"},
        "members":[
            {"type":"way","ref":1,"role":"outer","geometry":outer[..3]},
            {"type":"way","ref":2,"role":"outer","geometry":[outer[0],outer[3],outer[2]]},
            {"type":"way","ref":3,"role":"inner","geometry":hole}
        ]
    });
    let rows = buildings(&input(vec![
        way(1, json!({"building":"yes"}), outer),
        relation,
    ]))
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["key"], "relation/42");
    assert_eq!(rows[0]["height"], 6.0);
    assert_eq!(rows[0]["estimated"], true);
    let mesh = triangles(&rows[0]);
    let roof_area: f64 = mesh
        .chunks_exact(9)
        .map(|t| ((t[3] - t[0]) * (t[8] - t[2]) - (t[6] - t[0]) * (t[5] - t[2])) * -0.5)
        .sum();
    assert!((roof_area - 300.0).abs() < 1e-5);
}

#[test]
fn retains_excluded_and_duplicate_rows_without_meshes() {
    let mut scene = input(vec![
        way(1, json!({"building":"yes"}), ring(0., 0., 4., 4.)),
        way(2, json!({"building":"yes"}), ring(10., 0., 4., 4.)),
        way(3, json!({"building":"yes"}), ring(200., 0., 4., 4.)),
    ]);
    scene["footprintBases"] = json!([0, 0]);
    scene["footprintTops"] = json!([40, 40]);
    scene["footprints"] = json!([[99, 201, 105, 201, 105, 195], [99, 201, 105, 195, 99, 195]]);
    scene["excluded"] = json!(["way/2"]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["duplicate"], true);
    assert_eq!(rows[1]["duplicate"], false);
    assert!(triangles(&rows[0]).is_empty());
    assert!(triangles(&rows[1]).is_empty());
}

#[test]
fn emits_gable_ridge_and_preserves_minimum_height_for_parts() {
    let scene = input(vec![
        way(1, json!({"building":"yes"}), ring(-8., -8., 16., 16.)),
        way(
            2,
            json!({"building:part":"yes","height":"10","min_height":"4","roof:shape":"gabled",
            "roof:height":"3","roof:direction":"0"}),
            ring(-6., -4., 12., 8.),
        ),
    ]);
    let rows = buildings(&scene).unwrap();
    // This part covers less than half of the building footprint.
    assert!(!triangles(&rows[0]).is_empty());
    let mesh = triangles(&rows[1]);
    for y in [25.0, 28.0, 31.0] {
        assert!(mesh
            .chunks_exact(3)
            .any(|vertex| (vertex[1] - y).abs() < 1e-7));
    }
    assert!(mesh
        .chunks_exact(3)
        .any(|v| (v[1] - 31.0).abs() < 1e-7 && (v[2] - 200.0).abs() < 1e-7));
}

#[test]
fn rejects_invalid_grid_and_unclosed_ways_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes"}),
        ring(0., 0., 1., 1.)[..4].to_vec(),
    )]);
    assert!(buildings(&scene).unwrap_err().contains("way/1"));
    scene["ground"]["heights"] = json!([0]);
    assert!(buildings(&scene).unwrap_err().contains("ground grid"));
}

#[test]
fn duplicate_coverage_uses_union_area_instead_of_samples() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes"}),
        ring(0., 0., 10., 10.),
    )]);
    let central = json!([101, 199, 109, 199, 109, 191, 101, 191]);
    // #13850: both copies cover the same central 64% of the roof.
    scene["footprintBases"] = json!([0, 0]);
    scene["footprintTops"] = json!([40, 40]);
    scene["footprints"] = json!([central.clone(), central]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["duplicate"], false);
    assert_eq!(triangles(&rows[0]).len(), 90);
}

#[test]
fn preserves_a_tagged_building_in_a_relation_courtyard() {
    let hole = ring(2., 2., 4., 4.);
    let relation = json!({
        "type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[
            {"type":"way","ref":1,"role":"outer","geometry":ring(0., 0., 10., 10.)},
            {"type":"way","ref":2,"role":"inner"}
        ]
    });
    // #13850: the same way cuts a hole and supplies a separate building.
    let rows = buildings(&input(vec![
        relation,
        way(2, json!({"building":"yes"}), hole),
    ]))
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[1]["key"], "way/2");
    assert_eq!(triangles(&rows[1]).len(), 90);
    let roof_area: f64 = triangles(&rows[0])
        .chunks_exact(9)
        .map(|t| ((t[3] - t[0]) * (t[8] - t[2]) - (t[6] - t[0]) * (t[5] - t[2])) * -0.5)
        .sum();
    assert!((roof_area - 84.0).abs() < 1e-5);
}

#[test]
fn emits_only_uncovered_multipolygon_outers() {
    let mut scene = input(vec![json!({
        "type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[
            {"type":"way","ref":1,"role":"outer","geometry":ring(0., 0., 10., 10.)},
            {"type":"way","ref":2,"role":"outer","geometry":ring(20., 0., 10., 10.)}
        ]
    })]);
    // #13850: only the first outer is covered by IFC geometry.
    scene["footprintBases"] = json!([0]);
    scene["footprintTops"] = json!([40]);
    scene["footprints"] = json!([[99, 201, 111, 201, 111, 189, 99, 189]]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["duplicate"], false);
    let mesh = triangles(&rows[0]);
    assert_eq!(mesh.len(), 90);
    assert!(mesh.chunks_exact(3).all(|p| p[0] >= 120.0 - 1e-7));

    scene["footprintBases"] = json!([0, 0]);
    scene["footprintTops"] = json!([40, 40]);
    scene["footprints"]
        .as_array_mut()
        .unwrap()
        .push(json!([119, 201, 131, 201, 131, 189, 119, 189]));
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["duplicate"], true);
    assert!(triangles(&rows[0]).is_empty());
}

#[test]
fn relation_outer_can_also_be_a_separate_part() {
    // #13850
    let relation = json!({
        "type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]
    });
    let rows = buildings(&input(vec![
        relation,
        way(
            1,
            json!({"building:part":"yes","height":"10"}),
            ring(0., 0., 10., 10.),
        ),
    ]))
    .unwrap();
    assert!(triangles(&rows[0]).is_empty());
    assert_eq!(rows[1]["key"], "way/1");
    assert_eq!(rows[1]["height"], 10.0);
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn suppresses_only_the_outer_with_a_part() {
    // #13850
    let relation = json!({"type":"relation","id":40,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)},
                   {"type":"way","ref":2,"role":"outer","geometry":ring(20.,0.,30.,10.)}]});
    let rows = buildings(&input(vec![
        relation,
        way(3, json!({"building:part":"yes"}), ring(0., 0., 10., 10.)),
    ]))
    .unwrap();
    let mesh = triangles(&rows[0]);
    assert!(!mesh.is_empty() && mesh.chunks_exact(3).all(|v| v[0] > 115.));
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn landuse_does_not_consume_independent_buildings_13850() {
    let relation = json!({"type":"relation","id":22,"tags":{"type":"multipolygon","landuse":"commercial"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let rows = buildings(&input(vec![
        relation,
        way(
            1,
            json!({"building":"yes","height":"8"}),
            ring(0., 0., 4., 4.),
        ),
        way(
            2,
            json!({"building":"yes","height":"20"}),
            ring(10., 0., 4., 4.),
        ),
    ]))
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["height"], 8.);
    assert_eq!(rows[1]["height"], 20.);
}

#[test]
fn elevated_part_survives_plan_overlap_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building:part":"yes","min_height":"10","height":"20"}),
        ring(0., 0., 4., 4.),
    )]);
    scene["footprintBases"] = json!([0]);
    scene["footprintTops"] = json!([40]);
    scene["footprints"] = json!([[99, 201, 105, 201, 105, 195, 99, 195]]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["duplicate"], false);
    assert!(!triangles(&rows[0]).is_empty());
}

#[test]
fn small_parts_and_zero_levels_13850() {
    let rows = buildings(&input(vec![
        way(
            1,
            json!({"building":"yes","building:levels":"0","roof:height":"3"}),
            ring(0., 0., 100., 100.),
        ),
        way(2, json!({"building:part":"yes"}), ring(0., 0., 10., 10.)),
    ]))
    .unwrap();
    assert_eq!(rows[0]["height"], 3.);
    assert!(!triangles(&rows[0]).is_empty());
}

#[test]
fn missing_courtyard_is_an_error_13850() {
    let relation = json!({"type":"relation","id":40,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)},
                   {"type":"way","ref":2,"role":"inner"}]});
    assert!(buildings(&input(vec![relation]))
        .unwrap_err()
        .contains("courtyard"));
}

#[test]
fn multipolygon_radius_and_missing_outers_13850() {
    let mut relation = json!({"type":"relation","id":40,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)},
                   {"type":"way","ref":2,"role":"outer","geometry":ring(2000.,0.,10.,10.)}]});
    let rows = buildings(&input(vec![relation.clone()])).unwrap();
    let mesh = triangles(&rows[0]);
    assert_eq!(mesh.len(), 90);
    assert!(mesh.chunks_exact(3).all(|p| p[0] < 111.));
    relation["members"][1]
        .as_object_mut()
        .unwrap()
        .remove("geometry");
    assert!(buildings(&input(vec![relation]))
        .unwrap_err()
        .contains("outer"));
}

#[test]
fn ground_uses_terrain_diagonal_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes"}),
        ring(0., 0., 10., 10.),
    )]);
    scene["ground"]["heights"] = json!([0, 0, 0, 0, 100, 0, 0, 0, 0]);
    let rows = buildings(&scene).unwrap();
    let bottom = triangles(&rows[0])
        .chunks_exact(3)
        .map(|p| p[1])
        .fold(f64::INFINITY, f64::min);
    assert!((bottom - 60.).abs() < 1e-6);
    let ground: super::Ground = serde_json::from_value(scene["ground"].clone()).unwrap();
    for point in [[2., 7.], [7., 2.], [-7., -2.], [-2., -7.]] {
        assert!((ground.sample(point) - 30.).abs() < 1e-6);
    }
}

#[test]
fn incomplete_or_elevated_parts_retain_parent_13850() {
    for (width, minimum) in [(8.5, 0.), (10., 10.)] {
        let rows = buildings(&input(vec![
            way(
                1,
                json!({"building":"yes","height":"10"}),
                ring(0., 0., 10., 10.),
            ),
            way(
                2,
                json!({"building:part":"yes","height":"20","min_height":minimum.to_string()}),
                ring(0., 0., width, 10.),
            ),
        ]))
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert!(!triangles(&rows[0]).is_empty() && !triangles(&rows[1]).is_empty());
    }
}

#[test]
fn elevated_outline_and_estimated_part_13850() {
    let mut scene = input(vec![
        way(
            1,
            json!({"building":"yes","min_height":"10","height":"20"}),
            ring(0., 0., 10., 10.),
        ),
        way(
            2,
            json!({"building:part":"yes","height":"5"}),
            ring(0., 0., 10., 10.),
        ),
        way(
            3,
            json!({"building:part":"yes","min_height":"10","building:levels":"1"}),
            ring(-10., -10., 5., 5.),
        ),
    ]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    let rows = buildings(&scene).unwrap();
    assert!(!triangles(&rows[0]).is_empty());
    let vertices = triangles(&rows[2]);
    let ys: Vec<_> = vertices.chunks_exact(3).map(|v| v[1]).collect();
    assert!(ys.contains(&20.) && ys.contains(&23.));
}

#[test]
fn radius_must_reach_courtyard_wall_13850() {
    let relation = json!({"type":"relation","id":40,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(-100.,-100.,200.,200.)},
                   {"type":"way","ref":2,"role":"inner","geometry":ring(-50.,-50.,100.,100.)}]});
    let mut scene = input(vec![relation]);
    scene["radius"] = json!(10);
    assert_eq!(buildings(&scene).unwrap(), json!([]));
    scene["radius"] = json!(51);
    assert!(!triangles(&buildings(&scene).unwrap()[0]).is_empty());
}

#[test]
fn underground_only_part_does_not_hide_parent_13850() {
    let rows = buildings(&input(vec![
        way(1, json!({"building":"yes"}), ring(0., 0., 10., 10.)),
        way(
            2,
            json!({"building:part":"yes","building:levels":"0"}),
            ring(0., 0., 10., 10.),
        ),
        way(
            3,
            json!({"building":"yes","building:levels":"0"}),
            ring(20., 0., 10., 10.),
        ),
    ]))
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert!(!triangles(&rows[0]).is_empty());
}

#[test]
fn part_outer_is_consumed_only_for_the_same_vertical_span_13850() {
    let relation = json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building:part":"yes","min_height":"10","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(
        1,
        json!({"building:part":"yes","height":"10"}),
        ring(0., 0., 10., 10.),
    );
    let mut scene = input(vec![relation, outer]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    for (i, base) in [(0, 20.), (1, 10.)] {
        let mesh = triangles(&rows[i]);
        assert!(mesh.chunks_exact(3).any(|v| v[1] == base));
        assert!(mesh.chunks_exact(3).any(|v| v[1] == base + 10.));
    }
    scene["osm"]["elements"][1]["tags"] =
        json!({"building:part":"yes","min_height":"10","height":"20"});
    assert_eq!(buildings(&scene).unwrap().as_array().unwrap().len(), 1);
}

#[test]
fn node_references_require_resolved_geometry_13850() {
    let scene = input(vec![
        json!({"type":"way","id":19,"tags":{"building":"yes"},"nodes":[1,2,3,1]}),
    ]);
    assert!(buildings(&scene).unwrap_err().contains("way/19"));
}

#[test]
fn explicit_zero_height_never_defaults_to_three_storeys_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes","height":"0"}),
        ring(0., 0., 10., 10.),
    )]);
    assert_eq!(buildings(&scene).unwrap(), json!([]));
    scene["overrides"]["way/1"] = json!(4);
    assert_eq!(buildings(&scene).unwrap()[0]["height"], 4.);
}

#[test]
fn distinct_roof_shapes_survive_equal_spans_13850() {
    let scene = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building:part":"yes","height":"10"},
            "members":[{"type":"way","ref":1,"role":"outer"}]}),
        way(
            1,
            json!({"building:part":"yes","height":"10","roof:shape":"gabled"}),
            ring(0., 0., 10., 10.),
        ),
    ]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert!(triangles(&rows[1]).len() > triangles(&rows[0]).len());
}

#[test]
fn short_ifc_roof_cannot_hide_taller_osm_building_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes","height":"20"}),
        ring(0., 0., 4., 4.),
    )]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    scene["footprints"] = json!([[99, 201, 105, 201, 105, 195, 99, 195]]);
    scene["footprintBases"] = json!([0]);
    scene["footprintTops"] = json!([13]);
    assert!(!triangles(&buildings(&scene).unwrap()[0]).is_empty());
    scene["footprintTops"] = json!([30]);
    assert!(triangles(&buildings(&scene).unwrap()[0]).is_empty());
}

#[test]
fn requires_one_elevation_per_ifc_footprint_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes"}),
        ring(0., 0., 5., 5.),
    )]);
    scene["footprints"] = json!([[99, 201, 106, 201, 106, 194, 99, 194]]);
    assert!(buildings(&scene).unwrap_err().contains("elevations"));
    scene["footprintBases"] = json!([0]);
    scene["footprintTops"] = json!([50]);
    assert_eq!(buildings(&scene).unwrap()[0]["duplicate"], true);
}

#[test]
fn building_relation_requires_an_outer_13850() {
    let relation = json!({"type":"relation","id":5,"tags":{"building":"yes"}});
    assert!(buildings(&input(vec![relation]))
        .unwrap_err()
        .contains("outer"));
}

#[test]
fn ancillary_node_is_not_a_missing_way_13850() {
    let relation = json!({"type":"relation","id":5,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)},
                   {"type":"node","ref":2,"role":""}]});
    assert!(!triangles(&buildings(&input(vec![relation])).unwrap()[0]).is_empty());
}

#[test]
fn building_basis_must_be_horizontal_13850() {
    for axis in ["east", "north"] {
        let mut scene = input(vec![way(
            1,
            json!({"building":"yes","height":"10"}),
            ring(0., 0., 10., 10.),
        )]);
        scene[axis][1] = json!(1);
        assert!(buildings(&scene).unwrap_err().contains("basis"));
    }
}

#[test]
fn separated_ifc_volume_does_not_hide_ground_building_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes","height":"20"}),
        ring(0., 0., 5., 5.),
    )]);
    scene["origin"] = json!([0, 0, 0]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    scene["footprints"] = json!([[-1, 1, 6, 1, 6, -6, -1, -6]]);
    scene["footprintTops"] = json!([30]);
    scene["footprintBases"] = json!([25]);
    assert!(!triangles(&buildings(&scene).unwrap()[0]).is_empty());
    scene["footprintBases"] = json!([0]);
    assert_eq!(buildings(&scene).unwrap()[0]["duplicate"], true);
}

#[test]
fn solid_part_is_distinct_from_courtyard_relation_13850() {
    let relation = json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building:part":"yes","height":"10"},
        "members":[{"type":"way","ref":1,"role":"outer"},
                   {"type":"way","ref":2,"role":"inner","geometry":ring(2.,2.,4.,4.)}]});
    let outer = way(
        1,
        json!({"building:part":"yes","height":"10"}),
        ring(0., 0., 10., 10.),
    );
    let rows = buildings(&input(vec![relation, outer])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn building_group_preserves_member_ways_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outline"},
                   {"type":"way","ref":2,"role":"part"}]});
    let outline = way(1, json!({"building":"yes"}), ring(0., 0., 10., 10.));
    let part = way(
        2,
        json!({"building:part":"yes","height":"14"}),
        ring(1., 1., 5., 5.),
    );
    let rows = buildings(&input(vec![group, outline, part])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["key"], "way/1");
    assert_eq!(rows[1]["height"], 14.);
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn courtyard_touching_outer_vertex_order_13850() {
    let mut hole = [node(10., 5.), node(6., 3.), node(6., 7.)];
    for _ in 0..3 {
        let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
            "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)},
                       {"type":"way","ref":2,"role":"inner","geometry":[hole[0],hole[1],hole[2],hole[0]]}]});
        let rows = buildings(&input(vec![relation])).unwrap();
        let area: f64 = triangles(&rows[0])
            .chunks_exact(9)
            .map(|t| ((t[3] - t[0]) * (t[8] - t[2]) - (t[6] - t[0]) * (t[5] - t[2])) * -0.5)
            .sum();
        assert!((area - 92.).abs() < 1e-5, "{area}");
        hole.rotate_left(1);
    }
}

#[test]
fn inline_building_group_members_are_meshed_once_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outline","geometry":ring(0.,0.,10.,10.)},
                   {"type":"way","ref":2,"role":"part","geometry":ring(1.,1.,5.,5.)}]});
    let rows = buildings(&input(vec![group])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert!(rows
        .as_array()
        .unwrap()
        .iter()
        .all(|row| !triangles(row).is_empty()));
}

#[test]
fn group_assigns_part_role_to_multipolygon_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building"},
        "members":[{"type":"relation","ref":1,"role":"part"}]});
    let part = json!({"type":"relation","id":1,"tags":{"type":"multipolygon","height":"15"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({}), ring(0., 0., 10., 10.));
    let rows = buildings(&input(vec![group.clone(), part, outer])).unwrap();
    assert_eq!(rows[0]["key"], "relation/1");
    assert_eq!(rows[0]["height"], 15.);
    assert!(!triangles(&rows[0]).is_empty());
    assert!(buildings(&input(vec![group])).is_err());
}

#[test]
fn multipolygon_inherits_outer_height_unless_overridden_13850() {
    let mut relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    for expected in [20., 14.] {
        let outer = way(1, json!({"building":"yes","height":"20"}), ring(0., 0., 10., 10.));
        let rows = buildings(&input(vec![relation.clone(), outer])).unwrap();
        // The explicit 14 m relation keeps its own height. The 20 m
        // outer is only redundant when the relation covers its entire span.
        assert_eq!(rows.as_array().unwrap().len(), if expected == 20. { 1 } else { 2 });
        assert_eq!(rows[0]["height"], expected);
        assert_eq!(rows[0]["estimated"], false);
        relation["tags"]["height"] = json!("14");
    }
}

#[test]
fn multipolygon_preserves_estimated_outer_levels_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"building":"yes","building:levels":"10"}), ring(0., 0., 10., 10.));
    let rows = buildings(&input(vec![relation, outer])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["height"], 30.);
    assert_eq!(rows[0]["estimated"], true);
}

#[test]
fn stacked_ordinary_outer_is_a_separate_volume_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"building":"yes","min_height":"20","height":"30"}), ring(0., 0., 10., 10.));
    let rows = buildings(&input(vec![relation, outer])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[1]["key"], "way/1");
    assert_eq!(rows[1]["height"], 30.);
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn overlapping_storeys_keep_the_upper_volume_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let upper = way(1, json!({"building":"yes","min_height":"15","height":"30"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation, upper])).unwrap();
    assert_eq!(rows[1]["height"], 30.);
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn metadata_allows_split_old_style_outer_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","wikidata":"Q123"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let path = ring(0.,0.,10.,10.);
    let rows = buildings(&input(vec![relation,
        way(1,json!({"building":"yes"}),path[..3].to_vec()),
        way(2,json!({}),path[2..].to_vec())])).unwrap();
    assert_eq!(rows[0]["key"], "relation/42");
    assert!(!triangles(&rows[0]).is_empty());
}

#[test]
fn elevated_outer_transfers_its_base_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"building":"yes","height":"20","min_height":"10"}), ring(0.,0.,10.,10.));
    let mut scene = input(vec![relation,outer]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    for explicit in [false, true] {
        if explicit {
            scene["osm"]["elements"][0]["tags"]["height"] = json!("20");
        }
        let rows = buildings(&scene).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        let mesh = triangles(&rows[0]);
        assert_eq!(mesh.into_iter().skip(1).step_by(3).fold(f64::INFINITY, f64::min), 20.);
    }
}

#[test]
fn inline_outline_inherits_group_height_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outline","geometry":ring(0.,0.,10.,10.)}]});
    let rows = buildings(&input(vec![group])).unwrap();
    assert_eq!(rows[0]["height"],20.);
}

#[test]
fn contiguous_ifc_storeys_cover_the_same_plan_13850() {
    let mut scene = input(vec![way(1, json!({"building":"yes","height":"20"}), ring(0.,0.,5.,5.))]);
    scene["origin"] = json!([0,0,0]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    scene["footprints"] = json!([[-1,1,6,1,6,-6,-1,-6],[-1,1,6,1,6,-6,-1,-6]]);
    scene["footprintTops"] = json!([20,10]);
    scene["footprintBases"] = json!([10,0]);
    assert_eq!(buildings(&scene).unwrap()[0]["duplicate"], true);
    scene["footprintBases"] = json!([11,0]);
    assert_eq!(buildings(&scene).unwrap()[0]["duplicate"], false);
    scene["footprintBases"] = json!([10,0]);
    scene["footprints"][0] = json!([-1,1,2,1,2,-6,-1,-6]);
    assert_eq!(buildings(&scene).unwrap()[0]["duplicate"], false);
}

#[test]
fn taller_outer_from_same_base_keeps_its_top_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"building":"yes","height":"30"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation,outer])).unwrap();
    assert_eq!(rows[0]["height"],20.);
    assert_eq!(rows[1]["height"],30.);
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn unclassified_outer_supplies_dimensions_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"height":"20"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation,outer])).unwrap();
    assert_eq!(rows[0]["height"], 20.);
    assert_eq!(rows[0]["estimated"], false);
}

#[test]
fn incomplete_old_style_building_fails_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let outer = way(1, json!({"building":"yes"}), ring(0.,0.,10.,10.)[..3].to_vec());
    assert!(buildings(&input(vec![relation,outer])).unwrap_err().contains("outer"));
}

#[test]
fn ordinary_outer_preserves_gable_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"building":"yes","type":"multipolygon","height":"20","roof:shape":"flat"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"building":"yes","roof:shape":"gabled","height":"20"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation.clone(), outer.clone()])).unwrap();
    let gable = triangles(&rows[1]);
    assert!(gable.len() > triangles(&rows[0]).len());
    let mut implicit = relation;
    implicit["tags"].as_object_mut().unwrap().remove("roof:shape");
    let rows = buildings(&input(vec![implicit, outer])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(triangles(&rows[0]), gable);
}

#[test]
fn old_style_height_keeps_courtyard_13850() {
    // Building metadata must not hide the outer way’s classification.
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","height":"20","building:colour":"red"},
        "members":[{"type":"way","ref":1,"role":"outer"},
                   {"type":"way","ref":2,"role":"inner","geometry":ring(2.,2.,6.,6.)}]});
    let outer = way(1, json!({"building":"yes"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation,outer])).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["key"], "relation/42");
    assert_eq!(rows[0]["height"], 20.);
    let projected: f64 = triangles(&rows[0]).chunks_exact(9)
        .map(|t| ((t[3]-t[0])*(t[8]-t[2])-(t[6]-t[0])*(t[5]-t[2])).abs()*0.5).sum();
    assert!((projected-64.).abs() < 1e-5);
}

#[test]
fn base_only_outer_inherits_relation_top_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let outer = way(1, json!({"min_height":"10"}), ring(0.,0.,10.,10.));
    let mut scene = input(vec![relation,outer]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let rows = buildings(&scene).unwrap();
    let ys = triangles(&rows[0]).into_iter().skip(1).step_by(3);
    assert_eq!(ys.fold(f64::INFINITY, f64::min), 20.);
    assert_eq!(rows[0]["height"], 20.);
}

#[test]
fn relation_stub_does_not_mask_building_13850() {
    let stub = json!({"type":"relation","id":42});
    let relation = json!({"type":"relation","id":42,"tags":{"building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)}]});
    let rows = buildings(&input(vec![stub,relation])).unwrap();
    assert_eq!(rows[0]["height"], 20.);
}

// #13850
#[test]
fn split_old_style_outers_keep_both_roofs() {
    let mut elements = Vec::new();
    let mut members = Vec::new();
    for (id, x) in [(1, 0.), (3, 20.)] {
        let path = ring(x, 0., 10., 10.);
        for (i, half) in [(id, &path[..3]), (id + 1, &path[2..])] {
            members.push(json!({"type":"way","ref":i,"role":"outer"}));
            elements.push(way(i, json!({"building":"yes"}), half.to_vec()));
        }
    }
    elements.push(json!({"type":"relation","id":42,"tags":{"type":"multipolygon"},"members":members}));
    let rows = buildings(&input(elements)).unwrap();
    assert_eq!(rows[0]["key"], "relation/42");
    let mesh = triangles(&rows[0]);
    assert!(mesh.chunks_exact(3).any(|p| p[0] < 105.));
    assert!(mesh.chunks_exact(3).any(|p| p[0] > 125.));
}

#[test]
fn solid_lower_building_spans_upper_courtyard_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"},
                   {"type":"way","ref":2,"role":"inner","geometry":ring(2.,2.,6.,6.)}]});
    let outer = way(1, json!({"building":"yes","height":"10"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation, outer])).unwrap();
    assert_eq!(rows[1]["height"], 10.);
    let projected: f64 = triangles(&rows[1]).chunks_exact(9)
        .map(|t| ((t[3]-t[0])*(t[8]-t[2])-(t[6]-t[0])*(t[5]-t[2])).abs()*0.5).sum();
    assert!((projected-100.).abs() < 1e-5);
}

#[test]
fn group_prefers_complete_members_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building"},
        "members":[{"type":"relation","ref":1,"role":"part"},{"type":"way","ref":2,"role":"part"}]});
    let part = json!({"type":"relation","id":1,"tags":{"type":"multipolygon","height":"15"},
        "members":[{"type":"way","ref":3,"role":"outer","geometry":ring(0.,0.,5.,5.)}]});
    let other = way(2, json!({"height":"12"}), ring(10.,0.,5.,5.));
    for first in [true, false] {
        let mut elements = vec![json!({"type":"relation","id":1}), json!({"type":"way","id":2}), part.clone(), other.clone()];
        if !first { elements.reverse(); }
        elements.push(group.clone());
        let rows = buildings(&input(elements)).unwrap();
        assert_eq!(rows[0]["height"], 15.);
        assert_eq!(rows[1]["height"], 12.);
    }
}

#[test]
fn rotated_gable_follows_long_side_13850() {
    let path = vec![node(-4.,-6.),node(6.,4.),node(4.,6.),node(-6.,-4.),node(-4.,-6.)];
    let house = way(1, json!({"building":"yes","height":"10","roof:height":"2","roof:shape":"gabled"}), path);
    let mesh = triangles(&buildings(&input(vec![house])).unwrap()[0]);
    for x in [-5., 5.] {
        assert!(mesh.chunks_exact(3).any(|v| (v[1]-31.).abs()<1e-6 &&
            (v[0]-100.-x).abs()<1e-6 && (v[2]-200.+x).abs()<1e-6));
    }
}

#[test]
fn complete_way_survives_trailing_stub_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let full = way(1, json!({"height":"20"}), ring(0.,0.,10.,10.));
    let rows = buildings(&input(vec![relation, full, json!({"type":"way","id":1})])).unwrap();
    assert_eq!(rows[0]["height"], 20.);
}

#[test]
fn distinct_outer_heights_survive_in_either_order_13850() {
    for (a,b) in [(1,2),(2,1)] {
        let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon"},
            "members":[{"type":"way","ref":a,"role":"outer"},{"type":"way","ref":b,"role":"outer"}]});
        let rows = buildings(&input(vec![relation,
            way(1, json!({"building":"yes","height":"20"}), ring(0.,0.,10.,10.)),
            way(2, json!({"building":"yes","height":"8"}), ring(20.,0.,10.,10.))])).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        for row in rows.as_array().unwrap() {
            assert_eq!(row["height"], if row["key"] == "way/1" { 20. } else { 8. });
        }
    }
}

#[test]
fn unclassified_outer_dimensions_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let rows = buildings(&input(vec![relation,
        way(1, json!({"height":"20"}), ring(0.,0.,10.,10.)),
        way(2, json!({"height":"8"}), ring(20.,0.,10.,10.))])).unwrap();
    let mut heights: Vec<_> = rows.as_array().unwrap().iter().map(|r| r["height"].as_f64().unwrap()).collect();
    heights.sort_by(f64::total_cmp);
    assert_eq!(heights, [8.,20.]);
}

#[test]
fn complementary_records_13850() {
    let geometry = way(1, json!({}), ring(0.,0.,10.,10.));
    let tags = json!({"type":"way","id":1,"tags":{"building":"yes","height":"17"}});
    for records in [vec![geometry.clone(), tags.clone()], vec![tags, geometry]] {
        let rows = buildings(&input(records)).unwrap();
        assert_eq!(rows[0]["height"], 17.);
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn compass_roof_direction_13850() {
    let mesh = |direction: &str| {
        let rows = buildings(&input(vec![way(1, json!({"building":"yes","height":"10",
            "roof:shape":"skillion","roof:height":"3","roof:direction":direction}),ring(0.,0.,20.,10.))])).unwrap();
        triangles(&rows[0])
    };
    assert_ne!(mesh("90"), mesh("0"));
    assert_eq!(mesh("E"), mesh("90"));
    assert_eq!(mesh("SSW"), mesh("202.5"));
}

#[test]
fn split_outer_parts_keep_relation_roof_and_role_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon",
        "building:part":"yes","roof:shape":"gabled","roof:height":"2"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let mut scene = input(vec![relation,
        way(1, json!({"height":"20"}), ring(0.,0.,10.,10.)),
        way(2, json!({"height":"8"}), ring(20.,0.,10.,10.)),
        way(3, json!({"building":"yes"}), ring(0.,0.,10.,10.))]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 3);
    for row in rows.as_array().unwrap() {
        let mesh = triangles(row);
        if row["key"] == "way/3" {
            assert!(mesh.is_empty());
        } else {
            let eaves = 10. + row["height"].as_f64().unwrap() - 2.;
            assert!(mesh.chunks_exact(3).any(|p| (p[1] - eaves).abs() < 1e-7));
        }
    }

    // Excluding the parent must also stop its parts suppressing the outline.
    scene["excluded"] = json!(["relation/42"]);
    let excluded = buildings(&scene).unwrap();
    assert_eq!(excluded.as_array().unwrap().len(), 3);
    for row in excluded.as_array().unwrap() {
        assert_eq!(triangles(row).is_empty(), row["key"] != "way/3");
    }
}

#[test]
fn partial_ifc_coverage_keeps_extension_13850() {
    let mut scene = input(vec![way(1, json!({"building":"yes"}), ring(0.,0.,10.,10.))]);
    scene["footprintBases"] = json!([0]);
    scene["footprintTops"] = json!([40]);
    scene["footprints"] = json!([[100,200,109,200,109,190,100,190]]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["duplicate"], false);
    assert!(triangles(&rows[0]).chunks_exact(3).any(|p| p[0] > 109.9));
}

#[test]
fn group_stub_does_not_mask_members_13850() {
    let stub = json!({"type":"relation","id":42,"tags":{"type":"building"}});
    let mut group = stub.clone();
    group["members"] = json!([{"type":"way","ref":1,"role":"part","geometry":ring(0.,0.,10.,10.)}]);
    for records in [vec![stub.clone(),group.clone()], vec![group,stub]] {
        let rows = buildings(&input(records)).unwrap();
        assert_eq!(rows.as_array().unwrap().len(),1);
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn prefer_closed_way_over_incomplete_copy_13850() {
    let full = way(1, json!({"building":"yes"}), ring(0.,0.,10.,10.));
    let mut open = full.clone();
    open["geometry"].as_array_mut().unwrap().pop();
    for records in [vec![open.clone(),full.clone()], vec![full,open]] {
        let rows = buildings(&input(records)).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn group_settings_follow_outline_and_part_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building"},
        "members":[{"type":"way","ref":1,"role":"outline","geometry":ring(0.,0.,10.,10.)},
                   {"type":"way","ref":2,"role":"part","geometry":ring(2.,2.,4.,4.)}]});
    let mut scene = input(vec![group]);
    scene["overrides"] = json!({"relation/42":20,"way/2":15});
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["height"], 20.);
    assert_eq!(rows[1]["height"], 15.);
    scene["excluded"] = json!(["relation/42"]);
    let excluded = buildings(&scene).unwrap();
    assert_eq!(excluded.as_array().unwrap().len(), 2);
    assert!(excluded.as_array().unwrap().iter().all(|row| triangles(row).is_empty()));
}

#[test]
fn repeated_relation_keeps_inline_outer_13850() {
    let stub = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"}]});
    let mut complete = stub.clone();
    complete["members"][0]["geometry"] = json!(ring(0.,0.,10.,10.));
    for records in [vec![stub.clone(),complete.clone()],vec![complete,stub]] {
        let rows = buildings(&input(records)).unwrap();
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn split_way_levels_override_parent_metres_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon",
        "building":"yes","min_height":"10"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let mut scene = input(vec![relation,
        way(1,json!({"height":"20","building:min_level":"5"}),ring(0.,0.,10.,10.)),
        way(2,json!({"height":"30"}),ring(20.,0.,10.,10.))]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let rows = buildings(&scene).unwrap();
    let row = rows.as_array().unwrap().iter().find(|r| r["key"]=="way/1").unwrap();
    assert_eq!(triangles(row).chunks_exact(3).map(|p| p[1]).fold(f64::INFINITY,f64::min),25.);
}

#[test]
fn repeated_relation_unions_references_and_inline_rings_13850() {
    let inline = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)}]});
    let refs = json!({"type":"relation","id":42,"members":[{"type":"way","ref":1,"role":"outer"},
        {"type":"way","ref":2,"role":"inner"}]});
    for mut records in [vec![inline.clone(),refs.clone()],vec![refs,inline]] {
        records.push(way(2,json!({}),ring(2.,2.,6.,6.)));
        let rows = buildings(&input(records)).unwrap();
        let area: f64 = triangles(&rows[0]).chunks_exact(9)
            .map(|t| ((t[3]-t[0])*(t[8]-t[2])-(t[6]-t[0])*(t[5]-t[2])).abs()*0.5).sum();
        assert!((area-64.).abs()<1e-5);
    }
}

#[test]
fn outer_override_controls_the_returned_mesh_13850() {
    let mut scene = input(vec![json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]}),
        way(1,json!({"building":"yes"}),ring(0.,0.,10.,10.))]);
    scene["overrides"]["way/1"] = json!(10);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(),1);
    assert_eq!(rows[0]["height"],10.);
    assert_eq!(triangles(&rows[0]).chunks_exact(3).map(|v|v[1]).fold(f64::NEG_INFINITY,f64::max),20.);
}

#[test]
fn negative_top_is_not_an_above_ground_estimate_13850() {
    let scene = input(vec![way(1,json!({"building:part":"yes","height":"-3","min_height":"-6"}),
        ring(0.,0.,10.,10.))]);
    assert_eq!(buildings(&scene).unwrap(),json!([]));
}

#[test]
fn complete_way_beats_longer_null_path_13850() {
    let full = way(1, json!({"building":"yes"}), ring(0., 0., 10., 10.));
    let mut broken = full.clone();
    broken["geometry"]
        .as_array_mut()
        .unwrap()
        .insert(2, Value::Null);
    for records in [vec![broken.clone(), full.clone()], vec![full, broken]] {
        let rows = buildings(&input(records)).unwrap();
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn outer_base_only_dimensions_keep_separate_meshes_13850() {
    let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let mut scene = input(vec![
        relation,
        way(1, json!({"min_height":"10"}), ring(0., 0., 10., 10.)),
        way(2, json!({"min_height":"20"}), ring(20., 0., 10., 10.)),
    ]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    for (key, base) in [("way/1", 10.), ("way/2", 20.)] {
        let row = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["key"] == key)
            .unwrap();
        let bottom = triangles(row)
            .chunks_exact(3)
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min);
        assert_eq!(bottom, 10. + base);
        assert_eq!(row["height"], base + 9.);
    }
}

#[test]
fn closed_inline_member_wins_and_respects_override_13850() {
    let complete = json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer","geometry":ring(0.,0.,10.,10.)}]});
    let mut open = complete.clone();
    let path = open["members"][0]["geometry"].as_array_mut().unwrap();
    path.pop();
    path.extend([node(0., 5.), node(0., 2.)]);
    for records in [vec![complete.clone(), open.clone()], vec![open, complete]] {
        let mut scene = input(records);
        scene["ground"]["heights"] = json!(vec![0; 9]);
        assert_eq!(buildings(&scene).unwrap()[0]["height"], 20.);
        scene["overrides"]["way/1"] = json!(10);
        let rows = buildings(&scene).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["key"], "way/1");
        assert_eq!(
            triangles(&rows[0])
                .chunks_exact(3)
                .map(|p| p[1])
                .fold(f64::NEG_INFINITY, f64::max),
            20.
        );
    }
}

#[test]
fn ifc_coverage_must_reach_negative_base_13850() {
    let mut scene = input(vec![way(
        1,
        json!({"building":"yes","height":"20","min_height":"-5"}),
        ring(0., 0., 5., 5.),
    )]);
    scene["origin"] = json!([0, 0, 0]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    scene["footprints"] = json!([[-1, 1, 6, 1, 6, -6, -1, -6]]);
    scene["footprintTops"] = json!([20]);
    scene["footprintBases"] = json!([0]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["duplicate"], false);
    assert!(triangles(&rows[0]).chunks_exact(3).any(|p| p[1] == -5.));
    scene["footprintBases"] = json!([-5]);
    assert_eq!(buildings(&scene).unwrap()[0]["duplicate"], true);
}

#[test]
fn complete_ring_wins_across_inline_and_standalone_paths_13850() {
    let full = ring(0., 0., 10., 10.);
    let mut open = full.clone();
    open.pop();
    open.extend([node(0., 5.), node(0., 2.)]);
    for (inline, standalone) in [(&full, &open), (&open, &full)] {
        let group = json!({"type":"relation","id":42,"tags":{"type":"building","building":"yes"},
            "members":[{"type":"way","ref":1,"role":"outline","geometry":inline}]});
        let rows = buildings(&input(vec![group, way(1, json!({}), standalone.clone())])).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn incomplete_member_uses_complete_way_after_stitching_13850() {
    let full = ring(0., 0., 10., 10.);
    for length in [1, 3] {
        let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
            "members":[{"type":"way","ref":1,"role":"outer","geometry":full[..length]}]});
        let rows = buildings(&input(vec![relation, way(1, json!({}), full.clone())])).unwrap();
        assert_eq!(rows[0]["key"], "relation/42");
        assert!(!triangles(&rows[0]).is_empty());
    }
}

#[test]
fn independent_low_parts_preserve_elevated_multi_outer_relation_13850() {
    let relation = json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building":"yes","min_height":"10"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let part = json!({"building:part":"yes","height":"5"});
    let mut scene = input(vec![relation,
        way(1, part.clone(), ring(0., 0., 10., 10.)),
        way(2, part, ring(20., 0., 10., 10.))]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 3);
    assert_eq!(rows[0]["key"], "relation/42");
    let upper = triangles(&rows[0]);
    for x in [100., 120.] {
        assert!(upper.chunks_exact(3).any(|p| (p[0] - x).abs() < 1e-5 && p[1] > 20.));
    }
    for i in [1, 2] {
        assert_eq!(rows[i]["height"], 5.);
        assert!(!triangles(&rows[i]).is_empty());
    }
}

#[test]
fn ground_crossing_part_replaces_estimated_outline_13850() {
    let path = ring(0., 0., 10., 10.);
    let rows = buildings(&input(vec![
        way(1, json!({"building":"yes"}), path.clone()),
        way(2, json!({"building:part":"yes","min_height":"-3","height":"5"}), path),
    ])).unwrap();
    assert!(triangles(&rows[0]).is_empty());
    assert!(!triangles(&rows[1]).is_empty());
}

#[test]
fn stitched_part_inherits_common_gable_13850() {
    let path = ring(0., 0., 10., 10.);
    let tags = json!({"roof:shape":"gabled","roof:height":"2"});
    let mut scene = input(vec![
        json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building:part":"yes","height":"10"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, tags.clone(), path[..3].to_vec()),
        way(2, tags, path[2..].to_vec()),
    ]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    let rows = buildings(&scene).unwrap();
    let mesh = triangles(&rows[0]);
    for y in [18., 20.] {
        assert!(mesh.chunks_exact(3).any(|p| (p[1] - y).abs() < 1e-6));
    }
    for index in [1, 2] {
        let mut partial = scene.clone();
        partial["osm"]["elements"][index]["tags"] = json!({});
        let result = buildings(&partial).unwrap();
        assert_eq!(triangles(&result[0]), mesh);
    }
}

#[test]
fn matching_part_override_replaces_original_mesh_13850() {
    let mut scene = input(vec![json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building:part":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]}),
        way(1, json!({"building:part":"yes","height":"20"}), ring(0.,0.,10.,10.))]);
    scene["overrides"]["way/1"] = json!(10);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["height"], 10.);
    assert_eq!(triangles(&rows[0]).chunks_exact(3).map(|v|v[1]).fold(f64::NEG_INFINITY,f64::max), 20.);
}

#[test]
fn unmeasured_outer_keeps_estimate_13850() {
    for (a, b) in [(1, 2), (2, 1)] {
        let relation = json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
            "members":[{"type":"way","ref":a,"role":"outer"},{"type":"way","ref":b,"role":"outer"}]});
        let rows = buildings(&input(vec![relation,
            way(1, json!({"building":"yes","height":"20"}), ring(0.,0.,10.,10.)),
            way(2, json!({"building":"yes"}), ring(20.,0.,10.,10.))])).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        for row in rows.as_array().unwrap() {
            let estimated = triangles(row).chunks_exact(3).all(|p| p[0] > 115.);
            assert_eq!(row["estimated"], estimated);
            assert_eq!(row["height"], if estimated { 9. } else { 20. });
        }
    }
}

#[test]
fn complementary_segments_and_distinct_bases_13850() {
    let path = ring(0., 0., 10., 10.);
    let mut relation = json!({"type":"relation","id":42,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]});
    let mut scene = input(vec![relation.clone(),
        way(1, json!({"height":"20"}), path[..3].to_vec()),
        way(2, json!({"min_height":"10"}), path[2..].to_vec())]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let span = |row: &Value| triangles(row).chunks_exact(3)
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo,hi), p| (lo.min(p[1]),hi.max(p[1])));
    assert_eq!(span(&buildings(&scene).unwrap()[0]), (20.,30.));
    relation["tags"]["height"] = json!("25");
    let mut scene = input(vec![relation,
        way(1, json!({"min_height":"10"}), path),
        way(2, json!({"min_height":"15"}), ring(20.,0.,10.,10.))]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let rows = buildings(&scene).unwrap();
    let mut spans: Vec<_> = rows.as_array().unwrap().iter().map(span).collect();
    spans.sort_by(|a,b| a.0.total_cmp(&b.0));
    assert_eq!(spans, [(20.,35.), (25.,35.)]);
}

#[test]
fn excluded_outer_only_suppresses_its_own_footprint_13850() {
    let mut scene = input(vec![json!({"type":"relation","id":42,"tags":{"building":"yes","type":"multipolygon"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"building":"yes"}), ring(0.,0.,10.,10.)),
        way(2, json!({}), ring(20.,0.,10.,10.))]);
    scene["excluded"] = json!(["way/1"]);
    let rows = buildings(&scene).unwrap();
    let mesh: Vec<_> = rows.as_array().unwrap().iter().flat_map(triangles).collect();
    assert!(!mesh.is_empty());
    assert!(mesh.chunks_exact(3).all(|p| p[0] > 115.));
}

#[test]
fn upper_way_override_keeps_lower_relation_13850() {
    let mut scene = input(vec![
        json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
            "members":[{"type":"way","ref":1,"role":"outer"}]}),
        way(1, json!({"building":"yes","min_height":"25","height":"30"}), ring(0.,0.,10.,10.)),
    ]);
    scene["ground"]["heights"] = json!(vec![0; 9]);
    scene["overrides"]["way/1"] = json!(40);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    for (key, expected) in [("relation/42", (10., 30.)), ("way/1", (35., 50.))] {
        let row = rows.as_array().unwrap().iter().find(|r| r["key"] == key).unwrap();
        let span = triangles(row).chunks_exact(3).fold(
            (f64::INFINITY, f64::NEG_INFINITY),
            |(lo, hi), p| (lo.min(p[1]), hi.max(p[1])),
        );
        assert_eq!(span, expected);
    }
}

#[test]
fn equivalent_outer_levels_preserve_elevated_base_13850() {
    for (top, outer, expected) in [
        ("9", json!({"building":"yes","building:levels":"3","min_height":"3"}), 9.),
        ("11", json!({"building":"yes","building:levels":"3","building:min_level":"1","roof:shape":"gabled"}), 11.),
    ] {
        let mut scene = input(vec![
            json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":top},
                "members":[{"type":"way","ref":1,"role":"outer"}]}),
            way(1, outer, ring(0.,0.,10.,10.)),
        ]);
        scene["ground"]["heights"] = json!(vec![0; 9]);
        let rows = buildings(&scene).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["estimated"], false);
        let mesh = triangles(&rows[0]);
        let elevations = mesh.chunks_exact(3).map(|p| p[1] - 10.);
        assert_eq!(elevations.clone().fold(f64::INFINITY, f64::min), 3.);
        assert_eq!(elevations.fold(f64::NEG_INFINITY, f64::max), expected);
    }
}

#[test]
fn mixed_outer_roofs_have_no_extra_flat_mesh_13850() {
    let gable = way(1, json!({"building":"yes","height":"20","roof:shape":"gabled"}), ring(0.,0.,10.,10.));
    let flat = way(2, json!({"building":"yes","height":"20","roof:shape":"flat"}), ring(20.,0.,10.,10.));
    let expected = buildings(&input(vec![gable.clone(), flat.clone()])).unwrap();
    let mut scene = input(vec![json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}), gable, flat]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    for row in rows.as_array().unwrap() {
        let original = expected.as_array().unwrap().iter().find(|r| r["key"] == row["key"]).unwrap();
        assert_eq!(triangles(row), triangles(original));
    }
    scene["overrides"]["relation/42"] = json!(10);
    let edited = buildings(&scene).unwrap();
    assert_eq!(edited.as_array().unwrap().len(), 2);
    assert!(edited.as_array().unwrap().iter().all(|r| r["height"] == 10.));
}

#[test]
fn lowering_relation_does_not_restore_original_outer_13850() {
    let mut scene = input(vec![json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"}]}),
        way(1,json!({"building":"yes","height":"20"}),ring(0.,0.,10.,10.))]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    scene["overrides"]["relation/42"] = json!(10);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["key"], "relation/42");
    assert_eq!(triangles(&rows[0]).chunks_exact(3).map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max), 20.);
}

#[test]
fn separate_bases_do_not_replace_a_distinct_relation_top_13850() {
    let scene = input(vec![json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building":"yes","height":"20"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1,json!({"building":"yes","height":"30"}),ring(0.,0.,10.,10.)),
        way(2,json!({"building":"yes","min_height":"10"}),ring(20.,0.,10.,10.))]);
    let rows = buildings(&scene).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 3);
    for (key, top) in [("relation/42", 20.), ("way/1", 30.), ("way/2", 20.)] {
        assert!(rows.iter().any(|r| r["key"] == key && r["height"] == top));
    }
}

#[test]
fn raised_gable_keeps_relation_below_it_13850() {
    let mut scene = input(vec![json!({"type":"relation","id":42,
        "tags":{"type":"multipolygon","building":"yes","height":"20","min_height":"0"},
        "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1,json!({"building":"yes","height":"20","min_height":"10","roof:shape":"gabled"}),ring(0.,0.,10.,10.)),
        way(2,json!({}),ring(20.,0.,10.,10.))]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    for explicit in [true, false] {
        if !explicit {
            scene["osm"]["elements"][0]["tags"].as_object_mut().unwrap().remove("min_height");
        }
        let rows = buildings(&scene).unwrap();
        let rows = rows.as_array().unwrap();
        let relation = rows.iter().find(|r| r["key"] == "relation/42").unwrap();
        assert!(triangles(relation).chunks_exact(3).any(|p| p[0] < 115. && p[1] == 10.));
        assert!(rows.iter().any(|r| r["key"] == "way/1"));
    }
}

#[test]
fn outline_inherits_group_gable_and_rise_13850() {
    let group = json!({"type":"relation","id":42,"tags":{"type":"building",
        "building:levels":"2","roof:shape":"gabled","roof:height":"3"},
        "members":[{"type":"way","ref":1,"role":"outline","geometry":ring(0.,0.,10.,10.)}]});
    let mut scene = input(vec![group]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    let rows = buildings(&scene).unwrap();
    assert_eq!(rows[0]["height"], 9.);
    for y in [16., 19.] {
        assert!(triangles(&rows[0]).chunks_exact(3).any(|p| p[1] == y));
    }
}

#[test]
fn stitched_override_keeps_ring_roof_13850() {
    let path = ring(0.,0.,10.,10.);
    let mut scene = input(vec![
        json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"},{"type":"way","ref":3,"role":"outer"}]}),
        way(1,json!({"roof:shape":"gabled","roof:height":"2"}),path[..3].to_vec()),
        way(2,json!({}),path[2..].to_vec()),
        way(3,json!({"roof:shape":"flat"}),ring(20.,0.,10.,10.)),
    ]);
    scene["ground"]["heights"] = json!(vec![0;9]);
    scene["overrides"]["way/2"] = json!(15);
    let rows = buildings(&scene).unwrap();
    let row = rows.as_array().unwrap().iter().find(|r| r["key"] == "way/2").unwrap();
    for y in [23.,25.] {
        assert!(triangles(row).chunks_exact(3).any(|p| p[1] == y));
    }
}

#[test]
fn courtyard_keeps_independent_gabled_solid_13850() {
    let solid = way(1,json!({"building":"yes","height":"20","roof:shape":"gabled"}),ring(0.,0.,10.,10.));
    let expected = buildings(&input(vec![solid.clone()])).unwrap();
    let scene = input(vec![
        json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes","height":"20"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"},{"type":"way","ref":3,"role":"inner"}]}),
        solid, way(2,json!({"roof:shape":"flat"}),ring(20.,0.,10.,10.)),
        way(3,json!({}),ring(2.,2.,3.,3.)),
    ]);
    let rows = buildings(&scene).unwrap();
    let rows = rows.as_array().unwrap();
    assert!(rows.iter().any(|r| r["key"] == "way/1" && triangles(r) == triangles(&expected[0])));
    assert!(rows.iter().any(|r| r["key"] == "relation/42"));
}

#[test]
fn explicit_shape_inherits_missing_rise_13850() {
    for (kind, role, shape, rise) in [
        ("multipolygon", "outer", json!({"roof:shape":"gabled"}), json!({"roof:height":"4"})),
        ("building", "outline", json!({"roof:height":"4"}), json!({"roof:shape":"gabled"})),
    ] {
        let mut tags = shape;
        tags["type"] = json!(kind);
        tags["building"] = json!("yes");
        tags["height"] = json!("12");
        let mut scene = input(vec![
            json!({"type":"relation","id":42,"tags":tags,"members":[{"type":"way","ref":1,"role":role}]}),
            way(1,rise,ring(0.,0.,10.,10.)),
        ]);
        scene["ground"]["heights"] = json!(vec![0;9]);
        let rows = buildings(&scene).unwrap();
        for y in [18.,22.] {
            assert!(triangles(&rows[0]).chunks_exact(3).any(|p| p[1] == y), "{kind} {y}");
        }
    }
}

#[test]
fn unsupported_nested_courtyard_is_not_filled_13850() {
    let scene = input(vec![
        json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"relation","ref":2,"role":"inner"}]}),
        way(1,json!({}),ring(0.,0.,10.,10.)),
    ]);
    assert!(buildings(&scene).unwrap_err().contains("courtyard"));
}

#[test]
fn closed_outer_is_never_a_stitch_at_a_shared_vertex_13850() {
    let first = ring(0., 0., 10., 10.);
    let second = ring(10., 10., 8., 8.);
    for order in [[1, 2], [2, 1]] {
        let members = order.map(|id| json!({"type":"way","ref":id,"role":"outer"}));
        let mut scene = input(vec![
            json!({"type":"relation","id":42,"tags":{"type":"multipolygon","building":"yes"},
                "members":members}),
            way(1, json!({}), first.clone()),
            way(2, json!({}), second.clone()),
        ]);
        let expected = buildings(&scene).unwrap();
        let index = order.iter().position(|&id| id == 1).unwrap();
        scene["osm"]["elements"][0]["members"][index]["geometry"] = json!(&first[..3]);
        assert_eq!(buildings(&scene).unwrap(), expected);
    }
}

#[test]
fn separate_groups_keep_coincident_outline_13850() {
    let group = |id, role: &str| json!({"type":"relation","id":id,"tags":{"type":"building"},
        "members":[{"type":"way","ref":id,"role":role}]});
    let rows = buildings(&input(vec![
        way(1,json!({"height":"20"}),ring(0.,0.,10.,10.)),
        way(2,json!({"height":"5"}),ring(0.,0.,10.,10.)),
        group(1,"outline"), group(2,"part")
    ])).unwrap();
    assert!(rows.as_array().unwrap().iter().any(|r| r["height"] == 20. && !triangles(r).is_empty()));
}

#[test]
fn negative_minimum_level_13850() {
    let rows = buildings(&input(vec![way(1,json!({"building:part":"yes","building:min_level":"-1","height":"10"}),ring(0.,0.,10.,10.))])).unwrap();
    assert!(triangles(&rows[0]).chunks_exact(3).any(|v| (v[1]-23.5).abs()<1e-7));
}

#[test]
fn inline_outline_name_13850() {
    let rows = buildings(&input(vec![json!({"type":"relation","id":42,"tags":{"type":"building","name":"City Hall"},
        "members":[{"type":"way","ref":1,"role":"outline","geometry":ring(0.,0.,10.,10.)}]})])).unwrap();
    assert_eq!(rows[0]["name"], "City Hall");
}

#[test]
fn touching_split_outers_preserve_both_roofs_13850() {
    let a = ring(0., 0., 10., 10.);
    let mut b = ring(10., 10., 10., 10.);
    b.reverse();
    let paths = [&b[..3], &b[2..], &a[2..], &a[..3]];
    for order in [[0, 1, 2, 3], [2, 3, 0, 1], [1, 3, 2, 0]] {
        let members = order.map(|i: usize| json!({
            "type":"way", "ref":i+1, "role":"outer", "geometry":paths[i]
        }));
        let rows = buildings(&input(vec![json!({
            "type":"relation", "id":42, "tags":{"type":"multipolygon","building":"yes"},
            "members":members
        })])).unwrap();
        let area: f64 = triangles(&rows[0]).chunks_exact(9)
            .map(|t| ((t[3]-t[0])*(t[8]-t[2])-(t[6]-t[0])*(t[5]-t[2])).abs()*0.5).sum();
        assert!((area - 200.).abs() < 1e-5, "{order:?}: {area}");
    }
}

#[test]
fn courtyard_edges_cannot_bridge_a_concave_opening_13850() {
    let outer = [(0.,0.),(10.,0.),(10.,10.),(7.,10.),(7.,3.),(3.,3.),(3.,10.),(0.,10.),(0.,0.)];
    let scene = input(vec![
        json!({"type":"relation","id":42,"tags":{"building":"yes","type":"multipolygon"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"inner"}]}),
        way(1, json!({}), outer.map(|(x,y)| node(x,y)).to_vec()),
        way(2, json!({}), vec![node(1.,8.),node(9.,8.),node(5.,1.),node(1.,8.)]),
    ]);
    assert!(buildings(&scene).unwrap_err().contains("Courtyard outside"));
}

#[test]
fn large_ifc_and_part_scenes_cull_overlaps_via_spatial_bvh_13850() {
    let mut elements = vec![way(1, json!({"building":"yes"}), ring(0., 0., 10., 10.))];
    for idx in 2..=1_001 {
        let offset = 20.0 + idx as f64 * 6.0;
        elements.push(way(idx, json!({"building":"yes"}), ring(offset, 0., 4., 4.)));
    }
    let mut scene = input(elements);
    scene["radius"] = json!(10_000);
    // 50x50 tiled IFC grid covering [100..110, 190..200] -> 5,000 footprint triangles;
    // 2,002 OSM roof triangles x 5,000 IFC triangles > 10M naive comparisons.
    let mut footprints = Vec::new();
    let mut bases = Vec::new();
    let mut tops = Vec::new();
    for gx in 0..50 {
        for gz in 0..50 {
            let x0 = 100.0 + gx as f64 * 0.2;
            let x1 = x0 + 0.2;
            let z0 = 200.0 - gz as f64 * 0.2;
            let z1 = z0 - 0.2;
            footprints.push(json!([x0, z0, x1, z0, x1, z1, x0, z1]));
            bases.push(0.0);
            tops.push(100.0);
        }
    }
    scene["footprints"] = json!(footprints);
    scene["footprintBases"] = json!(bases);
    scene["footprintTops"] = json!(tops);
    let rows = buildings(&scene).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1_001);
    assert_eq!(arr[0]["duplicate"], true);
    assert!(arr[1..].iter().all(|row| row["duplicate"] == false));

    let mut part_elements = Vec::new();
    for i in 0..2_100u32 {
        let x = i as f64 * 12.0;
        part_elements.push(way(
            i + 1,
            json!({"building:part":"yes","height":"10"}),
            ring(x, 0., 4., 4.),
        ));
        let bx = if i % 2 == 0 { x } else { x + 5.0 };
        part_elements.push(way(
            i + 10_001,
            json!({"building":"yes","height":"10"}),
            ring(bx, 0., 4., 4.),
        ));
    }
    let mut part_scene = input(part_elements);
    part_scene["radius"] = json!(30_000);
    let part_rows = buildings(&part_scene).unwrap();
    let part_arr = part_rows.as_array().unwrap();
    assert_eq!(part_arr.len(), 4_200);
    for i in 0..2_100usize {
        let building_row = part_arr.iter().find(|r| r["key"] == format!("way/{}", i + 10_001)).unwrap();
        assert_eq!(triangles(building_row).is_empty(), i % 2 == 0);
    }
}

#[test]
fn skips_inverted_osm_heights_and_identifies_bad_override_13850() {
    let scene = input(vec![
        way(1, json!({"building":"yes","height":"12"}), ring(0., 0., 4., 4.)),
        way(2, json!({"building":"yes","height":"5","min_height":"8"}), ring(10., 0., 4., 4.)),
        way(3, json!({"building":"yes","height":"5","min_height":"5"}), ring(20., 0., 4., 4.)),
        way(4, json!({"building":"yes","building:levels":"1","building:min_level":"5000"}), ring(30., 0., 4., 4.)),
    ]);
    let rows = buildings(&scene).unwrap();
    let keys: Vec<_> = rows
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["key"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(keys, vec!["way/1", "way/4"]);
    assert!(!triangles(&rows[0]).is_empty());
    assert!(!triangles(&rows[1]).is_empty());

    for bad_override in [10.0, 8.0] {
        let mut override_scene = input(vec![way(
            42,
            json!({"building:part":"yes","min_height":"10","height":"20"}),
            ring(0., 0., 4., 4.),
        )]);
        override_scene["overrides"]["way/42"] = json!(bad_override);
        let err = buildings(&override_scene).unwrap_err();
        assert!(err.contains("way/42"), "{err}");
    }
}

#[test]
fn charges_comparison_budget_for_ordinary_osm_roofs_14157() {
    let ngon = |cx: f64, n: usize| {
        let mut pts: Vec<Value> = (0..n)
            .map(|i| {
                let angle = std::f64::consts::TAU * (i as f64) / (n as f64);
                node(cx + angle.cos() * 10.0, angle.sin() * 10.0)
            })
            .collect();
        pts.push(pts[0].clone());
        pts
    };
    let mut scene = input(vec![
        way(1, json!({"building":"yes","height":"10"}), ngon(0.0, 2000)),
        way(2, json!({"building":"yes","height":"10"}), ngon(30.0, 2000)),
        way(3, json!({"building":"yes","height":"10"}), ngon(60.0, 2000)),
    ]);
    scene["radius"] = json!(500);
    let err = buildings(&scene).unwrap_err();
    assert!(err.contains("budget"), "{err}");
}

#[test]
fn projects_antimeridian_buildings_continuously_14157() {
    let rect = vec![
        json!({"lat": 0.0, "lon": 179.999}),
        json!({"lat": 0.0, "lon": -179.999}),
        json!({"lat": 0.001, "lon": -179.999}),
        json!({"lat": 0.001, "lon": 179.999}),
        json!({"lat": 0.0, "lon": 179.999}),
    ];
    let split_relation = vec![
        json!({
            "type": "relation",
            "id": 99,
            "tags": {"type": "multipolygon", "building": "yes", "height": "12"},
            "members": [
                {"type": "way", "ref": 1, "role": "outer"},
                {"type": "way", "ref": 2, "role": "outer"}
            ]
        }),
        way(1, json!({}), rect[..3].to_vec()),
        way(2, json!({}), rect[2..].to_vec()),
    ];
    for elements in [vec![way(1, json!({"building":"yes","height":"12"}), rect)], split_relation] {
        // Viewed from Greenwich, the date-line rectangle must stay far away.
        let mut greenwich = input(elements.clone());
        greenwich["radius"] = json!(500);
        let rows = buildings(&greenwich).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 0);

        // Viewed from either side of the date line, it stays compact and local.
        for site_lon in [179.9995, -179.9995] {
            let mut local = input(elements.clone());
            local["longitude"] = json!(site_lon);
            local["radius"] = json!(500);
            let rows = buildings(&local).unwrap();
            let arr = rows.as_array().unwrap();
            assert_eq!(arr.len(), 1);
            let mesh = triangles(&arr[0]);
            assert!(!mesh.is_empty());
            assert!(mesh.chunks_exact(3).all(|p| {
                p.iter().all(|v| v.is_finite()) && (p[0] - 100.0).abs() < 300.0
            }));
        }
    }
}

#[test]
fn unclassified_member_does_not_overwrite_explicit_relation_top_14157() {
    let explicit = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"20"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"height":"30"}), ring(0., 0., 10., 10.)),
        way(2, json!({"building":"yes","min_height":"10"}), ring(20., 0., 10., 10.)),
    ]);
    let rows = buildings(&explicit).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 2, "{rows}");
    assert!(arr.iter().any(|r| r["key"] == "relation/42" && r["height"] == 20.0));
    assert!(arr.iter().any(|r| r["key"] == "way/2" && r["height"] == 20.0));
    assert!(arr.iter().all(|r| r["height"] != 30.0));

    // When the relation has no explicit top, an unclassified member height is still accepted.
    let implicit = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"height":"30"}), ring(0., 0., 10., 10.)),
        way(2, json!({"min_height":"10"}), ring(20., 0., 10., 10.)),
    ]);
    let rows = buildings(&implicit).unwrap();
    let arr = rows.as_array().unwrap();
    assert!(arr.iter().any(|r| r["key"] == "way/1" && r["height"] == 30.0), "{rows}");
}

#[test]
fn stitched_open_outer_member_does_not_fail_standalone_pass_14157() {
    let outer = ring(0., 0., 10., 10.);
    let scene = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"20"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"building":"yes","height":"30"}), outer[..3].to_vec()),
        way(2, json!({}), outer[2..].to_vec()),
    ]);
    let rows = buildings(&scene).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1, "{rows}");
    assert_eq!(arr[0]["key"], "relation/42");
    assert_eq!(arr[0]["height"], 20.0);
}

#[test]
fn invalid_geometry_copy_does_not_replace_valid_copy_14157() {
    let valid = ring(0., 0., 10., 10.);
    let mut bad = valid.clone();
    bad.insert(2, json!({ "lat": 91.0, "lon": 0.0 }));

    // (a) Duplicate standalone way: invalid 6-node copy must not displace valid 5-node ring.
    let dup_way = input(vec![
        way(1, json!({"building":"yes","height":"12"}), valid.clone()),
        way(1, json!({"building":"yes","height":"12"}), bad.clone()),
    ]);
    let rows = buildings(&dup_way).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1, "{rows}");
    assert_eq!(arr[0]["key"], "way/1");

    // (b) Duplicate relation member geometry: invalid 6-node copy must not displace valid copy.
    let dup_rel = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"12"},
            "members":[{"type":"way","ref":1,"role":"outer","geometry":valid}]}),
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"12"},
            "members":[{"type":"way","ref":1,"role":"outer","geometry":bad}]}),
    ]);
    let rows = buildings(&dup_rel).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1, "{rows}");
    assert_eq!(arr[0]["key"], "relation/42");

    // (c) Group member carrying invalid 6-node copy must not overwrite valid standalone way.
    let group_way = input(vec![
        way(1, json!({"building":"yes","height":"12"}), valid.clone()),
        json!({"type":"relation","id":99,
            "tags":{"type":"building","height":"12"},
            "members":[{"type":"way","ref":1,"role":"outline","geometry":bad}]}),
    ]);
    let rows = buildings(&group_way).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1, "{rows}");
    assert_eq!(arr[0]["key"], "way/1");

    // (d) Only invalid geometry present still fails explicitly.
    let only_bad = input(vec![way(1, json!({"building":"yes","height":"12"}), bad)]);
    assert!(buildings(&only_bad).is_err());
}

#[test]
fn unreadable_owner_base_falls_back_to_ring_base_14157() {
    let outer = ring(0., 0., 10., 10.);
    let make_scene = |owner_min: &str| {
        input(vec![
            json!({"type":"relation","id":42,
                "tags":{"type":"multipolygon","building":"yes","height":"20"},
                "members":[
                    {"type":"way","ref":2,"role":"outer"},
                    {"type":"way","ref":1,"role":"outer"},
                    {"type":"way","ref":3,"role":"outer"}
                ]}),
            way(1, json!({"height":"20","min_height":owner_min}), outer[..3].to_vec()),
            way(2, json!({"min_height":"5"}), outer[2..].to_vec()),
            way(3, json!({"min_height":"10"}), ring(20., 0., 10., 10.)),
        ])
    };
    let min_y = |rows: &Value| {
        let row = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["key"] == "way/1")
            .unwrap();
        triangles(row)
            .chunks_exact(3)
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min)
    };
    let actual = min_y(&buildings(&make_scene("unknown")).unwrap());
    let expected_five = min_y(&buildings(&make_scene("5")).unwrap());
    let zero = min_y(&buildings(&make_scene("0")).unwrap());
    assert!((actual - expected_five).abs() < 1e-6, "actual={actual} expected={expected_five}");
    assert!((actual - zero - 5.0).abs() < 1e-6, "actual={actual} zero={zero}");
}

#[test]
fn equal_base_elevations_do_not_split_relation_14157() {
    let equal = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"20"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"min_height":"3"}), ring(0., 0., 10., 10.)),
        way(2, json!({"building:min_level":"1"}), ring(20., 0., 10., 10.)),
    ]);
    let rows = buildings(&equal).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 1, "{rows}");
    assert_eq!(arr[0]["key"], "relation/42");

    // Shared relation with an unreadable explicit base inherits the agreed 3 m base.
    let unreadable_shared = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"20","min_height":"unknown"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"min_height":"3"}), ring(0., 0., 10., 10.)),
        way(2, json!({"building:min_level":"1"}), ring(20., 0., 10., 10.)),
    ]);
    let shared_rows = buildings(&unreadable_shared).unwrap();
    let shared_arr = shared_rows.as_array().unwrap();
    assert_eq!(shared_arr.len(), 1, "{shared_rows}");
    assert_eq!(shared_arr[0]["key"], "relation/42");
    let min_y_row = |row: &Value| {
        triangles(row)
            .chunks_exact(3)
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min)
    };
    assert!((min_y_row(&shared_arr[0]) - min_y_row(&arr[0])).abs() < 1e-6);

    // Missing base stays distinct from supplied min_height=0.
    let missing_vs_zero = input(vec![
        json!({"type":"relation","id":42,
            "tags":{"type":"multipolygon","building":"yes","height":"20"},
            "members":[{"type":"way","ref":1,"role":"outer"},{"type":"way","ref":2,"role":"outer"}]}),
        way(1, json!({"min_height":"0"}), ring(0., 0., 10., 10.)),
        way(2, json!({}), ring(20., 0., 10., 10.)),
    ]);
    let rows = buildings(&missing_vs_zero).unwrap();
    let arr = rows.as_array().unwrap();
    assert_eq!(arr.len(), 2, "{rows}");
}

/// #14190: what a saved study may contain is decided by the code that builds it.
#[test]
fn check_refuses_what_buildings_refuses() {
    let tags = || json!({"building": "yes", "height": "8"});
    let closed = ring(0., 0., 10., 10.);
    let cases = [
        (vec![], true),
        (vec![way(1, tags(), closed.clone())], true),
        (vec![way(1, tags(), closed[..2].to_vec())], false),
        (vec![way(1, json!({"building": "yes", "height": "8", "min_height": "9"}), closed)], true),
    ];
    for (elements, accepted) in cases {
        let input = input(elements);
        assert_eq!(buildings(&input).is_ok(), accepted);
        assert_eq!(check(&input), buildings(&input).map(|_| Value::Null));
    }
    // Comparing large outlines with the model's own roofs costs as much in both.
    let circle = |id, radius: f64| {
        let points = (0..=1_999).map(|i| {
            let (sin, cos) = (f64::from(i % 1_999) / 1_999.0 * std::f64::consts::TAU).sin_cos();
            node(radius * cos, radius * sin)
        });
        way(id, tags(), points.collect())
    };
    let mut crowded = input(vec![circle(1, 50.), circle(2, 30.)]);
    crowded["origin"] = json!([0, 10, 0]);
    crowded["ground"]["heights"] = json!([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert!(check(&crowded).is_ok() && buildings(&crowded).is_ok());
    crowded["footprints"] = json!([[-80., -80., 80., -80., 80., 80.], [-80., -80., 80., 80., -80., 80.]]);
    crowded["footprintBases"] = json!([10., 10.]);
    crowded["footprintTops"] = json!([20., 20.]);
    let refused = Err("Building comparison budget exceeded".to_owned());
    assert_eq!(check(&crowded), refused);
    assert!(buildings(&crowded) == refused);
}
