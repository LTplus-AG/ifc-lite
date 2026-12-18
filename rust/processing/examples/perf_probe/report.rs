// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `perf_probe --json` output and the run's final verdict.

use super::{phase_timings, result_cache, Probe};

/// What the run prints on stdout, or why it fails (exit 1). A failed run
/// prints no JSON, so a consumer never parses a partial or empty report as a
/// measurement.
pub(super) fn finish(probes: &[Probe], missing: &[String], json: bool) -> Result<Option<String>, String> {
    if !missing.is_empty() {
        return Err(format!("fixture(s) not readable: {}", missing.join(", ")));
    }
    if probes.is_empty() {
        return Err("no fixtures measured (all missing?). Fetch with: pnpm fixtures <path>".into());
    }
    Ok(json.then(|| report(probes)))
}

fn array<T: serde::Serialize>(values: &T) -> String {
    serde_json::to_string(values).expect("serialize a JSON array of numbers or strings")
}

/// One object per fixture. The key names and order are read by
/// `scripts/perf/{ab-report,load-scoreboard-stats,instructions-report}.mjs`.
fn report(probes: &[Probe]) -> String {
    let mut out = String::from("[\n");
    for (i, p) in probes.iter().enumerate() {
        let s = &p.stats;
        let census = p
            .census
            .as_ref()
            .map(|c| {
                format!(
                    r#","csg":{{"subtract":{},"union":{},"intersection":{},"clip":{},"operandTris":{}}}"#,
                    c.subtract, c.union, c.intersection, c.clip, c.operand_tris
                )
            })
            .unwrap_or_default();
        let hashes = p.fingerprints.as_ref()
            .map(|h| format!(r#","meshFingerprintsFnv1a64":{}"#, array(h))).unwrap_or_default();
        let cache = p.cache_report.as_ref().map(result_cache::json).unwrap_or_default();
        let result_fp = p.result_fingerprint.as_ref()
            .map(|fp| format!(r#","resultFingerprint":"{fp}""#)).unwrap_or_default();
        let cold = p.cold_timing.as_ref().map(|t| format!(
            r#","fileReadMs":{:.3},"fullLoadWallMs":{:.3},"cold":true"#,
            t.file_read_ms, t.full_load_wall_ms,
        )).unwrap_or_default();
        out.push_str(&format!(
            concat!(
                "  {{",
                r#""path":{},"fileMb":{:.3},"entities":{},"meshes":{},"vertices":{},"triangles":{},"#,
                r#""indexBuildMs":{},"parseMs":{},"entityScanMs":{},"lookupMs":{},"preprocessMs":{},"#,
                r#""geometryMs":{},"facetedBrepMs":{},"totalMs":{},"allTotalsMs":{},"#,
                r#""allWallMs":{},"#,
                r#""pointCacheHits":{},"pointCacheMisses":{},"csgFailures":{},"degenerateDropped":{}{}{}{}{}{}}}"#,
            ),
            array(&p.path),
            p.file_mb,
            p.entities,
            s.total_meshes,
            s.total_vertices,
            s.total_triangles,
            p.index_build_ms.map(|ms| format!("{ms:.2}")).unwrap_or_else(|| "null".into()),
            p.phase_timings.map_or(s.parse_time_ms as f64, |t| phase_timings::ms(t.parse_ns)),
            p.phase_timings.map_or(s.entity_scan_time_ms as f64, |t| phase_timings::ms(t.scan_ns)),
            p.phase_timings.map_or(s.lookup_time_ms as f64, |t| phase_timings::ms(t.lookup_ns)),
            p.phase_timings.map_or(s.preprocess_time_ms as f64, |t| phase_timings::ms(t.preprocess_ns)),
            p.phase_timings.map_or(s.geometry_time_ms as f64, |t| phase_timings::ms(t.geometry_ns)),
            s.faceted_brep_time_ms,
            p.phase_timings.map_or(s.total_time_ms as f64, |t| phase_timings::ms(t.total_ns)),
            array(&p.all_totals_ms),
            array(&p.all_wall_ms),
            s.point_cache_hits,
            s.point_cache_misses,
            s.total_csg_failures,
            s.degenerate_triangles_dropped,
            census,
            hashes,
            cold,
            cache,
            result_fp,
        ));
        out.push_str(if i + 1 < probes.len() { ",\n" } else { "\n" });
    }
    out.push(']');
    out
}

#[cfg(test)]
mod tests {
    use super::finish;
    use crate::Probe;
    use ifc_lite_processing::ProcessingStats;

    fn probe(path: &str) -> Probe {
        Probe {
            path: path.to_string(),
            file_mb: 1.0,
            entities: 2,
            index_build_ms: Some(0.25),
            cold_timing: None,
            stats: ProcessingStats::default(),
            all_totals_ms: vec![2.0, 1.5],
            phase_timings: None,
            all_wall_ms: vec![2.5, 2.0],
            fingerprints: Some(vec!["00ff".into(), "00ff".into()]),
            census: None,
            cache_report: None,
            result_fingerprint: None,
        }
    }

    #[test]
    fn nothing_measured_fails_without_printing_json() {
        assert!(finish(&[], &[], true).is_err());
        assert!(finish(&[], &[], false).is_err());
    }

    #[test]
    fn a_missing_explicit_fixture_fails_the_run() {
        let error = finish(&[probe("a.ifc")], &["b.ifc".into()], true).unwrap_err();
        assert!(error.contains("b.ifc"), "{error}");
    }

    #[test]
    fn the_report_is_json_with_the_stable_keys() {
        let out = finish(&[probe("a \"quoted\" path.ifc"), probe("b.ifc")], &[], true)
            .expect("two fixtures measured")
            .expect("--json asked for");
        let rows: serde_json::Value = serde_json::from_str(&out).expect("valid JSON");
        let rows = rows.as_array().expect("an array");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["path"], "a \"quoted\" path.ifc");
        assert_eq!(rows[0]["allTotalsMs"], serde_json::json!([2.0, 1.5]));
        assert_eq!(rows[0]["allWallMs"], serde_json::json!([2.5, 2.0]));
        assert_eq!(rows[0]["meshFingerprintsFnv1a64"], serde_json::json!(["00ff", "00ff"]));
        assert_eq!(rows[0]["indexBuildMs"], 0.25);
        assert_eq!(finish(&[probe("a.ifc")], &[], false), Ok(None));
    }
}
