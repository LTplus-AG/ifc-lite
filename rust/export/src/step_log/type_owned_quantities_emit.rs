// SPDX-License-Identifier: MPL-2.0
//! Emit type-owned quantity copies for HasPropertySets (#15104).

use std::collections::HashSet;

use ifc_lite_core::IfcType;

use crate::step_record_frame::record_head;
use crate::step_text::quoted;

use super::base::{QSet, Quantity};
use super::counts::quantity_token;
use super::extract::extract_entity;
use super::generate::{global_id, pset_token, quantity_entity};
use super::jsval::JsVal;
use super::ledger::Kind;
use super::lines::{read_slots, replace_argument};
use super::pass::Pass;
use super::type_owned_quantities::{TypeQuantityPlan, TypeQuantitySource};
use super::type_owned_quantities_units::{deleted_unit, edit_changes_unit, edited_quantity_unit, UnitDecision};
use super::type_quantity_projection::type_set_line;
use super::unit_writer::UnitWriter;
use super::values::Unwritable;

type EmittedSet = (Vec<(u32, String)>, u32);

fn has_formula_slot(schema: &str, entity: &str) -> bool {
    ifc_lite_core::attribute_names_for_schema(schema, entity)
        .unwrap_or_else(|| IfcType::from_str(entity).attribute_names())
        .contains(&"Formula")
}

fn generate_atom(
    pass: &mut Pass<'_, '_>,
    units: &mut UnitWriter,
    host: u32,
    set_name: &str,
    q: &Quantity,
) -> Result<(u32, String), Unwritable> {
    let target_type = quantity_entity(q.ty);
    let unit = units.resolve_new_quantity_unit(pass, host, set_name, q, target_type)?;
    let id = pass.allocate()?;
    let formula = if has_formula_slot(pass.schema, target_type) { ",$" } else { "" };
    let val = quantity_token(pass, host, id, set_name, q)?;
    Ok((id, format!("#{id}={target_type}({},$,{unit},{val}{formula});", quoted(&q.name))))
}

/// `line` as record `id` of class `ty`, without a `Unit`.
fn without_unit(line: &str, id: u32, ty: &str) -> Option<String> {
    let (_, slots) = read_slots(&replace_argument(line, 2, "$")?)?;
    Some(format!("#{id}={ty}({});", slots.join(",")))
}

/// `generateTypeQuantityCopy`: copy edited atoms only; untouched units,
/// Description, Formula and opaque physical quantities keep their source IDs.
fn generate_copy(
    pass: &mut Pass<'_, '_>,
    units: &mut UnitWriter,
    host: u32,
    qset: &QSet,
    source: &TypeQuantitySource,
) -> Result<EmittedSet, Unwritable> {
    let mut lines = Vec::new();
    let mut member_ids = Vec::new();
    let mut used_names: HashSet<String> = HashSet::new();
    let mut remaining: Vec<&Quantity> = Vec::new();
    for q in &qset.quantities {
        match remaining.iter_mut().find(|existing| existing.name == q.name) {
            Some(slot) => *slot = q,
            None => remaining.push(q),
        }
    }
    for &id in &source.members {
        if !pass.will_be_emitted(id) {
            continue;
        }
        let line = type_set_line(pass, id)?;
        let (_, ty, attrs) =
            extract_entity(&line).ok_or_else(|| Unwritable(format!("Type quantity source #{id} cannot be decoded")))?;
        let name = attrs.first().and_then(JsVal::as_str);
        let first = name.is_some_and(|n| used_names.insert(n.to_string()));
        let quantity = name.and_then(|n| qset.quantities.iter().find(|q| q.name == n));
        let base = name.and_then(|n| source.base_quantities.iter().find(|q| q.name == n));
        let simple = IfcType::from_str(&ty).is_subtype_of(IfcType::IfcPhysicalSimpleQuantity);
        if simple && first && base.is_some() && quantity.is_none() {
            continue;
        }
        if let Some(n) = name {
            remaining.retain(|q| q.name != n);
        }
        let edit = quantity.and_then(|q| source.edits.get(&q.name));
        let native_unit = attrs.get(ifc_lite_core::slot::IfcPhysicalSimpleQuantity::UNIT.index());
        let has_native_unit = !matches!(native_unit, None | Some(JsVal::Null));
        let deleted = if simple { deleted_unit(pass, &attrs) } else { None };
        let changed = first
            && quantity.is_some_and(|q| {
                let same_kind = base.is_some_and(|b| q.ty == b.ty);
                base.is_none_or(|b| q.ty != b.ty || q.value != b.value)
                    || edit.is_some_and(|e| edit_changes_unit(e, source.base_units.get(&q.name), same_kind))
                    || (simple && edit.is_some_and(|e| e.unit_removed) && has_native_unit)
            });
        let slot_err = || Unwritable("Type quantity copy cannot preserve its native STEP slots".into());
        let Some(q) = quantity.filter(|_| changed) else {
            if deleted.is_none() {
                member_ids.push(id);
                continue;
            }
            units.report_dropped_unit(pass, host, format!("{}.{}", qset.name, name.unwrap_or_default()), &ty, deleted);
            let new_id = pass.allocate()?;
            lines.push((new_id, without_unit(&line, new_id, &ty).ok_or_else(slot_err)?));
            member_ids.push(new_id);
            continue;
        };
        if !simple {
            return Err(Unwritable(format!("Type quantity #{id} requires an explicit native entity edit")));
        }
        let target_type = quantity_entity(q.ty);
        let same_kind = ty == target_type;
        let mut copy = line;
        let symbol = source.base_units.get(&q.name).and_then(|u| u.symbol.as_deref());
        let subject = format!("{}.{}", qset.name, q.name);
        match edited_quantity_unit(edit, same_kind, symbol) {
            UnitDecision::Kept if deleted.is_none() => {}
            UnitDecision::Removed => copy = replace_argument(&copy, 2, "$").ok_or_else(slot_err)?,
            UnitDecision::Dropped | UnitDecision::Kept => {
                if has_native_unit {
                    let native_id = native_unit
                        .and_then(JsVal::as_num)
                        .and_then(|n| (n.is_finite() && n.fract() == 0.0 && (1.0..=u32::MAX as f64).contains(&n)).then_some(n as u32));
                    units.report_dropped_unit(pass, host, subject, target_type, native_id);
                    copy = replace_argument(&copy, 2, "$").ok_or_else(slot_err)?;
                }
            }
            UnitDecision::Named(named) => {
                let unit_token = units.resolve_named_quantity_unit(pass, host, subject, target_type, named, q.unit_si_scale)?;
                copy = replace_argument(&copy, 2, &unit_token).ok_or_else(slot_err)?;
            }
        }
        let new_id = pass.allocate()?;
        let val_token = quantity_token(pass, host, new_id, &qset.name, q)?;
        copy = replace_argument(&copy, 3, &val_token).ok_or_else(slot_err)?;
        let (_, slots) =
            read_slots(&copy).ok_or_else(|| Unwritable("Type quantity edited copy has invalid native slots".into()))?;
        lines.push((new_id, format!("#{new_id}={target_type}({});", slots.join(","))));
        member_ids.push(new_id);
    }
    for q in remaining {
        let (new_id, line) = generate_atom(pass, units, host, &qset.name, q)?;
        lines.push((new_id, line));
        member_ids.push(new_id);
    }
    if member_ids.is_empty() {
        return Err(Unwritable("An empty native type quantity copy cannot be emitted".into()));
    }
    let set_id = pass.allocate()?;
    let guid = global_id(pass, host, set_id);
    let refs_token = pset_token(&member_ids);
    let slot_err = || Unwritable("Type quantity copy cannot preserve its native STEP slots".into());
    let set_line = replace_argument(&source.line, 0, &format!("'{guid}'"))
        .and_then(|s| replace_argument(&s, 5, &refs_token))
        .ok_or_else(slot_err)?;
    let head = record_head(&set_line).ok_or_else(slot_err)?;
    lines.push((set_id, format!("#{set_id}{}", &set_line[head.eq..])));
    Ok((lines, set_id))
}

fn generate_new(
    pass: &mut Pass<'_, '_>,
    units: &mut UnitWriter,
    host: u32,
    qset: &QSet,
) -> Result<Option<EmittedSet>, Unwritable> {
    let mut lines = Vec::new();
    let mut member_ids = Vec::new();
    for q in &qset.quantities {
        let (id, line) = generate_atom(pass, units, host, &qset.name, q)?;
        lines.push((id, line));
        member_ids.push(id);
    }
    if member_ids.is_empty() {
        return Ok(None);
    }
    let set_id = pass.allocate()?;
    let guid = global_id(pass, host, set_id);
    let owner = pass.owner_history_token(host);
    let refs = member_ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
    lines
        .push((set_id, format!("#{set_id}=IFCELEMENTQUANTITY('{guid}',{owner},{},$,$,({refs}));", quoted(&qset.name))));
    Ok(Some((lines, set_id)))
}

/// Emit every type-owned quantity set for `host` and record replacement/added IDs.
pub(crate) fn emit_type_qsets(
    pass: &mut Pass<'_, '_>,
    units: &mut UnitWriter,
    host: u32,
    plans: &[TypeQuantityPlan],
) -> Result<(), Unwritable> {
    for plan in plans {
        match &plan.source {
            Some(source) => {
                let (lines, set_id) = generate_copy(pass, units, host, &plan.qset, source)?;
                let unit_lines = units.take_lines();
                if !lines.is_empty() {
                    pass.ledger.record_emitted(host, Kind::QuantitySet);
                }
                pass.new_entity_count += unit_lines.len() + lines.len();
                pass.generated.extend(unit_lines);
                pass.generated.extend(lines);
                if let Some(map) = pass.type_owned_quantities.replacements.get_mut(&host) {
                    map.insert(source.set_id, Some(set_id));
                }
            }
            None => {
                if let Some((lines, set_id)) = generate_new(pass, units, host, &plan.qset)? {
                    let unit_lines = units.take_lines();
                    if !lines.is_empty() {
                        pass.ledger.record_emitted(host, Kind::QuantitySet);
                    }
                    pass.new_entity_count += unit_lines.len() + lines.len();
                    pass.generated.extend(unit_lines);
                    pass.generated.extend(lines);
                    pass.type_owned_quantities.added.entry(host).or_default().push(set_id);
                }
            }
        }
    }
    Ok(())
}
