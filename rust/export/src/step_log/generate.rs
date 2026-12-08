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

use std::collections::{HashMap, HashSet};

use crate::deterministic_global_id;
use crate::step_text::quoted;

use super::base::{pvt, qty, PSet, Prop, QSet};
use super::collect::Collected;
use super::cow::{next_occurrence, SourceEnums, SourceEnumeration, SourceMembers, SourceUnits};
use super::jsval::{to_step_real, JsVal};
use super::ledger::Kind;
use super::nominal::serialize_nominal_value_with_override;
use super::pass::Pass;
use super::readers;
use super::units::{find_length_unit_reference, normalize_map_unit_name};
use super::values::Unwritable;

/// A generated record: its id (for the converter) and its line.
type Line = (u32, String);

/// The generated property-set lines, and the ids of the sets written for a
/// type object's own names.
type PsetLines = (Vec<Line>, Vec<(String, u32)>);

/// `HAS_PROPERTY_SETS_SLOT`.
const HAS_PROPERTY_SETS_SLOT: usize = 5;

fn quantity_entity(ty: u8) -> &'static str {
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
    let host_guid = pass
        .src
        .entity(host)
        .and_then(|(_, attrs)| attrs.first().and_then(JsVal::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("#{host}"));
    deterministic_global_id(&format!("ifc-lite/step-log/{host_guid}/{id}"))
}

/// `findUnitId`.
fn unit_token(pass: &Pass<'_, '_>, unit: Option<&str>) -> String {
    let Some(unit) = unit.filter(|u| !u.is_empty()) else { return "$".to_string() };
    let preferred = normalize_map_unit_name(unit);
    find_length_unit_reference(&preferred, pass.src, &|id| pass.is_deleted(id))
        .map_or_else(|| "$".to_string(), |id| format!("#{id}"))
}

/// `AMBIGUOUS_ENUM_MEMBER`: the token of a string that two members of an enumeration spell with different
/// wrappers. No real token is empty. `unique_split` still counts it as a member, so a value built from it
/// stays ambiguous, but a value written with it is a single value: nothing says which member it names.
pub(crate) const AMBIGUOUS_ENUM_MEMBER: &str = "";

/// `enumeratedValueTokens`: the reference and tokens an edited enumerated
/// value is written with, or `None` when it must be a single value. The value
/// is one member of the enumeration, or the display form of several
/// (`"A, B"`) with every part one. A member may itself contain the separator,
/// so the value is split at its separators in every way that names only
/// members: it is written as members when exactly one way does, and as a
/// single value when none does or several do.
fn enumerated_tokens(pass: &Pass<'_, '_>, source: Option<&SourceEnumeration>, prop: &Prop) -> Option<(u32, Vec<String>)> {
    let source = source?;
    let value = prop.value.as_str()?;
    if !pass.will_be_emitted(source.reference) || pass.skip.contains(&source.reference) {
        return None;
    }
    if let Some(unit) = prop.unit.as_deref().filter(|u| !u.is_empty()) {
        let preferred = normalize_map_unit_name(unit);
        let requested = find_length_unit_reference(&preferred, pass.src, &|id| pass.is_deleted(id))?;
        if source.unit_ref != Some(requested) || !pass.will_be_emitted(requested) || pass.skip.contains(&requested) {
            return None;
        }
    }
    let named = match prop.ty {
        pvt::STRING | pvt::ENUM => None,
        pvt::LABEL => Some("IFCLABEL("),
        pvt::IDENTIFIER => Some("IFCIDENTIFIER("),
        pvt::TEXT => Some("IFCTEXT("),
        _ => return None,
    };
    let declared = source.declared_data_type.as_ref().map_or(prop.data_type.as_deref(), Option::as_deref)
        .and_then(|s| Some(s.trim()).filter(|s| !s.is_empty()))
        .map(|s| format!("{}(", s.to_ascii_uppercase()));
    let tokens = unique_split(&source.tokens, &value.split(", ").collect::<Vec<_>>())?;
    if tokens.iter().any(|t| t == AMBIGUOUS_ENUM_MEMBER || named.is_some_and(|p| !t.starts_with(p)) || declared.as_deref().is_some_and(|p| !t.starts_with(p))) {
        return None;
    }
    Some((source.reference, tokens))
}

/// The longest value `unique_split` reads, in UTF-16 units: a longer one is written as a single value rather than scanned. An `IfcLabel` or `IfcIdentifier` holds at most 255. Twin of `MAX_SPLIT_VALUE_LENGTH`.
const MAX_SPLIT_VALUE_LENGTH: usize = 4096;

/// `uniqueSplit`: the tokens of `segments` joined back into members in the one way that names only members, else `None`.
fn unique_split(members: &HashMap<String, String>, segments: &[&str]) -> Option<Vec<String>> {
    let n = segments.len();
    // UTF-16 units, as the TypeScript twin counts them; the separators sit between segments only.
    let length = segments
        .iter()
        .map(|s| s.encode_utf16().count())
        .sum::<usize>()
        + 2 * n.saturating_sub(1);
    if length > MAX_SPLIT_VALUE_LENGTH {
        return None;
    }
    // Prefix sums of the segments' byte lengths: `prefix[to] - prefix[from] - 2` is the length of `segments[from..to]` joined by ", ".
    let mut prefix = vec![0usize];
    for s in segments {
        prefix.push(prefix[prefix.len() - 1] + s.len() + 2);
    }
    // A member spans as many segments as it has separators plus one, and is as long as it is: only spans of a member's width AND length are joined, so a long value of short segments costs no more than its few candidates.
    let mut widths: Vec<usize> = members.keys().map(|key| key.split(", ").count()).collect();
    widths.sort_unstable();
    widths.dedup();
    let lengths: HashSet<usize> = members.keys().map(String::len).collect();
    let member = |from: usize, to: usize| {
        if lengths.contains(&(prefix[to] - prefix[from] - 2)) {
            members.get(&segments[from..to].join(", "))
        } else {
            None
        }
    };
    // Splits are counted from the right, to two: more than one is already ambiguous.
    let mut ways = vec![0usize; n + 1];
    ways[n] = 1;
    for i in (0..n).rev() {
        for &width in widths.iter().take_while(|&&w| i + w <= n) {
            if member(i, i + width).is_some() {
                ways[i] = (ways[i] + ways[i + width]).min(2);
            }
        }
    }
    if ways[0] != 1 {
        return None;
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        let width = *widths
            .iter()
            .take_while(|&&w| i + w <= n)
            .find(|&&w| member(i, i + w).is_some() && ways[i + w] > 0)?;
        out.push(member(i, i + width)?.clone());
        i += width;
    }
    Some(out)
}

/// `generatePropertySetEntities`: the lines, and the ids of the sets written
/// for a type object's own (`HasPropertySets`) names.
fn pset_lines(
    pass: &mut Pass<'_, '_>,
    host: u32,
    psets: &[PSet],
    type_owned: &[String],
    source_members: &SourceMembers,
    source_enums: &SourceEnums,
    source_units: &SourceUnits,
) -> Result<PsetLines, Unwritable> {
    let mut lines = Vec::new();
    let mut owned_ids: Vec<(String, u32)> = Vec::new();
    let owner = pass.owner_history_token(host);
    for pset in psets {
        if pset.properties.is_empty() {
            continue;
        }
        let mut refs = Vec::new();
        let members = source_members.get(&pset.name);
        let enums = source_enums.get(&pset.name);
        let mut occurrences = HashMap::new();
        for prop in &pset.properties {
            // An unedited property keeps its source atom, and with it its IFC
            // class, when that atom is written (#5794).
            let reused = next_occurrence(members, &mut occurrences, &prop.name);
            if let Some(atom) = reused.filter(|&a| pass.will_be_emitted(a) && !pass.skip.contains(&a)) {
                refs.push(format!("#{atom}"));
                continue;
            }
            // An edited enumerated value stays one when the new value is one of its enumeration's; else single.
            let enum_source = enums.and_then(|e| e.get(&prop.name));
            if let Some((reference, tokens)) = enumerated_tokens(pass, enum_source, prop) {
                let id = pass.allocate()?;
                lines.push((
                    id,
                    format!("#{id}=IFCPROPERTYENUMERATEDVALUE({},$,({}),#{reference});", quoted(&prop.name), tokens.join(",")),
                ));
                refs.push(format!("#{id}"));
                continue;
            }
            let id = pass.allocate()?;
            let explicit_dt = enum_source.and_then(|s| s.declared_data_type.as_ref()).map_or_else(|| pass.overlay.prop_data_type(host, &pset.name, &prop.name), Option::as_deref);
            let value = serialize_nominal_value_with_override(&prop.value, prop.ty, prop.data_type.as_deref(), explicit_dt);
            // A unit the edit did not name stays the source member's own
            // `Unit` reference; `unit_token` resolves length units only. The
            // collector only records such members, whatever symbol the overlay carries.
            // An edited name has no reusable members, so it shares `occurrences` with them.
            let source_unit = next_occurrence(source_units.get(&pset.name), &mut occurrences, &prop.name)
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
            refs.push(format!("#{id}"));
        }
        let set_id = pass.allocate()?;
        let guid = global_id(pass, host, set_id);
        lines.push((
            set_id,
            format!("#{set_id}=IFCPROPERTYSET('{guid}',{owner},{},$,({}));", quoted(&pset.name), refs.join(",")),
        ));
        if type_owned.contains(&pset.name) {
            match owned_ids.iter_mut().find(|(n, _)| *n == pset.name) {
                Some(entry) => entry.1 = set_id,
                None => owned_ids.push((pset.name.clone(), set_id)),
            }
        } else {
            let rel_id = pass.allocate()?;
            let guid = global_id(pass, host, rel_id);
            lines.push((rel_id, format!("#{rel_id}=IFCRELDEFINESBYPROPERTIES('{guid}',{owner},$,$,(#{host}),#{set_id});")));
        }
    }
    Ok((lines, owned_ids))
}

/// `generateQuantitySetEntities`. Written in the SOURCE schema's layout
/// (`Formula` only where the source schema declares it); the writer converts
/// them to the target with every other record (#7378, #7682).
fn qset_lines(pass: &mut Pass<'_, '_>, host: u32, qsets: &[QSet]) -> Result<Vec<Line>, Unwritable> {
    let mut lines = Vec::new();
    let owner = pass.owner_history_token(host);
    for qset in qsets {
        if qset.quantities.is_empty() {
            continue;
        }
        let mut refs = Vec::new();
        for q in &qset.quantities {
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
            lines.push((id, format!("#{id}={entity}({},$,$,{}{formula});", quoted(&q.name), to_step_real(q.value)?)));
            refs.push(format!("#{id}"));
        }
        let set_id = pass.allocate()?;
        let guid = global_id(pass, host, set_id);
        lines.push((
            set_id,
            format!("#{set_id}=IFCELEMENTQUANTITY('{guid}',{owner},{},$,$,({}));", quoted(&qset.name), refs.join(",")),
        ));
        let rel_id = pass.allocate()?;
        let guid = global_id(pass, host, rel_id);
        lines.push((rel_id, format!("#{rel_id}=IFCRELDEFINESBYPROPERTIES('{guid}',{owner},$,$,(#{host}),#{set_id});")));
    }
    Ok(lines)
}

/// `resolveTypeOwnedPsetIds`.
fn resolve_owned(pass: &Pass<'_, '_>, original: &[u32], affected: &[String], replacements: &[(String, u32)]) -> Vec<u32> {
    let mut resolved = Vec::new();
    let mut used: HashSet<&str> = HashSet::new();
    for &set in original {
        let name = pass.src.line(set).and_then(|l| readers::property_set_name(&l)).filter(|n| !n.is_empty());
        if let Some(name) = name.filter(|n| affected.contains(n)) {
            if let Some((n, id)) = replacements.iter().find(|(n, _)| *n == name) {
                resolved.push(*id);
                used.insert(n.as_str());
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
    for (host, psets, source_members, source_enums, source_units) in &collected.new_psets {
        if !pass.will_be_emitted(*host) {
            continue;
        }
        let owned_names =
            pass.type_owned_names.iter().find(|(e, _)| e == host).map(|(_, n)| n.clone()).unwrap_or_default();
        let (lines, owned) = pset_lines(pass, *host, psets, &owned_names, source_members, source_enums, source_units)?;
        if !lines.is_empty() {
            pass.ledger.record_emitted(*host, Kind::PropertySet);
        }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
        owned_by_host.push((*host, owned));
    }

    for (host, names) in pass.type_owned_names.clone() {
        if !pass.will_be_emitted(host) {
            continue;
        }
        let replacements = owned_by_host.iter().rev().find(|(h, _)| *h == host).map(|(_, r)| r.clone()).unwrap_or_default();
        let original = pass.type_owned_ids.get(&host).cloned().unwrap_or_default();
        let resolved = resolve_owned(pass, &original, &names, &replacements);
        if pass.is_overlay_created(host) {
            let value = if resolved.is_empty() {
                serde_json::Value::Null
            } else {
                serde_json::Value::Array(resolved.iter().map(|id| serde_json::Value::String(format!("#{id}"))).collect())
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
        let (mutated, delivery) = pass.mutate_line(host, &source_line)?;
        let token = if resolved.is_empty() {
            "$".to_string()
        } else {
            format!("({})", resolved.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(","))
        };
        let (line, repointed) = match super::lines::replace_argument(&mutated, HAS_PROPERTY_SETS_SLOT, &token) {
            Some(line) => (line, true),
            None => (mutated, false),
        };
        let changed = line != source_line;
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
        if !pass.will_be_emitted(*host) {
            continue;
        }
        let lines = qset_lines(pass, *host, qsets)?;
        if !lines.is_empty() {
            pass.ledger.record_emitted(*host, Kind::QuantitySet);
        }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
    }
    Ok(())
}

#[cfg(test)]
#[path = "generate_tests.rs"]
mod tests;
