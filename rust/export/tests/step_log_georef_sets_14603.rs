// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::parser::split_top_level_args_str;
use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const EASTINGS: &str = "#40=IFCPROPERTYSINGLEVALUE('Eastings','measured',IFCLENGTHMEASURE(2600000000.),$);";

fn source(name: &str) -> String {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/step_log_parity_vectors.json")).expect("vectors");
    vectors["sources"][name]
        .as_array()
        .expect("georeferenced source")
        .iter()
        .map(|line| line.as_str().expect("STEP line"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn log(edits: &str) -> MutationLog {
    MutationLog::from_json(&format!(r#"{{"mutations":[],"georefMutations":{edits}}}"#)).expect("georeferencing edits")
}

#[test]
fn empty_edit_does_not_synchronize_georeferencing_sets_14603() {
    let source = source("georef-epsets-beside-records").replace("2600000000.,1200000000.", "8.,1200000000.");
    let (text, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log("{}")).expect("export");
    assert!(text.contains(EASTINGS), "{text}");
    assert!(!stats.warnings.iter().any(|warning| warning.contains("were not updated")), "{:?}", stats.warnings);
}

#[test]
fn refused_map_unit_keeps_the_legacy_values_and_reports_it_14603() {
    let source = source("georef-epsets");
    let edits = log(
        r#"{"projectedCRS":{"name":"EPSG:2056","mapUnit":"UNKNOWN"},"mapConversion":{"eastings":5,"northings":6,"orthogonalHeight":7}}"#,
    );
    let opts = StepOptions { schema: Some("IFC4".into()), ..StepOptions::default() };
    let (text, stats) = export_step_with_log(source.as_bytes(), &opts, &edits).expect("export");
    assert!(text.contains("IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$)"), "{text}");
    assert!(text.contains(EASTINGS), "{text}");
    assert!(
        stats.warnings.iter().any(|warning| warning.contains("the length unit of the map coordinates cannot be named or read")),
        "{:?}",
        stats.warnings
    );
}

#[test]
fn a_named_property_with_its_own_unit_keeps_the_legacy_values_and_reports_it_14603() {
    let explicit = EASTINGS.replace(",$);", ",#6);");
    let source = source("georef-epsets").replace(EASTINGS, &explicit);
    let edits = log(
        r#"{"projectedCRS":{"name":"EPSG:2056","mapUnit":"METRE"},"mapConversion":{"eastings":5,"northings":6,"orthogonalHeight":7}}"#,
    );
    let opts = StepOptions { schema: Some("IFC4".into()), ..StepOptions::default() };
    let (text, stats) = export_step_with_log(source.as_bytes(), &opts, &edits).expect("export");
    assert!(text.contains(&explicit), "{text}");
    assert!(
        stats.warnings.iter().any(|warning| warning.contains("one of their georeferencing properties carries its own Unit")),
        "{:?}",
        stats.warnings
    );
}

#[derive(serde::Deserialize)]
struct RetentionVectors {
    source: Vec<String>,
    cases: Vec<RetentionCase>,
}

#[derive(serde::Deserialize)]
struct RetentionCase {
    name: String,
    omit: Vec<u32>,
    #[serde(default)]
    add: Vec<String>,
    log: serde_json::Value,
    contains: Vec<String>,
    #[serde(default)]
    absent: Vec<String>,
    #[serde(default)]
    attached: Vec<AttachedValue>,
    memberships: std::collections::BTreeMap<String, Vec<u32>>,
    removed: Vec<u32>,
    warning: Option<String>,
}

#[derive(serde::Deserialize)]
struct AttachedValue {
    owner: u32,
    set: String,
    description: Option<String>,
    property: String,
    value: String,
}

fn check_attachments(text: &str, case: &RetentionCase, failures: &mut Vec<String>) {
    if case.attached.is_empty() {
        return;
    }
    let rows: Vec<_> = text
        .lines()
        .filter_map(|line| {
            let (id, line) = line.split_once('=')?;
            let id: u32 = id.strip_prefix('#')?.parse().ok()?;
            let (kind, args) = line.strip_suffix(");")?.split_once('(')?;
            Some((id, kind, split_top_level_args_str(args)))
        })
        .collect();
    for value in &case.attached {
        let set_name = format!("'{}'", value.set);
        let property_name = format!("'{}'", value.property);
        let found = rows.iter().any(|(set_id, kind, slots)| {
            *kind == "IFCPROPERTYSET"
                && slots[2] == set_name
                && value.description.as_deref().is_none_or(|description| slots[3] == description)
                && rows.iter().any(|(_, kind, slots)| {
                    *kind == "IFCRELDEFINESBYPROPERTIES"
                        && names_reference(slots[4], value.owner)
                        && names_reference(slots[5], *set_id)
                })
                && rows.iter().any(|(id, kind, member)| {
                    *kind == "IFCPROPERTYSINGLEVALUE"
                        && names_reference(slots[4], *id)
                        && member[0] == property_name
                        && member[2] == value.value
                })
        });
        if !found {
            failures.push(format!(
                "{}: #{} {}.{} does not have {} with description {:?}",
                case.name, value.owner, value.set, value.property, value.value, value.description
            ));
        }
    }
}

fn names_reference(line: &str, id: u32) -> bool {
    let prefix = format!("#{id}");
    line.match_indices(&prefix).any(|(at, hit)| !line.as_bytes().get(at + hit.len()).is_some_and(u8::is_ascii_digit))
}

#[test]
fn georeferencing_set_retention_matches_the_typescript_writer_14603() {
    let vectors: RetentionVectors =
        serde_json::from_str(include_str!("fixtures/georef_set_retention_vectors.json")).expect("retention vectors");
    assert!(!vectors.cases.is_empty());
    let opts = StepOptions { schema: Some("IFC4".into()), ..StepOptions::default() };
    let mut failures = Vec::new();
    for case in &vectors.cases {
        let mut lines = vectors
            .source
            .iter()
            .filter(|line| !case.omit.iter().any(|id| line.starts_with(&format!("#{id}="))))
            .map(String::as_str)
            .collect::<Vec<_>>();
        let end = lines.iter().rposition(|&line| line == "ENDSEC;").expect("DATA end");
        lines.splice(end..end, case.add.iter().map(String::as_str));
        let input = lines.join("\n") + "\n";
        let log = MutationLog::from_json(&case.log.to_string()).expect("log");
        let (text, stats) =
            export_step_with_log(input.as_bytes(), &opts, &log).unwrap_or_else(|error| panic!("{}: {error}", case.name));
        for expected in &case.contains {
            if !text.contains(expected) {
                failures.push(format!("{}: missing {expected}", case.name));
            }
        }
        for unexpected in &case.absent {
            if text.contains(unexpected) {
                failures.push(format!("{}: unexpected {unexpected}", case.name));
            }
        }
        check_attachments(&text, case, &mut failures);
        for &id in &case.removed {
            if names_reference(&text, id) {
                failures.push(format!("{}: unexpected reference #{id}", case.name));
            }
        }
        for (name, members) in &case.memberships {
            let set = text.lines().find(|line| line.contains("=IFCPROPERTYSET(") && line.contains(&format!(",'{name}',")));
            for &id in members {
                if !set.is_some_and(|line| names_reference(line, id)) {
                    failures.push(format!("{}: set {name} does not name #{id}", case.name));
                }
            }
        }
        if let Some(warning) = &case.warning {
            if !stats.warnings.iter().any(|text| text.contains(warning)) {
                failures.push(format!("{}: missing warning {warning}", case.name));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
