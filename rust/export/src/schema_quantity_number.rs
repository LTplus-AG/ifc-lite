// SPDX-License-Identifier: MPL-2.0
//! `IfcQuantityNumber` exists from IFC4X3 on. An IFC2X3 or IFC4 export leaves
//! such a quantity out and says so (#14882): `IfcQuantityCount` would call the
//! value something it is not. The final reference pass
//! (`schema_unrooted_upgrade.rs`) removes the records and what they leave
//! empty; this module says which exports do so, and words the warning. Twin of
//! packages/export/src/quantity-number-omission.ts.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::step_encoding::decode_step_literal;
use ifc_lite_core::SchemaVersion;

use crate::schema_convert::canon;
use crate::step_record_frame::record_frame;
use crate::step_slot::{slots_of, without_comments};
use crate::step_text::{data_scanner, ref_spans};

const QUANTITY_NUMBER: &str = "IFCQUANTITYNUMBER";

/// Whether a file in `target` (canonical) has no place for a record of `ty`
/// because it is an `IfcQuantityNumber`.
pub(crate) fn omits(ty: &str, target: &str) -> bool {
    matches!(target, "IFC2X3" | "IFC4") && ty.eq_ignore_ascii_case(QUANTITY_NUMBER)
}

/// The id of a written record that [`omits`] applies to.
pub(crate) fn omitted_record(line: &str, target: &str) -> Option<u32> {
    let (id, ty, _, _) = data_scanner(line).next_entity()?;
    omits(ty, canon(target)).then_some(id)
}

/// A record the messages read: its id, uppercase type and argument text.
struct Record {
    id: u32,
    ty: String,
    raw: String,
}

fn refs(value: &str) -> impl Iterator<Item = u32> + '_ {
    ref_spans(value.as_bytes()).filter_map(|span| span.id)
}

fn slot(raw: &str, index: usize) -> &str {
    slots_of(raw).and_then(|slots| slots.get(index).copied()).unwrap_or("")
}

fn text(raw: &str, index: usize) -> Option<String> {
    decode_step_literal(without_comments(slot(raw, index)).as_bytes()).map(|text| text.into_owned())
}

/// Every record of `lines` (each may hold several) that `keep` selects.
fn select<S: AsRef<str>>(lines: impl Iterator<Item = S>, mut keep: impl FnMut(u32, &str, &str) -> bool) -> Vec<Record> {
    let mut selected = Vec::new();
    for line in lines {
        let line = line.as_ref();
        let mut scan = data_scanner(line);
        while let Some((id, ty, start, end)) = scan.next_entity() {
            let record = &line[start..end];
            let raw = record_frame(record).map_or(record, |frame| frame.args(record));
            let ty = ty.to_ascii_uppercase();
            if keep(id, &ty, raw) {
                selected.push(Record { id, ty, raw: raw.to_owned() });
            }
        }
    }
    selected
}

/// The warning for each `IfcQuantityNumber` in `omitted`, by its id: the
/// quantity, its value, and the set and element (or type) it stood in. `lines`
/// gives the converted records before anything is removed from them.
pub(crate) fn warnings<S: AsRef<str>, I: Iterator<Item = S>>(lines: impl Fn() -> I, omitted: &HashSet<u32>, target: &str) -> HashMap<u32, String> {
    let target = canon(target);
    let mut messages = HashMap::new();
    if omitted.is_empty() || !matches!(target, "IFC2X3" | "IFC4") {
        return messages;
    }
    let Some(schema) = SchemaVersion::from_file_schema(target) else { return messages };
    let quantities = select(lines(), |id, ty, _| ty == QUANTITY_NUMBER && omitted.contains(&id));
    if quantities.is_empty() {
        return messages;
    }

    // A quantity, or a complex quantity around it -> the record that lists it.
    let mut inside: HashSet<u32> = quantities.iter().map(|q| q.id).collect();
    let mut holders: HashMap<u32, usize> = HashMap::new();
    let listing = select(lines(), |_, ty, _| matches!(ty, "IFCPHYSICALCOMPLEXQUANTITY" | "IFCELEMENTQUANTITY" | "IFCCOSTITEM"));
    let hold = |inside: &HashSet<u32>, holders: &mut HashMap<u32, usize>, index: usize| {
        let mut holds = false;
        for id in refs(&listing[index].raw).filter(|id| inside.contains(id)) {
            holds = true;
            holders.entry(id).or_insert(index);
        }
        holds
    };
    loop {
        let before = inside.len();
        for (index, record) in listing.iter().enumerate().filter(|(_, r)| r.ty == "IFCPHYSICALCOMPLEXQUANTITY") {
            if hold(&inside, &mut holders, index) {
                inside.insert(record.id);
            }
        }
        if inside.len() == before {
            break;
        }
    }
    let mut sets = HashSet::new();
    for (index, record) in listing.iter().enumerate().filter(|(_, r)| r.ty != "IFCPHYSICALCOMPLEXQUANTITY") {
        if hold(&inside, &mut holders, index) {
            sets.insert(record.id);
        }
    }

    // Set -> the elements and types that have it.
    let mut owners: HashMap<u32, Vec<u32>> = HashMap::new();
    let defining = select(lines(), |_, ty, raw| {
        (ty == "IFCRELDEFINESBYPROPERTIES" || schema.is_subtype_of(ty, "IFCTYPEOBJECT")) && refs(raw).any(|id| sets.contains(&id))
    });
    for record in &defining {
        let objects: Vec<u32> = if record.ty == "IFCRELDEFINESBYPROPERTIES" { refs(slot(&record.raw, 4)).collect() } else { vec![record.id] };
        for set in refs(slot(&record.raw, 5)).filter(|id| sets.contains(id)) {
            owners.entry(set).or_default().extend(&objects);
        }
    }
    let named: HashSet<u32> = owners.values().filter_map(|ids| ids.first().copied()).collect();
    let global_ids: HashMap<u32, String> = select(lines(), |id, _, _| named.contains(&id))
        .into_iter()
        .filter_map(|record| Some((record.id, text(&record.raw, 0)?)))
        .collect();

    let place = |quantity: u32| -> String {
        let Some(&first) = holders.get(&quantity) else { return format!(" (#{quantity})") };
        let mut holder = &listing[first];
        let mut seen = HashSet::new();
        while holder.ty == "IFCPHYSICALCOMPLEXQUANTITY" && seen.insert(holder.id) {
            let Some(&outer) = holders.get(&holder.id) else { break };
            holder = &listing[outer];
        }
        let name = text(&holder.raw, if holder.ty == "IFCPHYSICALCOMPLEXQUANTITY" { 0 } else { 2 });
        let set = name.map_or_else(|| format!(" in #{}", holder.id), |name| format!(" in '{name}'"));
        let Some((first, others)) = owners.get(&holder.id).and_then(|ids| ids.split_first()) else { return set };
        let global_id = global_ids.get(first).filter(|id| !id.is_empty()).map_or_else(String::new, |id| format!(" ({id})"));
        let more = if others.is_empty() { String::new() } else { format!(" and {} more", others.len()) };
        format!("{set} of #{first}{global_id}{more}")
    };
    for quantity in &quantities {
        let value = without_comments(slot(&quantity.raw, 3));
        let value = match value.as_str() {
            "" => "$",
            value => value.strip_suffix('.').unwrap_or(value),
        };
        let name = text(&quantity.raw, 0).unwrap_or_default();
        messages.insert(
            quantity.id,
            format!("Quantity '{name}'{}: {value} was left out, because {target} has no IfcQuantityNumber.", place(quantity.id)),
        );
    }
    messages
}
