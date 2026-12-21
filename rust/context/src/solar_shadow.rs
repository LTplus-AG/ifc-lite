// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact neighborhood solar & shadow occlusion analysis (Möller–Trumbore ray-triangle
//! intersection with recursive median-split BVH acceleration).
//! Computes BOTH:
//! - Context-on-BIM: direct sun hours on proposed IFC facades/roofs, split by
//!   terrain occlusion, neighbor-building occlusion, and self-shading.
//! - BIM-on-Neighbor (Right-to-Light): baseline vs proposed sun hours on each
//!   neighboring building to measure exact `sun_hours_lost`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[path = "solar_shadow_bvh.rs"]
mod bvh;
use bvh::AccelMesh;
#[cfg(test)]
use bvh::ray_aabb_hit;

const MAX_TRIANGLES: usize = 500_000;
const MAX_SAMPLES: usize = 50_000;
const MAX_SUN_STEPS: usize = 366 * 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ShadowCasterRole {
    Subject,
    Terrain,
    Neighbor,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ShadowMeshInput {
    pub id: String,
    pub role: ShadowCasterRole,
    /// Flat metric XYZ in one shared ENU/projected metre frame.
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolarSamplePoint {
    pub id: String,
    /// Which entity/building owns this sample point (e.g. subject facade or neighbor ID).
    pub owner_id: String,
    pub owner_role: ShadowCasterRole,
    pub position: [f64; 3],
    pub normal: [f64; 3],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SunVectorStep {
    pub label: String,
    /// Unit vector pointing FROM ground TOWARD the sun in [east, north, up].
    pub direction_enu: [f64; 3],
    pub weight_hours: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolarShadowRequest {
    pub meshes: Vec<ShadowMeshInput>,
    pub samples: Vec<SolarSamplePoint>,
    pub sun_steps: Vec<SunVectorStep>,
    /// Optional right-to-light threshold: flag neighbors losing more than this many hours.
    #[serde(default)]
    pub max_allowed_neighbor_loss_hours: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SampleShadowResult {
    pub id: String,
    pub owner_id: String,
    pub owner_role: ShadowCasterRole,
    pub baseline_sun_hours: f64,
    pub proposed_sun_hours: f64,
    pub sun_hours_lost: f64,
    pub terrain_blocked_hours: f64,
    pub neighbor_blocked_hours: f64,
    pub subject_blocked_hours: f64,
    pub possible_sun_hours: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OwnerShadowSummary {
    pub owner_id: String,
    pub owner_role: ShadowCasterRole,
    pub sample_count: usize,
    pub avg_baseline_sun_hours: f64,
    pub avg_proposed_sun_hours: f64,
    pub max_sun_hours_lost: f64,
    pub avg_sun_hours_lost: f64,
    pub exceeds_threshold: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SolarShadowResult {
    pub samples: Vec<SampleShadowResult>,
    pub owners: Vec<OwnerShadowSummary>,
    pub total_sun_steps: usize,
    pub total_possible_hours: f64,
}

/// `v` at unit length, or None when it is too short to have a direction.
fn unit(v: [f64; 3]) -> Option<[f64; 3]> {
    let length = |v: [f64; 3]| (v[0].powi(2) + v[1].powi(2) + v[2].powi(2)).sqrt();
    let mut v = v;
    if !length(v).is_finite() {
        // The squares overflowed, not the direction.
        let largest = v.iter().fold(0.0f64, |m, c| m.max(c.abs()));
        v = v.map(|c| c / largest);
    }
    let len = length(v);
    (len >= 1e-6).then(|| v.map(|c| c / len))
}

fn hit_any_in_role(
    orig: [f64; 3],
    dir: [f64; 3],
    inv_dir: [f64; 3],
    meshes: &[AccelMesh],
    role: ShadowCasterRole,
) -> bool {
    meshes.iter().any(|mesh| mesh.role == role && mesh.hit(orig, dir, inv_dir))
}

#[derive(Default)]
struct OwnerAccum {
    count: usize,
    sum_base: f64,
    sum_prop: f64,
    max_lost: f64,
    sum_lost: f64,
}

/// Evaluate direct sun hours and exact occlusion attribution for every sample point.
pub fn analyze_solar_shadows(req: &SolarShadowRequest) -> Result<SolarShadowResult, String> {
    if req.samples.is_empty() || req.samples.len() > MAX_SAMPLES {
        return Err("solar shadow analysis requires 1..50000 sample points".into());
    }
    if req.sun_steps.is_empty() || req.sun_steps.len() > MAX_SUN_STEPS {
        return Err("solar shadow analysis requires 1..8784 sun steps".into());
    }
    let mut total_tris = 0usize;
    let mut accel = Vec::with_capacity(req.meshes.len());
    for mesh in &req.meshes {
        if !mesh.positions.len().is_multiple_of(3) || !mesh.indices.len().is_multiple_of(3) {
            return Err(format!("shadow mesh {} has misaligned positions/indices", mesh.id));
        }
        let vcount = mesh.positions.len() / 3;
        let tcount = mesh.indices.len() / 3;
        total_tris = total_tris.checked_add(tcount).ok_or("shadow triangle overflow")?;
        if total_tris > MAX_TRIANGLES {
            return Err("shadow mesh budget (500,000 triangles) exceeded".into());
        }
        let mut tris = Vec::with_capacity(tcount);
        for tri in mesh.indices.chunks_exact(3) {
            let mut pts = [[0.0; 3]; 3];
            for (k, &idx) in tri.iter().enumerate() {
                if (idx as usize) >= vcount {
                    return Err("shadow mesh index out of range".into());
                }
                let p = [
                    mesh.positions[idx as usize * 3],
                    mesh.positions[idx as usize * 3 + 1],
                    mesh.positions[idx as usize * 3 + 2],
                ];
                if !p.iter().all(|v| v.is_finite()) {
                    return Err("nonfinite shadow mesh vertex".into());
                }
                pts[k] = p;
            }
            tris.push(pts);
        }
        if !tris.is_empty() {
            accel.push(AccelMesh::new(mesh.role, tris));
        }
    }

    let mut steps = Vec::with_capacity(req.sun_steps.len());
    let mut total_possible = 0.0;
    for s in &req.sun_steps {
        if !s.direction_enu.iter().all(|v| v.is_finite()) || !s.weight_hours.is_finite() || s.weight_hours <= 0.0 {
            return Err("invalid sun vector or weight_hours".into());
        }
        let d = unit(s.direction_enu).ok_or("zero-length sun vector")?;
        if d[2] > 0.0 {
            total_possible += s.weight_hours;
            let inv = [
                if d[0].abs() < 1e-12 { 0.0 } else { 1.0 / d[0] },
                if d[1].abs() < 1e-12 { 0.0 } else { 1.0 / d[1] },
                if d[2].abs() < 1e-12 { 0.0 } else { 1.0 / d[2] },
            ];
            steps.push((d, inv, s.weight_hours));
        }
    }

    // Bounds every sum below: no sample exceeds it, no owner has more samples.
    if !(total_possible * req.samples.len() as f64).is_finite() {
        return Err("sun step weight_hours are too large to add up".into());
    }

    let mut results = Vec::with_capacity(req.samples.len());
    let mut owner_order: Vec<(String, ShadowCasterRole)> = Vec::new();
    let mut owner_map: HashMap<(String, ShadowCasterRole), OwnerAccum> = HashMap::new();

    for sample in &req.samples {
        if !sample.position.iter().all(|v| v.is_finite()) || !sample.normal.iter().all(|v| v.is_finite()) {
            return Err("nonfinite solar sample position or normal".into());
        }
        let n = unit(sample.normal).ok_or("zero-length solar sample normal")?;
        let orig = [sample.position[0] + n[0] * 1e-3, sample.position[1] + n[1] * 1e-3, sample.position[2] + n[2] * 1e-3];

        let (mut base_h, mut prop_h, mut terr_h, mut neigh_h, mut subj_h, mut poss_h) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        for &(dir, inv, w) in &steps {
            if n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2] <= 1e-6 { continue; }
            poss_h += w;
            let hit_terrain = hit_any_in_role(orig, dir, inv, &accel, ShadowCasterRole::Terrain);
            let hit_neighbor = !hit_terrain && hit_any_in_role(orig, dir, inv, &accel, ShadowCasterRole::Neighbor);
            let blocked_context = hit_terrain || hit_neighbor;
            let hit_subject = !blocked_context && hit_any_in_role(orig, dir, inv, &accel, ShadowCasterRole::Subject);

            if hit_terrain { terr_h += w; }
            else if hit_neighbor { neigh_h += w; }

            if !blocked_context {
                base_h += w;
                if hit_subject { subj_h += w; } else { prop_h += w; }
            }
        }
        let lost = (base_h - prop_h).max(0.0);
        results.push(SampleShadowResult {
            id: sample.id.clone(),
            owner_id: sample.owner_id.clone(),
            owner_role: sample.owner_role,
            baseline_sun_hours: base_h,
            proposed_sun_hours: prop_h,
            sun_hours_lost: lost,
            terrain_blocked_hours: terr_h,
            neighbor_blocked_hours: neigh_h,
            subject_blocked_hours: subj_h,
            possible_sun_hours: poss_h,
        });
        let key = (sample.owner_id.clone(), sample.owner_role);
        let entry = owner_map.entry(key.clone()).or_insert_with(|| {
            owner_order.push(key);
            OwnerAccum::default()
        });
        entry.count += 1;
        entry.sum_base += base_h;
        entry.sum_prop += prop_h;
        entry.max_lost = entry.max_lost.max(lost);
        entry.sum_lost += lost;
    }

    let threshold = req.max_allowed_neighbor_loss_hours;
    let owners = owner_order.into_iter().map(|(id, role)| {
        let acc = &owner_map[&(id.clone(), role)];
        let c = acc.count as f64;
        OwnerShadowSummary {
            owner_id: id,
            owner_role: role,
            sample_count: acc.count,
            avg_baseline_sun_hours: acc.sum_base / c,
            avg_proposed_sun_hours: acc.sum_prop / c,
            max_sun_hours_lost: acc.max_lost,
            avg_sun_hours_lost: acc.sum_lost / c,
            exceeds_threshold: role == ShadowCasterRole::Neighbor && threshold.is_some_and(|t| acc.max_lost > t),
        }
    }).collect();

    Ok(SolarShadowResult {
        samples: results,
        owners,
        total_sun_steps: steps.len(),
        total_possible_hours: total_possible,
    })
}

#[cfg(test)]
#[path = "solar_shadow_tests.rs"]
mod tests;
