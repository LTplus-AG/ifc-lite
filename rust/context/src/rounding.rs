// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What massing and earthworks may lose when they are emitted as f32. All
//! lengths here are metres.

use crate::plan_check::{first_overlap, rings_hold};

/// Thinnest triangle whose loss to f32 rounding matters. Clipping and ear
/// cutting leave thinner slivers, whose loss opens no visible gap.
const MIN_TRIANGLE_HEIGHT: f64 = 1e-3;

/// How far two faces may reach over each other: clipping noise, not a second surface.
const MAX_FACE_OVERLAP: f64 = 1e-3;

/// Scratch memory for one check.
const MAX_CHECK_BYTES: usize = 256 * 1024 * 1024;

pub(crate) const TOO_FAR: &str = "geometry is too far from its origin for its detail to survive f32 coordinates";

/// `p` as it is drawn, relative to `origin`.
pub(crate) fn rounded<const N: usize>(p: [f64; N], origin: [f64; 3]) -> [f64; N] {
    std::array::from_fn(|k| f64::from((p[k] - origin[k]) as f32))
}

/// Largest distance along one axis that rounding moves any of the points.
pub(crate) fn movement<const N: usize>(points: impl IntoIterator<Item = [f64; N]>, origin: [f64; 3]) -> f64 {
    points.into_iter().fold(0.0, |most, p| {
        let drawn = rounded(p, origin);
        (0..N).fold(most, |most, k| most.max((drawn[k] - (p[k] - origin[k])).abs()))
    })
}

/// Whether a triangle survives as f32 vertices relative to `origin`. `Ok(false)`
/// is a negligible sliver to leave out; a triangle that matters is refused when
/// rounding would collapse it or turn it over.
pub(crate) fn survives_f32(tri: [[f64; 3]; 3], origin: [f64; 3]) -> Result<bool, String> {
    let normal = |[a, b, c]: [[f64; 3]; 3]| {
        let ab: [f64; 3] = std::array::from_fn(|k| b[k] - a[k]);
        let ac: [f64; 3] = std::array::from_fn(|k| c[k] - a[k]);
        [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]]
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let exact = normal(tri);
    if dot(normal(tri.map(|p| rounded(p, origin))), exact) > 0.0 { return Ok(true); }
    let longest = (0..3)
        .map(|i| { let e: [f64; 3] = std::array::from_fn(|k| tri[(i + 1) % 3][k] - tri[i][k]); dot(e, e).sqrt() })
        .fold(0.0, f64::max);
    if dot(exact, exact).sqrt() <= longest * MIN_TRIANGLE_HEIGHT { return Ok(false); }
    Err(TOO_FAR.into())
}

/// Refuse open rings that lose an opening, a slit or their own area once drawn.
pub(crate) fn rings_survive(rings: &[&[[f64; 2]]], origin: [f64; 3]) -> Result<(), String> {
    let moved = movement(rings.iter().copied().flatten().copied(), origin);
    let local: Vec<Vec<[f64; 2]>> =
        rings.iter().map(|r| r.iter().map(|p| [p[0] - origin[0], p[1] - origin[1]]).collect()).collect();
    let drawn: Vec<Vec<[f64; 2]>> = rings.iter().map(|r| r.iter().map(|&p| rounded(p, origin)).collect()).collect();
    match rings_hold(&local, &drawn, [moved; 2], MAX_CHECK_BYTES) {
        Ok(true) => Ok(()),
        Ok(false) => Err(TOO_FAR.into()),
        Err(_) => Err("polygon is too complex to check".into()),
    }
}

/// The first two faces that cover the same ground, given how far rounding moved them.
pub(crate) fn overlapping_faces(
    count: usize,
    face: impl Fn(usize) -> [[f64; 2]; 3],
    moved: f64,
) -> Result<Option<(usize, usize)>, String> {
    first_overlap(count, face, MAX_FACE_OVERLAP + 4.0 * moved, MAX_CHECK_BYTES)
        .map_err(|_| "surface is too complex to check for overlapping faces".into())
}
