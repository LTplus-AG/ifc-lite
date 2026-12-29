// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The second cut of `closed_cut` when the kernel gives up on the first
//! (#14569): the host then comes back closed, but without its opening.

use super::super::{CutterKind, OpeningFrame};
use super::*;
use crate::kernel::budget;
use crate::mesh_check::signed_volume;
use crate::{GeometryRouter, Point3, TessellationQuality, Vector3};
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

/// #14853: discard rejected geometry, but keep each actual kernel failure
/// once, both without a retry and after a second unsuccessful attempt.
#[test]
fn terminal_split_rejection_preserves_kernel_failures_14853() {
    // The prism switch is cached. In each child run only this test, with
    // both rectangular shortcuts off so the exact budget governs the cut.
    const CHILD: &str = "IFC_LITE_SPLIT_FAILURE_14853";
    let Ok(route) = std::env::var(CHILD) else {
        let name = "router::voids::closed_cut::tests::terminal_split_rejection_preserves_kernel_failures_14853";
        for prism in ["0", "1"] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", name, "--nocapture"])
                .env(CHILD, prism)
                .env("IFC_LITE_PRISM_CUT", prism)
                .env("IFC_LITE_RECT_FAST", "0")
                .env("IFC_LITE_VOID_2D", "0")
                .env_remove("IFC_LITE_CSG_BUDGET")
                .env_remove("IFC_LITE_CSG_ELEMENT_BUDGET")
                .output()
                .expect("run the split-wall budget control");
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(
                output.status.success() && stdout.contains("1 passed; 0 failed"),
                "prism={prism}: {stdout}\n{}", String::from_utf8_lossy(&output.stderr)
            );
        }
        return;
    };
    let expected = match route.as_str() {
        "0" => 1,
        "1" => 2,
        _ => panic!("unexpected prism setting: {route}"),
    };
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1));
    profile.set_element_cap(Some(1));
    budget::begin_element();

    // The layers touch across y=0.05. Both extend past the two cutter
    // lobes in Z, so the cutter bounds cannot engulf the wall. The gap
    // between lobes prevents a single prism from taking the first cut.
    let mut host = boxed([-1.0, -0.15, -1.5], [1.0, 0.05, 1.5]);
    host.merge(&boxed([-1.0, 0.05, -1.5], [1.0, 0.15, 1.5]));
    let ctx = context(Some((
        Point3::new(-1.3, -0.15013, -1.00017),
        Point3::new(1.3, 0.15013, 1.00017),
    )));
    let execution = Execution::new(TessellationQuality::default());
    let result = cut(&execution, host.clone(), &ctx, ID);
    assert!(budget::tripped());
    assert!(execution.gave_up_since(0));
    assert_eq!(result.positions, host.positions);
    assert_eq!(result.indices, host.indices);

    let router = GeometryRouter::new();
    execution.finish().publish(&router);
    let failures = router.take_csg_failures();
    assert_eq!(failures[&ID].len(), expected);
    assert!(failures[&ID].iter().all(|failure| matches!(
        failure.reason, crate::diagnostics::BoolFailureReason::OperandTooLarge { .. }
    )));
    assert_eq!(router.take_host_opening_diagnostics()[&ID].csg_failure_count, expected);
    assert!(!router.host_consumed_by_void(ID));
}

/// #14853: a 40 mm cube straddling the interface removes 0.064 L.
/// Exercise both the ordinary dispatcher and the exact retry entry.
#[test]
fn split_cavity_obeys_the_quality_floor_14853() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let mut host = boxed([-1.0, -0.15, -1.0], [1.0, 0.0, 1.0]);
    host.merge(&boxed([-1.0, 0.0, -1.0], [1.0, 0.15, 1.0]));
    let tool = boxed([-0.02; 3], [0.02; 3]);
    let mut frame = OpeningFrame::from_depth(Vector3::y()).unwrap();
    frame.near_axis_bounds = Some((Point3::from([-0.02; 3]), Point3::from([0.02; 3])));
    assert_split_floor(&host, tool, frame, 0.000064);

    // #15554: rotation puts the bounds above 0.100 L while the actual
    // 400 × 5 × 40 mm opening still occupies only 0.080 L.
    let mut tool = boxed([-0.2, -0.0025, -0.02], [0.2, 0.0025, 0.02]);
    let (sin, cos) = 0.5_f64.to_radians().sin_cos();
    for p in tool.positions.chunks_exact_mut(3).chain(tool.normals.chunks_exact_mut(3)) {
        let (x, y) = (f64::from(p[0]), f64::from(p[1]));
        p[0] = (cos * x - sin * y) as f32;
        p[1] = (sin * x + cos * y) as f32;
    }
    let (lo, hi) = tool.bounds();
    let size = hi - lo;
    assert!(size.x * size.y * size.z > 0.0001);
    assert!((signed_volume(&tool).abs() - 0.000080).abs() < 0.00000001);
    let mut frame = OpeningFrame::from_depth(Vector3::new(-sin, cos, 0.0)).unwrap();
    frame.near_axis_bounds = Some((lo.cast(), hi.cast()));
    assert_split_floor(&host, tool.clone(), frame.clone(), 0.000080);

    // Moving the same small cutter clear of the wall is a clean miss (#15554).
    for p in tool.positions.chunks_exact_mut(3) {
        p[0] += 10.2;
    }
    let (lo, hi) = tool.bounds();
    assert!(lo.x > host.bounds().1.x);
    frame.near_axis_bounds = Some((lo.cast(), hi.cast()));
    let opening = CutterKind::DiagonalRectangular(tool, frame);
    let ctx = VoidContext {
        openings: vec![opening.clone()],
        merged_openings: vec![opening],
        param: None,
        bool2d: None,
    };
    // The exact path welds the host to the kernel grid before skipping
    // disjoint cutters. A clean miss may preserve either representation.
    let mut snapped = host.clone();
    for coord in &mut snapped.positions {
        *coord = crate::kernel::mesh_bridge::snap(f64::from(*coord)) as f32;
    }
    for exact in [false, true] {
        budget::begin_element();
        let execution = Execution::new(TessellationQuality::Medium);
        let result = if exact {
            execution.cut_in_host_frame(host.clone(), &ctx, ID)
        } else {
            execution.cut_original_host(host.clone(), &ctx, ID)
        };
        assert!(!execution.gave_up_since(0), "disjoint exact={exact}");
        assert_eq!(result.triangle_count(), host.triangle_count());
        let expected = if result.bounds() == host.bounds() { &host } else { &snapped };
        assert_eq!(result.bounds(), expected.bounds());
        assert!((signed_volume(&result) - signed_volume(expected)).abs() < 1e-8);
    }
}

fn assert_split_floor(host: &Mesh, tool: Mesh, frame: OpeningFrame, volume: f64) {
    let opening = CutterKind::DiagonalRectangular(tool, frame);
    let ctx = VoidContext {
        openings: vec![opening.clone()],
        merged_openings: vec![opening],
        param: None,
        bool2d: None,
    };
    for exact in [false, true] {
        for (quality, expected) in [(TessellationQuality::Medium, 0.0), (TessellationQuality::High, volume)] {
            budget::begin_element();
            let execution = Execution::new(quality);
            let result = if exact {
                execution.cut_in_host_frame(host.clone(), &ctx, ID)
            } else {
                execution.cut_original_host(host.clone(), &ctx, ID)
            };
            assert_eq!(execution.gave_up_since(0), expected == 0.0, "{quality:?} exact={exact}");
            if expected == 0.0 {
                assert_eq!(result.indices, host.indices);
                assert_eq!(result.positions, host.positions);
            }
            let removed = signed_volume(host) - signed_volume(&result);
            assert!((removed - expected).abs() < 1e-8, "{quality:?} exact={exact}: {removed}");
        }
    }
}
