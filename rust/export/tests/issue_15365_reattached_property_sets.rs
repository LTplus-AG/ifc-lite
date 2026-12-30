// SPDX-License-Identifier: MPL-2.0
//! A property set deleted by name and attached again later in the log (#15365).
//! Keep the expanded Rust cases separate until the TypeScript writer also
//! supports the new attachment semantics (#15377).

use std::collections::BTreeMap;

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    source: String,
    edits: Vec<serde_json::Value>,
    #[serde(default)]
    new_entities: Vec<serde_json::Value>,
    /// Owner -> each set it has: members of the file by reference, new ones by value.
    sets: BTreeMap<String, Vec<Vec<String>>>,
    keep: Vec<String>,
    gone: Vec<String>,
    /// Text the file has, for records with a new id.
    #[serde(default)]
    text: Vec<String>,
}

#[derive(Deserialize)]
struct Fixture {
    header: Vec<String>,
    footer: Vec<String>,
    sources: BTreeMap<String, Vec<String>>,
    cases: Vec<Case>,
}

fn references(slot: &str) -> Vec<String> {
    slot.trim_matches(['(', ')']).split(',').map(str::trim).filter(|part| part.starts_with('#')).map(str::to_string).collect()
}

#[test]
fn a_later_explicit_write_restores_the_attachments_it_names() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/reattached_property_sets_15377.json")).expect("fixture parses");
    let mut failures = Vec::new();
    for case in &fixture.cases {
        let source = [fixture.header.as_slice(), &fixture.sources[&case.source], fixture.footer.as_slice()].concat().join("\n");
        let edits: Vec<_> = case
            .edits
            .iter()
            .enumerate()
            .map(|(index, edit)| {
                let mut edit = edit.clone();
                if edit.get("id").is_none() {
                    edit["id"] = index.to_string().into();
                }
                edit["timestamp"] = index.into();
                edit["modelId"] = "model".into();
                edit
            })
            .collect();
        let log = serde_json::json!({ "modelId": "model", "mutations": edits, "newEntities": case.new_entities }).to_string();
        let log = MutationLog::from_json(&log).expect("log parses");
        let (text, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export succeeds");
        let rows: BTreeMap<String, (String, Vec<String>)> = text
            .lines()
            .filter(|line| line.starts_with('#'))
            .filter_map(|line| {
                let (id, record) = line.split_once('=')?;
                let (class, slots) = record.strip_suffix(");")?.split_once('(')?;
                let slots = ifc_lite_core::parser::split_top_level_args_str(slots);
                Some((id.to_string(), (class.to_string(), slots.iter().map(|slot| slot.trim().to_string()).collect())))
            })
            .collect();
        let members = |set: &String| -> Vec<String> {
            let Some((_, slots)) = rows.get(set) else { return vec![format!("missing set {set}")] };
            let mut members: Vec<String> = references(&slots[4])
                .into_iter()
                .map(|id| match rows.get(&id) {
                    _ if source.contains(&format!("\n{id}=")) && rows.contains_key(&id) => id,
                    Some((_, slots)) => slots[2].clone(),
                    None => format!("missing member {id}"),
                })
                .collect();
            members.sort();
            members
        };
        let mut problems = Vec::new();
        for (owner, expected) in &case.sets {
            let mut attached: Vec<String> = Vec::new();
            for (class, slots) in rows.values() {
                if class == "IFCRELDEFINESBYPROPERTIES" && references(&slots[4]).contains(owner) {
                    attached.extend(references(&slots[5]));
                }
            }
            if let Some((_, slots)) = rows.get(owner).filter(|(class, _)| class == "IFCWALLTYPE") {
                attached.extend(references(&slots[5]));
            }
            let mut got: Vec<_> = attached.iter().map(members).collect();
            got.sort();
            let mut want = expected.clone();
            want.iter_mut().for_each(|set| set.sort());
            want.sort();
            if got != want {
                problems.push(format!("{owner}: expected {want:?}, got {got:?}"));
            }
        }
        problems.extend(case.keep.iter().filter(|row| !text.lines().any(|line| line.starts_with(row.as_str()))).map(|row| format!("lost {row}")));
        problems.extend(case.gone.iter().filter(|row| text.lines().any(|line| line.starts_with(row.as_str()))).map(|row| format!("kept {row}")));
        problems.extend(case.text.iter().filter(|part| !text.contains(part.as_str())).map(|part| format!("no {part}")));
        if !problems.is_empty() {
            failures.push(format!("{}: {}\n{text}", case.name, problems.join("; ")));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
