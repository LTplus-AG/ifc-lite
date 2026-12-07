// SPDX-License-Identifier: MPL-2.0
//! Rust half of the unified-spatial-container diff warning parity pin (#12661).
//! The TypeScript half is `packages/export/src/merged-container-diff.parity.test.ts`;
//! both read `tests/fixtures/merged_container_diff_vectors.json` and assert
//! identical surviving container counts and warning strings.

use std::collections::BTreeMap;

use ifc_lite_core::parser::split_top_level_args_str;
use ifc_lite_core::{parse_step_real, EntityScanner};
use ifc_lite_export::{export_merged_models, MergedModel, MergedOptions, UnitReconciliation};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct ModelSpec {
    id: String,
    #[serde(default = "default_schema")]
    schema: String,
    lines: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    unit_reconciliation: Option<String>,
    models: Vec<ModelSpec>,
    expected_counts: BTreeMap<String, usize>,
    /// The emitted storeys' Elevation (their last attribute), in output order.
    expected_storey_elevations: Option<Vec<f64>>,
    expected_warnings: Vec<String>,
}

fn default_schema() -> String {
    "IFC4".to_string()
}

fn step_file(schema: &str, lines: &[String]) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n"),
    )
}

fn count_type(out: &str, ty: &str) -> usize {
    let mut scanner = EntityScanner::new(out);
    std::iter::from_fn(|| scanner.next_entity())
        .filter(|(_, keyword, _, _)| keyword.eq_ignore_ascii_case(ty))
        .count()
}

fn storey_elevations(out: &str) -> Vec<f64> {
    let mut scanner = EntityScanner::new(out);
    std::iter::from_fn(|| scanner.next_entity())
        .filter(|(_, keyword, _, _)| keyword.eq_ignore_ascii_case("IFCBUILDINGSTOREY"))
        .map(|(_, _, start, end)| {
            let record = &out[start..end];
            let args = &record[record.find('(').expect("open paren") + 1..record.rfind(')').expect("close paren")];
            let last = *split_top_level_args_str(args).last().expect("storey has attributes");
            parse_step_real(last.trim().as_bytes()).unwrap_or_else(|| panic!("storey elevation {last:?}"))
        })
        .collect()
}

#[test]
fn merged_container_diff_parity_vectors() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("fixtures/merged_container_diff_vectors.json"))
            .expect("valid merged_container_diff_vectors.json");
    assert!(!fixture.cases.is_empty());

    for case in &fixture.cases {
        let rendered: Vec<(String, String)> = case
            .models
            .iter()
            .map(|m| (m.id.clone(), step_file(&m.schema, &m.lines)))
            .collect();
        let models: Vec<MergedModel> = rendered
            .iter()
            .map(|(id, text)| MergedModel {
                content: text.as_bytes(),
                id: id.clone(),
                included: None,
            })
            .collect();
        let unit_reconciliation = match case.unit_reconciliation.as_deref() {
            Some("assume-shared") => UnitReconciliation::AssumeShared,
            Some("normalize") => UnitReconciliation::Normalize,
            _ => UnitReconciliation::Auto,
        };
        let opts = MergedOptions {
            schema: Some("IFC4".to_string()),
            unit_reconciliation,
            ..Default::default()
        };
        let (out, stats) = export_merged_models(&models, &opts);
        for (ty, &expected) in &case.expected_counts {
            assert_eq!(count_type(&out, ty), expected, "case '{}' type {ty}\n{out}", case.name);
        }
        if let Some(expected) = &case.expected_storey_elevations {
            assert_eq!(&storey_elevations(&out), expected, "case '{}' storey elevations\n{out}", case.name);
        }
        let warnings: Vec<String> = stats
            .warnings
            .into_iter()
            .filter(|w| w.contains("(#12661)") || w.contains("(#12648)"))
            .collect();
        assert_eq!(warnings, case.expected_warnings, "case '{}'", case.name);
    }
}
