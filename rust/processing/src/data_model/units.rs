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
    project_libraries: &[u32],
    relationships: &[Relationship],
    property_sets: &mut [PropertySet],
    quantity_sets: &mut [QuantitySet],
) {
    let mut decoder = EntityDecoder::with_arc_index(content, entity_index.clone());
    let owners = OwnerIndex::build(&mut decoder, project_libraries, relationships);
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
                invalid_unit_ref: quant.invalid_unit_ref
                    || (quant.unit_ref.is_some() && quant.quantity_type == "count"),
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
                invalid_unit_ref: prop.invalid_unit_ref
                    || (prop.unit_ref.is_some() && prop.data_type.as_deref().is_some_and(unitless_measure)),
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

// Other measures without a fixed unit (e.g. IfcContextDependentMeasure)
// can still carry an explicit unit.
fn unitless_measure(data_type: &str) -> bool {
    let name = data_type.trim().to_ascii_uppercase();
    matches!(name.strip_prefix("IFC").unwrap_or(&name),
        "RATIOMEASURE" | "POSITIVERATIOMEASURE" | "NORMALISEDRATIOMEASURE" | "COUNTMEASURE" | "PHMEASURE")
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
    fn build(
        decoder: &mut EntityDecoder<'_>,
        project_libraries: &[u32],
        relationships: &[Relationship],
    ) -> Self {
        let mut index = Self {
            projects: ProjectParents {
                roots: HashMap::new(),
                parents: HashMap::new(),
                resolved: HashMap::new(),
            },
            set_elements: HashMap::new(),
            type_occurrences: HashMap::new(),
            type_projects: HashMap::new(),
        };
        // Contexts sharing the same UnitsInContext entity reference resolve to
        // one canonical root so a project and a library pointing at the same
        // IfcUnitAssignment agree instead of conflicting.
        let mut assignment_roots = HashMap::<u32, u32>::new();
        for project_id in decoder.project_ids() {
            let assignment_id = decoder.decode_by_id(project_id).ok().and_then(|entity| {
                entity.attr(slot::IfcContext::UNITS_IN_CONTEXT).and_then(AttributeValue::as_entity_ref)
            });
            register_root(&mut index.projects.roots, &mut assignment_roots, project_id, assignment_id);
        }
        // Register every IfcProjectLibrary with a non-null (or unreadable)
        // UnitsInContext up front so it owns its definitions even when hung
        // beneath a project through aggregation or nesting rather than declares.
        for &library_id in project_libraries {
            if index.projects.roots.contains_key(&library_id) {
                continue;
            }
            let Ok(entity) = decoder.decode_by_id(library_id) else {
                continue;
            };
            if entity.ifc_type != IfcType::IfcProjectLibrary {
                continue;
            }
            let attr = entity.attr(slot::IfcProjectLibrary::UNITS_IN_CONTEXT);
            if matches!(attr, Some(AttributeValue::Null)) {
                continue;
            }
            let assignment_id = attr.and_then(AttributeValue::as_entity_ref);
            register_root(&mut index.projects.roots, &mut assignment_roots, library_id, assignment_id);
        }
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
                        index.projects.roots.contains_key(&rel.relating_id)
                            || decoder.decode_by_id(rel.relating_id).is_ok_and(|context| {
                                matches!(context.ifc_type, IfcType::IfcProject | IfcType::IfcProjectLibrary)
                            })
                    });
                if valid_context {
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
        // IfcRelDeclares may name a set directly, even without occurrences.
        let direct = match projects.resolve(set_id) {
            Resolved::Root(root) => Some(Some(root)),
            Resolved::Conflict => return OwnerProject::Unknown,
            Resolved::Unrooted => None,
        };
        let candidates = self.set_elements.get(&set_id).into_iter().flatten().map(|&id| {
            let Some(occurrences) = type_occurrences.get(&id) else {
                return projects.resolve(id).root();
            };
            *type_projects.entry(id).or_insert_with(|| {
                // Only a rooted or conflicting declaration constrains the type;
                // an unrooted `$` library lets the occurrences decide.
                let declared = match projects.resolve(id) {
                    Resolved::Root(root) => Some(Some(root)),
                    Resolved::Conflict => Some(None),
                    Resolved::Unrooted => None,
                };
                same_project(
                    declared
                        .into_iter()
                        .chain(occurrences.iter().map(|&occurrence| projects.resolve(occurrence).root())),
                )
            })
        });
        same_project(direct.into_iter().chain(candidates)).map_or(OwnerProject::Unknown, OwnerProject::Project)
    }
}

fn register_root(
    roots: &mut HashMap<u32, u32>,
    assignment_roots: &mut HashMap<u32, u32>,
    context_id: u32,
    assignment_id: Option<u32>,
) {
    let canonical = assignment_id
        .map_or(context_id, |id| *assignment_roots.entry(id).or_insert(context_id));
    roots.insert(context_id, canonical);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Resolved {
    Root(u32),
    Unrooted,
    Conflict,
}

impl Resolved {
    fn root(self) -> Option<u32> {
        match self {
            Self::Root(root) => Some(root),
            Self::Unrooted | Self::Conflict => None,
        }
    }
}

struct ProjectParents {
    roots: HashMap<u32, u32>,
    parents: HashMap<u32, Vec<u32>>,
    resolved: HashMap<u32, Resolved>,
}

impl ProjectParents {
    /// Resolve parent branches in post-order. Shared paths are memoized across
    /// sets; a cycle or disagreeing branches yield `Conflict`, while a chain
    /// with no unit-context root yields `Unrooted`.
    fn resolve(&mut self, entity_id: u32) -> Resolved {
        if let Some(&project) = self.resolved.get(&entity_id) {
            return project;
        }
        let mut active = HashSet::new();
        let mut stack = vec![(entity_id, false)];
        while let Some((id, parents_done)) = stack.pop() {
            if self.resolved.contains_key(&id) {
                continue;
            }
            let project = if let Some(&canonical) = self.roots.get(&id) {
                Resolved::Root(canonical)
            } else if let Some(parents) = self.parents.get(&id) {
                if parents_done {
                    active.remove(&id);
                    combine_parents(
                        parents.iter().map(|parent| {
                            self.resolved.get(parent).copied().unwrap_or(Resolved::Conflict)
                        }),
                    )
                } else if active.insert(id) {
                    stack.push((id, true));
                    stack.extend(parents.iter().map(|&parent| (parent, false)));
                    continue;
                } else {
                    Resolved::Conflict
                }
            } else {
                Resolved::Unrooted
            };
            self.resolved.insert(id, project);
        }
        self.resolved.get(&entity_id).copied().unwrap_or(Resolved::Conflict)
    }
}

fn combine_parents(mut parents: impl Iterator<Item = Resolved>) -> Resolved {
    let Some(first) = parents.next() else {
        return Resolved::Unrooted;
    };
    if first != Resolved::Conflict && parents.all(|parent| parent == first) {
        first
    } else {
        Resolved::Conflict
    }
}

fn same_project(mut projects: impl Iterator<Item = Option<u32>>) -> Option<u32> {
    let first = projects.next()??;
    projects.all(|project| project == Some(first)).then_some(first)
}
