// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn face() -> Face {
    Face {
        key: "roof".to_owned(),
        id: 1,
        model: "ifc".to_owned(),
        guid: String::new(),
        name: String::new(),
        origin: [0.0, 0.0, 0.0],
        u: [1.0, 0.0, 0.0],
        v: [0.0, 0.0, 1.0],
        normal: [0.0, 1.0, 0.0],
        width: 1.0,
        height: 1.0,
        cell_size: 1.0,
        nx: 1,
        ny: 1,
        areas: vec![1.0],
        triangles: vec![],
    }
}

fn blocker(model: &str, y: f32, size: f32, copies: usize) -> Source {
    Source {
        id: 2,
        model: model.to_owned(),
        guid: String::new(),
        name: String::new(),
        receiver: false,
        triangles: [-size, y, -size, size * 2.0, y, -size, -size, y, size * 2.0].repeat(copies),
    }
}

fn schedule() -> Value {
    json!({
        "daylight": [
            {"direction":[0, 1, 0],"hours":2},
            {"direction":[0, -1, 0],"hours":3}
        ],
        "energy": [{
            "direction":[0, 1, 0],"hours":2,"dni":800,"dhi":100,
            "ghi":900,"temperature":20,"wind":1
        }]
    })
}

fn value(values: &Value, name: &str) -> f64 {
    values[0][name][0].as_f64().unwrap()
}

fn close(left: f64, right: f64) {
    assert!((left - right).abs() < 1e-12, "{left} != {right}");
}

#[test]
fn horizontal_unshaded_cell_matches_reference_module() {
    let values = calculate(&[], &[face()], &schedule(), &mut |_| {}).unwrap();
    close(value(&values, "hours"), 2.0);
    close(value(&values, "shadow"), 0.0);
    close(value(&values, "direct"), 1.6);
    close(value(&values, "diffuse"), 0.2);
    close(value(&values, "total"), 1.8);
    // 900 W/m², 20°C ambient, 1 m/s wind, two hours on the 430 W module.
    close(
        value(&values, "ac"),
        0.9 * 430.0 * (1.0 - 0.0035 * (900.0 / 31.84 - 5.0)) * 0.9 * 0.96 * 2.0 / 1000.0,
    );
}

#[test]
fn nearest_mesh_wins_across_bvh_nodes_and_sky_losses_reconcile() {
    let unshaded = calculate(&[], &[face()], &schedule(), &mut |_| {}).unwrap();
    let sources = [
        blocker("@terrain", 4.0, 100.0, 9),
        blocker("@osm", 1.0, 2.0, 1),
    ];
    let values = calculate(&sources, &[face()], &schedule(), &mut |_| {}).unwrap();
    close(value(&values, "hours"), 0.0);
    close(value(&values, "shadow"), 2.0);
    close(value(&values, "buildingShadow"), 2.0);
    close(value(&values, "terrainShadow"), 0.0);
    assert!(value(&values, "diffuse") < 0.2);
    assert!(value(&values, "buildingAcLoss") > 0.0);
    assert!(value(&values, "terrainAcLoss") > 0.0);
    close(
        value(&unshaded, "ac") - value(&values, "ac"),
        value(&values, "buildingAcLoss") + value(&values, "terrainAcLoss"),
    );
}

fn ridge() -> Source {
    let mut source = blocker("@terrain", 0., 1., 1);
    source.triangles = vec![-200., -1., -100., 200., -1., -100., 0., 201., -100.];
    source
}

#[test]
fn terrain_is_evaluated_per_receiver_13851() {
    let mut input = schedule();
    input["daylight"][0]["direction"] = json!([0, 1, -1.732]);
    input["energy"][0]["direction"] = json!([0, 1, -1.732]);
    for (height, shadow) in [(0., 2.), (200., 0.)] {
        let mut roof = face();
        roof.origin[1] = height;
        let result = calculate(&[ridge()], &[roof], &input, &mut |_| {}).unwrap();
        close(value(&result, "terrainShadow"), shadow);
        assert_eq!(value(&result, "terrainAcLoss") > 0., height == 0.);
    }
    input["horizon"] = json!([60]);
    assert!(calculate(
        &[blocker("@osm", 200., 500., 1)],
        &[face()],
        &input,
        &mut |_| {}
    )
    .is_err());
}

#[test]
fn partial_cell_is_sampled_on_its_geometry() {
    let mut face = face();
    face.areas = vec![0.03125, 0.0];
    face.width = 2.0;
    face.nx = 2;
    face.triangles = vec![0.0, 0.0, 0.25, 0.0, 0.0, 0.25];
    let ifc = blocker("ifc", 1.0, 0.25, 1);
    let mut progress = Vec::new();
    let values = calculate(
        &[ifc],
        &[face],
        &json!({
            "daylight":[{"direction":[0,1,0],"hours":1}]
        }),
        &mut |fraction| progress.push(fraction),
    )
    .unwrap();
    assert_eq!(values[0]["hours"], json!([0.0, 0.0]));
    assert_eq!(values[0]["ifcShadow"], json!([1.0, 0.0]));
    assert!(values[0].get("ac").is_none());
    assert_eq!(progress, [0.0, 0.5, 1.0]);
}

#[test]
fn direction_scale_does_not_change_energy_13851() {
    let mut input = schedule();
    input["energy"][0]["direction"] = json!([0, 2, 0]);
    let values = calculate(&[], &[face()], &input, &mut |_| {}).unwrap();
    close(value(&values, "direct"), 1.6);
    input["energy"][0]["direction"] = json!([0, 0, 0]);
    assert!(calculate(&[], &[face()], &input, &mut |_| {}).is_err());
}

#[test]
fn first_obstructing_ridge_competes_with_mesh_13851() {
    let mut input = schedule();
    input["daylight"][0]["direction"] = json!([0, 1, -1]);
    input["energy"][0]["direction"] = json!([0, 1, -1]);
    for (height, category) in [(200.0, "terrainShadow"), (50.0, "buildingShadow")] {
        let result = calculate(
            &[ridge(), blocker("@osm", height, 500.0, 1)],
            &[face()],
            &input,
            &mut |_| {},
        )
        .unwrap();
        close(value(&result, category), 2.0);
    }
}

#[test]
fn partial_rectangle_is_independent_of_diagonal_and_order_13851() {
    let mut roof = face();
    roof.areas = vec![0.5];
    for triangles in [
        vec![0., 0., 1., 0., 1., 0.5, 0., 0., 1., 0.5, 0., 0.5],
        vec![0., 0., 1., 0.5, 0., 0.5, 0., 0., 1., 0., 1., 0.5],
        vec![0., 0., 1., 0., 0., 0.5, 1., 0., 1., 0.5, 0., 0.5],
    ] {
        roof.triangles = triangles;
        assert_eq!(cell_points(&roof).unwrap(), vec![Some([0.5, 0.25])]);
    }
}

#[test]
fn downward_faces_never_receive_below_horizon_beams_13851() {
    let mut roof = face();
    roof.normal = [0., -1., 0.];
    let mut input = schedule();
    input["energy"][0]["direction"] = json!([0, -1, 0]);
    let result = calculate(&[], &[roof], &input, &mut |_| {}).unwrap();
    close(value(&result, "hours"), 0.);
    close(value(&result, "direct"), 0.);
}

#[test]
fn pinched_partial_cell_has_an_interior_sample_13851() {
    let mut roof = face();
    roof.areas = vec![0.5];
    roof.triangles = vec![0., 0., 1., 0., 0.5, 0.5, 0.5, 0.5, 0., 1., 1., 1.];
    let [x, y] = cell_points(&roof).unwrap()[0].unwrap();
    assert_eq!(x, 0.5);
    assert_ne!(y, 0.5);
}

#[test]
fn opaque_floor_blocks_ground_reflection_13851() {
    let mut roof = face();
    roof.normal = [1., 0., 0.];
    let mut input = schedule();
    input["energy"][0]["dhi"] = json!(0);
    input["energy"][0]["hours"] = json!(1);
    input["energy"][0]["dni"] = json!(900);
    let open = calculate(&[], std::slice::from_ref(&roof), &input, &mut |_| {}).unwrap();
    close(value(&open, "direct"), 0.);
    close(value(&open, "diffuse"), 0.); // Sky only. Ground receives half the view.
    close(value(&open, "total"), 0.09);
    let floor = blocker("model", -1., 10000., 1);
    let result = calculate(&[floor], &[roof], &input, &mut |_| {}).unwrap();
    close(value(&result, "total"), 0.);
    assert!(value(&result, "ifcAcLoss") > 0.);
}

#[test]
fn disjoint_tips_and_invalid_areas_13851() {
    let mut roof = face();
    roof.areas = vec![0.25];
    roof.triangles = vec![0., 0., 0.5, 0., 0.25, 0.5, 0.75, 0.5, 0.5, 1., 1., 1.];
    assert_eq!(cell_points(&roof).unwrap(), vec![Some([0.25, 0.25])]);
    for area in [f64::NAN, f64::INFINITY, -0.1] {
        roof.areas[0] = area;
        assert!(cell_points(&roof).is_err());
    }
}

#[test]
fn horizontal_point_contact_samples_inside_a_patch_13851() {
    let mut roof = face();
    roof.areas = vec![0.5];
    roof.triangles = vec![0., 0., 0., 1., 0.5, 0.5, 1., 0., 1., 1., 0.5, 0.5];
    assert_eq!(cell_points(&roof).unwrap(), vec![Some([0.25, 0.5])]);
}

#[test]
fn disjoint_patches_with_touching_projections_13851() {
    let mut roof = face();
    roof.areas = vec![0.125];
    roof.triangles = vec![0., 0., 0.25, 0., 0.125, 0.5, 0.75, 0.5, 1., 0.5, 0.875, 1.];
    assert_eq!(cell_points(&roof).unwrap(), vec![Some([0.125, 0.25])]);
}

#[test]
fn overlapping_projections_skip_horizontal_boundaries_13851() {
    let mut roof = face();
    roof.areas = vec![0.19];
    roof.triangles = vec![0., 0., 0.1, 0., 0.05, 1., 0.2, 0.5, 0.9, 0.5, 0.55, 0.9];
    let [x, y] = cell_points(&roof).unwrap()[0].unwrap();
    assert!(
        y > 0. && y < 1. && (x - 0.05).abs() < 0.05 * (1. - y)
            || y > 0.5 && y < 0.9 && (x - 0.55).abs() < 0.35 * (0.9 - y) / 0.4
    );
}

#[test]
fn horizontal_retriangulation_preserves_partial_cell_sample_13851() {
    let mut roof = face();
    roof.areas = vec![0.5];
    let strip = |a, b| [0., a, 1., a, 1., b, 0., a, 1., b, 0., b];
    roof.triangles = strip(0., 0.5).to_vec();
    let expected = cell_points(&roof).unwrap();
    assert_eq!(expected, vec![Some([0.5, 0.25])]);
    roof.triangles = [strip(0., 0.25), strip(0.25, 0.5)].concat();
    assert_eq!(cell_points(&roof).unwrap(), expected);
    roof.triangles = vec![
        0., 0., 1., 0., 0.5, 0.25, 1., 0., 1., 0.5, 0.5, 0.25, 1., 0.5, 0., 0.5, 0.5, 0.25, 0.,
        0.5, 0., 0., 0.5, 0.25,
    ];
    assert_eq!(cell_points(&roof).unwrap(), expected);
}

#[test]
fn invalid_receiver_cannot_bypass_an_ifc_blocker_13851() {
    let sources = [blocker("ifc", 1., 10., 1)];
    let shaded = calculate(&sources, &[face()], &schedule(), &mut |_| {}).unwrap();
    close(value(&shaded, "hours"), 0.);
    let mut roof = face();
    roof.origin[0] = f64::NAN;
    assert!(calculate(&sources, &[roof], &schedule(), &mut |_| {}).is_err());

    let mut overflow = face();
    overflow.origin[0] = f64::MAX;
    overflow.u[0] = f64::MAX;
    assert!(calculate(&sources, &[overflow], &schedule(), &mut |_| {}).is_err());
}

#[test]
fn non_unit_normals_cannot_scale_irradiance_13851() {
    for magnitude in [2., 0., 0.5] {
        let mut roof = face();
        roof.normal[1] = magnitude;
        assert!(calculate(&[], &[roof], &schedule(), &mut |_| {}).is_err());
    }
}

#[test]
fn rounded_receiver_does_not_shadow_itself_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    // Supply the actual UV footprint of the source triangle.
    roof.triangles = vec![-2., -2., 4., -2., -2., 4.];
    let mut mesh = blocker("ifc", roof.origin[1] as f32, 2., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    let values = calculate(&[mesh], &[roof], &schedule(), &mut |_| {}).unwrap();
    close(value(&values, "direct"), 1.6);
    close(value(&values, "shadow"), 0.);
}

#[test]
fn nearby_wall_blocks_at_large_coordinates_13851() {
    let mut roof = face();
    let n = std::f64::consts::FRAC_1_SQRT_2;
    roof.normal = [n, 0., n];
    roof.u = [n, 0., -n];
    roof.v = [0., 1., 0.];
    let m = 1_000_000.;
    roof.origin = [m, 0., m];
    let mut wall = blocker("ifc", 0., 1., 1);
    let m = m as f32;
    wall.triangles = vec![
        m - 4.,
        -4.,
        m + 4.0625,
        m + 4.,
        -4.,
        m - 3.9375,
        m,
        6.,
        m + 0.0625,
    ];
    let sun = json!({"daylight":[{"direction":[1,1,1],"hours":1}]});
    let values = calculate(&[wall], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 1.);
    close(value(&values, "hours"), 0.);
}

#[test]
fn same_source_wall_inside_rounding_range_still_blocks_13851() {
    let mut roof = face();
    roof.origin = [1_000_000.04, 0., 0.];
    roof.normal = [1., 0., 0.];
    roof.u = [0., 1., 0.];
    roof.triangles = vec![0., 0., 2., 0., 0., 2.];
    let mut wall = blocker("ifc", 0., 2., 1);
    wall.id = roof.id;
    wall.receiver = true;
    let x = 1_000_000.062_5_f64 as f32;
    wall.triangles = vec![x, -2., -2., x, 4., -2., x, -2., 4.];
    let sun = json!({"daylight":[{"direction":[1,1,0],"hours":1}]});
    let values = calculate(&[wall], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 1.);
}

#[test]
fn sloped_receiver_matches_rounded_vertices_13851() {
    let mut roof = face();
    let n = std::f64::consts::FRAC_1_SQRT_2;
    roof.origin = [1_000_000.04, 0., 0.];
    roof.normal = [n, n, 0.];
    roof.u = [-n, n, 0.];
    roof.triangles = vec![0., 0., 2., 0., 0., 2.];
    let mut mesh = blocker("ifc", 0., 2., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    let x = roof.origin[0];
    mesh.triangles = vec![
        (x - 2. * n) as f32,
        (2. * n) as f32,
        0.,
        x as f32,
        0.,
        2.,
        x as f32,
        0.,
        0.,
    ];
    let sun = json!({"daylight":[{"direction":[1,1,0],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 0.);
}

#[test]
fn coincident_rounded_keys_only_exempt_one_receiver_13851() {
    let mut roof = face();
    roof.origin = [1_000_000.04, 0., 0.];
    roof.normal = [1., 0., 0.];
    roof.u = [0., 1., 0.];
    roof.triangles = vec![0., 0., 2., 0., 0., 2.];
    let mut mesh = blocker("ifc", 0., 2., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    let x = roof.origin[0] as f32;
    mesh.triangles = vec![x, 0., 0., x, 2., 0., x, 0., 2.];
    let sun = json!({"daylight":[{"direction":[1,1,0],"hours":1}]});
    let run = |mesh| calculate(&[mesh], std::slice::from_ref(&roof), &sun, &mut |_| {}).unwrap();
    close(value(&run(mesh.clone()), "shadow"), 0.);
    let wall = 1_000_000.062_5_f64 as f32;
    mesh.triangles.extend([wall, 0., 2., wall, 0., 0., wall, 2., 0.]);
    close(value(&run(mesh), "shadow"), 1.);
}

#[test]
fn alternate_receiver_diagonal_does_not_self_shadow_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    roof.triangles = vec![0.,0., 1.,0., 1.,1., 0.,0., 1.,1., 0.,1.];
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = vec![0.,y,0., 0.,y,1., 1.,y,0., 1.,y,0., 0.,y,1., 1.,y,1.];
    let sun = json!({"daylight":[{"direction":[1,2,0],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 0.);
    close(value(&values, "hours"), 1.);
}

#[test]
fn subdivided_receiver_does_not_self_shadow_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    roof.triangles = vec![0.,0., 1.,0., 1.,1., 0.,0., 1.,1., 0.,1.];
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = vec![
        0.,y,0., 0.,y,1., 0.5,y,0.5,
        0.,y,1., 1.,y,1., 0.5,y,0.5,
        1.,y,1., 1.,y,0., 0.5,y,0.5,
        1.,y,0., 0.,y,0., 0.5,y,0.5,
    ];
    let sun = json!({"daylight":[{"direction":[1,2,0],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 0.);
    close(value(&values, "hours"), 1.);
}

#[test]
fn split_boundary_receiver_does_not_self_shadow_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    roof.triangles = vec![0.,0., 1.,0., 1.,1., 0.,0., 1.,1., 0.,1.];
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles.clear();
    for x in [0., 0.5] {
        for z in [0., 0.5] {
            let (r,t) = (x+0.5,z+0.5);
            mesh.triangles.extend([x,y,z, r,y,z, r,y,t, x,y,z, r,y,t, x,y,t]);
        }
    }
    let sun = json!({"daylight":[{"direction":[1,2,1],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "hours"), 1.);
    close(value(&values, "shadow"), 0.);
}

#[test]
fn coarse_source_with_subdivided_receiver_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    for x in [0., 0.5] {
        for z in [0., 0.5] {
            let (r, t) = (x + 0.5, z + 0.5);
            roof.triangles.extend([x,z, r,z, r,t, x,z, r,t, x,t]);
        }
    }
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = vec![0.,y,0., 0.,y,1., 1.,y,0., 1.,y,0., 0.,y,1., 1.,y,1.];
    let sun = json!({"daylight":[{"direction":[1,2,1],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "hours"), 1.);
    close(value(&values, "shadow"), 0.);
}

#[test]
fn oblique_subdivided_receiver_13851() {
    let mut roof = face();
    roof.origin = [1000000.04, 1000.000031, 0.];
    roof.u = [0.6, 0., 0.8];
    roof.v = [-0.8, 0., 0.6];
    for x in [0., 0.5] {
        for z in [0., 0.5] {
            let (r, t) = (x + 0.5, z + 0.5);
            roof.triangles.extend([x,z, r,z, r,t, x,z, r,t, x,t]);
        }
    }
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = [(0.,0.), (0.,1.), (1.,0.), (1.,0.), (0.,1.), (1.,1.)]
        .into_iter().flat_map(|(u,v)| [ (roof.origin[0] + 0.6*u - 0.8*v) as f32, y, (0.8*u + 0.6*v) as f32 ]).collect();
    let sun = json!({"daylight":[{"direction":[1,2,1],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "hours"), 1.);
    close(value(&values, "shadow"), 0.);
}

#[test]
fn oblique_subdivided_source_13851() {
    let mut roof = face();
    roof.origin = [1000000.04, 1000.000031, 0.];
    roof.u = [0.6, 0., 0.8];
    roof.v = [-0.8, 0., 0.6];
    roof.triangles = vec![0.,0., 1.,0., 1.,1., 0.,0., 1.,1., 0.,1.];
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles.clear();
    for x in [0., 0.5] {
        for z in [0., 0.5] {
            let (r,t) = (x+0.5,z+0.5);
            for (u,v) in [(x,z),(r,z),(r,t),(x,z),(r,t),(x,t)] {
                mesh.triangles.extend([(roof.origin[0] + 0.6*u - 0.8*v) as f32, y, (0.8*u + 0.6*v) as f32]);
            }
        }
    }
    let sun = json!({"daylight":[{"direction":[1,2,1],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "hours"), 1.);
    close(value(&values, "shadow"), 0.);
}
#[test]
fn interior_t_junction_does_not_self_shadow_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    roof.triangles = vec![0.,0., 1.,0., 1.,1., 0.,0., 1.,1., 0.,1.];
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = vec![0.,y,0., 0.,y,1., 1.,y,0., 1.,y,0., 0.5,y,0.5, 1.,y,1., 0.5,y,0.5, 0.,y,1., 1.,y,1.];
    let sun = json!({"daylight":[{"direction":[0,1,0],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 0.);
    close(value(&values, "hours"), 1.);
}

#[test]
fn receiver_t_junction_matches_opposite_source_diagonal_13851() {
    let mut roof = face();
    roof.origin[1] = 1000.000031;
    roof.triangles = vec![
        0., 0., 0., 1., 1., 0., 1., 0., 0.5, 0.5, 1., 1., 0.5, 0.5, 0., 1., 1., 1.,
    ];
    let y = roof.origin[1] as f32;
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = vec![
        0., y, 0., 1., y, 0., 1., y, 1., 0., y, 0., 1., y, 1., 0., y, 1.,
    ];
    let sun = json!({"daylight":[{"direction":[0,1,0],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "shadow"), 0.);
    close(value(&values, "hours"), 1.);
}

#[test]
fn receiver_strip_collapsed_by_source_precision_does_not_cast_shadow_13851() {
    let mut roof = face();
    roof.origin = [1_000_000., 1000.000031, 0.];
    for (a,b) in [(0.,0.01),(0.01,1.)] {
        roof.triangles.extend([a,0., a,1., b,0., b,0., a,1., b,1.]);
    }
    assert_unshadowed_square(roof);
}

#[test]
fn distinct_receiver_vertices_can_share_a_rounded_boundary_key_13851() {
    let mut roof = face();
    roof.origin = [1_000_000., 1000.000031, 0.];
    // Both ends of the short bottom edge also belong to surviving triangles.
    roof.triangles = vec![
        0.,0., 0.,1., 0.5,1.,
        0.,0., 0.5,1., 0.01,0.,
        0.01,0., 0.5,1., 1.,1.,
        0.01,0., 1.,1., 1.,0.,
    ];
    assert_unshadowed_square(roof);
}

#[test]
fn collinear_rounded_receiver_sliver_does_not_shadow_square_13851() {
    let mut roof = face();
    roof.origin = [1_000_000., 1000.000031, 0.];
    roof.triangles = vec![
        0.,0., 0.01,0.5, 0.,1.,
        0.,0., 1.,0., 0.01,0.5,
        1.,0., 1.,1., 0.01,0.5,
        1.,1., 0.,1., 0.01,0.5,
    ];
    assert_unshadowed_square(roof);
}

fn assert_unshadowed_square(roof: Face) {
    let [x,y,_] = roof.origin.map(|v| v as f32);
    let mut mesh = blocker("ifc", y, 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = vec![x,y,0., x+1.,y,0., x+1.,y,1., x,y,0., x+1.,y,1., x,y,1.];
    let sun = json!({"daylight":[{"direction":[0,1,0],"hours":1}]});
    let values = calculate(&[mesh], &[roof], &sun, &mut |_| {}).unwrap();
    close(value(&values, "hours"), 1.);
}

fn horizontal_receiver(shift: f64, triangles: &[[[f64; 2]; 3]], size: [f64; 2]) -> Face {
    let mut roof = face();
    roof.origin = [shift, 1000.000031, 0.];
    [roof.width, roof.height] = size;
    roof.cell_size = size[0].max(size[1]);
    roof.areas = vec![size[0] * size[1]];
    roof.triangles = triangles.iter().flatten().flatten().copied().collect();
    roof
}

// The same surface's source triangles, at f32 precision. Its rounded plane
// lies above the ray origins, so it shadows any cell it is not matched to.
fn receiver_source(roof: &Face, triangles: &[[[f64; 2]; 3]]) -> Source {
    let mut mesh = blocker("ifc", 0., 1., 1);
    mesh.id = roof.id;
    mesh.receiver = true;
    mesh.triangles = triangles
        .iter()
        .flatten()
        .flat_map(|&[u, v]| [roof.origin[0] + u, roof.origin[1], v].map(|x| x as f32))
        .collect();
    mesh
}

fn repeated_hours(mesh: &Source, roof: &Face, sun: &Value) -> Vec<f64> {
    // Every run draws fresh std hash keys, so repeats cover many visiting orders.
    (0..32)
        .map(|_| {
            let values = calculate(std::slice::from_ref(mesh), std::slice::from_ref(roof), sun, &mut |_| {});
            value(&values.unwrap(), "hours")
        })
        .collect()
}

#[test]
fn overlapping_receiver_triangles_are_refused_at_any_offset_14048_s5c5() {
    // ABC and ABD both use the directed edge AB and AEB holds its reverse.
    // Cancelling them pairwise succeeded or failed with the visiting order,
    // which followed the rounded coordinates: 0 h here, 1 h at x - 1.5 m.
    let [a, b, c, d, e, f] = [[0., 4.], [4., 4.], [1., 8.], [3., 8.], [3.5, 0.], [2., 5.]];
    let sun = json!({"daylight":[{"direction":[1,2,0],"hours":1}]});
    for shift in [0., -1.5] {
        let roof = horizontal_receiver(shift, &[[a, b, c], [a, b, d], [a, e, b]], [4., 8.]);
        let mesh = receiver_source(&roof, &[[a, e, c], [c, e, b], [a, b, f], [b, d, f], [d, a, f]]);
        assert_eq!(repeated_hours(&mesh, &roof, &sun), vec![0.; 32], "x shift {shift}");
    }
}

#[test]
fn collinear_receiver_vertex_is_removed_in_a_fixed_order_14048_s5c5() {
    // m1 lies within 1 nm of the chord a-m2, and m2 within 1 nm of m1-b, but
    // neither lies within 1 nm of a-b, so only one of them can be removed.
    // The source has no vertex at m1 and only matches the boundary left when
    // m1 goes; removing m2 instead left the receiver shadowing itself. That
    // choice follows hash order on main, and followed raw f32 bit order (which
    // reverses negative x) once sorted, so the -3 m shift is checked too.
    let [a, m1, m2, b, c, d] = [[0., 0.], [1., 1.5e-9], [2., 1.5e-9], [3., 0.], [0., 5.], [2., 1.]];
    let sun = json!({"daylight":[{"direction":[1,2,0],"hours":1}]});
    for shift in [0., -3.] {
        let roof = horizontal_receiver(shift, &[[a, m1, c], [m1, m2, c], [m2, b, c]], [2., 4.]);
        let mesh = receiver_source(&roof, &[[a, m2, c], [m2, b, d], [b, c, d], [c, m2, d]]);
        assert_eq!(repeated_hours(&mesh, &roof, &sun), vec![1.; 32], "x shift {shift}");
    }
}
