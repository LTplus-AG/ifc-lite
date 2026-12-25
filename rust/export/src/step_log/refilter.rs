// SPDX-License-Identifier: MPL-2.0
//! The reference filters the source pass runs whenever a session is active
//! (`filterHiddenRefsFromRelationshipLine`, `narrowNonRelPositionalRefLists`):
//! a record that names an entity this export does not write drops it from a
//! list slot, or is withheld when the reference sits where no omitted spelling
//! exists. This is the reference cleanup behind `DELETE_ENTITY`.

use ifc_lite_core::slot;

use crate::generated::step_log_tables::{NONREL_AGGREGATE_SLOTS, STYLE_SLOT_BOUNDS};

use super::collect::is_type_class;
use super::lines::read_slots;
use crate::step_record_frame::{opens_record, record_frame};
use crate::step_reference_list::{bare_ref, split_list_body, unwrap_list_slot, unwrap_reference_list};

/// Record types filtered like a relationship (`STYLE_RESCUE_TYPES`).
pub(super) const STYLE_RESCUE_TYPES: &[&str] = &[
    "IFCSTYLEDITEM",
    "IFCSTYLEDREPRESENTATION",
    "IFCPRESENTATIONLAYERASSIGNMENT",
    "IFCPRESENTATIONLAYERWITHSTYLE",
    "IFCINDEXEDTRIANGLETEXTUREMAP",
    "IFCINDEXEDPOLYGONALTEXTUREMAP",
    "IFCTEXTUREMAP",
    "IFCINDEXEDCOLOURMAP",
];

/// What the source pass does with one line.
pub(crate) enum Filtered {
    Keep,
    Rewrite(String),
    /// Withheld, with the warning that says so.
    Withhold(String),
}

/// A slot split into its leading whitespace, value, and trailing whitespace.
fn framed(raw: &str) -> (&str, &str, &str) {
    let attr = raw.trim();
    let start = raw.find(attr).unwrap_or(0);
    (&raw[..start], attr, &raw[start + attr.len()..])
}

fn rebuild(text: &str, args: &[String]) -> String {
    record_frame(text).expect("the slots were read from this record").with_args(text, &args.join(","))
}

pub(super) fn withheld(id: u32, upper: &str, rel: bool) -> String {
    let class = ifc_lite_core::IfcType::from_str(upper);
    let class = class.name();
    if rel {
        format!(
            "Relationship #{id} ({class}) was withheld from the export: it names at least one entity that has no line in this export, in a slot with no spelling for an omitted reference (a single-valued attribute, or a set whose every member is omitted). Anything else that relationship associated is no longer associated in the output."
        )
    } else {
        format!(
            "Entity #{id} ({class}) was withheld from the export: it names at least one entity that has no line in this export, in a slot with no spelling for an omitted reference (a single-valued attribute, or a set whose every member is omitted)."
        )
    }
}

/// `filterHiddenRefsFromRelationshipLine`; `schema` only for the style
/// records, whose list slots keep their declared lower bound.
fn relationship(text: &str, excluded: &dyn Fn(u32) -> bool, schema: Option<&str>) -> Option<Filtered> {
    let Some((record_type, args)) = read_slots(text) else {
        return if opens_record(text) { None } else { Some(Filtered::Keep) };
    };
    let mut changed = false;
    let mut next = Vec::with_capacity(args.len());
    for (index, raw) in args.iter().enumerate() {
        if let Some((lead, body, trail)) = unwrap_reference_list(raw) {
            let items = split_list_body(body);
            let survivors: Vec<&String> = items.iter().filter(|i| !bare_ref(i).is_some_and(excluded)).collect();
            if survivors.len() != items.len() {
                if survivors.is_empty() {
                    return None;
                }
                if let Some(schema) = schema {
                    let bound = STYLE_SLOT_BOUNDS
                        .iter()
                        .find(|r| r.0 == schema && r.1 == record_type && usize::from(r.2) == index)
                        .map(|r| r.3 as usize);
                    if bound.is_some_and(|b| survivors.len() < b) {
                        next.push(raw.clone());
                        continue;
                    }
                }
                changed = true;
                let joined: Vec<&str> = survivors.iter().map(|s| s.as_str()).collect();
                next.push(format!("{lead}({}){trail}", joined.join(",")));
                continue;
            }
            next.push(raw.clone());
            continue;
        }
        let (lead, attr, trail) = framed(raw);
        if bare_ref(attr).is_some_and(excluded) {
            if record_type == "IFCRELCONNECTSSTRUCTURALMEMBER" && args.len() == 10 && index == 9 {
                changed = true;
                next.push(format!("{lead}${trail}"));
                continue;
            }
            return None;
        }
        next.push(raw.clone());
    }
    Some(if changed { Filtered::Rewrite(rebuild(text, &next)) } else { Filtered::Keep })
}

/// `narrowNonRelPositionalRefLists`.
fn narrow(text: &str, excluded: &dyn Fn(u32) -> bool, upper: &str, schema: &str) -> Filtered {
    let Some((_, args)) = read_slots(text) else { return Filtered::Keep };
    let mut changed = false;
    let mut next = Vec::with_capacity(args.len());
    for (index, raw) in args.iter().enumerate() {
        let Some((lead, body, trail)) = unwrap_list_slot(raw) else {
            next.push(raw.clone());
            continue;
        };
        let items = split_list_body(body);
        let survivors: Vec<&String> = items.iter().filter(|i| !bare_ref(i).is_some_and(excluded)).collect();
        if survivors.len() == items.len() {
            next.push(raw.clone());
            continue;
        }
        let slot = NONREL_AGGREGATE_SLOTS
            .iter()
            .find(|r| r.0 == schema && r.1 == upper && usize::from(r.2) == index);
        let Some(&(_, _, _, optional, lower)) = slot else {
            next.push(raw.clone());
            continue;
        };
        if !survivors.is_empty() && survivors.len() >= lower as usize {
            changed = true;
            let joined: Vec<&str> = survivors.iter().map(|s| s.as_str()).collect();
            next.push(format!("{lead}({}){trail}", joined.join(",")));
        } else if survivors.is_empty() && optional {
            changed = true;
            next.push(format!("{lead}${trail}"));
        } else {
            next.push(raw.clone());
        }
    }
    if changed {
        Filtered::Rewrite(rebuild(text, &next))
    } else {
        Filtered::Keep
    }
}

/// `narrowTypeOwnedPsetLine`: narrow omitted references out of
/// `IfcTypeObject.HasPropertySets` (slot 5, `OPTIONAL SET [1:?]` across
/// IFC2X3/IFC4/IFC4X3) without touching `RepresentationMaps` or other slots.
fn narrow_type_owned_pset_slot(text: &str, excluded: &dyn Fn(u32) -> bool) -> Filtered {
    let slot_idx = slot::IfcTypeObject::HAS_PROPERTY_SETS.index();
    let Some((_, mut args)) = read_slots(text) else { return Filtered::Keep };
    let Some(raw) = args.get(slot_idx) else { return Filtered::Keep };
    let Some((lead, body, trail)) = unwrap_list_slot(raw) else { return Filtered::Keep };
    let items = split_list_body(body);
    let survivors: Vec<&String> = items.iter().filter(|i| !bare_ref(i).is_some_and(excluded)).collect();
    if survivors.len() == items.len() {
        return Filtered::Keep;
    }
    let replacement = if survivors.is_empty() {
        format!("{lead}${trail}")
    } else {
        let joined: Vec<&str> = survivors.iter().map(|s| s.as_str()).collect();
        format!("{lead}({}){trail}", joined.join(","))
    };
    args[slot_idx] = replacement;
    Filtered::Rewrite(rebuild(text, &args))
}

/// Whether `NONREL_AGGREGATE_SLOTS` (sorted by schema, then type) has a row
/// for `upper` in `schema`.
fn has_aggregate_rows(schema: &str, upper: &str) -> bool {
    let at = NONREL_AGGREGATE_SLOTS.partition_point(|r| (r.0, r.1) < (schema, upper));
    NONREL_AGGREGATE_SLOTS.get(at).is_some_and(|r| r.0 == schema && r.1 == upper)
}

/// `filterHiddenRefsFromRelationshipLine` for a relationship's own line: `text`
/// without the references `gone` names. `None` when nothing would remain.
pub(crate) fn without_references(text: &str, gone: &dyn Fn(u32) -> bool) -> Option<String> {
    match relationship(text, gone, None)? {
        Filtered::Keep => Some(text.to_string()),
        Filtered::Rewrite(t) => Some(t),
        Filtered::Withhold(_) => None,
    }
}

/// The source pass's filter for one line of effective type `upper`.
pub(crate) fn filter_source_line(
    text: &str,
    id: u32,
    upper: &str,
    schema: &str,
    excluded: &dyn Fn(u32) -> bool,
    any_excluded: bool,
) -> Filtered {
    if upper.starts_with("IFCREL") {
        return relationship(text, excluded, None).unwrap_or_else(|| Filtered::Withhold(withheld(id, upper, true)));
    }
    if STYLE_RESCUE_TYPES.contains(&upper) {
        let registry = matches!(schema, "IFC2X3" | "IFC4" | "IFC4X3").then_some(schema);
        return relationship(text, excluded, registry.or(Some("")))
            .unwrap_or_else(|| Filtered::Withhold(withheld(id, upper, false)));
    }
    if !any_excluded {
        return Filtered::Keep;
    }
    if is_type_class(upper) {
        return narrow_type_owned_pset_slot(text, excluded);
    }
    let registry = if matches!(schema, "IFC2X3" | "IFC4" | "IFC4X3") { schema } else { "" };
    // Narrowing changes nothing for a type with no bounded aggregate slot in
    // this schema; skip the split for them.
    if !has_aggregate_rows(registry, upper) {
        return Filtered::Keep;
    }
    narrow(text, excluded, upper, registry)
}

/// Apply the same filters to edited, unedited, and newly created records.
pub(crate) fn filter_log_line(pass: &mut super::pass::Pass<'_, '_>, line: String, id: u32, upper: &str) -> Result<String, String> {
    let line = match filter_source_line(&line, id, upper, pass.schema, &|id| pass.is_omitted(id), !pass.overlay.tombstones.is_empty() || !pass.left_out.is_empty()) {
        Filtered::Keep => line,
        Filtered::Rewrite(line) => line,
        Filtered::Withhold(warning) => return Err(warning),
    };
    if upper == "IFCRELDEFINESBYTYPE" && !pass.overlay.retypes.is_empty() {
        if let Some((narrowed, warning)) = type_assignments::after_retypes(pass, &line, id) {
            let Some(narrowed) = narrowed else { return Err(warning) };
            pass.warnings.push(warning);
            return Ok(narrowed);
        }
    }
    Ok(line)
}

#[path = "refilter_type_assignments.rs"]
mod type_assignments;

#[cfg(test)]
#[path = "refilter_tests.rs"]
mod tests;
