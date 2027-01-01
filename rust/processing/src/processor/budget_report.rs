// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The native run's work-budget refusal warning (#9268), beside
//! [`super::diagnostics::warn_if_dropped`]: the viewer, the TS CLI and the
//! wasm console all print one, and a native load must not be quieter.

use ifc_lite_geometry::GeometryDiagnostics;

/// The engine's name for a solid whose sections run past the end of its line.
const LENGTH_ON_LINE: &str = "length in mm of a sectioned solid on its line";

/// One line per kept refusal detail, then `And N more` when the complete
/// count exceeds the details: the same lines the wasm console prints.
pub(super) fn budget_refusal_lines(d: &GeometryDiagnostics) -> Vec<String> {
    let mut lines: Vec<String> = d.budget_refusals.iter().map(|r| format!(
        "{}: {} limit={} reached={} product=#{} {} GlobalId={} source=#{}",
        // Not a work budget: the solid is drawn, up to the end of its line (#16102).
        if r.budget == LENGTH_ON_LINE { "Drawn to the end of its line" } else { "Work budget refusal" },
        r.budget, r.limit, r.reached,
        r.product_id.map_or_else(|| "unknown".into(), |id| id.to_string()),
        r.product_type.as_deref().unwrap_or("unknown"),
        r.global_id.as_deref().unwrap_or("unavailable"), r.source_id,
    )).collect();
    let more = d.total_budget_refusals.saturating_sub(d.budget_refusals.len() as u64);
    if more > 0 {
        lines.push(format!("And {more} more not listed (work budget refusals or solids drawn to the end of their line)"));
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
    use super::budget_refusal_lines;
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
            "And 2 more not listed (work budget refusals or solids drawn to the end of their line)",
        ]);
    }

    #[test]
    fn a_solid_drawn_to_the_end_of_its_line_is_no_work_budget_refusal() {
        let refusal = serde_json::from_value(serde_json::json!({
            "budget": super::LENGTH_ON_LINE, "limit": 505, "reached": 705, "sourceId": 169529,
            "productId": 169518, "productType": "IfcBeam", "GlobalId": "beam",
        })).unwrap();
        let d = GeometryDiagnostics {
            total_budget_refusals: 1, budget_refusals: vec![refusal], ..Default::default()
        };
        assert_eq!(budget_refusal_lines(&d), ["Drawn to the end of its line: length in mm of a sectioned solid \
            on its line limit=505 reached=705 product=#169518 IfcBeam GlobalId=beam source=#169529"]);
    }
}
