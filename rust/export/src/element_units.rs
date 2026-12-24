// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The unit table of each element's own project (#14634), for the readers that
//! need more than the length and angle scales.

use ifc_lite_core::{EntityDecoder, ProjectUnitMap, ProjectUnits};
use rustc_hash::FxHashMap;

/// Measures whose unit a project declares on its own, whatever its length unit.
const OTHER_MEASURES: [&str; 4] = ["IfcAreaMeasure", "IfcVolumeMeasure", "IfcMassMeasure", "IfcTimeMeasure"];

/// The units of the first project, and those of every element of a later one
/// whose length or angle unit differs.
pub(crate) struct ElementUnits {
    first: ProjectUnits,
    map: Option<ProjectUnitMap>,
    /// Parallel to [`ProjectUnitMap::groups`].
    others: Vec<ProjectUnits>,
    /// Shared records to the unit group they were first read in.
    read_in: FxHashMap<u32, Option<usize>>,
    diagnostics: Vec<String>,
}

impl ElementUnits {
    /// `projects` are the file's in file order. A file with one resolves it
    /// alone, as ever.
    pub(crate) fn resolve(content: &[u8], projects: &[u32], decoder: &mut EntityDecoder) -> Self {
        let first = projects.first().map(|&id| ProjectUnits::resolve(decoder, id)).unwrap_or_default();
        let map = ProjectUnitMap::resolve(content, projects, decoder);
        let others: Vec<ProjectUnits> = map
            .iter()
            .flat_map(ProjectUnitMap::groups)
            .map(|scales| scales.project_id.map(|id| ProjectUnits::resolve(decoder, id)).unwrap_or_default())
            .collect();
        let mut units = Self { first, map, others, read_in: FxHashMap::default(), diagnostics: Vec::new() };
        if let Some(several) = units.map.as_ref().map(ProjectUnitMap::in_several_projects).filter(|&several| several > 0) {
            units.diagnostics.push(format!(
                "{several} objects belong to several projects in different units; the first link in the file decides"
            ));
        }
        for &project in projects.iter().skip(1) {
            let own = ProjectUnits::resolve(decoder, project);
            if let Some(measure) = units.unlike(project, &own) {
                units.diagnostics.push(format!(
                    "project #{project} has the length and angle units of an earlier project but another unit for \
                     {measure}; its elements are read in the earlier project's"
                ));
            }
        }
        units
    }

    /// The first measure `own` gives another unit than the table the elements
    /// of `project` are read with.
    fn unlike(&self, project: u32, own: &ProjectUnits) -> Option<&'static str> {
        let used = self.of(project);
        let scale = |units: &ProjectUnits, measure| units.unit_for_measure(measure).map(|unit| unit.si_scale.to_bits());
        OTHER_MEASURES.into_iter().find(|&measure| scale(used, measure) != scale(own, measure))
    }

    /// The units element `id` is written in.
    pub(crate) fn of(&self, id: u32) -> &ProjectUnits {
        self.group_of(id).map_or(&self.first, |group| &self.others[group])
    }

    /// Metres per length unit of element `id`. A project that declares none is
    /// read in the first one's, as geometry does.
    pub(crate) fn length_scale(&self, id: u32) -> f64 {
        let own = self.map.as_ref().and_then(|map| map.scales_for(id));
        own.map_or(self.first.length_unit_scale(), |scales| scales.length_unit_scale)
    }

    /// The tables in use, the first project's before the others.
    pub(crate) fn tables(&self) -> impl Iterator<Item = &ProjectUnits> {
        std::iter::once(&self.first).chain(&self.others)
    }

    /// Whether `record`, read in the units of `owner`, was first read in others:
    /// a record that elements of two projects share holds one number for both.
    pub(crate) fn shared_across(&mut self, record: u32, owner: u32) -> bool {
        if self.map.is_none() {
            return false;
        }
        let group = self.group_of(owner);
        *self.read_in.entry(record).or_insert(group) != group
    }

    /// Whether elements `a` and `b` are read in different units.
    pub(crate) fn differ(&self, a: u32, b: u32) -> bool {
        self.group_of(a) != self.group_of(b)
    }

    /// What the file leaves open about its units.
    pub(crate) fn take_diagnostics(&mut self) -> Vec<String> {
        std::mem::take(&mut self.diagnostics)
    }

    fn group_of(&self, id: u32) -> Option<usize> {
        self.map.as_ref().and_then(|map| map.group_of(id))
    }
}

/// Metres per length unit of element `id`, for the readers that need no more
/// than that: `first` unless `units` says otherwise.
pub(crate) fn length_scale(units: Option<&ProjectUnitMap>, id: u32, first: f64) -> f64 {
    units.and_then(|units| units.scales_for(id)).map_or(first, |scales| scales.length_unit_scale)
}
