// SPDX-License-Identifier: MPL-2.0
//! The entities the session created (`step-overlay-entities.ts`,
//! `step-overlay-attribute-overrides.ts`): each payload serialized slot by
//! slot, re-laid-out when retyped, with the session's named and positional
//! edits (and a repointed `HasPropertySets`) applied on top.

use ifc_lite_core::slot;
use serde_json::Value;

use super::attrs::{attr_names, named_attribute};
use crate::step_text::quoted;
use super::lines::split_args;
use super::pass::Pass;
use super::refilter::filter_log_line;
use super::relation_splits::{narrow, part_lines};
use super::retype::retype_tokens;
use super::values::{attribute_slot, positional_override, Unwritable};

/// `applyOverlayEntityOverrides`.
fn overrides(
    pass: &mut Pass<'_, '_>,
    id: u32,
    args_text: &str,
    upper: &str,
    positionals: &[(usize, Value)],
) -> Result<String, Unwritable> {
    let mut args = split_args(args_text)
        .ok_or_else(|| Unwritable("Cannot apply an overlay override to an invalid STEP argument list.".to_string()))?;
    let names = attr_names(upper, "");
    let named: Vec<(usize, String, bool)> = pass
        .attribute_edits(id)
        .unwrap_or(&[])
        .iter()
        .filter_map(|(n, v)| names.iter().position(|m| m == n).map(|i| (i, v.clone(), pass.text_edits.contains(&(id, n.clone())))))
        .collect();
    let pad = named.iter().any(|(i, _, _)| *i >= args.len())
        || positionals.iter().any(|(i, _)| *i >= args.len() && *i < names.len());
    if pad {
        while args.len() < names.len() {
            args.push("$".to_string());
        }
    }
    for (index, value, text) in named {
        match if text { Some(quoted(&value)) } else { named_attribute(upper, index, &value, &args[index], pass.schema) } {
            Some(s) => args[index] = s,
            None => pass.warnings.push(format!(
                "entity #{id}: attribute {} not written - {} is not a number and the slot is REAL-typed",
                names.get(index).copied().unwrap_or(""),
                Value::String(value)
            )),
        }
    }
    for (index, value) in positionals {
        if *index < args.len() {
            args[*index] = positional_override(upper, *index, value, &args[*index], pass.schema)?;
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
        let mut args_text = match &retype {
            Some((new_type, predefined)) => {
                let tokens: Result<Vec<String>, Unwritable> = entity
                    .attributes
                    .iter()
                    .enumerate()
                    .map(|(i, v)| attribute_slot(&record_upper, i, v, pass.schema))
                    .collect();
                let (tokens, _) = retype_tokens(&tokens?, &entity.entity_type, new_type, predefined.as_deref(), pass.schema);
                tokens.join(",")
            }
            None => {
                let tokens: Result<Vec<String>, Unwritable> = entity
                    .attributes
                    .iter()
                    .enumerate()
                    .map(|(i, v)| attribute_slot(&record_upper, i, v, pass.schema))
                    .collect();
                tokens?.join(",")
            }
        };
        let mut positionals = pass.overlay.positionals(id).to_vec();
        if let Some(value) = pass.overlay_type_owned.iter().find(|(e, _)| *e == id).map(|(_, v)| v.clone()) {
            let pset_slot = slot::IfcTypeObject::HAS_PROPERTY_SETS.index();
            match positionals.iter_mut().find(|(i, _)| *i == pset_slot) {
                Some(slot) => slot.1 = value,
                None => positionals.push((pset_slot, value)),
            }
        }
        if pass.attribute_edits(id).is_some_and(|e| !e.is_empty()) || !positionals.is_empty() {
            args_text = overrides(pass, id, &args_text, &upper, &positionals)?;
        }
        // Same copy-on-write narrowing as a source relation (#5794).
        let whole = format!("#{id}={upper}({args_text});");
        let Some(line) = narrow(pass, id, whole.clone(), true) else { continue };
        let line = match filter_log_line(pass, line, id, &upper) {
            Ok(line) => line,
            Err(warning) => {
                if !pass.left_out.is_empty() { pass.withheld_created.push(id); }
                pass.warnings.push(warning);
                continue;
            }
        };
        let parts = part_lines(pass, id, &whole)?;
        pass.created_lines.push((id, line));
        pass.created_lines.extend(parts);
        pass.new_entity_count += 1;
    }
    Ok(())
}
