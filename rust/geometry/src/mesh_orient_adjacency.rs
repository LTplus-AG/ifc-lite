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

/// Classification of one welded edge in Stage 1 adjacency.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum EdgeKind {
    Closed,
    Boundary,
    NonManifold,
}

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

    /// Return `(edge_kind, neighbors)` where each neighbor entry is `(tri, Option<same_dir>)`.
    /// On the dense fast path `Some(same_dir)` lets the caller compute `need_flip`
    /// in O(1) (`flip[t] ^ same_dir`) without reading `nb`'s triangle vertices.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn neighbors(&self, edge: Edge, slot: usize) -> (EdgeKind, [(usize, Option<bool>); 2]) {
        #[cfg(all(target_arch = "wasm32", not(test)))]
        let _ = edge;
        match &self.storage {
            Storage::Dense { links, .. } => {
                let val = links[slot];
                if val < NONMANIFOLD {
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    let same_dir = (val & SAME_DIR_BIT) != 0;
                    (EdgeKind::Closed, [(nb, Some(same_dir)), (NONE, None)])
                } else {
                    let kind = if val == UNPAIRED {
                        EdgeKind::Boundary
                    } else {
                        EdgeKind::NonManifold
                    };
                    (kind, [(NONE, None), (NONE, None)])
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
                let kind = match inc.count() {
                    2 => EdgeKind::Closed,
                    1 => EdgeKind::Boundary,
                    _ => EdgeKind::NonManifold,
                };
                (kind, neighbors)
            }
        }
    }

    #[cfg(test)]
    pub(super) fn wide_for_test() -> Self {
        Self { storage: Storage::Wide(FxHashMap::default()), force_wide: true }
    }
}

/// Reusable BFS buffers for Stage 1 component traversal.
#[derive(Default)]
pub(super) struct BfsScratch {
    pub(super) flip: Vec<bool>,
    pub(super) visited: Vec<bool>,
    pub(super) comp: Vec<usize>,
    pub(super) stack: Vec<usize>,
}

/// Outcome of walking one Stage-1 connected component.
pub(super) struct CompOutcome {
    pub(super) orientable: bool,
    pub(super) closed: bool,
    pub(super) has_nonmanifold: bool,
    pub(super) any_internal_flip: bool,
}

/// BFS one Stage-1 connected component, propagating consistent orientation
/// across shared welded edges and recording any boundary edges for Stage 2.
#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
pub(super) fn walk_stage1_component(
    seed: usize,
    tv: impl Fn(usize) -> [u32; 3],
    edge_tris: &EdgeAdjacency,
    bfs: &mut BfsScratch,
    comp_boundary: &mut Vec<(u32, u8)>,
) -> CompOutcome {
    bfs.comp.clear();
    bfs.stack.clear();
    bfs.stack.push(seed);
    bfs.visited[seed] = true;
    let mut orientable = true;
    let mut closed = true;
    let mut has_nonmanifold = false;
    let mut any_internal_flip = false;

    while let Some(t) = bfs.stack.pop() {
        bfs.comp.push(t);
        let v = tv(t);
        let dirs = if bfs.flip[t] {
            [(v[0], v[2]), (v[2], v[1]), (v[1], v[0])]
        } else {
            [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])]
        };
        for (slot, &(a, b)) in dirs.iter().enumerate() {
            if a == b {
                continue;
            }
            let key = if a < b { (a, b) } else { (b, a) };
            let original_slot = if bfs.flip[t] { 2 - slot } else { slot };
            let (edge_kind, neighbors) = edge_tris.neighbors(key, t * 3 + original_slot);
            match edge_kind {
                EdgeKind::Closed => {}
                EdgeKind::Boundary => {
                    closed = false;
                    if !any_internal_flip && !has_nonmanifold {
                        comp_boundary.push((t as u32, original_slot as u8));
                    }
                }
                EdgeKind::NonManifold => {
                    closed = false;
                    has_nonmanifold = true;
                }
            }
            for (nb, same_dir) in neighbors {
                if nb == NONE || nb == t {
                    continue;
                }
                let need_flip = same_dir.map_or_else(
                    || {
                        let nv = tv(nb);
                        [(nv[0], nv[1]), (nv[1], nv[2]), (nv[2], nv[0])].contains(&(a, b))
                    },
                    |same| bfs.flip[t] ^ same,
                );
                if !bfs.visited[nb] {
                    bfs.visited[nb] = true;
                    bfs.flip[nb] = need_flip;
                    any_internal_flip |= need_flip;
                    bfs.stack.push(nb);
                } else if bfs.flip[nb] != need_flip {
                    orientable = false;
                }
            }
        }
    }

    CompOutcome { orientable, closed, has_nonmanifold, any_internal_flip }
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
