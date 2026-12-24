// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings: what is left of a host after `IfcRelVoidsElement` cuts, checked
//! for volume, surface, bounds, holes, closure and triangle count.

mod arc_wall;
mod many;
mod nearly_straight;
mod plates;
mod solids;
mod steady;
mod tolerances;
mod turned;

pub use many::{grid, Shape};

use crate::support::{Case, StepModel};

const X: [f64; 3] = [1.0, 0.0, 0.0];
const Y: [f64; 3] = [0.0, 1.0, 0.0];
const Z: [f64; 3] = [0.0, 0.0, 1.0];

/// Every opening case, for checks that need many different models.
pub fn catalogue() -> Vec<Case> {
    [
        plates::cases(),
        solids::cases(),
        arc_wall::cases(),
        many::cases(),
        turned::cases(),
        nearly_straight::cases(),
        tolerances::cases(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// The plainest case: a 6.0 x 0.3 x 3.0 m wall with one window.
pub fn wall_with_window() -> Case {
    plates::one()
}

/// The same wall without its window.
pub fn whole_wall() -> Case {
    plates::whole()
}

/// The outline of a rectangle from `a` to `b`, counter-clockwise.
pub fn rectangle(a: [f64; 2], b: [f64; 2]) -> Vec<[f64; 2]> {
    vec![a, [b[0], a[1]], b, [a[0], b[1]]]
}

/// A prism over `outline`, given in x and z, from `y.0` to `y.1`: how a wall
/// opening is drawn, across the wall.
pub fn across(model: &mut StepModel, outline: &[[f64; 2]], y: (f64, f64)) -> u32 {
    // The frame's Z is +y and its X is +x, so its Y is -z. Mirroring z turns
    // the outline round, and reading it backwards turns it back.
    let drawn: Vec<_> = outline.iter().rev().map(|p| [p[0], -p[1]]).collect();
    model.prism(([0.0, y.0, 0.0], Y, X), &drawn, y.1 - y.0)
}

/// A wall whose front face is `outline`, given in x and z, from y = 0 to `t`.
fn wall(model: &mut StepModel, placement: u32, outline: &[[f64; 2]], t: f64) -> u32 {
    let body = across(model, outline, (0.0, t));
    model.product("IFCWALL", placement, body)
}

#[test]
fn case_names_are_unique() {
    let mut names: Vec<_> = catalogue().into_iter().map(|case| case.name).collect();
    let all = names.len();
    names.sort();
    names.dedup();
    assert_eq!(names.len(), all, "two cases share a name");
}
