// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-owner length units for material layers and storeys in multi-project IFC.

use super::types::Relationship;
use crate::project_units::ProjectUnitPlan;
use ifc_lite_core::{EntityDecoder, LengthUnit, ProjectUnits};
use std::collections::{HashMap, HashSet};

pub(super) struct MaterialUnitContext {
    default_scale: Option<f64>,
    pub(super) unreadable_project: Option<u32>,
    project_scales: HashMap<u32, Option<f64>>,
    /// Later projects that state a length unit geometry refuses to draw in.
    refused_projects: HashSet<u32>,
    containment: HashMap<u32, u32>,
    aggregation: HashMap<u32, u32>,
    type_objects: HashMap<u32, Vec<u32>>,
    mixed_type_scales: HashSet<u32>,
    /// Answers instead of the maps above when the caller already has it.
    plan: Option<ProjectUnitPlan>,
}

impl MaterialUnitContext {
    pub(super) fn new(
        project_ids: &[u32],
        relationships: &[Relationship],
        decoder: &mut EntityDecoder,
    ) -> Self {
        let Some(&first) = project_ids.first() else {
            return Self::uniform(Some(1.0));
        };
        let default_scale = ifc_lite_core::resolve_length_unit(decoder, first)
            .ok().map(|unit| unit.scale);
        let mut context = Self::uniform(default_scale);
        if default_scale.is_none() {
            context.unreadable_project = Some(first);
        }
        if project_ids.len() == 1 {
            return context;
        }
        context.project_scales.insert(first, default_scale);
        for &project_id in &project_ids[1..] {
            let units = ProjectUnits::resolve(decoder, project_id);
            // One that states no unit takes the file's, as its contents are read.
            let inherited = LengthUnit { scale: 1.0, unusable_factor: None };
            if units.length_unit_or_inherit(inherited).unusable_factor.is_some() {
                context.refused_projects.insert(project_id);
            }
            let scale = if units.scales().unreadable_length_project().is_some() {
                context.unreadable_project.get_or_insert(project_id);
                None
            } else {
                match units.resolved_for_unit_type("LENGTHUNIT") {
                    Some(unit) => Some(unit.si_scale),
                    // A declared but unresolved length unit has no display unit.
                    // Only an absent declaration inherits the file scale (#15025).
                    None if units.unit_for_measure("IfcLengthMeasure").is_none() => {
                        Some(units.length_unit_scale())
                    }
                    None => default_scale,
                }
            };
            context.project_scales.insert(project_id, scale);
        }
        for rel in relationships {
            let kind = rel.rel_type.as_str();
            if kind.eq_ignore_ascii_case("IFCRELCONTAINEDINSPATIALSTRUCTURE") {
                context
                    .containment
                    .entry(rel.related_id)
                    .or_insert(rel.relating_id);
            } else if kind.eq_ignore_ascii_case("IFCRELAGGREGATES") {
                context
                    .aggregation
                    .entry(rel.related_id)
                    .or_insert(rel.relating_id);
            } else if kind.eq_ignore_ascii_case("IFCRELDEFINESBYTYPE") {
                context
                    .type_objects
                    .entry(rel.relating_id)
                    .or_default()
                    .push(rel.related_id);
            }
        }
        // A type used by occurrences in different unit contexts has no
        // single valid layer thickness. Keep its association unresolved until
        // the wire can carry per-occurrence resolved material definitions.
        context.mixed_type_scales = context
            .type_objects
            .iter()
            .filter_map(|(&type_id, objects)| {
                let mut scales = objects.iter().map(|&id| context.scale_for(id).map(f64::to_bits));
                let first = scales.next()?;
                scales.any(|scale| scale != first).then_some(type_id)
            })
            .collect();
        context
    }

    /// Every element at `scale`, whatever project it belongs to.
    pub(super) fn uniform(scale: Option<f64>) -> Self {
        Self {
            default_scale: scale,
            unreadable_project: None,
            project_scales: HashMap::new(),
            refused_projects: HashSet::new(),
            containment: HashMap::new(),
            aggregation: HashMap::new(),
            type_objects: HashMap::new(),
            mixed_type_scales: HashSet::new(),
            plan: None,
        }
    }

    /// Every element in the length unit the geometry pass draws it in.
    pub(super) fn from_plan(plan: &ProjectUnitPlan) -> Self {
        Self { plan: Some(plan.clone()), ..Self::uniform(None) }
    }

    /// Metres per length unit for the storey elevations of a project. `None`
    /// also for a later project in a unit geometry refuses (#16085), whose
    /// material layers keep the value of [`Self::scale_for`] (#15025).
    pub(super) fn storey_scale(&self, project_id: u32) -> Option<f64> {
        if self.refused_projects.contains(&project_id) { None } else { self.scale_for(project_id) }
    }

    pub(super) fn has_mixed_type_scales(&self, entity_id: u32) -> bool {
        self.mixed_type_scales.contains(&entity_id)
    }

    pub(super) fn scale_for(&self, entity_id: u32) -> Option<f64> {
        if let Some(plan) = &self.plan {
            let scales = plan.scales_for(entity_id);
            return scales.unreadable_length_project().is_none().then_some(scales.length_unit_scale);
        }
        if self.project_scales.is_empty() {
            return self.default_scale;
        }
        let mut visited = HashSet::new();
        let mut current = entity_id;
        loop {
            if let Some(&scale) = self.project_scales.get(&current) {
                return scale;
            }
            if !visited.insert(current) {
                return self.default_scale;
            }
            // Match the raw parser's ownership walk: containment first, then
            // aggregation, then a type's first defined occurrence (#3554).
            let next = self
                .containment
                .get(&current)
                .or_else(|| self.aggregation.get(&current))
                .or_else(|| {
                    self.type_objects
                        .get(&current)
                        .and_then(|objects| objects.first())
                });
            let Some(&next_id) = next else {
                return self.default_scale;
            };
            current = next_id;
        }
    }
}
