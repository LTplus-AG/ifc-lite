// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in capture of compact GPU parametric descriptors paired with exact CPU
//! kernel reference metrics (`gpu_parametric_capture` feature, zero cost when off).

#[path = "gpu_parametric_extract.rs"]
mod extract;
pub(crate) use extract::extract_parametric_spec;
pub use extract::measure_cpu_mesh;

use crate::extrusion_generic::{is_approximately_circular_profile, profile_has_extreme_aspect_ratio};
use crate::processors::extrusion::extrusion_local_transform;
use crate::processors::extrusion::plan::ExtrusionPlan;
use crate::processors::swept::{RevolvedPlan, SurfaceCurveSweepPlan, SweptDiskPlan};
use crate::profile::Profile2D;
use crate::Mesh;
use nalgebra::Matrix4;
use serde::Serialize;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, Serialize)]
#[repr(u32)]
pub enum GpuParametricKind {
    Rectangle = 0, RectangleHollow = 1, RoundedRectangle = 2, Circle = 3, CircleHollow = 4,
    Ellipse = 5, IShape = 6, AsymmetricIShape = 7, LShape = 8, UShape = 9,
    TShape = 10, CShape = 11, ZShape = 12, Trapezium = 13,
}

#[derive(Debug, Clone)]
pub(crate) struct ParametricProfileSpec {
    pub(crate) kind: GpuParametricKind,
    pub(crate) params: [f64; 8],
    pub(crate) pos_2d: Matrix4<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CpuRefMetrics {
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub signed_volume: f64,
    pub open_edges: usize,
    pub non_manifold_edges: usize,
    pub outward_normal_ratio: f64,
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub cpu_eval_ns: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type")]
pub enum CapturedGpuItem {
    ParametricExtrusion {
        entity_id: u32,
        profile_name: String,
        kind: u32,
        params: [f32; 8],
        depth: f32,
        transform: [f64; 12],
        cpu: CpuRefMetrics,
    },
    ArbitraryExtrusion {
        entity_id: u32,
        profile_name: String,
        regions: Vec<CapturedArbRegion>,
        depth: f32,
        transform: [f64; 12],
        cpu: CpuRefMetrics,
    },
    SweptDisk {
        entity_id: u32,
        runs: Vec<CapturedSweptRun>,
        radius: f32,
        inner_radius: f32,
        segments: u32,
        transform: [f64; 12],
        cpu: CpuRefMetrics,
    },
    Revolved {
        entity_id: u32,
        regions: Vec<CapturedArbRegion>,
        axis_location: [f32; 3],
        axis_direction: [f32; 3],
        angle: f32,
        full_circle: bool,
        segments: u32,
        transform: [f64; 12],
        cpu: CpuRefMetrics,
    },
    SurfaceSweep {
        entity_id: u32,
        regions: Vec<CapturedArbRegion>,
        points: Vec<f32>,
        tangents: Option<Vec<f32>>,
        roll_mode: String,
        roll_vector: Option<[f32; 3]>,
        roll_normals: Option<Vec<f32>>,
        transform: [f64; 12],
        cpu: CpuRefMetrics,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct CapturedArbRegion {
    pub outer: Vec<f32>,
    pub holes: Vec<Vec<f32>>,
    pub skip_caps: bool,
    pub smooth_radial: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CapturedSweptRun {
    pub points: Vec<f32>,
    pub u_axes: Option<Vec<f32>>,
    pub v_axes: Option<Vec<f32>>,
    pub closed: bool,
}

static CAPTURED: Mutex<Vec<CapturedGpuItem>> = Mutex::new(Vec::new());

pub fn clear_captured() {
    if let Ok(mut g) = CAPTURED.lock() { g.clear(); }
}

pub fn take_captured() -> Vec<CapturedGpuItem> {
    CAPTURED.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default()
}

fn mat4_to_affine3x4(m: &Matrix4<f64>) -> [f64; 12] {
    [
        m[(0, 0)], m[(0, 1)], m[(0, 2)], m[(0, 3)],
        m[(1, 0)], m[(1, 1)], m[(1, 2)], m[(1, 3)],
        m[(2, 0)], m[(2, 1)], m[(2, 2)], m[(2, 3)],
    ]
}

fn profile_to_region(p: &Profile2D) -> CapturedArbRegion {
    let mut outer = Vec::with_capacity(p.outer.len() * 2);
    let (mut cx, mut cy) = (0.0f64, 0.0f64);
    for pt in &p.outer {
        outer.push(pt.x as f32); outer.push(pt.y as f32);
        cx += pt.x; cy += pt.y;
    }
    let smooth_radial = !p.outer.is_empty()
        && is_approximately_circular_profile(&p.outer, cx / p.outer.len() as f64, cy / p.outer.len() as f64);
    let holes = p.holes.iter().map(|h| {
        let mut v = Vec::with_capacity(h.len() * 2);
        for pt in h { v.push(pt.x as f32); v.push(pt.y as f32); }
        v
    }).collect();
    CapturedArbRegion {
        outer, holes,
        skip_caps: profile_has_extreme_aspect_ratio(&p.outer),
        smooth_radial,
    }
}

pub(crate) fn record_extrusion(plan: &ExtrusionPlan, scale: f64, mesh: &Mesh, eval_ns: u64) {
    let ExtrusionPlan::Regions {
        source_id, regions, direction, depth, position, parametric_spec, profile_type_name, ..
    } = plan else { return };
    if mesh.indices.is_empty() { return; }
    let cpu = measure_cpu_mesh(mesh, eval_ns);
    let base_m = Matrix4::new_scaling(scale)
        * position.unwrap_or_else(Matrix4::identity)
        * extrusion_local_transform(direction, *depth).unwrap_or_else(Matrix4::identity);

    let item = if let Some(spec) = parametric_spec {
        CapturedGpuItem::ParametricExtrusion {
            entity_id: *source_id,
            profile_name: profile_type_name.clone(),
            kind: spec.kind as u32,
            params: spec.params.map(|v| v as f32),
            depth: *depth as f32,
            transform: mat4_to_affine3x4(&(base_m * spec.pos_2d)),
            cpu,
        }
    } else {
        CapturedGpuItem::ArbitraryExtrusion {
            entity_id: *source_id,
            profile_name: profile_type_name.clone(),
            regions: regions.iter().map(profile_to_region).collect(),
            depth: *depth as f32,
            transform: mat4_to_affine3x4(&base_m),
            cpu,
        }
    };
    if let Ok(mut g) = CAPTURED.lock() { g.push(item); }
}

pub(crate) fn record_swept_disk(plan: &SweptDiskPlan, scale: f64, mesh: &Mesh, eval_ns: u64) {
    if mesh.indices.is_empty() { return; }
    let item = CapturedGpuItem::SweptDisk {
        entity_id: 0,
        runs: plan.capture_runs(),
        radius: plan.radius as f32,
        inner_radius: plan.inner_radius.unwrap_or(0.0) as f32,
        segments: plan.segments as u32,
        transform: mat4_to_affine3x4(&Matrix4::new_scaling(scale)),
        cpu: measure_cpu_mesh(mesh, eval_ns),
    };
    if let Ok(mut g) = CAPTURED.lock() { g.push(item); }
}

pub(crate) fn record_revolved(plan: &RevolvedPlan, scale: f64, mesh: &Mesh, eval_ns: u64) {
    if mesh.indices.is_empty() { return; }
    let Some((regions, pos_m, axis_loc, axis_dir, angle, full_circle, segments)) = plan.capture_fields() else { return };
    let item = CapturedGpuItem::Revolved {
        entity_id: 0,
        regions: regions.iter().map(profile_to_region).collect(),
        axis_location: [axis_loc.x as f32, axis_loc.y as f32, axis_loc.z as f32],
        axis_direction: [axis_dir.x as f32, axis_dir.y as f32, axis_dir.z as f32],
        angle: angle as f32,
        full_circle,
        segments: segments as u32,
        transform: mat4_to_affine3x4(&(Matrix4::new_scaling(scale) * pos_m)),
        cpu: measure_cpu_mesh(mesh, eval_ns),
    };
    if let Ok(mut g) = CAPTURED.lock() { g.push(item); }
}

pub(crate) fn record_surface_sweep(plan: &SurfaceCurveSweepPlan, scale: f64, mesh: &Mesh, eval_ns: u64) {
    if mesh.indices.is_empty() { return; }
    let (regions, points, tangents, roll_mode, roll_vector, roll_normals) = plan.capture_fields();
    let item = CapturedGpuItem::SurfaceSweep {
        entity_id: plan.entity_id,
        regions: regions.iter().map(profile_to_region).collect(),
        points, tangents, roll_mode, roll_vector, roll_normals,
        transform: mat4_to_affine3x4(&Matrix4::new_scaling(scale)),
        cpu: measure_cpu_mesh(mesh, eval_ns),
    };
    if let Ok(mut g) = CAPTURED.lock() { g.push(item); }
}
