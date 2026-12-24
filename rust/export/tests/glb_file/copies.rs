// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One shape drawn by many products, and models at different places and in
//! different units.

use crate::compare::{check, differences, Tolerance};
use crate::models::{
    box_corners, l_copies, l_corners, l_shape, moved, Drawing, Model, Operator, PLAIN, Y, Z,
};
use crate::scene::{Label, P3};
use ifc_lite_testkit::step_model::StepModel;

/// Turned about z by the angle of a 3-4-5 triangle.
const TURNED: Operator = Operator {
    axes: [[0.6, 0.8, 0.0], [-0.8, 0.6, 0.0], Z],
    at: [0.5, -2.0, 0.7],
    ..PLAIN
};

/// Turned about a slanting axis.
const TURNED_IN_SPACE: Operator = Operator {
    axes: [
        [2.0 / 3.0, 2.0 / 3.0, -1.0 / 3.0],
        [-1.0 / 3.0, 2.0 / 3.0, 2.0 / 3.0],
        [2.0 / 3.0, -1.0 / 3.0, 2.0 / 3.0],
    ],
    ..PLAIN
};

const MIRRORED: Operator = Operator {
    axes: [[-1.0, 0.0, 0.0], Y, Z],
    ..PLAIN
};

const MIRRORED_AND_TURNED: Operator = Operator {
    axes: [[0.6, 0.8, 0.0], [0.8, -0.6, 0.0], Z],
    ..TURNED
};

#[test]
fn a_shared_shape_turned() {
    let model = l_copies(&[PLAIN, TURNED, TURNED_IN_SPACE], 4);
    check("turned copies", &model);
}

#[test]
fn a_shared_shape_mirrored() {
    let model = l_copies(&[PLAIN, MIRRORED, MIRRORED_AND_TURNED], 4);
    check("mirrored copies", &model);
}

/// Nothing but mirrored copies, so that the shared shape may be one itself.
#[test]
fn a_shared_shape_that_is_always_mirrored() {
    check("only mirrored", &l_copies(&[MIRRORED], 6));
}

#[test]
fn a_shared_shape_scaled() {
    let scale = [2.0, 0.5, 3.0];
    let model = l_copies(
        &[
            PLAIN,
            Operator {
                scale: [2.5; 3],
                ..TURNED
            },
            Operator { scale, ..TURNED },
            Operator { scale, ..MIRRORED },
        ],
        4,
    );
    check("scaled copies", &model);
}

/// A turned copy, stretched afterwards: its right angles are gone, and no
/// matrix of glTF can do that to a shape (section 3.5.3).
#[test]
fn a_shared_shape_sheared() {
    let stretched = Operator {
        scale: [2.0, 0.5, 1.0],
        ..PLAIN
    };
    let mut drawing = Drawing::metres();
    let inner = l_shape(&mut drawing.step);
    let operator = TURNED.write(&mut drawing.step);
    let shape = drawing.step.mapped(inner, operator);
    let map = drawing.step.map(shape);
    for i in 0..6 {
        let at = [5.0 * f64::from(i), 0.0, 0.0];
        let operator = stretched.write(&mut drawing.step);
        let shape = drawing.step.mapped(map, operator);
        let corners: Vec<P3> = l_corners()
            .map(|p| moved(stretched.apply(TURNED.apply(p)), at))
            .collect();
        drawing.product(shape, at, 20, corners);
    }
    check("sheared copies", &drawing.finish());
}

/// 40 km from the origin, where `f32` has steps of 4 mm.
const FAR: P3 = [32_000.0, 24_000.0, 400.0];

#[test]
fn far_from_the_origin() {
    let mut drawing = Drawing::metres();
    drawing.block_at(FAR, [1.0, 0.5, 0.25]);
    drawing.block_at(moved(FAR, [3.0, 0.1, 0.0]), [0.3, 0.2, 0.1]);
    check("40 km away", &drawing.finish());
}

#[test]
fn near_and_far_in_one_file() {
    let mut drawing = Drawing::metres();
    let map = l_shape(&mut drawing.step);
    for i in 0..6 {
        let at = [2.0 * f64::from(i), 0.0, 0.0];
        for at in [at, moved(at, FAR)] {
            let operator = MIRRORED.write(&mut drawing.step);
            let shape = drawing.step.mapped(map, operator);
            let corners: Vec<P3> = l_corners().map(|p| moved(MIRRORED.apply(p), at)).collect();
            drawing.product(shape, at, 20, corners);
        }
    }
    check("0 and 40 km away", &drawing.finish());
}

/// A site 40 km away and turned, with a block of its own and shared shapes.
#[test]
fn on_a_turned_site_far_away() {
    let site = Operator {
        axes: [[0.6, 0.8, 0.0], [-0.8, 0.6, 0.0], Z],
        at: FAR,
        ..PLAIN
    };
    let mut drawing = Drawing::metres();
    drawing.stand_on_site(site.at, site.axes[0]);
    let map = l_shape(&mut drawing.step);
    for i in 0..6 {
        let at = [2.0 * f64::from(i), 0.0, 0.0];
        let operator = PLAIN.write(&mut drawing.step);
        let shape = drawing.step.mapped(map, operator);
        let corners: Vec<P3> = l_corners().map(|p| site.apply(moved(p, at))).collect();
        drawing.product(shape, at, 20, corners);
    }
    check("a turned site 40 km away", &drawing.finish());
}

/// The same block and copies, written `per_metre` to the metre.
fn in_unit(prefix: &str, per_metre: f64) -> Model {
    let unit = format!("IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.)");
    let mut drawing = Drawing::new(StepModel::with_units(|step| vec![step.add(&unit)]));
    for x in [0.0, 2.0, 4.0] {
        let [at, size] = [[x, 1.0, 0.5], [1.25, 0.5, 0.25]];
        let [written_at, written_size] = [at, size].map(|p: P3| p.map(|v| v * per_metre));
        let body = drawing.block(written_size);
        let shape = drawing.body(&[body]);
        drawing.product(shape, written_at, 12, box_corners(at, size));
    }
    drawing.finish()
}

#[test]
fn metres_and_millimetres_give_the_same() {
    let metres = check("metres", &in_unit("$", 1.0));
    let millimetres = check("millimetres", &in_unit(".MILLI.", 1000.0));
    let tolerance = Tolerance {
        length: 1.0e-6,
        color: 0.0,
    };
    let wrong = differences(&metres, &millimetres, tolerance, Label::clone);
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}
