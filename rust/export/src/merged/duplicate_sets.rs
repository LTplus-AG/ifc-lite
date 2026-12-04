// SPDX-License-Identifier: MPL-2.0
//! An element that now carries two property sets of one name (#12648).
//!
//! A property set kept apart by content is written beside the earlier set it
//! repeats, and the later model's relation attaches it to the element both
//! models share. Both sets are kept, as neither is the one to drop; this
//! reports each such element with the models the sets came from. Read from the
//! written records, record by record as a record may span lines, once the
//! output is final, and only when a copy was re-stamped. The TypeScript twin
//! is `packages/export/src/merged-duplicate-sets.ts`.

use std::collections::{BTreeSet, HashMap, HashSet};

use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::step_encoding::decode_step_literal;
use ifc_lite_core::{EntityScanner, IfcType};

use super::read_leading_guid;
use crate::step_text::ref_spans;

/// How many elements the warning names.
const NAMED_ELEMENTS: usize = 3;

/// The warning for every written element carrying property sets of one name
/// from different models, where one of them is a re-stamped copy (`kept_apart`,
/// by final id). `models` is each model's id offset and label, in merge order.
pub(super) fn duplicate_set_warning(out: &str, kept_apart: &HashSet<u32>, models: &[(u32, String)]) -> Option<String> {
    if kept_apart.is_empty() {
        return None;
    }
    let (mut names, mut sets_of, mut line_of) = (HashMap::new(), HashMap::<u32, Vec<u32>>::new(), HashMap::new());
    let mut objects = Vec::new();
    let mut scanner = EntityScanner::new(out);
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        let line = &out[start..end];
        let Some(record) = StepRecord::parse(line.as_bytes()) else { continue };
        line_of.insert(id, line);
        if IfcType::from_str(keyword).is_subtype_of(IfcType::IfcPropertySetDefinition) {
            if let Some(name) = record.attr(2).and_then(decode_step_literal) {
                names.insert(id, name.into_owned());
            }
        } else if keyword.eq_ignore_ascii_case("IFCRELDEFINESBYPROPERTIES") {
            // `#30`, or an IFC4 `IFCPROPERTYSETDEFINITIONSET((#30,#32))`: every set it assigns.
            let sets: Vec<u32> =
                record.attr(5).map_or(Vec::new(), |value| ref_spans(value).filter_map(|s| s.id).collect());
            if !sets.is_empty() && record.ref_list_at(4, &mut objects).is_some() {
                for &object in &objects {
                    sets_of.entry(object).or_default().extend(&sets);
                }
            }
        }
    }
    // The model whose id range holds `final_id`: the last one starting below it.
    let model_of = |final_id: u32| models.iter().rposition(|&(offset, _)| offset < final_id);
    let (mut entries, mut elements) = (BTreeSet::new(), HashSet::new());
    for (&object, sets) in &sets_of {
        for name in sets.iter().filter(|set| kept_apart.contains(set)).filter_map(|set| names.get(set)) {
            let same: BTreeSet<u32> = sets.iter().copied().filter(|set| names.get(set) == Some(name)).collect();
            let from: BTreeSet<Option<usize>> = same.iter().map(|&set| model_of(set)).collect();
            if from.len() < 2 {
                continue;
            }
            let from: Vec<String> = from.into_iter().map(|m| format!("model {}", m.map_or("?", |m| models[m].1.as_str()))).collect();
            let guid = line_of.get(&object).and_then(|line| read_leading_guid(line)).unwrap_or_else(|| format!("#{object}"));
            let count = if same.len() == 2 { "two".to_owned() } else { same.len().to_string() };
            let listed = format!("{} and {}", from[..from.len() - 1].join(", "), from[from.len() - 1]);
            elements.insert(object);
            entries.insert(format!("{guid} now carries {count} {name}: from {listed}"));
        }
    }
    let named: Vec<&str> = entries.iter().take(NAMED_ELEMENTS).map(String::as_str).collect();
    (!entries.is_empty()).then(|| format!(
        "{} element(s) now carry property sets of the same name from different models, all kept (#12648): {}",
        elements.len(), named.join("; "),
    ))
}
