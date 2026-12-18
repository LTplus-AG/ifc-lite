// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::borrow::Cow;
use super::{path_quality, Element, HashMap, Response, Tags, MAX_ELEMENTS, MAX_POINTS};

fn is_group(element: &Element) -> bool {
    element.kind == "relation" && element.tags.get("type").is_some_and(|t| t == "building")
}

// type=building groups independent features. Overpass may supply the ways
// separately or embed their geometry directly on the relation members.
impl Response {
    pub(in crate::buildings) fn expand_groups(
        &mut self,
        excluded: &mut std::collections::HashSet<String>,
        overrides: &mut HashMap<String, f64>,
        remaining: &mut usize,
    ) -> Result<(), String> {
        let elements = &self.elements;
        if elements.len() > MAX_ELEMENTS {
            return Err("OSM element budget exceeded".into());
        }
        let mut records = 0;
        for element in elements {
            records += element.geometry.len() + element.members.len();
            for member in &element.members {
                records += member.geometry.len();
            }
            if records > MAX_POINTS {
                return Err("OSM geometry budget exceeded".into());
            }
        }
        let mut ways = HashMap::new();
        let mut relations = HashMap::new();
        let mut elements = Vec::new();
        let mut members = HashMap::<u64, Vec<super::Member>>::new();
        let mut positions = HashMap::new();

        for mut element in self.elements.drain(..) {
            // Resolve repeated Overpass records before assigning roles. Keep
            // a complete feature in preference to a reference-only stub.
            let index = match element.kind.as_str() {
                "relation" => &mut relations,
                "way" => &mut ways,
                _ => continue,
            };
            let slot = *index.entry(element.id).or_insert(elements.len());
            // An incomplete path cannot be projected. Discard it before
            // comparing closure and length, retaining the record's tags.
            if element.geometry.iter().any(Option::is_none) {
                element.geometry.clear();
            }
            // Union member lists independently of tag selection. Each record
            // can supply geometry for only a subset of the same relation.
            if element.kind == "relation" {
                let list = members.entry(element.id).or_default();
                for member in element.members.drain(..) {
                    let key = (element.id, member.kind.clone(), member.id, member.role.clone());
                    let pos = *positions.entry(key).or_insert(list.len());
                    let mut member = member;
                    if member.geometry.iter().any(Option::is_none) {
                        member.geometry.clear();
                    }
                    if pos == list.len() {
                        list.push(member);
                    } else if path_quality(&member.geometry) > path_quality(&list[pos].geometry) {
                        list[pos].geometry = member.geometry;
                    }
                }
            }
            if slot < elements.len() {
                let quality = |e: &Element| (
                    path_quality(&e.geometry),
                    e.tags.get("type").is_some_and(|t| t == "multipolygon"),
                    super::is_building(&e.tags),
                    e.tags.len(),
                );
                if quality(&element) > quality(&elements[slot]) {
                    std::mem::swap(&mut elements[slot], &mut element);
                }
                // Geometry and classification may arrive in separate records.
                // The preferred record wins only on conflicting tags.
                for (key, value) in element.tags {
                    elements[slot].tags.entry(key).or_insert(value);
                }
                continue;
            }

            elements.push(element);
        }
        for (id, list) in members {
            elements[relations[&id]].members = list;
        }
        // Resolve group stubs before removing groups from the member index.
        let (groups, mut elements): (Vec<_>, Vec<_>) = elements.into_iter().partition(is_group);
        ways.clear();
        relations.clear();
        for (index, element) in elements.iter().enumerate() {
            if element.kind == "way" {
                ways.insert(element.id, index);
            } else {
                relations.insert(element.id, index);
            }
        }
        for group in groups {
            if group.members.is_empty() {
                return Err("Missing building group members".into());
            }
            let key = format!("relation/{}", group.id);
            let hidden = excluded.contains(&key);
            let height = overrides.get(&key).copied();
            for member in group.members {
                let tag = match member.role.as_str() {
                    "outline" => "building",
                    "part" => "building:part",
                    _ => continue,
                };
                if !matches!(member.kind.as_str(), "way" | "relation") {
                    continue;
                }
                let key = format!("{}/{}", member.kind, member.id);
                if hidden {
                    excluded.insert(key.clone());
                }
                if let Some(height) = height {
                    // A member-specific height takes precedence over its group.
                    overrides.entry(key).or_insert(height);
                }
                if member.kind == "relation" {
                    let index = *relations
                        .get(&member.id)
                        .ok_or("Missing building group relation")?;
                    let relation = &mut elements[index];
                    if relation
                        .tags
                        .get("type")
                        .is_none_or(|t| t != "multipolygon")
                    {
                        return Err("Expected a building group multipolygon".into());
                    }
                    relation.group = Some(group.id);
                    apply_role(&mut relation.tags, tag, &group.tags, remaining)?;
                    continue;
                }
                let index = *ways.entry(member.id).or_insert_with(|| {
                    elements.push(Element {
                        group: None, kind: "way".into(),
                        id: member.id,
                        tags: Tags::new(),
                        geometry: Vec::new(),
                        members: Vec::new(),
                    });
                    elements.len() - 1
                });
                if elements.len() > MAX_ELEMENTS {
                    return Err("OSM element budget exceeded".into());
                }
                let way = &mut elements[index];
                if path_quality(&member.geometry) > path_quality(&way.geometry) {
                    way.geometry = member.geometry;
                }
                way.group = Some(group.id);
                apply_role(&mut way.tags, tag, &group.tags, remaining)?;
            }
        }
        self.elements = elements;
        Ok(())
    }
}

// Compare elevations in metres while retaining the original tag for
// inheritance, so a storey estimate never becomes a measured height.
#[derive(Clone, Copy, PartialEq)]
struct Endpoint {
    key: &'static str,
    value: f64,
    elevation: f64,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Dimensions {
    top: Option<Endpoint>,
    base: Option<Endpoint>,
}

impl Dimensions {
    fn read(tags: &Tags) -> Self {
        let first = |keys: [&'static str; 2], elevation: f64| {
            keys.into_iter().find_map(|key| {
                super::super::heights::metres(tags, key).map(|value| Endpoint { key, value, elevation })
            })
        };
        Self {
            top: first(["height", "building:levels"], super::height(tags, None).0),
            base: first(["min_height", "building:min_level"], super::minimum(tags)),
        }
    }

    pub(super) fn inherit(self, tags: &mut Tags) {
        // An equal explicit top still permits inheriting the base. A different
        // top can describe a separate storey, so keep its dimensions independent.
        if let Some(top) = Self::read(tags).top {
            if self.top.is_some_and(|other| other.elevation != top.elevation) {
                return;
            }
        } else if let Some(Endpoint { key, value, .. }) = self.top {
            tags.insert(key.into(), value.to_string());
        }
        if !tags.contains_key("min_height") && !tags.contains_key("building:min_level") {
            if let Some(Endpoint { key, value, .. }) = self.base {
                tags.insert(key.into(), value.to_string());
            }
        }
    }
}

fn apply_role(tags: &mut Tags, role: &str, group: &Tags, remaining: &mut usize) -> Result<(), String> {
    tags.entry(role.into()).or_insert_with(|| "yes".into());
    if role == "building" {
        if let Some(name) = group.get("name").filter(|_| !tags.contains_key("name")) {
            super::charge(remaining, name.len())?;
            tags.insert("name".into(), name.clone());
        }
        inherit_roof(tags, std::iter::once(group), remaining)?;
        Dimensions::read(group).inherit(tags);
    }
    Ok(())
}

const ROOF: [&str; 5] = [
    "roof:shape", "roof:direction", "roof:orientation", "roof:height", "roof:levels",
];

pub(super) fn same_roof(a: &Tags, b: &Tags) -> bool {
    ROOF[..3].iter().all(|key| a.get(*key) == b.get(*key))
        && super::super::heights::roof_height(a) == super::super::heights::roof_height(b)
}

// Metadata and dimensions describe the building. Other feature classifications
// (e.g. landuse) must not appropriate a building way on their boundary.
fn old_style(tags: &Tags) -> bool {
    tags.get("type").is_some_and(|t| t == "multipolygon")
        && tags.keys().all(|k| {
            matches!(
                k.as_str(),
                "type"
                    | "source"
                    | "name"
                    | "wikidata"
                    | "wikipedia"
                    | "ref"
                    | "note"
                    | "description"
                    | "attribution"
                    | "start_date"
                    | "height"
                    | "min_height"
            ) || (k.starts_with("building:") && k != "building:part")
                || ["name:", "source:", "addr:", "roof:"]
                .iter()
                .any(|prefix| k.starts_with(prefix))
        })
}

impl Response {
    pub(in crate::buildings) fn inherit_outer_tags(&mut self, remaining: &mut usize) -> Result<(), String> {
        let mut ways = HashMap::new();
        let mut relations = Vec::new();
        for element in &mut self.elements {
            if element.kind == "way" {
                ways.insert(element.id, (&element.tags, path_quality(&element.geometry).0));
            } else if element.kind == "relation" {
                relations.push(element);
            }
        }
        for relation in relations {
            let outers = relation
                .members
                .iter()
                .filter(|m| m.kind == "way" && matches!(m.role.as_str(), "" | "outer"))
                .map(|m| ways.get(&m.id).copied());
            // A closed part can carry its own distinct roof. Open segments
            // have no standalone mesh, so their common roof belongs here.
            let stitched = outers.clone().all(|way| matches!(way, Some((_, false))));
            let outers = outers.map(|way| way.map(|(tags, _)| tags));
            let tags = &mut relation.tags;
            if !super::is_building(tags) {
                if !old_style(tags) {
                    continue;
                }
                let Some(source) = outers.clone().flatten().find(|t| super::is_building(t)) else {
                    continue;
                };
                // Classify before stitching, so incomplete building rings fail explicitly.
                for key in ["building", "building:part", "name"] {
                    if let Some(value) = source.get(key) {
                        super::charge(remaining, value.len())?;
                        tags.entry(key.into()).or_insert_with(|| value.clone());
                    }
                }
            }
            if stitched || !super::positive_tag(tags, "building:part") {
                inherit_roof(tags, outers.flatten(), remaining)?;
            }
        }
        Ok(())
    }
}

pub(super) fn inherit_roof<'a>(
    tags: &mut Tags, sources: impl Iterator<Item = &'a Tags>, remaining: &mut usize,
) -> Result<(), String> {
    let part = super::positive_tag(tags, "building:part");
    let mut sources = sources.filter(|t| {
        !super::is_building(t) || super::positive_tag(t, "building:part") == part
    });
    let Some(first) = sources.next() else { return Ok(()) };
    let compatible = tags.get("roof:shape").zip(first.get("roof:shape")).is_none_or(|(a,b)| a == b);
    if compatible && sources.all(|t| same_roof(first, t)) {
        let has_rise = tags.contains_key("roof:height") || tags.contains_key("roof:levels");
        for key in ROOF {
            if has_rise && matches!(key, "roof:height" | "roof:levels") { continue; }
            if let Some(value) = first.get(key) {
                super::charge(remaining, value.len())?;
                tags.entry(key.into()).or_insert_with(|| value.clone());
            }
        }
    }
    Ok(())
}

pub(super) fn split_tags(way: &Tags, relation: &Tags, remaining: &mut usize) -> Result<Tags, String> {
    let mut tags = Tags::new();
    for key in ROOF.into_iter().chain([
        "name", "building", "building:part", "height", "building:levels",
        "min_height", "building:min_level",
    ]) {
        // A way can express the same dimension in levels instead of metres.
        let alternatives = match key {
            "height" | "building:levels" => ["height", "building:levels"],
            "min_height" | "building:min_level" => ["min_height", "building:min_level"],
            "roof:height" | "roof:levels" => ["roof:height", "roof:levels"],
            _ => [key, key],
        };
        let source = if alternatives.iter().any(|k| way.contains_key(*k)) { way } else { relation };
        if let Some(value) = source.get(key) {
            super::charge(remaining, value.len())?;
            tags.insert(key.into(), value.clone());
        }
    }
    Ok(tags)
}

// A missing dimension on a segment is harmless if another segment of the
// same ring supplies it. An entire unmapped ring must keep its estimate.
pub(super) fn dimensioned_tags<'a>(
    tags: &'a Tags,
    rings: &[Vec<u64>],
    ways: &HashMap<u64, &Element>,
) -> (Cow<'a, Tags>, Vec<Dimensions>, bool) {
    let part = super::positive_tag(tags, "building:part");
    let relation = Dimensions::read(tags);
    let dimensions: Vec<_> = rings.iter().map(|ids| {
        let mapped = ids.iter().filter_map(|id| ways.get(id)).map(|way| &way.tags)
            .filter(|t| !super::is_building(t) || super::positive_tag(t, "building:part") == part)
            .map(Dimensions::read);
        // Each endpoint must agree only with segments specifying that endpoint.
        fn agreed(mut values: impl Iterator<Item = Endpoint>) -> Option<Endpoint> {
            let mut chosen = values.next()?;
            for next in values {
                if next.elevation != chosen.elevation {
                    return None;
                }
                if matches!(next.key, "height" | "min_height") {
                    chosen = next;
                }
            }
            Some(chosen)
        }
        let top = agreed(mapped.clone().filter_map(|d| d.top));
        if relation.top.zip(top).is_some_and(|(a, b)| a.elevation != b.elevation) {
            return relation;
        }
        Dimensions {
            top: relation.top.or(top),
            base: relation.base.or_else(|| agreed(mapped.filter_map(|d| d.base))),
        }
    }).collect();
    let mut result = Cow::Borrowed(tags);
    let separate = dimensions.windows(2).any(|pair| pair[0] != pair[1]);
    if let Some(first) = dimensions.first().filter(|d| !separate && **d != relation) {
        first.inherit(result.to_mut());
    }
    (result, dimensions, separate)
}
