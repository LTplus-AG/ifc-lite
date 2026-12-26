// SPDX-License-Identifier: MPL-2.0
//! Record generation for type-owned quantity sets (`generateTypeQuantityCopy` in
//! `step-type-owned-quantities.ts`, #15104).

use std::collections::HashSet;

use crate::step_record_frame::record_head;
use crate::step_text::quoted;

use super::base::{QSet, Quantity};
use super::extract::extract_entity;
use super::generate::{global_id, quantity_entity};
use super::jsval::JsVal;
use super::lines::{read_slots, replace_argument};
use super::live_members::current_line;
use super::pass::Pass;
use super::type_owned_quantities::{
    is_simple_quantity, TypeQuantityCopy, TypeQuantitySource, NAME_SLOT, SET_GUID_SLOT, SET_MEMBERS_SLOT, VALUE_SLOT,
};
use super::values::Unwritable;

const UNIT_SLOT: usize = 2;

type Line = (u32, String);
type GeneratedSet = (Vec<Line>, u32);

fn formula_suffix(schema: &str, entity: &str) -> &'static str {
    let has = ifc_lite_core::attribute_names_for_schema(schema, entity)
        .unwrap_or_else(|| ifc_lite_core::IfcType::from_str(entity).attribute_names())
        .contains(&"Formula");
    if has { ",$" } else { "" }
}

fn replace_slot(line: &str, slot: usize, value: &str) -> Result<String, Unwritable> {
    replace_argument(line, slot, value)
        .ok_or_else(|| Unwritable("Type quantity copy cannot preserve its native STEP slots".into()))
}

fn generate_copy(
    pass: &mut Pass<'_, '_>,
    host: u32,
    qset: &QSet,
    source: &TypeQuantitySource,
) -> Result<GeneratedSet, Unwritable> {
    let mut lines = Vec::new();
    let mut member_ids = Vec::new();
    let mut used_names = HashSet::new();
    let mut remaining: Vec<Option<&Quantity>> = qset.quantities.iter().map(Some).collect();

    for &id in &source.members {
        if !pass.will_be_emitted(id) {
            continue;
        }
        let Some(line) = current_line(pass, id)?.map(|c| c.into_owned()) else { continue };
        let Some((_, ty, attrs)) = extract_entity(&line) else {
            member_ids.push(id);
            continue;
        };
        let name = attrs.get(NAME_SLOT).and_then(JsVal::as_str);
        let first = name.is_some_and(|n| used_names.insert(n.to_string()));
        let quantity = name.and_then(|n| qset.quantities.iter().find(|q| q.name == n));
        let base = name.and_then(|n| source.base_quantities.iter().find(|q| q.name == n));
        let simple = is_simple_quantity(&ty);
        if simple && first && base.is_some() && quantity.is_none() {
            continue;
        }
        if let Some(n) = name {
            for slot in &mut remaining {
                if slot.is_some_and(|q| q.name == n) {
                    *slot = None;
                }
            }
        }
        let names_unit = name.is_some_and(|n| {
            pass.overlay
                .quants
                .get(&(host, qset.name.clone(), n.to_string()))
                .is_some_and(|m| m.names_unit)
        });
        let changed = first
            && quantity.is_some_and(|q| base.is_none_or(|b| q.ty != b.ty || q.value != b.value) || names_unit);
        let (true, Some(q)) = (changed, quantity) else {
            member_ids.push(id);
            continue;
        };
        if !simple {
            return Err(Unwritable(format!("Type quantity #{id} requires an explicit native entity edit")));
        }
        let target_type = quantity_entity(q.ty);
        let new_id = pass.allocate()?;
        let val_tok = super::counts::quantity_token(pass, host, new_id, &qset.name, q)?;
        let mut copy = replace_slot(&line, VALUE_SLOT, &val_tok)?;
        if ty != target_type || names_unit {
            copy = replace_slot(&copy, UNIT_SLOT, "$")?;
        }
        let (_, slots) = read_slots(&copy)
            .ok_or_else(|| Unwritable("Type quantity edited copy has invalid native slots".into()))?;
        lines.push((new_id, format!("#{new_id}={target_type}({});", slots.join(","))));
        member_ids.push(new_id);
    }

    for q in remaining.into_iter().flatten() {
        let new_id = pass.allocate()?;
        let entity = quantity_entity(q.ty);
        let formula = formula_suffix(pass.schema, entity);
        let val_tok = super::counts::quantity_token(pass, host, new_id, &qset.name, q)?;
        lines.push((new_id, format!("#{new_id}={entity}({},$,$,{val_tok}{formula});", quoted(&q.name))));
        member_ids.push(new_id);
    }

    if member_ids.is_empty() {
        return Err(Unwritable("An empty native type quantity copy cannot be emitted".into()));
    }
    let set_id = pass.allocate()?;
    let guid = global_id(pass, host, set_id);
    let refs = format!("({})", member_ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(","));
    let set_line = replace_slot(&source.line, SET_GUID_SLOT, &format!("'{guid}'"))?;
    let set_line = replace_slot(&set_line, SET_MEMBERS_SLOT, &refs)?;
    let eq = record_head(&set_line)
        .map(|h| h.eq)
        .ok_or_else(|| Unwritable("Type quantity copy cannot preserve its native STEP slots".into()))?;
    lines.push((set_id, format!("#{set_id}{}", &set_line[eq..])));
    Ok((lines, set_id))
}

fn generate_new_set(
    pass: &mut Pass<'_, '_>,
    host: u32,
    qset: &QSet,
) -> Result<Option<GeneratedSet>, Unwritable> {
    let mut lines = Vec::new();
    let mut refs = Vec::new();
    for q in &qset.quantities {
        let id = pass.allocate()?;
        let entity = quantity_entity(q.ty);
        let formula = formula_suffix(pass.schema, entity);
        let val_tok = super::counts::quantity_token(pass, host, id, &qset.name, q)?;
        lines.push((id, format!("#{id}={entity}({},$,$,{val_tok}{formula});", quoted(&q.name))));
        refs.push(format!("#{id}"));
    }
    if refs.is_empty() {
        return Ok(None);
    }
    let set_id = pass.allocate()?;
    let guid = global_id(pass, host, set_id);
    let owner = pass.owner_history_token(host);
    lines.push((
        set_id,
        format!("#{set_id}=IFCELEMENTQUANTITY('{guid}',{owner},{},$,$,({}));", quoted(&qset.name), refs.join(",")),
    ));
    Ok(Some((lines, set_id)))
}

/// Generate records for every edited/new type-owned quantity set on `host`,
/// updating `pass.type_owned_quantities` before the `HasPropertySets` rewrite.
pub(crate) fn generate_type_quantity_lines(
    pass: &mut Pass<'_, '_>,
    host: u32,
    copies: &[TypeQuantityCopy],
) -> Result<Vec<(u32, String)>, Unwritable> {
    let mut all_lines = Vec::new();
    for copy in copies {
        match &copy.source {
            Some(source) => {
                let (lines, set_id) = generate_copy(pass, host, &copy.qset, source)?;
                all_lines.extend(lines);
                if let Some(entry) = pass.type_owned_quantities.iter_mut().find(|e| e.entity == host) {
                    entry.replacements.insert(source.set_id, Some(set_id));
                }
            }
            None => {
                if let Some((lines, set_id)) = generate_new_set(pass, host, &copy.qset)? {
                    all_lines.extend(lines);
                    if let Some(entry) = pass.type_owned_quantities.iter_mut().find(|e| e.entity == host) {
                        entry.added.push(set_id);
                    }
                }
            }
        }
    }
    Ok(all_lines)
}
