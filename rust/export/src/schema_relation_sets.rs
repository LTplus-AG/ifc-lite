// SPDX-License-Identifier: MPL-2.0
//! The `IfcRelDefinesByProperties` of a file converted to IFC2X3 (#14665), the
//! Rust twin of `schema-converter-relation-sets.ts`.
//!
//! IFC4 and IFC4X3 let one relation name several sets as
//! `IFCPROPERTYSETDEFINITIONSET((#a,#b))`, and several relations name one set.
//! In IFC2X3 a relation names exactly one, and a set is named by at most one.
//! Once the file is whole, `relation_settlement` says which names which; a new
//! relation stands right after the one it was split off. A list of one set is
//! written as that set.
//!
//! The mutation-log writer settles its relations before they are converted, by
//! element as well (`step_log/relation_splits.rs`), so there is nothing left to
//! do here for one it writes.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use ifc_lite_core::step_encoding::decode_step_literal;

use crate::merged::{leading_rooted_global_id, read_leading_guid};
use crate::relation_settlement::{involved, lists_all, set_label, DefinedRelation, NamedSets, Settlement};
use crate::schema_structural_values::step_string;
use crate::step_ids::IdAllocator;
use crate::step_log::{read_slots, split_global_id, DEFINES_BY_PROPERTIES as RELATION};
use crate::step_record_frame::{record_frame, record_head};
use crate::step_reference_list::{bare_ref, reference_list, set_members, slot_references, unique};
use crate::step_slot::split_top_level_args;

const RELATED_OBJECTS: usize = 4;
const DEFINITION: usize = 5;

/// Shows its argument every record of a file: number, type and text.
pub(crate) type EachRecord<'a> = &'a dyn Fn(&mut dyn FnMut(u32, &str, &[u8]));

/// The relations of one export whose sets are settled once the file is whole.
#[derive(Default)]
pub(crate) struct RelationSets {
    /// Enabled only by full writers that finish the staged relation splits.
    pub(crate) enabled: bool,
    /// Relation -> its sets after the first.
    rest: HashMap<u32, Vec<u32>>,
    /// Every set a converted relation names, to see one named twice.
    seen: HashSet<u32>,
    unsettled: bool,
    /// Relations there was no number left for.
    refused: usize,
    swapped: Vec<String>,
}

/// One relation of the file, as converted.
struct Read {
    id: u32,
    line: String,
    args: Vec<String>,
    relation: DefinedRelation,
}

impl RelationSets {
    /// Give the converter a single set and record the siblings for final emission.
    pub(crate) fn stage(&mut self, id: u32, line: &str, to: &str) -> Option<String> {
        if !self.enabled || to != "IFC2X3" {
            return None;
        }
        if !record_head(line)?.type_name(line).eq_ignore_ascii_case(RELATION) {
            return None;
        }
        let frame = record_frame(line)?;
        let mut args = split_top_level_args(frame.args(line))?;
        // An empty list or a list with non-reference members reaches ValueForms.
        let definition = args.get(DEFINITION)?;
        let related = slot_references(&args[RELATED_OBJECTS]);
        if let Some(set) = bare_ref(definition) {
            self.unsettled |= !self.seen.insert(set) || unique(&related).len() < related.len();
            return None;
        }
        let sets = set_members(definition)?;
        let mut shared = false;
        for &set in &sets {
            shared |= !self.seen.insert(set);
        }
        self.unsettled |= shared || sets.len() > 1 || unique(&related).len() < related.len();
        if sets.len() > 1 {
            self.rest.insert(id, sets[1..].to_vec());
        }
        args[DEFINITION] = format!("#{}", sets[0]);
        Some(frame.with_args(line, &args.join(",")))
    }

    /// Whether relations are left to settle.
    pub(crate) fn defers(&self) -> bool {
        self.unsettled
    }

    /// Whether relation `id` names several sets, of which its line has only the first.
    pub(crate) fn has_several(&self, id: u32) -> bool {
        self.rest.contains_key(&id)
    }

    fn read(&self, id: u32, line: String) -> Option<Read> {
        let args = split_top_level_args(record_frame(&line)?.args(&line))?;
        let mut set_ids = vec![bare_ref(args.get(DEFINITION)?)?];
        set_ids.extend(self.rest.get(&id).into_iter().flatten());
        let relation = DefinedRelation { related: slot_references(&args[RELATED_OBJECTS]), set_ids };
        Some(Read { id, line, args, relation })
    }

    /// Settle the relations of the whole file `each` shows. Relation -> the
    /// lines it is written as, its own first and none when it goes, for each
    /// one whose lines may change.
    pub(crate) fn settle(&mut self, each: EachRecord<'_>, ids: &mut IdAllocator) -> HashMap<u32, Vec<String>> {
        self.unsettled = false;
        let mut relations = Vec::new();
        each(&mut |id, ty, line| {
            if ty.eq_ignore_ascii_case(RELATION) {
                relations.extend(self.read(id, String::from_utf8_lossy(line).into_owned()));
            }
        });
        let part = involved(relations.iter().map(|read: &Read| &read.relation));
        let named = |read: &Read| {
            let related = unique(&read.relation.related);
            let groups = read.relation.set_ids.iter().map(|&set| DefinedRelation { related: related.clone(), set_ids: vec![set] }).collect();
            NamedSets { rel: read.id, groups }
        };
        let settled: Vec<&Read> = relations.iter().zip(part).filter_map(|(read, part)| part.then_some(read)).collect();
        let groups: Vec<NamedSets> = settled.iter().map(|read| named(read)).collect();
        let mut labels = None;
        let (settlement, warnings) = Settlement::ordered(
            &groups,
            || relations.iter().map(named).collect(),
            |set| labels.get_or_insert_with(|| labels_of(each)).get(&set).cloned(),
        );
        self.swapped = warnings;
        let mut used = None;
        let mut written = HashMap::with_capacity(settled.len());
        for read in settled {
            let mut lines = Vec::new();
            if let Some(own) = settlement.own(read.id) {
                let mut args = read.args.clone();
                args[DEFINITION] = format!("#{}", own.set_ids[0]);
                if !lists_all(&read.relation.related, own) {
                    args[RELATED_OBJECTS] = reference_list(&own.related);
                }
                lines.extend(record_frame(&read.line).map(|frame| frame.with_args(&read.line, &args.join(","))));
            }
            for part in settlement.added(read.id) {
                let Some(id) = ids.allocate() else {
                    self.refused += 1;
                    continue;
                };
                let used = used.get_or_insert_with(|| taken_global_ids(each));
                let original = read_leading_guid(&read.line).unwrap_or_else(|| format!("#{}", read.id));
                let mut args = read.args.clone();
                args[0] = format!("'{}'", split_global_id(used, &original, &part.related, &part.set_ids));
                args[RELATED_OBJECTS] = reference_list(&part.related);
                args[DEFINITION] = format!("#{}", part.set_ids[0]);
                lines.push(format!("#{id}={RELATION}({});", args.join(",")));
            }
            written.insert(read.id, lines);
        }
        written
    }

    /// Settle the relations of the DATA section `text` of one model; `None`
    /// when there are none to settle. Also by how many records the section
    /// grew, and how many relations are new.
    pub(crate) fn finish(&mut self, text: &[u8], mut ids: IdAllocator) -> Option<(Vec<u8>, (isize, usize))> {
        let first = ids.peek();
        let each = |visit: &mut dyn FnMut(u32, &str, &[u8])| {
            let mut scanner = crate::step_text::data_scanner(text);
            while let Some((id, ty, start, end)) = scanner.next_entity() {
                visit(id, ty, &text[start..end]);
            }
        };
        let mut settled = self.settle(&each, &mut ids);
        if settled.is_empty() {
            return None;
        }
        let mut out = Vec::with_capacity(text.len());
        let (mut copied, mut delta, mut minted) = (0, 0, 0);
        let mut scanner = crate::step_text::data_scanner(text);
        while let Some((id, _, start, end)) = scanner.next_entity() {
            let Some(lines) = settled.remove(&id) else { continue };
            out.extend_from_slice(&text[copied..start]);
            out.extend_from_slice(lines.join("\n").as_bytes());
            // A relation that goes takes its line break with it.
            copied = if lines.is_empty() && text.get(end) == Some(&b'\n') { end + 1 } else { end };
            delta += lines.len() as isize - 1;
            // New ones are numbered from `first` on.
            minted += lines.iter().filter(|line| first.is_some_and(|first| number_of(line).is_some_and(|id| id >= first))).count();
        }
        out.extend_from_slice(&text[copied..]);
        Some((out, (delta, minted)))
    }

    pub(crate) fn warnings(&self) -> Vec<String> {
        let refused = (self.refused > 0).then(|| {
            format!("{} property set(s) lost a relation to their elements because the export has run out of STEP ids (#14665).", self.refused)
        });
        self.swapped.iter().cloned().chain(refused).collect()
    }
}

fn number_of(line: &str) -> Option<u32> {
    crate::step_text::data_scanner(line.as_bytes()).next_entity().map(|(id, ..)| id)
}

/// The GlobalId of every rooted record of the file (#14648).
fn taken_global_ids(each: EachRecord<'_>) -> HashSet<String> {
    let mut used = HashSet::new();
    each(&mut |_, _, line| used.extend(leading_rooted_global_id(line)));
    used
}

/// What a warning calls each property and quantity set of the file.
fn labels_of(each: EachRecord<'_>) -> HashMap<u32, String> {
    let mut labels = HashMap::new();
    each(&mut |id, ty, line| {
        let quantity = ty.eq_ignore_ascii_case("IFCELEMENTQUANTITY");
        if !quantity && !ty.eq_ignore_ascii_case("IFCPROPERTYSET") {
            return;
        }
        let line: Cow<'_, str> = String::from_utf8_lossy(line);
        let slots = read_slots(&line).map(|(_, slots)| slots).unwrap_or_default();
        let name = slots.get(2).and_then(|slot| step_string(slot)).and_then(|name| decode_step_literal(name.as_bytes()));
        labels.extend(name.map(|name| (id, set_label(quantity, &name))));
    });
    labels
}

/// The normalized definition for a content key. This key retains every set
/// even though one output relation in IFC2X3 will carry only one of them.
pub(crate) fn definition_for_key(line: &str) -> Option<String> {
    let (ty, slots) = read_slots(line)?;
    if ty != RELATION {
        return None;
    }
    let sets = set_members(slots.get(DEFINITION)?)?;
    Some(if sets.len() == 1 { format!("#{}", sets[0]) } else { reference_list(&sets) })
}
