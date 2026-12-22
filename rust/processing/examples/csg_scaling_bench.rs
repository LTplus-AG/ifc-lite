// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rung-1 native CSG core-scaling microbench.
//!
//! Question it answers: does across-element exact CSG (void cutting) scale with
//! CPU cores on native? This isolates the CSG subtract from decode/parse/extrude
//! — the §12 single-controller post-mortem found the pipeline DECODE-dominated,
//! but it measured the cheap BSP kernel a month before the pure-Rust exact
//! kernel landed. If this rung shows the exact kernel scales, the wasm-threaded
//! build (rung 2) is worth measuring; if it doesn't even scale natively, stop.
//!
//! Method (no synthetic data — the corpus is REAL):
//!   1. Drive the native pipeline once on a real IFC model. The `csg_capture`
//!      feature records the (host, cutters) of every kernel subtract.
//!   2. Drain that corpus. Decode/parse/extrude are now OUT of the timed path.
//!   3. Replay the corpus through the production CSG path (`ClippingProcessor`)
//!      under scoped rayon pools of 1, 2, 4, 8, … threads.
//!   4. Report wall time, speedup, efficiency, and check that every thread
//!      count produces the same total output triangle-index count (the kernel
//!      is order-independent). A mismatch exits 1 after the table.
//!
//! Run:
//!   cargo run --profile profiling -p ifc-lite-processing \
//!     --example csg_scaling_bench --features csg-capture \
//!     -- tests/models/ara3d/C20-Institute-Var-2.ifc
//!   (or set CSG_BENCH_FIXTURE / CSG_BENCH_ITERS, a positive integer)
//! `profiling` keeps `panic = "unwind"`, so the pipeline's per-element panic
//! isolation still fires during capture; `release` aborts on the first panic.
//! An unreadable fixture or a model with no void cuts exits 1.

use ifc_lite_geometry::csg::ClippingProcessor;
use ifc_lite_geometry::csg_capture::{drain, CapturedCsgJob};
use ifc_lite_geometry::mesh::Mesh;
use ifc_lite_processing::process_geometry;
use rayon::prelude::*;
use std::process::ExitCode;
use std::time::Instant;

#[path = "csg_scaling_bench/sweep.rs"]
mod sweep;

use sweep::{fixture_arg, iterations, speedup};

/// Replay ONE captured job through the production CSG path. Returns the output
/// triangle-index count — a deterministic fingerprint of the work performed.
fn replay(job: &CapturedCsgJob) -> usize {
    let csg = ClippingProcessor::new();
    job.replay(&csg)
        .into_mesh()
        .map_or(0, |m| m.indices.len())
}

fn run_pool(jobs: &[CapturedCsgJob], threads: usize) -> (u128, usize) {
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .expect("build rayon pool");
    let t = Instant::now();
    let fingerprint = pool.install(|| jobs.par_iter().map(replay).sum::<usize>());
    (t.elapsed().as_micros(), fingerprint)
}

fn main() -> ExitCode {
    let fixture = match fixture_arg(std::env::args().skip(1)) {
        Ok(fixture) => fixture,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    let fixture = fixture
        .or_else(|| std::env::var("CSG_BENCH_FIXTURE").ok())
        .unwrap_or_else(|| "tests/models/ara3d/C20-Institute-Var-2.ifc".to_string());
    let iters = match iterations(std::env::var("CSG_BENCH_ITERS").ok().as_deref()) {
        Ok(iters) => iters,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };

    // Bytes, not a String: IFC files are not always UTF-8 (Latin-1 strings
    // from older exporters), and the pipeline reads raw bytes.
    let content = match std::fs::read(&fixture) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("cannot read fixture {fixture}: {e}");
            eprintln!("  (run `pnpm fixtures` or pass a path / CSG_BENCH_FIXTURE)");
            return ExitCode::FAILURE;
        }
    };

    let max_threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8);
    println!("fixture: {fixture} ({:.1} MB)", content.len() as f64 / 1e6);
    println!("host cores (available_parallelism): {max_threads}");

    // --- Phase 1: capture the real CSG corpus (untimed) ---
    println!("\n[capture] driving native pipeline once to record real void-cut jobs…");
    let cap_t = Instant::now();
    ifc_lite_geometry::csg_capture::set_enabled(true);
    let _ = process_geometry(&content);
    ifc_lite_geometry::csg_capture::set_enabled(false);
    let cap_ms = cap_t.elapsed().as_millis();
    let jobs = drain();

    if jobs.is_empty() {
        eprintln!("0 CSG jobs captured — this model has no void cuts. Try a model with openings.");
        return ExitCode::FAILURE;
    }

    // Corpus stats.
    let (mut n_single, mut n_many, mut n_cutters, mut host_tris, mut cutter_tris) = (0usize, 0usize, 0usize, 0usize, 0usize);
    for j in &jobs {
        match j {
            CapturedCsgJob::Single { host, cutter, .. } => {
                n_single += 1;
                n_cutters += 1;
                host_tris += host.indices.len() / 3;
                cutter_tris += cutter.indices.len() / 3;
            }
            CapturedCsgJob::Many { host, cutters, .. } => {
                n_many += 1;
                n_cutters += cutters.len();
                host_tris += host.indices.len() / 3;
                cutter_tris += cutters.iter().map(|c| c.indices.len() / 3).sum::<usize>();
            }
        }
    }
    let working_set_mb = jobs.iter().map(|j| match j {
        CapturedCsgJob::Single { host, cutter, .. } => mesh_bytes(host) + mesh_bytes(cutter),
        CapturedCsgJob::Many { host, cutters, .. } => mesh_bytes(host) + cutters.iter().map(mesh_bytes).sum::<usize>(),
    }).sum::<usize>() as f64 / 1e6;

    println!("[capture] full pipeline ran in {cap_ms} ms (incl. parse+decode+extrude+CSG)");

    // Optional: dump the real corpus to a blob for the in-browser (rung 2) replay.
    if let Ok(path) = std::env::var("CSG_BENCH_DUMP") {
        let blob = ifc_lite_geometry::csg_capture::serialize(&jobs);
        match std::fs::write(&path, &blob) {
            Ok(()) => println!("[dump] wrote {} jobs -> {path} ({:.1} MB)", jobs.len(), blob.len() as f64 / 1e6),
            Err(e) => eprintln!("[dump] failed to write {path}: {e}"),
        }
    }
    println!("\n=== CSG corpus (the timed working set, decode EXCLUDED) ===");
    println!("  jobs:            {} ({} batched 'many', {} single)", jobs.len(), n_many, n_single);
    println!("  total cutters:   {n_cutters}");
    println!("  host triangles:  {host_tris}");
    println!("  cutter triangles:{cutter_tris}");
    println!("  input working set: {working_set_mb:.1} MB  (L2/L3 cache caveat: a small set understates the memory cost wasm's imported-memory tax would expose)");

    // --- Phase 2: warm up + serial baseline ---
    println!("\n[warmup] one untimed serial pass…");
    let (_, baseline_fp) = run_pool(&jobs, 1);

    // --- Phase 3: thread sweep ---
    let mut thread_counts: Vec<usize> = vec![1, 2, 4, 8, max_threads];
    thread_counts.retain(|&n| n <= max_threads);
    thread_counts.sort_unstable();
    thread_counts.dedup();

    println!("\n=== scaling sweep ({iters} timed iters each, reporting MIN wall) ===");
    println!("{:>8} | {:>11} | {:>8} | {:>10} | parity", "threads", "min ms", "speedup", "efficiency");

    let mut serial_us: Option<u128> = None;
    let mut mismatched = Vec::new();
    for &n in &thread_counts {
        // one untimed warmup at this thread count
        let _ = run_pool(&jobs, n);
        let mut best = u128::MAX;
        let mut ok = true;
        for _ in 0..iters {
            let (us, fp) = run_pool(&jobs, n);
            if fp != baseline_fp {
                ok = false;
            }
            best = best.min(us);
        }
        if n == 1 {
            serial_us = Some(best);
        }
        if !ok {
            mismatched.push(n);
        }
        let ms = best as f64 / 1000.0;
        let (speedup, eff) = match speedup(serial_us, best) {
            Some(x) => (format!("{x:.2}x"), format!("{:.0}%", x / n as f64 * 100.0)),
            None => ("n/a".to_string(), "n/a".to_string()),
        };
        println!(
            "{:>8} | {:>11.1} | {:>8} | {:>10} | {}",
            n, ms, speedup, eff, if ok { "ok" } else { "MISMATCH!" }
        );
    }

    println!("\nReading: efficiency near 100% at high thread counts ⇒ exact CSG is core-scalable ⇒");
    println!("rung 2 (wasm-threaded build) is worth measuring. Efficiency collapsing toward 1/N ⇒");
    println!("the work is memory/bandwidth-bound even on native ⇒ wasm threading will not help. Gate: >=2x at max threads.");
    if mismatched.is_empty() {
        ExitCode::SUCCESS
    } else {
        eprintln!("output triangle-index count differed from the serial pass at {mismatched:?} threads");
        ExitCode::FAILURE
    }
}

fn mesh_bytes(m: &Mesh) -> usize {
    m.positions.len() * 4 + m.normals.len() * 4 + m.indices.len() * 4
}
