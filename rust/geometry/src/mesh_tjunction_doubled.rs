// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges are open in a mesh that has a face twice (#15031). If the
//! cleanup takes both slivers across such a face, the two triangles left are an
//! even number and pass as closed, with nothing on the other side.

use super::edges::{key_of, Key, Table};
use super::Mesh;
use rustc_hash::FxHashSet;

/// The triangles at an edge.
#[derive(Clone, Copy, Default)]
struct Uses {
    count: u32,
    /// The same without those that are there already, in the same direction.
    different: u32,
    /// How many more go one way along the edge than the other.
    balance: i32,
}

impl Uses {
    /// An odd number is open. An even number is too if triangles are repeated,
    /// the different ones are odd in number and the directions don't cancel:
    /// one face twice, and nothing on the other side. Directions alone don't
    /// tell, since a file may wind the two faces at an edge the same way.
    fn open(self) -> bool {
        self.count % 2 == 1 || (self.different % 2 == 1 && self.balance != 0)
    }
}

/// Whether a triangle is there twice, in the same direction, at an edge with
/// three or more `uses`. An edge with only two of the same is open before a
/// cleanup and after it, and no other sliver shares it.
pub(super) fn any(mesh: &Mesh, table: &Table, uses: &[u32]) -> bool {
    let mut seen = FxHashSet::default();
    let crowded = |edge: &u32| uses.get(*edge as usize).is_some_and(|&n| n > 2);
    (0..).zip(&table.sides).any(|(k, sides)| sides.iter().any(crowded) && !is_first(mesh, &mut seen, mesh.triangle(k)))
}

/// By edge of `table`, whether it is open among the `triangles`, each with its
/// number in the mesh or `NONE`.
pub(super) fn open_edges(mesh: &Mesh, table: &Table, triangles: impl Iterator<Item = ([u32; 3], u32)>) -> Vec<bool> {
    let mut uses = vec![Uses::default(); table.ends.len()];
    let mut seen = FxHashSet::default();
    for (tri, origin) in triangles {
        let sides = table.sides_of(tri, origin);
        if sides.iter().all(|&edge| edge as usize >= uses.len()) {
            continue;
        }
        let first = is_first(mesh, &mut seen, tri);
        for (corner, edge) in tri.into_iter().zip(sides) {
            if let Some(uses) = uses.get_mut(edge as usize) {
                uses.count += 1;
                uses.different += u32::from(first);
                uses.balance += if table.ends[edge as usize][0] == table.place(corner) { 1 } else { -1 };
            }
        }
    }
    uses.into_iter().map(Uses::open).collect()
}

/// Whether `seen` didn't have `tri` in its direction, from whichever corner. One
/// that names a vertex the mesh doesn't have is like no other.
fn is_first(mesh: &Mesh, seen: &mut FxHashSet<[Key; 3]>, tri: [u32; 3]) -> bool {
    if tri.iter().any(|&i| i as usize >= mesh.positions.len() / 3) {
        return true;
    }
    let [a, b, c] = tri.map(|i| key_of(mesh, i, true));
    seen.insert([[a, b, c], [b, c, a], [c, a, b]].into_iter().min().unwrap_or([a, b, c]))
}

#[cfg(test)]
mod tests {
    use super::Uses;

    #[test]
    fn issue_15031_a_repeated_triangle_closes_no_edge() {
        let open = |count, different, balance| Uses { count, different, balance }.open();
        assert!(!open(2, 2, 0), "two faces");
        assert!(!open(2, 2, 2), "two faces that the file winds the same way");
        assert!(!open(4, 2, 0), "both faces twice");
        assert!(!open(4, 3, 0), "one face twice, two others on the far side");
        assert!(open(1, 1, 1), "one face");
        assert!(open(2, 1, 2), "one face twice");
        assert!(open(3, 2, 1), "one face twice, one other");
    }
}
