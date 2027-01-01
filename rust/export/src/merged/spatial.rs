// SPDX-License-Identifier: MPL-2.0
//! Spatial-structure unification for merged export: match a later model's
//! `IfcSite` / `IfcBuilding` / `IfcBuildingStorey` onto the first model's so the
//! federation shares one spatial tree instead of stacking N disjoint ones.
//! Twin of `packages/export/src/merged-spatial-unify.ts`.
//!
//! A repeated GlobalId (attribute 0) decides first, then sites and buildings go
//! by lowercased `Name` (attribute 2) and storeys by [`super::storey_match`].
//! All extraction is text-level against the raw STEP line, mirroring the JS
//! which also has no schema table.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::parser::{parse_ref, StepRecord};
use ifc_lite_core::{slot, StepListItems};

use super::guid::extract_global_id_fast;
use super::plan::ModelIndex;
use super::storey_match::{by_unique_guid, match_storeys, ModelStoreys, StoreyRow};

/// `IfcFacility` and its subtypes. Only an `IfcBuilding` is unified by name; the
/// others only place their storeys.
const FACILITY_TYPES: [&str; 6] = ["IFCBUILDING", "IFCFACILITY", "IFCBRIDGE", "IFCMARINEFACILITY", "IFCRAILWAY", "IFCROAD"];

/// Strategy for matching a later model's `IfcSite` / `IfcBuilding` onto the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ContainerMergeStrategy {
    /// Only unify when both models declare exactly one instance.
    Single,
    /// Unify by lowercased `Name`.
    ByName,
    /// Name first, single-instance fallback (JS default when the option is omitted).
    #[default]
    NameThenSingle,
}

/// Strategy for matching a later model's `IfcBuildingStorey` onto the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum StoreyMergeStrategy {
    /// Match by lowercased `Name` only.
    ByName,
    /// Match by `Elevation` only (single nearest, within tolerance).
    ByElevation,
    /// Name first, elevation fallback (JS default).
    #[default]
    ByNameThenElevation,
}

/// Extract the trimmed content of the 0-based top-level attribute `n` of a STEP
/// entity line (`#id=TYPE(a,b,c,...);`), read through core's [`StepRecord`]: a
/// comment is trivia, a literal is a region, and the attribute list is the
/// first `(` outside a comment (not the first `(` anywhere). `None` when the
/// line has no argument list or `n` is out of range.
pub fn nth_attr(line: &str, n: usize) -> Option<&str> {
    let attr = StepRecord::parse(line.as_bytes())?.attr(n)?;
    // Every delimiter is ASCII, so the slice is on char boundaries.
    std::str::from_utf8(attr).ok()
}

/// The `Name` (attribute 2) of a rooted entity, lowercased for matching. Returns
/// `None` when the attribute is null (`$`) or not a quoted string.
pub fn entity_name(line: &str) -> Option<String> {
    written_name(line).map(|name| name.to_lowercase())
}

/// The `Name` as [`entity_name`] reads it, before it is lowercased.
fn written_name(line: &str) -> Option<String> {
    // The decoded literal (core's one funnel), so `Caf\X2\00E9\X0\` matches
    // `Café` in the other model; `$`, `*` and non-strings are none.
    StepRecord::parse(line.as_bytes())?.string_at(slot::IfcRoot::NAME.index()).map(|name| name.into_owned())
}

/// The `Elevation` (attribute 9) of an `IfcBuildingStorey`, if numeric.
pub fn storey_elevation(line: &str) -> Option<f64> {
    // The core STEP literal reader, not `str::parse::<f64>`, which read `inf`,
    // `NaN` and an overflowing `1.E400` as elevations (#7678).
    StepRecord::parse(line.as_bytes())?.real_at(slot::IfcBuildingStorey::ELEVATION.index())
}

/// Read a model's storeys as [`match_storeys`] compares them, those `visible`
/// only. The aggregations above them count whether visible or not: they say
/// which building a storey is in, not what is written. What is `foreign` does
/// not count at all.
fn read_storeys(index: &ModelIndex, visible: impl Fn(u32) -> bool, foreign: impl Fn(u32) -> bool, metres_per_unit: f64) -> ModelStoreys {
    let (mut storeys, mut buildings, mut parent_of) = (Vec::new(), Vec::new(), HashMap::new());
    for &id in &index.order {
        match index.type_of.get(&id).map_or("", String::as_str) {
            "IFCBUILDINGSTOREY" if visible(id) && !foreign(id) => storeys.push(id),
            ty if FACILITY_TYPES.contains(&ty) && !foreign(id) => buildings.push(id),
            "IFCRELAGGREGATES" => {
                let Some(record) = index.line_bytes(id).and_then(StepRecord::parse) else { continue };
                let Some(parent) = record.ref_at(slot::IfcRelAggregates::RELATING_OBJECT.index()) else { continue };
                let children = record.attr(slot::IfcRelAggregates::RELATED_OBJECTS.index()).and_then(StepListItems::of_list);
                for child in children.into_iter().flatten().filter_map(parse_ref) {
                    parent_of.entry(child).or_insert(parent);
                }
            }
            _ => {}
        }
    }
    let building_above = |storey: u32| {
        let mut seen = HashSet::from([storey]);
        let mut above = parent_of.get(&storey);
        while let Some(&id) = above.filter(|&&id| seen.insert(id)) {
            if index.type_of.get(&id).is_some_and(|ty| FACILITY_TYPES.contains(&ty.as_str())) {
                return Some(id);
            }
            above = parent_of.get(&id);
        }
        // One building or facility in the model: a storey no aggregation places is in it.
        match buildings[..] { [only] => Some(only), _ => None }
    };
    let rows = storeys.into_iter().filter_map(|id| {
        let line = index.line_str(id)?;
        let label = written_name(&line).filter(|name| !name.is_empty());
        Some(StoreyRow {
            id,
            guid: extract_global_id_fast("IFCBUILDINGSTOREY", line.as_bytes()),
            name: label.as_ref().map(|label| label.to_lowercase()),
            label,
            metres: storey_elevation(&line).map(|elevation| elevation * metres_per_unit),
            building: building_above(id),
        })
    });
    ModelStoreys { rows: rows.collect(), buildings: buildings.len() }
}

/// The first model's containers of one type.
#[derive(Default)]
struct RootContainers {
    ids: Vec<u32>,
    /// Lowercased, in record order.
    by_name: HashMap<String, Vec<u32>>,
    /// Those whose GlobalId no other of these has.
    by_guid: HashMap<String, u32>,
    /// Every GlobalId, also a repeated or a foreign one.
    guids: HashSet<String>,
}

impl RootContainers {
    fn read(index: &ModelIndex, visible: impl Fn(u32) -> bool, foreign: impl Fn(u32) -> bool, ty: &str) -> Self {
        let mut found = Self::default();
        let mut guids = Vec::new();
        for id in ids_of(index, ty).filter(|&id| visible(id)) {
            let own = !foreign(id);
            if own {
                found.ids.push(id);
            }
            let Some(line) = index.line_str(id) else { continue };
            if let Some(name) = entity_name(&line).filter(|name| own && !name.is_empty()) {
                found.by_name.entry(name).or_default().push(id);
            }
            guids.push((extract_global_id_fast(ty, line.as_bytes()), id));
        }
        found.guids = guids.iter().filter_map(|(guid, _)| guid.clone()).collect();
        found.by_guid = by_unique_guid(guids.into_iter());
        found.by_guid.retain(|_, id| !foreign(*id));
        found
    }

    /// Match a later model's containers of type `ty` to these, each at most
    /// once: a repeated GlobalId first, if each model has it once, then
    /// `strategy`. Containers that repeat a Name pair up in record order. The
    /// GlobalId pass of the merge would unify a repeated GlobalId anyway, but
    /// only after its Name had claimed another container.
    fn match_all(&self, index: &ModelIndex, ty: &str, count_in_model: usize, strategy: ContainerMergeStrategy) -> HashMap<u32, u32> {
        let (mut matches, mut taken) = (HashMap::new(), HashSet::new());
        let mut join = |id: u32, candidates: &[u32]| {
            let Some(&candidate) = candidates.iter().find(|c| !taken.contains(*c)) else { return false };
            taken.insert(candidate);
            matches.insert(id, candidate);
            true
        };
        let guid_of = |id| (index.line_bytes(id).and_then(|line| extract_global_id_fast(ty, line)), id);
        let mut joined = HashSet::new();
        for (guid, id) in by_unique_guid(ids_of(index, ty).map(guid_of)) {
            if self.by_guid.get(&guid).is_some_and(|&first| join(id, &[first])) {
                joined.insert(id);
            }
        }
        for id in ids_of(index, ty).filter(|id| !joined.contains(id)) {
            let name = match strategy {
                ContainerMergeStrategy::Single => None,
                _ => index.line_str(id).and_then(|line| entity_name(&line)),
            };
            if join(id, name.and_then(|name| self.by_name.get(&name)).map_or(&[][..], Vec::as_slice)) {
                continue;
            }
            // The counts include GlobalId matches: `Single` is about models with exactly one.
            if strategy != ContainerMergeStrategy::ByName && count_in_model == 1 && self.ids.len() == 1 {
                join(id, &self.ids);
            }
        }
        matches
    }
}

fn ids_of<'i>(index: &'i ModelIndex, ty: &'i str) -> impl Iterator<Item = u32> + 'i {
    index.order.iter().copied().filter(move |id| index.type_of.get(id).is_some_and(|t| t == ty))
}

/// What [`SpatialLookup::unify`] says besides the matches.
pub(super) struct Unified {
    /// The storeys that joined one at another height, as [`match_storeys`] returns them.
    pub(super) moved: Vec<(u32, String)>,
    /// Containers whose GlobalId the first model has, but which does not say
    /// which container is meant: the GlobalId pass must not join them by it.
    pub(super) apart: HashSet<u32>,
}

/// First-model spatial index used to match later models' containers onto it.
pub(super) struct SpatialLookup {
    sites: RootContainers,
    /// By type, as in [`FACILITY_TYPES`].
    facilities: Vec<RootContainers>,
    storeys: ModelStoreys,
    /// Every GlobalId of a storey, as in [`RootContainers::guids`].
    storey_guids: HashSet<String>,
    metres_per_unit: f64,
}

impl SpatialLookup {
    /// Index the first model's `visible` containers. `metres_per_unit` is its
    /// length unit, which every model that unifies with it shares.
    #[cfg(test)]
    pub(super) fn build(index: &ModelIndex, visible: impl Fn(u32) -> bool, metres_per_unit: f64) -> Self {
        Self::build_without(index, visible, |_| false, metres_per_unit)
    }

    /// Index the first model's `visible` containers. Those of a `foreign`
    /// project, one in other units, take in no later model: what joined them
    /// would be read in those units (#14634).
    pub(super) fn build_without(
        index: &ModelIndex, visible: impl Fn(u32) -> bool, foreign: impl Fn(u32) -> bool, metres_per_unit: f64,
    ) -> Self {
        let storey_guid = |id| extract_global_id_fast("IFCBUILDINGSTOREY", index.line_bytes(id)?);
        Self {
            sites: RootContainers::read(index, &visible, &foreign, "IFCSITE"),
            facilities: FACILITY_TYPES.iter().map(|ty| RootContainers::read(index, &visible, &foreign, ty)).collect(),
            storeys: read_storeys(index, &visible, &foreign, metres_per_unit),
            storey_guids: ids_of(index, "IFCBUILDINGSTOREY").filter(|&id| visible(id)).filter_map(storey_guid).collect(),
            metres_per_unit,
        }
    }

    /// Match `later`'s `IfcSite` / `IfcBuilding` / `IfcBuildingStorey` onto the
    /// first model's, recording each match in `shared_remap` (local id →
    /// first-model id) and `skip` (the local line is not emitted).
    pub(super) fn unify(
        &self,
        later: &ModelIndex,
        shared_remap: &mut HashMap<u32, u32>,
        skip: &mut HashSet<u32>,
        site_strategy: ContainerMergeStrategy,
        building_strategy: ContainerMergeStrategy,
        storey_strategy: StoreyMergeStrategy,
    ) -> Unified {
        let mut apart = HashSet::new();
        let mut keep_apart = |ty: &str, guids: &HashSet<String>, joined: &dyn Fn(u32, &str) -> bool| {
            for id in ids_of(later, ty) {
                let guid = later.line_bytes(id).and_then(|line| extract_global_id_fast(ty, line));
                if guid.is_some_and(|guid| guids.contains(&guid) && !joined(id, &guid)) {
                    apart.insert(id);
                }
            }
        };
        let sites = self.sites.match_all(later, "IFCSITE", later.site_count, site_strategy);
        keep_apart("IFCSITE", &self.sites.guids, &|id, _| sites.contains_key(&id));
        let mut buildings = HashMap::new();
        let mut facility_of = HashMap::new();
        for (ty, first) in FACILITY_TYPES.into_iter().zip(&self.facilities) {
            let matches = first.match_all(later, ty, ids_of(later, ty).count(), building_strategy);
            // A facility other than a building is left to the GlobalId pass, so only a match by GlobalId counts.
            keep_apart(ty, &first.guids, &|id, guid| {
                matches.get(&id).is_some_and(|joined| ty == "IFCBUILDING" || first.by_guid.get(guid) == Some(joined))
            });
            facility_of.extend(matches.iter().map(|(&id, &first)| (id, first)));
            if ty == "IFCBUILDING" {
                buildings = matches;
            }
        }
        let rows = read_storeys(later, |_| true, |_| false, self.metres_per_unit);
        let storeys = match_storeys(&self.storeys, &rows, storey_strategy, |id| facility_of.get(&id).copied());
        keep_apart("IFCBUILDINGSTOREY", &self.storey_guids, &|id, _| storeys.pairs.iter().any(|&(joined, _)| joined == id));
        for (id, first) in sites.into_iter().chain(storeys.pairs).chain(buildings) {
            shared_remap.insert(id, first);
            skip.insert(id);
        }
        Unified { moved: storeys.moved, apart }
    }
}

#[cfg(test)]
mod spatial_tests {
    /// #7678: the elevation reader admits exactly what the STEP decoder does.
    #[test]
    fn storey_elevation_reads_through_the_step_literal_reader() {
        let line = |elev: &str| format!("#5=IFCBUILDINGSTOREY('g',$,'L1',$,$,$,$,$,.ELEMENT.,{elev});");
        assert_eq!(super::storey_elevation(&line("3.5")), Some(3.5));
        for bad in ["1.E400", "-1.E400", "inf", "NaN"] {
            assert_eq!(super::storey_elevation(&line(bad)), None, "{bad}");
        }
        let neg = super::storey_elevation(&line("-0.")).expect("-0.");
        assert!(neg == 0.0 && neg.is_sign_negative());
    }

    use super::*;

    #[test]
    fn nth_attr_handles_strings_and_nested_lists() {
        let line = "#5=IFCBUILDINGSTOREY('guid',#6,'Level 1',$,$,#7,$,$,.ELEMENT.,3000.);";
        assert_eq!(nth_attr(line, 0), Some("'guid'"));
        assert_eq!(nth_attr(line, 2), Some("'Level 1'"));
        assert_eq!(nth_attr(line, 9), Some("3000."));
        let nested = "#1=IFCFOO('a',(#2,#3),$);";
        assert_eq!(nth_attr(nested, 1), Some("(#2,#3)"));
    }

    #[test]
    fn nth_attr_ignores_commas_and_parens_inside_strings() {
        let line = "#1=IFCFOO('a,b (c)',#2,'x');";
        assert_eq!(nth_attr(line, 0), Some("'a,b (c)'"));
        assert_eq!(nth_attr(line, 1), Some("#2"));
        assert_eq!(nth_attr(line, 2), Some("'x'"));
    }

    #[test]
    fn nth_attr_keeps_a_page_operand_inside_its_string_7589() {
        let line = r"#1=IFCBUILDINGSTOREY('g',#2,'Para \S\' 5',$,#4);";
        assert_eq!(nth_attr(line, 2), Some(r"'Para \S\' 5'"));
        assert_eq!(nth_attr(line, 4), Some("#4"));
    }

    #[test]
    fn entity_name_lowercases_and_unquotes() {
        let line = "#5=IFCSITE('g',$,'Main SITE',$,$,$,$,$,$);";
        assert_eq!(entity_name(line).as_deref(), Some("main site"));
        let null_name = "#5=IFCSITE('g',$,$,$,$,$,$,$,$);";
        assert_eq!(entity_name(null_name), None);
    }

    /// Site or building matching, end to end through the index: `first` and
    /// `later` are the sites' (GlobalId, Name) pairs.
    fn match_sites(first: &[(&str, &str)], later: &[(&str, &str)], strategy: ContainerMergeStrategy) -> Vec<Option<u32>> {
        let file = |sites: &[(&str, &str)]| {
            let lines = sites.iter().enumerate().map(|(i, (guid, name))| format!("#{}=IFCSITE('{guid:0<22}',$,{name},$,$,$,$,$,$);", i + 1));
            ifc_lite_testkit::step_file("IFC4", &lines.collect::<Vec<_>>())
        };
        let (first, texts) = (file(first), file(later));
        let lookup = SpatialLookup::build(&ModelIndex::build(first.as_bytes()), |_| true, 1.0);
        let index = ModelIndex::build(texts.as_bytes());
        let matches = lookup.sites.match_all(&index, "IFCSITE", index.site_count, strategy);
        (1..=later.len() as u32).map(|id| matches.get(&id).copied()).collect()
    }

    #[test]
    fn site_matches_by_global_id_then_name_then_single() {
        use ContainerMergeStrategy::{ByName, NameThenSingle, Single};
        let terrain = [("a", "'Terrain'")];
        assert_eq!(match_sites(&terrain, &[("x", "'TERRAIN'")], ByName), [Some(1)]);
        assert_eq!(match_sites(&terrain, &[("x", "$")], NameThenSingle), [Some(1)]);
        assert_eq!(match_sites(&terrain, &[("x", "$")], ByName), [None]);
        assert_eq!(match_sites(&terrain, &[("x", "$"), ("y", "$")], Single), [None, None]);
        // The repeated GlobalId keeps its site though a Name asks for it first.
        assert_eq!(match_sites(&terrain, &[("x", "'Terrain'"), ("a", "'Moved'")], NameThenSingle), [None, Some(1)]);
        // One site is left on each side, but neither model has exactly one.
        assert_eq!(match_sites(&[("a", "'A'"), ("b", "'B'")], &[("a", "'A'"), ("c", "'C'")], NameThenSingle), [Some(1), None]);
    }
}
