// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The edge ledger: one hash walk over a triangle soup that every closure,
//! pairing and multiplicity question is answered from.
//!
//! Each undirected edge `{a, b}` owns one slot `(fwd, rev)`: the number of
//! triangle uses running `lo -> hi` and `hi -> lo`, where `lo < hi` in the key
//! order. Every walk this crate used to hand-roll is a query on that pair:
//!
//! | Question | Query |
//! |---|---|
//! | signed directed tally of `(a, b)` | `fwd - rev` ([`EdgeLedger::net`]) |
//! | undirected use count | `fwd + rev` ([`EdgeLedger::undirected_defects`]) |
//! | strictly paired (one use each way) | `(1, 1)` ([`EdgeLedger::strictly_paired`]) |
//!
//! The vertex key and the degenerate-triangle rule are the caller's choice and
//! stay the caller's: [`VertexKey`] and [`Degenerate`] name the spellings the
//! gates already used. The ledger never unifies them (two quantiser spellings
//! disagree at `.5` ties, and that is tolerance work, not refactoring).

use super::closure::EdgeMultiplicityDefects;
use crate::{math::round_to_i64, mesh::Mesh};
use rustc_hash::FxHashMap;

/// A quantised or bit-exact vertex identity.
pub type Key3 = [i64; 3];

/// How a vertex becomes a hash key.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VertexKey {
    /// The raw `f32` bits of the position. `-0.0` and `+0.0` are two points.
    Bits,
    /// The raw `f32` bits with `-0.0` folded to `+0.0`.
    BitsZeroFolded,
    /// `(v as f64 / q).round() as i64`: a grid of pitch `q` (world units).
    GridDiv(f64),
    /// `(v as f64 * k).round() as i64`: a grid of `k` cells per unit.
    GridMul(f64),
    /// The vertex index itself, for a mesh the caller already welded.
    Index,
}

#[inline]
fn bits(p: [f32; 3]) -> Key3 {
    p.map(|c| i64::from(c.to_bits()))
}

#[inline]
pub(crate) fn bits_zero_folded(p: [f32; 3]) -> Key3 {
    p.map(|c| { let b = c.to_bits(); i64::from(if b == 0x8000_0000 { 0 } else { b }) })
}

#[inline]
fn grid_div(p: [f32; 3], q: f64) -> Key3 {
    p.map(|c| round_to_i64(f64::from(c) / q))
}

#[inline]
fn grid_mul(p: [f32; 3], k: f64) -> Key3 {
    p.map(|c| round_to_i64(f64::from(c) * k))
}

impl VertexKey {
    /// The key of position `p`, or `None` for [`VertexKey::Index`], which has
    /// no meaning without a vertex index.
    #[inline]
    pub fn point(self, p: [f32; 3]) -> Option<Key3> {
        match self {
            Self::Bits => Some(bits(p)),
            Self::BitsZeroFolded => Some(bits_zero_folded(p)),
            Self::GridDiv(q) => Some(grid_div(p, q)),
            Self::GridMul(k) => Some(grid_mul(p, k)),
            Self::Index => None,
        }
    }
}

/// What the walk does with a triangle whose corners collapse onto one key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Degenerate {
    /// Ignore the whole triangle (it bounds no area).
    SkipTriangle,
    /// Ignore only the zero-length edge; the other two edges still count.
    SkipEdge,
    /// Stop: the ledger is [`rejected`](EdgeLedger::rejected) and every
    /// all-edges predicate on it is `false`.
    Reject,
}

/// Per-undirected-edge directed use counts of a triangle soup.
pub struct EdgeLedger {
    /// `(lo, hi) -> (uses lo->hi, uses hi->lo)`, `lo < hi`.
    uses: FxHashMap<(Key3, Key3), (u32, u32)>,
    rejected: bool,
}

/// Vertex `i`'s xyz. An index past the buffer panics. The product saturates:
/// `usize` is 32 bits on wasm32, where a wrapping `i * 3` would land back in
/// range and read another vertex instead of panicking.
#[inline]
fn position(positions: &[f32], i: u32) -> [f32; 3] {
    let b = (i as usize).saturating_mul(3);
    [positions[b], positions[b + 1], positions[b + 2]]
}

impl EdgeLedger {
    /// Walk `mesh` once. An out-of-range index panics, as every old walk did.
    pub fn build(mesh: &Mesh, key: VertexKey, degenerate: Degenerate) -> Self {
        Self::build_raw(&mesh.positions, &mesh.indices, key, degenerate)
    }

    /// [`build`](Self::build) over raw `positions` (xyz triples) and `indices`.
    #[cfg(not(target_arch = "wasm32"))] // one shared walk there: `ledger_wasm.rs`
    pub fn build_raw(positions: &[f32], indices: &[u32], key: VertexKey, degenerate: Degenerate) -> Self {
        // One monomorphised walk per key spelling: the key is a closure, not a
        // branch in the loop.
        let at = |i: u32| position(positions, i);
        match key {
            VertexKey::Bits => Self::walk(indices, degenerate, |i| bits(at(i))),
            VertexKey::BitsZeroFolded => Self::walk(indices, degenerate, |i| bits_zero_folded(at(i))),
            VertexKey::GridDiv(q) => Self::walk(indices, degenerate, |i| grid_div(at(i), q)),
            VertexKey::GridMul(k) => Self::walk(indices, degenerate, |i| grid_mul(at(i), k)),
            VertexKey::Index => Self::walk(indices, degenerate, |i| [i64::from(i), 0, 0]),
        }
    }

    #[inline]
    fn walk(indices: &[u32], degenerate: Degenerate, key: impl Fn(u32) -> Key3) -> Self {
        let cap = (indices.len() / 2).min(4096);
        let mut ledger = Self { uses: FxHashMap::with_capacity_and_hasher(cap, Default::default()), rejected: false };
        for t in indices.chunks_exact(3) {
            let (ka, kb, kc) = (key(t[0]), key(t[1]), key(t[2]));
            if degenerate != Degenerate::SkipEdge && (ka == kb || kb == kc || kc == ka) {
                if degenerate == Degenerate::Reject { ledger.rejected = true; break; }
                continue;
            }
            for (x, y) in [(ka, kb), (kb, kc), (kc, ka)] {
                if degenerate == Degenerate::SkipEdge && x == y { continue; }
                ledger.record_edge(x, y);
            }
        }
        ledger
    }

    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn edge_slot(&mut self, from: Key3, to: Key3) -> (&mut (u32, u32), bool) {
        let (lo, hi, forward) = if from < to { (from, to, true) } else { (to, from, false) };
        (self.uses.entry((lo, hi)).or_default(), forward)
    }

    /// Record one oriented surplus from `unbalanced` after remapping its ends.
    /// Several distinct edges may land on one slot. Never wrap a count to zero.
    pub(crate) fn record_edge_uses(&mut self, from: Key3, to: Key3, uses: i64) -> Option<()> {
        let uses = u32::try_from(uses).ok()?;
        let (slot, forward) = self.edge_slot(from, to);
        let count = if forward { &mut slot.0 } else { &mut slot.1 };
        *count = count.checked_add(uses)?;
        Some(())
    }

    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn record_edge(&mut self, from: Key3, to: Key3) -> &(u32, u32) {
        let (slot, forward) = self.edge_slot(from, to);
        if forward { slot.0 += 1; } else { slot.1 += 1; }
        slot
    }

    /// Count (single-use edges, distinct edges) for pre-welded triangles.
    /// This compact form of `VertexKey::Index` with `Degenerate::SkipEdge`
    /// needs only a packed pair of indices and the first two occurrences.
    /// Winding and excess uses have no bearing on a single-use boundary.
    pub(crate) fn indexed_boundary_counts(
        triangles: impl Iterator<Item = [u32; 3]>,
    ) -> (usize, usize) {
        let mut uses = FxHashMap::<u64, u8>::default();
        let mut open = 0;
        for [a, b, c] in triangles {
            for (x, y) in [(a, b), (b, c), (c, a)] {
                if x == y {
                    continue;
                }
                let key = ((x.min(y) as u64) << 32) | (x.max(y) as u64);
                let count = uses.entry(key).or_default();
                match *count {
                    0 => open += 1,
                    1 => open -= 1,
                    _ => continue,
                }
                *count += 1;
            }
        }
        (open, uses.len())
    }

    /// Recover consecutive, strictly paired shells from a merged triangle stream.
    /// A face order without complete closed runs is ineligible for this recovery.
    pub(crate) fn closed_shell_ranges(mesh: &Mesh) -> Option<Vec<std::ops::Range<usize>>> {
        if !mesh.indices.len().is_multiple_of(3) {
            return None;
        }
        let vertex_count = mesh.positions.len() / 3;
        let mut ledger = Self { uses: FxHashMap::default(), rejected: false };
        let mut ranges = Vec::new();
        let mut pending = 0usize;
        let mut start = 0;
        for (triangle, indices) in mesh.indices.chunks_exact(3).enumerate() {
            if indices.iter().any(|&index| index as usize >= vertex_count) {
                return None;
            }
            let keys = [indices[0], indices[1], indices[2]].map(|index| {
                let point = position(&mesh.positions, index);
                point.iter().all(|value| value.is_finite()).then(|| bits_zero_folded(point))
            });
            let [Some(a), Some(b), Some(c)] = keys else { return None };
            for (from, to) in [(a, b), (b, c), (c, a)] {
                if from == to { return None; }
                match ledger.record_edge(from, to) {
                    (1, 0) | (0, 1) => pending += 1,
                    (1, 1) => pending -= 1,
                    _ => return None,
                }
            }
            if pending == 0 {
                let end = (triangle + 1) * 3;
                ranges.push(start..end);
                start = end;
                ledger.uses.clear();
            }
        }
        (start == mesh.indices.len() && !ranges.is_empty()).then_some(ranges)
    }

    /// Boundary of a subset of already-welded vertices (the section of a
    /// plane cut). As with `VertexKey::Index` and `Degenerate::SkipTriangle`,
    /// any collapsed side excludes the whole triangle. A single reverse
    /// use pairs every forward copy here, even when the counts differ.
    pub(crate) fn section_boundary(
        indices: &[u32],
        welded: &[u32],
        on_plane: &[bool],
    ) -> Option<Vec<(u32, u32)>> {
        // One bit per direction used, by the packed pair of indices.
        let mut uses = FxHashMap::<u64, u8>::default();
        let mut edges = Vec::new();
        let key = |a: u32, b: u32| (u64::from(a.min(b)) << 32) | u64::from(a.max(b));
        for &[i, j, k] in indices.as_chunks::<3>().0 {
            let a = *welded.get(i as usize)?;
            let b = *welded.get(j as usize)?;
            let c = *welded.get(k as usize)?;
            // #5314: the two directions of a collapsed sliver would mask
            // the real section edge that runs along its surviving side.
            if a == b || b == c || c == a { continue; }
            for (from, to) in [(a, b), (b, c), (c, a)] {
                if !*on_plane.get(from as usize)? || !*on_plane.get(to as usize)? {
                    continue;
                }
                let used = uses.entry(key(from, to)).or_default();
                if *used == 0 {
                    edges.push((from, to));
                }
                *used |= if from < to { 1 } else { 2 };
            }
        }
        // Only the first use of each undirected edge entered the list.
        edges.retain(|&(a, b)| uses.get(&key(a, b)) != Some(&3));
        Some(edges)
    }

    /// No edge was recorded (no triangle survived the degenerate rule).
    pub fn is_empty(&self) -> bool {
        self.uses.is_empty()
    }

    /// The undirected edges recorded by this walk.
    pub(crate) fn edges(&self) -> impl Iterator<Item = (Key3, Key3)> + '_ {
        self.uses.keys().copied()
    }

    /// The walk stopped at a degenerate triangle under [`Degenerate::Reject`].
    pub fn rejected(&self) -> bool {
        self.rejected
    }

    /// Every edge is used as often forward as backward. Vacuously true on an
    /// empty ledger; false on a rejected one.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn directed_closed(&self) -> bool {
        !self.rejected && self.uses.values().all(|&(f, r)| f == r)
    }

    /// Every edge is used exactly once each way. Vacuously true on an empty
    /// ledger; false on a rejected one.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn strictly_paired(&self) -> bool {
        !self.rejected && self.uses.values().all(|&u| u == (1, 1))
    }

    /// No edge is used twice in the same direction, so no triangle is listed twice.
    pub(crate) fn each_direction_once(&self) -> bool {
        self.uses.values().all(|&(f, r)| f <= 1 && r <= 1)
    }

    /// Edges whose total use count is not two (open or non-manifold).
    /// `usize::MAX` on a rejected ledger: the walk stopped early, so its
    /// counts describe a prefix of the mesh, not the mesh.
    pub fn undirected_defects(&self) -> usize {
        if self.rejected { return usize::MAX; }
        self.uses.values().filter(|&&(f, r)| f + r != 2).count()
    }

    /// The signed tally of directed edge `a -> b`: uses `a->b` minus uses
    /// `b->a`. Zero for an edge never seen.
    pub fn net(&self, a: Key3, b: Key3) -> i64 {
        let (f, r) = self.directed_uses(a, b); i64::from(f) - i64::from(r)
    }

    /// Total undirected uses of edge `{a, b}` (`uses a->b + uses b->a`). Zero if never seen.
    #[cfg(any(test, feature = "test-support"))]
    pub fn undirected_uses(&self, a: Key3, b: Key3) -> u32 {
        let (f, r) = self.directed_uses(a, b); f + r
    }

    /// How often the edge is used `(a -> b, b -> a)`.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn directed_uses(&self, a: Key3, b: Key3) -> (u32, u32) {
        let (lo, hi, forward) = if a < b { (a, b, true) } else { (b, a, false) };
        let (f, r) = self.uses.get(&(lo, hi)).copied().unwrap_or_default();
        if forward { (f, r) } else { (r, f) }
    }

    /// Edges with a net directed tally, oriented so the tally is positive.
    /// Iteration order is the map's: callers that need an order sort.
    pub fn unbalanced(&self) -> impl Iterator<Item = (Key3, Key3, i64)> + '_ {
        self.uses.iter().filter_map(|(&(lo, hi), &(f, r))| {
            let net = i64::from(f) - i64::from(r);
            match net {
                0 => None,
                n if n > 0 => Some((lo, hi, n)),
                n => Some((hi, lo, -n)),
            }
        })
    }

    /// Whether an edge now has more than two uses and its use count grew.
    pub(crate) fn overuse_increased_from(&self, before: &Self) -> bool {
        self.increased_overuse_edges(before).next().is_some()
    }

    /// An unmatched use on an edge shared by multiple faces in both directions.
    pub(crate) fn has_unbalanced_shared_edge(&self) -> bool {
        self.uses.values().any(|&(f, r)| f > 0 && r > 0 && f != r)
    }

    /// Edges whose new excess uses would join otherwise distinct face interiors.
    pub(crate) fn increased_overuse_edges<'a>(
        &'a self, before: &'a Self,
    ) -> impl Iterator<Item = (Key3, Key3)> + 'a {
        self.uses.iter().filter_map(move |(edge, &(forward, reverse))| {
            let uses = forward + reverse;
            (uses > 2 && before.uses.get(edge).is_none_or(|&(f, r)| f + r < uses)).then_some(*edge)
        })
    }

    /// The two defects a signed tally cannot represent: more than two uses,
    /// and exactly two uses running the same way. An edge used once is an open
    /// boundary, not a multiplicity defect. Both counts are `usize::MAX` on a
    /// rejected ledger, whose prefix walk proves nothing clean.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn multiplicity_defects(&self) -> EdgeMultiplicityDefects {
        if self.rejected {
            return EdgeMultiplicityDefects { over_used: usize::MAX, same_direction: usize::MAX };
        }
        let mut defects = EdgeMultiplicityDefects::default();
        for &(f, r) in self.uses.values() {
            match f + r {
                0 | 1 => {}
                2 if f == 1 && r == 1 => {}
                2 => defects.same_direction += 1,
                _ => defects.over_used += 1,
            }
        }
        defects
    }
}

#[path = "ledger_numbered.rs"]
mod numbered;
#[cfg(target_arch = "wasm32")] #[path = "ledger_wasm.rs"]
mod wasm;
pub(crate) use numbered::NumberedEdgeLedger;

#[cfg(test)]
#[path = "ledger_tests.rs"]
mod tests;
