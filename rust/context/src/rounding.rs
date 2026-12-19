// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What massing may lose when it is emitted as f32. All lengths here are metres.

use crate::plan_check::rings_hold;

/// Scratch memory for one check.
const MAX_CHECK_BYTES: usize = 256 * 1024 * 1024;

pub(crate) const TOO_FAR: &str = "geometry is too far from its origin for its detail to survive f32 coordinates";

/// `p` as it is drawn, relative to `origin`.
pub(crate) fn rounded<const N: usize>(p: [f64; N], origin: [f64; 3]) -> [f64; N] {
    std::array::from_fn(|k| f64::from((p[k] - origin[k]) as f32))
}

/// The largest distance along each axis that rounding moves any of the points.
pub(crate) fn movement<const N: usize>(points: impl IntoIterator<Item = [f64; N]>, origin: [f64; 3]) -> [f64; N] {
    points.into_iter().fold([0.0; N], |most, p| {
        let drawn = rounded(p, origin);
        std::array::from_fn(|k| most[k].max((drawn[k] - (p[k] - origin[k])).abs()))
    })
}

/// Refuse open rings that lose an opening, a slit or their own area once drawn.
pub(crate) fn rings_survive(rings: &[&[[f64; 2]]], origin: [f64; 3]) -> Result<(), String> {
    let moved = movement(rings.iter().copied().flatten().copied(), origin);
    let local: Vec<Vec<[f64; 2]>> =
        rings.iter().map(|r| r.iter().map(|p| [p[0] - origin[0], p[1] - origin[1]]).collect()).collect();
    let drawn: Vec<Vec<[f64; 2]>> = rings.iter().map(|r| r.iter().map(|&p| rounded(p, origin)).collect()).collect();
    match rings_hold(&local, &drawn, moved, MAX_CHECK_BYTES) {
        Ok(true) => Ok(()),
        Ok(false) => Err(TOO_FAR.into()),
        Err(_) => Err("polygon is too complex to check".into()),
    }
}
