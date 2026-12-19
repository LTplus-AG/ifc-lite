// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::Deserialize;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use super::heights::{height, minimum};
use super::{area, charge, encloses, Input, Polygon, MAX_ELEMENTS, MAX_POINTS};

#[path = "groups.rs"]
mod groups;
#[path = "paths.rs"]
mod paths;
#[path = "tags.rs"]
mod tags;
#[path = "volumes.rs"]
mod volumes;

use paths::{align_hole_to_outer, member_paths, Node, PathQuality, Projection};

pub(super) type Tags = HashMap<String, String>;

#[derive(Deserialize)]
pub(super) struct Response {
    elements: Vec<Element>,
}

#[derive(Deserialize)]
struct Element {
    #[serde(skip)]
    group: Option<u64>,
    #[serde(skip)]
    quality: PathQuality,
    #[serde(rename = "type")]
    kind: String,
    id: u64,
    #[serde(default)]
    tags: Tags,
    #[serde(default)]
    geometry: Vec<Option<Node>>,
    #[serde(default)]
    members: Vec<Member>,
}

#[derive(Deserialize)]
struct Member {
    #[serde(skip)]
    quality: PathQuality,
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "ref")]
    id: u64,
    #[serde(default)]
    role: String,
    #[serde(default)]
    geometry: Vec<Option<Node>>,
}

pub(super) struct Building<'a> {
    group: Option<u64>,
    pub key: String,
    pub override_height: Option<f64>,
    pub tags: Cow<'a, Tags>,
    pub excluded: bool,
    pub polygons: Vec<Polygon>,
}

fn positive_tag(tags: &Tags, key: &str) -> bool {
    tags.get(key)
        .is_some_and(|v| !matches!(v.as_str(), "" | "no"))
}

fn is_building(tags: &Tags) -> bool {
    positive_tag(tags, "building") || positive_tag(tags, "building:part")
}

fn is_closed_way(ways: &HashMap<u64, &Element>, id: &u64) -> bool {
    ways.get(id).is_some_and(|w| w.quality.closed)
}

fn attach_holes(
    relation: &Element,
    ways: &HashMap<u64, &Element>,
    projection: &Projection,
    polygons: &mut [Polygon],
    consumed: &mut HashSet<u64>,
    remaining: &mut usize,
) -> Result<(), String> {
    // An inner way can define a courtyard and carry its own building tags.
    for (hole, ids) in member_paths(relation, ways, projection, true, remaining)? {
        let mut owner = None;
        let mut smallest = f64::INFINITY;
        for (index, polygon) in polygons.iter().enumerate() {
            charge(remaining, polygon.outer.len().saturating_mul(hole.len()))?;
            let shifted = align_hole_to_outer(&polygon.outer, &hole, projection.east_scale);
            let candidate = shifted.as_deref().unwrap_or(&hole);
            if encloses(&polygon.outer, candidate, remaining)? {
                let size = area(&polygon.outer);
                if size < smallest {
                    smallest = size;
                    owner = Some((index, shifted));
                }
            }
        }
        let (index, shifted) = owner.ok_or("Courtyard outside building geometry")?;
        polygons[index].holes.push(shifted.unwrap_or(hole));
        for id in ids {
            if !is_closed_way(ways, &id) {
                consumed.insert(id);
            }
        }
    }
    Ok(())
}

fn collect_relation<'a>(
    e: &'a Element,
    ways: &HashMap<u64, &Element>,
    input: &'a Input,
    projection: &Projection,
    consumed: &mut HashSet<u64>,
    buildings: &mut Vec<Building<'a>>,
    remaining: &mut usize,
) -> Result<(), String> {
    let outers = member_paths(e, ways, projection, false, remaining)?;
    if outers.is_empty() {
        return Err("Missing outer geometry".into());
    }
    let (mut polygons, member_ids): (Vec<_>, Vec<Vec<u64>>) = outers
        .into_iter()
        .map(|(outer, ids)| {
            (
                Polygon {
                    excluded: false,
                    outline: false,
                    outer,
                    holes: Vec::new(),
                    roof: None,
                },
                ids,
            )
        })
        .unzip();
    let (mut relation_tags, dimensions, separate) =
        tags::dimensioned_tags(&e.tags, &member_ids, ways);
    // Only segments of the same stitched ring share a partial roof mapping.
    if member_ids.len() == 1 && member_ids[0].len() > 1 {
        let sources = member_ids[0]
            .iter()
            .filter_map(|id| ways.get(id))
            .map(|way| &way.tags)
            .filter(|t| t.keys().any(|k| k.starts_with("roof:")));
        tags::inherit_roof(relation_tags.to_mut(), sources, remaining)?;
    }
    let relation_tags_ref = relation_tags.as_ref();
    attach_holes(e, ways, projection, &mut polygons, consumed, remaining)?;

    // Carry each courtyard with its ring when elevations or roofs differ.
    let relation_key = format!("relation/{}", e.id);
    let excluded = input.excluded.contains(&relation_key);
    let relation_override = input.overrides.get(&relation_key).copied();
    let per_ring_roof = polygons.len() > 1 && !relation_tags_ref.contains_key("roof:shape");
    let mut shared = Vec::new();
    for ((mut polygon, ids), ring) in polygons.into_iter().zip(member_ids).zip(dimensions) {
        // Identify duplicate volumes before editing either height.
        let covered = |id: &u64| {
            ways.get(id)
                .is_none_or(|w| volumes::covered(relation_tags_ref, &w.tags, polygon.holes.is_empty()))
        };
        let overridden = ids.iter().copied().find(|id| {
            input.overrides.contains_key(&format!("way/{id}")) && covered(id)
        });
        let roof = ids.iter().copied().find(|id| {
            per_ring_roof
                && ways.get(id).is_some_and(|w| {
                    w.tags.contains_key("roof:shape") && volumes::shares_span(relation_tags_ref, &w.tags)
                })
        });
        let independent_part = !positive_tag(relation_tags_ref, "building:part")
            && ids.iter().any(|id| {
                ways.get(id)
                    .is_some_and(|w| positive_tag(&w.tags, "building:part"))
            });
        let edit_outer = relation_override.is_none() && overridden.is_some();
        // A closed building way fills the courtyard and needs its own mesh.
        let independent_solid = !polygon.holes.is_empty()
            && ids.len() == 1
            && ways
                .get(&ids[0])
                .is_some_and(|w| is_building(&w.tags) && !covered(&ids[0]));
        if !independent_solid && !independent_part && (roof.is_some() || separate || edit_outer) {
            let owner = overridden.or(roof).or_else(|| {
                ids.iter().copied().find(|id| {
                    ways.get(id).is_some_and(|way| {
                        volumes::shares_span(&e.tags, &way.tags)
                            && ["height", "building:levels", "min_height", "building:min_level"]
                                .iter()
                                .any(|key| way.tags.contains_key(*key))
                    })
                })
            });
            if let Some(id) = owner {
                let hidden = ids
                    .iter()
                    .any(|id| input.excluded.contains(&format!("way/{id}")));
                let key = format!("way/{id}");
                let empty = Tags::new();
                let way = ways.get(&id).map_or(&empty, |w| &w.tags);
                let mut split = tags::split_tags(way, relation_tags_ref, ring, remaining)?;
                if ids.len() > 1 {
                    let sources = ids
                        .iter()
                        .filter_map(|id| ways.get(id))
                        .map(|w| &w.tags)
                        .filter(|t| t.keys().any(|k| k.starts_with("roof:")));
                    tags::inherit_roof(&mut split, sources, remaining)?;
                }
                consumed.extend(ids);
                buildings.push(Building {
                    group: e.group,
                    override_height: relation_override
                        .or_else(|| input.overrides.get(&key).copied()),
                    excluded: excluded || hidden,
                    key,
                    tags: Cow::Owned(split),
                    polygons: vec![polygon],
                });
                continue;
            }
        }
        for id in ids {
            if covered(&id) {
                polygon.excluded |= input.excluded.contains(&format!("way/{id}"));
                consumed.insert(id);
            } else if !is_closed_way(ways, &id) {
                // Stitched open segments have no standalone closed geometry.
                consumed.insert(id);
            }
        }
        shared.push(polygon);
    }
    if !shared.is_empty() {
        buildings.push(Building {
            group: e.group,
            override_height: relation_override,
            key: relation_key,
            excluded,
            tags: relation_tags,
            polygons: shared,
        });
    }
    Ok(())
}

fn collect_standalone_ways<'a>(
    elements: &'a [Element],
    input: &'a Input,
    projection: &Projection,
    consumed: &HashSet<u64>,
    buildings: &mut Vec<Building<'a>>,
) -> Result<(), String> {
    let mut seen = HashSet::new();
    for e in elements.iter().filter(|e| e.kind == "way") {
        if consumed.contains(&e.id) || !is_building(&e.tags) || !seen.insert(e.id) {
            continue;
        }
        let outer = projection
            .way_ring(&e.geometry, true)
            .ok_or_else(|| format!("Invalid or unclosed building way/{}", e.id))?;
        buildings.push(Building {
            group: e.group,
            override_height: input.overrides.get(&format!("way/{}", e.id)).copied(),
            key: format!("way/{}", e.id),
            excluded: input.excluded.contains(&format!("way/{}", e.id)),
            tags: Cow::Borrowed(&e.tags),
            polygons: vec![Polygon {
                excluded: false,
                outline: false,
                outer,
                holes: Vec::new(),
                roof: None,
            }],
        });
    }
    Ok(())
}

pub(super) fn collect<'a>(
    input: &'a Input,
    remaining: &mut usize,
) -> Result<Vec<Building<'a>>, String> {
    let elements = &input.osm.elements;
    let metres_per_degree = 111_319.490_793_273_58;
    let projection = Projection {
        lat: input.latitude,
        lon: input.longitude,
        metres_per_degree,
        east_scale: metres_per_degree * input.latitude.to_radians().cos(),
    };
    let ways: HashMap<_, _> = elements
        .iter()
        .filter(|e| e.kind == "way")
        .map(|e| (e.id, e))
        .collect();
    let mut consumed = HashSet::new();
    let mut seen = HashSet::new();
    let mut buildings = Vec::new();
    for e in elements.iter().filter(|e| e.kind == "relation") {
        if !is_building(&e.tags) || !seen.insert(e.id) {
            continue;
        }
        collect_relation(
            e,
            &ways,
            input,
            &projection,
            &mut consumed,
            &mut buildings,
            remaining,
        )?;
    }
    collect_standalone_ways(elements, input, &projection, &consumed, &mut buildings)?;
    // Filter before computing coverage so distant members cannot mask local roofs.
    buildings.retain_mut(|building| {
        building
            .polygons
            .retain(|p| super::inside_radius(p, input.radius));
        // Underground-only features neither cast shadows nor replace above-ground outlines.
        !building.polygons.is_empty() && height(&building.tags, building.override_height).0 > 0.
    });
    volumes::mark_outlines(&mut buildings, input, remaining)?;
    Ok(buildings)
}
