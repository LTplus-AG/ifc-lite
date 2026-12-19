// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::borrow::Cow;

use super::{height, is_building, minimum, positive_tag, Element, HashMap, Response, Tags};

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
    pub(super) fn read(tags: &Tags) -> Self {
        let first = |keys: [&'static str; 2], elevation: f64| {
            keys.into_iter().find_map(|key| {
                super::super::heights::metres(tags, key)
                    .map(|value| Endpoint { key, value, elevation })
            })
        };
        Self {
            top: first(["height", "building:levels"], height(tags, None).0),
            base: first(["min_height", "building:min_level"], minimum(tags)),
        }
    }

    fn same_elevations(self, other: Self) -> bool {
        self.top == other.top
            && self.base.map(|e| e.elevation) == other.base.map(|e| e.elevation)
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
    pub(in crate::buildings) fn inherit_outer_tags(
        &mut self,
        remaining: &mut usize,
    ) -> Result<(), String> {
        let mut ways = HashMap::new();
        let mut relations = Vec::new();
        for element in &mut self.elements {
            if element.kind == "way" {
                ways.insert(element.id, (&element.tags, element.quality.closed));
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
            if !is_building(tags) {
                if !old_style(tags) {
                    continue;
                }
                let Some(source) = outers.clone().flatten().find(|t| is_building(t)) else {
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
            if stitched || !positive_tag(tags, "building:part") {
                inherit_roof(tags, outers.flatten(), remaining)?;
            }
        }
        Ok(())
    }
}

pub(super) fn inherit_roof<'a>(
    tags: &mut Tags,
    sources: impl Iterator<Item = &'a Tags>,
    remaining: &mut usize,
) -> Result<(), String> {
    let part = positive_tag(tags, "building:part");
    let mut sources = sources.filter(|t| !is_building(t) || positive_tag(t, "building:part") == part);
    let Some(first) = sources.next() else { return Ok(()) };
    let compatible = tags
        .get("roof:shape")
        .zip(first.get("roof:shape"))
        .is_none_or(|(a, b)| a == b);
    if compatible && sources.all(|t| same_roof(first, t)) {
        let has_rise = tags.contains_key("roof:height") || tags.contains_key("roof:levels");
        for key in ROOF {
            if has_rise && matches!(key, "roof:height" | "roof:levels") {
                continue;
            }
            if let Some(value) = first.get(key) {
                super::charge(remaining, value.len())?;
                tags.entry(key.into()).or_insert_with(|| value.clone());
            }
        }
    }
    Ok(())
}

pub(super) fn split_tags(
    way: &Tags,
    relation: &Tags,
    ring: Dimensions,
    remaining: &mut usize,
) -> Result<Tags, String> {
    let mut tags = Tags::new();
    for key in ROOF.into_iter().chain([
        "name",
        "building",
        "building:part",
        "min_height",
        "building:min_level",
    ]) {
        // A way can express the same dimension in levels instead of metres.
        let alternatives = match key {
            "min_height" | "building:min_level" => ["min_height", "building:min_level"],
            "roof:height" | "roof:levels" => ["roof:height", "roof:levels"],
            _ => [key, key],
        };
        let source = if alternatives.iter().any(|k| way.contains_key(*k)) {
            way
        } else {
            relation
        };
        if let Some(value) = source.get(key) {
            super::charge(remaining, value.len())?;
            tags.insert(key.into(), value.clone());
        }
    }
    let insert_endpoint = |tags: &mut Tags, endpoint: Endpoint, remaining: &mut usize| -> Result<(), String> {
        let raw = relation
            .get(endpoint.key)
            .filter(|_| super::super::heights::metres(relation, endpoint.key) == Some(endpoint.value))
            .or_else(|| {
                way.get(endpoint.key)
                    .filter(|_| super::super::heights::metres(way, endpoint.key) == Some(endpoint.value))
            });
        let value = raw.cloned().unwrap_or_else(|| endpoint.value.to_string());
        super::charge(remaining, value.len())?;
        tags.insert(endpoint.key.into(), value);
        Ok(())
    };
    // Use the resolved per-ring top so an explicit relation top wins over a
    // conflicting member tag while missing values stay inherited.
    if let Some(endpoint) = ring.top {
        insert_endpoint(&mut tags, endpoint, remaining)?;
    }
    // Fall back to the stitched ring's agreed base only when neither the way
    // nor the relation provided a readable base.
    if Dimensions::read(&tags).base.is_none() {
        if let Some(endpoint) = ring.base {
            insert_endpoint(&mut tags, endpoint, remaining)?;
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
    let part = positive_tag(tags, "building:part");
    let relation = Dimensions::read(tags);
    let dimensions: Vec<_> = rings
        .iter()
        .map(|ids| {
            let mapped = ids
                .iter()
                .filter_map(|id| ways.get(id))
                .map(|way| &way.tags)
                .filter(|t| !is_building(t) || positive_tag(t, "building:part") == part)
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
            if relation
                .top
                .zip(top)
                .is_some_and(|(a, b)| a.elevation != b.elevation)
            {
                return relation;
            }
            Dimensions {
                top: relation.top.or(top),
                base: relation.base.or_else(|| agreed(mapped.filter_map(|d| d.base))),
            }
        })
        .collect();
    let mut result = Cow::Borrowed(tags);
    let separate = dimensions
        .windows(2)
        .any(|pair| !pair[0].same_elevations(pair[1]));
    if let Some(first) = dimensions
        .first()
        .filter(|d| !separate && !d.same_elevations(relation))
    {
        first.inherit(result.to_mut());
    }
    (result, dimensions, separate)
}
