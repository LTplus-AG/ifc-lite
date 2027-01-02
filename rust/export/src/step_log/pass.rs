// SPDX-License-Identifier: MPL-2.0
//! The state one export shares across its phases (`ExportPass`), and the
//! predicates the phases must agree on (`willBeEmitted`,
//! `hasEmittableHostBytes`, `isOverlayCreated`).
//!
//! Everything the header's modification count depends on is decided here,
//! BEFORE a byte is written: the TypeScript exporter assembles the file in
//! memory and writes the header last, and a streaming writer cannot. So the
//! lines the log changes (a handful, proportional to the edits) are computed
//! up front and held; every other record streams through untouched.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use super::finished::Changed;
use super::ledger::{Delivery, Ledger, Nominees};
use super::overlay::Overlay;
use super::relation_splits::RelationSplit;
use super::source::Source;

pub(crate) struct Pass<'s, 'a> {
    pub(crate) src: &'s Source<'a>,
    /// Source schema family (`IFC2X3` / `IFC4` / `IFC4X3` / `IFC5`).
    pub(crate) schema: &'static str,
    /// Target schema family governing count rounding and `IfcQuantityNumber` omission.
    pub(crate) count_schema: &'static str,
    /// The finished file holds counts as whole numbers only (#14817): its schema decides, in a merge the merged file's.
    pub(crate) whole_counts: bool,
    pub(crate) overlay: Overlay,
    pub(crate) ledger: Ledger,
    pub(crate) nominees: Nominees,
    /// Named attribute edits per entity, in the overlay's order.
    pub(crate) modified_attributes: Vec<(u32, Vec<(String, String)>)>,
    attribute_slot: HashMap<u32, usize>,
    /// (entity, attribute) pairs whose edit is TEXT by the writer's own decision, out of band of the value.
    pub(crate) text_edits: HashSet<(u32, String)>,
    pub(crate) skip: HashSet<u32>,
    /// `freshEditedSetGlobalIds`: the merge bake keeps no source set's GlobalId
    /// (#12616), as the merge unifies by GlobalId without comparing content (#12648).
    pub(crate) fresh_set_global_ids: bool,
    /// Source records the schema upgrade leaves out (an IFC2X3 IfcRelSpaceBoundary naming no element, #11457):
    /// omitted like a deleted record, so a relationship naming one is scrubbed of it.
    pub(crate) left_out: HashSet<u32>,
    pub(super) omitted_type_assignments: HashSet<u32>,
    pub(crate) withheld_created: Vec<u32>,
    pub(super) assignment_retype_delivered: HashMap<u32, bool>,
    /// Property relation -> how its elements part once some of them left some
    /// of its sets (`pass.relationSplits`, #14625).
    pub(crate) splits: HashMap<u32, RelationSplit>,
    /// Source relation -> the lines its split adds, written right after it.
    pub(crate) split_lines: HashMap<u32, Vec<(u32, String)>>,
    /// This export writes another schema than the source's.
    pub(crate) converting: bool,
    /// This export writes IFC2X3, whose relations name one set each.
    pub(crate) target_ifc2x3: bool,
    /// Type objects whose line is written after the generated sets.
    pub(crate) rewritten: HashSet<u32>,
    pub(crate) rewritten_lines: Vec<(u32, String)>,
    pub(crate) type_owned_names: Vec<(u32, Vec<String>)>,
    pub(crate) type_owned_ids: HashMap<u32, Vec<u32>>,
    pub(crate) retained_empty_type_psets: HashMap<u32, HashSet<u32>>,
    pub(crate) type_owned_quantities: super::type_owned_quantities::TypeOwnedQuantities,
    /// Generated property and quantity set records, `(id, line)`, in the
    /// source schema's layout: the writer converts them like any other.
    pub(crate) generated: Vec<(u32, String)>,
    /// Generated replacement relations placed at a source relation's position to preserve same-name set order (#15056).
    pub(crate) anchored_generated: HashMap<(u32, bool), Vec<usize>>,
    pub(crate) anchored_generated_set: HashSet<usize>,
    /// Records the georeferencing edits create, `(id, line)`, in allocation order.
    pub(crate) georef_lines: Vec<(u32, String)>,
    /// A created type object's repointed `HasPropertySets`, applied as a slot
    /// override when the created entity is written (`overlayTypeOwnedPsets`).
    pub(crate) overlay_type_owned: Vec<(u32, serde_json::Value)>,
    /// The created entities' lines, in `newEntities` order.
    pub(crate) created_lines: Vec<(u32, String)>,
    pub(crate) new_entity_count: usize,
    /// Source lines the log rewrites, with what each carries.
    pub(crate) mutated_lines: HashMap<u32, (Result<String, String>, Delivery)>,
    pub(crate) warnings: Vec<String>,
    /// Values of regenerated properties and quantities, and of created and edited
    /// records, that are not written as given (#14870).
    pub(crate) changed: Vec<Changed>,
    pub(crate) rounded: Vec<Changed>,
    pub(super) ids: crate::step_ids::IdAllocator,
    owner_history_of: HashMap<u32, Option<u32>>,
    owner_history_fallback: Option<Option<u32>>,
}

impl<'s, 'a> Pass<'s, 'a> {
    pub(crate) fn new(src: &'s Source<'a>, schema: &'static str, overlay: Overlay) -> Self {
        let next_allocated = overlay.next_allocated;
        Pass {
            src,
            schema,
            count_schema: schema,
            whole_counts: super::counts::are_whole(schema),
            overlay,
            ledger: Ledger::default(),
            nominees: Nominees::default(),
            modified_attributes: Vec::new(),
            attribute_slot: HashMap::new(),
            text_edits: HashSet::new(),
            skip: HashSet::new(),
            left_out: HashSet::new(),
            omitted_type_assignments: HashSet::new(),
            withheld_created: Vec::new(),
            assignment_retype_delivered: HashMap::new(),
            splits: HashMap::new(),
            split_lines: HashMap::new(),
            converting: false,
            target_ifc2x3: false,
            rewritten: HashSet::new(),
            rewritten_lines: Vec::new(),
            type_owned_names: Vec::new(),
            type_owned_ids: HashMap::new(),
            retained_empty_type_psets: HashMap::new(),
            type_owned_quantities: Default::default(),
            generated: Vec::new(),
            anchored_generated: HashMap::new(),
            anchored_generated_set: HashSet::new(),
            georef_lines: Vec::new(),
            overlay_type_owned: Vec::new(),
            created_lines: Vec::new(),
            new_entity_count: 0,
            mutated_lines: HashMap::new(),
            warnings: Vec::new(),
            changed: Vec::new(),
            rounded: Vec::new(),
            ids: crate::step_ids::IdAllocator::after(src.max_id.max(next_allocated)),
            owner_history_of: HashMap::new(),
            owner_history_fallback: None,
            fresh_set_global_ids: false,
        }
    }

    /// Record a generated relation's index at a source relation's anchor position (#15056).
    pub(crate) fn anchor_generated(&mut self, anchor: (u32, bool), idx: usize) {
        self.anchored_generated.entry(anchor).or_default().push(idx);
        self.anchored_generated_set.insert(idx);
    }

    /// `allocateExpressId`, refusing once the file has spent the id space
    /// rather than handing out an id a record already has (#7682,
    /// EXPORT-STEP-9).
    pub(crate) fn allocate(&mut self) -> Result<u32, super::values::Unwritable> {
        self.ids.allocate().ok_or_else(|| {
            super::values::Unwritable(
                "the file has spent the express id space (an id of 4294967295 is taken), so there is no id for a record this export generates".to_string(),
            )
        })
    }

    pub(crate) fn is_overlay_created(&self, id: u32) -> bool {
        self.overlay.is_created(id)
    }

    pub(crate) fn is_deleted(&self, id: u32) -> bool {
        self.overlay.tombstones.contains(&id)
    }

    /// `effective.has`: a live record, source or created.
    pub(crate) fn has(&self, id: u32) -> bool {
        !self.is_deleted(id) && (self.is_overlay_created(id) || self.src.has(id))
    }

    /// The record's own class before any retype: the created payload's, or
    /// the source line's.
    pub(crate) fn record_type(&self, id: u32) -> Option<String> {
        match self.overlay.created(id) {
            Some(e) => Some(e.entity_type.to_uppercase()),
            None => self.src.type_of(id),
        }
    }

    /// The effective UPPERCASE type (`effective.typeOf`).
    pub(crate) fn type_of(&self, id: u32) -> Option<String> {
        if !self.has(id) {
            return None;
        }
        match self.overlay.retypes.get(&id) {
            Some((t, _)) => Some(t.to_uppercase()),
            None => self.record_type(id),
        }
    }

    /// `willBeEmitted` for a full export.
    pub(crate) fn will_be_emitted(&self, id: u32) -> bool {
        self.has(id)
    }

    /// `hasEmittableHostBytes` for a full export.
    pub(crate) fn has_emittable_host_bytes(&self, id: u32) -> bool {
        self.has(id) && !self.is_overlay_created(id)
    }

    /// `isOmittedFromOutput`: a record the effective index knows (or deleted)
    /// that this export does not write.
    pub(crate) fn is_omitted(&self, id: u32) -> bool {
        (self.has(id) || self.is_deleted(id)) && (!self.will_be_emitted(id) || self.left_out.contains(&id))
    }

    /// `effective.byType.get(type)`: source ids of a tracked type without the
    /// deleted and retyped-away ones, then created ids of that effective type,
    /// then source ids retyped into it.
    pub(crate) fn of_type(&self, upper: &str) -> Vec<u32> {
        let mut out: Vec<u32> = self
            .src
            .of_type(upper)
            .iter()
            .copied()
            .filter(|&id| {
                !self.is_deleted(id)
                    && self.overlay.retypes.get(&id).is_none_or(|(t, _)| t.to_uppercase() == upper)
            })
            .collect();
        for e in &self.overlay.new_entities {
            if self.type_of(e.express_id).as_deref() == Some(upper) {
                out.push(e.express_id);
            }
        }
        for &id in &self.overlay.retype_order {
            let target = self.overlay.retypes[&id].0.to_uppercase();
            if !self.is_overlay_created(id)
                && !self.is_deleted(id)
                && self.src.has(id)
                && target == upper
                && self.src.type_of(id).as_deref() != Some(upper)
            {
                out.push(id);
            }
        }
        out
    }

    fn is_written_owner_history(&self, id: u32) -> bool {
        self.will_be_emitted(id) && self.type_of(id).as_deref() == Some("IFCOWNERHISTORY")
    }

    /// `resolveFallbackOwnerHistoryRef`.
    pub(crate) fn fallback_owner_history(&mut self) -> Option<u32> {
        if let Some(cached) = self.owner_history_fallback {
            return cached;
        }
        let found = self.of_type("IFCOWNERHISTORY").into_iter().find(|&id| self.is_written_owner_history(id));
        self.owner_history_fallback = Some(found);
        found
    }

    /// `resolveOwnerHistoryRef`: the host's own owner history when this export
    /// writes it, else the fallback, else `$`.
    pub(crate) fn owner_history_token(&mut self, host: u32) -> String {
        let own = match self.owner_history_of.get(&host) {
            Some(cached) => *cached,
            None => {
                let found = match self.overlay.created(host) {
                    Some(created) => {
                        let owner_history = slot::IfcRoot::OWNER_HISTORY.index();
                        let authored = created.attributes.get(owner_history).cloned().unwrap_or(serde_json::Value::Null);
                        let value = self.overlay_slot(host, owner_history, authored);
                        super::refs::authored_refs(&value).first().copied()
                    }
                    None => self.src.line(host).and_then(|l| super::readers::owner_history_ref(&l)),
                };
                self.owner_history_of.insert(host, found);
                found
            }
        };
        if let Some(id) = own.filter(|&id| self.is_written_owner_history(id)) {
            return format!("#{id}");
        }
        self.fallback_owner_history().map_or_else(|| "$".to_string(), |id| format!("#{id}"))
    }

    /// `overlaySlotValue`: a created entity's authored slot, unless a
    /// positional edit replaced it.
    pub(crate) fn overlay_slot(&self, id: u32, slot: usize, authored: serde_json::Value) -> serde_json::Value {
        match self.overlay.positionals(id).iter().find(|(i, _)| *i == slot) {
            Some((_, v)) => v.clone(),
            None => authored,
        }
    }

    /// Queue named attribute edits for `id` (`pass.modifiedAttributes`).
    pub(crate) fn queue_attributes(&mut self, id: u32, edits: &[(String, String)]) {
        let slot = match self.attribute_slot.get(&id) {
            Some(&slot) => slot,
            None => {
                self.modified_attributes.push((id, Vec::new()));
                self.attribute_slot.insert(id, self.modified_attributes.len() - 1);
                self.modified_attributes.len() - 1
            }
        };
        let target = &mut self.modified_attributes[slot].1;
        for (name, value) in edits {
            match target.iter_mut().find(|(n, _)| n == name) {
                Some(entry) => entry.1 = value.clone(),
                None => target.push((name.clone(), value.clone())),
            }
        }
    }

    /// Named attribute edits queued for `id`.
    pub(crate) fn attribute_edits(&self, id: u32) -> Option<&[(String, String)]> {
        self.attribute_slot.get(&id).map(|&slot| self.modified_attributes[slot].1.as_slice())
    }

    /// `applySourceLineMutations` over a source record's text: retype, then
    /// named edits against the (new) class, then positional edits. Reports a
    /// REAL-slot refusal and an unreadable argument list the way
    /// `applySourceLineMutationsReported` does. `Err` is a positional value no
    /// STEP spelling exists for, which fails the TypeScript export too.
    pub(crate) fn mutate_line(&mut self, id: u32, text: &str) -> Result<(String, Delivery), super::values::Unwritable> {
        let mut warnings = Vec::new();
        let mutated = self.mutated_line(id, text, Default::default(), &mut warnings);
        self.warnings.append(&mut warnings);
        mutated
    }

    /// How this export writes a record.
    pub(crate) fn write_as(&self) -> super::counts::WriteAs {
        super::counts::WriteAs { schema: self.schema, whole_counts: self.whole_counts }
    }

    /// [`Self::mutate_line`] without the pass: its warnings go to `warnings`.
    /// A created record's edits apply against its authored class (`nativeSetLine`),
    /// and `authored` is what was noted when its payload was written.
    pub(crate) fn mutated_line(&self, id: u32, text: &str, authored: super::rounded::Rounded, warnings: &mut Vec<String>) -> Result<(String, Delivery), super::values::Unwritable> {
        let record_type = self.src.type_of(id).or_else(|| self.overlay.created(id).map(|e| e.entity_type.to_uppercase())).unwrap_or_default();
        let edits = RecordEdits {
            retype: self.overlay.retypes.get(&id),
            named: self.attribute_edits(id).unwrap_or(&[]),
            positionals: self.overlay.positionals(id),
            authored,
        };
        let text_edit = |name: &str| self.text_edits.contains(&(id, name.to_string()));
        apply_record_edits(id, text, &record_type, edits, self.write_as(), &text_edit, warnings)
    }
}

/// The session's edits on one record: its retype, then its named and positional edits.
pub(crate) struct RecordEdits<'e> {
    pub(crate) retype: Option<&'e (String, Option<String>)>,
    pub(crate) named: &'e [(String, String)],
    pub(crate) positionals: &'e [(usize, serde_json::Value)],
    /// What was noted when a created record's payload was written.
    pub(crate) authored: super::rounded::Rounded,
}

/// `applySourceLineMutations` over `text`, record `id` of class `record_type`:
/// retype, then named edits against the (new) class, then positional edits.
/// Reports a refused named edit and an unreadable argument list the way
/// `applySourceLineMutationsReported` does. `Err` is a value no STEP spelling
/// exists for that no later edit replaced, which fails the TypeScript export too.
pub(crate) fn apply_record_edits(
    id: u32,
    text: &str,
    record_type: &str,
    edits: RecordEdits<'_>,
    to: super::counts::WriteAs,
    text_edit: &dyn Fn(&str) -> bool,
    warnings: &mut Vec<String>,
) -> Result<(String, Delivery), super::values::Unwritable> {
    let (named, positionals) = super::retype::filter_after_retype(id, to.schema, &edits, warnings);
    let mut out = text.to_string();
    let mut delivery = Delivery { rounded: edits.authored, ..Default::default() };
    let mut working = record_type.to_string();
    if let Some((new_type, predefined)) = edits.retype {
        let retyped = super::retype::retype_line(&out, record_type, new_type, predefined.as_deref(), to.schema);
        delivery.retyped = retyped != out;
        out = retyped;
        working = new_type.to_uppercase();
        delivery.rounded = delivery.rounded.retyped(record_type, &working, to.schema);
    }
    if !named.is_empty() {
        let (edited, rejected) = super::attrs::apply_named(&out, &working, &named, to, text_edit, &mut delivery.rounded);
        warnings.extend(rejected.into_iter().map(|(attr, reason)| format!("entity #{id}: attribute {attr} not written - {reason}")));
        delivery.attributed = edited != out;
        out = edited;
    }
    if !positionals.is_empty() {
        let (edited, rejected) = super::attrs::apply_positional(&out, &working, &positionals, to, &mut delivery.rounded);
        warnings.extend(rejected.into_iter().map(|(attr, reason)| format!("entity #{id}: attribute {attr} not written - {reason}")));
        delivery.positional = edited != out;
        out = edited;
    }
    delivery.rounded.refuse_unwritable()?;
    let requested = edits.retype.is_some() || !named.is_empty() || !positionals.is_empty();
    if requested && !delivery.attributed && !delivery.retyped && !delivery.positional && !super::attrs::argument_list_scans(text) {
        warnings.push(unreadable_warning(id, record_type));
    }
    Ok((out, delivery))
}

/// `unreadableRecordEditsDroppedWarning`.
fn unreadable_warning(id: u32, upper: &str) -> String {
    format!(
        "Entity #{id} ({upper}): its argument list could not be read as a list of attributes, so every edit queued for it (attribute, retype and positional alike) was dropped rather than applied to a slot that may not be the one meant. The usual cause is an apostrophe inside a string attribute that was not doubled."
    )
}
