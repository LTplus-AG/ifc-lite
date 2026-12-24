// SPDX-License-Identifier: MPL-2.0
//! An `IfcRelDefinesByProperties` over several sets, converted to IFC2X3
//! (#14665), the Rust twin of `schema-converter-relation-sets.ts`.
//!
//! IFC4 and IFC4X3 let one relation name several sets as
//! `IFCPROPERTYSETDEFINITIONSET((#a,#b))`; in IFC2X3 it names exactly one. The
//! relation keeps the first set, its number and its GlobalId, and every other
//! set gets a relation of its own right after it, once the file's GlobalIds
//! and highest number are known. A list of one set is written as that set.
//!
//! The mutation-log writer divides its relations before they are converted, by
//! element as well (`step_log/relation_splits.rs`), so there is nothing left to
//! do here for one it writes.

use std::collections::{HashMap, HashSet};

use crate::merged::read_leading_guid;
use crate::step_ids::IdAllocator;
use crate::step_log::{split_global_id, DEFINES_BY_PROPERTIES as RELATION};
use crate::step_record_frame::record_frame;
use crate::step_reference_list::{reference_list, set_members, slot_references};
use crate::step_slot::split_top_level_args;

const RELATED_OBJECTS: usize = 4;
const DEFINITION: usize = 5;

/// The relations of one export that still need one more for each further set.
#[derive(Default)]
pub(crate) struct RelationSets {
    /// The writer runs a pass that writes the further relations. Without it a
    /// list keeps all its sets, spelled `(#a,#b)`: a content key must tell two
    /// relations apart by all of them.
    pub(crate) divides: bool,
    /// Relation -> its sets after the first.
    rest: HashMap<u32, Vec<u32>>,
    /// Relations there was no number left for.
    refused: usize,
}

impl RelationSets {
    /// `line`, record `id` as converted to `to`, with one set where `to` takes one.
    pub(crate) fn apply(&mut self, id: u32, line: String, to: &str) -> String {
        if to != "IFC2X3" {
            return line;
        }
        let Some((sets, rewritten)) = self.one_set(&line) else { return line };
        if self.divides && sets.len() > 1 {
            self.rest.insert(id, sets[1..].to_vec());
        }
        rewritten
    }

    fn one_set(&self, line: &str) -> Option<(Vec<u32>, String)> {
        if !is_relation(line) {
            return None;
        }
        let frame = record_frame(line)?;
        let mut args = split_top_level_args(frame.args(line))?;
        // An empty list, and one holding anything but references, are for `ValueForms` to report.
        let sets = set_members(args.get(DEFINITION)?)?;
        args[DEFINITION] = if sets.len() == 1 || self.divides { format!("#{}", sets[0]) } else { reference_list(&sets) };
        let rewritten = frame.with_args(line, &args.join(","));
        Some((sets, rewritten))
    }

    /// Whether a relation still needs others beside it.
    pub(crate) fn defers(&self) -> bool {
        !self.rest.is_empty()
    }

    pub(crate) fn pending(&self, id: u32) -> bool {
        self.rest.contains_key(&id)
    }

    /// The relations written after relation `id`, whose final line is `line`.
    /// `used`: the GlobalIds of every relation of the file.
    pub(crate) fn relations_after(&mut self, id: u32, line: &str, ids: &mut IdAllocator, used: &mut HashSet<String>) -> Vec<String> {
        let Some(rest) = self.rest.remove(&id) else { return Vec::new() };
        let Some(args) = record_frame(line).and_then(|frame| split_top_level_args(frame.args(line))) else { return Vec::new() };
        let related = args.get(RELATED_OBJECTS).map(|slot| slot_references(slot)).unwrap_or_default();
        let original = read_leading_guid(line).unwrap_or_else(|| format!("#{id}"));
        let mut lines = Vec::with_capacity(rest.len());
        for set in rest {
            let Some(new_id) = ids.allocate() else {
                self.refused += 1;
                continue;
            };
            let mut args = args.clone();
            args[0] = format!("'{}'", split_global_id(used, &original, &related, &[set]));
            args[DEFINITION] = format!("#{set}");
            lines.push(format!("#{new_id}={RELATION}({});", args.join(",")));
        }
        lines
    }

    /// Write the further relations into the DATA section `text`; `None` when there are none.
    pub(crate) fn finish(&mut self, text: &[u8], mut ids: IdAllocator) -> Option<(Vec<u8>, usize)> {
        if !self.defers() {
            return None;
        }
        let mut used = HashSet::new();
        let mut records = Vec::new();
        let mut scanner = crate::step_text::data_scanner(text);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if ty.eq_ignore_ascii_case(RELATION) {
                let line = String::from_utf8_lossy(&text[start..end]);
                used.extend(read_leading_guid(&line));
                if self.pending(id) {
                    records.push((id, line, end));
                }
            }
        }
        let mut out = Vec::with_capacity(text.len());
        let (mut copied, mut added) = (0, 0);
        for (id, line, end) in records {
            out.extend_from_slice(&text[copied..end]);
            copied = end;
            for relation in self.relations_after(id, &line, &mut ids, &mut used) {
                out.push(b'\n');
                out.extend_from_slice(relation.as_bytes());
                added += 1;
            }
        }
        out.extend_from_slice(&text[copied..]);
        Some((out, added))
    }

    pub(crate) fn warning(&self) -> Option<String> {
        (self.refused > 0).then(|| {
            format!("{} property set(s) lost a relation to their elements because the export has run out of STEP ids (#14665).", self.refused)
        })
    }
}

pub(crate) fn is_relation(line: &str) -> bool {
    crate::step_record_frame::record_head(line).is_some_and(|head| head.type_name(line).eq_ignore_ascii_case(RELATION))
}

#[cfg(test)]
#[path = "schema_relation_sets_tests.rs"]
mod tests;
