// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native timing windows. Cold mode skips preparatory scans; it does not purge
//! the OS file cache. Use a new process for each single-fixture measurement.

use std::time::Instant;
use ifc_lite_core::build_entity_index;
use ifc_lite_geometry::csg::reset_csg_census;
use ifc_lite_processing::{process_geometry, ProcessingStats};
use super::probe::{summarize_census, CensusSummary, Probe};
use super::{fingerprint, phase_timings, result_cache};

#[derive(Clone, Copy)]
pub(super) struct TimingMode {
    pub(super) cold: bool,
    pub(super) precise_phases: bool,
}

pub(super) struct ColdTiming {
    pub(super) file_read_ms: f64,
    pub(super) full_load_wall_ms: f64,
}

pub(super) fn validate_cold(cold: bool, iters: usize, fixtures: usize) -> Result<(), &'static str> {
    if cold && (iters != 1 || fixtures != 1) {
        Err("--cold requires --iters 1 and exactly one fixture; launch a new process for every measurement")
    } else {
        Ok(())
    }
}

/// Why a fixture produced no measurement.
pub(super) enum RunError {
    /// The file could not be read.
    Unreadable(std::io::Error),
    /// `--precise-phases` was asked for and the pipeline published none.
    MissingPhaseTimings,
    /// Zero iterations were asked for, so there is no run to report.
    NoRuns,
}

/// The iteration kept as best-of-N. Everything reported per run comes from
/// this one iteration, so the stats, census and fingerprint describe the same
/// pass.
pub(super) struct Kept {
    pub(super) total_ms: f64,
    pub(super) stats: ProcessingStats,
    pub(super) phase_timings: Option<phase_timings::Timings>,
    pub(super) census: Option<CensusSummary>,
    pub(super) result_fingerprint: Option<String>,
    /// `ModelMetadata::entity_count` of the pass, in warm and cold mode alike.
    pub(super) entities: usize,
}

/// Keep `candidate` when it is at least as fast as the run kept so far (ties
/// go to the later run).
pub(super) fn keep_best(kept: &mut Option<Kept>, candidate: Kept) {
    if kept.as_ref().is_none_or(|k| candidate.total_ms <= k.total_ms) {
        *kept = Some(candidate);
    }
}

pub(super) fn run(
    path: &str,
    iters: usize,
    want_census: bool,
    want_fingerprint: bool,
    want_result_fingerprint: bool,
    mode: TimingMode,
    cache: Option<&result_cache::CacheArgs>,
) -> Result<Probe, RunError> {
    let TimingMode { cold, precise_phases } = mode;
    let read_started = Instant::now();
    let content = std::fs::read(path).map_err(RunError::Unreadable)?;
    let file_read_ms = read_started.elapsed().as_secs_f64() * 1e3;
    let file_mb = content.len() as f64 / 1.048_576e6;

    // Isolated scan: build_entity_index alone times the pure structural scan
    // that the pipeline otherwise folds into entity_scan_ms. Best-of-3.
    let mut index_build_ms = f64::INFINITY;
    for _ in 0..if cold { 0 } else { 3 } {
        let t = Instant::now();
        let idx = build_entity_index(&content);
        let ms = t.elapsed().as_secs_f64() * 1e3;
        // Read after the clock stops: keeps the scan live without timing its drop.
        std::hint::black_box(&idx);
        index_build_ms = index_build_ms.min(ms);
    }

    // Full pipeline, best-of-N by measured total time. Census (if requested) is
    // drained from the run that was kept, so the op counts match the timing.
    let recorder = precise_phases.then(phase_timings::Recorder::new);
    let mut kept: Option<Kept> = None;
    let mut all_totals_ms = Vec::with_capacity(iters);
    let mut all_wall_ms = Vec::with_capacity(iters);
    let mut fingerprints = want_fingerprint.then(Vec::new);
    let mut cache_report = None;
    for _ in 0..iters {
        if want_census {
            reset_csg_census();
        }
        let started = Instant::now();
        let mut phase_timings = None;
        let result = match cache {
            Some(args) => {
                let (result, report) = result_cache::process(&content, args);
                cache_report = Some(report);
                result
            }
            None => match &recorder {
                Some(recorder) => {
                    let (result, timings) = recorder.measure(|| process_geometry(&content));
                    phase_timings = timings;
                    result
                }
                None => process_geometry(&content),
            },
        };
        all_wall_ms.push(started.elapsed().as_secs_f64() * 1e3);
        if precise_phases && phase_timings.is_none() {
            return Err(RunError::MissingPhaseTimings);
        }
        if let Some(hashes) = &mut fingerprints {
            hashes.push(fingerprint::mesh_fingerprint(&result.meshes));
        }
        let total_ms = phase_timings.map_or(result.stats.total_time_ms as f64, |t| phase_timings::ms(t.total_ns));
        all_totals_ms.push(total_ms);
        keep_best(&mut kept, Kept {
            total_ms,
            census: want_census.then(summarize_census),
            result_fingerprint: want_result_fingerprint
                .then(|| ifc_lite_processing::result_fingerprint(&result, true)),
            entities: result.metadata.entity_count,
            phase_timings,
            stats: result.stats,
        });
    }
    let kept = kept.ok_or(RunError::NoRuns)?;

    Ok(Probe {
        path: path.to_string(),
        file_mb,
        entities: kept.entities,
        index_build_ms: (!cold).then_some(index_build_ms),
        cold_timing: cold.then(|| ColdTiming {
            file_read_ms, full_load_wall_ms: file_read_ms + all_wall_ms[0],
        }),
        stats: kept.stats,
        phase_timings: kept.phase_timings,
        all_totals_ms,
        all_wall_ms,
        fingerprints,
        census: kept.census,
        cache_report,
        result_fingerprint: kept.result_fingerprint,
    })
}

#[cfg(test)]
mod tests {
    use super::validate_cold;

    #[test]
    fn cold_rejects_repetition_or_multiple_fixtures() {
        assert!(validate_cold(true, 1, 1).is_ok());
        assert!(validate_cold(true, 3, 1).is_err());
        assert!(validate_cold(true, 1, 2).is_err());
        assert!(validate_cold(true, 1, 0).is_err());
        assert!(validate_cold(false, 3, 6).is_ok());
    }
}
