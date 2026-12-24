// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcCartesianTransformationOperator3D`: how a copy is moved.

use crate::support::{real, StepModel, P3};

pub const X: P3 = [1.0, 0.0, 0.0];
pub const Y: P3 = [0.0, 1.0, 0.0];
pub const Z: P3 = [0.0, 0.0, 1.0];

/// The point `(a, b, c)` of the shape goes to
/// `at + a scale.0 x + b scale.1 y + c scale.2 z`. The axes are unit vectors
/// at right angles; a left-handed set mirrors.
#[derive(Clone, Copy, Debug)]
pub struct Operator {
    pub x: P3,
    pub y: P3,
    pub z: P3,
    pub at: P3,
    pub scale: P3,
}

/// The shape as it is.
pub const PLAIN: Operator = Operator {
    x: X,
    y: Y,
    z: Z,
    at: [0.0; 3],
    scale: [1.0; 3],
};

impl Operator {
    pub fn apply(&self, p: P3) -> P3 {
        let [a, b, c] = [0, 1, 2].map(|k| p[k] * self.scale[k]);
        [0, 1, 2].map(|k| self.at[k] + a * self.x[k] + b * self.y[k] + c * self.z[k])
    }

    /// Writes the operator and returns its id.
    pub fn write(&self, model: &mut StepModel) -> u32 {
        let (x, y) = (model.direction(self.x), model.direction(self.y));
        let at = model.point(self.at);
        let z = model.direction(self.z);
        let [a, b, c] = self.scale.map(real);
        if a == b && b == c {
            return model.add(&format!(
                "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#{x},#{y},#{at},{a},#{z})"
            ));
        }
        model.add(&format!(
            "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM(#{x},#{y},#{at},{a},#{z},{b},{c})"
        ))
    }
}
