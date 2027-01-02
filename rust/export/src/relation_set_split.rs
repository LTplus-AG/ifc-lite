// SPDX-License-Identifier: MPL-2.0
//! One `IfcRelDefinesByProperties` per property set when the output is IFC2X3
//! (#14665), for the plain and the merged writer. IFC4 and IFC4X3 let a relation
//! name several sets, as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` or a bare list;
//! IFC2X3 names one, as a plain reference, and lets at most one relation name a
//! set (`IfcPropertySetDefinition.PropertyDefinitionOf` is `SET [0:1]`). Left to
//! the line converter, a typed multi-set list becomes `$` (every element loses
//! its sets) and a bare list is copied as a list no IFC2X3 reader accepts.
//!
//! This reuses [`Settlement`] (from `#14625`) and `step_log::split_global_id`,
//! so the plain writer, the merged writer, the mutation-log writer and the
//! TypeScript exporters write the same relations and derived GlobalIds.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;
use ifc_lite_core::step_encoding::decode_step_literal;

use crate::merged::read_leading_guid;
use crate::relation_settlement::{
    involved, lists_all, set_label, DefinedRelation, NamedSets, Settlement,
};
use crate::step_ids::IdAllocator;
use crate::step_log::{read_slots, replace_argument, split_global_id};
use crate::step_record_frame::record_head;
use crate::step_reference_list::{bare_ref, reference_list, set_members, slot_references, unique};

pub(crate) const RELATION: &str = "IFCRELDEFINESBYPROPERTIES";
const GLOBAL_ID: usize = slot::IfcRoot::GLOBAL_ID.index();
const NAME: usize = slot::IfcRoot::NAME.index();
const RELATED_OBJECTS: usize = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
pub(crate) const DEFINITION: usize =
    slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();

/// A relation's line cut to the first set of its list, and all sets it named.
#[derive(Debug, PartialEq)]
pub(crate) struct Cut {
    pub(crate) line: String,
    pub(crate) sets: Vec<u32>,
}

/// `line` with its `RelatingPropertyDefinition` list, typed or bare, cut to its
/// first set and written as a plain reference; `None` for any other record, and
/// for a relation that names its set by reference already.
pub(crate) fn cut(line: &str) -> Option<Cut> {
    let head = record_head(line)?;
    if !head.type_name(line).eq_ignore_ascii_case(RELATION) {
        return None;
    }
    let (_, slots) = read_slots(line)?;
    let sets = set_members(slots.get(DEFINITION)?)?;
    let line = replace_argument(line, DEFINITION, &format!("#{}", sets[0]))?;
    Some(Cut { line, sets })
}

/// One `IfcRelDefinesByProperties` record in file order.
pub(crate) struct RelationRecord {
    pub(crate) id: u32,
    pub(crate) line: String,
    /// When the relation originally named several sets, all of them in order.
    pub(crate) multi_sets: Option<Vec<u32>>,
}

/// How a settled relation is rewritten, and the split relations written right after it.
#[derive(Debug, PartialEq)]
pub(crate) struct SettledLine {
    /// Replacement `RelatedObjects` list when the relation took elements from another or listed one twice.
    pub(crate) related: Option<Vec<u32>>,
    /// The single set this relation's own line names.
    pub(crate) set_id: u32,
    /// Split relations written immediately after this relation, as `(express_id, step_line)`.
    pub(crate) added: Vec<(u32, String)>,
}

/// The outcome of settling IFC2X3 `IfcRelDefinesByProperties` records.
#[derive(Default)]
pub(crate) struct SettledPlan {
    /// Redundant relations whose sets were all taken by earlier relations.
    pub(crate) drop: HashSet<u32>,
    /// Relations whose line is rewritten and/or followed by split relations.
    pub(crate) keep: HashMap<u32, SettledLine>,
    /// Swap, blocked-override, or id-exhaustion warnings.
    pub(crate) warnings: Vec<String>,
}

/// Apply a settled rewrite to `line`.
pub(crate) fn apply_settled(line: &str, settled: &SettledLine) -> Option<String> {
    let line = match &settled.related {
        Some(related) => replace_argument(line, RELATED_OBJECTS, &reference_list(related))?,
        None => line.to_owned(),
    };
    replace_argument(&line, DEFINITION, &format!("#{}", settled.set_id))
}

/// Label of a property or quantity set line for [`Settlement::ordered`] swap warnings.
pub(crate) fn set_name_from_line(line: &str) -> Option<String> {
    let head = record_head(line)?;
    let ty = head.type_name(line);
    let quantity = if ty.eq_ignore_ascii_case("IFCPROPERTYSET") {
        false
    } else if ty.eq_ignore_ascii_case("IFCELEMENTQUANTITY") {
        true
    } else {
        return None;
    };
    let (_, slots) = read_slots(line)?;
    let raw = crate::step_slot::without_comments(slots.get(NAME)?);
    let decoded = decode_step_literal(raw.trim().as_bytes())?;
    Some(set_label(quantity, &decoded))
}

struct ParsedRelation {
    slots: Vec<String>,
    orig_related: Vec<u32>,
    relation: DefinedRelation,
    had_list: bool,
    had_blocked: bool,
}

fn parse_record(
    rec: &RelationRecord,
    blocked_sets: &HashSet<u32>,
    warnings: &mut Vec<String>,
) -> Option<ParsedRelation> {
    let (_, slots) = read_slots(&rec.line)?;
    let def_slot = slots.get(DEFINITION)?;
    let orig_related = slot_references(slots.get(RELATED_OBJECTS)?);
    // Only complete reference lists can be split. Leave malformed values
    // intact for the converter's required-slot diagnostic (#10847).
    let (raw_sets, had_list) = match &rec.multi_sets {
        Some(sets) => (sets.clone(), true),
        None => match bare_ref(def_slot) {
            Some(id) => (vec![id], false),
            None => (set_members(def_slot)?, true),
        },
    };
    let mut set_ids = Vec::with_capacity(raw_sets.len());
    let mut had_blocked = false;
    for set in raw_sets {
        if blocked_sets.contains(&set) {
            had_blocked = true;
            if !orig_related.is_empty() {
                warnings.push(format!(
                    "A later model's relationship (merged id #{}) could not attach property set #{set}: an earlier IfcRelOverridesProperties already owns it in IFC2X3, so {} object(s) lost that relationship.",
                    rec.id,
                    unique(&orig_related).len(),
                ));
            }
        } else {
            set_ids.push(set);
        }
    }
    let related = unique(&orig_related);
    Some(ParsedRelation {
        slots,
        orig_related,
        relation: DefinedRelation { related, set_ids },
        had_list,
        had_blocked,
    })
}

/// Indices of `parsed` that take part in settlement: when `settle_all_shared` is
/// false (merged output), only relations connected through a shared set to a
/// multi-set relation take part, leaving disconnected single-set relations untouched.
fn select_candidates(
    records: &[RelationRecord],
    parsed: &[Option<ParsedRelation>],
    settle_all_shared: bool,
) -> Vec<usize> {
    let live: Vec<(usize, &ParsedRelation)> = parsed
        .iter()
        .enumerate()
        .filter_map(|(i, p)| p.as_ref().map(|p| (i, p)))
        .collect();
    if live.is_empty() {
        return Vec::new();
    }
    let in_scope: Vec<bool> = if settle_all_shared {
        vec![true; live.len()]
    } else {
        let mut pending: Vec<usize> = live
            .iter()
            .enumerate()
            .filter_map(|(at, &(idx, p))| {
                (records[idx].multi_sets.is_some() || p.had_blocked).then_some(at)
            })
            .collect();
        if pending.is_empty() {
            return Vec::new();
        }
        let mut carriers: HashMap<u32, Vec<usize>> = HashMap::new();
        for (at, (_, p)) in live.iter().enumerate() {
            for &set in &p.relation.set_ids {
                carriers.entry(set).or_default().push(at);
            }
        }
        let mut seen = vec![false; live.len()];
        while let Some(at) = pending.pop() {
            if seen[at] {
                continue;
            }
            seen[at] = true;
            for &set in &live[at].1.relation.set_ids {
                if let Some(others) = carriers.remove(&set) {
                    pending.extend(others);
                }
            }
        }
        seen
    };
    let scoped: Vec<(usize, &ParsedRelation)> = live
        .into_iter()
        .zip(in_scope)
        .filter_map(|(item, keep)| keep.then_some(item))
        .collect();
    let flags = involved(scoped.iter().map(|(_, p)| &p.relation));
    scoped
        .into_iter()
        .zip(flags)
        .filter_map(|((idx, p), is_part)| {
            (is_part || p.had_blocked || records[idx].multi_sets.is_some()).then_some(idx)
        })
        .collect()
}

fn groups_of(relation: &DefinedRelation) -> Vec<DefinedRelation> {
    relation
        .set_ids
        .iter()
        .map(|&set| DefinedRelation {
            related: relation.related.clone(),
            set_ids: vec![set],
        })
        .collect()
}

/// Settle IFC2X3 `IfcRelDefinesByProperties` records so each names one set as a
/// plain reference and each set is named by at most one relation (#14665).
pub(crate) fn settle(
    records: &[RelationRecord],
    blocked_sets: &HashSet<u32>,
    settle_all_shared: bool,
    set_name: impl FnMut(u32) -> Option<String>,
    used_guids: impl FnOnce() -> HashSet<String>,
    ids: &mut IdAllocator,
) -> SettledPlan {
    let mut plan = SettledPlan::default();
    let parsed: Vec<Option<ParsedRelation>> = records
        .iter()
        .map(|r| parse_record(r, blocked_sets, &mut plan.warnings))
        .collect();
    let candidates = select_candidates(records, &parsed, settle_all_shared);
    let candidate_set: HashSet<usize> = candidates.iter().copied().collect();

    // A lone 1-element list `(#12)` or `IFCPROPERTYSETDEFINITIONSET((#12))` still unwraps to `#12`.
    if settle_all_shared {
        for (idx, item) in parsed.iter().enumerate() {
            let Some(p) = item
                .as_ref()
                .filter(|p| p.had_list && !candidate_set.contains(&idx))
            else {
                continue;
            };
            if let Some(&set_id) = p.relation.set_ids.first() {
                plan.keep.insert(
                    records[idx].id,
                    SettledLine {
                        related: None,
                        set_id,
                        added: Vec::new(),
                    },
                );
            }
        }
    }
    if candidates.is_empty() {
        return plan;
    }

    let settled_named: Vec<NamedSets> = candidates
        .iter()
        .filter_map(|&idx| {
            let p = parsed[idx].as_ref()?;
            Some(NamedSets {
                rel: records[idx].id,
                groups: groups_of(&p.relation),
            })
        })
        .collect();
    let (settlement, swap_warnings) = Settlement::ordered(
        &settled_named,
        || {
            records
                .iter()
                .zip(&parsed)
                .filter_map(|(rec, p)| {
                    p.as_ref().map(|p| NamedSets {
                        rel: rec.id,
                        groups: groups_of(&p.relation),
                    })
                })
                .collect()
        },
        set_name,
    );
    plan.warnings.extend(swap_warnings);

    let mut used_loader = Some(used_guids);
    let mut used: Option<HashSet<String>> = None;
    let mut refused = 0usize;
    for idx in candidates {
        let rec = &records[idx];
        let Some(p) = parsed[idx].as_ref() else {
            continue;
        };
        let Some(own) = settlement.own(rec.id) else {
            plan.drop.insert(rec.id);
            continue;
        };
        let related = (!lists_all(&p.orig_related, own)).then(|| own.related.clone());
        let set_id = own.set_ids[0];
        let mut added = Vec::new();
        let original = read_leading_guid(&rec.line).unwrap_or_else(|| format!("#{}", rec.id));
        for part in settlement.added(rec.id) {
            let Some(next) = ids.allocate() else {
                refused += 1;
                continue;
            };
            let known = used.get_or_insert_with(|| used_loader.take().expect("initialized once")());
            let mut args = p.slots.clone();
            args[GLOBAL_ID] = format!(
                "'{}'",
                split_global_id(known, &original, &part.related, &part.set_ids)
            );
            args[RELATED_OBJECTS] = reference_list(&part.related);
            args[DEFINITION] = format!("#{}", part.set_ids[0]);
            added.push((next, format!("#{next}={RELATION}({});", args.join(","))));
        }
        plan.keep.insert(
            rec.id,
            SettledLine {
                related,
                set_id,
                added,
            },
        );
    }
    plan.warnings.extend(refused_warning(refused));
    plan
}

/// The warning for `refused` sets left without a relation.
pub(crate) fn refused_warning(refused: usize) -> Option<String> {
    (refused > 0).then(|| {
        format!("{refused} property set(s) of an IfcRelDefinesByProperties were left without a relation: IFC2X3 names one set per relation and the file has no id left to write another under (#14665).")
    })
}

#[cfg(test)]
#[path = "relation_set_split_tests.rs"]
mod tests;
