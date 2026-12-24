// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The places and edges around the slivers, as small numbers. A cleanup hashes
//! each position and edge once; its rounds then read arrays.

use super::{doubled, Mesh};
use rustc_hash::FxHashMap;

pub(super) type Key = [u32; 3];

/// For a vertex: no sliver has a corner there. For an edge: it doesn't join two
/// such places. Past the end of every array.
pub(super) const NONE: u32 = u32::MAX;

/// Vertex `i`'s identity across faces: its position's bits, as they are spelled
/// or with every `-0.0` read as `+0.0`. Both spell the same point; a negated or
/// mirrored coordinate can have either.
pub(super) fn key_of(mesh: &Mesh, i: u32, fold: bool) -> Key {
    let b = i as usize * 3;
    let key = [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]].map(f32::to_bits);
    if fold {
        key.map(|bits| if bits == 0x8000_0000 { 0 } else { bits })
    } else {
        key
    }
}

/// The edges between the corners of the slivers, by the places of their ends.
pub(super) struct Table {
    /// By vertex, the number of its place.
    place: Vec<u32>,
    /// The number of an edge, by the places it joins.
    number: FxHashMap<u64, u32>,
    /// By edge, the places it joins.
    pub(super) ends: Vec<[u32; 2]>,
    /// By triangle of the mesh, the numbers of its edges 0-1, 1-2 and 2-0.
    pub(super) sides: Vec<[u32; 3]>,
    /// By edge, how many of the mesh's triangles meet there.
    uses: Vec<u32>,
    /// By edge, whether the mesh is open there.
    pub(super) open: Vec<bool>,
    /// Whether the mesh has a triangle twice, so that counting them doesn't
    /// tell which edges are open.
    pub(super) doubled: bool,
}

impl Table {
    fn new(mesh: &Mesh, place: Vec<u32>, slivers: usize) -> Self {
        let number = FxHashMap::with_capacity_and_hasher(slivers * 6, Default::default());
        let sides = Vec::with_capacity(mesh.indices.len() / 3);
        let (ends, uses) = (Vec::with_capacity(slivers * 6), Vec::with_capacity(slivers * 6));
        let mut table = Self { place, number, ends, sides, uses, open: Vec::new(), doubled: false };
        for t in mesh.indices.chunks_exact(3) {
            let sides = table.numbered([t[0], t[1], t[2]]);
            for edge in sides {
                if let Some(uses) = table.uses.get_mut(edge as usize) {
                    *uses += 1;
                }
            }
            table.sides.push(sides);
        }
        let crowded = table.uses.iter().fold(false, |crowded, &n| crowded | (n > 2));
        table.doubled = crowded && doubled::any(mesh, &table, &table.uses);
        table.open = if table.doubled {
            doubled::open_edges(mesh, &table, (0..table.sides.len() as u32).map(|k| (mesh.triangle(k), k)))
        } else {
            table.uses.iter().map(|n| n % 2 == 1).collect()
        };
        table
    }

    /// The numbers of the edges of `tri`, with new ones for those that have none.
    pub(super) fn numbered(&mut self, tri: [u32; 3]) -> [u32; 3] {
        let [a, b, c] = tri.map(|i| self.place(i));
        [(a, b), (b, c), (c, a)].map(|(a, b)| {
            if a == NONE || b == NONE || a == b {
                return NONE;
            }
            let next = self.ends.len() as u32;
            let edge = *self.number.entry(pair(a, b)).or_insert(next);
            if edge == next {
                self.ends.push([a, b]);
                self.uses.push(0);
            }
            edge
        })
    }

    pub(super) fn place(&self, vertex: u32) -> u32 {
        self.place.get(vertex as usize).copied().unwrap_or(NONE)
    }

    /// The number of the edge between two places, or [`NONE`].
    pub(super) fn between(&self, a: u32, b: u32) -> u32 {
        self.number.get(&pair(a, b)).copied().unwrap_or(NONE)
    }

    /// The numbers of the edges of `tri`, which is triangle `origin` of the mesh
    /// or, for [`NONE`], a piece of one.
    #[inline]
    pub(super) fn sides_of(&self, tri: [u32; 3], origin: u32) -> [u32; 3] {
        if let Some(sides) = self.sides.get(origin as usize) {
            return *sides;
        }
        let [a, b, c] = tri.map(|i| self.place(i));
        [self.between(a, b), self.between(b, c), self.between(c, a)]
    }
}

fn pair(a: u32, b: u32) -> u64 {
    (u64::from(a.min(b)) << 32) | u64::from(a.max(b))
}

pub(super) struct Edges {
    folded: Table,
    /// By the positions as they are spelled. `None` when no sliver corner has a
    /// `-0.0`, since both tables would be the same.
    spelled: Option<Table>,
    /// The vertices at the slivers' corners that have a `-0.0`.
    pub(super) negative: Vec<u32>,
}

impl Edges {
    /// The edges of `mesh` around its triangles `slivers`.
    pub(super) fn new(mesh: &Mesh, slivers: &[u32]) -> Self {
        let mut number: FxHashMap<Key, u32> = FxHashMap::default();
        let mut place = vec![NONE; mesh.positions.len() / 3];
        for i in slivers.iter().flat_map(|&k| mesh.triangle(k)) {
            if place[i as usize] == NONE {
                let next = number.len() as u32;
                place[i as usize] = *number.entry(key_of(mesh, i, true)).or_insert(next);
            }
        }
        let mut negative = Vec::new();
        for (i, place) in place.iter_mut().enumerate() {
            let key = key_of(mesh, i as u32, true);
            if *place == NONE {
                *place = number.get(&key).copied().unwrap_or(NONE);
            }
            if *place != NONE && key_of(mesh, i as u32, false) != key {
                negative.push(i as u32);
            }
        }
        let spelled = (!negative.is_empty()).then(|| {
            let mut place = place.clone();
            for &i in &negative {
                let next = number.len() as u32;
                place[i as usize] = *number.entry(key_of(mesh, i, false)).or_insert(next);
            }
            Table::new(mesh, place, slivers.len())
        });
        Self { folded: Table::new(mesh, place, slivers.len()), spelled, negative }
    }

    pub(super) fn table(&self, fold: bool) -> &Table {
        self.spelled.as_ref().filter(|_| !fold).unwrap_or(&self.folded)
    }

    pub(super) fn folded(&mut self) -> &mut Table {
        &mut self.folded
    }

    /// Note that a copy of vertex `source` was appended to the mesh.
    pub(super) fn push_copy(&mut self, source: u32) {
        for table in std::iter::once(&mut self.folded).chain(&mut self.spelled) {
            let place = table.place(source);
            table.place.push(place);
        }
    }

    /// Forget the copies past the first `vertices`.
    pub(super) fn truncate(&mut self, vertices: usize) {
        for table in std::iter::once(&mut self.folded).chain(&mut self.spelled) {
            table.place.truncate(vertices);
        }
    }
}
