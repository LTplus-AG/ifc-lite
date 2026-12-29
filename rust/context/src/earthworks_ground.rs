// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The terrain under the earthworks, with an index to find its faces by place.

use crate::earthworks_index::{PlaceIndex, AROUND};
use crate::earthworks_work::ClipBudget;
use crate::geom2d::cross_2d;
use std::collections::HashMap;

pub(crate) type Tri3 = [[f64; 3]; 3];
type P2 = [f64; 2];

/// Height of the plane through `t` at `p`.
pub(crate) fn eval_tri_z(t: &Tri3, p: [f64; 2]) -> Option<f64> {
    let (a, b, c) = ([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
    let denom = cross_2d(a, b, c);
    if denom.abs() < 1e-12 { return None; }
    let w0 = cross_2d(b, c, p) / denom;
    let w1 = cross_2d(c, a, p) / denom;
    Some(w0 * t[0][2] + w1 * t[1][2] + (1.0 - w0 - w1) * t[2][2])
}

pub(crate) struct Ground<'a> {
    pub faces: &'a [Tri3],
    pub budget: &'a mut ClipBudget,
    index: PlaceIndex,
    /// Corners on the outline of the terrain and around its holes.
    pub outline: Vec<[f64; 2]>,
    lowest: f64,
    highest: f64,
}

impl<'a> Ground<'a> {
    /// `faces` turn counter-clockwise in plan.
    pub(crate) fn new(faces: &'a [Tri3], budget: &'a mut ClipBudget) -> Result<Self, String> {
        let index = PlaceIndex::new(faces.len(), |i| faces[i].iter().map(|p| [p[0], p[1]]).collect())?;
        let key = |p: [f64; 3]| [p[0].to_bits(), p[1].to_bits()];
        // An edge with a face on one side only belongs to the outline.
        let mut open = HashMap::<[[u64; 2]; 2], [[f64; 2]; 2]>::new();
        for t in faces {
            for i in 0..3 {
                let (a, b) = (t[i], t[(i + 1) % 3]);
                if open.remove(&[key(b), key(a)]).is_none() {
                    open.insert([key(a), key(b)], [[a[0], a[1]], [b[0], b[1]]]);
                }
            }
        }
        let mut outline: Vec<[f64; 2]> = open.into_values().flatten().collect();
        outline.sort_by(|a, b| a[0].total_cmp(&b[0]).then_with(|| a[1].total_cmp(&b[1])));
        outline.dedup();
        let heights = || faces.iter().flatten().map(|p| p[2]);
        let (lowest, highest) = (heights().fold(f64::INFINITY, f64::min), heights().fold(f64::NEG_INFINITY, f64::max));
        Ok(Self { faces, budget, index, outline, lowest, highest })
    }

    pub(crate) fn near(&mut self, area: [f64; 4]) -> Result<impl Iterator<Item = &'a Tri3> + use<'a>, String> {
        let faces = self.faces;
        let nearby = self.index.near(area, self.budget)?;
        self.budget.charge(nearby.len(), 1)?;
        Ok(nearby.into_iter().map(move |i| &faces[i]))
    }

    /// The faces under a convex outline.
    pub(crate) fn over(&mut self, outline: &[P2]) -> Result<impl Iterator<Item = &'a Tri3> + use<'a>, String> {
        let faces = self.faces;
        let nearby = self.index.over(outline, self.budget)?;
        self.budget.charge(nearby.len(), 1)?;
        Ok(nearby.into_iter().map(move |i| &faces[i]))
    }

    /// The faces along the line from `a` to `b`.
    pub(crate) fn along(&mut self, a: P2, b: P2) -> Result<impl Iterator<Item = &'a Tri3> + use<'a>, String> {
        let faces = self.faces;
        let nearby = self.index.along(a, b, AROUND, self.budget)?;
        self.budget.charge(nearby.len(), 1)?;
        Ok(nearby.into_iter().map(move |i| &faces[i]))
    }

    /// The most that ground lies above (`side` 1) or below (`side` -1) a level.
    pub(crate) fn deepest(&self, side: f64, level: f64) -> f64 {
        (side * (if side > 0.0 { self.highest } else { self.lowest } - level)).max(0.0)
    }
}
