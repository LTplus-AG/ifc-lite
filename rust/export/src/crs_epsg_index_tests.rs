// SPDX-License-Identifier: MPL-2.0
//! Drift guard: the hand-written EPSG names and UTM code blocks in
//! [`super`] against the EPSG index `packages/data` ships
//! (`generated/epsg-index.generated.ts`). When the index is regenerated from
//! a newer dataset and a name or code moves, this fails naming the entry.

use super::{named_code, normal, Datum, EPSG_NAMES};
use std::collections::HashMap;
use std::sync::OnceLock;

struct Entry {
    name: String,
    aliases: Vec<String>,
    kind: String,
    deprecated: bool,
}

struct Index {
    by_code: HashMap<u32, Entry>,
    /// The current projected CRSs by normalised name, and by normalised name
    /// or alias.
    by_name: HashMap<String, Vec<u32>>,
    by_name_or_alias: HashMap<String, Vec<u32>>,
}

/// The index, read once.
fn index() -> &'static Index {
    static INDEX: OnceLock<Index> = OnceLock::new();
    INDEX.get_or_init(|| {
        let by_code = read_index();
        let (mut by_name, mut by_name_or_alias) = (HashMap::<String, Vec<u32>>::new(), HashMap::<String, Vec<u32>>::new());
        for (code, entry) in by_code.iter().filter(|(_, e)| !e.deprecated && e.kind == "Projected") {
            by_name.entry(normal(&entry.name)).or_default().push(*code);
            for name in std::iter::once(&entry.name).chain(&entry.aliases) {
                let codes = by_name_or_alias.entry(normal(name)).or_default();
                if !codes.contains(code) {
                    codes.push(*code);
                }
            }
        }
        Index { by_code, by_name, by_name_or_alias }
    })
}

impl Index {
    fn lookup<'a>(map: &'a HashMap<String, Vec<u32>>, name: &str) -> &'a [u32] {
        map.get(&normal(name)).map_or(&[], Vec::as_slice)
    }
}

/// The generated module holds the index as one JSON string literal
/// (`const EPSG_INDEX_JSON = "<JSON.stringify output>";`).
fn read_index() -> HashMap<u32, Entry> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/data/src/generated/epsg-index.generated.ts");
    let module = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let literal = module
        .lines()
        .find_map(|line| line.strip_prefix("const EPSG_INDEX_JSON = ")?.strip_suffix(';'))
        .unwrap_or_else(|| panic!("{path}: no `const EPSG_INDEX_JSON = \"…\";` line; update this guard to the generator's output"));
    let json: String = serde_json::from_str(literal).expect("EPSG_INDEX_JSON is a JSON string literal");
    let entries: Vec<serde_json::Value> = serde_json::from_str(&json).expect("EPSG_INDEX_JSON holds a JSON array");
    let text = |e: &serde_json::Value, key: &str| e[key].as_str().unwrap_or_else(|| panic!("index entry without {key}: {e}")).to_string();
    entries
        .iter()
        .map(|e| {
            let code = text(e, "code").parse().unwrap_or_else(|_| panic!("index entry with a non-numeric code: {e}"));
            let aliases = e["aliases"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            (code, Entry { name: text(e, "name"), aliases, kind: text(e, "kind"), deprecated: e["deprecated"].as_bool() == Some(true) })
        })
        .collect()
}

/// A current projected CRS of the index, or why the code is not one.
fn projected(index: &'static Index, code: u32) -> Result<&'static Entry, String> {
    let entry = index.by_code.get(&code).ok_or_else(|| format!("EPSG:{code} is not in the index"))?;
    if entry.deprecated || entry.kind != "Projected" {
        return Err(format!("EPSG:{code} '{}' is {} in the index", entry.name, if entry.deprecated { "deprecated" } else { "not a projected CRS" }));
    }
    Ok(entry)
}

#[test]
fn every_epsg_name_matches_the_index() {
    let index = index();
    let mut drift = Vec::new();
    for &(name, code) in EPSG_NAMES {
        let entry = match projected(index, code) {
            Ok(entry) => entry,
            Err(why) => {
                drift.push(format!("EPSG_NAMES ('{name}', {code}): {why}"));
                continue;
            }
        };
        let named = Index::lookup(&index.by_name_or_alias, name);
        if !named.contains(&code) {
            drift.push(format!("EPSG_NAMES ('{name}', {code}): the index names EPSG:{code} '{}' with aliases {:?}", entry.name, entry.aliases));
        }
        // The name must not also be a current name or alias of another code.
        for other in named.iter().filter(|other| **other != code) {
            drift.push(format!("EPSG_NAMES ('{name}', {code}): the index also gives that name to EPSG:{other}"));
        }
    }
    assert!(drift.is_empty(), "EPSG name table drifted from packages/data's EPSG index:\n{}", drift.join("\n"));
}

/// `Datum::utm` against the index for every zone and hemisphere, both ways:
/// each code it gives is the index's `<datum> / UTM zone <n><N|S>`, and each
/// current CRS of that name is the code it gives. Only names count: national
/// realizations (`ETRS89-NOR [EUREF89] / UTM zone 32N`) carry the generic
/// name as an alias, and EPSG names it the ETRS89 CRS.
#[test]
fn utm_code_blocks_match_the_index() {
    let index = index();
    let datums = [Datum::Wgs84, Datum::Etrs89, Datum::Nad83];
    let mut drift = Vec::new();
    for datum in datums {
        for zone in 1..=60 {
            for (north, hemisphere) in [(true, 'N'), (false, 'S')] {
                let name = format!("{} / UTM zone {zone}{hemisphere}", datum.label());
                let listed = Index::lookup(&index.by_name, &name);
                let code = datum.utm(zone, north);
                match (code, listed) {
                    (None, []) => {}
                    (Some(code), [listed]) if code == *listed => {}
                    _ => drift.push(format!("{name}: Datum::utm gives {code:?}, the index lists {listed:?}")),
                }
                // The Name reading goes through the same table.
                if named_code(&name) != code {
                    drift.push(format!("{name}: named_code gives {:?}, Datum::utm {code:?}", named_code(&name)));
                }
            }
        }
    }
    assert!(drift.is_empty(), "UTM code formulas drifted from packages/data's EPSG index:\n{}", drift.join("\n"));
}
