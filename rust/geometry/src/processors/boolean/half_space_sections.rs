// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Nested sections need a shared cap, but distant sections must not
//! enlarge one another's weld grid. Work in the cutting plane.
use super::super::halfspace_cap::{contact_section, spacing_for_bounds, Section};
use super::Cut;
use crate::csg::Plane;
use crate::math::geom2d::segments_intersect;
use crate::math::v2::{point_in_polygon, P2};
use crate::{UnionFind, Vector3};
use rustc_hash::FxHashMap;

struct Footprint {
    low: P2,
    high: P2,
    rings: Vec<Vec<P2>>,
}

fn footprint(section: Option<&Section>, plane: &Plane, axes: &[Vector3<f64>; 2]) -> Footprint {
    let mut low = [f64::INFINITY; 2];
    let mut high = [f64::NEG_INFINITY; 2];
    let mut rings = Vec::new();
    for ring in section.into_iter().flat_map(Section::rings) {
        let mut projected = Vec::with_capacity(ring.len());
        for p in ring {
            let point = p - plane.point;
            let xy = [point.dot(&axes[0]), point.dot(&axes[1])];
            for i in 0..2 {
                low[i] = low[i].min(xy[i]);
                high[i] = high[i].max(xy[i]);
            }
            projected.push(xy);
        }
        rings.push(projected);
    }
    Footprint { low, high, rings }
}

fn edges(ring: &[P2]) -> impl Iterator<Item = (P2, P2)> + '_ {
    ring.iter()
        .copied()
        .zip(ring.iter().copied().cycle().skip(1))
}

// For disjoint boundaries a single point decides containment. Crossing
// boundaries also need to be processed together even if both starts lie
// outside. The capper returns rings with at least three vertices.
fn interact(a: &[P2], b: &[P2]) -> bool {
    point_in_polygon(a[0], b)
        || point_in_polygon(b[0], a)
        || edges(a).any(|(p, q)| edges(b).any(|(r, s)| segments_intersect(p, q, r, s)))
}

// Use exactly the bounds that the whole clipped mesh would have had,
// including distant closed parts, but never put their vertices on this grid.
fn host_spacing(parts: &[Cut]) -> Option<f64> {
    let mut bounds = parts
        .iter()
        .filter(|p| !p.mesh.is_empty())
        .map(|p| p.mesh.bounds());
    let (mut low, mut high) = bounds.next()?;
    for (a, b) in bounds {
        for k in 0..3 {
            low[k] = low[k].min(a[k]);
            high[k] = high[k].max(b[k]);
        }
    }
    Some(spacing_for_bounds((low, high)))
}

#[path = "half_space_seams.rs"]
mod seams;

fn axes(plane: &Plane) -> [Vector3<f64>; 2] {
    let n = plane.normal;
    let seed = if n.x.abs() < n.y.abs() {
        Vector3::x()
    } else {
        Vector3::y()
    };
    let u = n.cross(&seed).normalize();
    [u, n.cross(&u)]
}

// A broken outer chain leaves a shaft looking like a standalone
// polygon to the even-odd fill. In a partial section an inward wall
// needs an enclosing ring. Keep independent outer rings and their holes.
pub(in super::super) fn omit_orphan_shafts(section: &mut Section, plane: &Plane) -> bool {
    if section.complete() || section.ring_ids().is_empty() {
        return false;
    }
    let shape = footprint(Some(section), plane, &axes(plane));
    let omit: Vec<_> = shape
        .rings
        .iter()
        .enumerate()
        .map(|(i, ring)| {
            let [x, y] = ring[0];
            let area: f64 = edges(ring)
                .map(|([a, b], [c, d])| (a - x) * (d - y) - (b - y) * (c - x))
                .sum();
            area < 0.
                && !shape
                    .rings
                    .iter()
                    .enumerate()
                    .any(|(j, other)| i != j && point_in_polygon(ring[0], other))
        })
        .collect();
    section.omit_rings(&omit);
    omit.contains(&true)
}

/// Sweep on the wider axis. Merge in input order, independently of
/// the sweep order, so the cap has deterministic vertex representatives.
pub(super) fn overlapping(mut parts: Vec<Cut>, plane: &Plane, eps: f64) -> Vec<Vec<Cut>> {
    if parts.len() <= 1 {
        return parts.into_iter().map(|part| vec![part]).collect();
    }
    let axes = axes(plane);
    let mut sets = UnionFind::new(parts.len());
    let mut boxes = Vec::with_capacity(parts.len());
    let mut fragments = Vec::new();
    for (i, part) in parts.iter_mut().enumerate() {
        let section = contact_section(&part.mesh, plane, eps, None);
        if let Some(fragment) = section
            .as_ref()
            .and_then(|s| seams::Fragment::new(i, &part.mesh, s))
        {
            fragments.push(fragment);
        }
        boxes.push(footprint(section.as_ref(), plane, &axes));
        part.section = Some(section);
    }
    seams::join(
        &mut parts,
        fragments,
        plane,
        eps,
        &mut sets,
        |i, section| {
            boxes[i] = footprint(Some(section), plane, &axes);
        },
    );
    let span = |i: usize| {
        let lo = boxes.iter().map(|b| b.low[i]).fold(f64::INFINITY, f64::min);
        let hi = boxes
            .iter()
            .map(|b| b.high[i])
            .fold(f64::NEG_INFINITY, f64::max);
        hi - lo
    };
    let x = usize::from(span(1) > span(0));
    let y = 1 - x;
    let mut order: Vec<_> = (0..parts.len())
        .filter(|&i| !boxes[i].rings.is_empty())
        .collect();
    order.sort_unstable_by(|&a, &b| boxes[a].low[x].total_cmp(&boxes[b].low[x]));
    for (k, &i) in order.iter().enumerate() {
        let a = &boxes[i];
        for &j in &order[k + 1..] {
            let b = &boxes[j];
            if b.low[x] > a.high[x] + eps {
                break;
            }
            if a.low[y] <= b.high[y] + eps
                && b.low[y] <= a.high[y] + eps
                && sets.find(i as u32) != sets.find(j as u32)
                && a.rings
                    .iter()
                    .any(|u| b.rings.iter().any(|v| interact(u, v)))
            {
                sets.union(i as u32, j as u32);
            }
        }
    }
    let mut groups = Vec::<Vec<Cut>>::new();
    let mut slots = FxHashMap::default();
    for (i, part) in parts.into_iter().enumerate() {
        let slot = slots.entry(sets.find(i as u32)).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[*slot].push(part);
    }
    groups
}
