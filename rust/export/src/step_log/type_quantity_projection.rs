// SPDX-License-Identifier: MPL-2.0
//! Validate type quantity changes against direct and relationship-attached definitions (#15104).
use super::base::{QSet, Quantity};
use super::effective::qsets_for;
use super::overlay::Op;
use super::pass::Pass;
use super::type_owned_quantities_base::{read_own_type_qsets, related_type_qsets, OwnedQSet, RELATED_REFUSAL};
use super::type_owned_quantities_units::{edit_changes_unit, resolve_unit_edit, same_quantities, TypeQuantityEdit};
use super::values::Unwritable;
use std::collections::{HashMap, HashSet};

/// Current native line of a type-owned set or quantity, reporting refused edits.
pub(super) fn type_set_line(pass: &mut Pass<'_, '_>, id: u32) -> Result<String, Unwritable> {
    if !pass.overlay.has_record_edits(id) {
        return pass
            .src
            .line(id)
            .map(|l| l.into_owned())
            .ok_or_else(|| Unwritable(format!("Type quantity source #{id} is unavailable")));
    }
    let (line, authored) = if let Some(e) = pass.overlay.created(id) {
        e.authored_line(pass.write_as())
    } else if let Some(line) = pass.src.line(id) {
        (line.into_owned(), Default::default())
    } else {
        return Err(Unwritable(format!("Type quantity source #{id} is unavailable")));
    };
    let mut refused = Vec::new();
    let (text, _) = pass.mutated_line(id, &line, authored, &mut refused)?;
    for warning in refused {
        if !pass.warnings.contains(&warning) {
            pass.warnings.push(warning);
        }
    }
    Ok(text)
}

pub(super) fn sets_unchanged(
    pass: &Pass<'_, '_>,
    entity: u32,
    name: &str,
    own_base: &[OwnedQSet],
    projected: &[QSet],
    resolved_edits: &HashMap<(String, String), TypeQuantityEdit>,
) -> bool {
    if pass.overlay.deleted_qsets.contains(&(entity, name.to_string())) {
        return false;
    }
    let base_rows: Vec<(Option<u32>, &[Quantity])> = own_base
        .iter()
        .filter(|s| s.qset.name == name && !s.qset.quantities.is_empty())
        .map(|s| (Some(s.id), s.qset.quantities.as_slice()))
        .collect();
    let curr_rows: Vec<(Option<u32>, &[Quantity])> = projected
        .iter()
        .filter(|s| s.name == name && !s.quantities.is_empty())
        .map(|s| (s.source, s.quantities.as_slice()))
        .collect();
    let same = base_rows.len() == curr_rows.len()
        && base_rows.iter().zip(&curr_rows).all(|(a, b)| a.0 == b.0 && same_quantities(a.1, b.1));
    if !same {
        return false;
    }
    !pass.overlay.quants.iter().any(|((e, s, qname), m)| {
        if *e != entity || s != name || m.op != Op::Set {
            return false;
        }
        let Some(owner) =
            own_base.iter().find(|b| b.qset.name == name && b.qset.quantities.iter().any(|q| q.name == *qname))
        else {
            return true;
        };
        let base_q = owner.qset.quantities.iter().find(|q| q.name == *qname).expect("matched");
        let same_kind = m.quantity_type.is_none_or(|ty| ty == base_q.ty);
        resolved_edits
            .get(&(name.to_string(), qname.clone()))
            .is_some_and(|edit| edit_changes_unit(edit, owner.base_units.get(qname), same_kind))
    })
}

fn resolve_entity_edits(
    pass: &Pass<'_, '_>,
    entity: u32,
    affected: &HashSet<&str>,
    combined: &[&OwnedQSet],
) -> Result<HashMap<(String, String), TypeQuantityEdit>, Unwritable> {
    let mut claim: HashMap<(&str, &str), &OwnedQSet> = HashMap::new();
    for set in combined {
        for q in &set.qset.quantities {
            claim.entry((set.qset.name.as_str(), q.name.as_str())).or_insert(*set);
        }
    }
    let mut out = HashMap::new();
    for ((e, s, qname), m) in &pass.overlay.quants {
        if *e != entity || !affected.contains(s.as_str()) || m.op != Op::Set {
            continue;
        }
        // An edit after the set was deleted is about a new set, which has no file unit.
        let deleted = pass.overlay.deleted_qsets.contains(&(entity, s.clone()));
        let owner = claim.get(&(s.as_str(), qname.as_str())).copied().filter(|_| !deleted);
        let base_q = owner.and_then(|o| o.qset.quantities.iter().find(|q| q.name == *qname));
        let base_info = base_q.map(|bq| (bq.ty, owner.and_then(|o| o.base_units.get(qname))));
        let target_ty = m.quantity_type.or_else(|| base_q.map(|b| b.ty)).unwrap_or(super::base::qty::COUNT);
        let resolved = resolve_unit_edit(entity, s, qname, target_ty, m, base_info)?;
        out.insert((s.clone(), qname.clone()), resolved);
    }
    Ok(out)
}

pub(super) struct Projection {
    pub(super) own_base: Vec<OwnedQSet>,
    pub(super) projected: Vec<QSet>,
    pub(super) resolved_edits: HashMap<(String, String), TypeQuantityEdit>,
}

// Validate related sets against the same projection as the owned sets. A member
// claimed by a directly owned definition must not also change a related one.
pub(super) fn project(
    pass: &mut Pass<'_, '_>,
    entity: u32,
    affected: &HashSet<&str>,
    own_ids: &[u32],
    rels: &[(u32, u32)],
) -> Result<Projection, Unwritable> {
    let own_base = read_own_type_qsets(pass, own_ids)?;
    let related_base = related_type_qsets(pass, entity, affected, own_ids, &own_base, rels)?;
    let combined_refs: Vec<&OwnedQSet> = own_base.iter().chain(&related_base).collect();
    let resolved_edits = resolve_entity_edits(pass, entity, affected, &combined_refs)?;
    let combined_base: Vec<QSet> = combined_refs.iter().map(|s| s.qset.clone()).collect();
    let mut projected = qsets_for(&pass.overlay, &combined_base, entity);
    for rel_set in &related_base {
        let kept = projected.iter().find(|s| s.source == Some(rel_set.id));
        if kept.is_none_or(|s| !same_quantities(&s.quantities, &rel_set.qset.quantities)) {
            return Err(Unwritable(RELATED_REFUSAL.into()));
        }
        let unit_edited = rel_set.qset.quantities.iter().any(|bq| {
            let claimed_by_rel = combined_refs
                .iter()
                .find(|s| s.qset.name == rel_set.qset.name && s.qset.quantities.iter().any(|q| q.name == bq.name))
                .is_some_and(|s| s.id == rel_set.id);
            claimed_by_rel
                && resolved_edits
                    .get(&(rel_set.qset.name.clone(), bq.name.clone()))
                    .is_some_and(|e| edit_changes_unit(e, rel_set.base_units.get(&bq.name), true))
        });
        if unit_edited {
            return Err(Unwritable(RELATED_REFUSAL.into()));
        }
    }
    let related_ids: HashSet<u32> = related_base.iter().map(|s| s.id).collect();
    projected.retain(|s| s.source.is_none_or(|id| !related_ids.contains(&id)) && affected.contains(s.name.as_str()));

    Ok(Projection { own_base, projected, resolved_edits })
}
