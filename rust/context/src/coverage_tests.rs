/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
use super::*;
use serde_json::json;

fn request(candidates: serde_json::Value) -> CoverageRequest {
    serde_json::from_value(json!({
        "bounds": [8.54,47.37,8.55,47.38], "compatibilityKey":"verified:LN02:terrain-v1",
        "candidates":candidates
    })).unwrap()
}
fn source(id: &str, state: &str, key: &str, regions: Vec<Bounds>) -> serde_json::Value {
    json!({"sourceId":id,"state":state,"compatibilityKey":key,"regions":regions})
}
fn area(bounds: Bounds) -> f64 { (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]) }

#[test]
fn received_hole_retains_baseline_and_patches_partition_aoi() {
    // P3: complete west/east strips leave an actual no-data hole in between.
    let req = request(json!([source("regional", "complete", "verified:LN02:terrain-v1", vec![
        [8.53,47.36,8.543,47.39], [8.547,47.36,8.56,47.39]
    ])]));
    let result = plan_coverage(&req).unwrap();
    assert!(!result.complete);
    assert_eq!(result.patches.len(), 3);
    assert!(result.patches[1].source_id.is_none());
    assert!((result.patches.iter().map(|p| area(p.bounds)).sum::<f64>() - area(req.bounds)).abs() < 1e-15);
    for (i, a) in result.patches.iter().enumerate() {
        assert!(contains(req.bounds, a.bounds));
        for b in &result.patches[i + 1..] { assert!(intersection(a.bounds, b.bounds).is_none()); }
        if a.source_id.is_some() {
            assert!(req.candidates[0].regions.iter().any(|r| contains(*r, a.bounds)));
        }
    }
}
#[test]
fn partial_unknown_and_incompatible_responses_never_mask_baseline() {
    let regions = vec![[8.54,47.37,8.55,47.38]];
    let req = request(json!([
        source("partial", "partial", "verified:LN02:terrain-v1", regions.clone()),
        source("unknown", "unknown", "verified:LN02:terrain-v1", regions.clone()),
        source("wrong-datum", "complete", "ellipsoid", regions)
    ]));
    let result = plan_coverage(&req).unwrap();
    assert!(!result.complete);
    assert_eq!(result.patches.len(), 1);
    assert!(result.patches[0].source_id.is_none());
}
#[test]
fn ordered_complete_sources_fill_only_their_received_regions() {
    let req = request(json!([
        source("regional", "complete", "verified:LN02:terrain-v1", vec![[8.54,47.37,8.545,47.38]]),
        source("baseline-received", "complete", "verified:LN02:terrain-v1", vec![[8.54,47.37,8.55,47.38]])
    ]));
    let result = plan_coverage(&req).unwrap();
    assert!(result.complete);
    assert_eq!(result.patches[0].source_id.as_deref(), Some("regional"));
    assert_eq!(result.patches[1].source_id.as_deref(), Some("baseline-received"));
}
#[test]
fn limits_refuse_whole_plan_and_dateline_never_becomes_global_mask() {
    let mut req = request(json!([]));
    req.bounds = [179.9,-1.0,-179.9,1.0];
    assert!(plan_coverage(&req).unwrap_err().contains("antimeridian"));
    req.bounds = [8.54,47.37,8.55,47.38];
    req.candidates = serde_json::from_value(json!([source("many", "complete", "verified:LN02:terrain-v1", vec![req.bounds; 257])])).unwrap();
    assert!(plan_coverage(&req).unwrap_err().contains("region budget"));
    let regions = (0..65).map(|i| {
        let t = i as f64 / 100.0;
        [8.54 + t * 0.01, 47.37 + t * 0.01, 8.55, 47.38]
    }).collect();
    req.candidates = serde_json::from_value(json!([source("grid", "complete", "verified:LN02:terrain-v1", regions)])).unwrap();
    assert!(plan_coverage(&req).unwrap_err().contains("partition budget"));
}
#[test]
fn boundary_rejects_invalid_evidence_and_preserves_explicit_baseline_gap() {
    let json = r#"{"bounds":[8.54,47.37,8.55,47.38],"compatibilityKey":"a","candidates":[]}"#;
    let result: serde_json::Value = serde_json::from_str(&plan_coverage_json(json).unwrap()).unwrap();
    assert_eq!(result["patches"][0]["sourceId"], serde_json::Value::Null);
    assert_eq!(result["complete"], false);
    assert!(plan_coverage_json(&" ".repeat(128 * 1024 + 1)).is_err());
    assert!(plan_coverage_json(&json.replace("\"candidates\":[]", "\"catalogBounds\":[]")).is_err());
}
