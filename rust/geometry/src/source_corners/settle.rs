// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What becomes of kept sub-grid corners once placement has rounded their
//! points (#14343).

use super::{edges, exact_collinear, height, key, needle, points, sides, triangles, Corners, Key};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

/// Far more than any real mesh needs; it bounds the work on a hostile one.
const MERGE_ROUNDS: usize = 32;

impl Mesh {
    /// Settle kept corners after placement has rounded them. One with two ends
    /// at one point goes; its two other sides cancel out. One flattened to
    /// three points on a line first gets the ends of its shortest side merged,
    /// everywhere in the mesh: dropping it alone would leave a gap.
    ///
    /// The per-element backstop drops extreme needles unless the whole mesh is
    /// exactly closed, and then no longer vouches for a volume. So corners it
    /// would drop are merged too, before the mesh is oriented and its closure
    /// judged. Needles too large for a kept corner are left to it.
    pub(crate) fn settle_corners(&mut self) {
        let before = self.indices.len();
        self.merge_corners(false);
        self.drop_collapsed();
        if triangles(self).any(|(_, t)| needle(self, t)) && !crate::exact_topology::strict_closed_mesh(self) {
            self.merge_corners(true);
            self.drop_collapsed();
        }
        if self.indices.len() != before {
            self.plane_tags = None; // one per triangle
        }
    }

    /// Drop triangles with two ends at one point.
    fn drop_collapsed(&mut self) {
        let count = self.positions.len() / 3;
        let restored_set = self.restored_index_set();
        let mut new_restored = Vec::new();
        let mut kept = Vec::with_capacity(self.indices.len());
        for (n, t) in self.indices.chunks_exact(3).enumerate() {
            if t.iter().any(|&i| i as usize >= count) || edges(self, t).count() == 3 {
                if let Some(ref set) = restored_set {
                    if set.contains(&(n as u32)) {
                        new_restored.push((kept.len() / 3) as u32);
                    }
                }
                kept.extend_from_slice(t);
            }
        }
        if restored_set.is_some() {
            self.restored_needles = new_restored;
        }
        self.indices = kept;
    }

    /// Merge the ends of the shortest side of every triangle that is no larger
    /// than a kept corner and has its points on one line or, if `needles`, is
    /// one the backstop would drop. Returns the rounds it took: any number of
    /// points merge into one in a round.
    ///
    /// At the limit, points merged so far stay merged and the triangles not
    /// reached stay as they are. The backstop drops those that are needles, so
    /// the surface can be open there. Only chains built for it get that far.
    pub(super) fn merge_corners(&mut self, needles: bool) -> usize {
        for round in 0..MERGE_ROUNDS {
            // No point both moves and is moved to, so no move is undone.
            let mut moved: FxHashMap<Key, [f32; 3]> = FxHashMap::default();
            let mut targets: FxHashSet<Key> = FxHashSet::default();
            for (_, t) in triangles(self) {
                let p = points(self, t);
                let [shortest, _] = sides(p);
                // The middle point goes to the nearer end.
                let far = (0..3).max_by(|&i, &j| spread(p, i).total_cmp(&spread(p, j)));
                let mid = (0..3).min_by(|&i, &j| spread(p, i).total_cmp(&spread(p, j)));
                let (Some(far), Some(mid)) = (far, mid) else { continue };
                let near = 3 - far - mid;
                // A kept corner is at least half as tall as its shortest side,
                // and rounding, up to twice, moves each end by a step of its
                // own largest value. The far point hardly tilts the side.
                let largest = p[mid].iter().chain(&p[near]).fold(0.0_f64, |m, v| m.max(v.abs()));
                let rounding = 4.0 * largest * f64::from(f32::EPSILON);
                if !(shortest > 0.0 && shortest <= 2.0 * SNAP_GRID + rounding) {
                    continue;
                }
                let low = || height(p[0], p[1], p[2]).is_some_and(|h| h < SNAP_GRID + rounding);
                if !(exact_collinear(p) || needles && low() && needle(self, t)) {
                    continue;
                }
                let (from, to) = (key(self, t[mid]), key(self, t[near]));
                if moved.contains_key(&from) || targets.contains(&from) || moved.contains_key(&to) {
                    continue;
                }
                targets.insert(to);
                let b = 3 * t[near] as usize;
                moved.insert(from, [self.positions[b], self.positions[b + 1], self.positions[b + 2]]);
            }
            if moved.is_empty() {
                return round;
            }
            for i in 0..self.positions.len() / 3 {
                if let Some(to) = moved.get(&key(self, i as u32)) {
                    self.positions[3 * i..3 * i + 3].copy_from_slice(to);
                }
            }
        }
        MERGE_ROUNDS
    }
}

/// The summed distance of corner `i` to the two others: on a line, least at the
/// middle point and most at the end farther from it.
fn spread(p: Corners, i: usize) -> f64 {
    v3::dist(p[i], p[(i + 1) % 3]) + v3::dist(p[i], p[(i + 2) % 3])
}
