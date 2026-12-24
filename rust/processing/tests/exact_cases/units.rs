// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Length units: a wall drawn in round numbers of each unit, with a window of
//! an eighth of its face, must come out in metres.

use crate::openings::{across, rectangle};
use crate::support::{compare, on_threads, real, Face, Site, StepModel, NEAR};
use ifc_lite_processing::ProcessingResult;

/// An `IfcSIUnit` of length.
fn si(model: &mut StepModel, prefix: &str) -> u32 {
    model.add(&format!("IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.)"))
}

/// An `IfcConversionBasedUnit` of `metres`, given in metres.
fn converted(model: &mut StepModel, name: &str, metres: f64) -> u32 {
    let metre = si(model, "$");
    let factor = model.add(&format!(
        "IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({}),#{metre})",
        real(metres)
    ));
    converted_by(model, "LENGTHUNIT", name, factor)
}

fn converted_by(model: &mut StepModel, kind: &str, name: &str, factor: u32) -> u32 {
    let dimensions = model.add("IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0)");
    model.add(&format!(
        "IFCCONVERSIONBASEDUNIT(#{dimensions},.{kind}.,'{name}',#{factor})"
    ))
}

/// An id that no record of these small files has.
const MISSING: u32 = 5_000;

/// A wall of `size` file units at (2, 3, 1) file units.
fn wall_of(
    size: [f64; 3],
    units: impl FnOnce(&mut StepModel) -> Vec<u32>,
) -> (ProcessingResult, u32) {
    let [length, thickness, height] = size;
    let mut model = StepModel::with_units(units);
    let frame = model.axis(NEAR.at, NEAR.z, NEAR.x);
    let placement = model.placement(None, frame);
    let body = across(
        &mut model,
        &rectangle([0.0; 2], [length, height]),
        (0.0, thickness),
    );
    let wall = model.product("IFCWALL", placement, body);
    // A quarter of the length by half of the height.
    let hole = rectangle(
        [length * 0.25, height * 0.25],
        [length * 0.5, height * 0.75],
    );
    let cutter = across(&mut model, &hole, (-thickness, 2.0 * thickness));
    model.opening(wall, placement, cutter);
    (on_threads(4, model.finish().as_bytes()), wall)
}

/// Fails unless the wall came out with `metres` to one file unit.
fn check(size: [f64; 3], metres: f64, (result, wall): &(ProcessingResult, u32)) {
    let [length, thickness, height] = size.map(|v| v * metres);
    let face = Face {
        area: length * height * 0.875,
        perimeter: 2.0 * (length + height) + 2.0 * (length * 0.25 + height * 0.5),
        vertices: 8,
        holes: 1,
        pieces: 1,
    };
    let expected = face.plate(thickness, ([0.0; 3], [length, thickness, height]));
    let site = Site {
        at: NEAR.at.map(|v| v * metres),
        ..NEAR
    };
    let wrong = compare(
        &format!("{metres} m"),
        Some(&expected),
        result,
        *wall,
        &site,
    );
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    let scale = result.metadata.length_unit_scale.expect("a length unit");
    assert!(
        (scale / metres - 1.0).abs() < 1e-12,
        "{scale} m to a unit, not {metres}"
    );
}

#[test]
fn metric_units() {
    for (prefix, metres, size) in [
        ("$", 1.0, [6.0, 0.3, 3.0]),
        (".DECI.", 0.1, [60.0, 3.0, 30.0]),
        (".CENTI.", 0.01, [600.0, 30.0, 300.0]),
        (".MILLI.", 0.001, [6000.0, 300.0, 3000.0]),
    ] {
        check(
            size,
            metres,
            &wall_of(size, |model| vec![si(model, prefix)]),
        );
    }
}

/// The international foot is 0.3048 m by definition, an inch a twelfth of it
/// and a yard three; the US survey foot is 1200/3937 m.
#[test]
fn imperial_units() {
    for (name, metres, size) in [
        ("FOOT", 0.3048, [20.0, 1.0, 10.0]),
        ("INCH", 0.0254, [240.0, 12.0, 120.0]),
        ("YARD", 0.9144, [7.0, 0.5, 3.0]),
        ("US SURVEY FOOT", 1200.0 / 3937.0, [20.0, 1.0, 10.0]),
    ] {
        check(
            size,
            metres,
            &wall_of(size, |model| vec![converted(model, name, metres)]),
        );
    }
}

/// The unit's name says enough when the record with its factor is missing.
#[test]
fn a_foot_whose_factor_is_missing() {
    let size = [20.0, 1.0, 10.0];
    let wall = wall_of(size, |model| {
        vec![converted_by(model, "LENGTHUNIT", "FOOT", MISSING)]
    });
    check(size, 0.3048, &wall);
}

/// Only the angle's chain is broken: lengths are not affected.
#[test]
fn an_angle_unit_whose_factor_is_missing() {
    let size = [6000.0, 300.0, 3000.0];
    let wall = wall_of(size, |model| {
        vec![
            converted_by(model, "PLANEANGLEUNIT", "DEGREE", MISSING),
            si(model, ".MILLI."),
        ]
    });
    check(size, 0.001, &wall);
}

/// A length unit nobody can know: no size is right, so nothing is drawn and
/// the file is reported (#7678), rather than read as metres.
#[test]
fn an_unknown_length_unit_whose_factor_is_missing() {
    let size = [20.0, 1.0, 10.0];
    let (result, _) = wall_of(size, |model| {
        vec![converted_by(model, "LENGTHUNIT", "SHAKU", MISSING)]
    });
    assert!(
        result.meshes.is_empty(),
        "{} meshes of an unknown size",
        result.meshes.len()
    );
    assert_eq!(result.metadata.length_unit_scale, None);
    assert!(
        result.metadata.length_unit_refused.is_some(),
        "the unit is not reported"
    );
}
