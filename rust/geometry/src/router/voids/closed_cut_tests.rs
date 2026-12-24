// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The second cut of `closed_cut` when the kernel gives up on the first
//! (#14569): the host then comes back closed, but without its opening.

use super::super::{CutterKind, OpeningFrame, ParamRectCut, RectParam};
use super::*;
use crate::kernel::budget;
use crate::mesh_check::signed_volume;
use crate::{GeometryRouter, Point3, TessellationQuality, Vector3};
use nalgebra::Rotation3;
use std::sync::PoisonError;

const ID: u32 = 14_569;

fn boxed(min: [f64; 3], max: [f64; 3]) -> Mesh {
    GeometryRouter::make_box_mesh(min.into(), max.into())
}

/// Only the first cut can fail. Its cutter is two boxes a hair off the host's
/// faces: they exhaust an exact budget of 1, and their bounds hold the whole
/// host, so the #635 fallback does not cut them either. The second cut takes
/// `bounds`, a plain window, without the kernel.
fn context(bounds: Option<(Point3<f64>, Point3<f64>)>) -> VoidContext {
    let (y, z) = (0.15 + 1.3e-4, 1.0 + 1.7e-4);
    let mut cutter = boxed([-1.3, -y, -z], [-0.3, y, z]);
    cutter.merge(&boxed([0.3, -y, -z], [1.3, y, z]));
    let mut frame = OpeningFrame::from_depth(Vector3::y()).unwrap();
    frame.near_axis_bounds = bounds;
    let opening = CutterKind::DiagonalRectangular(cutter, frame);
    VoidContext {
        openings: vec![opening.clone()],
        merged_openings: vec![opening],
        param: None,
        bool2d: None,
    }
}

#[test]
fn a_first_cut_the_kernel_gave_up_on_is_made_again() {
    let _lock = budget::GLOBAL_CAP_LOCK
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let window = (Point3::new(-0.5, -0.2, -0.5), Point3::new(0.5, 0.2, 0.5));
    // The wall is 2 m x 0.3 m x 2 m, the window 1 m x 1 m.
    for (bounds, volume) in [(None, 1.2), (Some(window), 0.9)] {
        let profile = budget::TestProfile::new();
        profile.set_element_cap(Some(1));
        budget::begin_element();
        let execution = Execution::new(TessellationQuality::default());
        let cut = cut(
            &execution,
            boxed([-1.0, -0.15, -1.0], [1.0, 0.15, 1.0]),
            &context(bounds),
            ID,
        );
        assert!(budget::tripped(), "the first cut exhausts the budget");
        let left = signed_volume(&cut).abs();
        assert!((left - volume).abs() < 1.0e-4, "{bounds:?} left {left} m³");
        assert!(!open_without_slivers(&cut), "{bounds:?} left the host open");
        // The records are those of the cut that is kept.
        assert_eq!(execution.failed(), bounds.is_none(), "{bounds:?}");
        assert_eq!(execution.gave_up_since(0), bounds.is_none(), "{bounds:?}");
    }
}

/// #14855: a wall that left the parametric cut only for the turn of a recess
/// goes back to it before the bounds are tried.
#[test]
fn a_wall_that_left_the_parametric_cut_goes_back_to_it() {
    let _lock = budget::GLOBAL_CAP_LOCK
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    crate::rect_fast::param_set_enabled_override(Some(true));
    let bounds = (Point3::new(-0.5, -0.2, -0.5), Point3::new(0.5, 0.2, 0.5));
    let mut ctx = context(Some(bounds));
    // A recess of 1 m x 1 m, 0.15 m deep, extruded across the wall. Its turn
    // puts the ends 0.4 mm off.
    let turn = Rotation3::from_axis_angle(&Vector3::z_axis(), 0.0008);
    let across = Rotation3::from_axis_angle(&Vector3::x_axis(), -std::f64::consts::FRAC_PI_2);
    let rect = |r: Rotation3<f64>, center, half| RectParam { r: r.into_inner(), center, half };
    ctx.param = Some(ParamRectCut {
        host: rect(Rotation3::identity(), Point3::origin(), [1.0, 0.15, 1.0]),
        openings: vec![rect(turn * across, Point3::new(0.0, 0.1, 0.0), [0.5, 0.5, 0.1])],
    });
    let profile = budget::TestProfile::new();
    profile.set_element_cap(Some(1));
    budget::begin_element();
    let cut = cut(
        &Execution::new(TessellationQuality::default()),
        boxed([-1.0, -0.15, -1.0], [1.0, 0.15, 1.0]),
        &ctx,
        ID,
    );
    crate::rect_fast::param_set_enabled_override(None);
    assert!(budget::tripped(), "the first cut is not the parametric one");
    let left = signed_volume(&cut).abs();
    // The bounds would leave 0.9 m³.
    assert!((left - 1.05).abs() < 1.0e-3, "left {left} m³");
}
