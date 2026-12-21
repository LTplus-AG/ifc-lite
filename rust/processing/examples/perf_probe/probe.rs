// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One fixture's measurement, and the CSG op census drained beside it.

use super::{measurement, phase_timings};
use ifc_lite_geometry::csg::take_csg_census;
use ifc_lite_processing::ProcessingStats;

/// One fixture's best-of-N measurement plus the isolated scan.
pub(super) struct Probe {
    pub(super) path: String,
    pub(super) file_mb: f64,
    pub(super) entities: usize,
    pub(super) index_build_ms: Option<f64>,
    pub(super) cold_timing: Option<measurement::ColdTiming>,
    // Best-of-N run (selected by minimum total phase duration).
    pub(super) stats: ProcessingStats,
    pub(super) all_totals_ms: Vec<f64>,
    pub(super) phase_timings: Option<phase_timings::Timings>,
    /// Full process_geometry call, including metadata after ProcessingStats closes.
    pub(super) all_wall_ms: Vec<f64>,
    pub(super) fingerprints: Option<Vec<String>>,
    pub(super) census: Option<CensusSummary>,
    pub(super) cache_report: Option<ifc_lite_processing::result_cache::CacheReport>,
    /// Complete-result fingerprint of the kept run (`--result-fingerprint`).
    pub(super) result_fingerprint: Option<String>,
}

/// Aggregate of the always-on CSG op census for one run.
#[derive(Default)]
pub(super) struct CensusSummary {
    pub(super) subtract: u64,
    pub(super) union: u64,
    pub(super) intersection: u64,
    pub(super) clip: u64,
    /// Sum of operand triangle counts across every recorded boolean - the real
    /// heavy-path kernel workload (analytic box clips never reach the census).
    pub(super) operand_tris: u64,
}

// CSG op codes match `CsgOpRecord.op`.
const OP_SUBTRACT: u8 = 0;
const OP_UNION: u8 = 1;
const OP_INTERSECTION: u8 = 2;
const OP_CLIP: u8 = 3;

pub(super) fn summarize_census() -> CensusSummary {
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
