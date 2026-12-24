// SPDX-License-Identifier: MPL-2.0
//! The quantity sets of the generation phase (`generateQuantitySetEntities`),
//! beside the property sets of [`super::generate`].

use std::collections::HashSet;

use crate::step_text::quoted;

use super::base::{qty, Quantity};
use super::generate::{append_reference, defines_by_properties, set_global_id, set_record, Line, Part};
use super::pass::Pass;
use super::quantity_sources::QuantityCopy;
use super::quantity_units::KeptUnit;
use super::unit_writer::{unit_token, UnitUse, UnitWriter};
use super::values::Unwritable;

pub(crate) fn quantity_entity(ty: u8) -> &'static str {
    match ty {
        qty::LENGTH => "IFCQUANTITYLENGTH",
        qty::AREA => "IFCQUANTITYAREA",
        qty::VOLUME => "IFCQUANTITYVOLUME",
        qty::WEIGHT => "IFCQUANTITYWEIGHT",
        qty::TIME => "IFCQUANTITYTIME",
        qty::NUMBER => "IFCQUANTITYNUMBER",
        _ => "IFCQUANTITYCOUNT",
    }
}

/// The `Unit` a row is written with: the one of its source record, else the one it names. The unit of a quantity from
/// the file is its own; `unit` is one an edit named (#14672).
fn quantity_unit(pass: &mut Pass<'_, '_>, units: &mut UnitWriter, kept: KeptUnit, q: &Quantity, subject: UnitUse<'_>) -> Result<Option<u32>, Unwritable> {
    match kept {
        KeptUnit::Keep(id) if pass.will_be_emitted(id) && !pass.left_out.contains(&id) => return Ok(Some(id)),
        KeptUnit::Dropped(id) => units.report_dropped(pass, id, subject),
        _ => {}
    }
    let own = q.own_value();
    match q.unit.as_deref().or(own.map(|(symbol, _)| symbol)) {
        // An edit that repeats the symbol shown for the file's own unit means that unit, whatever its size.
        Some(name) => units.reference(pass, name, None, own.filter(|(symbol, _)| *symbol == name).map(|(_, size)| size), subject),
        None => {
            if q.own.is_some() {
                units.report_dropped(pass, None, subject);
            }
            Ok(None)
        }
    }
}

/// `generateQuantitySetEntities`. Written in the SOURCE schema's layout
/// (`Formula` only where the source schema declares it); the writer converts
/// them to the target with every other record (#7378, #7682).
pub(super) fn qset_lines(
    pass: &mut Pass<'_, '_>,
    host: u32,
    qsets: &[QuantityCopy],
    claimed: &mut HashSet<u32>,
    units: &mut UnitWriter,
) -> Result<Vec<Line>, Unwritable> {
    let mut lines = Vec::new();
    let owner = pass.owner_history_token(host);
    for qset in qsets {
        let mut refs = String::new();
        let start = lines.len();
        for member in &qset.members {
            // A quantity nobody edited stays the record of the file, a complex one with all it holds (#15056).
            if let Some(id) = member.id.filter(|&id| pass.will_be_emitted(id) && !pass.skip.contains(&id)) {
                append_reference(&mut refs, id);
                continue;
            }
            let Some(q) = &member.row else { continue };
            let entity = quantity_entity(q.ty);
            let subject = UnitUse { entity: host, set: &qset.name, member: &q.name, quantity: Some(entity) };
            let unit = unit_token(quantity_unit(pass, units, member.unit, q, subject)?);
            let id = pass.allocate()?;
            // Formula was added in IFC4; the canonical schema registry also
            // drives the TypeScript writer (#7378).
            let formula = if ifc_lite_core::attribute_names_for_schema(pass.schema, entity)
                .unwrap_or_else(|| ifc_lite_core::IfcType::from_str(entity).attribute_names())
                .contains(&"Formula")
            {
                ",$"
            } else {
                ""
            };
            let value = super::counts::quantity_token(pass, host, id, &qset.name, q)?;
            lines.push((id, format!("#{id}={entity}({},$,{unit},{value}{formula});", quoted(&q.name))));
            append_reference(&mut refs, id);
        }
        if refs.is_empty() {
            continue;
        }
        let set_id = pass.allocate()?;
        let kept = qset.replaces.as_ref().map(|(set, rels)| (*set, rels.as_slice()));
        let guid = set_global_id(pass, claimed, kept, Part::Set, host, set_id);
        lines.push(set_record(set_id, &guid, &owner, "IFCELEMENTQUANTITY", &qset.name, qset.text.as_deref().unwrap_or("$,$"), &refs));
        let rel_id = pass.allocate()?;
        let guid = set_global_id(pass, claimed, kept, Part::Rel, host, rel_id);
        lines.push(defines_by_properties(rel_id, &guid, &owner, host, set_id));
        // The units the set names are written ahead of it.
        lines.splice(start..start, units.take_lines());
    }
    Ok(lines)
}
