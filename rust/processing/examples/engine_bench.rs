// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native ifc-lite benchmark driver for cross-engine comparison (`scripts/perf/engine-bench.mjs`).
//!
//! Runs `ifc_lite_processing::process` with `ProcessingRequest::full_pass()` at
//! a configurable rayon thread count, applies the canonical 5-type exclude set,
//! and emits one JSON line per iteration (cold / warm) plus optional untimed
//! volume verification in m^3.

use ifc_lite_processing::{process, MeshData, ProcessingRequest};
use rustc_hash::FxHashMap;
use serde::Serialize;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::Path;
use std::time::Instant;

const EXCLUDE_TYPES: &[&str] = &[
    "IfcOpeningElement",
    "IfcOpeningStandardCase",
    "IfcSpace",
    "IfcBuilding",
    "IfcBuildingStorey",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunRow {
    engine: String,
    version: String,
    threads: usize,
    file: String,
    size_bytes: usize,
    mode: String,
    iter: usize,
    t_parse_ms: f64,
    t_query_ms: f64,
    t_geom_ms: f64,
    t_total_ms: f64,
    products: usize,
    product_ids: Option<Vec<u32>>,
    vertices: usize,
    triangles: usize,
    volume_m3: Option<f64>,
    walls: usize,
    slabs: usize,
    by_type: BTreeMap<String, usize>,
}

struct CliArgs {
    file: String,
    threads: usize,
    iters: usize,
    warmup: usize,
    compute_volume: bool,
    mode_label: Option<String>,
}

fn parse_args() -> CliArgs {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut file = None;
    let mut threads = 1usize;
    let mut iters = 1usize;
    let mut warmup = 0usize;
    let mut compute_volume = false;
    let mut mode_label = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--threads" => {
                i += 1;
                threads = args.get(i).and_then(|v| v.parse().ok()).filter(|&n| n >= 1)
                    .unwrap_or_else(|| usage("--threads needs a positive integer"));
            }
            "--iters" => {
                i += 1;
                iters = args.get(i).and_then(|v| v.parse().ok()).filter(|&n| n >= 1)
                    .unwrap_or_else(|| usage("--iters needs a positive integer"));
            }
            "--warmup" => {
                i += 1;
                warmup = args.get(i).and_then(|v| v.parse().ok())
                    .unwrap_or_else(|| usage("--warmup needs a non-negative integer"));
            }
            "--volume" => compute_volume = true,
            "--mode" => {
                i += 1;
                mode_label = args.get(i).cloned();
            }
            other if other.starts_with("--") => usage(&format!("unknown flag: {other}")),
            other => {
                if file.is_some() {
                    usage("pass exactly one IFC file path");
                }
                file = Some(other.to_string());
            }
        }
        i += 1;
    }
    CliArgs {
        file: file.unwrap_or_else(|| usage("missing IFC file path")),
        threads,
        iters,
        warmup,
        compute_volume,
        mode_label,
    }
}

fn usage(msg: &str) -> ! {
    eprintln!("engine_bench: {msg}");
    eprintln!("usage: engine_bench <file.ifc> [--threads N] [--iters K] [--warmup W] [--volume] [--mode cold|warm]");
    std::process::exit(2);
}

fn is_excluded(ifc_type: &str) -> bool {
    EXCLUDE_TYPES.iter().any(|t| t.eq_ignore_ascii_case(ifc_type))
}

fn compute_product_volume_m3(meshes: &[&MeshData]) -> f64 {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut has_verts = false;
    for m in meshes {
        let o = m.origin;
        for c in m.positions.chunks_exact(3) {
            let x = o[0] + c[0] as f64;
            let y = o[1] + c[1] as f64;
            let z = o[2] + c[2] as f64;
            if x.is_finite() && y.is_finite() && z.is_finite() {
                min[0] = min[0].min(x);
                min[1] = min[1].min(y);
                min[2] = min[2].min(z);
                max[0] = max[0].max(x);
                max[1] = max[1].max(y);
                max[2] = max[2].max(z);
                has_verts = true;
            }
        }
    }
    if !has_verts {
        return 0.0;
    }
    let ref_pt = [
        min[0] + (max[0] - min[0]) * 0.5,
        min[1] + (max[1] - min[1]) * 0.5,
        min[2] + (max[2] - min[2]) * 0.5,
    ];
    let mut signed = 0.0f64;
    for m in meshes {
        let o = m.origin;
        let vcount = m.positions.len() / 3;
        for tri in m.indices.chunks_exact(3) {
            let (ia, ib, ic) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            if ia >= vcount || ib >= vcount || ic >= vcount {
                continue;
            }
            let ax = o[0] + m.positions[ia * 3] as f64 - ref_pt[0];
            let ay = o[1] + m.positions[ia * 3 + 1] as f64 - ref_pt[1];
            let az = o[2] + m.positions[ia * 3 + 2] as f64 - ref_pt[2];
            let bx = o[0] + m.positions[ib * 3] as f64 - ref_pt[0];
            let by = o[1] + m.positions[ib * 3 + 1] as f64 - ref_pt[1];
            let bz = o[2] + m.positions[ib * 3 + 2] as f64 - ref_pt[2];
            let cx = o[0] + m.positions[ic * 3] as f64 - ref_pt[0];
            let cy = o[1] + m.positions[ic * 3 + 1] as f64 - ref_pt[1];
            let cz = o[2] + m.positions[ic * 3 + 2] as f64 - ref_pt[2];
            let det = ax * (by * cz - bz * cy)
                - ay * (bx * cz - bz * cx)
                + az * (bx * cy - by * cx);
            if det.is_finite() {
                signed += det;
            }
        }
    }
    (signed / 6.0).abs()
}

struct MeshSummary {
    products: usize,
    product_ids: Option<Vec<u32>>,
    vertices: usize,
    triangles: usize,
    walls: usize,
    slabs: usize,
    volume_m3: Option<f64>,
    by_type: BTreeMap<String, usize>,
}

fn summarize_meshes(meshes: &[MeshData], compute_volume: bool) -> MeshSummary {
    let mut by_type: BTreeMap<String, usize> = BTreeMap::new();
    let mut by_product: FxHashMap<u32, Vec<&MeshData>> = FxHashMap::default();
    let mut vertices = 0usize;
    let mut triangles = 0usize;
    let mut walls = 0usize;
    let mut slabs = 0usize;

    for m in meshes {
        // Skip instanced type-library shapes (geometry_class == 2) and excluded types.
        if m.geometry_class == 2 || m.is_empty() || is_excluded(&m.ifc_type) {
            continue;
        }
        let entry = by_product.entry(m.express_id).or_default();
        if entry.is_empty() {
            *by_type.entry(m.ifc_type.clone()).or_default() += 1;
            match m.ifc_type.as_str() {
                "IfcWall" | "IfcWallStandardCase" | "IfcWallElementedCase" => walls += 1,
                "IfcSlab" | "IfcSlabElementedCase" => slabs += 1,
                _ => {}
            }
        }
        vertices += m.vertex_count();
        triangles += m.triangle_count();
        entry.push(m);
    }

    let volume_m3 = compute_volume.then(|| {
        let sum: f64 = by_product.values().map(|ms| compute_product_volume_m3(ms)).sum();
        (sum * 1e6).round() / 1e6
    });
    let product_ids = compute_volume.then(|| {
        let mut ids: Vec<_> = by_product.keys().copied().collect();
        ids.sort_unstable();
        ids
    });
    MeshSummary {
        products: by_product.len(),
        product_ids,
        vertices,
        triangles,
        walls,
        slabs,
        volume_m3,
        by_type,
    }
}

fn main() {
    let cli = parse_args();
    let mut pool = rayon::ThreadPoolBuilder::new().num_threads(cli.threads);
    if cli.threads == 1 {
        pool = pool.use_current_thread();
    }
    if let Err(err) = pool.build_global() {
        eprintln!("engine_bench: failed to build rayon pool: {err}");
        std::process::exit(2);
    }

    let bytes = fs::read(&cli.file).unwrap_or_else(|e| {
        eprintln!("engine_bench: cannot read {}: {e}", cli.file);
        std::process::exit(1);
    });
    let file_name = Path::new(&cli.file)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&cli.file)
        .to_string();
    let engine = if cli.threads == 1 {
        "ifclite_native_1t".to_string()
    } else {
        format!("ifclite_native_{}t", cli.threads)
    };
    let req = ProcessingRequest::full_pass();

    for _ in 0..cli.warmup {
        let _ = process(&bytes, &req, &mut ());
    }

    let mut rows = Vec::with_capacity(cli.iters);
    for iter in 0..cli.iters {
        let t0 = Instant::now();
        let result = process(&bytes, &req, &mut ());
        let wall_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let compute_vol = cli.compute_volume && iter == cli.iters - 1;
        let summary = summarize_meshes(&result.meshes, compute_vol);
        let mode = cli.mode_label.clone().unwrap_or_else(|| {
            if cli.warmup == 0 && iter == 0 {
                "cold".to_string()
            } else {
                "warm".to_string()
            }
        });
        rows.push(RunRow {
            engine: engine.clone(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            threads: cli.threads,
            file: file_name.clone(),
            size_bytes: bytes.len(),
            mode,
            iter,
            t_parse_ms: result.stats.parse_time_ms as f64,
            t_query_ms: 0.0,
            t_geom_ms: result.stats.geometry_time_ms as f64,
            t_total_ms: wall_ms,
            products: summary.products,
            product_ids: summary.product_ids,
            vertices: summary.vertices,
            triangles: summary.triangles,
            volume_m3: summary.volume_m3,
            walls: summary.walls,
            slabs: summary.slabs,
            by_type: summary.by_type,
        });
    }

    println!("{}", serde_json::to_string(&rows).expect("serialize rows"));
}
