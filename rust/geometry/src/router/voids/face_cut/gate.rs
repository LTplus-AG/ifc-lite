// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What is near what: asked here, before anything is cut, and nowhere else.
//!
//! A face can stray from its plane by what storing its corners explains, so a
//! distance measured to the plane is known only to within that. It is on one
//! side for certain, in contact for certain, or neither. Then the cut would
//! have to guess whether a skin is material or rounding, and is refused.
//!
//! Two faces that are parallel, or nearly, are compared over the area they
//! SHARE. A wall's far corners say nothing about an opening: on a wall turned
//! by a hair they leave the band although the opening itself is flush.

use super::polygon::view;
use super::{Budget, Face, Refuse, Solid};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::aabb::Aabb3;
use crate::math::v3::{dot, scale, sub, V3};

/// Files write lengths to about this much.
const AUTHORED: f64 = 1.0e-6;

/// Cosine of the angle, about one degree, up to which two faces are compared
/// over the area they share. Steeper ones meet along a line, and there the
/// corners and edges say it all.
const PARALLEL: f64 = 0.999_8;

/// Where something is, seen from a plane and against its normal's direction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Side {
    Below,
    Contact,
    Above,
}

/// What storing a coordinate as large as `x` can have moved two surfaces that
/// were one. The host may have been put on the kernel grid, half a step at
/// most, and both are rounded to f32.
fn moved(x: f64) -> f64 {
    0.5 * SNAP_GRID + x.abs() * f64::from(f32::EPSILON)
}

/// Half a step of f32 at `x`: the rounding of that one coordinate. The steps
/// double at a power of two; the finer ones, towards zero, are read there.
fn rounding(x: f64) -> f64 {
    let x = x.abs() as f32;
    0.5 * f64::from(x - x.next_down())
}

/// What storing the two solids can have moved them anywhere on them, per axis.
/// A distance takes each axis's share of the direction measured, so a model far
/// out in x keeps its thin features in z.
///
/// This is the most that rounding explains, so what is further apart is apart.
/// An opening that reaches far past its wall widens it, though, and says
/// nothing about the place where the two meet. Contact is therefore what
/// rounding explains AT that place. Near the origin that stays under one grid
/// step in every direction: what the author left thicker is material.
#[derive(Clone, Copy, Debug)]
pub(super) struct Band([f64; 3]);

impl Band {
    pub fn over(a: &Aabb3, b: &Aabb3) -> Self {
        Self(std::array::from_fn(|k| {
            let far = [a.min[k], a.max[k], b.min[k], b.max[k]].iter().fold(0.0, |m: f64, x| m.max(x.abs()));
            moved(far)
        }))
    }

    /// The band of two solids that are nowhere further out than `p`.
    pub fn at(p: V3) -> Self {
        Self(p.map(moved))
    }

    /// The band for distances measured along the unit direction `n`.
    pub fn along(&self, n: V3) -> f64 {
        (0..3).map(|k| n[k].abs() * self.0[k]).sum::<f64>() + AUTHORED
    }

    /// Wider than the band of any direction: for broad phases only.
    pub fn reach(&self) -> f64 {
        self.0.iter().sum::<f64>() + AUTHORED
    }

    /// On which side the point `p` is, `height` from a plane along its unit
    /// normal `n`, when the surfaces can be `stray` nearer or further than that.
    pub fn side(&self, p: V3, height: f64, stray: f64, n: V3) -> Result<Side, Refuse> {
        let foot = sub(p, scale(n, height));
        let here = Self(std::array::from_fn(|k| 0.5 * SNAP_GRID + rounding(p[k]) + rounding(foot[k])));
        match height.abs() {
            h if h + stray <= here.along(n) => Ok(Side::Contact),
            h if h - stray <= self.along(n) => Err(Refuse::Unsure),
            _ if height > 0.0 => Ok(Side::Above),
            _ => Ok(Side::Below),
        }
    }

}

/// Whether two points of a cut are the same point.
pub(super) fn touching(a: V3, b: V3) -> bool {
    (0..3).all(|k| (a[k] - b[k]).abs() <= 1.5 * (moved(a[k].abs().max(b[k].abs())) + AUTHORED))
}

/// The pairs of a face of `host`, out of `faces`, and a face of `cutter` that
/// are flush: in contact and looking the same way. Refused when it is not
/// certain for every pair how the two lie to each other.
pub(super) fn flush(
    host: &Solid,
    faces: &[u32],
    cutter: &Solid,
    band: Band,
    budget: &Budget,
) -> Result<Vec<(u32, u32)>, Refuse> {
    budget.spend(faces.len(), cutter.faces.len())?;
    // A touched face is drawn anew over its outline alone, so it must be flat.
    let bent = |face: &Face| face.stray > Band::over(&face.bounds, &face.bounds).along(face.n);
    if cutter.faces.iter().chain(faces.iter().map(|&f| &host.faces[f as usize])).any(bent) {
        return Err(Refuse::Bent);
    }
    let mut pairs = Vec::new();
    for &f in faces {
        for (g, face) in cutter.faces.iter().enumerate() {
            let same_way = dot(host.faces[f as usize].n, face.n) > 0.0;
            if lie(&host.faces[f as usize], face, band)? == Some(Side::Contact) && same_way {
                pairs.push((f, g as u32));
            }
        }
    }
    Ok(pairs)
}

/// How `g` lies to `f` over the rectangle their boxes share: on the same side
/// at each of its corners, or it is not certain. Corners that differ say nothing
/// about the middle, where both faces can stray towards each other. `None` for
/// faces that share no area or are not parallel.
fn lie(f: &Face, g: &Face, band: Band) -> Result<Option<Side>, Refuse> {
    if dot(f.n, g.n).abs() < PARALLEL {
        return Ok(None);
    }
    let axes = view(g.n);
    let w = 3 - axes[0] - axes[1];
    let lo = axes.map(|k| f.bounds.min[k].max(g.bounds.min[k]));
    let hi = axes.map(|k| f.bounds.max[k].min(g.bounds.max[k]));
    // Neighbours along an edge share only that: its corners decide.
    if (0..2).any(|k| hi[k] - lo[k] <= band.reach()) {
        return Ok(None);
    }
    let mut all = None;
    for (x, y) in [(lo[0], lo[1]), (lo[0], hi[1]), (hi[0], lo[1]), (hi[0], hi[1])] {
        let mut p = [0.0; 3];
        (p[axes[0]], p[axes[1]]) = (x, y);
        p[w] = (g.d - g.n[axes[0]] * x - g.n[axes[1]] * y) / g.n[w];
        let side = band.side(p, dot(f.n, p) - f.d, f.stray + g.stray, f.n)?;
        if *all.get_or_insert(side) != side {
            return Err(Refuse::Unsure);
        }
    }
    Ok(all)
}
