// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Orienting a welded mesh (`mesh_compact_weld.rs`): what each welded vertex stores.
//!
//! The renderer shades a face by its screen-space derivative normal and orients
//! that normal's SIGN by the vertex normal (`main.wgsl.ts`). Where derivatives
//! are unreliable (sub-pixel or grazing triangles) the sign follows the vertex
//! normal alone, so the compact path must hand the shader the same vertex
//! normal the bucket path does: the oct code of the triangle's own authored
//! corner normals. A welded vertex stores ONE corner's code, and its low bit
//! (`FLAT_MODE`) says how the triangles it leads read it:
//!
//! - flat-normal triangles (three equal corner codes, almost every BIM face)
//!   are led by a vertex that stores their code with the bit set, so the
//!   shader takes that code for the whole triangle: across a hard edge each
//!   face keeps its own normal on a shared vertex;
//! - smooth triangles (corner codes differ) weld only with corners of the same
//!   code, with the bit clear, so their interpolated normal is the bucket's.
//!
//! Triangles keep their source corner order (a rotation would change the GPU's
//! depth interpolation, and with it how ties between coincident faces fall), so
//! the FIRST corner leads: a flat triangle whose first corner's welded vertex
//! cannot lead it points that corner at a lead vertex of its position and code.

use super::super::super::MeshDataJs;
use super::super::Refusal;
use super::round_half_up;
use super::{Scratch, FLAT_MODE};

/// The renderer's `octEncode` (quantize.ts), packed `(bx << 8) | by`.
pub(in super::super) fn oct_encode(nx: f64, ny: f64, nz: f64) -> u16 {
    let l1 = nx.abs() + ny.abs() + nz.abs();
    let (mut ox, mut oy) = (0.0, 0.0);
    if l1 >= 1e-12 {
        ox = nx / l1;
        oy = ny / l1;
        if nz < 0.0 {
            let tx = (1.0 - oy.abs()) * if ox >= 0.0 { 1.0 } else { -1.0 };
            let ty = (1.0 - ox.abs()) * if oy >= 0.0 { 1.0 } else { -1.0 };
            ox = tx;
            oy = ty;
        }
    }
    let to_byte = |v: f64| -> u16 { round_half_up((v * 0.5 + 0.5) * 255.0).clamp(0.0, 255.0) as u16 };
    (to_byte(ox) << 8) | to_byte(oy)
}

/// A triangle's three corners share one code.
#[inline]
fn is_flat(c: [u16; 3]) -> bool {
    c[0] == c[1] && c[1] == c[2]
}

/// Where a source vertex is welded.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Place {
    /// Its position's shared vertex.
    #[default]
    Shared,
    /// A vertex of its position and code, interpolated: a corner of a smooth triangle at a position
    /// whose corners disagree.
    Smooth,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Corner {
    place: Place,
    /// A corner of a smooth (non-flat) triangle.
    smooth: bool,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Position {
    /// The first referenced corner's code; `mixed` once another one differs.
    code: Option<u16>,
    mixed: bool,
    /// A referenced corner belongs to a smooth triangle.
    smooth: bool,
    /// The code a mixed position's shared vertex stores: the majority vote (Boyer-Moore, `votes`) of
    /// the flat triangles whose first corner it is.
    chosen: Option<u16>,
    votes: u32,
    /// The first source vertex's code: what an unreferenced position stores.
    fallback: u16,
}

impl Position {
    fn note(&mut self, code: u16) {
        match self.code {
            None => self.code = Some(code),
            Some(c) if c != code => self.mixed = true,
            Some(_) => {}
        }
    }
    /// The shared vertex interpolates: every corner shares one code and some are smooth.
    fn interpolated(&self) -> bool {
        !self.mixed && self.smooth
    }
    /// The code the shared vertex stores, once chosen.
    fn stored(&self) -> Option<u16> {
        if self.mixed {
            self.chosen
        } else {
            self.code
        }
    }
}

impl Scratch {
    /// The source triangle `t` as position nodes and corner codes, or `None` when two corners share
    /// a lattice node (the triangle is dropped). The caller checked the indices.
    #[inline]
    fn corners_of(&self, t: &[u32]) -> Option<([usize; 3], [usize; 3], [u16; 3])> {
        let v = [t[0] as usize, t[1] as usize, t[2] as usize];
        let p = v.map(|v| usize::from(self.remap[v]));
        if p[0] == p[1] || p[1] == p[2] || p[0] == p[2] {
            return None;
        }
        Some((v, p, v.map(|v| self.corner_codes[v])))
    }

    /// The shared vertex of position `p`: its code and mode.
    fn shared_vertex(&self, p: usize) -> (u16, bool) {
        let at = &self.positions[p];
        (at.stored().unwrap_or(at.fallback), !at.interpolated())
    }
}

/// Decide what every welded vertex stores (see the module docs), welding again when a smooth corner
/// needs a vertex of its own. Keeps the position weld in `first_nodes` / `first_remap` for lead vertices.
pub(super) fn orient(mesh: &MeshDataJs, s: &mut Scratch) -> Result<(), Refusal> {
    classify(mesh, s)?;
    choose_codes(mesh, s);
    if s.corners.iter().all(|c| c.place == Place::Shared) {
        for p in 0..s.nodes.len() {
            (s.codes[p], s.flat[p]) = s.shared_vertex(p);
        }
        s.first_nodes.clone_from(&s.nodes);
        s.first_remap.clone_from(&s.remap);
        return Ok(());
    }
    std::mem::swap(&mut s.nodes, &mut s.first_nodes);
    std::mem::swap(&mut s.remap, &mut s.first_remap);
    s.begin(mesh.positions.len() / 3);
    for v in 0..s.first_remap.len() {
        let p = usize::from(s.first_remap[v]);
        let q = s.first_nodes[p];
        let code = s.corner_codes[v];
        match s.corners[v].place {
            Place::Shared => {
                let (stored, flat) = s.shared_vertex(p);
                s.weld_vertex(q, p as u64, stored, flat)?;
            }
            Place::Smooth => s.weld_vertex(q, p as u64 | (code as u64) << 16 | SMOOTH_KEY, code, false)?,
        }
    }
    Ok(())
}

/// Key bits of a position's smooth and lead vertices: above any position key (three u16 offsets).
const SMOOTH_KEY: u64 = 1 << 48;
const LEAD_KEY: u64 = 2 << 48;

/// Corner codes, flat and smooth triangles, and what each position's corners share.
fn classify(mesh: &MeshDataJs, s: &mut Scratch) -> Result<(), Refusal> {
    let vertices = s.remap.len();
    s.corner_codes.clear();
    // The low bit becomes the mode when a record is written: codes that differ only there draw alike.
    s.corner_codes.extend(mesh.normals.chunks_exact(3).map(|n| oct_encode(n[0] as f64, n[1] as f64, n[2] as f64) & !FLAT_MODE));
    s.corners.clear();
    s.corners.resize(vertices, Corner::default());
    s.positions.clear();
    s.positions.resize(s.nodes.len(), Position::default());
    for v in (0..vertices).rev() {
        s.positions[usize::from(s.remap[v])].fallback = s.corner_codes[v];
    }
    for t in mesh.indices.chunks_exact(3) {
        if t.iter().any(|&i| i as usize >= vertices) {
            return Err(Refusal::IndexRange);
        }
        let Some((v, p, codes)) = s.corners_of(t) else { continue };
        let flat = is_flat(codes);
        for k in 0..3 {
            s.positions[p[k]].note(codes[k]);
            if !flat {
                s.corners[v[k]].smooth = true;
                s.positions[p[k]].smooth = true;
            }
        }
    }
    // A smooth corner at a position whose corners disagree gets a vertex of its own code.
    for v in 0..vertices {
        if s.corners[v].smooth && s.positions[usize::from(s.remap[v])].mixed {
            s.corners[v].place = Place::Smooth;
        }
    }
    Ok(())
}

/// The code each mixed position's shared vertex stores: the majority of the flat triangles whose
/// first corner it is (a code with more than half of them wins). Flat triangles it cannot lead get
/// lead vertices (`lead_vertex`).
fn choose_codes(mesh: &MeshDataJs, s: &mut Scratch) {
    for t in mesh.indices.chunks_exact(3) {
        let Some((v, p, codes)) = s.corners_of(t) else { continue };
        let at = &mut s.positions[p[0]];
        if !is_flat(codes) || s.corners[v[0]].place != Place::Shared || !at.mixed {
            continue;
        }
        if at.votes == 0 {
            (at.chosen, at.votes) = (Some(codes[0]), 1);
        } else if at.chosen == Some(codes[0]) {
            at.votes += 1;
        } else {
            at.votes -= 1;
        }
    }
}

/// The welded vertex a kept triangle's FIRST corner draws from (source vertices `v`, welded `r`). A
/// smooth triangle's is always interpolated (its corners never share a mixed position's vertex). A
/// flat one needs a vertex with the flat bit that stores its code, unless all three store it; else its
/// first corner moves to the lead vertex of its position and code, made on first use.
pub(super) fn lead_vertex(s: &mut Scratch, v: [usize; 3], r: [u16; 3]) -> Result<u16, Refusal> {
    let codes = v.map(|v| s.corner_codes[v]);
    let (code, first) = (codes[0], usize::from(r[0]));
    let leads = s.flat[first] && s.codes[first] == code;
    if !is_flat(codes) || leads || r.iter().all(|&n| s.codes[usize::from(n)] == code) {
        return Ok(r[0]);
    }
    let p = usize::from(s.first_remap[v[0]]);
    let node = s.vertex_for(s.first_nodes[p], p as u64 | (code as u64) << 16 | LEAD_KEY, code, true)?;
    s.lead_refs.push((node, v[0] as u32));
    Ok(node)
}
