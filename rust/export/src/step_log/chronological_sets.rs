// SPDX-License-Identifier: MPL-2.0
//! Collect and write each edited source attachment independently.

use std::collections::{HashMap, HashSet, VecDeque};

use super::attachment_ownership::MemberEdit;
use super::base::{BaseSets, PSet, Prop};
use super::cow::{edited_source_enumerations, edited_source_member_units, ReuseByName};
use super::generate::pset_lines;
use super::ledger::Kind;
use super::live_members::{current_set_name, live_set_members};
use super::pass::Pass;
use super::values::Unwritable;

pub(crate) struct ScopedPset {
    host: u32,
    set: PSet,
    direct: bool,
    source: Option<u32>,
    pub(crate) reuse: ReuseByName,
}

pub(crate) fn collect_scoped_sets(
    pass: &Pass<'_, '_>,
    base: &BaseSets<'_, '_>,
    host: u32,
    is_type: bool,
    names: &[String],
    scoped_set_ids: &HashSet<u32>,
    out: &mut Vec<ScopedPset>,
) -> Result<bool, Unwritable> {
    let Some(scopes) = pass.overlay.attachment_ownership.get(&host) else { return Ok(false) };
    let mut direct_write = false;
    for name in names {
        let scope = &scopes[name];
        let mut sources: Vec<_> = scope.attached.iter().filter(|(id, set)| scoped_set_ids.contains(*id) && !set.edits.is_empty()).collect();
        sources.sort_unstable_by_key(|(&set, _)| set);
        for (&id, attachment) in sources {
            let direct = attachment.relationships.contains(&None);
            let sets = base.psets_from_ids(&pass.overlay, &[id]);
            let (_, live, unwritable) = live_set_members(pass, base, host, sets, &[(name.clone(), id, None)]);
            if pass.will_be_emitted(host) {
                if let Some(member) = unwritable.into_iter().flat_map(|(_, members)| members).find(|member| {
                    member.set_level || !attachment.edits.iter().any(|(name, edit)| *name == member.name && matches!(edit, MemberEdit::Remove))
                }) {
                    return Err(Unwritable(format!("Cannot rebuild property set #{id} on #{host}: {}", member.error.0)));
                }
            }
            let members = live.get(name).map_or(&[][..], Vec::as_slice);
            let original = base.member_rows(&pass.overlay, id, members);
            let mut properties = Vec::new();
            let mut atoms = HashMap::<String, Vec<u32>>::new();
            let mut seen = HashSet::new();
            for (row, member) in original.into_iter().zip(members) {
                match attachment.edits.iter().find(|(name, _)| *name == row.name) {
                    Some((name, MemberEdit::Set(edit))) => {
                        seen.insert(name.as_str());
                        properties.push(Prop {
                            unit: edit.unit.clone().or(row.unit),
                            data_type: edit.data_type.clone().or(row.data_type),
                            ..edit.clone()
                        });
                    }
                    Some((name, MemberEdit::Remove)) => { seen.insert(name.as_str()); }
                    None => {
                        atoms.entry(row.name.clone()).or_default().push(member.id);
                        properties.push(row);
                    }
                }
            }
            properties.extend(attachment.edits.iter().filter_map(|(name, edit)| match edit {
                MemberEdit::Set(prop) if !seen.contains(name.as_str()) => Some(prop.clone()),
                _ => None,
            }));
            let mut rels: Vec<_> = attachment.relationships.iter().copied().collect();
            rels.sort_unstable();
            let mut reuse = ReuseByName::default();
            for rel in rels {
                if let Some(kept) = reuse.note(name, id, rel) {
                    kept.atoms = std::mem::take(&mut atoms);
                    kept.enums = edited_source_enumerations(pass, host, name, members);
                    kept.units = edited_source_member_units(pass, host, name, members);
                }
            }
            out.push(ScopedPset {
                host, set: PSet { name: name.clone(), global_id: String::new(), properties }, direct, source: Some(id), reuse,
            });
            direct_write |= direct;
        }
        if !scope.pending.is_empty() || scope.replacement.is_some() {
            let properties = scope.replacement.clone().unwrap_or_else(|| scope.pending.iter().filter_map(|(_, row)| match row {
                MemberEdit::Set(prop) => Some(prop.clone()),
                MemberEdit::Remove => None,
            }).collect());
            out.push(ScopedPset {
                host, set: PSet { name: name.clone(), global_id: String::new(), properties },
                direct: is_type, source: None, reuse: ReuseByName::default(),
            });
            direct_write |= is_type;
        }
    }
    Ok(direct_write)
}

#[derive(Default)]
pub(crate) struct ScopedTypeSets {
    replacements: HashMap<u32, HashMap<u32, Option<u32>>>,
    added: HashMap<u32, Vec<u32>>,
}

impl ScopedTypeSets {
    pub(crate) fn repoint(&self, host: u32, original: Vec<u32>) -> Vec<u32> {
        let replacements = self.replacements.get(&host);
        original.into_iter().filter_map(|id| replacements.and_then(|sets| sets.get(&id)).copied().unwrap_or(Some(id)))
            .chain(self.added.get(&host).into_iter().flatten().copied()).collect()
    }
}

pub(crate) fn generate_scoped_sets(
    pass: &mut Pass<'_, '_>, sets: &[ScopedPset], claimed: &mut HashSet<u32>,
) -> Result<ScopedTypeSets, Unwritable> {
    let mut scoped = ScopedTypeSets::default();
    for set in sets {
        if !pass.will_be_emitted(set.host) {
            continue;
        }
        let owned_names = if set.direct { std::slice::from_ref(&set.set.name) } else { &[] };
        let (lines, owned) = pset_lines(pass, set.host, std::slice::from_ref(&set.set), owned_names, &set.reuse, claimed)?;
        if !lines.is_empty() {
            pass.ledger.record_emitted(set.host, Kind::PropertySet);
        }
        pass.new_entity_count += lines.len();
        pass.generated.extend(lines);
        if set.direct {
            let generated = owned.first().map(|(_, id)| *id);
            if let Some(source) = set.source {
                scoped.replacements.entry(set.host).or_default().insert(source, generated);
            } else if let Some(id) = generated {
                scoped.added.entry(set.host).or_default().push(id);
            }
        }
    }
    Ok(scoped)
}

/// `resolveTypeOwnedPsetIds`.
pub(crate) fn resolve_owned(pass: &Pass<'_, '_>, owner: u32, original: &[u32], affected: &[String], replacements: &[(String, u32)]) -> Vec<u32> {
    let mut by_name = HashMap::<&str, VecDeque<u32>>::new();
    for (name, id) in replacements {
        by_name.entry(name.as_str()).or_default().push_back(*id);
    }
    let mut resolved = Vec::new();
    let mut used = HashSet::new();
    for &set in original {
        let name = if pass.retained_source_type_psets.get(&owner).is_some_and(|ids| ids.contains(&set)) { None } else { current_set_name(pass, set) };
        if let Some(name) = name.filter(|n| affected.contains(n)) {
            if let Some(id) = by_name.get_mut(name.as_str()).and_then(VecDeque::pop_front) {
                resolved.push(id);
                used.insert(id);
            }
            continue;
        }
        resolved.push(set);
    }
    resolved.extend(replacements.iter().map(|(_, id)| *id).filter(|id| !used.contains(id)));
    resolved
}
