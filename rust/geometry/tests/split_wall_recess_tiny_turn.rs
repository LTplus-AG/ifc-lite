// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13090: a wall turned by float noise kept its flush recess on the default
//! route but had it cut through the core on the exact route. The welded outer
//! face sat 7.690 um past the authored face, against a recess tolerance of
//! 7.629 um, half a grid step, so the recess read as floating inside the wall.
//! On an unturned wall the check that the authored box holds only air rescues
//! it; turned, the core face flush with the box leans 0.17 to 1.2 um into it.

#[path = "split_wall_recess/fixtures/host.rs"]
mod host;
// This target uses only `wall_with_finish` and `Recess` from the shared fixture.
#[allow(dead_code)]
#[path = "voids_common/split_wall.rs"]
mod split_wall;
mod voids_common;

use host::{finish_wall_volume, fixture_host};
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use split_wall::Recess;

/// Turns in radians, at and around the f32 noise of `cos(pi/2)`. A finish
/// ending at the recess edge leaves no material in the recess, so nothing
/// rescues a misread recess there.
fn tiny_turn_failures() -> Vec<String> {
    let mut failures = Vec::new();
    for turn_rad in [0.0_f64, 4.37e-8, 1.5e-7, 3e-7, -3e-7] {
        for recess in [Recess::FromInterface, Recess::ToInterfaceAtTop] {
            let content =
                split_wall::wall_with_finish([0.0; 2], turn_rad.to_degrees(), 2.274, recess, 1.0);
            let (mesh, _) = fixture_host(&content, false);
            let delta = (mesh_volume(&mesh) - finish_wall_volume(1.0)) * 1000.0;
            if !delta.is_finite() || delta.abs() > 0.1 {
                failures.push(format!("turn={turn_rad:e} rad {recess:?}: {delta:+.3} L"));
            }
        }
    }
    failures
}

#[test]
fn tiny_turn_flush_recess_keeps_the_core() {
    let failures = tiny_turn_failures();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn tiny_turn_flush_recess_keeps_the_core_on_the_exact_route() {
    use std::process::Command;
    const PROBE: &str = "IFCLITE_PROBE_TINY_TURN_RECESS";
    if std::env::var_os(PROBE).is_none() {
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tiny_turn_flush_recess_keeps_the_core_on_the_exact_route",
                "--nocapture",
            ])
            .env("IFC_LITE_PRISM_CUT", "0")
            .env("IFC_LITE_VOID_2D", "0")
            .env("IFC_LITE_RECT_FAST", "0")
            .env(PROBE, "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success(),
            "{stdout}\n{}",
            String::from_utf8_lossy(&child.stderr)
        );
        assert!(stdout.contains("1 passed; 0 failed"), "{stdout}");
        return;
    }
    let failures = tiny_turn_failures();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
