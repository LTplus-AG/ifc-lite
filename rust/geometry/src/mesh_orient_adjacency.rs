// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Edge incidence construction and traversal for the canonical mesh orienter.

#[cfg(any(not(target_arch = "wasm32"), test))]
use rustc_hash::FxHashMap;

const NONE: usize = usize::MAX;
const UNPAIRED: u32 = u32::MAX;
const NONMANIFOLD: u32 = u32::MAX - 1;
const SAME_DIR_BIT: u32 = 1u32 << 31;
const PAYLOAD_MASK: u32 = SAME_DIR_BIT - 1;
#[cfg(any(not(target_arch = "wasm32"), test))]
const DENSE_MAX_SLOTS: usize = (PAYLOAD_MASK as usize) - 2;

type Edge = (u32, u32);

/// Reset a scratch `Vec<u32>` to `len` filled with `fill`, shrinking after an
/// outsized mesh so small meshes never clear a retained giant buffer (#3988).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn reset_u32_vec(v: &mut Vec<u32>, len: usize, fill: u32) {
    if v.capacity() > len.max(1024).saturating_mul(8) {
        *v = Vec::with_capacity(len);
    } else {
        v.clear();
    }
    v.resize(len, fill);
}

/// Dense meshes pair half-edges via flat per-vertex buckets indexed by the
/// smaller welded vertex id (average degree ~3, zero hashing). The high bit
/// of `links[slot]` records whether the paired half-edge has the SAME original
/// direction, letting BFS compute `need_flip` in O(1) without reloading the
/// neighbor's vertices. The extraordinary `>715M`-triangle domain retains the
/// exact historical `FxHashMap<Edge, EdgeInc>` path (#3988); on 32-bit wasm32
/// `>715M` triangles cannot fit in linear memory (>8.5 GiB of indices alone),
/// so omitting the `Wide` variant avoids dead `FxHashMap` monomorphization.
enum Storage {
    Dense {
        head: Vec<u32>,
        next: Vec<u32>,
        other: Vec<u32>,
        links: Vec<u32>,
    },
    #[cfg(any(not(target_arch = "wasm32"), test))]
    Wide(FxHashMap<Edge, EdgeInc>),
}

pub(super) struct EdgeAdjacency {
    storage: Storage,
    #[cfg(test)]
    force_wide: bool,
}

impl Default for EdgeAdjacency {
    fn default() -> Self {
        Self {
            storage: Storage::Dense {
                head: Vec::new(),
                next: Vec::new(),
                other: Vec::new(),
                links: Vec::new(),
            },
            #[cfg(test)]
            force_wide: false,
        }
    }
}

impl EdgeAdjacency {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn reset(&mut self, triangles: usize, vertices: usize) {
        let slots = triangles.saturating_mul(3);
        #[cfg(any(not(target_arch = "wasm32"), test))]
        {
            let wide = slots > DENSE_MAX_SLOTS || vertices > DENSE_MAX_SLOTS;
            #[cfg(test)]
            let wide = wide || self.force_wide;
            if wide != matches!(self.storage, Storage::Wide(_)) {
                self.storage = if wide {
                    Storage::Wide(FxHashMap::default())
                } else {
                    Storage::Dense {
                        head: Vec::new(),
                        next: Vec::new(),
                        other: Vec::new(),
                        links: Vec::new(),
                    }
                };
            }
        }
        match &mut self.storage {
            Storage::Dense { head, next, other, links } => {
                reset_u32_vec(head, vertices, UNPAIRED);
                reset_u32_vec(next, slots, UNPAIRED);
                reset_u32_vec(other, slots, 0);
                reset_u32_vec(links, slots, UNPAIRED);
            }
            #[cfg(any(not(target_arch = "wasm32"), test))]
            Storage::Wide(edges) => {
                crate::scratch_map::reset_for(edges, triangles * 2);
            }
        }
    }

    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn push(&mut self, a: u32, b: u32, slot: usize) {
        let (lo, hi, fwd) = if a < b { (a, b, true) } else { (b, a, false) };
        match &mut self.storage {
            Storage::Dense { head, next, other, links } => {
                let mut cur = head[lo as usize];
                while cur != UNPAIRED {
                    let ci = cur as usize;
                    let packed = other[ci];
                    if (packed & PAYLOAD_MASK) == hi {
                        let existing = links[ci];
                        if existing == NONMANIFOLD {
                            links[slot] = NONMANIFOLD;
                            return;
                        }
                        if existing == UNPAIRED {
                            let same_dir = ((packed & SAME_DIR_BIT) != 0) == fwd;
                            let dir_bit = if same_dir { SAME_DIR_BIT } else { 0 };
                            links[ci] = (slot as u32) | dir_bit;
                            links[slot] = cur | dir_bit;
                        } else {
                            let paired = (existing & PAYLOAD_MASK) as usize;
                            links[ci] = NONMANIFOLD;
                            links[paired] = NONMANIFOLD;
                            links[slot] = NONMANIFOLD;
                        }
                        return;
                    }
                    cur = next[ci];
                }
                let fwd_bit = if fwd { SAME_DIR_BIT } else { 0 };
                other[slot] = hi | fwd_bit;
                next[slot] = head[lo as usize];
                head[lo as usize] = slot as u32;
            }
            #[cfg(any(not(target_arch = "wasm32"), test))]
            Storage::Wide(edges) => {
                edges.entry((lo, hi)).or_default().push(slot / 3);
            }
        }
    }

    /// Return `(closed_edge, neighbors)` where each neighbor entry is `(tri, Option<same_dir>)`.
    /// On the dense fast path `Some(same_dir)` lets the caller compute `need_flip`
    /// in O(1) (`flip[t] ^ same_dir`) without reading `nb`'s triangle vertices.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn neighbors(&self, edge: Edge, slot: usize) -> (bool, [(usize, Option<bool>); 2]) {
        #[cfg(all(target_arch = "wasm32", not(test)))]
        let _ = edge;
        match &self.storage {
            Storage::Dense { links, .. } => {
                let val = links[slot];
                if val >= NONMANIFOLD {
                    (false, [(NONE, None), (NONE, None)])
                } else {
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    let same_dir = (val & SAME_DIR_BIT) != 0;
                    (true, [(nb, Some(same_dir)), (NONE, None)])
                }
            }
            #[cfg(any(not(target_arch = "wasm32"), test))]
            Storage::Wide(edges) => {
                let inc = &edges[&edge];
                let mut neighbors = [(NONE, None); 2];
                if inc.count() <= 2 {
                    for (target, &source) in neighbors.iter_mut().zip(inc.incident()) {
                        *target = (source, None);
                    }
                }
                (inc.count() == 2, neighbors)
            }
        }
    }

    /// Stage-2 cold helper: true iff a `!closed_edge` half-edge slot is a
    /// single-incident boundary edge (false when non-manifold).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn is_boundary_slot(&self, indices: &[u32], corner: &[u32], indexed: bool, slot: usize) -> bool {
        #[cfg(all(target_arch = "wasm32", not(test)))]
        let _ = (indices, corner, indexed);
        match &self.storage {
            Storage::Dense { links, .. } => links[slot] == UNPAIRED,
            #[cfg(any(not(target_arch = "wasm32"), test))]
            Storage::Wide(edges) => {
                let next = if slot % 3 == 2 { slot - 2 } else { slot + 1 };
                let (a, b) = if indexed {
                    (corner[indices[slot] as usize], corner[indices[next] as usize])
                } else {
                    (corner[slot], corner[next])
                };
                let key = if a < b { (a, b) } else { (b, a) };
                edges[&key].count() == 1
            }
        }
    }

    #[cfg(test)]
    pub(super) fn wide_for_test() -> Self {
        Self { storage: Storage::Wide(FxHashMap::default()), force_wide: true }
    }
}

/// #3988: two incident triangles fit in two words. Once there are more than
/// two, traversal skips the edge, so the first word can hold the incidence
/// count instead. Triangle indices are below `indices.len() / 3`, hence cannot
/// equal either sentinel, including on wasm32. Preserve u32 overflow behavior.
#[cfg(any(not(target_arch = "wasm32"), test))]
#[derive(Clone, Copy)]
pub(super) struct EdgeInc { pub(super) tris: [usize; 2] }

#[cfg(any(not(target_arch = "wasm32"), test))]
impl Default for EdgeInc {
    fn default() -> Self { Self { tris: [usize::MAX; 2] } }
}

#[cfg(any(not(target_arch = "wasm32"), test))]
impl EdgeInc {
    pub(super) const NONMANIFOLD: usize = usize::MAX - 1;

    #[inline]
    pub(super) fn push(&mut self, t: usize) {
        if self.tris[1] == Self::NONMANIFOLD {
            let count = self.tris[0] as u32 + 1;
            if count == 0 { *self = Self::default(); }
            else { self.tris[0] = count as usize; }
        } else if self.tris[0] == usize::MAX {
            self.tris[0] = t;
        } else if self.tris[1] == usize::MAX {
            self.tris[1] = t;
        } else {
            self.tris = [3, Self::NONMANIFOLD];
        }
    }

    #[inline]
    pub(super) fn count(&self) -> u32 {
        if self.tris[1] == Self::NONMANIFOLD { self.tris[0] as u32 }
        else if self.tris[0] == usize::MAX { 0 }
        else if self.tris[1] == usize::MAX { 1 }
        else { 2 }
    }

    /// Called only after the non-manifold path has been skipped.
    #[inline]
    pub(super) fn incident(&self) -> &[usize] { &self.tris[..self.count() as usize] }
}
