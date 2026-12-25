// SPDX-License-Identifier: MPL-2.0
//! The entities the session created (`step-overlay-entities.ts`,
//! `step-overlay-attribute-overrides.ts`): each payload serialized slot by
//! slot, re-laid-out when retyped, with the session's named and positional
//! edits (and a repointed `HasPropertySets`) applied on top.

use ifc_lite_core::slot;
use serde_json::Value;

use super::attrs::{is_real_slot, named_attribute, no_such_attribute, not_a_number, not_a_number_value, schema_names};
use crate::step_text::quoted;
use super::lines::split_args;
use super::pass::Pass;
use super::refilter::filter_log_line;
use super::relation_splits::{narrow, part_lines};
use super::retype::retype_tokens;
use super::rounded::Rounded;
use super::values::{positional_override, Unwritable};

/// `applyOverlayEntityOverrides`.
fn overrides(
    pass: &mut Pass<'_, '_>,
    id: u32,
    args_text: &str,
    upper: &str,
    positionals: &[(usize, Value)],
    rounded: &mut Rounded,
) -> Result<String, Unwritable> {
    let mut args = split_args(args_text)
        .ok_or_else(|| Unwritable("Cannot apply an overlay override to an invalid STEP argument list.".to_string()))?;
    // By the schema of the file: IFC2X3 orders some classes differently (#15028).
    let names = schema_names(upper, pass.schema);
    let mut named: Vec<(usize, String, bool)> = Vec::new();
    let mut refused = Vec::new();
    for (name, value) in pass.attribute_edits(id).unwrap_or(&[]) {
        match names.iter().position(|n| n == name) {
            Some(index) => named.push((index, value.clone(), pass.text_edits.contains(&(id, name.clone())))),
            None => refused.push(format!("entity #{id}: attribute {name} not written - {}", no_such_attribute(value, upper, pass.schema))),
        }
    }
    pass.warnings.append(&mut refused);
    let pad = named.iter().any(|(i, _, _)| *i >= args.len())
        || positionals.iter().any(|(i, _)| *i >= args.len() && *i < names.len());
    if pad {
        while args.len() < names.len() {
            args.push("$".to_string());
        }
    }
    for (index, value, text) in named {
        let name = names[index];
        let to = pass.write_as();
        let mut reason = None;
        match rounded.slot(index, |notes| if text { Ok(Some(quoted(&value))) } else { named_attribute(upper, name, index, &value, &args[index], to, notes, &mut reason) }) {
            Some(s) => args[index] = s,
            None => pass.warnings.push(format!("entity #{id}: attribute {name} not written - {}", reason.unwrap_or_else(|| not_a_number(&value, is_real_slot(upper, index, to.schema))))),
        }
    }
    for (index, value) in positionals {
        if *index < args.len() {
            let mut bad = None;
            let to = pass.write_as();
            match rounded.slot(*index, |notes| positional_override(upper, *index, value, &args[*index], to, notes, &mut bad)) {
                Some(token) => args[*index] = token,
                None => {
                    if let Some(val) = bad {
                        let name = names.get(*index).map_or_else(|| index.to_string(), |n| (*n).to_string());
                        pass.warnings.push(format!("entity #{id}: attribute {name} not written - {}", not_a_number_value(&val, is_real_slot(upper, *index, to.schema))));
                    }
                }
            }
        }
    }
    Ok(args.join(","))
}

/// `writeOverlayCreatedEntities`, into `pass.created_lines`.
pub(crate) fn write_created(pass: &mut Pass<'_, '_>) -> Result<(), Unwritable> {
    let entities = pass.overlay.new_entities.clone();
    for entity in entities {
        let id = entity.express_id;
        if pass.skip.contains(&id) {
            continue;
        }
        // The authored class becomes the record keyword verbatim, so it is held
        // to the name `setEntityType` accepts: anything else
        // (`IfcWall($);\n#1=…`) would write records nobody created (#7682,
        // EXPORT-STEP-26). The TypeScript writer refuses the same payload.
        if !super::entities::is_entity_name(&entity.entity_type) {
            return Err(Unwritable(format!(
                "created entity #{id}: \"{}\" is not a recognizable IFC entity name",
                entity.entity_type
            )));
        }
        let retype = pass.overlay.retypes.get(&id).cloned();
        let effective = retype.as_ref().map_or(entity.entity_type.clone(), |(t, _)| t.clone());
        let upper = effective.to_uppercase();
        let record_upper = entity.entity_type.to_uppercase();
        let mut rounded = Rounded::default();
        let mut rejected = Vec::new();
        let mut tokens = entity.authored_slots(&record_upper, pass.write_as(), &mut rounded, &mut rejected);
        let authored_names = schema_names(&record_upper, pass.schema);
        for (index, val) in rejected {
            let name = authored_names.get(index).map_or_else(|| index.to_string(), |n| (*n).to_string());
            pass.warnings.push(format!("entity #{id}: attribute {name} not written - {}", not_a_number_value(&val, is_real_slot(&record_upper, index, pass.schema))));
        }
        if let Some((new_type, predefined)) = &retype {
            tokens = retype_tokens(&tokens, &entity.entity_type, new_type, predefined.as_deref(), pass.schema).0;
            rounded = rounded.retyped(&record_upper, &upper, pass.schema);
        }
        let mut args_text = tokens.join(",");
        let mut positionals = pass.overlay.positionals(id).to_vec();
        if let Some(value) = pass.overlay_type_owned.iter().find(|(e, _)| *e == id).map(|(_, v)| v.clone()) {
            let pset_slot = slot::IfcTypeObject::HAS_PROPERTY_SETS.index();
            match positionals.iter_mut().find(|(i, _)| *i == pset_slot) {
                Some(slot) => slot.1 = value,
                None => positionals.push((pset_slot, value)),
            }
        }
        if pass.attribute_edits(id).is_some_and(|e| !e.is_empty()) || !positionals.is_empty() {
            args_text = overrides(pass, id, &args_text, &upper, &positionals, &mut rounded)?;
        }
        rounded.refuse_unwritable()?;
        // Same copy-on-write narrowing as a source relation (#5794).
        let whole = format!("#{id}={upper}({args_text});");
        let Some(line) = narrow(pass, id, whole.clone(), true) else {
            pass.withheld_by_filter.insert(id);
            continue;
        };
        let line = match filter_log_line(pass, line, id, &upper) {
            Ok(line) => line,
            Err(warning) => {
                pass.withheld_by_filter.insert(id);
                if !pass.left_out.is_empty() { pass.withheld_created.push(id); }
                pass.warnings.push(warning);
                continue;
            }
        };
        rounded.report(pass, id, &upper);
        let parts = part_lines(pass, id, &whole)?;
        pass.created_lines.push((id, line));
        pass.created_lines.extend(parts);
        pass.new_entity_count += 1;
    }
    Ok(())
}

#[cfg(test)]
#[path = "created_tests.rs"]
mod tests;
