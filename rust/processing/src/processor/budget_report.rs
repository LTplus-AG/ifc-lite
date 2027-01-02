// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The native run's work-budget refusal warning (#9268), beside
//! [`super::diagnostics::warn_if_dropped`]: the viewer, the TS CLI and the
//! wasm console all print one, and a native load must not be quieter.

use ifc_lite_geometry::GeometryDiagnostics;

/// The engine's name for a solid that is drawn, but only as far as its line goes: `limit` and
/// `reached` are the drawn and the authored length (#16102).
pub(super) const LENGTH_ON_LINE: &str = "length in mm of a sectioned solid on its line";

/// One line per kept refusal detail, then `And N more` when the complete
/// count exceeds the details: the same lines the wasm console prints.
pub(super) fn budget_refusal_lines(d: &GeometryDiagnostics) -> Vec<String> {
    let what = |r: &ifc_lite_geometry::BudgetRefusal| match r.budget == LENGTH_ON_LINE {
        // Not a work budget: the solid is drawn, as far as its line goes.
        true => format!("Drawn shorter than in the file: {} drawn={} authored={}", r.budget, r.limit, r.reached),
        false => format!("Work budget refusal: {} limit={} reached={}", r.budget, r.limit, r.reached),
    };
    let mut lines: Vec<String> = d.budget_refusals.iter().map(|r| format!(
        "{} product=#{} {} GlobalId={} source=#{}", what(r),
        r.product_id.map_or_else(|| "unknown".into(), |id| id.to_string()),
        r.product_type.as_deref().unwrap_or("unknown"),
        r.global_id.as_deref().unwrap_or("unavailable"), r.source_id,
    )).collect();
    let more = d.total_budget_refusals.saturating_sub(d.budget_refusals.len() as u64);
    if more > 0 {
        lines.push(format!("And {more} more not listed (work budget refusals or solids drawn shorter than in the file)"));
    }
    lines
}

/// Warn once per line when work budgets refused representations: those
/// elements are missing or incomplete in the output, and not as unsupported.
pub(super) fn warn_if_refused(d: &GeometryDiagnostics) {
    // The wasm engine prints these lines through its own console summary
    // (wasm-bindings csg_console); a constant check keeps this code out of it.
    if cfg!(target_arch = "wasm32") {
        return;
    }
    for line in budget_refusal_lines(d) {
        tracing::warn!(total_budget_refusals = d.total_budget_refusals, "{line} — missing, incomplete or shorter than in the file");
    }
}

#[cfg(test)]
mod tests {
    use super::{budget_refusal_lines, LENGTH_ON_LINE};
    use crate::processor::diagnostics::keep_budget_details;
    use ifc_lite_geometry::GeometryDiagnostics;

    #[test]
    fn issue_9268_native_summary_names_each_refusal_and_the_rest() {
        let mut d = GeometryDiagnostics::default();
        assert!(budget_refusal_lines(&d).is_empty(), "no refusals, no warning");
        d.total_budget_refusals = 3;
        d.budget_refusals = vec![serde_json::from_value(serde_json::json!({
            "budget": "logical mapped attempts", "limit": 3, "reached": 4, "sourceId": 8,
            "productId": 25, "productType": "IfcWall", "GlobalId": null,
        })).unwrap()];
        assert_eq!(budget_refusal_lines(&d), [
            "Work budget refusal: logical mapped attempts limit=3 reached=4 product=#25 IfcWall GlobalId=unavailable source=#8",
            "And 2 more not listed (work budget refusals or solids drawn shorter than in the file)",
        ]);
    }

    #[test]
    fn a_solid_drawn_shorter_is_no_work_budget_refusal() {
        let refusal = serde_json::from_value(serde_json::json!({
            "budget": LENGTH_ON_LINE, "limit": 505, "reached": 705, "sourceId": 169529,
            "productId": 169518, "productType": "IfcBeam", "GlobalId": "beam",
        })).unwrap();
        let d = GeometryDiagnostics {
            total_budget_refusals: 1, budget_refusals: vec![refusal], ..Default::default()
        };
        assert_eq!(budget_refusal_lines(&d), ["Drawn shorter than in the file: length in mm of a sectioned solid \
            on its line drawn=505 authored=705 product=#169518 IfcBeam GlobalId=beam source=#169529"]);
    }

    fn refusal(product: u32) -> ifc_lite_geometry::BudgetRefusal {
        serde_json::from_value(serde_json::json!({ "budget": "mapped attempts", "limit": 3, "reached": 4,
            "sourceId": product + 1000, "productId": product, "productType": "IfcWall", "GlobalId": null })).unwrap()
    }

    /// #16102: twenty solids drawn shorter, all with lower product numbers, and a work limit.
    #[test]
    fn solids_drawn_shorter_leave_the_work_limits_their_places() {
        let shorter = |product: u32| {
            let mut refusal = refusal(product);
            refusal.budget = LENGTH_ON_LINE.into();
            refusal
        };
        let all: Vec<_> = (1..=20).map(shorter).chain((21..=40).map(refusal)).collect();
        for order in [all.clone(), all.iter().rev().cloned().collect()] {
            let mut kept = Vec::new();
            order.chunks(3).for_each(|job| keep_budget_details(&mut kept, job.to_vec()));
            let products: Vec<_> = kept.iter().filter_map(|r| r.product_id).collect();
            assert_eq!(products, (1..=16).chain(21..=36).collect::<Vec<_>>());
        }
    }
}
