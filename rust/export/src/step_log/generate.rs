// SPDX-License-Identifier: MPL-2.0
//! The generation phase (`step-property-set-generators.ts`,
//! `step-property-sets.ts`): the regenerated property and quantity sets, and
//! the type-object lines whose `HasPropertySets` is repointed at them.
//!
//! GlobalIds of the generated roots are the one place the two writers differ
//! by design: the TypeScript side draws them from a random source unless the
//! caller seeds one, and a native host has no such source to share. They are
//! minted here from the host and the new record's id with
//! [`crate::deterministic_global_id`], so a re-export is byte-reproducible.
//! A set or relation that wholly replaces one from the file keeps that
//! record's GlobalId in both writers instead (#12616).

use std::collections::{HashMap, HashSet};
use std::fmt::Write;

use ifc_lite_core::slot;

use crate::deterministic_global_id;
use crate::step_text::quoted;

use super::base::{qty, PSet};
use super::collect::Collected;
use super::cow::{next_occurrence, ReuseByName};
use super::enumerated::enumerated_tokens;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::chronological_sets::{generate_scoped_sets, resolve_owned};
use super::nominal::serialize_nominal_value_with_override;
use super::pass::Pass;
use super::quantity_sources::QuantityCopy;
use super::type_owned_quantities::{apply_type_quantity_repoint, type_owners};
use super::type_owned_quantity_emit::generate_type_quantity_lines;
use super::units::find_value_unit_reference;
use super::values::Unwritable;

/// A generated record: its id (for the converter) and its line.
type Line = (u32, String);

fn append_reference(refs: &mut String, id: u32) {
    if !refs.is_empty() {
        refs.push(',');
    }
    write!(refs, "#{id}").expect("writing to a String cannot fail");
}

#[inline(never)]
fn defines_by_properties(rel: u32, guid: &str, owner: &str, host: u32, set: u32) -> Line {
    (rel, format!("#{rel}=IFCRELDEFINESBYPROPERTIES('{guid}',{owner},$,$,(#{host}),#{set});"))
}

#[inline(never)]
fn set_record(id: u32, guid: &str, owner: &str, class: &str, name: &str, text: &str, refs: &str) -> Line {
    (id, format!("#{id}={class}('{guid}',{owner},{},{text},({refs}));", quoted(name)))
}

/// The generated property-set lines, and the ids of the sets written for a
/// type object's own names.
type PsetLines = (Vec<Line>, Vec<(String, u32)>);
/// Generated quantity-set lines, and `(anchor_rel_id, line_offset)` pairs for in-place relation ordering.
type QsetLines = (Vec<Line>, Vec<(u32, usize)>);

/// `HAS_PROPERTY_SETS_SLOT`.
const HAS_PROPERTY_SETS_SLOT: usize = slot::IfcTypeObject::HAS_PROPERTY_SETS.index();

fn pset_token(ids: &[u32]) -> String {
    if ids.is_empty() {
        "$".to_string()
    } else {
        format!("({})", ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(","))
    }
}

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

/// A GlobalId for a record this export generates for `host`.
pub(super) fn global_id(pass: &Pass<'_, '_>, host: u32, id: u32) -> String {
    let host_guid = source_global_id(pass, host).unwrap_or_else(|| format!("#{host}"));
    deterministic_global_id(&format!("ifc-lite/step-log/{host_guid}/{id}"))
}

/// `keptSourceGlobalIds`: the well-formed GlobalId of the first source record of `ids`
/// this export withholds and no earlier copy kept, so a set that wholly
/// replaces one from the file keeps its identity and none is written twice;
/// the element edited first keeps it (#12616).
#[inline(never)] // The set and relationship share the same candidate scan.
fn kept_global_id(pass: &Pass<'_, '_>, claimed: &mut HashSet<u32>, ids: &[u32]) -> Option<String> {
    if pass.fresh_set_global_ids {
        return None;
    }
    // A malformed GlobalId gives way to the next candidate.
    for &id in ids {
        if !pass.skip.contains(&id) || claimed.contains(&id) {
            continue;
        }
        if let Some(guid) = source_global_id(pass, id) {
            if ifc_lite_core::guid::is_global_id_shaped(&guid) {
                claimed.insert(id);
                return Some(guid);
            }
        }
    }
    None
}

/// Which record of a regenerated set [`set_global_id`] names.
#[derive(Clone, Copy)]
enum Part {
    Set,
    Rel,
}

/// The GlobalId of regenerated record `id`, the set or its relation: kept from
/// the source set it replaces when it can, new otherwise. An element this
/// session created, such as a copied wall, is a new object, so it keeps none (#9296).
fn set_global_id(
    pass: &Pass<'_, '_>,
    claimed: &mut HashSet<u32>,
    replaces: Option<(u32, &[u32])>,
    part: Part,
    host: u32,
    id: u32,
) -> String {
    let replaces = replaces.filter(|_| !pass.is_overlay_created(host));
    let set = replaces.map(|(set, _)| set);
    let rels = replaces.map(|(_, rels)| rels).unwrap_or(&[]);
    let candidates = match part {
        Part::Set => set.as_slice(),
        Part::Rel => rels,
    };
    kept_global_id(pass, claimed, candidates).unwrap_or_else(|| global_id(pass, host, id))
}

/// The first attribute of source record `id`, as text.
pub(super) fn source_global_id(pass: &Pass<'_, '_>, id: u32) -> Option<String> {
    let (_, attrs) = pass.src.entity(id)?;
    match attrs.into_iter().next()? {
        JsVal::Str(guid) => Some(guid),
        _ => None,
    }
}

/// `findUnitId`.
fn unit_token(pass: &Pass<'_, '_>, unit: Option<&str>) -> String {
    let Some(unit) = unit.filter(|u| !u.is_empty()) else { return "$".to_string() };
    find_value_unit_reference(unit, pass)
        .map_or_else(|| "$".to_string(), |id| format!("#{id}"))
}

/// `generatePropertySetEntities`: the lines, and the ids of the sets written
/// for a type object's own (`HasPropertySets`) names.
pub(crate) fn pset_lines(
    pass: &mut Pass<'_, '_>,
    host: u32,
    psets: &[PSet],
    type_owned: &[String],
    reuse: &ReuseByName,
    claimed: &mut HashSet<u32>,
) -> Result<PsetLines, Unwritable> {
    let mut lines = Vec::new();
    let mut owned_ids: Vec<(String, u32)> = Vec::new();
    let owner = pass.owner_history_token(host);
    for pset in psets {
        if pset.properties.is_empty() {
            continue;
        }
        let mut refs = String::new();
        let source = reuse.get(&pset.name);
        let mut occurrences = HashMap::new();
        for prop in &pset.properties {
            // An unedited property keeps its source atom, and with it its IFC
            // class, when that atom is written (#5794).
            let reused = next_occurrence(source.map(|entry| &entry.members.atoms), &mut occurrences, &prop.name);
            if let Some(atom) = reused.filter(|&a| pass.will_be_emitted(a) && !pass.skip.contains(&a)) {
                append_reference(&mut refs, atom);
                continue;
            }
            // An edited enumerated value stays one when the new value is one of its enumeration's; else single.
            let enum_source = source.and_then(|entry| entry.members.enums.get(&prop.name));
            if let Some((reference, tokens)) = enumerated_tokens(pass, enum_source, prop) {
                let id = pass.allocate()?;
                lines.push((
                    id,
                    format!("#{id}=IFCPROPERTYENUMERATEDVALUE({},$,({}),#{reference});", quoted(&prop.name), tokens.join(",")),
                ));
                append_reference(&mut refs, id);
                continue;
            }
            let id = pass.allocate()?;
            let explicit_dt = enum_source.and_then(|s| s.declared_data_type.as_ref()).map_or_else(|| pass.overlay.prop_data_type(host, &pset.name, &prop.name), Option::as_deref);
            let value = serialize_nominal_value_with_override(&prop.value, prop.ty, prop.data_type.as_deref(), explicit_dt);
            let value = super::counts::property_token(pass, host, id, &pset.name, prop, value);
            // A unit the edit did not name stays the source member's own
            // `Unit` reference; `unit_token` resolves length units only. The
            // collector only records such members, whatever symbol the overlay carries.
            // An edited name has no reusable members, so it shares `occurrences` with them.
            let source_unit = next_occurrence(source.map(|entry| &entry.members.units), &mut occurrences, &prop.name)
                .flatten()
                .filter(|&u| pass.will_be_emitted(u) && !pass.skip.contains(&u));
            let unit = match source_unit {
                Some(u) => format!("#{u}"),
                None => unit_token(pass, prop.unit.as_deref()),
            };
            // A list value is an `IfcPropertyListValue`; `()` is `$` (#5794).
            let (entity, value) = match value.as_str() {
                "()" => ("IFCPROPERTYLISTVALUE", "$".to_string()),
                v if v.starts_with('(') => ("IFCPROPERTYLISTVALUE", value),
                _ => ("IFCPROPERTYSINGLEVALUE", value),
            };
            lines.push((id, format!("#{id}={entity}({},$,{value},{unit});", quoted(&prop.name))));
            append_reference(&mut refs, id);
        }
        let set_id = pass.allocate()?;
        let kept = source.map(|source| (source.set, source.rels.as_slice()));
        let guid = set_global_id(pass, claimed, kept, Part::Set, host, set_id);
        lines.push(set_record(set_id, &guid, &owner, "IFCPROPERTYSET", &pset.name, "$", &refs));
        if type_owned.contains(&pset.name) {
            match owned_ids.iter_mut().find(|(n, _)| *n == pset.name) {
                Some(entry) => entry.1 = set_id,
                None => owned_ids.push((pset.name.clone(), set_id)),
            }
        } else {
            let rel_id = pass.allocate()?;
            let guid = set_global_id(pass, claimed, kept, Part::Rel, host, rel_id);
            lines.push(defines_by_properties(rel_id, &guid, &owner, host, set_id));
        }
    }
    Ok((lines, owned_ids))
}

/// `generateQuantitySetEntities`. Written in the SOURCE schema's layout
/// (`Formula` only where the source schema declares it); the writer converts
/// them to the target with every other record (#7378, #7682).
fn qset_lines(
    pass: &mut Pass<'_, '_>, host: u32, qsets: &[QuantityCopy], claimed: &mut HashSet<u32>,
) -> Result<QsetLines, Unwritable> {
    let (mut lines, mut anchors) = (Vec::new(), Vec::new());
    let owner = pass.owner_history_token(host);
    for qset in qsets {
        let mut refs = String::new();
        for member in &qset.members {
            // A quantity nobody edited stays the record of the file, a complex one with all it holds (#15056).
            if let Some(id) = member.id.filter(|&id| pass.will_be_emitted(id) && !pass.skip.contains(&id)) {
                append_reference(&mut refs, id);
                continue;
            }
            let Some(q) = &member.row else { continue };
            let id = pass.allocate()?;
            let entity = quantity_entity(q.ty);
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
            lines.push((id, format!("#{id}={entity}({},$,$,{value}{formula});", quoted(&q.name))));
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
        if let Some(anchor) = qset.anchor_rel.filter(|&a| pass.src.has(a)) { anchors.push((anchor, lines.len())); }
        lines.push(defines_by_properties(rel_id, &guid, &owner, host, set_id));
    }
    Ok((lines, anchors))
}

pub(crate) fn generate(pass: &mut Pass<'_, '_>, collected: Collected) -> Result<(), Unwritable> {
    let mut owned_by_host: Vec<(u32, Vec<(String, u32)>)> = Vec::new();
    // Source sets and relations whose GlobalId a copy has already kept (#12616).
    let mut claimed: HashSet<u32> = HashSet::new();
    for (host, psets, reuse) in &collected.new_psets {
        if !pass.will_be_emitted(*host) {
            continue;
        }
        let owned_names =
            pass.type_owned_names.iter().find(|(e, _)| e == host).map(|(_, n)| n.clone()).unwrap_or_default();
        let (lines, owned) = pset_lines(pass, *host, psets, &owned_names, reuse, &mut claimed)?;
        if !lines.is_empty() {
            pass.ledger.record_emitted(*host, Kind::PropertySet);
        }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
        owned_by_host.push((*host, owned));
    }

    let scoped = generate_scoped_sets(pass, &collected.scoped_psets, &mut claimed)?;

    // Quantity generation precedes the shared HasPropertySets rewrite (#7355, #15104).
    for (host, qsets) in &collected.new_qsets {
        if !pass.will_be_emitted(*host) { continue; }
        let (lines, anchors) = qset_lines(pass, *host, qsets, &mut claimed)?;
        if !lines.is_empty() { pass.ledger.record_emitted(*host, Kind::QuantitySet); }
        let base = pass.generated.len();
        for (anchor, offset) in anchors { pass.anchor_generated(anchor, base + offset); }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
    }
    for (host, copies) in &collected.type_qsets {
        if !pass.will_be_emitted(*host) { continue; }
        let lines = generate_type_quantity_lines(pass, *host, copies)?;
        if !lines.is_empty() { pass.ledger.record_emitted(*host, Kind::QuantitySet); }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
    }

    for host in type_owners(pass) {
        if !pass.will_be_emitted(host) {
            continue;
        }
        let prop_entry = pass.type_owned_names.iter().find(|(h, _)| *h == host);
        let has_prop_owner = prop_entry.is_some();
        let has_quant_owner = pass.type_owned_quantities.iter().any(|e| e.entity == host);
        let names = prop_entry.map(|(_, n)| n.clone()).unwrap_or_default();
        let replacements = owned_by_host.iter().rev().find(|(h, _)| *h == host).map(|(_, r)| r.clone()).unwrap_or_default();
        let original = pass.type_owned_ids.get(&host).cloned().unwrap_or_default();
        let resolved = scoped.repoint(host, resolve_owned(pass, host, &original, &names, &replacements));
        let resolved = apply_type_quantity_repoint(pass, host, resolved);
        let emitted: Vec<u32> = resolved.iter().copied().filter(|&id| !pass.is_omitted(id)).collect();
        if pass.is_overlay_created(host) {
            let value = if emitted.is_empty() {
                serde_json::Value::Null
            } else {
                serde_json::Value::Array(emitted.iter().map(|id| serde_json::Value::String(format!("#{id}"))).collect())
            };
            match pass.overlay_type_owned.iter_mut().find(|(e, _)| *e == host) {
                Some(entry) => entry.1 = value,
                None => pass.overlay_type_owned.push((host, value)),
            }
            continue;
        }
        let Some(source_line) = pass.src.line(host).map(|l| l.into_owned()) else {
            pass.warnings.push(format!(
                "Type object #{host}: no source bytes were available to rewrite, so its property-set change was not applied and no line was written for it."
            ));
            continue;
        };
        let (mutated, mut delivery) = pass.mutate_line(host, &source_line)?;
        let upper = pass.type_of(host).unwrap_or_default();
        std::mem::take(&mut delivery.rounded).report(pass, host, &upper);
        let pre_narrow = super::lines::replace_argument(&mutated, HAS_PROPERTY_SETS_SLOT, &pset_token(&resolved));
        let (line, repointed, changed) = match pre_narrow {
            Some(unfiltered) => {
                let changed = unfiltered != source_line;
                let line = if emitted.len() == resolved.len() { unfiltered }
                    else { super::lines::replace_argument(&mutated, HAS_PROPERTY_SETS_SLOT, &pset_token(&emitted)).unwrap_or(mutated) };
                (line, true, changed)
            }
            None => { let changed = mutated != source_line; (mutated, false, changed) }
        };
        if !repointed {
            pass.warnings.push(format!(
                "Type object #{host}: its source line does not parse as a STEP record with a HasPropertySets slot (slot {HAS_PROPERTY_SETS_SLOT}), so its property-set change was not applied. The line was kept as it stands, carrying the session's other edits, rather than dropped — but any replacement property set this export generated for it is unreferenced. Repair the record in the source file and export again."
            ));
        }
        pass.rewritten_lines.push((host, line));
        if changed {
            if repointed {
                if has_prop_owner { pass.ledger.record_emitted(host, Kind::PropertySet); }
                if has_quant_owner { pass.ledger.record_emitted(host, Kind::QuantitySet); }
            }
            pass.ledger.record_line(host, &delivery);
            pass.nominees.nominate_delivered(&mut pass.ledger, host, &delivery);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "generate_tests.rs"]
mod tests;
