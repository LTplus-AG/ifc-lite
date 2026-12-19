// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::Deserialize;

use super::super::{area, charge, Bounds, Point, Ring, MAX_RING};
use super::{Element, HashMap};

#[derive(Clone, Copy, PartialEq, Deserialize)]
pub(super) struct Node {
    pub lat: f64,
    pub lon: f64,
}

fn canonical_lon(lon: f64) -> f64 {
    if lon == -180.0 {
        180.0
    } else if lon == 0.0 {
        0.0
    } else {
        lon
    }
}

fn valid_node(node: Node) -> Option<Node> {
    if !node.lat.is_finite()
        || node.lat.abs() > 90.0
        || !node.lon.is_finite()
        || node.lon.abs() > 180.0
    {
        return None;
    }
    Some(Node {
        lat: if node.lat == 0.0 { 0.0 } else { node.lat },
        lon: canonical_lon(node.lon),
    })
}

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct PathQuality {
    pub valid: bool,
    pub closed: bool,
    pub len: usize,
}

pub(super) fn path_quality(path: &[Option<Node>]) -> PathQuality {
    if !(2..=MAX_RING + 1).contains(&path.len()) {
        return PathQuality::default();
    }
    let mut first = None;
    let mut prev = None;
    let mut len = 0usize;
    for &slot in path {
        let Some(node) = slot.and_then(valid_node) else {
            return PathQuality::default();
        };
        if first.is_none() {
            first = Some(node);
        }
        if prev != Some(node) {
            prev = Some(node);
            len += 1;
        }
    }
    if len < 2 {
        return PathQuality::default();
    }
    let closed = len >= 4 && first == prev;
    PathQuality {
        valid: true,
        closed,
        len,
    }
}

fn raw_path(nodes: &[Option<Node>]) -> Option<Vec<Node>> {
    if !(2..=MAX_RING + 1).contains(&nodes.len()) {
        return None;
    }
    let mut path: Vec<Node> = nodes
        .iter()
        .map(|n| valid_node((*n)?))
        .collect::<Option<_>>()?;
    path.dedup();
    (path.len() >= 2).then_some(path)
}

pub(super) struct Projection {
    pub lat: f64,
    pub lon: f64,
    pub metres_per_degree: f64,
    pub east_scale: f64,
}

impl Projection {
    pub(super) fn ring(&self, nodes: &[Node], positive: bool) -> Option<Ring> {
        if !(4..=MAX_RING + 1).contains(&nodes.len()) || nodes.first() != nodes.last() {
            return None;
        }
        // Unwrap longitude continuously along the ring before selecting the
        // single copy nearest the site, so antimeridian edges stay compact.
        let mut turns: i64 = 0;
        let mut prev_lon = nodes[0].lon;
        let mut unwrapped = Vec::with_capacity(nodes.len());
        let mut min_u = nodes[0].lon;
        let mut max_u = nodes[0].lon;
        for &node in nodes {
            let diff = node.lon - prev_lon;
            if diff > 180.0 {
                turns -= 1;
            } else if diff < -180.0 {
                turns += 1;
            }
            prev_lon = node.lon;
            let u = node.lon + (turns as f64) * 360.0;
            min_u = min_u.min(u);
            max_u = max_u.max(u);
            unwrapped.push((node.lat, u));
        }
        if turns != 0 {
            return None;
        }
        let mid_u = 0.5 * (min_u + max_u);
        let shift = ((self.lon - mid_u) / 360.0).round() * 360.0;
        let mut ring: Ring = unwrapped
            .into_iter()
            .map(|(lat, u)| {
                [
                    ((u + shift) - self.lon) * self.east_scale,
                    (lat - self.lat) * self.metres_per_degree,
                ]
            })
            .collect();
        ring.dedup();
        closed(ring, positive)
    }

    pub(super) fn way_ring(&self, nodes: &[Option<Node>], positive: bool) -> Option<Ring> {
        self.ring(&raw_path(nodes)?, positive)
    }
}

pub(super) fn align_hole_to_outer(outer: &Ring, hole: &Ring, east_scale: f64) -> Option<Ring> {
    if east_scale <= 0.0 {
        return None;
    }
    let mid_x = |r: &[Point]| {
        let bounds = Bounds::of(r);
        0.5 * (bounds.min[0] + bounds.max[0])
    };
    let turn = 360.0 * east_scale;
    let shift_x = ((mid_x(outer) - mid_x(hole)) / turn).round() * turn;
    if shift_x == 0.0 {
        return None;
    }
    Some(hole.iter().map(|&[x, y]| [x + shift_x, y]).collect())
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

pub(super) fn member_paths(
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
            let path = raw_path(&member.geometry)
                .or_else(|| raw_path(&ways.get(&member.id)?.geometry))?;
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
            if let Some(i) = junctions
                .iter()
                .position(|&at| Some(&path[at]) == path.last())
            {
                let at = junctions[i];
                let ring = projection
                    .ring(&path[at..], !inner)
                    .ok_or_else(|| format!("Incomplete {kind} ring"))?;
                rings.push((ring, ids.split_off(i + 1)));
                path.truncate(at + 1);
                junctions.truncate(i);
            }
        }
        // Inline segments may deliberately split a complete way. Stitch first,
        // then recover an isolated incomplete member from its standalone ring.
        let ring = projection.ring(&path, !inner).or_else(|| {
            let [only] = ids.as_slice() else { return None };
            projection.way_ring(&ways.get(only)?.geometry, !inner)
        });
        let ring = ring.ok_or_else(|| format!("Incomplete {kind} ring"))?;
        rings.push((ring, ids));
    }
    Ok(rings)
}
