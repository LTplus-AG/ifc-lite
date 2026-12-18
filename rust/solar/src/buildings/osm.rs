// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::heights::{height, minimum};
use super::{
    area, charge, encloses, Input, Point, Polygon, Ring, MAX_ELEMENTS, MAX_POINTS, MAX_RING,
};
use serde::Deserialize;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

#[path = "groups.rs"]
mod groups;
#[path = "volumes.rs"]
mod volumes;

pub(super) type Tags = HashMap<String, String>;

#[derive(Deserialize)]
pub(super) struct Response {
    elements: Vec<Element>,
}

#[derive(Deserialize)]
struct Element {
    #[serde(skip)]
    group: Option<u64>,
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
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "ref")]
    id: u64,
    #[serde(default)]
    role: String,
    #[serde(default)]
    geometry: Vec<Option<Node>>,
}

#[derive(Clone, Copy, Deserialize)]
struct Node {
    lat: f64,
    lon: f64,
}

fn path_quality(path: &[Option<Node>]) -> (bool, usize) {
    let closed = path.len() >= 4 && matches!(
        (path.first(), path.last()),
        (Some(Some(a)), Some(Some(b))) if a.lat == b.lat && a.lon == b.lon
    );
    (closed, path.len())
}

pub(super) struct Building<'a> {
    group: Option<u64>,
    pub key: String,
    pub override_height: Option<f64>,
    pub tags: Cow<'a, Tags>,
    pub excluded: bool,
    pub polygons: Vec<Polygon>,
}

struct Projection {
    lat: f64,
    lon: f64,
    metres_per_degree: f64,
    east_scale: f64,
}

impl Projection {
    fn project(&self, node: Node) -> Option<Point> {
        if !node.lat.is_finite()
            || node.lat.abs() > 90.0
            || !node.lon.is_finite()
            || node.lon.abs() > 180.0
        {
            return None;
        }
        let longitude_delta = (node.lon - self.lon + 180.0).rem_euclid(360.0) - 180.0;
        Some([
            longitude_delta * self.east_scale,
            (node.lat - self.lat) * self.metres_per_degree,
        ])
    }

    fn path(&self, nodes: &[Option<Node>]) -> Option<Ring> {
        if !(2..=MAX_RING + 1).contains(&nodes.len()) {
            return None;
        }
        let mut ring: Ring = nodes
            .iter()
            .map(|n| self.project((*n)?))
            .collect::<Option<_>>()?;
        ring.dedup();
        (ring.len() >= 2).then_some(ring)
    }
}

fn closed(mut ring: Ring, positive: bool) -> Option<Ring> {
    if ring.len() < 4 || ring.len() > MAX_RING + 1 || ring.first() != ring.last() {
        return None;
    }
    ring.pop();
    let signed_area = area(&ring);
    if signed_area.abs() < 1.0e-6 {
        return None;
    }
    if (signed_area > 0.0) != positive {
        ring.reverse();
    }
    Some(ring)
}

fn positive_tag(tags: &Tags, key: &str) -> bool {
    tags.get(key)
        .is_some_and(|v| !matches!(v.as_str(), "" | "no"))
}

fn is_building(tags: &Tags) -> bool {
    positive_tag(tags, "building") || positive_tag(tags, "building:part")
}

fn member_paths(
    relation: &Element,
    ways: &HashMap<u64, &Element>,
    projection: &Projection,
    inner: bool,
    remaining: &mut usize,
) -> Result<Vec<(Ring, Vec<u64>)>, String> {
    let matches_role = |role: &str| {
        if inner {
            role == "inner"
        } else {
            role.is_empty() || role == "outer"
        }
    };
    let kind = if inner { "courtyard" } else { "outer" };
    let mut paths: Vec<_> = relation
        .members
        .iter()
        .filter_map(|member| {
            if member.kind != "way" || !matches_role(&member.role) {
                return None;
            }
            let path = projection.path(&member.geometry)
                .or_else(|| projection.path(&ways.get(&member.id)?.geometry))?;
            Some((path, member.id))
        })
        .collect();
    if paths.len()
        != relation
            .members
            .iter()
            .filter(|m| (m.kind == "way" || m.kind == "relation") && matches_role(&m.role))
            .count()
    {
        return Err(format!("Missing {kind} geometry"));
    }
    let mut rings = Vec::new();
    while let Some((mut path, id)) = paths.pop() {
        let mut ids = vec![id];
        let mut junctions = Vec::new();
        while path.first() != path.last() {
            let end = path.last();
            let mut found = None;
            for (index, (candidate, _)) in paths.iter().enumerate() {
                charge(remaining, 1)?;
                // A closed ring touching this endpoint is a separate polygon.
                if candidate.first() != candidate.last()
                    && (candidate.first() == end || candidate.last() == end)
                {
                    found = Some(index);
                    break;
                }
            }
            let Some(index) = found else { break };
            let (mut next, id) = paths.swap_remove(index);
            if next.first() != end {
                next.reverse();
            }
            junctions.push(path.len() - 1);
            charge(remaining, next.len())?;
            path.extend(next.into_iter().skip(1));
            ids.push(id);
            // A return to an earlier join closes a touching ring. Remove
            // that cycle with its own way IDs and resume at the shared point.
            charge(remaining, junctions.len())?;
            if let Some(i) = junctions.iter().position(|&at| Some(&path[at]) == path.last()) {
                let at = junctions[i];
                let ring = closed(path[at..].to_vec(), !inner)
                    .ok_or_else(|| format!("Incomplete {kind} ring"))?;
                rings.push((ring, ids.split_off(i + 1)));
                path.truncate(at + 1);
                junctions.truncate(i);
            }
        }
        // Inline segments may deliberately split a complete way. Stitch first,
        // then recover an isolated incomplete member from its standalone ring.
        let ring = closed(path, !inner).or_else(|| {
            let [only] = ids.as_slice() else { return None };
            closed(projection.path(&ways.get(only)?.geometry)?, !inner)
        });
        let ring = ring.ok_or_else(|| format!("Incomplete {kind} ring"))?;
        rings.push((ring, ids));
    }
    Ok(rings)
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
        let outers = member_paths(e, &ways, &projection, false, remaining)?;
        if outers.is_empty() {
            return Err("Missing outer geometry".into());
        }
        let (mut polygons, member_ids): (Vec<_>, Vec<Vec<u64>>) = outers
            .into_iter()
            .map(|(outer, ids)| {
                (
                    Polygon {
                        excluded: false, outline: false,
                        outer,
                        holes: Vec::new(),
                    },
                    ids,
                )
            })
            .unzip();
        let (mut relation_tags, dimensions, separate) = groups::dimensioned_tags(&e.tags, &member_ids, &ways);
        // Only segments of the same stitched ring share a partial roof mapping.
        if member_ids.len() == 1 && member_ids[0].len() > 1 {
            let sources = member_ids[0].iter().filter_map(|id| ways.get(id))
                .map(|way| &way.tags).filter(|t| t.keys().any(|k| k.starts_with("roof:")));
            groups::inherit_roof(relation_tags.to_mut(), sources, remaining)?;
        }
        let tags = relation_tags.as_ref();
        // An inner way can define a courtyard and carry its own building tags.
        for (hole, _) in member_paths(e, &ways, &projection, true, remaining)? {
            let mut owner = None;
            let mut smallest = f64::INFINITY;
            for (index, polygon) in polygons.iter().enumerate() {
                charge(remaining, polygon.outer.len().saturating_mul(hole.len()))?;
                if encloses(&polygon.outer, &hole, remaining)? {
                    let size = area(&polygon.outer);
                    if size < smallest {
                        smallest = size;
                        owner = Some(index);
                    }
                }
            }
            let index = owner.ok_or("Courtyard outside building geometry")?;
            polygons[index].holes.push(hole);
        }
        // Carry each courtyard with its ring when elevations or roofs differ.
        let relation_key = format!("relation/{}", e.id);
        let excluded = input.excluded.contains(&relation_key);
        let relation_override = input.overrides.get(&relation_key).copied();
        let per_ring_roof = polygons.len() > 1 && !tags.contains_key("roof:shape");
        let mut shared = Vec::new();
        for ((mut polygon, ids), ring) in polygons.into_iter().zip(member_ids).zip(dimensions) {
            // Identify duplicate volumes before editing either height.
            let covered = |id: &u64| ways.get(id).is_none_or(|w| {
                volumes::covered(tags, &w.tags, polygon.holes.is_empty())
            });
            let overridden = ids.iter().copied().find(|id| {
                input.overrides.contains_key(&format!("way/{id}")) && covered(id)
            });
            let roof = ids.iter().copied().find(|id| {
                per_ring_roof && ways.get(id).is_some_and(|w| {
                    w.tags.contains_key("roof:shape") && volumes::shares_span(tags, &w.tags)
                })
            });
            let independent_part = !positive_tag(tags, "building:part") && ids.iter().any(|id| {
                ways.get(id).is_some_and(|w| positive_tag(&w.tags, "building:part"))
            });
            let edit_outer = relation_override.is_none() && overridden.is_some();
            // A closed building way fills the courtyard and needs its own mesh.
            let independent_solid = !polygon.holes.is_empty() && ids.len() == 1
                && ways.get(&ids[0]).is_some_and(|w| is_building(&w.tags) && !covered(&ids[0]));
            if !independent_solid && !independent_part && (roof.is_some() || separate || edit_outer) {
                let owner = overridden.or(roof).or_else(|| ids.iter().copied().find(|id| {
                    ways.get(id).is_some_and(|way| {
                        volumes::shares_span(&e.tags, &way.tags)
                            && ["height", "building:levels", "min_height", "building:min_level"]
                            .iter().any(|key| way.tags.contains_key(*key))
                    })
                }));
                if let Some(id) = owner {
                    let hidden = ids.iter().any(|id| input.excluded.contains(&format!("way/{id}")));

                    let key = format!("way/{id}");
                    let empty = Tags::new();
                    let way = ways.get(&id).map_or(&empty, |w| &w.tags);
                    let mut split = groups::split_tags(way, tags, remaining)?;
                    if ids.len() > 1 {
                        let sources = ids.iter().filter_map(|id| ways.get(id))
                            .map(|w| &w.tags).filter(|t| t.keys().any(|k| k.starts_with("roof:")));
                        groups::inherit_roof(&mut split, sources, remaining)?;
                    }
                    consumed.extend(ids);
                    ring.inherit(&mut split);
                    buildings.push(Building {
                        group: e.group,
                        override_height: relation_override.or_else(|| input.overrides.get(&key).copied()),
                        excluded: excluded || hidden,
                        key,
                        tags: Cow::Owned(split),
                        polygons: vec![polygon],
                    });
                    continue;
                }
            }
            let redundant = ids.into_iter().filter(covered);
            for id in redundant {
                polygon.excluded |= input.excluded.contains(&format!("way/{id}"));
                consumed.insert(id);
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
    }

    seen.clear();
    for e in elements.iter().filter(|e| e.kind == "way") {
        if consumed.contains(&e.id) || !is_building(&e.tags) || !seen.insert(e.id) {
            continue;
        }
        let path = projection
            .path(&e.geometry)
            .ok_or_else(|| format!("Missing or invalid geometry for building way/{}", e.id))?;
        let outer = closed(path, true)
            .ok_or_else(|| format!("Invalid or unclosed building way/{}", e.id))?;
        buildings.push(Building {
            group: e.group,
            override_height: input.overrides.get(&format!("way/{}", e.id)).copied(),
            key: format!("way/{}", e.id),
            excluded: input.excluded.contains(&format!("way/{}", e.id)),
            tags: Cow::Borrowed(&e.tags),
            polygons: vec![Polygon {
                excluded: false, outline: false,
                outer,
                holes: Vec::new(),
            }],
        });
    }
    // Filter before computing coverage so distant members cannot mask local roofs.
    buildings.retain_mut(|building| {
        building
            .polygons
            .retain(|p| super::inside_radius(p, input.radius));
        // Underground-only features neither cast shadows nor replace above-ground outlines.
        !building.polygons.is_empty()
            && height(&building.tags, building.override_height).0 > 0.
    });
    volumes::mark_outlines(&mut buildings, input, remaining)?;
    Ok(buildings)
}
