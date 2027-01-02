// SPDX-License-Identifier: MPL-2.0
//! Output validation: every `#ref` resolves, every GlobalId
//! is unique, each entity's attribute count matches what its schema
//! declares, and no object carries two directly-attached property/quantity
//! sets of the same name (the shape a bad copy-on-write produces: an
//! occurrence keeping the old shared set AND a new override both named
//! `Pset_WallCommon`, so a reader has no way to say which one is current).
//! Returns findings rather than panicking — a caller decides whether a
//! finding blocks publishing the file, this executor does not.
//!
//! [`StreamValidator`] sees each record once, as it is written, and never
//! holds the output: the defined-id test is the caller's (the writer answers
//! it from the source index), and the only state kept per record is a GlobalId
//! for the uniqueness check. The duplicate-set check is scoped by the caller
//! to the objects a plan patched, since a patch is the only way this executor
//! can introduce one.

use std::collections::BTreeMap;

use rustc_hash::FxHashMap;

use crate::merged::extract_global_id_fast;
use crate::step_record_frame::record_frame;
use crate::step_slot::slots_of;

use super::attrs::attribute_index;
use super::index::parse_attrs;
use super::types::ValidationFinding;

pub(crate) struct StreamValidator<'s> {
    schema: &'s str,
    findings: Vec<ValidationFinding>,
    /// First record carrying each GlobalId (always 22 bytes).
    global_ids: FxHashMap<[u8; 22], u32>,
    refs: Vec<u32>,
    /// Ids [`Self::record_in_order`] has seen, and the references it has not
    /// resolved yet, `(record, reference)`, settled by [`Self::finish`].
    seen: SeenIds,
    forward: Vec<(u32, u32)>,
}

/// A set of record ids, held as 64-id words. Files number their records
/// densely: without gaps, 17 million ids take about 9 MB, a hash set of them
/// about 170 MB. Only a file with fewer than about 4 records per 64 ids would
/// take more than the hash set (#16146).
#[derive(Default)]
struct SeenIds(FxHashMap<u32, u64>);

impl SeenIds {
    fn insert(&mut self, id: u32) {
        *self.0.entry(id / 64).or_default() |= 1 << (id % 64);
    }

    fn contains(&self, id: u32) -> bool {
        self.0.get(&(id / 64)).is_some_and(|word| word & (1 << (id % 64)) != 0)
    }
}

impl<'s> StreamValidator<'s> {
    pub(crate) fn new(schema: &'s str) -> Self {
        Self {
            schema,
            findings: Vec::new(),
            global_ids: FxHashMap::default(),
            refs: Vec::new(),
            seen: SeenIds::default(),
            forward: Vec::new(),
        }
    }

    /// Check one output record. `type_upper` is its UPPERCASE entity type,
    /// `line` its full text, and `is_defined` answers whether an id is
    /// declared anywhere in the output.
    pub(crate) fn record(&mut self, id: u32, type_upper: &str, line: &str, is_defined: impl Fn(u32) -> bool) {
        self.check_global_id(id, type_upper, line);
        self.refs.clear();
        crate::step_text::refs_in_line(line.as_bytes(), &mut self.refs);
        for &r in &self.refs {
            if !is_defined(r) {
                self.findings.push(missing_ref(id, r));
            }
        }
        self.check_attribute_count(id, type_upper, line);
    }

    /// [`Self::record`] for output read back as written, when no index of the
    /// output exists: a reference to a record not seen yet is held until
    /// [`Self::finish`], which reports it when the record never came.
    pub(crate) fn record_in_order(&mut self, id: u32, type_upper: &str, line: &str) {
        self.check_global_id(id, type_upper, line);
        self.seen.insert(id);
        self.refs.clear();
        crate::step_text::refs_in_line(line.as_bytes(), &mut self.refs);
        for &r in &self.refs {
            if !self.seen.contains(r) {
                self.forward.push((id, r));
            }
        }
        self.check_attribute_count(id, type_upper, line);
    }

    fn check_global_id(&mut self, id: u32, type_upper: &str, line: &str) {
        if let Some(g) = extract_global_id_fast(type_upper, line.as_bytes()) {
            if let Ok(key) = <[u8; 22]>::try_from(g.as_bytes()) {
                match self.global_ids.get(&key) {
                    Some(&first) => self.findings.push(ValidationFinding {
                        express_id: Some(id),
                        message: format!("GlobalId {g} duplicated: also on #{first}"),
                    }),
                    None => {
                        self.global_ids.insert(key, id);
                    }
                }
            }
        }
    }

    fn check_attribute_count(&mut self, id: u32, type_upper: &str, line: &str) {
        if let Some(expected) = ifc_lite_core::attribute_names_for_schema(self.schema, type_upper) {
            match attribute_count(line) {
                Some(count) if count != expected.len() => self.findings.push(ValidationFinding {
                    express_id: Some(id),
                    message: format!(
                        "#{id} ({type_upper}) has {count} attributes, {} declares {}",
                        self.schema,
                        expected.len()
                    ),
                }),
                Some(_) => {}
                None => self.findings.push(ValidationFinding {
                    express_id: Some(id),
                    message: format!("#{id} ({type_upper}) did not scan into an attribute list"),
                }),
            }
        }
    }

    pub(crate) fn finish(mut self, more: Vec<ValidationFinding>) -> Vec<ValidationFinding> {
        let seen = &self.seen;
        self.findings.extend(self.forward.iter().filter(|(_, r)| !seen.contains(*r)).map(|&(id, r)| missing_ref(id, r)));
        self.findings.extend(more);
        self.findings
    }
}

fn missing_ref(id: u32, r: u32) -> ValidationFinding {
    ValidationFinding { express_id: Some(id), message: format!("#{id} references #{r}, which is not in the file") }
}

/// Most `(object, set)` pairs relationships attaching several sets at once
/// may add to the duplicate-set check. A relationship past it is reported and
/// its sets are not compared (#14048).
const MAX_SET_PAIRS: usize = 1_000_000;

/// Objects carrying two `IfcRelDefinesByProperties`-attached sets (either
/// kind — an `IfcPropertySet` or an `IfcElementQuantity`) with the same
/// `Name` directly. This is distinct from a TYPE's set and an occurrence's
/// override sharing a name, which is IFC's own by-name override rule and
/// deliberately not flagged here — only two sets attached to the SAME
/// object at the SAME (occurrence) level are a defect.
///
/// `rels` are the relationships to read, `(id, text)`, `record` gives any
/// output record's `(UPPERCASE type, text)`, and only objects `in_scope`
/// accepts are reported.
pub(crate) fn duplicate_pset_names(
    file_schema: &str,
    rels: impl IntoIterator<Item = (u32, String)>,
    record: impl Fn(u32) -> Option<(String, String)>,
    in_scope: impl Fn(u32) -> bool,
) -> Vec<ValidationFinding> {
    let (Some(related_idx), Some(def_idx)) = (
        attribute_index(file_schema, "IFCRELDEFINESBYPROPERTIES", "RelatedObjects"),
        attribute_index(file_schema, "IFCRELDEFINESBYPROPERTIES", "RelatingPropertyDefinition"),
    ) else {
        return Vec::new();
    };
    let mut sets = SetsByObject::default();
    let mut findings = Vec::new();
    let (mut objects, mut named) = (Vec::new(), Vec::new());
    for (rel_id, rel) in rels {
        let Some(attrs) = parse_attrs(&rel) else { continue };
        let Some(related) = attrs.get(related_idx).and_then(|a| a.list.as_ref()) else { continue };
        let Some(definition) = attrs.get(def_idx) else { continue };
        objects.clear();
        objects.extend(related.iter().flatten().copied().filter(|&o| in_scope(o)));
        objects.sort_unstable();
        objects.dedup();
        if objects.is_empty() {
            continue;
        }
        // IFC4 on also attaches a set of definitions at once, written as a
        // list or as a typed IFCPROPERTYSETDEFINITIONSET (#14048).
        named.clear();
        named.extend(definition.refs().filter_map(|set| Some((sets.key_of(set, file_schema, &record)?, set))));
        named.sort_unstable();
        named.dedup();
        if !sets.admit(objects.len(), named.len()) {
            findings.push(ValidationFinding {
                express_id: Some(rel_id),
                message: format!(
                    "#{rel_id} attaches {} sets to {} objects, past the duplicate set name check's work budget; its sets were not compared",
                    named.len(),
                    objects.len()
                ),
            });
            continue;
        }
        for &object in &objects {
            sets.by_object.entry(object).or_default().extend_from_slice(&named);
        }
    }
    findings.extend(sets.duplicates());
    findings
}

/// The duplicate-set check's state: each set read once, its `(entity, name)`
/// interned, and per object the `(key, set id)` pairs attached to it.
#[derive(Default)]
struct SetsByObject {
    keys: FxHashMap<u32, Option<usize>>,
    interned: BTreeMap<(String, String), usize>,
    by_object: BTreeMap<u32, Vec<(usize, u32)>>,
    pairs: usize,
}

impl SetsByObject {
    fn key_of(&mut self, set: u32, file_schema: &str, record: &impl Fn(u32) -> Option<(String, String)>) -> Option<usize> {
        if let Some(&key) = self.keys.get(&set) {
            return key;
        }
        let key = (|| {
            let (set_type, line) = record(set)?;
            let name_idx = attribute_index(file_schema, &set_type, "Name")?;
            let name = crate::step_text::attribute_of(&line, name_idx).as_deref().and_then(set_name)?;
            let next = self.interned.len();
            Some(*self.interned.entry((set_type, name)).or_insert(next))
        })();
        self.keys.insert(set, key);
        key
    }

    /// Whether `objects` × `sets` more pairs fit the budget, charging them if
    /// so. A relationship attaching one set adds no more than it names.
    fn admit(&mut self, objects: usize, sets: usize) -> bool {
        if sets < 2 {
            return true;
        }
        let pairs = self.pairs.saturating_add(objects.saturating_mul(sets));
        if pairs > MAX_SET_PAIRS {
            return false;
        }
        self.pairs = pairs;
        true
    }

    fn duplicates(self) -> Vec<ValidationFinding> {
        // Keys ranked in `(entity, name)` order, so findings read in that order.
        let mut rank = vec![0; self.interned.len()];
        let mut names = Vec::with_capacity(self.interned.len());
        for (position, ((_, name), key)) in self.interned.into_iter().enumerate() {
            rank[key] = position;
            names.push(name);
        }
        let mut findings = Vec::new();
        for (object_id, mut named) in self.by_object {
            named.iter_mut().for_each(|entry| entry.0 = rank[entry.0]);
            named.sort_unstable();
            // One set attached twice is not two sets.
            named.dedup();
            for window in named.windows(2) {
                // Keyed by set entity and name: a property set and a quantity
                // set may share a name.
                if window[0].0 == window[1].0 {
                    findings.push(ValidationFinding {
                        express_id: Some(object_id),
                        message: format!(
                            "#{object_id} carries two property/quantity sets named '{}': #{} and #{}",
                            names[window[0].0], window[0].1, window[1].1
                        ),
                    });
                }
            }
        }
        findings
    }
}

/// A set's `Name` slot as the text it says: one STEP string with its escapes
/// decoded, trivia and comments around it allowed. An unset (`$`) or
/// otherwise non-string `Name` names nothing, so it never matches (#14048).
fn set_name(slot: &str) -> Option<String> {
    let literal = crate::schema_structural_values::step_string(slot)?;
    Some(ifc_lite_core::step_encoding::decode_step_literal(literal.as_bytes())?.into_owned())
}

fn attribute_count(line: &str) -> Option<usize> {
    let frame = record_frame(line)?;
    Some(slots_of(frame.args(line))?.len())
}

/// Validate a whole STEP buffer, every object in scope. For tests: the
/// executor validates while it writes.
#[cfg(test)]
pub(crate) fn validate(output: &[u8], file_schema: &str) -> Vec<ValidationFinding> {
    let mut records: std::collections::HashMap<u32, (String, String)> = Default::default();
    let mut order = Vec::new();
    let mut scanner = ifc_lite_core::EntityScanner::new(output);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        let text = String::from_utf8_lossy(&output[start..end]).into_owned();
        records.insert(id, (type_name.to_ascii_uppercase(), text));
        order.push(id);
    }
    let mut v = StreamValidator::new(file_schema);
    for id in &order {
        let (type_upper, text) = &records[id];
        v.record(*id, type_upper, text, |r| records.contains_key(&r));
    }
    let rels = order
        .iter()
        .filter(|id| records[id].0 == "IFCRELDEFINESBYPROPERTIES")
        .map(|id| (*id, records[id].1.clone()));
    let psets = duplicate_pset_names(file_schema, rels, |id| records.get(&id).cloned(), |_| true);
    v.finish(psets)
}

#[cfg(test)]
#[path = "validate_tests.rs"]
mod tests;
