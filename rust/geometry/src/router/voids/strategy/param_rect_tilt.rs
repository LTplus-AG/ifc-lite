// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings up to 1 mrad off the host's axes, which the box cut takes upright.
//! Where that tilt decides between a hole and a skin, the ends it needs are moved.

use super::{overlap, TOUCH};
use crate::kernel::mesh_bridge::{snap, SNAP_GRID};
use crate::math::v3::{dot, V3};
use crate::rect_fast::near_eps;
use nalgebra::Matrix3;

/// The faces of a box across the host's axes: the lower three, the upper three.
pub(super) type Faces = (V3, V3);

/// How much longer this stage once made every opening at both ends. Now it does
/// so only where the dropped tilt closes the gap, and never by more.
const MARGIN: f64 = 1.0e-4;

/// An opening whose tilt against the host this stage drops.
pub(super) struct Opening {
    /// Its faces without the tilt.
    upright: Faces,
    center: V3,
    /// Per host axis, how far the tilted face lies from the centre along it.
    reach: V3,
    /// Per host axis, how that face rises along the other two.
    slope: [V3; 3],
    /// The host axis it penetrates along.
    pub(super) pen: usize,
}

impl Opening {
    pub(super) fn new(center: V3, half: V3, turn: &Matrix3<f64>, map: &[(usize, f64); 3], pen: usize) -> Self {
        let own = |k: usize| turn[(k, map[k].0)];
        Self {
            upright: (std::array::from_fn(|k| center[k] - half[k]), std::array::from_fn(|k| center[k] + half[k])),
            center,
            reach: std::array::from_fn(|k| half[k] / own(k).abs()),
            slope: std::array::from_fn(|k| {
                std::array::from_fn(|i| if i == k { 0.0 } else { -turn[(i, map[k].0)] / own(k) })
            }),
            pen,
        }
    }

    /// Where its tilted lower (`side` -1) or upper (1) face across `k` is at `p`.
    fn face(&self, k: usize, side: f64, p: &V3) -> f64 {
        let from_center: V3 = std::array::from_fn(|i| p[i] - self.center[i]);
        self.center[k] + side * self.reach[k] + dot(self.slope[k], from_center)
    }

    /// Its faces without the tilt, [`MARGIN`] longer at both ends.
    pub(super) fn lengthened(&self) -> Faces {
        let (mut min, mut max) = self.upright;
        min[self.pen] -= MARGIN;
        max[self.pen] += MARGIN;
        (min, max)
    }
}

/// How far two boxes are apart across each axis; negative where they overlap.
fn gaps(a: &Faces, b: &Faces) -> V3 {
    std::array::from_fn(|k| (a.0[k] - b.1[k]).max(b.0[k] - a.1[k]))
}

/// Whether two openings lie one behind the other with nothing between them on the
/// grid of the cut. Each [`MARGIN`] longer, as this stage once cut them, they
/// overlap. Two that meet beside each other, or only at an edge, do not touch.
pub(super) fn touch(openings: &[Opening]) -> bool {
    let on_grid = |o: &Opening| (o.upright.0.map(snap), o.upright.1.map(snap));
    openings.iter().enumerate().any(|(n, a)| {
        openings[..n].iter().any(|b| {
            overlap(&a.lengthened(), &b.lengthened())
                && gaps(&on_grid(a), &on_grid(b)).iter().all(|&gap| gap <= 0.0)
        })
    })
}

/// The four corners that two boxes have in common, seen along `k`.
fn common_corners(a: &Faces, b: &Faces, k: usize) -> [V3; 4] {
    std::array::from_fn(|corner| {
        std::array::from_fn(|i| {
            let bit = if i == (k + 1) % 3 { 1 } else { 2 };
            if corner & bit != 0 { a.1[i].min(b.1[i]) } else { a.0[i].max(b.0[i]) }
        })
    })
}

/// Two openings whose facing ends meet inside the wall, but only through their
/// tilt, and near enough for [`MARGIN`].
struct Joint {
    /// The axis of the gap, and the openings below and above it.
    axis: usize,
    below: usize,
    above: usize,
    /// Whether the tilted openings meet over all the width they share.
    whole: bool,
}

fn find_joint(openings: &[Opening], (a, b): (usize, usize), wall: &Faces, near: f64) -> Option<Joint> {
    let gap = gaps(&openings[a].upright, &openings[b].upright);
    let axis = (0..3).find(|&k| gap[k] > TOUCH)?;
    let (below, above) = if openings[a].upright.0[axis] < openings[b].upright.0[axis] { (a, b) } else { (b, a) };
    let (lower, upper) = (&openings[below], &openings[above]);
    // An opening is lengthened along its depth only, never sideways. The grid
    // decides whether that is enough; ends up to `near` apart are too close to cut.
    if (lower.pen != axis && upper.pen != axis)
        || snap(upper.lengthened().0[axis]) - snap(lower.lengthened().1[axis]) > near
    {
        return None;
    }
    let shared: Faces = (
        std::array::from_fn(|i| lower.upright.0[i].max(upper.upright.0[i])),
        std::array::from_fn(|i| lower.upright.1[i].min(upper.upright.1[i])),
    );
    let beside = gaps(&shared, wall);
    if (0..3).any(|i| i != axis && (gap[i] > -SNAP_GRID || beside[i] > -SNAP_GRID)) {
        return None;
    }
    let ends = common_corners(&shared, wall, axis).map(|p| (lower.face(axis, 1.0, &p), upper.face(axis, -1.0, &p)));
    let meets = |&(top, bottom): &(f64, f64)| bottom - top <= TOUCH;
    ends.iter()
        .any(|p| meets(p) && p.0 >= wall.0[axis] && p.1 <= wall.1[axis])
        .then(|| Joint { axis, below, above, whole: ends.iter().all(meets) })
}

/// The openings as this stage cuts them.
pub(super) struct Settled {
    pub(super) boxes: Vec<Faces>,
    /// Whether the tilt moved an end.
    pub(super) moved: bool,
    /// Whether the moved ends open nothing that the tilted openings leave closed.
    pub(super) exact: bool,
}

/// Where only the tilt this stage drops closes the gap between two openings,
/// their facing ends get [`MARGIN`] longer; an end that reaches the wall's face
/// only through it, and comes as far as the stored one, `mesh`, with it, moves
/// onto that face. Nothing else moves. Everything is read off the openings as
/// they came, so their order does not matter.
///
/// An end moves as a whole, also where the tilted one gets there with a part of
/// it, or where it comes to a third opening it does not meet.
pub(super) fn settle_tilt(openings: &[Opening], wall: &Faces, mesh: &Faces) -> Settled {
    let mut boxes: Vec<Faces> = openings.iter().map(|o| o.upright).collect();
    let (mut moved, mut exact) = (false, true);
    let (_, near) = near_eps(&mesh.0, &mesh.1);
    for (opening, (min, max)) in openings.iter().zip(&mut boxes) {
        let k = opening.pen;
        let corners = common_corners(&opening.upright, wall, k);
        let longer = opening.lengthened();
        let ends = [
            (-1.0, &mut min[k], longer.0[k], wall.0[k], mesh.0[k]),
            (1.0, &mut max[k], longer.1[k], wall.1[k], mesh.1[k]),
        ];
        for (side, end, longer, face, stored) in ends {
            let reaches = |p: &V3| side * (face - opening.face(k, side, p)) <= TOUCH;
            if side * (face - *end) > TOUCH
                && side * (snap(stored) - snap(longer)) <= near
                && corners.iter().any(reaches)
            {
                *end = face;
                moved = true;
                exact &= corners.iter().all(reaches);
            }
        }
    }
    let n = openings.len();
    let pairs = || (0..n).flat_map(move |a| (a + 1..n).map(move |b| (a, b)));
    // In the order of `pairs`, so sorted.
    let mut met = Vec::new();
    for pair in pairs() {
        if let Some(Joint { axis: k, below, above, whole }) = find_joint(openings, pair, wall, near) {
            boxes[below].1[k] = boxes[below].1[k].max(openings[below].lengthened().1[k]);
            boxes[above].0[k] = boxes[above].0[k].min(openings[above].lengthened().0[k]);
            moved = true;
            exact &= whole;
            met.push(pair);
        }
    }
    let apart = |a: &Faces, b: &Faces| gaps(a, b).into_iter().fold(f64::NEG_INFINITY, f64::max);
    exact &= !moved
        || !pairs().any(|(a, b)| {
            let after = apart(&boxes[a], &boxes[b]);
            after <= SNAP_GRID
                && after < apart(&openings[a].upright, &openings[b].upright)
                && met.binary_search(&(a, b)).is_err()
        });
    Settled { boxes, moved, exact }
}
