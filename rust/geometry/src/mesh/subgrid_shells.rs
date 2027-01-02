// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Preserving wholly sub-grid closed shells during source watertight cleanup
//! (`#14988`), and grouping faces of a strictly closed mesh into edge-connected
//! shell components.

use crate::mesh::Mesh;

/// Bounded `EdgeLedger` peel passes before falling back to linear whole-mesh
/// component grouping. Prevents quadratic `Theta(N^2)` peeling on deep banded
/// sliver walls while keeping normal meshes on the `O(|slivers|)` fast path.
const MAX_PEEL_PASSES: usize = 4;

#[cfg(test)]
thread_local! {
    /// Deterministic peel-pass counter for verifying bounded linear work.
    static SUBGRID_PEEL_PASSES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn is_strict_closed(mesh: &Mesh) -> bool {
    crate::exact_topology::strict_closed_mesh(mesh)
}

impl Mesh {
    /// A shell with no surviving triangles leaves no open edges for the
    /// usual repair to detect. Keep its faces without bypassing repair of
    /// ordinary slivers in other shells of the same product.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in crate::mesh) fn keep_subgrid_shells(&self, stay: &mut [bool], slivers: &mut Vec<u32>) {
        use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, VertexKey};

        if slivers.len() < 2 {
            return;
        }
        if slivers.len() == stay.len() {
            if is_strict_closed(self) {
                stay.fill(true);
                slivers.clear();
            }
            return;
        }
        // Peel slivers with open edges via EdgeLedger (O(|slivers|)); cap
        // passes so deep banded sliver runs fall back to O(F) components.
        let (faces, _) = self.indices.as_chunks::<3>();
        let mut cand = slivers.clone();
        let mut subset = Vec::with_capacity(cand.len() * 3);
        for _ in 0..MAX_PEEL_PASSES {
            if cand.len() < 2 {
                return;
            }
            #[cfg(test)]
            SUBGRID_PEEL_PASSES.with(|c| c.set(c.get() + 1));
            subset.clear();
            for &f in &cand {
                subset.extend_from_slice(&faces[f as usize]);
            }
            let ledger = EdgeLedger::build_raw(
                &self.positions,
                &subset,
                VertexKey::BitsZeroFolded,
                Degenerate::Reject,
            );
            if ledger.rejected() || !ledger.each_direction_once() {
                return;
            }
            if ledger.strictly_paired() {
                if is_strict_closed(self) {
                    for &f in &cand {
                        stay[f as usize] = true;
                    }
                    slivers.retain(|&f| !stay[f as usize]);
                }
                return;
            }
            let before = cand.len();
            cand.retain(|&f| {
                let [a, b, c] = faces[f as usize].map(|i| {
                    let b = i as usize * 3;
                    bits_zero_folded([self.positions[b], self.positions[b + 1], self.positions[b + 2]])
                });
                [(a, b), (b, c), (c, a)]
                    .into_iter()
                    .all(|(u, v)| ledger.directed_uses(u, v) == (1, 1))
            });
            if cand.len() == before {
                return;
            }
        }
        if cand.len() < 2 || !is_strict_closed(self) {
            return;
        }
        let Some(mut sets) = self.closed_face_components() else {
            stay.fill(true);
            slivers.clear();
            return;
        };
        let mut survives = vec![false; stay.len()];
        for (i, &keep) in (0_u32..).zip(stay.iter()) {
            if keep {
                survives[sets.find(i) as usize] = true;
            }
        }
        slivers.retain(|&i| {
            let drop_face = survives[sets.find(i) as usize];
            stay[i as usize] = !drop_face;
            drop_face
        });
    }

    /// Group the faces of an already strictly closed mesh by shared edges.
    /// A shared corner alone does not join two solids.
    #[inline(never)]
    pub(crate) fn closed_face_components(&self) -> Option<crate::union_find::UnionFind> {
        use crate::mesh_check::bits_zero_folded;
        use crate::union_find::UnionFind;
        use rustc_hash::FxHashMap;

        let (faces, _) = self.indices.as_chunks::<3>();
        if faces.len() > (u32::MAX as usize) / 3 {
            return None;
        }
        let mut vids: FxHashMap<[u32; 3], u32> = FxHashMap::default();
        let mut vid_of = |i: u32| -> u32 {
            let start = i as usize * 3;
            let key = bits_zero_folded([0, 1, 2].map(|k| self.positions[start + k]))
                .map(|v| v as u32);
            let next = vids.len() as u32;
            *vids.entry(key).or_insert(next)
        };
        let mut sets = UnionFind::new(faces.len());
        let mut open: FxHashMap<(u32, u32), u32> = FxHashMap::default();
        for (i, face) in (0_u32..).zip(faces) {
            let [a, b, c] = face.map(&mut vid_of);
            for (from, to) in [(a, b), (b, c), (c, a)] {
                if let Some(other) = open.remove(&(to, from)) {
                    sets.union(i, other);
                } else {
                    open.insert((from, to), i);
                }
            }
        }
        Some(sets)
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_PEEL_PASSES, SUBGRID_PEEL_PASSES};
    use crate::exact_topology::strict_closed_mesh;
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
    use crate::mesh::Mesh;

    /// Closed unit-square prism with `bands` side strips of height `2^-17`
    /// (`< SNAP_GRID`) and ordinary end caps (`4` surviving cap tris + `8 * bands`
    /// side slivers). Only the end rims expose open edges in the sliver subset.
    fn banded_prism(bands: usize) -> Mesh {
        let h = 2.0_f32.powi(-17);
        let mut positions = Vec::with_capacity((bands + 1) * 12);
        for k in 0..=bands {
            let z = k as f32 * h;
            for [x, y] in [[0.0_f32, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]] {
                positions.extend_from_slice(&[x, y, z]);
            }
        }
        let mut indices = Vec::with_capacity((bands * 8 + 4) * 3);
        // Bottom cap (outward -Z)
        indices.extend_from_slice(&[0, 3, 2, 0, 2, 1]);
        // Side bands
        for k in 0..bands {
            let lo = (k * 4) as u32;
            let hi = ((k + 1) * 4) as u32;
            for s in 0..4_u32 {
                let n = (s + 1) % 4;
                indices.extend_from_slice(&[lo + s, lo + n, hi + n, lo + s, hi + n, hi + s]);
            }
        }
        // Top cap (outward +Z)
        let top = (bands * 4) as u32;
        indices.extend_from_slice(&[top, top + 1, top + 2, top, top + 2, top + 3]);
        let mut mesh = Mesh::new();
        mesh.positions = positions;
        mesh.indices = indices;
        mesh
    }

    #[test]
    fn banded_prism_peel_work_is_bounded_linear_14988() {
        for bands in [64_usize, 256] {
            let prism = banded_prism(bands);
            assert!(strict_closed_mesh(&prism));
            let total = prism.triangle_count();
            let side_count = bands * 8;
            assert_eq!(total, side_count + 4);

            // Caps at indices 0..2 and (total-2)..total survive; all side bands are slivers.
            let mut stay = vec![false; total];
            stay[0] = true;
            stay[1] = true;
            stay[total - 2] = true;
            stay[total - 1] = true;
            let mut slivers: Vec<u32> = (2..(total - 2) as u32).collect();

            SUBGRID_PEEL_PASSES.with(|c| c.set(0));
            prism.keep_subgrid_shells(&mut stay, &mut slivers);
            let passes = SUBGRID_PEEL_PASSES.with(|c| c.get());
            assert_eq!(
                passes, MAX_PEEL_PASSES,
                "banded prism ({bands} bands) must hit constant peel cap, not Theta(N)"
            );
            assert_eq!(
                slivers.len(),
                side_count,
                "none of the banded prism's side slivers belong to an all-sliver shell"
            );
        }
    }

    #[test]
    fn banded_prism_beside_subgrid_strip_keeps_only_strip_in_bounded_passes_14988() {
        let bands = 64_usize;
        let mut combined = banded_prism(bands);
        let prism_tris = combined.triangle_count();
        let strip = tris_to_mesh(&box_mesh([2.0, 0.0, 0.0], [3.0, 8e-6, 4e-6]));
        let strip_tris = strip.triangle_count();
        combined.merge(&strip);
        assert!(strict_closed_mesh(&combined));

        let total = combined.triangle_count();
        let mut stay = vec![false; total];
        stay[0] = true;
        stay[1] = true;
        stay[prism_tris - 2] = true;
        stay[prism_tris - 1] = true;
        let mut slivers: Vec<u32> = (2..(prism_tris - 2) as u32)
            .chain((prism_tris as u32)..(total as u32))
            .collect();

        SUBGRID_PEEL_PASSES.with(|c| c.set(0));
        combined.keep_subgrid_shells(&mut stay, &mut slivers);
        let passes = SUBGRID_PEEL_PASSES.with(|c| c.get());
        assert_eq!(passes, MAX_PEEL_PASSES);
        assert_eq!(slivers.len(), bands * 8, "prism side slivers stay droppable");
        assert!(
            stay[prism_tris..total].iter().all(|&kept| kept),
            "separate wholly-subgrid strip ({strip_tris} tris) must be preserved"
        );
    }
}
