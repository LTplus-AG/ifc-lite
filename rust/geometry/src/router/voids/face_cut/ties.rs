// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Flush contacts, decided once and the same way for every face.
//!
//! Openings are authored flush all the time: a door on the floor line, a
//! recess ending on another recess. Read literally, such a contact leaves a
//! skin or a crack. Here the cutter counts as grown by an infinitesimal amount
//! `t`: each of its planes moves outward by `t`, and its edges and corners
//! move with them. Whatever is in contact is decided by where that growth takes
//! it; no coordinate is changed. A growth that runs along the contact decides
//! nothing, and the cut is refused.
//!
//! What is a contact is for [`super::gate`] to say; nothing is measured here.

use super::gate::{Band, Side};
use super::{Edge, Face, Refuse, Seam, Solid};
use crate::math::v3::{add, cross, dot, norm, scale, sub, V3};
use rustc_hash::{FxHashMap, FxHashSet};

/// Rate below which a growth runs along a contact instead of across it.
const STILL: f64 = 1.0e-6;

/// A cutter with the speed of its corners and edges per unit of growth.
pub(super) struct Growing<'a> {
    pub solid: &'a Solid,
    pub seams: Vec<Seam>,
    pub index: FxHashMap<Edge, u32>,
    corner_speed: Vec<Option<V3>>,
    edge_speed: Vec<Option<V3>>,
    pub convex: bool,
    pub band: Band,
    /// Host corners inside a cutter plane, and cutter corners outside a host
    /// plane, because those two faces are in contact.
    held: FxHashSet<(u32, u32)>,
    raised: FxHashSet<(u32, u32)>,
}

/// Speed of the line where planes `n1` and `n2` meet, across that line.
fn line_speed(n1: V3, n2: V3) -> Option<V3> {
    let c = 1.0 + dot(n1, n2);
    (c > 1.0e-6).then(|| scale(add(n1, n2), 1.0 / c))
}

/// Speed of the point where three or more planes meet: from the two and three
/// best-conditioned of them, and only if the others agree.
fn point_speed(normals: &[V3]) -> Option<V3> {
    let first = *normals.first()?;
    let widest = |score: &dyn Fn(V3) -> f64| {
        normals.iter().copied().max_by(|a, b| score(*a).total_cmp(&score(*b)))
    };
    let second = widest(&|n| norm(cross(first, n)))?;
    let speed = if norm(cross(first, second)) < 1.0e-6 {
        first
    } else {
        let axis = cross(first, second);
        let third = widest(&|n| dot(axis, n).abs())?;
        let det = dot(axis, third);
        if det.abs() < 1.0e-6 {
            line_speed(first, second)?
        } else {
            let sum = add(add(cross(second, third), cross(third, first)), axis);
            scale(sum, 1.0 / det)
        }
    };
    normals.iter().all(|&n| (dot(n, speed) - 1.0).abs() < 1.0e-3).then_some(speed)
}

impl<'a> Growing<'a> {
    /// `flush` are the pairs of a face of `host` and one of `solid` in contact.
    pub fn new(host: &Solid, flush: &[(u32, u32)], solid: &'a Solid, band: Band) -> Result<Self, Refuse> {
        let all: Vec<u32> = (0..solid.faces.len() as u32).collect();
        let own = super::reached(solid, &all, &solid.bounds, f64::INFINITY);
        let super::Reached { seams, index, .. } = own.ok_or(Refuse::Chain)?;
        let mut around: Vec<Vec<V3>> = vec![Vec::new(); solid.pts.len()];
        for s in &seams {
            for v in [s.ends.0, s.ends.1] {
                for f in [s.left, s.right] {
                    around[v as usize].push(solid.faces[f as usize].n);
                }
            }
        }
        let edge_speed = seams
            .iter()
            .map(|s| line_speed(solid.faces[s.left as usize].n, solid.faces[s.right as usize].n))
            .collect();
        let convex = solid
            .faces
            .iter()
            .all(|f| solid.pts.iter().all(|&p| dot(f.n, p) - f.d <= Band::at(p).along(f.n)));
        let corner_speed = around.iter().map(|n| point_speed(n)).collect();
        let (mut held, mut raised) = (FxHashSet::default(), FxHashSet::default());
        for &(f, g) in flush {
            held.extend(host.faces[f as usize].edges.iter().map(|e| (e.0, g)));
            raised.extend(solid.faces[g as usize].edges.iter().map(|e| (e.0, f)));
        }
        Ok(Self { solid, seams, index, corner_speed, edge_speed, convex, band, held, raised })
    }

    /// Whether host corner `v` at `p` is on the cutter's side of its face `g`.
    /// A corner on the plane is: the plane has grown past it.
    pub fn holds(&self, v: u32, p: V3, g: u32) -> Result<bool, Refuse> {
        let face = &self.solid.faces[g as usize];
        Ok(self.held.contains(&(v, g)) || self.band.side(p, dot(face.n, p) - face.d, face.stray, face.n)? != Side::Above)
    }

    /// Whether cutter corner `c` is outside the plane of host face `f`.
    pub fn above(&self, c: u32, f: u32, face: &Face) -> Result<bool, Refuse> {
        if self.raised.contains(&(c, f)) {
            return Ok(true);
        }
        let p = self.solid.pts[c as usize];
        match self.band.side(p, dot(face.n, p) - face.d, face.stray, face.n)? {
            Side::Contact => {}
            side => return Ok(side == Side::Above),
        }
        let rate = dot(face.n, self.corner_speed[c as usize].ok_or(Refuse::Tie)?);
        if rate.abs() < STILL {
            return Err(Refuse::Tie);
        }
        Ok(rate > 0.0)
    }

    /// Which way host edge `a -> b` passes cutter edge `k` (low to high end):
    /// the sign of `((b - a) x k) . (a - k0)`, and whether it was a contact.
    pub fn passes(&self, a: V3, b: V3, k: u32) -> Result<(bool, bool), Refuse> {
        let ends = self.seams[k as usize].ends;
        let (k0, k1) = (self.solid.pts[ends.0 as usize], self.solid.pts[ends.1 as usize]);
        let (e, k_dir) = (sub(b, a), sub(k1, k0));
        let across = cross(e, k_dir);
        let size = norm(across);
        if !(size > 1.0e-12 * norm(e) * norm(k_dir)) {
            return Err(Refuse::Tie);
        }
        let gap = dot(across, sub(a, k0)) / size;
        // Where the host edge is nearest to the cutter edge.
        let at = dot(cross(sub(k0, a), k_dir), across) / (size * size);
        let place = add(a, scale(e, at.clamp(0.0, 1.0)));
        // Both lines run between stored corners: neither strays from itself.
        match self.band.side(place, gap, 0.0, scale(across, 1.0 / size))? {
            Side::Contact => {}
            side => return Ok((side == Side::Above, false)),
        }
        let speed = self.edge_speed[k as usize].ok_or(Refuse::Tie)?;
        let rate = -dot(across, speed) / size;
        if rate.abs() < STILL {
            return Err(Refuse::Tie);
        }
        Ok((rate > 0.0, true))
    }
}
