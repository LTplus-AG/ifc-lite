// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The outer corners of a pad: which edges meet there, and whether any ground
//! beside a corner is left standing without a slope.

use crate::earthworks_batter::BatterFace;
use crate::earthworks_ground::{eval_tri_z, Ground};
use crate::earthworks_index::PlaceIndex;
use crate::earthworks_mesh::ParsedPad;
use crate::geom2d::cross_2d;
use crate::geom2d_clip::{apart, point_in_poly_xy};
use std::collections::{HashMap, HashSet};

type P2 = [f64; 2];

/// How far out from a corner to look for a slope, in metres. A sliver of another
/// batter may cover the nearer place.
const OUT: [f64; 2] = [1e-3, 1e-2];

/// A lower step beside a corner is not reported, in metres.
const LEAST_STEP: f64 = 1e-2;

/// The bits of a point, with one zero only.
fn key(p: P2) -> [u64; 2] {
    p.map(|v| (v + 0.0).to_bits())
}

/// The outer corners of a pad, each as the edge that arrives there and the one that
/// leaves. `outward` is the direction out of every edge, zero for one without
/// length. `real` tells for both ends of every edge whether the pad ends there: it
/// does not along the cut that joins a courtyard to the outline, which the outline
/// follows both ways. The edges on either side of such a cut meet across it.
pub(crate) fn outer_corners(open: &[P2], outward: &[P2], real: &[[bool; 2]]) -> Vec<[usize; 2]> {
    let used = |i: usize, end: usize| real[i][end] && outward[i] != [0.0; 2];
    let mut leaving = HashMap::<[u64; 2], Vec<usize>>::new();
    for i in (0..open.len()).filter(|&i| used(i, 0)) {
        leaving.entry(key(open[i])).or_default().push(i);
    }
    let turn = |from: P2, to: P2| cross_2d([0.0; 2], from, to).atan2(from[0] * to[0] + from[1] * to[1]);
    (0..open.len()).filter(|&i| used(i, 1)).filter_map(|i| {
        let here = leaving.get(&key(open[(i + 1) % open.len()]))?;
        // Several parts of the outline may touch here. The next edge around the
        // ground outside is the one with the smallest turn.
        let next = here.iter().copied().min_by(|&a, &b| turn(outward[i], outward[a]).total_cmp(&turn(outward[i], outward[b])))?;
        (cross_2d([0.0; 2], outward[i], outward[next]) > 1e-6).then_some([i, next])
    }).collect()
}

/// A direction out from a corner in which its pad got no slope.
pub(crate) struct Gap {
    pub pad: usize,
    pub corner: P2,
    pub out: P2,
}

/// How many corners of every pad have ground beside them that stands above or below
/// the pad without a slope. Another pad may cover a gap, and so may its batter if it
/// lies at the height of this pad there.
pub(crate) fn bare_corners(
    gaps: &[Gap], faces: &[BatterFace], pads: &[ParsedPad], ground: &mut Ground<'_>,
) -> Result<Vec<usize>, String> {
    let mut bare = vec![HashSet::new(); pads.len()];
    if gaps.is_empty() { return Ok(vec![0; pads.len()]); }
    let index = PlaceIndex::new(faces.len(), |i| faces[i].footprint.to_vec())?;
    let holds = |t: &[P2; 3], p: P2| (0..3).all(|i| cross_2d(t[i], t[(i + 1) % 3], p) >= 0.0);
    for gap in gaps {
        let length = gap.out[0].hypot(gap.out[1]);
        for far in OUT {
            if bare[gap.pad].contains(&key(gap.corner)) { break; }
            let p = [0, 1].map(|k| gap.corner[k] + gap.out[k] / length * far);
            let place = [p[0], p[1], p[0], p[1]];
            let around = pads.iter().filter(|pad| !apart(place, pad.bounds));
            ground.budget.charge(pads.len() + around.clone().map(|pad| pad.closed_ccw.len()).sum::<usize>(), 1)?;
            if around.into_iter().any(|pad| point_in_poly_xy(p, &pad.closed_ccw)) { continue; }
            let slopes: Vec<&BatterFace> =
                index.near(place, ground.budget)?.into_iter().map(|i| &faces[i]).filter(|face| holds(&face.footprint, p)).collect();
            if slopes.iter().any(|face| face.pad == gap.pad) { continue; }
            // Of several batters, the lowest cut or the highest fill is built.
            let built = slopes.iter()
                .filter_map(|face| Some((eval_tri_z(&face.plane, p)?, face)))
                .min_by(|(a, face), (b, _)| if face.cut { a.total_cmp(b) } else { b.total_cmp(a) });
            let (height, rise) = match built {
                // A batter that starts at this very corner has risen a little by now.
                Some((z, face)) => (Some(z), pads[face.pad].batter_slope_ratio.map_or(0.0, |ratio| far / ratio)),
                None => {
                    let mut here = ground.near(place)?.filter(|t| holds(&t.map(|p| [p[0], p[1]]), p));
                    (here.next().and_then(|t| eval_tri_z(t, p)), 0.0)
                }
            };
            if height.is_some_and(|z| (z - pads[gap.pad].target_z).abs() > LEAST_STEP + rise) {
                bare[gap.pad].insert(key(gap.corner));
            }
        }
    }
    Ok(bare.iter().map(HashSet::len).collect())
}
