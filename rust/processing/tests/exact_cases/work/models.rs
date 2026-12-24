// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The models whose work is counted, each as the text of a file.

use crate::explicit::Faces;
use crate::openings::{across, rectangle};
use crate::support::{refs, StepModel, P2, P3};
use std::f64::consts::TAU;

const X: P3 = [1.0, 0.0, 0.0];
const Z: P3 = [0.0, 0.0, 1.0];

/// Place `i` of a grid with 5 m between two places, 20 in a row.
fn place(model: &mut StepModel, parent: Option<u32>, i: usize) -> u32 {
    let at = [5.0 * (i % 20) as f64, 5.0 * (i / 20) as f64, 0.0];
    let frame = model.axis(at, Z, X);
    model.placement(parent, frame)
}

/// `count` walls with one triangular opening each. Every wall is `longer` than
/// the one before, or all are equal if that is 0.
pub fn walls(count: usize, longer: f64) -> String {
    let mut model = StepModel::metres();
    for i in 0..count {
        let placement = place(&mut model, None, i);
        let front = rectangle([0.0; 2], [2.0 + longer * i as f64, 2.0]);
        let body = across(&mut model, &front, (0.0, 0.3));
        let wall = model.product("IFCWALL", placement, body);
        let triangle = [[0.5, 0.5], [1.5, 0.5], [0.5, 1.5]];
        let cutter = across(&mut model, &triangle, (-0.1, 0.4));
        model.opening(wall, placement, cutter);
    }
    model.finish()
}

/// `count` products that all draw one block with a triangular shaft in it.
pub fn copies_of_a_cut_shape(count: usize) -> String {
    let mut model = StepModel::metres();
    let block = model.prism(([0.0; 3], Z, X), &rectangle([0.0; 2], [2.0; 2]), 0.3);
    let triangle = [[0.5, 0.5], [1.5, 0.5], [0.5, 1.5]];
    let shaft = model.prism(([0.0, 0.0, -0.1], Z, X), &triangle, 0.5);
    let cut = model.add(&format!("IFCBOOLEANRESULT(.DIFFERENCE.,#{block},#{shaft})"));
    let shape = model.shape("CSG", cut);
    let map = model.map(shape);
    let origin = model.point([0.0; 3]);
    let operator = model.add(&format!(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#{origin},$,$)"
    ));
    for i in 0..count {
        let placement = place(&mut model, None, i);
        let shape = model.mapped(map, operator);
        model.product_of("IFCMEMBER", placement, shape);
    }
    model.finish()
}

/// `count` blocks, no two alike, at the end of `depth` placements, one in the
/// other.
pub fn products(count: usize, depth: usize) -> String {
    let mut model = StepModel::metres();
    let mut parent = None;
    for _ in 0..depth {
        let frame = model.axis([0.0, 0.0, 0.01], Z, X);
        parent = Some(model.placement(parent, frame));
    }
    for i in 0..count {
        block(&mut model, parent, i);
    }
    model.finish()
}

fn block(model: &mut StepModel, parent: Option<u32>, i: usize) {
    let placement = place(model, parent, i);
    let outline = rectangle([0.0; 2], [1.0 + 0.002 * i as f64, 1.0]);
    let body = model.prism(([0.0; 3], Z, X), &outline, 1.0);
    model.product("IFCMEMBER", placement, body);
}

/// One block and `count` records that have nothing to do with it.
pub fn one_product_among(count: usize) -> String {
    let mut model = StepModel::metres();
    for i in 0..count {
        model.add(&format!("IFCPERSON('{i}',$,$,$,$,$,$,$)"));
    }
    block(&mut model, None, 0);
    model.finish()
}

/// One product, the profile that `profile` writes, 1 m high.
fn extrusion(profile: impl FnOnce(&mut StepModel) -> u32) -> String {
    let mut model = StepModel::metres();
    let placement = place(&mut model, None, 0);
    let profile = profile(&mut model);
    let body = model.extruded(profile, Z, 1.0);
    model.product("IFCMEMBER", placement, body);
    model.finish()
}

/// A profile of `corners` corners: a straight side below, teeth above.
pub fn comb(corners: usize) -> String {
    let teeth = corners - 2;
    let step = 0.05;
    let mut outline = vec![[0.0, 0.0], [step * (teeth - 1) as f64, 0.0]];
    outline.extend((0..teeth).rev().map(|i| {
        let y = if i % 2 == 0 { 1.0 } else { 0.8 };
        [step * i as f64, y]
    }));
    extrusion(|model| model.polygon(&outline))
}

/// A profile with `holes` square holes, five above each other.
pub fn sieve(holes: usize) -> String {
    let columns = holes.div_ceil(5);
    extrusion(|model| {
        let outer = model.closed_line(&rectangle([0.0; 2], [0.2 * columns as f64, 1.0]));
        let inner: Vec<u32> = (0..holes)
            .map(|i| {
                let [x, y] = [i / 5, i % 5].map(|k| 0.2 * k as f64 + 0.05);
                model.closed_line(&rectangle([x, y], [x + 0.1, y + 0.1]))
            })
            .collect();
        model.add(&format!(
            "IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#{outer},({}))",
            refs(&inner)
        ))
    })
}

/// How the faces of a solid are written.
#[derive(Clone, Copy)]
pub enum Body {
    Brep,
    Polygons,
    Triangles,
}

/// A prism over a regular polygon with `sides` sides of about 5 cm.
pub fn drum(sides: usize, body: Body) -> String {
    let radius = 0.05 * sides as f64 / TAU;
    let outline: Vec<P2> = (0..sides)
        .map(|i| {
            let angle = TAU * i as f64 / sides as f64;
            [radius * angle.cos(), radius * angle.sin()]
        })
        .collect();
    let faces = Faces::prism(&outline, &[], (0.0, 1.0));
    let mut model = StepModel::metres();
    let placement = place(&mut model, None, 0);
    let item = match body {
        Body::Brep => {
            let shell = faces.shell(&mut model, false);
            model.add(&format!("IFCFACETEDBREP(#{shell})"))
        }
        Body::Polygons => faces.polygons(&mut model),
        Body::Triangles => faces.triangles(&mut model),
    };
    model.product("IFCMEMBER", placement, item);
    model.finish()
}
