// SPDX-License-Identifier: MPL-2.0
//! Rust half of the merged unit-verdict parity pin. The TypeScript half is
//! `packages/export/src/merged-unit-verdict.parity.test.ts`; both read
//! `fixtures/merged_unit_verdict_vectors.json`, whose `about` documents each field.

use ifc_lite_export::{export_merged_models, MergedModel, MergedOptions, UnitReconciliation};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    schema: Option<String>,
    unit_reconciliation: Option<String>,
    first: Units,
    later: Units,
    apart: Vec<String>,
    dropped: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Units {
    records: Vec<String>,
    assigned: Vec<String>,
    second_project: Option<Vec<String>>,
}

fn guid(key: &str) -> String {
    format!("{key:0<22}")
}

fn model(units: &Units, tag: &str, wall: &str, schema: &str) -> String {
    let id = |suffix: &str| guid(&format!("{tag}{suffix}"));
    let mut lines = units.records.clone();
    lines.extend([
        format!("#20=IFCUNITASSIGNMENT(({}));", units.assigned.join(",")),
        format!("#21=IFCPROJECT('{}',$,'P',$,$,$,$,$,#20);", id("p")),
        format!("#22=IFCBUILDINGSTOREY('{}',$,'{tag}',$,$,$,$,$,.ELEMENT.,$);", id("s")),
        format!("#23=IFCWALL('{}',$,'W',$,$,$,$,$,$);", guid(wall)),
        format!("#24=IFCRELAGGREGATES('{}',$,$,$,#21,(#22));", id("a")),
        format!("#25=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#23),#22);", id("c")),
    ]);
    if let Some(second) = &units.second_project {
        lines.push(format!("#30=IFCUNITASSIGNMENT(({}));", second.join(",")));
        lines.push(format!("#31=IFCPROJECT('{}',$,'Q',$,$,$,$,$,#30);", id("q")));
    }
    ifc_lite_testkit::step_file(schema, &lines)
}

#[test]
fn merged_unit_verdict_parity_vectors() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/merged_unit_verdict_vectors.json")).unwrap();
    assert!(!fixture.cases.is_empty());
    let mut failures = Vec::new();
    for case in &fixture.cases {
        let schema = case.schema.as_deref().unwrap_or("IFC4");
        let texts = [model(&case.first, "m0", "v", schema), model(&case.later, "m1", "w", schema), model(&case.first, "m2", "w", schema)];
        let models: Vec<MergedModel> =
            texts.iter().enumerate().map(|(i, t)| MergedModel { content: t.as_bytes(), id: format!("m{i}"), included: None }).collect();
        let unit_reconciliation = match case.unit_reconciliation.as_deref() {
            None => UnitReconciliation::Auto,
            Some("normalize") => UnitReconciliation::Normalize,
            Some("assume-shared") => UnitReconciliation::AssumeShared,
            Some(other) => panic!("{}: unitReconciliation {other:?}", case.name),
        };
        let normalize = unit_reconciliation == UnitReconciliation::Normalize;
        let opts = MergedOptions { drop_empty_containers: true, unit_reconciliation, ..MergedOptions::default() };
        let (out, stats) = export_merged_models(&models, &opts);
        let written = |ty: &str| out.matches(&format!("={ty}(")).count();
        let apart = !case.apart.is_empty();
        let federated =
            apart.then(|| format!("1 model(s) had incompatible {} units and were federated as separate IfcProject instances (relaxing IfcSingleProjectInstance).", case.apart.join(", ")));
        let dropped = (!case.dropped.is_empty()).then(|| format!("1 model(s) were merged into the first model's project although these units differ: {}. The merge does not convert them, so the values are now read in the first model's units.", case.dropped.join(", ")));
        let warnings: Vec<String> = federated.into_iter().chain(dropped).collect();
        let got = (written("IFCPROJECT"), written("IFCWALL"), written("IFCBUILDINGSTOREY"), stats.federated_model_count, stats.unit_rescale_required);
        let projects = if case.later.second_project.is_some() { 3 } else { 2 };
        let want = if apart { (projects, 3, 3, 1, normalize) } else { (1, 2, 2, 0, false) };
        if got != want || stats.warnings != warnings {
            failures.push(format!("{}: {got:?} {:?}, not {want:?} {warnings:?}", case.name, stats.warnings));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
