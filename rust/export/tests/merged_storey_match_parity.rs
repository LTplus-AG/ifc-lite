// SPDX-License-Identifier: MPL-2.0
//! Rust half of the merged storey-matching parity pin. The TypeScript half is
//! `packages/export/src/merged-storey-match.parity.test.ts`; both read
//! `fixtures/merged_storey_match_vectors.json`, whose `about` documents each field.

use std::collections::{BTreeMap, HashMap, HashSet};

use ifc_lite_core::{EntityScanner, StepListItems};
use ifc_lite_core::parser::{parse_ref, StepRecord};
use ifc_lite_export::{export_merged_models, ContainerMergeStrategy, MergedModel, MergedOptions, StoreyMergeStrategy};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    schema: Option<String>,
    #[serde(default)]
    options: CaseOptions,
    models: Vec<Model>,
    matches: BTreeMap<String, Option<String>>,
    #[serde(default)]
    moved: Vec<String>,
    buildings: Option<usize>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CaseOptions {
    merge_buildings: Option<String>,
    merge_storeys: Option<String>,
    #[serde(default)]
    drop_empty_containers: bool,
}

#[derive(Deserialize)]
struct Model {
    unit: String,
    buildings: Vec<Building>,
    #[serde(default)]
    storeys: Vec<Storey>,
}

#[derive(Deserialize)]
struct Building {
    #[serde(rename = "type")]
    ty: Option<String>,
    key: String,
    guid: Option<String>,
    name: String,
    storeys: Vec<Storey>,
}

#[derive(Deserialize)]
struct Storey {
    key: String,
    guid: Option<String>,
    name: String,
    elevation: String,
    #[serde(default)]
    empty: bool,
}

impl Storey {
    fn global_id(&self) -> String {
        guid(self.guid.as_ref().unwrap_or(&self.key))
    }
}

impl Model {
    fn all_storeys(&self) -> Vec<&Storey> {
        self.buildings.iter().flat_map(|b| &b.storeys).chain(&self.storeys).filter(|s| !s.empty).collect()
    }
}

fn guid(key: &str) -> String {
    format!("{key:0<22}")
}

#[derive(Default)]
struct Lines(Vec<String>);

impl Lines {
    fn add(&mut self, record: String) -> String {
        let id = format!("#{}", self.0.len() + 1);
        self.0.push(format!("{id}={record};"));
        id
    }

    fn aggregate(&mut self, tag: &str, parent: &str, children: &[String]) {
        if !children.is_empty() {
            let id = guid(&format!("{tag}r{}", self.0.len()));
            self.add(format!("IFCRELAGGREGATES('{id}',$,$,$,{parent},({}))", children.join(",")));
        }
    }

    fn storey(&mut self, s: &Storey) -> String {
        let id = self.add(format!("IFCBUILDINGSTOREY('{}',$,'{}',$,$,$,$,$,.ELEMENT.,{})", s.global_id(), s.name, s.elevation));
        if s.empty {
            return id;
        }
        let wall = self.add(format!("IFCWALL('{}',$,'W',$,$,$,$,$,$)", guid(&format!("w{}", s.key))));
        self.add(format!("IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,({wall}),{id})", guid(&format!("c{}", s.key))));
        id
    }
}

fn render(model: &Model, tag: &str, schema: &str) -> String {
    let mut lines = Lines::default();
    let length = lines.add(format!("IFCSIUNIT(*,.LENGTHUNIT.,{},.METRE.)", model.unit));
    let units = lines.add(format!("IFCUNITASSIGNMENT(({length}))"));
    let project = lines.add(format!("IFCPROJECT('{}',$,'P',$,$,$,$,$,{units})", guid(&format!("{tag}p"))));
    let site = lines.add(format!("IFCSITE('{}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$)", guid(&format!("{tag}s"))));
    lines.aggregate(tag, &project, std::slice::from_ref(&site));
    let mut buildings = Vec::new();
    for b in &model.buildings {
        let id = guid(b.guid.as_ref().unwrap_or(&b.key));
        let building = lines.add(match &b.ty {
            Some(ty) => format!("{ty}('{id}',$,'{}',$,$,$,$,$,.ELEMENT.,$)", b.name),
            None => format!("IFCBUILDING('{id}',$,'{}',$,$,$,$,$,.ELEMENT.,$,$,$)", b.name),
        });
        let storeys: Vec<String> = b.storeys.iter().map(|s| lines.storey(s)).collect();
        lines.aggregate(tag, &building, &storeys);
        buildings.push(building);
    }
    lines.aggregate(tag, &site, &buildings);
    for s in &model.storeys {
        lines.storey(s);
    }
    ifc_lite_testkit::step_file(schema, &lines.0)
}

/// The record of the storey each wall is in, by the wall's GlobalId, and how many storeys and buildings are written.
fn storey_of_walls(out: &str) -> (HashMap<String, u32>, usize, usize) {
    let (mut guids, mut containments, mut storeys, mut buildings) = (HashMap::new(), Vec::new(), 0, 0);
    let mut scanner = EntityScanner::new(out);
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        let record = StepRecord::parse(&out.as_bytes()[start..end]).expect("a readable record");
        if let Some(guid) = record.string_at(0) {
            guids.insert(id, guid.into_owned());
        }
        storeys += usize::from(keyword == "IFCBUILDINGSTOREY");
        buildings += usize::from(keyword == "IFCBUILDING" || keyword == "IFCBRIDGE");
        if keyword == "IFCRELCONTAINEDINSPATIALSTRUCTURE" {
            let walls: Vec<u32> = StepListItems::of_list(record.attr(4).unwrap()).unwrap().filter_map(parse_ref).collect();
            containments.push((walls, record.ref_at(5).unwrap()));
        }
    }
    let homes = containments.iter().flat_map(|(walls, storey)| walls.iter().map(|wall| (guids[wall].clone(), *storey)));
    (homes.collect(), storeys, buildings)
}

#[test]
fn merged_storey_match_parity_vectors() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/merged_storey_match_vectors.json")).unwrap();
    assert!(!fixture.cases.is_empty());
    let mut failures = Vec::new();
    for case in &fixture.cases {
        let schema = case.schema.as_deref().unwrap_or("IFC4");
        let texts: Vec<String> = case.models.iter().enumerate().map(|(i, m)| render(m, &format!("m{i}"), schema)).collect();
        let models: Vec<MergedModel> =
            texts.iter().enumerate().map(|(i, t)| MergedModel { content: t.as_bytes(), id: format!("m{i}"), included: None }).collect();
        let opts = MergedOptions {
            merge_buildings: match case.options.merge_buildings.as_deref() {
                None => ContainerMergeStrategy::default(),
                Some("single") => ContainerMergeStrategy::Single,
                Some("by-name") => ContainerMergeStrategy::ByName,
                Some(other) => panic!("{}: mergeBuildings {other:?}", case.name),
            },
            merge_storeys: match case.options.merge_storeys.as_deref() {
                None => StoreyMergeStrategy::default(),
                Some("by-name") => StoreyMergeStrategy::ByName,
                Some("by-elevation") => StoreyMergeStrategy::ByElevation,
                Some(other) => panic!("{}: mergeStoreys {other:?}", case.name),
            },
            drop_empty_containers: case.options.drop_empty_containers,
            schema: Some(schema.to_string()),
            ..MergedOptions::default()
        };
        let (out, stats) = export_merged_models(&models, &opts);
        let (homes, storeys, buildings) = storey_of_walls(&out);
        if case.buildings.is_some_and(|expected| expected != buildings) {
            failures.push(format!("{}: {buildings} buildings written, not {:?}", case.name, case.buildings));
        }
        let (first, later) = (case.models[0].all_storeys(), case.models[1].all_storeys());
        let home_of = |s: &Storey| homes[&guid(&format!("w{}", s.key))];
        assert_eq!(case.matches.len(), later.len(), "{}: every later storey has an expectation", case.name);
        for s in &later {
            let end = first.iter().find(|f| home_of(f) == home_of(s)).map(|f| &f.key);
            if end != case.matches[&s.key].as_ref() {
                failures.push(format!("{}: {} is {end:?}, not {:?}", case.name, s.key, case.matches[&s.key]));
            }
        }
        // Each first-model storey and each unmatched later one is a storey of its own.
        let apart = later.iter().filter(|s| case.matches[&s.key].is_none());
        let own: Vec<u32> = first.iter().chain(apart).map(|s| home_of(s)).collect();
        if storeys != own.len() || own.iter().collect::<HashSet<_>>().len() != own.len() {
            failures.push(format!("{}: {storeys} storeys written, walls of their own in {own:?}", case.name));
        }
        let expected = (!case.moved.is_empty()).then(|| format!(
            "{} storey(s) were merged into a storey of the first model at another height, and their elements are now listed there: {}.",
            case.moved.len(),
            case.moved.join("; ")
        ));
        let warnings: Vec<&String> = stats.warnings.iter().filter(|w| w.contains("at another height")).collect();
        if warnings != expected.iter().collect::<Vec<_>>() {
            failures.push(format!("{}: warns {warnings:?}, not {expected:?}", case.name));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
