// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn wall_quad(x0: f64, y0: f64, x1: f64, y1: f64, z0: f64, z1: f64) -> (Vec<f64>, Vec<u32>) {
    (
        vec![x0, y0, z0, x1, y1, z0, x1, y1, z1, x0, y0, z1],
        vec![0, 1, 2, 0, 2, 3],
    )
}

#[test]
fn detects_bim_shadow_impact_on_neighbor_and_context_shadow_on_bim() {
    // Neighbor facade sits at y = 20 facing South (-Y).
    // Proposed IFC tower sits at y = 10 blocking the southern sun (height 30m).
    // A mountain ridge sits to the East (x = 40, height 50m) blocking the morning sun.
    let (subj_pos, subj_idx) = wall_quad(-10.0, 10.0, 10.0, 10.0, 0.0, 30.0);
    let (terr_pos, terr_idx) = wall_quad(40.0, -50.0, 40.0, 50.0, 0.0, 50.0);

    let req = SolarShadowRequest {
        meshes: vec![
            ShadowMeshInput { id: "proposed-tower".into(), role: ShadowCasterRole::Subject, positions: subj_pos, indices: subj_idx },
            ShadowMeshInput { id: "east-ridge".into(), role: ShadowCasterRole::Terrain, positions: terr_pos, indices: terr_idx },
        ],
        samples: vec![
            // Neighbor south-facing window at (0, 20, 5)
            SolarSamplePoint {
                id: "n-win-1".into(),
                owner_id: "neighbor-A".into(),
                owner_role: ShadowCasterRole::Neighbor,
                position: [0.0, 20.0, 5.0],
                normal: [0.0, -1.0, 0.0],
            },
            // Subject east-facing window at (10, 10, 5)
            SolarSamplePoint {
                id: "s-win-1".into(),
                owner_id: "proposed-tower".into(),
                owner_role: ShadowCasterRole::Subject,
                position: [10.0, 10.0, 5.0],
                normal: [1.0, 0.0, 0.0],
            },
        ],
        sun_steps: vec![
            // Morning sun from East-South-East -> hits east ridge (terrain blocked for both!)
            SunVectorStep { label: "08:00".into(), direction_enu: [0.9, -0.2, 0.3], weight_hours: 1.0 },
            // Noon sun from South -> passes ridge, blocked by proposed tower on neighbor!
            SunVectorStep { label: "12:00".into(), direction_enu: [0.0, -0.8, 0.6], weight_hours: 2.0 },
            // Afternoon sun from West-South-West -> unobstructed for neighbor!
            SunVectorStep { label: "16:00".into(), direction_enu: [-0.8, -0.4, 0.4], weight_hours: 1.5 },
        ],
        max_allowed_neighbor_loss_hours: Some(1.5),
    };

    let res = analyze_solar_shadows(&req).unwrap();
    let neighbor = &res.samples[0];
    // Neighbor possible = 4.5h; 08:00 blocked by east ridge (1.0h); 12:00 blocked by proposed tower (2.0h); 16:00 direct (1.5h).
    assert!((neighbor.terrain_blocked_hours - 1.0).abs() < 1e-6);
    assert!((neighbor.baseline_sun_hours - 3.5).abs() < 1e-6);
    assert!((neighbor.proposed_sun_hours - 1.5).abs() < 1e-6);
    assert!((neighbor.sun_hours_lost - 2.0).abs() < 1e-6);

    let n_owner = res.owners.iter().find(|o| o.owner_id == "neighbor-A").unwrap();
    assert!(n_owner.exceeds_threshold, "2.0h loss exceeds 1.5h threshold");

    let subject = &res.samples[1];
    // Subject east window sees 08:00 (blocked by east terrain ridge!) and doesn't face 12:00/16:00.
    assert!((subject.terrain_blocked_hours - 1.0).abs() < 1e-6);
    assert_eq!(subject.proposed_sun_hours, 0.0);
}

#[test]
fn axis_aligned_due_south_noon_ray_outside_occluder_x_range_has_zero_false_hits() {
    // Occluder wall spans X in [-5, 5] at Y = 0, Z in [0, 30].
    let (occ_pos, occ_idx) = wall_quad(-5.0, 0.0, 5.0, 0.0, 0.0, 30.0);
    // Directly check ray_aabb_hit for dx == 0 outside X range (IEEE-754 slab regression).
    let dir = [0.0, -0.5, 0.866];
    let inv = [0.0, 1.0 / dir[1], 1.0 / dir[2]];
    assert!(!ray_aabb_hit([20.0, 10.0, 2.0], dir, inv, [-5.0, 0.0, 0.0], [5.0, 0.0, 30.0]));
    assert!(!ray_aabb_hit([-20.0, 10.0, 2.0], dir, inv, [-5.0, 0.0, 0.0], [5.0, 0.0, 30.0]));
    assert!(ray_aabb_hit([0.0, 10.0, 2.0], dir, inv, [-5.0, 0.0, 0.0], [5.0, 0.0, 30.0]));

    let req = SolarShadowRequest {
        meshes: vec![ShadowMeshInput {
            id: "south-wall".into(),
            role: ShadowCasterRole::Subject,
            positions: occ_pos,
            indices: occ_idx,
        }],
        samples: vec![
            // Sample strictly outside occluder X range (x = 20) -> zero shadow hit!
            SolarSamplePoint {
                id: "clear-east".into(),
                owner_id: "neighbor-1".into(),
                owner_role: ShadowCasterRole::Neighbor,
                position: [20.0, 10.0, 2.0],
                normal: [0.0, -1.0, 0.0],
            },
            // Sample strictly outside occluder X range (x = -20) -> zero shadow hit!
            SolarSamplePoint {
                id: "clear-west".into(),
                owner_id: "neighbor-1".into(),
                owner_role: ShadowCasterRole::Neighbor,
                position: [-20.0, 10.0, 2.0],
                normal: [0.0, -1.0, 0.0],
            },
            // Sample directly behind occluder (x = 0) -> hit!
            SolarSamplePoint {
                id: "shaded-center".into(),
                owner_id: "neighbor-2".into(),
                owner_role: ShadowCasterRole::Neighbor,
                position: [0.0, 10.0, 2.0],
                normal: [0.0, -1.0, 0.0],
            },
        ],
        sun_steps: vec![SunVectorStep {
            label: "12:00".into(),
            direction_enu: [0.0, -0.5, 0.866],
            weight_hours: 1.0,
        }],
        max_allowed_neighbor_loss_hours: None,
    };

    let res = analyze_solar_shadows(&req).unwrap();
    assert_eq!(res.samples[0].subject_blocked_hours, 0.0);
    assert_eq!(res.samples[0].proposed_sun_hours, 1.0);
    assert_eq!(res.samples[1].subject_blocked_hours, 0.0);
    assert_eq!(res.samples[1].proposed_sun_hours, 1.0);
    assert_eq!(res.samples[2].subject_blocked_hours, 1.0);
    assert_eq!(res.samples[2].proposed_sun_hours, 0.0);
}

#[test]
fn bvh_handles_many_triangles_and_owner_map_keys_by_id_and_role() {
    // Build a 64-triangle grid of disconnected wall panels along X = 0..640 (20m apart, 4m wide).
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    for i in 0..32 {
        let x0 = (i as f64) * 20.0;
        let x1 = x0 + 4.0;
        let base = (positions.len() / 3) as u32;
        positions.extend_from_slice(&[x0, 0.0, 0.0, x1, 0.0, 0.0, x1, 0.0, 25.0, x0, 0.0, 25.0]);
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    let req = SolarShadowRequest {
        meshes: vec![ShadowMeshInput {
            id: "panels".into(),
            role: ShadowCasterRole::Subject,
            positions,
            indices,
        }],
        samples: vec![
            // Behind panel #15 (x in [300, 304]) -> blocked.
            SolarSamplePoint {
                id: "s-hit".into(),
                owner_id: "shared-id".into(),
                owner_role: ShadowCasterRole::Neighbor,
                position: [302.0, 5.0, 2.0],
                normal: [0.0, -1.0, 0.0],
            },
            // In gap between panels #15 and #16 (x = 310) -> clear; same owner_id, different role!
            SolarSamplePoint {
                id: "s-miss".into(),
                owner_id: "shared-id".into(),
                owner_role: ShadowCasterRole::Subject,
                position: [310.0, 5.0, 2.0],
                normal: [0.0, -1.0, 0.0],
            },
        ],
        sun_steps: vec![SunVectorStep {
            label: "noon".into(),
            direction_enu: [0.0, -0.5, 0.866],
            weight_hours: 1.0,
        }],
        max_allowed_neighbor_loss_hours: None,
    };

    let res = analyze_solar_shadows(&req).unwrap();
    assert_eq!(res.samples[0].subject_blocked_hours, 1.0);
    assert_eq!(res.samples[1].subject_blocked_hours, 0.0);
    assert_eq!(res.owners.len(), 2, "owner_map must separate (owner_id, owner_role)");
}

fn one_sample(meshes: Vec<ShadowMeshInput>, normal: [f64; 3], sun_steps: Vec<SunVectorStep>) -> SolarShadowRequest {
    let sample = SolarSamplePoint { id: "s".into(), owner_id: "o".into(), owner_role: ShadowCasterRole::Neighbor, position: [0.0, 10.0, 2.0], normal };
    SolarShadowRequest { meshes, samples: vec![sample], sun_steps, max_allowed_neighbor_loss_hours: None }
}
fn step(direction_enu: [f64; 3], weight_hours: f64) -> SunVectorStep {
    SunVectorStep { label: "t".into(), direction_enu, weight_hours }
}

/// A neighbour's own building shades before and after the project: it lowers
/// both totals and is no loss.
#[test]
fn neighbor_buildings_shade_the_baseline_as_well() {
    let (positions, indices) = wall_quad(-5.0, 0.0, 5.0, 0.0, 0.0, 30.0);
    let wall = ShadowMeshInput { id: "n".into(), role: ShadowCasterRole::Neighbor, positions, indices };
    let steps = vec![step([0.0, -0.5, 0.866], 2.0), step([0.9, -0.3, 0.3], 1.0)];
    let res = analyze_solar_shadows(&one_sample(vec![wall], [0.0, -1.0, 0.0], steps)).unwrap();
    let s = &res.samples[0];
    assert_eq!((s.possible_sun_hours, s.neighbor_blocked_hours), (3.0, 2.0));
    assert_eq!((s.baseline_sun_hours, s.proposed_sun_hours, s.sun_hours_lost), (1.0, 1.0, 0.0));
    assert_eq!((s.terrain_blocked_hours, s.subject_blocked_hours), (0.0, 0.0));
}

/// #14197: finite input gave infinite hours, and a long normal gave no sun at all.
#[test]
fn large_finite_input_neither_overflows_nor_loses_the_sun() {
    let up = [0.0, 0.0, 1.0];
    assert!(analyze_solar_shadows(&one_sample(vec![], up, vec![step(up, 1e308), step(up, 1e308)])).is_err());
    let mut two = one_sample(vec![], up, vec![step(up, 1e308)]);
    two.samples.push(two.samples[0].clone());
    assert!(analyze_solar_shadows(&two).is_err(), "owner totals overflow too");
    let long = one_sample(vec![], [0.0, 0.0, 1e200], vec![step([0.0, 0.0, 1e200], 2.0)]);
    assert_eq!(analyze_solar_shadows(&long).unwrap().samples[0].proposed_sun_hours, 2.0);
}

/// Five faces of a box (no floor), as one mesh.
fn box_mesh(id: String, role: ShadowCasterRole, [x0, y0, x1, y1]: [f64; 4], z1: f64) -> ShadowMeshInput {
    let positions = vec![
        x0, y0, 0.0, x1, y0, 0.0, x1, y1, 0.0, x0, y1, 0.0,
        x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
    ];
    let indices = vec![0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 4, 5, 6, 4, 6, 7];
    ShadowMeshInput { id, role, positions, indices }
}

/// 30 neighbour blocks, a subject in two parts and terrain in three.
fn many_mesh_scene() -> Vec<ShadowMeshInput> {
    let mut meshes = Vec::new();
    for i in 0..30 {
        let (x, y) = (f64::from(i % 6) * 20.0 - 60.0, f64::from(i / 6) * 20.0 - 50.0);
        let height = 5.0 + f64::from((i * 7) % 23);
        meshes.push(box_mesh(format!("n{i}"), ShadowCasterRole::Neighbor, [x, y, x + 8.0, y + 8.0], height));
    }
    meshes.push(box_mesh("s0".into(), ShadowCasterRole::Subject, [-5.0, -5.0, 5.0, 0.0], 40.0));
    meshes.push(box_mesh("s1".into(), ShadowCasterRole::Subject, [-5.0, 2.0, 0.0, 8.0], 25.0));
    for (i, x) in [-120.0, 0.0, 120.0].into_iter().enumerate() {
        meshes.push(box_mesh(format!("t{i}"), ShadowCasterRole::Terrain, [x - 10.0, 90.0, x + 10.0, 95.0], 60.0));
    }
    meshes
}

/// #14219: one BVH per role instead of one per mesh. A role's BVH answers every
/// ray exactly as its meshes did one by one.
#[test]
fn one_bvh_per_role_matches_per_mesh_occlusion() {
    let meshes = many_mesh_scene();
    let accel = build_role_accel(&meshes).unwrap();
    assert_eq!(accel.built(), 3, "35 meshes, three roles, three BVHs");
    let per_mesh: Vec<(ShadowCasterRole, bvh::AccelMesh)> = meshes
        .iter()
        .map(|m| {
            let one = build_role_accel(std::slice::from_ref(m)).unwrap();
            assert_eq!(one.built(), 1);
            let at = |i: u32| std::array::from_fn(|k| m.positions[i as usize * 3 + k]);
            let tris = m.indices.chunks_exact(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect();
            (m.role, bvh::AccelMesh::new(tris))
        })
        .collect();
    let roles = [ShadowCasterRole::Subject, ShadowCasterRole::Terrain, ShadowCasterRole::Neighbor];
    let (mut hits, mut misses) = ([0usize; 3], [0usize; 3]);
    for azimuth in (0..360).step_by(15) {
        for elevation in [8.0f64, 20.0, 35.0, 60.0] {
            let (sa, ca) = f64::from(azimuth).to_radians().sin_cos();
            let (se, ce) = elevation.to_radians().sin_cos();
            let dir = [ce * sa, ce * ca, se];
            let inv = dir.map(|d| if d.abs() < 1e-12 { 0.0 } else { 1.0 / d });
            for sx in (-70..=70).step_by(10) {
                for sy in (-60..=80).step_by(10) {
                    let orig = [f64::from(sx) + 0.5, f64::from(sy) + 0.5, 1.5];
                    for (r, role) in roles.into_iter().enumerate() {
                        let expected = per_mesh.iter().any(|(mr, m)| *mr == role && m.hit(orig, dir, inv));
                        assert_eq!(accel.hit(role, orig, dir, inv), expected, "{role:?} {orig:?} {dir:?}");
                        if expected { hits[r] += 1 } else { misses[r] += 1 }
                    }
                }
            }
        }
    }
    assert!(hits.iter().chain(&misses).all(|&n| n > 0), "every role both hits and misses: {hits:?} {misses:?}");

    // The analysis itself is unchanged by how a role is split into meshes.
    let merged: Vec<ShadowMeshInput> = roles
        .into_iter()
        .map(|role| {
            let (mut positions, mut indices) = (Vec::new(), Vec::new());
            for m in meshes.iter().filter(|m| m.role == role) {
                let base = (positions.len() / 3) as u32;
                positions.extend_from_slice(&m.positions);
                indices.extend(m.indices.iter().map(|i| i + base));
            }
            ShadowMeshInput { id: format!("{role:?}"), role, positions, indices }
        })
        .collect();
    let steps: Vec<_> = (0..24).map(|h| {
        let (s, c) = f64::from(h * 15).to_radians().sin_cos();
        step([s * 0.8, c * 0.8, 0.2 + f64::from(h % 4) * 0.2], 1.0)
    }).collect();
    let samples: Vec<SolarSamplePoint> = (-6i32..=6).flat_map(|i| (-5i32..=7).map(move |j| SolarSamplePoint {
        id: format!("{i},{j}"),
        owner_id: format!("o{}", (i + j).rem_euclid(3)),
        owner_role: ShadowCasterRole::Neighbor,
        position: [f64::from(i) * 10.0 + 0.5, f64::from(j) * 10.0 + 0.5, 1.5],
        normal: [0.0, 0.0, 1.0],
    })).collect();
    let run = |meshes: Vec<ShadowMeshInput>| {
        let req = SolarShadowRequest { meshes, samples: samples.clone(), sun_steps: steps.clone(), max_allowed_neighbor_loss_hours: Some(2.0) };
        serde_json::to_value(analyze_solar_shadows(&req).unwrap()).unwrap()
    };
    let split = run(meshes);
    assert_eq!(split, run(merged));
    let blocked = |key: &str| split["samples"].as_array().unwrap().iter().filter(|s| s[key].as_f64().unwrap() > 0.0).count();
    assert!(blocked("terrain_blocked_hours") > 0 && blocked("neighbor_blocked_hours") > 0 && blocked("subject_blocked_hours") > 0);
}

/// Every mesh is still checked on its own, in input order, before any BVH.
#[test]
fn role_buckets_keep_per_mesh_validation() {
    let good = box_mesh("good".into(), ShadowCasterRole::Neighbor, [0.0, 0.0, 1.0, 1.0], 1.0);
    let mut misaligned = good.clone();
    misaligned.id = "bad".into();
    misaligned.indices.pop();
    let err = |meshes: Vec<ShadowMeshInput>| build_role_accel(&meshes).err().unwrap();
    assert_eq!(err(vec![good.clone(), misaligned]), "shadow mesh bad has misaligned positions/indices");
    let mut out_of_range = good.clone();
    out_of_range.indices[3] = 8;
    assert_eq!(err(vec![good.clone(), out_of_range]), "shadow mesh index out of range");
    let mut nonfinite = good.clone();
    nonfinite.positions[2] = f64::NAN;
    assert_eq!(err(vec![good.clone(), nonfinite]), "nonfinite shadow mesh vertex");
    let empty = ShadowMeshInput { id: "empty".into(), role: ShadowCasterRole::Terrain, positions: vec![], indices: vec![] };
    assert_eq!(build_role_accel(&[empty.clone(), good]).unwrap().built(), 1, "an empty role builds nothing");
    assert_eq!(build_role_accel(&[empty]).unwrap().built(), 0);
}
