// SPDX-License-Identifier: MPL-2.0

//! The GlobalId half of the drop plan's claim pass (#5937); see [`PlannerGuids`].

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use ifc_lite_core::{guid::deterministic, IfcType};

use super::super::guid::{can_unify_by_global_id, can_unify_converted_type, extract_global_id_fast, match_copy, Match, Origin, SourceRecord};
use super::super::plan::{reserved_guids, ModelIndex};
use super::super::type_sets::type_set_ids;
use super::super::units::units_compatible;
use super::is_container_type;

/// Where the emit loop will have recorded a GlobalId: final id, unit scale,
/// whether the writer is a container, and its source (#12648). `None`: not
/// knowable before emission.
type Record<'c> = Option<Known<'c>>;
type Known<'c> = (u32, f64, bool, Rc<SourceRecord<'c>>);

/// One model as [`PlannerGuids::plan`] sees it, in merge order.
pub(super) struct GuidModel<'a, 'c> {
    pub(super) index: &'a ModelIndex<'c>,
    pub(super) included: &'a HashSet<u32>,
    /// Left out before GlobalId reconciliation: the spatial remap's keys.
    pub(super) remap: &'a HashMap<u32, u32>,
    /// Containers no GlobalId may join (`spatial::Unified::apart`).
    pub(super) apart: &'a HashSet<u32>,
    pub(super) first: bool,
    pub(super) compatible: bool,
    pub(super) base: u32,
    pub(super) scale: f64,
    /// The model's source, for the content comparison (#12648).
    pub(super) origin: &'c Origin<'c>,
    /// The model's minting salt (matching `model_salt` in the emit loop).
    pub(super) salt: &'a str,
    /// Exported across schemas: a placeholder may replace the source GlobalId.
    pub(super) schemas: (&'static str, &'static str),
}

/// The emit loop's GlobalId reconciliation (`guid::reconcile_global_ids`),
/// replayed from what the drop plan can know before anything is written: the
/// twin of `PlannerGuids` in `merged-planner-guids.ts`.
///
/// It must never unify two entities the emit loop keeps apart, or the claim
/// pass would withhold an edge the emit loop writes and could drop the parent
/// of a full storey (WR41). So a GlobalId whose emit verdict the plan cannot
/// see is recorded as unknown and resolves nothing afterwards: one a model
/// exports across schemas, a relationship's, one first introduced by a model
/// that repeats it (the emit loop re-stamps all but the first, and registers
/// the source id through a re-stamped copy when the first is hidden), and a
/// set a repeating type names, which `type_sets` may withhold with it. A
/// container unifies only onto a container, and anything else only onto a
/// non-container: the drop plan's own container canonicalisation already puts
/// both copies on one node, so a container this pass treats as written but
/// the plan drops takes the copies unified with it along. Missing a
/// unification only keeps a container.
///
/// A repeat unifies onto the first recorded copy whose content matches; one whose
/// content matches none is kept apart and re-stamped by the emit loop, which then
/// remembers that copy too. Both decide through the same `match_copy` (#12648).
/// This pass records such a copy only when it knows the emit loop made it. A
/// model repeating a GlobalId an earlier model wrote is replayed, not unknown:
/// the emit loop compares every local copy, keeps each that matches no copy
/// apart, and unifies only the first.
pub(super) struct PlannerGuids<'c> {
    primary_scale: f64,
    records: HashMap<String, Record<'c>>,
    /// Copies the emit loop re-stamps from a GlobalId because their content differs, in write order.
    copies: HashMap<String, Vec<Known<'c>>>,
    /// GlobalIds emitted so far (mirrors `emitted_guids` for deterministic mint replay).
    emitted: HashSet<String>,
    /// GlobalIds in `emitted` whose owning entity may be omitted by the emit loop (rels, containers, type sets).
    uncertain_emitted: HashSet<String>,
    has_cross_schema: bool,
}

impl<'c> PlannerGuids<'c> {
    pub(super) fn new(primary_scale: f64) -> Self {
        Self {
            primary_scale,
            records: HashMap::new(),
            copies: HashMap::new(),
            emitted: HashSet::new(),
            uncertain_emitted: HashSet::new(),
            has_cross_schema: false,
        }
    }

    /// Local id → final id for the entities the emit loop is sure to unify by
    /// GlobalId, then record what this model writes. Call once per model.
    pub(super) fn plan(&mut self, m: &GuidModel<'_, 'c>) -> HashMap<u32, u32> {
        let skipped = |id: &u32| {
            m.remap.contains_key(id) || !m.included.contains(id) || (!m.first && m.compatible && m.index.projects.contains(id))
        };
        let guids: Vec<(u32, &str, String)> = m.index.order.iter().filter(|id| !skipped(id)).filter_map(|&id| {
            let ty = m.index.type_of.get(&id)?;
            extract_global_id_fast(ty, m.index.line_bytes(id)?).map(|g| (id, ty.as_str(), g))
        }).collect();
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for (_, _, g) in &guids {
            *seen.entry(g.as_str()).or_default() += 1;
        }
        // A set a repeating type names may be withheld with it (`type_sets`): its GlobalId is unknown, and no copy of
        // it is recorded.
        let type_sets: HashSet<u32> = guids.iter()
            .filter(|(_, ty, g)| self.records.contains_key(g) && IfcType::from_str(ty).is_subtype_of(IfcType::IfcTypeObject))
            .flat_map(|(id, ..)| type_set_ids(m.index.line_bytes(*id).unwrap_or_default()))
            .collect();
        let mut uncertain_guids: HashSet<&str> = HashSet::new();
        for (id, ty, g) in &guids {
            if !can_unify_by_global_id(ty, None) || type_sets.contains(id) || is_container_type(ty) {
                uncertain_guids.insert(g.as_str());
            }
        }
        let mut unified = HashMap::new();
        let mut written: Vec<(String, Record<'c>)> = Vec::new();
        let mut copies_made: Vec<(String, Known<'c>)> = Vec::new();
        let mut copy_by_id: HashMap<u32, usize> = HashMap::new();
        let source = |id: u32| m.origin.record(m.index.line_bytes(id));
        let mut local = HashSet::new();
        for (id, ty, g) in &guids {
            let repeated = seen[g.as_str()] > 1;
            let first_local = local.insert(g.as_str());
            match self.records.get(g) {
                Some(Some(prior)) if m.compatible && can_unify_converted_type(ty, m.schemas) => {
                    let later = source(*id);
                    let copies = std::iter::once(prior).chain(self.copies.get(g).into_iter().flatten())
                        .filter(|(_, scale, ..)| units_compatible(*scale, self.primary_scale))
                        .map(|copy| (copy, copy.3.as_ref()));
                    let onto = if m.apart.contains(id) { Match::Apart } else { match_copy(copies, ty, &later) };
                    match onto {
                        Match::Onto(&(final_id, _, container, ref target)) if first_local && container == is_container_type(ty) => {
                            target.adopt_shape(ty, &later);
                            unified.insert(*id, final_id);
                        }
                        Match::Apart if !type_sets.contains(id) && m.schemas.0 == m.schemas.1
                            && can_unify_by_global_id(ty, None) => {
                            copy_by_id.insert(*id, copies_made.len());
                            copies_made.push((g.clone(), (id.saturating_add(m.base), m.scale, is_container_type(ty), Rc::new(later))));
                        }
                        _ => {}
                    }
                }
                Some(_) => {}
                None if repeated => written.push((g.clone(), None)),
                None => {
                    let known = m.compatible && m.schemas.0 == m.schemas.1 && can_unify_by_global_id(ty, None) && !type_sets.contains(id);
                    written.push((g.clone(), known.then(|| (id.saturating_add(m.base), m.scale, is_container_type(ty), Rc::new(source(*id))))));
                }
            }
        }
        let mut minted_records: Vec<(String, Known<'c>)> = Vec::new();
        // A re-stamp skips a GlobalId this model still writes, as the emit loop's mint does (#12719).
        let reserved = reserved_guids(guids.iter().filter(|(id, ..)| !unified.contains_key(id)).map(|(_, ty, g)| (*ty, g.as_str())), &self.emitted);
        for (id, ty, g) in &guids {
            if unified.contains_key(id) { continue; }
            let uncertain_entity = !can_unify_by_global_id(ty, None) || type_sets.contains(id) || is_container_type(ty);
            if !self.emitted.contains(g) {
                self.emitted.insert(g.clone());
                if uncertain_entity { self.uncertain_emitted.insert(g.clone()); }
                continue;
            }
            let mut emitted_guid = deterministic(&format!("{g}#{}", m.salt));
            let mut n: u32 = 0;
            let mut skipped_uncertain = false;
            while self.emitted.contains(&emitted_guid) || reserved.contains(&emitted_guid) {
                // The emit loop may withhold a record this pass cannot see, so a skip only an unwritten `reserved` id causes is uncertain.
                let unwritten_reserved = reserved.contains(&emitted_guid) && !self.emitted.contains(&emitted_guid);
                if self.uncertain_emitted.contains(&emitted_guid) || uncertain_guids.contains(emitted_guid.as_str()) || unwritten_reserved {
                    skipped_uncertain = true;
                }
                emitted_guid = deterministic(&format!("{g}#{}#{n}", m.salt));
                n = n.wrapping_add(1);
            }
            let mint_uncertain = uncertain_entity
                || self.uncertain_emitted.contains(g)
                || uncertain_guids.contains(g.as_str())
                || skipped_uncertain;
            if let Some(&idx) = copy_by_id.get(id) {
                if !self.has_cross_schema
                    && m.schemas.0 == m.schemas.1
                    && !mint_uncertain
                    && !self.records.contains_key(&emitted_guid)
                {
                    minted_records.push((emitted_guid.clone(), copies_made[idx].1.clone()));
                }
            }
            if mint_uncertain { self.uncertain_emitted.insert(emitted_guid.clone()); }
            self.emitted.insert(emitted_guid);
        }
        if m.schemas.0 != m.schemas.1 {
            self.has_cross_schema = true;
        }
        for (minted, copy) in minted_records {
            self.records.entry(minted).or_insert(Some(copy));
        }
        for (g, record) in written {
            self.records.entry(g).or_insert(record);
        }
        for (g, copy) in copies_made {
            self.copies.entry(g).or_default().push(copy);
        }
        unified
    }
}

#[cfg(test)]
#[path = "empty_guids_tests.rs"]
mod empty_guids_tests;
