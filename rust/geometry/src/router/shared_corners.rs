// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The second try at an element whose faces meet only to within rounding (#14824).
//!
//! An element is produced with every face's own corners first. If it is left open by
//! gaps of a rounding step, it is produced again with shared corners, and the second
//! result is taken only if it has fewer open edges and is the same shape. This is
//! decided on the finished element: a cut in between may be open and close again when
//! it is scaled or placed.

use super::voids::point_mesh_distance_exceeds;
use super::GeometryRouter;
use crate::{Mesh, Point3};
use rustc_hash::{FxHashMap, FxHashSet};

/// Corners closer than this may be one corner (1 um), or four `f32` steps where the
/// coordinates are so large that a step is longer.
const ROUNDING: f64 = 1e-6;
const ROUNDING_REL: f64 = 1.0 / 4_194_304.0;

/// How far the second result may differ from the first: corners 0.1 mm, and a volume
/// of 100 cm3 or 0.01 %, whichever is less.
const MAX_MOVE: f64 = 1e-4;
const MAX_VOLUME: f64 = 1e-4;
const MAX_VOLUME_REL: f64 = 1e-4;

/// Corner and triangle pairs that may be compared, as for the shard sweep.
const MAX_PAIRS: usize = 2_000_000;

impl GeometryRouter {
    /// An empty router that meshes as this one does, but with shared corners. `None`
    /// where a second try could differ in more than that: it cannot copy a registered
    /// processor, and work under a resource limit is not to be done twice.
    #[cold]
    #[inline(never)]
    pub fn sharing_corners(&self) -> Option<Self> {
        if self.share_corners || self.processors.has_custom() || crate::resource::ambient_scope_active() {
            return None;
        }
        let mut router = Self::from_config(self.config.clone());
        router.share_corners = true;
        router.length_unit_refused = self.length_unit_refused;
        router.reference_openings = self.reference_openings;
        router.material_layer_index = self.material_layer_index.clone();
        router.output_instancing_plan = self.output_instancing_plan.clone();
        router.indexed_colour_split_ids = self.indexed_colour_split_ids.clone();
        Some(router)
    }

    /// Whether this router is one of [`Self::sharing_corners`].
    pub fn shares_corners(&self) -> bool {
        self.share_corners
    }
}

/// One mesh of a finished element.
#[derive(Clone, Copy)]
pub struct ElementPart<'a> {
    pub positions: &'a [f32],
    pub indices: &'a [u32],
    pub origin: [f64; 3],
}

impl ElementPart<'_> {
    /// Corner `i` relative to `base`.
    fn at(&self, i: u32, base: &[f64; 3]) -> [f64; 3] {
        let p = self.positions.get(3 * i as usize..).and_then(|p| p.first_chunk::<3>()).copied().unwrap_or([f32::NAN; 3]);
        // `+ 0.0` makes the two zeros one.
        [0, 1, 2].map(|k| f64::from(p[k]) + (self.origin[k] - base[k]) + 0.0)
    }

    fn triangles<'s>(&'s self, base: &'s [f64; 3]) -> impl Iterator<Item = [[f64; 3]; 3]> + 's {
        self.indices.chunks_exact(3).map(move |t| [t[0], t[1], t[2]].map(|i| self.at(i, base)))
    }

    /// Enclosed volume, seen from the first corner. The gaps of a rounding step do not count.
    fn volume(&self, base: &[f64; 3]) -> f64 {
        let Some(from) = self.triangles(base).next().map(|t| Point3::from(t[0])) else { return 0.0 };
        self.triangles(base)
            .map(|t| {
                let [a, b, c] = t.map(|p| Point3::from(p) - from);
                a.dot(&b.cross(&c)) / 6.0
            })
            .sum()
    }
}

/// Whether the element is open, and less so if corners a rounding step apart are one.
/// Every element is asked, so a closed one must be cheap: see [`closed`].
pub fn has_rounding_gaps(parts: &[ElementPart]) -> bool {
    if closed(parts) {
        return false;
    }
    let largest = parts.iter().flat_map(|p| p.positions).fold(0.0_f32, |m, x| m.max(x.abs()));
    open_edges(parts, Some(ROUNDING.max(f64::from(largest) * ROUNDING_REL))) < open_edges(parts, None)
}

/// Whether `second` has fewer open edges than `first`, in no part more, and is the same
/// shape within the limits above.
#[cold]
#[inline(never)]
pub fn closes_gaps(first: &[ElementPart], second: &[ElementPart]) -> bool {
    let Some(base) = first.first().map(|p| p.origin) else { return false };
    first.len() == second.len()
        && open_edges(second, None) < open_edges(first, None)
        && first.iter().zip(second).all(|(a, b)| {
            let (va, vb) = (a.volume(&base), b.volume(&base));
            open_edges(&[*b], None) <= open_edges(&[*a], None)
                && (va - vb).abs() <= MAX_VOLUME.min(va.abs() * MAX_VOLUME_REL)
                && lies_on(a, b, &base)
                && lies_on(b, a, &base)
        })
}

/// Whether each edge is met by one that runs back, without a table: every directed edge
/// adds a hash of its ends, taken negative one way round, so a closed element sums to 0.
fn closed(parts: &[ElementPart]) -> bool {
    let Some(base) = parts.first().map(|p| p.origin) else { return true };
    let mix = |h: u64, x: u64| {
        let h = (h ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h ^ (h >> 32)
    };
    let sum = parts.iter().flat_map(|p| p.triangles(&base)).fold(0_u64, |sum, t| {
        let [a, b, c] = t.map(|p| p.iter().fold(0x51_7c_c1_b7, |h, x| mix(h, x.to_bits())));
        [(a, b), (b, c), (c, a)].into_iter().fold(sum, |sum, (a, b)| match a.cmp(&b) {
            std::cmp::Ordering::Less => sum.wrapping_add(mix(mix(a, b), a)),
            std::cmp::Ordering::Equal => sum,
            std::cmp::Ordering::Greater => sum.wrapping_sub(mix(mix(b, a), b)),
        })
    });
    sum == 0
}

/// Edges of all parts together that are not met by one that runs back. With `grid`,
/// corners in one cell are one; without, only identical ones.
#[cold]
#[inline(never)]
fn open_edges(parts: &[ElementPart], grid: Option<f64>) -> usize {
    let Some(base) = parts.first().map(|p| p.origin) else { return 0 };
    let mut ids: FxHashMap<[i64; 3], u32> = FxHashMap::default();
    let mut edges: FxHashMap<(u32, u32), i32> = FxHashMap::default();
    for t in parts.iter().flat_map(|p| p.triangles(&base)) {
        let [a, b, c] = t.map(|p| {
            let key = p.map(|x| grid.map_or(x.to_bits() as i64, |grid| (x / grid).round() as i64));
            let next = ids.len() as u32;
            *ids.entry(key).or_insert(next)
        });
        for (a, b) in [(a, b), (b, c), (c, a)] {
            if a != b {
                *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
    }
    edges.values().filter(|&&n| n != 0).count()
}

/// Whether every corner of `part` is within [`MAX_MOVE`] of `other`. Nearly all have a
/// corner there; only the rest is measured against the triangles.
fn lies_on(part: &ElementPart, other: &ElementPart, base: &[f64; 3]) -> bool {
    // Two points in one cell are less than sqrt(3) / 2 of the limit apart.
    let cell = |p: [f64; 3]| p.map(|x| (x / (0.5 * MAX_MOVE)).round() as i64);
    let there: FxHashSet<_> = other.triangles(base).flatten().map(cell).collect();
    let mut rest: FxHashMap<_, _> = FxHashMap::default();
    for p in part.triangles(base).flatten() {
        if !there.contains(&cell(p)) {
            rest.insert(p.map(f64::to_bits), Point3::from(p));
        }
    }
    if rest.is_empty() {
        return true;
    }
    if rest.len().saturating_mul(other.indices.len() / 3) > MAX_PAIRS {
        return false;
    }
    let shift = [0, 1, 2].map(|k| other.origin[k] - base[k]);
    let mesh = Mesh { positions: other.positions.to_vec(), indices: other.indices.to_vec(), ..Mesh::new() };
    rest.values().all(|p| !point_mesh_distance_exceeds(&mesh, &(p - nalgebra::Vector3::from(shift)), MAX_MOVE))
}

#[cfg(test)]
#[path = "shared_corners_tests.rs"]
mod tests;
