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

use rustc_hash::{FxHashMap, FxHashSet};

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
    seen: FxHashSet<u32>,
    forward: Vec<(u32, u32)>,
}

impl<'s> StreamValidator<'s> {
    pub(crate) fn new(schema: &'s str) -> Self {
        Self {
            schema,
            findings: Vec::new(),
            global_ids: FxHashMap::default(),
            refs: Vec::new(),
            seen: FxHashSet::default(),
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
            if !self.seen.contains(&r) {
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
        self.findings.extend(self.forward.iter().filter(|(_, r)| !seen.contains(r)).map(|&(id, r)| missing_ref(id, r)));
        self.findings.extend(more);
        self.findings
    }
}

fn missing_ref(id: u32, r: u32) -> ValidationFinding {
    ValidationFinding { express_id: Some(id), message: format!("#{id} references #{r}, which is not in the file") }
}

/// Objects carrying two `IfcRelDefinesByProperties`-attached sets (either
/// kind — an `IfcPropertySet` or an `IfcElementQuantity`) with the same
/// `Name` directly. This is distinct from a TYPE's set and an occurrence's
/// override sharing a name, which is IFC's own by-name override rule and
/// deliberately not flagged here — only two sets attached to the SAME
/// object at the SAME (occurrence) level are a defect.
///
/// `rels` are the relationship texts to read, `record` gives any output
/// record's `(UPPERCASE type, text)`, and only objects `in_scope` accepts are
/// reported.
pub(crate) fn duplicate_pset_names(
    file_schema: &str,
    rels: impl IntoIterator<Item = String>,
    record: impl Fn(u32) -> Option<(String, String)>,
    in_scope: impl Fn(u32) -> bool,
) -> Vec<ValidationFinding> {
    let (Some(related_idx), Some(def_idx)) = (
        attribute_index(file_schema, "IFCRELDEFINESBYPROPERTIES", "RelatedObjects"),
        attribute_index(file_schema, "IFCRELDEFINESBYPROPERTIES", "RelatingPropertyDefinition"),
    ) else {
        return Vec::new();
    };
    // `(set entity, set name)` and the set's id, per object.
    type Named = ((String, String), u32);
    let mut names_by_object: BTreeMap<u32, Vec<Named>> = BTreeMap::new();

    for rel in rels {
        let Some(attrs) = parse_attrs(&rel) else { continue };
        let Some(related) = attrs.get(related_idx).and_then(|a| a.list.as_ref()) else { continue };
        let Some(definition) = attrs.get(def_idx) else { continue };
        // IFC4 on also attaches a set of definitions at once, written as a
        // list or as a typed IFCPROPERTYSETDEFINITIONSET (#14048).
        let def_ids: Vec<u32> = match (definition.scalar, &definition.list) {
            (Some(id), _) => vec![id],
            (None, Some(list)) => list.iter().flatten().chain(&definition.nested).copied().collect(),
            (None, None) => definition.nested.clone(),
        };
        for def_id in def_ids {
            let Some((def_type, def_line)) = record(def_id) else { continue };
            let Some(name_idx) = attribute_index(file_schema, &def_type, "Name") else { continue };
            let Some(name) = crate::step_text::attribute_of(&def_line, name_idx).as_deref().and_then(set_name) else {
                continue;
            };
            for &object_id in related.iter().flatten().filter(|&&o| in_scope(o)) {
                names_by_object.entry(object_id).or_default().push(((def_type.clone(), name.clone()), def_id));
            }
        }
    }

    let mut findings = Vec::new();
    for (object_id, mut named) in names_by_object {
        named.sort();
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
                        window[0].0 .1, window[0].1, window[1].1
                    ),
                });
            }
        }
    }
    findings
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
        .map(|id| records[id].1.clone());
    let psets = duplicate_pset_names(file_schema, rels, |id| records.get(&id).cloned(), |_| true);
    v.finish(psets)
}

#[cfg(test)]
#[path = "validate_tests.rs"]
mod tests;
