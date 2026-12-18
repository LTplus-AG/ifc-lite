// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `perf_probe` - one command to attribute load time across the whole native
//! pipeline (the same Rust code the browser runs through WASM), so a lever can
//! be found and re-measured instead of guessed.
//!
//! It drains the timings the pipeline already publishes
//! (`ProcessingStats.{parse,entity_scan,lookup,preprocess,geometry,total}_time_ms`,
//! the faceted-brep point cache, CSG-failure counts) plus an isolated
//! `build_entity_index` scan, and reports the parse-vs-geometry split with
//! sub-phase breakdown per fixture. It also drains the always-on CSG op census
//! (`--census`) so boolean workload is visible next to wall time.
//!
//! ```text
//! # human table (best-of-N, N=3 by default):
//! cargo run --profile profiling -p ifc-lite-processing --example perf_probe -- \
//!     tests/models/ara3d/schependomlaan.ifc --iters 5 --census
//!
//! # the default suite (every catalogued heavy fixture that is on disk):
//! cargo run --profile profiling -p ifc-lite-processing --example perf_probe -- --suite
//!
//! # machine-readable (JSON to stdout, table to stderr):
//! cargo run --profile profiling -p ifc-lite-processing --example perf_probe -- \
//!     --suite --json > /tmp/perf.json
//! ```
//!
//! Build with `--profile profiling` (release-grade opt + symbols + panic=unwind)
//! so a `samply record` on the produced binary yields a symbolized flamegraph;
//! `--features observability` additionally fills `faceted_brep_time_ms`.
//!
//! This is a measurement harness, NOT a regression gate: run on a quiet machine,
//! it already reports best-of-N to shave scheduler/GC noise, but treat single
//! runs as noisy and compare medians across runs.
//!
//! `--precise-phases --json` (build with `--features probe-phase-timings`)
//! reports fractional phase milliseconds for the live pipeline.
//!
//! `--fingerprint` checks ordered mesh payloads after timing (excludes text,
//! material definitions, UVs, textures and instancing); see `perf_probe/fingerprint.rs`.
//!
//! `--result-cache DIR [--result-cache-mode rw|ro] [--expect-cache hit|miss]`
//! (requires `--cold`) runs the pass through the native result cache and
//! reports this process's hash/read/validate/decode (hit) or live/encode/write
//! (miss) work; run it twice in fresh processes to time a warm hit.
//! `--result-fingerprint` prints the complete-result fingerprint (every field,
//! timings included) of the kept best-of-N run, so two processes' results can
//! be compared exactly.
//!
//! A missing `--suite` fixture is skipped; a missing fixture named on the
//! command line fails the run (exit 1, no JSON).
//!
//! `--single-thread` pins the rayon global pool to one worker, so the run is
//! deterministic enough to count instructions. Built with
//! `--features phase-markers` it is the per-phase instruction-count harness
//! behind `scripts/perf/instructions.sh` (#6958); its wall times are not
//! comparable with multi-threaded runs.

#[path = "perf_probe/cli.rs"]
mod cli;

#[path = "perf_probe/fingerprint.rs"]
mod fingerprint;

#[path = "perf_probe/measurement.rs"]
mod measurement;

#[path = "perf_probe/phase_timings.rs"]
mod phase_timings;

#[path = "perf_probe/report.rs"]
mod report;

#[path = "perf_probe/result_cache.rs"]
mod result_cache;

use ifc_lite_geometry::csg::take_csg_census;
use ifc_lite_processing::ProcessingStats;

/// One fixture's best-of-N measurement plus the isolated scan.
struct Probe {
    path: String,
    file_mb: f64,
    entities: usize,
    index_build_ms: Option<f64>,
    cold_timing: Option<measurement::ColdTiming>,
    // Best-of-N run (selected by minimum total phase duration).
    stats: ProcessingStats,
    all_totals_ms: Vec<f64>,
    phase_timings: Option<phase_timings::Timings>,
    /// Full process_geometry call, including metadata after ProcessingStats closes.
    all_wall_ms: Vec<f64>,
    fingerprints: Option<Vec<String>>,
    census: Option<CensusSummary>,
    cache_report: Option<ifc_lite_processing::result_cache::CacheReport>,
    /// Complete-result fingerprint of the kept run (`--result-fingerprint`).
    result_fingerprint: Option<String>,
}

/// Aggregate of the always-on CSG op census for one run.
#[derive(Default)]
struct CensusSummary {
    subtract: u64,
    union: u64,
    intersection: u64,
    clip: u64,
    /// Sum of operand triangle counts across every recorded boolean - the real
    /// heavy-path kernel workload (analytic box clips never reach the census).
    operand_tris: u64,
}

// CSG op codes match `CsgOpRecord.op`.
const OP_SUBTRACT: u8 = 0;
const OP_UNION: u8 = 1;
const OP_INTERSECTION: u8 = 2;
const OP_CLIP: u8 = 3;

fn summarize_census() -> CensusSummary {
    let mut s = CensusSummary::default();
    for r in take_csg_census() {
        match r.op {
            OP_SUBTRACT => s.subtract += 1,
            OP_UNION => s.union += 1,
            OP_INTERSECTION => s.intersection += 1,
            OP_CLIP => s.clip += 1,
            _ => {}
        }
        s.operand_tris += r.a_tris as u64 + r.b_tris as u64;
    }
    s
}


/// `part` as a percentage of `whole`, in the same unit; 0 for an empty whole.
fn pct(part: f64, whole: f64) -> f64 {
    if whole == 0.0 {
        0.0
    } else {
        part / whole * 100.0
    }
}

/// The isolated index scan as a share of the kept run's total. Fractional, so
/// a sub-millisecond scan does not read as 0%.
fn index_scan_share(index_ms: f64, stats: &ProcessingStats) -> f64 {
    pct(index_ms, stats.total_time_ms.max(1) as f64)
}

fn print_human(p: &Probe) {
    let s = &p.stats;
    let total = s.total_time_ms.max(1) as f64;
    let parse = s.parse_time_ms;
    let geom = s.geometry_time_ms;
    let tris = s.total_triangles;
    let mtris_s = if geom > 0 {
        tris as f64 / (geom as f64 / 1e3) / 1e6
    } else {
        0.0
    };
    let cache_refs = s.point_cache_hits + s.point_cache_misses;
    let hit_rate = pct(s.point_cache_hits as f64, cache_refs as f64);

    eprintln!("\n=== {} ===", p.path);
    eprintln!(
        "  {:.1} MB | {} entities | {} meshes | {} verts | {} tris | {:.2} Mtris/s (geom)",
        p.file_mb, p.entities, s.total_meshes, s.total_vertices, tris, mtris_s,
    );
    eprintln!(
        "  best total {} ms  (runs: {:?} ms)",
        s.total_time_ms, p.all_totals_ms
    );
    if let Some(hashes) = &p.fingerprints {
        eprintln!("  ordered mesh FNV-1a64 (per run): {hashes:?}");
    }
    if let Some(fp) = &p.result_fingerprint {
        eprintln!("  complete result fingerprint (sha256, timings included): {fp}");
    }
    if let Some(report) = &p.cache_report {
        result_cache::print_human(report);
    }
    eprintln!("  phase                    ms        % total");
    eprintln!("  full pipeline wall: {:?} ms (includes final metadata)", p.all_wall_ms);
    eprintln!(
        "  parse (pre-geometry)  {:>8}   {:>5.1}%",
        parse,
        pct(parse as f64, total)
    );
    if let Some(index_ms) = p.index_build_ms {
        eprintln!("    - index-scan alone  {index_ms:>8.1}   {:>5.1}%", index_scan_share(index_ms, s));
    } else {
        eprintln!("    - isolated index scan skipped (--cold)");
    }
    if let Some(cold) = &p.cold_timing {
        eprintln!("  file read {:.2} ms; full load {:.2} ms (fresh process; OS cache uncontrolled)",
            cold.file_read_ms, cold.full_load_wall_ms);
    }
    eprintln!(
        "    - entity_scan       {:>8}   {:>5.1}%",
        s.entity_scan_time_ms,
        pct(s.entity_scan_time_ms as f64, total)
    );
    eprintln!(
        "    - lookup/styles     {:>8}   {:>5.1}%",
        s.lookup_time_ms,
        pct(s.lookup_time_ms as f64, total)
    );
    eprintln!(
        "    - preprocess        {:>8}   {:>5.1}%",
        s.preprocess_time_ms,
        pct(s.preprocess_time_ms as f64, total)
    );
    eprintln!(
        "  geometry              {:>8}   {:>5.1}%",
        geom,
        pct(geom as f64, total)
    );
    if s.faceted_brep_time_ms > 0 {
        eprintln!(
            "    - faceted-brep      {:>8}   {:>5.1}%   (observability build)",
            s.faceted_brep_time_ms,
            pct(s.faceted_brep_time_ms as f64, total)
        );
    }
    if cache_refs > 0 {
        eprintln!(
            "  brep point-cache      {} hits / {} misses ({:.1}% memoized)",
            s.point_cache_hits, s.point_cache_misses, hit_rate
        );
    }
    if s.total_csg_failures > 0 {
        eprintln!(
            "  csg failures          {} across {} products",
            s.total_csg_failures, s.products_with_failures
        );
    }
    if s.degenerate_triangles_dropped > 0 {
        eprintln!(
            "  degenerate dropped    {}",
            s.degenerate_triangles_dropped
        );
    }
    if let Some(c) = &p.census {
        eprintln!(
            "  csg census            {} subtract / {} union / {} intersect / {} clip | {} operand-tris",
            c.subtract, c.union, c.intersection, c.clip, c.operand_tris
        );
    }
}

/// Catalogued public manifest fixtures worth profiling, in rough phase-stress
/// order. All are STEP `.ifc` (the probe drives `process_geometry`, the STEP
/// path; IFCX/IFC5 use a separate pipeline and would report zero here) and all
/// are fetchable with `pnpm fixtures <path>`; each is skipped silently when not
/// on disk.
const SUITE: &[&str] = &[
    "tests/models/ara3d/AC20-FZK-Haus.ifc",              // small arch
    "tests/models/various/01_Snowdon_Towers_Sample_Structural(1).ifc", // structural
    "tests/models/various/01_BIMcollab_Example_ARC.ifc", // mid arch
    "tests/models/ara3d/schependomlaan.ifc",            // arch, void-CSG, parse-heavy
    "tests/models/ara3d/ISSUE_053_20181220Holter_Tower_10.ifc", // big parse
    "tests/models/various/O-S1-BWK-BIM architectural - BIM bouwkundig.ifc", // largest
];

fn main() {
    let cli::Options {
        iters, json, census, fingerprint, cold, precise_phases, single_thread, result_fingerprint,
        cache_dir, cache_mode, expect_cache, fixtures,
    } = cli::parse(std::env::args().skip(1), SUITE).unwrap_or_else(|message| {
        eprintln!("{message}\n{}", cli::USAGE);
        std::process::exit(2);
    });

    if let Err(message) = measurement::validate_cold(cold, iters, fixtures.len()) {
        eprintln!("{message}");
        std::process::exit(2);
    }

    if precise_phases && (!cfg!(feature = "probe-phase-timings") || !json || cache_dir.is_some()) {
        eprintln!("--precise-phases requires --features probe-phase-timings, --json and a live pipeline");
        std::process::exit(2);
    }
    if cache_dir.is_some() && !cold {
        eprintln!("--result-cache requires --cold (one fixture, one iteration, a fresh process per measurement)");
        std::process::exit(2);
    }
    if let Err(message) = result_cache::validate(cache_dir.is_some(), cache_mode.is_some(), expect_cache.is_some()) {
        eprintln!("{message}");
        std::process::exit(2);
    }
    let cache = cache_dir.map(|dir| result_cache::CacheArgs {
        dir,
        mode: cache_mode.unwrap_or(ifc_lite_processing::result_cache::CacheMode::ReadWrite),
        expect: expect_cache,
    });

    if single_thread {
        if let Err(error) = rayon::ThreadPoolBuilder::new().num_threads(1).use_current_thread().build_global() {
            eprintln!("--single-thread: could not pin the rayon pool: {error}");
            std::process::exit(2);
        }
    }

    eprintln!(
        "perf_probe: {} fixture(s), best-of-{}{}{}",
        fixtures.len(),
        iters,
        if census { ", +csg-census" } else { "" },
        if single_thread { ", single-thread" } else { "" }
    );

    let mode = measurement::TimingMode { cold, precise_phases };
    let mut probes = Vec::new();
    let mut missing = Vec::new();
    for f in &fixtures {
        match measurement::run(&f.path, iters, census, fingerprint, result_fingerprint, mode, cache.as_ref()) {
            Ok(p) => {
                print_human(&p);
                probes.push(p);
            }
            Err(measurement::RunError::Unreadable(e)) => {
                eprintln!("skip {}: {e}", f.path);
                if precise_phases {
                    std::process::exit(1);
                }
                if f.explicit {
                    missing.push(f.path.clone());
                }
            }
            Err(measurement::RunError::MissingPhaseTimings) => {
                eprintln!("precise phase timings missing for {}", f.path);
                std::process::exit(1);
            }
            Err(measurement::RunError::NoRuns) => {
                eprintln!("no iterations ran for {}", f.path);
                std::process::exit(1);
            }
        }
    }

    match report::finish(&probes, &missing, json) {
        Ok(stdout) => {
            if let Some(stdout) = stdout {
                println!("{stdout}");
            }
        }
        Err(message) => {
            eprintln!("\n{message}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{index_scan_share, pct};
    use ifc_lite_processing::ProcessingStats;

    #[test]
    fn a_sub_millisecond_scan_share_is_not_truncated() {
        let stats = ProcessingStats { total_time_ms: 2, ..ProcessingStats::default() };
        assert_eq!(index_scan_share(0.5, &stats), 25.0);
        assert_eq!(pct(3.0, 0.0), 0.0);
    }
}
