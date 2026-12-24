// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What is near what: asked here, before anything is cut, and nowhere else.
//!
//! There is one rule. Two things are in contact when rounding explains the gap
//! AT that place, and apart from [`NEAR`] on. In between the cut would have to
//! guess whether a skin is material or rounding: the host is refused and cut
//! the other way.
//!
//! Faces that are parallel, or nearly, are compared over the area they SHARE. A
//! wall's far corners say nothing about an opening: on a wall turned by a hair
//! they are off its plane although the opening itself is flush.

use super::polygon::view;
use super::{Budget, Face, Refuse, Solid};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3::{dot, norm, scale, sub, V3};

/// From this distance on, one millimetre, two things are apart.
pub(in crate::router::voids) const NEAR: f64 = 1.0e-3;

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

/// Half a step of f32 at `x`: the rounding of that one coordinate. The steps
/// double at a power of two; the finer ones, towards zero, are read there.
fn rounding(x: f64) -> f64 {
    let x = x.abs() as f32;
    0.5 * f64::from(x - x.next_down())
}

/// How far storing them can have moved `a` and `b`, once at one place, from each
/// other along the unit direction `n`: both were rounded to f32, and the host may
/// have been put on the kernel grid, half a step at most. Each axis counts by its
/// share, so a model far out in x keeps its thin features in z.
pub(super) fn explained(a: V3, b: V3, n: V3) -> f64 {
    let moved = |k: usize| 0.5 * SNAP_GRID + rounding(a[k]) + rounding(b[k]);
    (0..3).map(|k| n[k].abs() * moved(k)).sum::<f64>() + AUTHORED
}

/// From where on a gap is one for certain. Some kilometres out, where a step of
/// f32 is a millimetre itself, it takes more than the rounding by as much again.
fn apart(explained: f64) -> f64 {
    NEAR.max(2.0 * explained)
}

/// Whether two things `gap` apart are at one place, where rounding explains no
/// more than `explained`. Refused when it is neither.
pub(super) fn one(gap: f64, explained: f64) -> Result<bool, Refuse> {
    match gap.abs() {
        gap if gap <= explained => Ok(true),
        gap if gap >= apart(explained) => Ok(false),
        _ => Err(Refuse::Unsure),
    }
}

/// Whether two points of a cut are the same point.
pub(super) fn same(a: V3, b: V3) -> Result<bool, Refuse> {
    let gap = sub(a, b);
    let size = norm(gap);
    one(size, explained(a, b, scale(gap, 1.0 / size.max(f64::MIN_POSITIVE))))
}

/// On which side the point `p` is, `height` from a plane along its unit normal
/// `n`, when the surfaces can be `stray` nearer or further than that.
pub(super) fn side(p: V3, height: f64, stray: f64, n: V3) -> Result<Side, Refuse> {
    let explained = explained(p, sub(p, scale(n, height)), n);
    match height.abs() {
        h if h + stray <= explained => Ok(Side::Contact),
        h if h - stray < apart(explained) => Err(Refuse::Unsure),
        _ if height > 0.0 => Ok(Side::Above),
        _ => Ok(Side::Below),
    }
}

/// The pairs of a face of `host`, out of `faces`, and a face of `cutter` that
/// are flush: in contact and looking the same way. Refused when it is not
/// certain for every pair how the two lie to each other.
pub(super) fn flush(host: &Solid, faces: &[u32], cutter: &Solid, budget: &Budget) -> Result<Vec<(u32, u32)>, Refuse> {
    budget.spend(faces.len(), cutter.faces.len())?;
    // A touched face is drawn anew over its outline alone, so it must be flat.
    let bent = |face: &Face| {
        let far = std::array::from_fn(|k| face.bounds.min[k].abs().max(face.bounds.max[k].abs()));
        face.stray > explained(far, far, face.n)
    };
    if cutter.faces.iter().chain(faces.iter().map(|&f| &host.faces[f as usize])).any(bent) {
        return Err(Refuse::Bent);
    }
    let mut pairs = Vec::new();
    for &f in faces {
        for (g, face) in cutter.faces.iter().enumerate() {
            let same_way = dot(host.faces[f as usize].n, face.n) > 0.0;
            if lie(&host.faces[f as usize], face)? == Some(Side::Contact) && same_way {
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
fn lie(f: &Face, g: &Face) -> Result<Option<Side>, Refuse> {
    if dot(f.n, g.n).abs() < PARALLEL {
        return Ok(None);
    }
    let axes = view(g.n);
    let w = 3 - axes[0] - axes[1];
    let lo = axes.map(|k| f.bounds.min[k].max(g.bounds.min[k]));
    let hi = axes.map(|k| f.bounds.max[k].min(g.bounds.max[k]));
    // Neighbours along an edge share only that: its corners decide.
    if (0..2).any(|k| hi[k] - lo[k] <= 0.5 * SNAP_GRID + 2.0 * rounding(lo[k]) + AUTHORED) {
        return Ok(None);
    }
    let mut all = None;
    for (x, y) in [(lo[0], lo[1]), (lo[0], hi[1]), (hi[0], lo[1]), (hi[0], hi[1])] {
        let mut p = [0.0; 3];
        (p[axes[0]], p[axes[1]]) = (x, y);
        p[w] = (g.d - g.n[axes[0]] * x - g.n[axes[1]] * y) / g.n[w];
        let side = side(p, dot(f.n, p) - f.d, f.stray + g.stray, f.n)?;
        if *all.get_or_insert(side) != side {
            return Err(Refuse::Unsure);
        }
    }
    Ok(all)
}
