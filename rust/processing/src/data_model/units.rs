// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Fill quantity and property unit scale, status and symbol after the
//! relationship tables exist, so the owning project can be walked.

use super::types::{PropertySet, QuantitySet, Relationship};
use ifc_lite_core::{
    find_project_ids, measure_unit, project_unit_declaration, resolve_unit_wire, EntityDecoder,
    EntityIndex, MeasureUnit, UnitWire,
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
    let mut ctx = FillCtx {
        decoder: EntityDecoder::with_arc_index(content, entity_index.clone()),
        owners: OwnerIndex::new(find_project_ids(content), relationships),
        project_units: HashMap::new(),
    };

    for qset in quantity_sets.iter_mut() {
        let set_owners = ctx.owners.elements_for_set(qset.qset_id);
        for quant in &mut qset.quantities {
            let unit_type = quantity_unit_type(&quant.quantity_type);
            apply_unit(&mut ctx, &set_owners, unit_type, UnitRow {
                unit_ref: quant.unit_ref,
                invalid_unit_ref: quant.invalid_unit_ref,
                scale: &mut quant.unit_scale,
                status: &mut quant.unit_status,
                symbol: &mut quant.unit_symbol,
            });
        }
    }

    for pset in property_sets.iter_mut() {
        let set_owners = ctx.owners.elements_for_set(pset.pset_id);
        for prop in &mut pset.properties {
            let unit_type = prop.data_type.as_deref().and_then(measure_unit_type);
            apply_unit(&mut ctx, &set_owners, unit_type, UnitRow {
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

fn apply_unit(ctx: &mut FillCtx<'_>, set_owners: &[u32], unit_type: Option<&str>, row: UnitRow<'_>) {
    if row.invalid_unit_ref {
        *row.status = Some("unreadable".into());
        return;
    }
    if let Some(unit_ref) = row.unit_ref {
        write_wire(resolve_unit_wire(&mut ctx.decoder, unit_ref), row);
        return;
    }
    let Some(unit_type) = unit_type else {
        return;
    };
    match ctx.owners.project_for_elements(set_owners) {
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
        MeasureUnit::Monetary | MeasureUnit::Dimensionless => None,
    }
}

enum OwnerProject {
    Project(u32),
    Unknown,
}

struct OwnerIndex {
    projects: HashSet<u32>,
    set_elements: HashMap<u32, Vec<u32>>,
    type_occurrences: HashMap<u32, Vec<u32>>,
    containment: HashMap<u32, u32>,
    aggregation: HashMap<u32, u32>,
}

impl OwnerIndex {
    fn new(project_ids: Vec<u32>, relationships: &[Relationship]) -> Self {
        let mut index = Self {
            projects: project_ids.into_iter().collect(),
            set_elements: HashMap::new(),
            type_occurrences: HashMap::new(),
            containment: HashMap::new(),
            aggregation: HashMap::new(),
        };
        for rel in relationships {
            let kind = rel.rel_type.as_str();
            if kind.eq_ignore_ascii_case("IFCRELDEFINESBYPROPERTIES")
                || kind.eq_ignore_ascii_case("TYPEHASPROPERTYSETS")
            {
                index.set_elements.entry(rel.relating_id).or_default().push(rel.related_id);
            } else if kind.eq_ignore_ascii_case("IFCRELDEFINESBYTYPE") {
                index.type_occurrences.entry(rel.relating_id).or_default().push(rel.related_id);
            } else if kind.eq_ignore_ascii_case("IFCRELCONTAINEDINSPATIALSTRUCTURE") {
                index.containment.entry(rel.related_id).or_insert(rel.relating_id);
            } else if kind.eq_ignore_ascii_case("IFCRELAGGREGATES") {
                index.aggregation.entry(rel.related_id).or_insert(rel.relating_id);
            }
        }
        index
    }

    fn elements_for_set(&self, set_id: u32) -> Vec<u32> {
        let mut elements = Vec::new();
        for &id in self.set_elements.get(&set_id).into_iter().flatten() {
            if let Some(occs) = self.type_occurrences.get(&id) {
                elements.extend(occs.iter().copied());
            } else {
                elements.push(id);
            }
        }
        elements
    }

    fn project_for_elements(&self, elements: &[u32]) -> OwnerProject {
        if elements.is_empty() {
            return OwnerProject::Unknown;
        }
        let mut found = None;
        for &element in elements {
            match self.project_of(element) {
                Some(project) => match found {
                    None => found = Some(project),
                    Some(prev) if prev != project => return OwnerProject::Unknown,
                    Some(_) => {}
                },
                None => return OwnerProject::Unknown,
            }
        }
        found.map(OwnerProject::Project).unwrap_or(OwnerProject::Unknown)
    }

    fn project_of(&self, entity_id: u32) -> Option<u32> {
        let mut visited = HashSet::new();
        let mut current = entity_id;
        loop {
            if self.projects.contains(&current) {
                return Some(current);
            }
            if !visited.insert(current) {
                return None;
            }
            current = *self.containment.get(&current).or_else(|| self.aggregation.get(&current))?;
        }
    }
}
