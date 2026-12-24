// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Index validation, welding and removal of degenerate triangles.

use super::{mesh_position_weld::weld_impl, tjunction, Mesh};

/// Longest over shortest edge, above which a triangle is a collapse leftover.
const MAX_ASPECT: f64 = 1.0e5;

impl Mesh {
    /// Remove triangle indices that reference vertices beyond the positions array.
    /// This prevents panics from malformed IFC data (e.g. Revit exports with invalid indices).
    #[inline]
    pub fn validate_indices(&mut self) {
        let vertex_count = self.positions.len() / 3;
        if vertex_count == 0 {
            self.forget_plane_tags_unless(self.indices.len() < 3);
            self.indices.clear();
            return;
        }
        let original_len = self.indices.len();
        let mut kept = 0;
        for read in (0..original_len / 3 * 3).step_by(3) {
            let chunk = [self.indices[read], self.indices[read + 1], self.indices[read + 2]];
            if (chunk[0] as usize) < vertex_count
                && (chunk[1] as usize) < vertex_count
                && (chunk[2] as usize) < vertex_count {
                if kept != read { self.indices[kept..kept + 3].copy_from_slice(&chunk); }
                kept += 3;
            }
        }
        self.forget_plane_tags_unless(kept == original_len / 3 * 3);
        self.indices.truncate(kept);
        self.indices.shrink_to(original_len);
    }

    /// `plane_tags` are 1:1 with the triangles, so a compaction that dropped
    /// one leaves them describing other triangles (see `Mesh::plane_tags`).
    pub(super) fn forget_plane_tags_unless(&mut self, every_triangle_kept: bool) {
        if !every_triangle_kept {
            self.plane_tags = None;
        }
    }

    /// Drop triangles that collapsed into degenerate needles when the mesh was
    /// stored at f32 precision.
    ///
    /// At building-scale world coordinates (e.g. ~220 m) an f32 mantissa only
    /// resolves ~15 µm, so two genuinely-distinct vertices less than one ULP
    /// apart round to the *same* (or near-same) f32 value. The triangle that
    /// joined them becomes a zero-area sliver — and when its third vertex is far
    /// away, a long thin "fan" that visibly spans the model (the gross
    /// corruption seen on large georeferenced buildings).
    ///
    /// These slivers carry effectively no area, so the neighbouring triangles of
    /// the same face already cover the surface; removing them is visually
    /// lossless while eliminating the fans. The proper fix (local-frame / tiled
    /// vertex storage) keeps the vertices distinct in the first place; this is
    /// the backstop for meshes that still arrive degenerate.
    ///
    /// Conservative by design — only drops triangles that are *unambiguously*
    /// garbage: a bit-identical f32 vertex pair (exact zero area) or an aspect
    /// ratio (longest edge / shortest edge) above 1e5. Legitimate thin members
    /// (mullions, braces) sit far below that. Only `indices` change; the vertex
    /// buffer and per-vertex data are left intact, so the operation is
    /// deterministic and keeps vertex indices stable.
    ///
    /// The aspect test reads edge lengths only, so it also matches a genuine
    /// needle whose every edge is shared with a neighbour; dropping that one
    /// opens the mesh. The per-element funnel therefore calls
    /// [`Self::drop_degenerate_triangles_unless_closed`] (#8156).
    pub fn drop_degenerate_triangles(&mut self) {
        if self.indices.len() < 3 {
            return;
        }
        // #3988: compact only after a drop; bound retained capacity as before.
        let original_len = self.indices.len();
        let mut kept = 0;
        for read in (0..original_len / 3 * 3).step_by(3) {
            let tri = [self.indices[read], self.indices[read + 1], self.indices[read + 2]];
            if self.is_degenerate_triangle(tri) {
                continue;
            }
            if kept != read { self.indices[kept..kept + 3].copy_from_slice(&tri); }
            kept += 3;
        }
        self.forget_plane_tags_unless(kept == original_len / 3 * 3);
        self.indices.truncate(kept);
        self.indices.shrink_to(original_len);
    }

    /// [`Self::drop_degenerate_triangles`], except that a mesh whose every
    /// edge is used exactly once in each direction is left untouched (#8156).
    ///
    /// Every edge of such a mesh is shared, bit for bit, with a neighbour, so
    /// none of its triangles is an f32-collapse leftover that the neighbours
    /// already cover: removing any one of them opens its three edges. The
    /// incidence test also refuses bit-identical vertex pairs and exactly
    /// zero-area triangles, so a mesh carrying the collapse this backstop is for
    /// is not exempt. The same exemption guards the void-output hygiene
    /// (`clean_void_output`, #7292).
    pub fn drop_degenerate_triangles_unless_closed(&mut self) {
        // An incomplete trailing triangle is discarded as before (#3988).
        let candidate = !self.indices.len().is_multiple_of(3)
            || self
                .indices
                .chunks_exact(3)
                .any(|t| self.is_degenerate_triangle([t[0], t[1], t[2]]));
        if candidate && !crate::exact_topology::strict_closed_mesh(self) {
            self.drop_degenerate_triangles();
        }
        self.close_thin_gaps();
    }

    /// Close each ring of open edges that is no wider than the needles consolidation
    /// drops, whole or not at all, on the corners that are there.
    fn close_thin_gaps(&mut self) {
        use crate::math::v3;
        use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, Key3, VertexKey};
        let ledger = EdgeLedger::build(self, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
        // The missing side of an edge used once.
        let mut next: rustc_hash::FxHashMap<Key3, Option<Key3>> = Default::default();
        for (a, b, _) in ledger.unbalanced().filter(|&(a, b, _)| ledger.directed_uses(a, b) == (1, 0)) {
            next.entry(b).and_modify(|n| *n = None).or_insert(Some(a));
        }
        if next.len() < 3 {
            return;
        }
        let mut index: rustc_hash::FxHashMap<Key3, u32> = Default::default();
        for &i in &self.indices {
            let at = i as usize * 3;
            let Some(p) = self.positions.get(at..at + 3) else { return };
            let key = bits_zero_folded([p[0], p[1], p[2]]);
            if next.contains_key(&key) {
                index.entry(key).or_insert(i);
            }
        }
        let mut starts: Vec<Key3> = next.keys().copied().collect();
        starts.sort_unstable();
        let mut done: rustc_hash::FxHashSet<Key3> = Default::default();
        let mut added = Vec::new();
        for start in starts {
            if done.contains(&start) {
                continue;
            }
            let (mut ring, mut at) = (Vec::new(), start);
            let whole = loop {
                if !done.insert(at) || ring.len() == 64 {
                    break false;
                }
                ring.push(at);
                match next.get(&at) {
                    Some(Some(to)) if *to == start => break true,
                    Some(Some(to)) => at = *to,
                    _ => break false,
                }
            };
            if !whole || ring.len() < 3 {
                continue;
            }
            let ids: Vec<u32> = ring.iter().map(|key| index[key]).collect();
            let p: Vec<[f64; 3]> = ids.iter().map(|&i| tjunction::pos_of(self, i)).collect();
            let n = p.len();
            let (mut far, mut length) = ((0, 0), 0.0);
            for i in 0..n {
                for j in i + 1..n {
                    let d = v3::dist(p[i], p[j]);
                    if d > length {
                        (far, length) = ((i, j), d);
                    }
                }
            }
            let along: Vec<f64> = (0..n)
                .map(|i| (0..3).map(|k| (p[i][k] - p[far.0][k]) * (p[far.1][k] - p[far.0][k])).sum::<f64>() / (length * length))
                .collect();
            let width = (0..n).map(|i| tjunction::height(p[far.0], p[far.1], p[i]).unwrap_or(0.0)).fold(0.0, f64::max);
            if !(crate::kernel::mesh_bridge::SNAP_GRID..length / 8192.0).contains(&width) {
                continue;
            }
            // Walk both sides from one end to the other and take the nearer corner.
            let one: Vec<usize> = (far.0..=far.1).collect();
            let two: Vec<usize> = (far.1..=far.0 + n).rev().map(|i| i % n).collect();
            let (mut i, mut j) = (0, 0);
            while i + 1 < one.len() || j + 1 < two.len() {
                let first = j + 1 == two.len() || (i + 1 < one.len() && along[one[i + 1]] <= along[two[j + 1]]);
                let t = if first { i += 1; [one[i - 1], one[i], two[j]] } else { j += 1; [one[i], two[j], two[j - 1]] };
                if t[0] != t[1] && t[1] != t[2] && t[2] != t[0] {
                    added.extend(t.map(|k| ids[k]));
                }
            }
        }
        if !added.is_empty() {
            self.plane_tags = None;
            self.indices.extend(added);
        }
    }

    /// The backstop's test: an out-of-range index, a bit-identical f32 vertex
    /// pair (exact zero area), or a longest/shortest edge ratio above 1e5.
    pub(crate) fn is_degenerate_triangle(&self, t: [u32; 3]) -> bool {
        self.is_collapsed_or_longer_than(t, MAX_ASPECT)
    }

    fn is_collapsed_or_longer_than(&self, [ia, ib, ic]: [u32; 3], max_aspect: f64) -> bool {
        let vertex_count = self.positions.len() / 3;
        // Guard before indexing positions; invalid triangles are dropped.
        if [ia, ib, ic].iter().any(|&i| i as usize >= vertex_count) {
            return true;
        }
        let at = |i: u32| -> [f32; 3] {
            let i = i as usize * 3;
            [self.positions[i], self.positions[i + 1], self.positions[i + 2]]
        };
        let (pa, pb, pc) = (at(ia), at(ib), at(ic));
        // Bit-identical f32 vertex pair → exact zero-area collapse.
        let bits = |p: [f32; 3]| p.map(f32::to_bits);
        if bits(pa) == bits(pb) || bits(pb) == bits(pc) || bits(pa) == bits(pc) {
            return true;
        }
        let dist = |a: [f32; 3], b: [f32; 3]| -> f64 {
            (0..3).map(|k| (a[k] as f64 - b[k] as f64).powi(2)).sum::<f64>().sqrt()
        };
        let (e0, e1, e2) = (dist(pa, pb), dist(pb, pc), dist(pc, pa));
        let min_edge = e0.min(e1).min(e2);
        let max_edge = e0.max(e1).max(e2);
        // Catastrophic needles; bit-identical zero edges were handled above.
        min_edge > 0.0 && max_edge / min_edge > max_aspect
    }

    /// Whether a later cleanup may drop triangle `t` of this mesh in metres: the
    /// aspect test above, or a height below the grid of [`Self::clean_degenerate`].
    /// Both limits are doubled, because placing the mesh rounds its corners again.
    pub(crate) fn a_cleanup_may_drop(&self, t: [u32; 3]) -> bool {
        self.is_collapsed_or_longer_than(t, 0.5 * MAX_ASPECT) || {
            let [a, b, c] = t.map(|i| tjunction::pos_of(self, i));
            tjunction::height(a, b, c)
                .is_none_or(|h| h < 2.0 * crate::kernel::mesh_bridge::SNAP_GRID)
        }
    }

    /// Weld vertices that share a position, regardless of normal.
    ///
    /// Returns a new mesh where vertices at the same position (within
    /// `position_eps`) collapse to one canonical vertex; the welded
    /// vertex's normal is the sum of contributing normals, re-normalized
    /// (or a neutral up-Z `(0, 0, 1)` default if the sum is degenerate,
    /// e.g. exactly opposing normals cancelling out).
    /// Triangles that collapse to a degenerate edge or point are dropped.
    ///
    /// **Use this when you need a topologically connected, manifold-
    /// candidate mesh** — volume queries, CSG operands, watertight
    /// checks, mesh repair pipelines. Shading at sharp corners gets
    /// averaged.
    ///
    /// `position_eps` is the bucket size in metres (1 µm is a safe
    /// default for IFC).
    pub fn welded_by_position(&self, position_eps: f32) -> Mesh {
        weld_impl(self, position_eps)
    }

    /// Drop triangles whose perpendicular height (= 2·area / longest edge) is
    /// below `h_eps` metres — i.e. genuinely-degenerate **collinear** slivers
    /// (three distinct but near-collinear vertices, zero area). These come from
    /// redundant collinear vertices in source brep faces / extrusion profiles
    /// triangulated as-is; vertex welding can't merge them (the vertices are
    /// distinct), so this catches them. At `h_eps` ≈ 15 µm — far below any real
    /// architectural feature — the dropped triangles carry no area, so the
    /// surrounding triangulation still covers the face (visually lossless).
    /// Only `indices` change.
    ///
    /// NOT watertight-preserving on its own: when the sliver's apex is a vertex
    /// the neighbours still use (an extrusion's side walls, the next brep face),
    /// dropping it leaves a T-junction (#5313). Use
    /// [`clean_degenerate_watertight`](Self::clean_degenerate_watertight) where
    /// the surface must stay closed.
    pub fn drop_thin_triangles(&mut self, h_eps: f64) {
        self.drop_thin_triangles_inner(h_eps, tjunction::Repair::None);
    }


    /// Mesh hygiene applied to every element mesh before it leaves the router.
    ///
    /// Restores the cleanup the pure-Rust pipeline lost when #1024 removed
    /// Manifold (which implicitly dropped degenerate output). Without it,
    /// redundant/near-collinear source vertices in faceted breps and extrusion
    /// profiles get triangulated into visible needle "spikes" and jagged
    /// silhouettes (the regression reported on large breps); BIMcollab and
    /// other viewers don't show them because they clean degenerates on import.
    ///
    /// Deliberately **does not weld vertices**: that is the source weld's job
    /// (`mesh_weld`, run from the placement appliers), and that weld keys on the
    /// quantized NORMAL too, so two facets meeting at a crease keep their own
    /// vertices and stay sharp (issue #846). Here we drop only
    /// the genuinely-degenerate triangles via
    /// [`drop_thin_triangles`](Self::drop_thin_triangles) below the kernel's
    /// reconcile grid (`1/65536 ≈ 15.3 µm`): coincident-pair needles (area 0)
    /// and collinear slivers (three distinct near-collinear vertices). The grid
    /// is the kernel's own representable resolution, so sub-grid triangles are
    /// degenerate by definition; measured triangle counts are flat from
    /// 10–50 µm and only start touching real geometry at ~100 µm (6.5× higher),
    /// confirming nothing real lives in that band. Positions/normals are left
    /// untouched, so it is visually lossless and bit-deterministic.
    ///
    /// The 15.3 µm threshold is most precise when applied in a small-magnitude
    /// (element-local) frame, where f32 positions resolve well below it — which
    /// the tessellation chokepoints honour (they clean *before* world
    /// placement). The void-cut output is cleaned in world coordinates (the cut
    /// runs there), so on a model georeferenced a few hundred metres to ~10 km
    /// from origin — below the RTC re-basing threshold — the f32 grid at that
    /// magnitude approaches the threshold and the margin near opening seams
    /// erodes slightly; the `longest <= 0` guard still catches full collapse at
    /// extreme scale. NaN/Inf triangles are kept (the comparison is false),
    /// i.e. non-finite geometry is left for upstream to handle, never dropped.
    pub fn clean_degenerate(&mut self) {
        // The kernel's canonical reconcile grid (power-of-two for
        // bit-determinism). Sub-grid triangles are below kernel resolution.
        self.drop_thin_triangles(crate::kernel::mesh_bridge::SNAP_GRID);
    }

    /// Cheap probe for the canonical cleanup, so void outputs without slivers
    /// avoid topology hashing and rollback snapshots.
    pub(crate) fn needs_degenerate_cleanup(&self) -> bool {
        if !self.indices.len().is_multiple_of(3) { return true; }
        let count = self.positions.len() / 3;
        self.indices.chunks_exact(3).any(|t| {
            if t.iter().any(|&i| i as usize >= count) { return true; }
            let [a,b,c] = [t[0],t[1],t[2]].map(|i| tjunction::pos_of(self,i));
            tjunction::height(a,b,c).is_none_or(|h| h < crate::kernel::mesh_bridge::SNAP_GRID)
        })
    }

    /// Whether [`clean_degenerate`](Self::clean_degenerate) would leave a triangle:
    /// a mesh of slivers has triangles, but no surface.
    pub(crate) fn has_surface(&self) -> bool {
        let count = self.positions.len() / 3;
        self.indices.chunks_exact(3).any(|t| {
            t.iter().all(|&i| (i as usize) < count) && {
                let [a, b, c] = [t[0], t[1], t[2]].map(|i| tjunction::pos_of(self, i));
                !tjunction::height(a, b, c).is_none_or(|h| h < crate::kernel::mesh_bridge::SNAP_GRID)
            }
        })
    }

    /// [`clean_degenerate`](Self::clean_degenerate) for source geometry and
    /// untextured void-cut output: drops the same slivers, then splits the triangle
    /// across each dropped sliver's long edge at the sliver's apex whenever a
    /// kept triangle still uses that apex and the split is representable
    /// (#5313). Void outputs additionally check exact closure before adopting
    /// cleanup (#7292). May append vertices (an apex copy carrying the
    /// split face's normal), so it is only for meshes with no parallel
    /// per-vertex array outside `Mesh` (the textured channel's UVs rule it out
    /// there). The router's source-hygiene chokepoints and untextured void-cut
    /// outputs use it (#7292); consumers with parallel buffers retain index-only
    /// cleanup and judge the result through their own closure gates.
    pub fn clean_degenerate_watertight(&mut self) {
        self.drop_thin_triangles_inner(crate::kernel::mesh_bridge::SNAP_GRID, tjunction::Repair::Watertight);
    }
}
