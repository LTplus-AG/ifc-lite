// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Fill quantity and property unit scale, status and symbol after the
//! relationship tables exist, so the owning project can be walked.

use super::types::{PropertySet, QuantitySet, Relationship};
use ifc_lite_core::{
    measure_unit, project_unit_declaration, resolve_unit_wire, slot, AttributeValue, EntityDecoder,
    EntityIndex, IfcType, MeasureUnit, UnitWire,
};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub(super) fn fill_units(
    content: &[u8],
    entity_index: &Arc<EntityIndex>,
    relationships: &[Relationship],
    property_sets: &mut [PropertySet],
    quantity_sets: &mut [QuantitySet],
) {
    let mut decoder = EntityDecoder::with_arc_index(content, entity_index.clone());
    let owners = OwnerIndex::new(&mut decoder, relationships);
    let mut ctx = FillCtx {
        decoder,
        owners,
        project_units: HashMap::new(),
    };

    for qset in quantity_sets.iter_mut() {
        let mut project = None;
        for quant in &mut qset.quantities {
            let unit_type = quantity_unit_type(&quant.quantity_type);
            apply_unit(&mut ctx, qset.qset_id, &mut project, unit_type, UnitRow {
                unit_ref: quant.unit_ref,
                invalid_unit_ref: quant.invalid_unit_ref,
                scale: &mut quant.unit_scale,
                status: &mut quant.unit_status,
                symbol: &mut quant.unit_symbol,
            });
        }
    }

    for pset in property_sets.iter_mut() {
        let mut project = None;
        for prop in &mut pset.properties {
            let unit_type = prop.data_type.as_deref().and_then(measure_unit_type);
            apply_unit(&mut ctx, pset.pset_id, &mut project, unit_type, UnitRow {
                unit_ref: prop.unit_ref,
                invalid_unit_ref: prop.invalid_unit_ref,
                scale: &mut prop.unit_scale,
                status: &mut prop.unit_status,
                symbol: &mut prop.unit_symbol,
            });
        }
    }
}

struct FillCtx<'a> {
    decoder: EntityDecoder<'a>,
    owners: OwnerIndex,
    project_units: HashMap<u32, HashMap<String, Option<UnitWire>>>,
}

struct UnitRow<'a> {
    unit_ref: Option<u32>,
    invalid_unit_ref: bool,
    scale: &'a mut Option<f64>,
    status: &'a mut Option<String>,
    symbol: &'a mut Option<String>,
}

fn apply_unit(
    ctx: &mut FillCtx<'_>,
    set_id: u32,
    project: &mut Option<OwnerProject>,
    unit_type: Option<&str>,
    row: UnitRow<'_>,
) {
    if row.invalid_unit_ref {
        *row.status = Some("unreadable".into());
        return;
    }
    if let Some(unit_ref) = row.unit_ref {
        write_wire(resolve_unit_wire(&mut ctx.decoder, unit_ref, unit_type), row);
        return;
    }
    let Some(unit_type) = unit_type.filter(|kind| *kind != "MONETARYUNIT") else {
        return;
    };
    match *project.get_or_insert_with(|| ctx.owners.project_for_set(set_id)) {
        OwnerProject::Unknown => {
            *row.status = Some("unknown".into());
        }
        OwnerProject::Project(project_id) => {
            let declared = ctx
                .project_units
                .entry(project_id)
                .or_default()
                .entry(unit_type.to_string())
                .or_insert_with(|| project_unit_declaration(&mut ctx.decoder, project_id, unit_type))
                .clone();
            match declared {
                None => *row.status = Some("undeclared".into()),
                Some(wire) => write_wire(wire, row),
            }
        }
    }
}

fn write_wire(wire: UnitWire, row: UnitRow<'_>) {
    match wire {
        UnitWire::Declared { scale: s, symbol: sym } => {
            *row.scale = Some(s);
            *row.status = Some("declared".into());
            *row.symbol = Some(sym);
        }
        UnitWire::NotConvertible { symbol: sym } => {
            *row.status = Some("not_convertible".into());
            *row.symbol = Some(sym);
        }
        UnitWire::Unreadable { symbol: sym } => {
            *row.status = Some("unreadable".into());
            *row.symbol = sym;
        }
    }
}

fn quantity_unit_type(quantity_type: &str) -> Option<&'static str> {
    Some(match quantity_type {
        "length" => "LENGTHUNIT",
        "area" => "AREAUNIT",
        "volume" => "VOLUMEUNIT",
        "weight" => "MASSUNIT",
        "time" => "TIMEUNIT",
        _ => return None,
    })
}

fn measure_unit_type(data_type: &str) -> Option<&'static str> {
    match measure_unit(data_type)? {
        MeasureUnit::Typed { unit_type, .. } => Some(unit_type),
        MeasureUnit::Monetary => Some("MONETARYUNIT"),
        MeasureUnit::Dimensionless => None,
    }
}

#[derive(Clone, Copy)]
enum OwnerProject {
    Project(u32),
    Unknown,
}

struct OwnerIndex {
    projects: ProjectParents,
    set_elements: HashMap<u32, Vec<u32>>,
    type_occurrences: HashMap<u32, Vec<u32>>,
    type_projects: HashMap<u32, Option<u32>>,
}

impl OwnerIndex {
    fn new(decoder: &mut EntityDecoder<'_>, relationships: &[Relationship]) -> Self {
        let mut index = Self {
            projects: ProjectParents {
                roots: decoder.project_ids().into_iter().collect(),
                parents: HashMap::new(),
                resolved: HashMap::new(),
            },
            set_elements: HashMap::new(),
            type_occurrences: HashMap::new(),
            type_projects: HashMap::new(),
        };
        let mut checked_declaring_contexts = HashMap::<u32, bool>::new();
        for rel in relationships {
            let kind = rel.rel_type.as_str();
            if kind.eq_ignore_ascii_case("IFCRELDEFINESBYPROPERTIES")
                || kind.eq_ignore_ascii_case("TYPEHASPROPERTYSETS")
            {
                index.set_elements.entry(rel.relating_id).or_default().push(rel.related_id);
            } else if kind.eq_ignore_ascii_case("IFCRELDEFINESBYTYPE") {
                index.type_occurrences.entry(rel.relating_id).or_default().push(rel.related_id);
            } else if kind.eq_ignore_ascii_case("IFCRELDECLARES") {
                let valid_context = *checked_declaring_contexts
                    .entry(rel.relating_id)
                    .or_insert_with(|| {
                        if index.projects.roots.contains(&rel.relating_id) {
                            return true;
                        }
                        let Ok(context) = decoder.decode_by_id(rel.relating_id) else {
                            return false;
                        };
                        match context.ifc_type {
                            IfcType::IfcProject => {
                                index.projects.roots.insert(rel.relating_id);
                                true
                            }
                            IfcType::IfcProjectLibrary => {
                                // A library with its own UnitsInContext (or an unreadable slot)
                                // owns its declared definitions; only null ($) inherits its parent.
                                if !matches!(
                                    context.attr(slot::IfcProjectLibrary::UNITS_IN_CONTEXT),
                                    Some(AttributeValue::Null)
                                ) {
                                    index.projects.roots.insert(rel.relating_id);
                                }
                                true
                            }
                            _ => false,
                        }
                    });
                if valid_context {
                    if !index.projects.roots.contains(&rel.related_id)
                        && !checked_declaring_contexts.contains_key(&rel.related_id)
                    {
                        if let Ok(entity) = decoder.decode_by_id(rel.related_id) {
                            if entity.ifc_type == IfcType::IfcProjectLibrary
                                && !matches!(
                                    entity.attr(slot::IfcProjectLibrary::UNITS_IN_CONTEXT),
                                    Some(AttributeValue::Null)
                                )
                            {
                                index.projects.roots.insert(rel.related_id);
                            }
                        }
                    }
                    index.projects.parents.entry(rel.related_id).or_default().push(rel.relating_id);
                }
            } else if kind.eq_ignore_ascii_case("IFCRELCONTAINEDINSPATIALSTRUCTURE")
                || kind.eq_ignore_ascii_case("IFCRELAGGREGATES")
                || kind.eq_ignore_ascii_case("IFCRELNESTS")
                || kind.eq_ignore_ascii_case("IFCRELVOIDSELEMENT")
            {
                index.projects.parents.entry(rel.related_id).or_default().push(rel.relating_id);
            }
        }
        index
    }

    fn project_for_set(&mut self, set_id: u32) -> OwnerProject {
        let type_occurrences = &self.type_occurrences;
        let type_projects = &mut self.type_projects;
        let projects = &mut self.projects;
        let candidates = self.set_elements.get(&set_id).into_iter().flatten().map(|&id| {
            let Some(occurrences) = type_occurrences.get(&id) else { return projects.project_of(id) };
            *type_projects.entry(id).or_insert_with(|| {
                let declared = projects.has_direct_owner(id).then(|| projects.project_of(id));
                same_project(
                    declared
                        .into_iter()
                        .chain(occurrences.iter().map(|&occurrence| projects.project_of(occurrence))),
                )
            })
        });
        same_project(candidates).map_or(OwnerProject::Unknown, OwnerProject::Project)
    }
}

struct ProjectParents {
    roots: HashSet<u32>,
    parents: HashMap<u32, Vec<u32>>,
    resolved: HashMap<u32, Option<u32>>,
}

impl ProjectParents {
    fn has_direct_owner(&self, entity_id: u32) -> bool {
        self.roots.contains(&entity_id) || self.parents.contains_key(&entity_id)
    }

    /// Resolve parent branches in post-order. Shared paths are memoized across
    /// sets, and a cycle or an unresolved branch makes the owner unknown.
    fn project_of(&mut self, entity_id: u32) -> Option<u32> {
        if let Some(&project) = self.resolved.get(&entity_id) {
            return project;
        }
        let mut active = HashSet::new();
        let mut stack = vec![(entity_id, false)];
        while let Some((id, parents_done)) = stack.pop() {
            if self.resolved.contains_key(&id) {
                continue;
            }
            let project = if self.roots.contains(&id) {
                Some(id)
            } else if let Some(parents) = self.parents.get(&id) {
                if parents_done {
                    active.remove(&id);
                    same_project(parents.iter().map(|parent| self.resolved.get(parent).copied().flatten()))
                } else if active.insert(id) {
                    stack.push((id, true));
                    stack.extend(parents.iter().map(|&parent| (parent, false)));
                    continue;
                } else {
                    None
                }
            } else {
                None
            };
            self.resolved.insert(id, project);
        }
        self.resolved.get(&entity_id).copied().flatten()
    }
}

fn same_project(mut projects: impl Iterator<Item = Option<u32>>) -> Option<u32> {
    let first = projects.next()??;
    projects.all(|project| project == Some(first)).then_some(first)
}
