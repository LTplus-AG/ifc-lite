// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15377, the Rust twin of `packages/export/src/same-name-sets.test.ts`: an
//! element or a type can have two property sets of one name. An edit of one of
//! them must leave both in the saved file, each with its own members, GlobalId
//! and way of attachment. The descriptions of the fixture are not compared
//! here: this writer leaves out the descriptions of an edited set where sets of
//! its name differ in them (#14673).

use std::collections::{BTreeMap, HashSet};

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};
use serde_json::{json, Value};

const FIXTURE: &str = include_str!("fixtures/same_name_sets.json");

/// The `#n` references of `text`, in order.
fn refs(text: &str) -> Vec<u32> {
    text.split('#').skip(1).filter_map(|part| part[..part.find(|c: char| !c.is_ascii_digit()).unwrap_or(part.len())].parse().ok()).collect()
}

/// The sets of #20 as the STEP records state them, and the sets that nothing
/// refers to. A GlobalId that `source` does not have is `<new>`.
fn saved_sets(step: &str, source: &str) -> Value {
    let records: BTreeMap<u32, &str> = step
        .lines()
        .filter_map(|line| line.strip_prefix('#')?.strip_suffix(';')?.split_once('='))
        .filter_map(|(id, record)| Some((id.parse().ok()?, record)))
        .collect();
    let mut attached: Vec<(u32, &str)> = Vec::new();
    // The fixture's type has no other list: `HasPropertySets` is `(...)` after the record's own bracket, or `$`.
    if let Some(args) = records[&20].strip_prefix("IFCWALLTYPE(") {
        if let Some((_, list)) = args.split_once('(') {
            attached.extend(refs(&list[..list.find(')').expect("closed list")]).into_iter().map(|id| (id, "own")));
        }
    }
    let mut named: HashSet<u32> = attached.iter().map(|&(id, _)| id).collect();
    // In file order, as the fixture lists them.
    for line in step.lines().filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES(")) {
        let (_, args) = line.rsplit_once(",(").expect("related objects");
        let (objects, set) = args.split_once(')').expect("closed list");
        named.extend(refs(set));
        if refs(objects).contains(&20) {
            attached.extend(refs(set).into_iter().map(|id| (id, "relationship")));
        }
    }
    let sets: Vec<Value> = attached
        .iter()
        .map(|&(id, how)| {
            let record = records.get(&id).copied().unwrap_or_default();
            let head = record.strip_prefix("IFCPROPERTYSET('").and_then(|rest| rest.split_once("',$,'Pset_Same',"));
            let (global_id, rest) = head.unwrap_or_default();
            let (_, members) = rest.split_once(",(").unwrap_or_default();
            let global_id = if source.contains(&format!("'{global_id}'")) { global_id } else { "<new>" };
            let mut members: Vec<&str> = refs(members).iter().map(|id| records.get(id).copied().unwrap_or_default()).collect();
            members.sort_unstable();
            json!({ "attached": how, "globalId": global_id, "members": members })
        })
        .collect();
    let unreferenced: Vec<&str> =
        records.iter().filter(|(id, record)| record.starts_with("IFCPROPERTYSET(") && !named.contains(id)).map(|(_, record)| *record).collect();
    json!({ "sets": sets, "unreferenced": unreferenced })
}

#[test]
fn an_edit_keeps_both_sets_of_one_name() {
    let fixture: Value = serde_json::from_str(FIXTURE).expect("fixture");
    let mut failures = Vec::new();
    let mut count = 0;
    for schema in fixture["schemas"].as_array().expect("schemas") {
        let schema = schema.as_str().expect("schema");
        for case in fixture["cases"].as_array().expect("cases") {
            count += 1;
            let name = case["name"].as_str().expect("name");
            let records: Vec<&str> =
                fixture["sources"][case["source"].as_str().expect("source")].as_array().expect("records").iter().filter_map(Value::as_str).collect();
            let step = format!(
                "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
                records.join("\n"),
            );
            let log = MutationLog::from_json(&json!({ "mutations": case["mutations"] }).to_string()).expect("log");
            let kept: Vec<&str> = case["kept"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let (saved, missing) = match export_step_with_log(step.as_bytes(), &StepOptions::default(), &log) {
                Ok((output, _)) => {
                    let lines: HashSet<&str> = output.lines().collect();
                    (saved_sets(&output, &step), kept.into_iter().filter(|record| !lines.contains(record)).collect())
                }
                Err(error) => (json!({ "error": error.to_string() }), Vec::new()),
            };
            assert!(missing.is_empty(), "{schema}, {name}: not written as in the source: {missing:?}");
            let mut sets = case["expected"].clone();
            for set in sets.as_array_mut().expect("expected") {
                set.as_object_mut().expect("set").remove("description");
            }
            let expected = json!({ "sets": sets, "unreferenced": [] });
            if saved != expected {
                failures.push(format!("{schema}, {name}\n  saved    {saved}\n  expected {expected}"));
            }
        }
    }
    assert!(count > 0, "the fixture has no cases");
    assert!(failures.is_empty(), "{} of {count} cases differ:\n{}", failures.len(), failures.join("\n"));
}
