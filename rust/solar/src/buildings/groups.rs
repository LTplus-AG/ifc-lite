// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashSet;

use super::paths::{path_quality, PathQuality};
use super::tags::{inherit_roof, Dimensions};
use super::{Element, HashMap, Member, Response, Tags, MAX_ELEMENTS, MAX_POINTS};

fn is_group(element: &Element) -> bool {
    element.kind == "relation" && element.tags.get("type").is_some_and(|t| t == "building")
}

fn check_budgets(elements: &[Element]) -> Result<(), String> {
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
    Ok(())
}

fn merge_relation_members(
    relation_id: u64,
    incoming: &mut Vec<Member>,
    members: &mut HashMap<u64, Vec<Member>>,
    positions: &mut HashMap<(u64, String, u64, String), usize>,
) {
    // Union member lists independently of tag selection. Each record
    // can supply geometry for only a subset of the same relation.
    let list = members.entry(relation_id).or_default();
    for mut member in incoming.drain(..) {
        let key = (
            relation_id,
            member.kind.clone(),
            member.id,
            member.role.clone(),
        );
        let pos = *positions.entry(key).or_insert(list.len());
        member.quality = path_quality(&member.geometry);
        if !member.quality.valid {
            member.geometry.clear();
        }
        if pos == list.len() {
            list.push(member);
        } else if member.quality > list[pos].quality {
            list[pos].geometry = member.geometry;
            list[pos].quality = member.quality;
        }
    }
}

fn consolidate_elements(raw: Vec<Element>) -> Result<Vec<Element>, String> {
    check_budgets(&raw)?;
    let mut ways = HashMap::new();
    let mut relations = HashMap::new();
    let mut elements = Vec::new();
    let mut members = HashMap::<u64, Vec<Member>>::new();
    let mut positions = HashMap::new();

    for mut element in raw {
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
        element.quality = path_quality(&element.geometry);
        if !element.quality.valid {
            element.geometry.clear();
        }
        if element.kind == "relation" {
            merge_relation_members(element.id, &mut element.members, &mut members, &mut positions);
        }
        if slot < elements.len() {
            let quality = |e: &Element| {
                (
                    e.quality,
                    e.tags.get("type").is_some_and(|t| t == "multipolygon"),
                    super::is_building(&e.tags),
                    e.tags.len(),
                )
            };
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
    Ok(elements)
}

fn expand_group(
    group: Element,
    elements: &mut Vec<Element>,
    ways: &mut HashMap<u64, usize>,
    relations: &HashMap<u64, usize>,
    excluded: &mut HashSet<String>,
    overrides: &mut HashMap<String, f64>,
    remaining: &mut usize,
) -> Result<(), String> {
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
                group: None,
                quality: PathQuality::default(),
                kind: "way".into(),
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
        if member.quality > way.quality {
            way.geometry = member.geometry;
            way.quality = member.quality;
        }
        way.group = Some(group.id);
        apply_role(&mut way.tags, tag, &group.tags, remaining)?;
    }
    Ok(())
}

// type=building groups independent features. Overpass may supply the ways
// separately or embed their geometry directly on the relation members.
impl Response {
    pub(in crate::buildings) fn expand_groups(
        &mut self,
        excluded: &mut HashSet<String>,
        overrides: &mut HashMap<String, f64>,
        remaining: &mut usize,
    ) -> Result<(), String> {
        let consolidated = consolidate_elements(std::mem::take(&mut self.elements))?;
        // Resolve group stubs before removing groups from the member index.
        let (groups, mut elements): (Vec<_>, Vec<_>) =
            consolidated.into_iter().partition(is_group);
        let mut ways = HashMap::new();
        let mut relations = HashMap::new();
        for (index, element) in elements.iter().enumerate() {
            if element.kind == "way" {
                ways.insert(element.id, index);
            } else {
                relations.insert(element.id, index);
            }
        }
        for group in groups {
            expand_group(
                group,
                &mut elements,
                &mut ways,
                &relations,
                excluded,
                overrides,
                remaining,
            )?;
        }
        self.elements = elements;
        Ok(())
    }
}

fn apply_role(
    tags: &mut Tags,
    role: &str,
    group: &Tags,
    remaining: &mut usize,
) -> Result<(), String> {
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
