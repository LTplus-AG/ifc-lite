// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Welding one mesh onto its lattice window for the compact encoder
//! (`mesh_compact.rs`): quantize, merge the vertices that share a lattice
//! node, give every triangle a vertex that stores its authored normal
//! (`mesh_compact_orient.rs`), and remap the triangles.

use super::super::MeshDataJs;
use super::{Refusal, Q_MAX};

#[path = "mesh_compact_orient.rs"]
pub(super) mod orient;
use orient::{lead_vertex, orient, Corner, Position};

/// Share of a mesh's area that may collapse on the lattice before it stays on
/// the f32 path (the renderer's `MAX_COLLAPSED_AREA_FRACTION`, #9068).
const MAX_COLLAPSED_AREA_FRACTION: f64 = 0.01;

/// Share of a mesh's area whose face may flip or turn past 20° on the lattice (without
/// collapsing) before it stays on the f32 path (the renderer's `MAX_TURNED_AREA_FRACTION`,
/// #11444). The shader shades a face by its snapped normal: a Ø12 mm rebar collapses nothing on
/// the 1 mm lattice but turns at least 10% of its area past 20°; chamfered pieces stay under 5%.
const MAX_TURNED_AREA_FRACTION: f64 = 0.05;
/// cos² 20°, the turn `MAX_TURNED_AREA_FRACTION` counts (the renderer's `MIN_LATTICE_COS2`).
const MIN_LATTICE_COS2: f64 = 0.883_022_221_559_489_1;
/// Share of triangles with an edge distorted past 25% of its length (`MAX_DISTORTED_TRIANGLE_FRACTION`, #12879).
const MAX_DISTORTED_TRIANGLE_FRACTION: f64 = 0.23;
/// (0.25)², squared edge snap distortion threshold (`MAX_EDGE_SNAP_RATIO_SQ`).
const MAX_EDGE_SNAP_RATIO_SQ: f64 = 0.25 * 0.25;
/// Share of triangles with an edge distorted past 35% (`MAX_SEVERE_TRIANGLE_FRACTION`, #12879: 1 mm clearances).
const MAX_SEVERE_TRIANGLE_FRACTION: f64 = 0.15;
/// (0.35)², squared severe edge snap distortion threshold (`MAX_SEVERE_EDGE_SNAP_RATIO_SQ`).
const MAX_SEVERE_EDGE_SNAP_RATIO_SQ: f64 = 0.35 * 0.35;

/// Low bit of a record's oct code when set: a triangle whose FIRST vertex this is orients by that
/// vertex's normal alone (WGSL `@interpolate(flat)`, `main.wgsl.ts`); clear, by its three vertices'
/// normals interpolated, as the bucket path's per-corner records do. A flipped low bit moves the
/// normal by at most one code (under 0.8 degrees).
pub(super) const FLAT_MODE: u16 = 1;

/// `code` with its low bit set to `flat`.
#[inline]
pub(super) fn with_mode(code: u16, flat: bool) -> u16 {
    (code & !FLAT_MODE) | if flat { FLAT_MODE } else { 0 }
}

/// `round(x)` with ties up (JS `Math.round`), on the native `f64::floor`;
/// `f64::round` is a libm call in wasm.
#[inline]
pub(super) fn round_half_up(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Sort `order` by a strict total order `less`, in place (heapsort: O(n log n), no allocation).
///
/// A `slice::sort*` call here costs 8 KB of engine wasm: each comparator is its own instantiation
/// of the standard sort. A batch holds a few thousand rows at most, so this is not a hot path.
pub(super) fn sort_indices(order: &mut [u32], less: impl Fn(u32, u32) -> bool) {
    let sift_down = |order: &mut [u32], mut root: usize, end: usize| loop {
        let mut child = 2 * root + 1;
        if child >= end {
            break;
        }
        if child + 1 < end && less(order[child], order[child + 1]) {
            child += 1;
        }
        if !less(order[root], order[child]) {
            break;
        }
        order.swap(root, child);
        root = child;
    };
    let n = order.len();
    for root in (0..n / 2).rev() {
        sift_down(order, root, n);
    }
    for end in (1..n).rev() {
        order.swap(0, end);
        sift_down(order, 0, end);
    }
}

/// Reusable per-mesh scratch, so encoding a batch allocates once.
#[derive(Default)]
pub(super) struct Scratch {
    weld: WeldTable,
    /// Welded vertices: u16 offsets from the window.
    pub(super) nodes: Vec<[u16; 3]>,
    /// Per welded vertex: the oct code of the authored corner normal it stores (low bit not yet the mode).
    pub(super) codes: Vec<u16>,
    /// Per welded vertex: the triangles it leads take its normal alone (`FLAT_MODE`).
    pub(super) flat: Vec<bool>,
    /// Source vertex -> welded vertex.
    remap: Vec<u16>,
    /// Remapped triangles in source corner order, degenerate ones dropped; a first corner may draw
    /// from a lead vertex instead of its own (`lead_vertex`).
    pub(super) tris: Vec<u16>,
    /// (lead vertex, source vertex) for every first corner moved to a lead vertex.
    lead_refs: Vec<(u16, u32)>,
    /// Per source vertex: its normal's oct code, and what the orientation pass made of it.
    corner_codes: Vec<u16>,
    corners: Vec<Corner>,
    /// Per position node (the first weld): what its corners need.
    positions: Vec<Position>,
    /// The position weld, kept while the vertices are welded again.
    first_nodes: Vec<[u16; 3]>,
    first_remap: Vec<u16>,
}

/// Open-addressing map from lattice node to welded vertex, reset per mesh. A
/// hash-map entry per vertex cost four times the getter copy it replaces on
/// dense meshes; linear probing over a power-of-two table of plain u64 keys
/// does not.
#[derive(Default)]
struct WeldTable {
    keys: Vec<u64>,
    vals: Vec<u16>,
    mask: usize,
}

/// Slots that keep the load factor at or under one half for the most keys a mesh can insert.
const MAX_SLOTS: usize = 1 << 17;

/// No key reaches this: a position key is three u16 offsets, a split key a position index, a code
/// and a 2-bit variant.
const EMPTY_KEY: u64 = u64::MAX;

impl WeldTable {
    fn reset(&mut self, vertices: usize) {
        // A mesh inserts at most two keys per source vertex (its welded vertex, a lead vertex) and at
        // most `Q_MAX` + 1 in all (`vertex_for` refuses the mesh there), so the table stops growing at
        // twice that: a huge mesh that is certain to be refused costs no more.
        let cap = (vertices * 4).next_power_of_two().clamp(64, MAX_SLOTS);
        self.keys.clear();
        self.keys.resize(cap, EMPTY_KEY);
        if self.vals.len() < cap {
            self.vals.resize(cap, 0);
        }
        self.mask = cap - 1;
    }

    /// The value stored for `key`, inserting `next` when absent.
    #[inline]
    fn get_or_insert(&mut self, key: u64, next: u16) -> u16 {
        let mut i = (key.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as usize & self.mask;
        loop {
            let k = self.keys[i];
            if k == key {
                return self.vals[i];
            }
            if k == EMPTY_KEY {
                self.keys[i] = key;
                self.vals[i] = next;
                return next;
            }
            i = (i + 1) & self.mask;
        }
    }
}

impl Scratch {
    pub(super) fn append_lod_normals(&self, mesh: &MeshDataJs, output: &mut Vec<f32>) {
        let start = output.len();
        output.resize(start + 3 * self.nodes.len(), f32::INFINITY);
        for &index in mesh.indices.chunks_exact(3).flatten() {
            let vertex = index as usize;
            let at = start + 3 * usize::from(self.remap[vertex]);
            let authored = &mesh.normals[3 * vertex..3 * vertex + 3];
            if authored < &output[at..at + 3] {
                output[at..at + 3].copy_from_slice(authored);
            }
        }
        for &(node, vertex) in &self.lead_refs {
            let at = start + 3 * usize::from(node);
            let authored = &mesh.normals[3 * vertex as usize..3 * vertex as usize + 3];
            if authored < &output[at..at + 3] {
                output[at..at + 3].copy_from_slice(authored);
            }
        }
    }

    /// Slots the weld table currently holds.
    #[cfg(test)]
    pub(super) fn weld_slots(&self) -> usize {
        self.weld.keys.len()
    }

    fn begin(&mut self, vertices: usize) {
        self.weld.reset(vertices);
        self.nodes.clear();
        self.codes.clear();
        self.flat.clear();
        self.remap.clear();
    }

    /// The welded vertex at lattice node `q` under `key`; a new one stores `code` and `flat`.
    #[inline]
    fn vertex_for(&mut self, q: [u16; 3], key: u64, code: u16, flat: bool) -> Result<u16, Refusal> {
        // At most `Q_MAX` welded vertices (checked below), so `next` fits a u16.
        let next = self.nodes.len();
        let slot = self.weld.get_or_insert(key, next as u16);
        if slot as usize == next {
            if next == Q_MAX as usize {
                return Err(Refusal::WeldedVertices);
            }
            self.nodes.push(q);
            self.codes.push(code);
            self.flat.push(flat);
        }
        Ok(slot)
    }

    /// Weld the next source vertex (see `vertex_for`).
    #[inline]
    fn weld_vertex(&mut self, q: [u16; 3], key: u64, code: u16, flat: bool) -> Result<(), Refusal> {
        let slot = self.vertex_for(q, key, code, flat)?;
        self.remap.push(slot);
        Ok(())
    }
}

/// Weld and quantize one mesh into `s` against `window` (lattice steps), or
/// the refusal. The caller checked that normals are per vertex.
pub(super) fn weld_mesh(mesh: &MeshDataJs, window: [i64; 3], step: f64, s: &mut Scratch) -> Result<(), Refusal> {
    s.begin(mesh.positions.len() / 3);
    s.tris.clear();
    s.lead_refs.clear();
    let o = mesh.origin;
    let inv = 1.0 / step; // a power of two: exact
    for p in mesh.positions.chunks_exact(3) {
        let mut q = [0u16; 3];
        for axis in 0..3 {
            // The f64 `origin + position` is the frame coordinate, and it is rounded to its absolute
            // lattice node BEFORE the window is subtracted (in integers): a point shared by meshes with
            // different origins or windows lands on one node.
            // Checked: a saturated `as i64` minus a negative window overflows (see `cell_window`).
            let node = (round_half_up((o[axis] + p[axis] as f64) * inv) as i64).checked_sub(window[axis]);
            // Defensive: `cell_window` admitted the bounds through this same expression.
            let Some(node) = node.filter(|n| (0..=Q_MAX).contains(n)) else {
                return Err(Refusal::Extent);
            };
            q[axis] = node as u16;
        }
        let key = q[0] as u64 | (q[1] as u64) << 16 | (q[2] as u64) << 32;
        s.weld_vertex(q, key, 0, true)?;
    }
    orient(mesh, s)?;
    triangles(mesh, step, s)
}

/// Remap the triangles in source corner order (each led by its first corner, `lead_vertex`), dropping
/// those with a repeated lattice node, and refuse a mesh the lattice collapses, crumples or
/// distorts (#9068, #11444, #12879) or leaves without a triangle. `step` is the lattice step in metres.
fn triangles(mesh: &MeshDataJs, step: f64, s: &mut Scratch) -> Result<(), Refusal> {
    let p = &mesh.positions;
    let mut rim_segments = Vec::new(); // at most 64: a scan is cheaper than a hash
    let (mut area, mut collapsed, mut turned) = (0.0f64, 0.0f64, 0.0f64);
    let (mut tris, mut distorted_tris, mut severe_tris) = (0usize, 0usize, 0usize);
    for t in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (t[0] as usize, t[1] as usize, t[2] as usize);
        if a >= s.remap.len() || b >= s.remap.len() || c >= s.remap.len() {
            return Err(Refusal::IndexRange);
        }
        let corner = |i: usize, axis: usize| p[i * 3 + axis] as f64;
        let u = [corner(b, 0) - corner(a, 0), corner(b, 1) - corner(a, 1), corner(b, 2) - corner(a, 2)];
        let w = [corner(c, 0) - corner(a, 0), corner(c, 1) - corner(a, 1), corner(c, 2) - corner(a, 2)];
        let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        let tri_area = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        let r = [s.remap[a], s.remap[b], s.remap[c]];
        let [na, nb, nc] = r.map(|i| s.nodes[i as usize]);
        if tri_area > 0.0 {
            area += tri_area;
            tris += 1;
            let bc = [corner(c, 0) - corner(b, 0), corner(c, 1) - corner(b, 1), corner(c, 2) - corner(b, 2)];
            let tier = edge_distortion_tier(u, na, nb, step)
                .max(edge_distortion_tier(bc, nb, nc, step))
                .max(edge_distortion_tier(w, na, nc, step));
            if tier > 0 {
                distorted_tris += 1;
                if tier > 1 {
                    severe_tris += 1;
                }
            }
            match lattice_turn(&s.nodes, r, n, tri_area) {
                Turn::Collapsed => {
                    // A flattened rim quad contributes two triangles on the same
                    // lattice segment, even when different faces split vertices.
                    if (na != nb || na != nc) && (na == nb || na == nc || nb == nc) {
                        let other = if na == nb { nc } else { nb };
                        let segment = (na.min(other), na.max(other));
                        if rim_segments.len() >= 64 || rim_segments.contains(&segment) {
                            return Err(Refusal::Collapse);
                        }
                        rim_segments.push(segment);
                    }
                    collapsed += tri_area;
                }
                Turn::Turned => turned += tri_area,
                Turn::Kept => {}
            }
        }
        // Vertices split apart at one node are still one point: such a triangle covers nothing.
        if na != nb && nb != nc && na != nc {
            let first = lead_vertex(s, [a, b, c], r)?;
            s.tris.extend_from_slice(&[first, r[1], r[2]]);
        }
    }
    if collapsed > area * MAX_COLLAPSED_AREA_FRACTION {
        return Err(Refusal::Collapse);
    }
    if s.tris.is_empty() {
        return Err(Refusal::Empty);
    }
    // Counted under `Collapse` too: the lattice crumples it.
    if turned > area * MAX_TURNED_AREA_FRACTION {
        return Err(Refusal::Collapse);
    }
    // And so is a mesh whose millimetre detail or 1 mm clearance it distorts.
    if distorted_tris as f64 > tris as f64 * MAX_DISTORTED_TRIANGLE_FRACTION
        || severe_tris as f64 > tris as f64 * MAX_SEVERE_TRIANGLE_FRACTION
    {
        return Err(Refusal::Collapse);
    }
    Ok(())
}

/// Distortion tier of source edge `source` between lattice nodes `ni` and `nj`:
/// 0 = within 25%, 1 = past 25%, 2 = past 35%. The mesh origin cancels in both.
#[inline]
fn edge_distortion_tier(source: [f64; 3], ni: [u16; 3], nj: [u16; 3], step: f64) -> u8 {
    let (mut length, mut error) = (0.0f64, 0.0f64);
    for axis in 0..3 {
        let s = source[axis];
        let moved = (nj[axis] as i64 - ni[axis] as i64) as f64 * step - s;
        length += s * s;
        error += moved * moved;
    }
    if !(error > MAX_EDGE_SNAP_RATIO_SQ * length) {
        0
    } else if error > MAX_SEVERE_EDGE_SNAP_RATIO_SQ * length {
        2
    } else {
        1
    }
}

/// What a triangle's lattice nodes do to its face.
enum Turn {
    Kept,
    /// Flipped, or turned past `MIN_LATTICE_COS2` from the source face.
    Turned,
    /// Collinear: a zero integer cross product.
    Collapsed,
}

/// Triangle `a, b, c` on the lattice, against `source`, the source face's cross product, whose
/// length is `source_len`.
fn lattice_turn(nodes: &[[u16; 3]], [a, b, c]: [u16; 3], source: [f64; 3], source_len: f64) -> Turn {
    let (na, nb, nc) = (nodes[a as usize], nodes[b as usize], nodes[c as usize]);
    let d = |x: [u16; 3], y: [u16; 3], axis: usize| (x[axis] as i64 - y[axis] as i64) as f64;
    let u = [d(nb, na, 0), d(nb, na, 1), d(nb, na, 2)];
    let w = [d(nc, na, 0), d(nc, na, 1), d(nc, na, 2)];
    // Offsets are at most 65,535 steps, so the cross product is exact in f64 and a collapse is
    // exactly zero; the turn comparison itself is approximate.
    let q = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    let q_sq = q[0] * q[0] + q[1] * q[1] + q[2] * q[2];
    if q_sq == 0.0 {
        return Turn::Collapsed;
    }
    let turn = source[0] * q[0] + source[1] * q[1] + source[2] * q[2];
    if turn <= 0.0 || turn * turn < MIN_LATTICE_COS2 * source_len * source_len * q_sq {
        return Turn::Turned;
    }
    Turn::Kept
}

/// All four distortion thresholds must stay bit-identical to `packages/renderer/src/quantize.ts`.
#[cfg(test)]
#[test]
fn distortion_thresholds_match_renderer() {
    let ts = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/renderer/src/quantize.ts"));
    let read = |name: &str| -> f64 {
        let rest = ts.split_once(&format!("const {name} = ")).unwrap_or_else(|| panic!("missing {name}")).1;
        rest.split(';').next().unwrap().trim().parse::<f64>().unwrap()
    };
    let (r1, r2) = (read("MAX_EDGE_SNAP_RATIO"), read("MAX_SEVERE_EDGE_SNAP_RATIO"));
    assert_eq!(MAX_DISTORTED_TRIANGLE_FRACTION, read("MAX_DISTORTED_TRIANGLE_FRACTION"));
    assert_eq!(MAX_EDGE_SNAP_RATIO_SQ, r1 * r1);
    assert_eq!(MAX_SEVERE_TRIANGLE_FRACTION, read("MAX_SEVERE_TRIANGLE_FRACTION"));
    assert_eq!(MAX_SEVERE_EDGE_SNAP_RATIO_SQ, r2 * r2);
}

/// The renderer computes `Math.cos((20 * Math.PI) / 180) ** 2` (`quantize.ts`): the two stay bit for bit.
#[cfg(test)]
#[test]
fn min_lattice_cos2_is_the_renderers_20_degrees() {
    assert_eq!(MIN_LATTICE_COS2, 20f64.to_radians().cos().powi(2));
}
