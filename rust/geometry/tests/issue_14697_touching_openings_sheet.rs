// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14697: an opening authored as two boxes that meet inside a turned wall
//! kept a sheet of wall between them. f32 storage moved the shared face apart,
//! and the cut was closed, so nothing sent it to the snapped retry.

mod voids_common;

use ifc_lite_geometry::mesh_check::{strictly_paired_at, triangle_shape};
use ifc_lite_geometry::Mesh;
use ifc_lite_testkit::mesh::signed_volume;
use voids_common::turned_wall::TurnedWall;

/// A door and a window sharing a jamb, each two half-depth boxes, 300 m out.
#[test]
fn no_sheet_stays_between_two_touching_boxes() {
    for (degrees, at, thickness) in
        [(20.0_f64, [300e3, 300e3], 300.0), (17.0, [200e3, 200e3], 200.0), (35.0, [200e3, 200e3], 300.0)]
    {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let meet = thickness / 2.0;
        let mut wall = TurnedWall {
            run: [cos, sin],
            at,
            size: [2800.0, thickness, 3000.0],
            openings: vec![
                [400.0, 1400.0, meet, thickness + 300.0, -15.0, 2295.0],
                [400.0, 1400.0, -300.0, meet, -15.0, 2295.0],
                [1400.0, 2300.0, meet, thickness + 300.0, 385.0, 2295.0],
                [1400.0, 2300.0, -300.0, meet, 385.0, 2295.0],
            ],
        };
        check_wall(&wall, false);
        // #14697: centres round in world space before the RTC subtraction.
        check_wall_at(&wall, false, [2_600_000.0, 1_200_000.0]);
        // The other half may be listed first, with an unrelated box in between.
        wall.openings.swap(0, 3);
        check_wall(&wall, false);
    }
}

/// Positive control for the sheet detector. The same halves separated
/// by 10 mm of real wall must leave interior faces in place.
#[test]
fn an_authored_web_between_recesses_survives_14697() {
    let (sin, cos) = 20.0_f64.to_radians().sin_cos();
    let wall = TurnedWall {
        run: [cos, sin],
        at: [300e3, 300e3],
        size: [2800.0, 300.0, 3000.0],
        openings: vec![
            [400.0, 1400.0, -300.0, 145.0, 385.0, 2295.0],
            [400.0, 1400.0, 155.0, 600.0, 385.0, 2295.0],
        ],
    };
    check_wall(&wall, true);
}

fn check_wall(wall: &TurnedWall, expect_web: bool) {
    check_wall_at(wall, expect_web, [0.0; 2]);
}

fn check_wall_at(wall: &TurnedWall, expect_web: bool, rtc_m: [f64; 2]) {
    for local in [true, false] {
        let mesh = wall.cut_with_rtc(local, rtc_m);
        assert!(
            strictly_paired_at(&mesh, 1000.0),
            "non-manifold cut, local={local}, rtc={rtc_m:?}, run={:?}, size={:?}",
            wall.run, wall.size
        );
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        let expected = wall.volume();
        assert!((volume - expected).abs() <= expected / 2000.0, "{volume} vs {expected}, local={local}");
        assert_eq!(mid_depth_face(wall, &mesh), expect_web, "local={local}");
    }
}

/// A sheet can enclose almost no volume and still block the opening.
/// Project each triangle back onto the wall normal. A cap lies wholly
/// in the central 20% of the depth, unlike a through jamb or sill.
fn mid_depth_face(wall: &TurnedWall, mesh: &Mesh) -> bool {
    let [cos, sin] = wall.run;
    let [x, y] = wall.at;
    let depth = |id: u32| {
        let i = id as usize * 3;
        let dx = f64::from(mesh.positions[i]) * 1000.0 - x;
        let dy = f64::from(mesh.positions[i + 1]) * 1000.0 - y;
        (dy * cos - dx * sin) / wall.size[1]
    };
    mesh.indices.as_chunks::<3>().0.iter().any(|tri| {
        let [a, b, c] = tri.map(depth);
        (0.4..0.6).contains(&a)
            && (a.max(b).max(c) - a.min(b).min(c)) * wall.size[1] < 0.5
    })
}

/// #14697 and #10381. A third box just grazes the end of a turned
/// wall. Repairing the split doorway must not reintroduce sliver chips.
#[test]
fn a_split_door_and_a_grazing_cutter_share_the_same_repair() {
    let (sin, cos) = 20.0_f64.to_radians().sin_cos();
    let mut wall = TurnedWall {
        run: [cos, sin],
        at: [300e3, 300e3],
        size: [2800.0, 300.0, 3000.0],
        openings: vec![
            [400.0, 1400.0, -300.0, 150.0, -15.0, 2295.0],
            [400.0, 1400.0, 150.0, 600.0, -15.0, 2295.0],
        ],
    };
    let expected = wall.volume();
    wall.openings.push([2800.0, 3400.0, -300.0, 600.0, 385.0, 2295.0]);
    for local in [true, false] {
        let mesh = wall.cut(local);
        assert!(strictly_paired_at(&mesh, 1000.0), "torn wall, local={local}");
        assert!(!mid_depth_face(&wall, &mesh), "blocked door, local={local}");
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume - expected).abs() <= expected / 2000.0, "{volume} vs {expected}");
        assert_eq!(triangle_shape(&mesh).slivers, 0, "chips on the wall end, local={local}");
    }
}

/// #14697. The exact cutter skips a small unrelated recess on both attempts.
/// The fast paths cache their switches, so isolate this case in a child.
#[test]
fn an_undersized_recess_does_not_veto_a_split_door_repair() {
    let switches = ["IFC_LITE_RECT_FAST", "IFC_LITE_VOID_2D", "IFC_LITE_PRISM_CUT"];
    if switches.iter().any(|key| std::env::var(key).as_deref() != Ok("0")) {
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "an_undersized_recess_does_not_veto_a_split_door_repair", "--nocapture"])
            .envs(switches.map(|key| (key, "0")))
            .output()
            .expect("run the exact cutter");
        let out = String::from_utf8_lossy(&run.stdout);
        let err = String::from_utf8_lossy(&run.stderr);
        assert!(run.status.success() && out.contains("1 passed"), "{out} {err}");
        return;
    }
    let (sin, cos) = 20.0_f64.to_radians().sin_cos();
    let wall = TurnedWall {
        run: [cos, sin],
        at: [300e3, 300e3],
        size: [2800.0, 300.0, 3000.0],
        openings: vec![
            // Model a 60 µm separation inside the 100 µm frame tolerance.
            [400.0, 1400.0, -300.0, 150.0, -15.0, 2295.0],
            [400.0, 1400.0, 150.06, 600.0, -15.0, 2295.0],
            // 5 × 5 × 40 mm = 1 ml, below the default 100 ml floor.
            [2100.0, 2105.0, -10.0, 30.0, 900.0, 905.0],
        ],
    };
    check_wall(&wall, false);
}
