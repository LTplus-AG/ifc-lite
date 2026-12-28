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
use super::live_members::current_set_name;
use super::nominal::serialize_nominal_value_with_override;
use super::pass::Pass;
use super::quantity_sources::QuantityCopy;
use super::unit_writer::UnitWriter;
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
fn global_id(pass: &Pass<'_, '_>, host: u32, id: u32) -> String {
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

/// `generatePropertySetEntities`: the lines, and the ids of the sets written
/// for a type object's own (`HasPropertySets`) names.
fn pset_lines(
    pass: &mut Pass<'_, '_>,
    entry: &(u32, Vec<PSet>, ReuseByName, HashMap<String, String>),
    type_owned: &[String],
    claimed: &mut HashSet<u32>,
    units: &mut UnitWriter,
) -> Result<PsetLines, Unwritable> {
    let (host, psets, reuse, descriptions) = entry;
    let host = *host;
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
            let source_unit = next_occurrence(source.map(|entry| &entry.members.units), &mut occurrences, &prop.name)
                .flatten()
                .filter(|&u| pass.will_be_emitted(u) && !pass.skip.contains(&u));
            let unit = match source_unit {
                Some(u) => format!("#{u}"),
                None => units.resolve_property_unit(pass, host, &pset.name, prop, &value)?,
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
        let desc = descriptions.get(&pset.name).map_or("$", String::as_str);
        lines.push(set_record(set_id, &guid, &owner, "IFCPROPERTYSET", &pset.name, desc, &refs));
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
    pass: &mut Pass<'_, '_>, host: u32, qsets: &[QuantityCopy], claimed: &mut HashSet<u32>, units: &mut UnitWriter,
) -> Result<QsetLines, Unwritable> {
    let (mut lines, mut anchors) = (Vec::new(), Vec::new());
    let owner = pass.owner_history_token(host);
    for qset in qsets {
        let mut refs = String::new();
        let mut set_lines = Vec::new();
        for member in &qset.members {
            // A quantity nobody edited stays the record of the file, a complex one with all it holds (#15056).
            if let Some(id) = member.id.filter(|&id| pass.will_be_emitted(id) && !pass.skip.contains(&id)) {
                append_reference(&mut refs, id);
                continue;
            }
            let Some(q) = &member.row else { continue };
            let entity = quantity_entity(q.ty);
            let unit = units.resolve_quantity_unit(pass, host, qset, q, entity)?;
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
            set_lines.push((id, format!("#{id}={entity}({},$,{unit},{value}{formula});", quoted(&q.name))));
            append_reference(&mut refs, id);
        }
        let unit_lines = units.take_lines();
        if refs.is_empty() { lines.extend(unit_lines); continue; }
        let set_id = pass.allocate()?;
        let kept = qset.replaces.as_ref().map(|(set, rels)| (*set, rels.as_slice()));
        let guid = set_global_id(pass, claimed, kept, Part::Set, host, set_id);
        set_lines.push(set_record(set_id, &guid, &owner, "IFCELEMENTQUANTITY", &qset.name, qset.text.as_deref().unwrap_or("$,$"), &refs));
        let rel_id = pass.allocate()?;
        let guid = set_global_id(pass, claimed, kept, Part::Rel, host, rel_id);
        lines.extend(unit_lines);
        lines.extend(set_lines);
        if let Some(anchor) = qset.anchor_rel.filter(|&a| pass.src.has(a)) { anchors.push((anchor, lines.len())); }
        lines.push(defines_by_properties(rel_id, &guid, &owner, host, set_id));
    }
    Ok((lines, anchors))
}

/// `resolveTypeOwnedPsetIds`.
fn resolve_owned(pass: &Pass<'_, '_>, owner: u32, original: &[u32], affected: &[String], replacements: &[(String, u32)]) -> Vec<u32> {
    let mut resolved = Vec::new();
    let mut used: HashSet<&str> = HashSet::new();
    for &set in original {
        let name = if pass.retained_empty_type_psets.get(&owner).is_some_and(|ids| ids.contains(&set)) { None } else { current_set_name(pass, set) };
        if let Some(name) = name.filter(|n| affected.contains(n)) {
            if let Some((n, id)) = replacements.iter().find(|(n, _)| *n == name) {
                if used.insert(n.as_str()) { resolved.push(*id); }
            }
            continue;
        }
        resolved.push(set);
    }
    for (name, id) in replacements {
        if !used.contains(name.as_str()) {
            resolved.push(*id);
        }
    }
    resolved
}

pub(crate) fn generate(pass: &mut Pass<'_, '_>, collected: Collected) -> Result<(), Unwritable> {
    let mut owned_by_host: Vec<(u32, Vec<(String, u32)>)> = Vec::new();
    // Source sets and relations whose GlobalId a copy has already kept (#12616).
    let mut claimed: HashSet<u32> = HashSet::new();
    let mut units = UnitWriter::new();
    for entry in &collected.new_psets {
        let host = entry.0;
        if !pass.will_be_emitted(host) {
            continue;
        }
        let owned_names =
            pass.type_owned_names.iter().find(|(e, _)| *e == host).map(|(_, n)| n.clone()).unwrap_or_default();
        let (lines, owned) = pset_lines(pass, entry, &owned_names, &mut claimed, &mut units)?;
        let unit_lines = units.take_lines();
        if !lines.is_empty() {
            pass.ledger.record_emitted(host, Kind::PropertySet);
        }
        pass.new_entity_count += unit_lines.len() + lines.len();
        pass.generated.extend(unit_lines);
        pass.generated.extend(lines);
        owned_by_host.push((host, owned));
    }

    for (host, names) in pass.type_owned_names.clone() {
        if !pass.will_be_emitted(host) {
            continue;
        }
        let replacements = owned_by_host.iter().rev().find(|(h, _)| *h == host).map(|(_, r)| r.clone()).unwrap_or_default();
        let original = pass.type_owned_ids.get(&host).cloned().unwrap_or_default();
        let resolved = resolve_owned(pass, host, &original, &names, &replacements);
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
                pass.ledger.record_emitted(host, Kind::PropertySet);
            }
            pass.ledger.record_line(host, &delivery);
            pass.nominees.nominate_delivered(&mut pass.ledger, host, &delivery);
        }
    }

    for (host, qsets) in &collected.new_qsets {
        if !pass.will_be_emitted(*host) { continue; }
        let (lines, anchors) = qset_lines(pass, *host, qsets, &mut claimed, &mut units)?;
        if !lines.is_empty() { pass.ledger.record_emitted(*host, Kind::QuantitySet); }
        let base = pass.generated.len();
        for (anchor, offset) in anchors { pass.anchor_generated(anchor, base + offset); }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
    }
    pass.warnings.extend(units.warnings(pass));
    Ok(())
}

#[cfg(test)]
#[path = "generate_tests.rs"]
mod tests;
