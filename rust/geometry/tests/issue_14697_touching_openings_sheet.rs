// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14697: an opening authored as two boxes that meet inside a turned wall
//! kept a sheet of wall between them. f32 storage moved the shared face apart,
//! and the cut was closed, so nothing cut it again.

mod voids_common;

use voids_common::turned_wall::{Box6, TurnedWall};

/// A 2.8 x 0.3 x 3 m wall turned 20 degrees in plan, `away` mm out.
fn wall(away: f64, openings: Vec<Box6>) -> TurnedWall {
    let (sin, cos) = 20.0_f64.to_radians().sin_cos();
    TurnedWall { run: [cos, sin], at: [away; 2], size: [2800.0, 300.0, 3000.0], openings }
}

/// A door and a window sharing a jamb, each two half-depth boxes, 300 m out.
#[test]
fn no_sheet_stays_between_two_touching_boxes() {
    for (degrees, away, thickness, [left, jamb, right]) in [
        (20.0_f64, 300e3, 300.0, [400.0, 1400.0, 2300.0]),
        (17.0, 200e3, 200.0, [400.0, 1400.0, 2300.0]),
        (35.0, 200e3, 300.0, [400.0, 1400.0, 2300.0]),
        // Boxes 17 um apart: only rounding in the world explains that.
        (20.0, 300e3, 300.0, [400.0, 1000.0, 1500.0]),
    ] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let meet = thickness / 2.0;
        let wall = TurnedWall {
            run: [cos, sin],
            at: [away; 2],
            size: [2800.0, thickness, 3000.0],
            openings: vec![
                [left, jamb, meet, thickness + 300.0, -15.0, 2295.0],
                [left, jamb, -300.0, meet, -15.0, 2295.0],
                [jamb, right, meet, thickness + 300.0, 385.0, 2295.0],
                [jamb, right, -300.0, meet, 385.0, 2295.0],
            ],
        };
        wall.assert_cut_as_authored();
        for local_frame in [true, false] {
            let mesh = wall.cut_as_stored(local_frame);
            let hits = |x| wall.hits(&mesh, x, 1000.3);
            assert_eq!((hits(left + 307.0), hits(jamb + 207.0)), (0, 0), "{degrees} degrees, local frame {local_frame}");
        }
    }
}

/// 80 um of wall between two openings is material: height does not get coarser
/// with the distance in plan.
#[test]
fn a_strip_of_wall_between_two_openings_stays() {
    for away in [0.0, 300e3] {
        let wall = wall(
            away,
            vec![[400.0, 1400.0, -300.0, 600.0, 500.0, 1500.0], [400.0, 1400.0, -300.0, 600.0, 1500.08, 2500.0]],
        );
        for local_frame in [true, false] {
            let mesh = wall.cut(local_frame);
            let hits = |z| wall.hits(&mesh, 907.0, z);
            assert_eq!((hits(1000.3), hits(2000.3)), (0, 0), "{away} mm out: the openings");
            assert_eq!(hits(1500.04), 2, "{away} mm out, local frame {local_frame}: the strip");
        }
    }
}

/// 0.49 mm of wall between two openings, 5 km out: f32 is that coarse there, but
/// not in a wall stored relative to its own origin.
#[test]
fn a_post_stays_in_a_wall_stored_near_its_own_origin() {
    let wall = wall(
        5.0e6,
        vec![[400.0, 1000.0, -300.0, 600.0, 500.0, 2500.0], [1000.488, 1600.0, -300.0, 600.0, 500.0, 2500.0]],
    );
    let mesh = wall.cut_as_stored(true);
    assert_ne!(mesh.origin, [0.0; 3], "premise: stored relative to its own origin");
    let hits = |x| wall.hits(&mesh, x, 1000.3);
    assert_eq!((hits(707.0), hits(1307.0)), (0, 0), "the openings");
    assert_eq!(hits(1000.244), 2, "the post");
}

/// A slot 0.5 mm high beside a doorway made of two boxes stays open.
#[test]
fn a_slot_beside_a_touching_pair_stays_open() {
    let wall = wall(
        300e3,
        vec![
            [400.0, 1400.0, 150.0, 600.0, -15.0, 2295.0],
            [400.0, 1400.0, -300.0, 150.0, -15.0, 2295.0],
            [1600.0, 2400.0, -300.0, 600.0, 900.0, 900.5],
        ],
    );
    for local_frame in [true, false] {
        let mesh = wall.cut(local_frame);
        assert_eq!(wall.hits(&mesh, 907.0, 1000.3), 0, "local frame {local_frame}: the doorway");
        assert_eq!(wall.hits(&mesh, 2007.0, 1000.3), 2, "local frame {local_frame}: the wall");
        assert_eq!(wall.hits(&mesh, 2007.0, 900.25), 0, "local frame {local_frame}: the slot");
    }
}

/// The limit of the alignment. Within 1 km f32 moves faces by up to 86 um, so
/// wall thinner than 0.19 mm between two openings can read as one face there;
/// near the origin 0.16 mm stays, and 0.5 mm stays 850 m out.
#[test]
fn thin_wall_between_openings_stays_near_the_origin_and_half_a_millimetre_far_out() {
    for (away, web) in [(0.0, 0.16), (850e3, 0.5)] {
        let half = web / 2.0;
        let along = [
            [340.0, 1000.0 - half, -100.0, 400.0, 500.0, 2500.0],
            [1000.0 + half, 1600.0, -100.0, 400.0, 500.0, 2500.0],
        ];
        for degrees in [20.0_f64, 45.0] {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let wall = TurnedWall { run: [cos, sin], ..wall(away, along.to_vec()) };
            for local_frame in [true, false] {
                let mesh = wall.cut_as_stored(local_frame);
                let hits = |x| wall.hits(&mesh, x, 1000.3);
                assert_eq!((hits(707.0), hits(1307.0)), (0, 0), "{away} mm out: the openings");
                assert_eq!(hits(1000.0), 2, "{away} mm out, {degrees} degrees, local frame {local_frame}: {web} mm");
            }
        }
    }
}

/// A wall across the 1 km line: the doorway's boxes are stored in the world, the
/// third opening near its own origin. The doorway comes out as without it.
#[test]
fn an_opening_beyond_1_km_leaves_the_doorway_before_it_open() {
    for third in [vec![], vec![[30000.0, 31000.0, -300.0, 600.0, 900.0, 2000.0]]] {
        let doorway = [
            [400.0, 1000.0, 150.0, 600.0, -15.0, 2295.0],
            [400.0, 1000.0, -300.0, 150.0, -15.0, 2295.0],
            [1000.0, 1500.0, 150.0, 600.0, 385.0, 2295.0],
            [1000.0, 1500.0, -300.0, 150.0, 385.0, 2295.0],
        ];
        let wall = TurnedWall {
            at: [990e3, 300e3],
            size: [40000.0, 300.0, 3000.0],
            ..wall(0.0, [doorway.to_vec(), third.clone()].concat())
        };
        for local_frame in [true, false] {
            let mesh = wall.cut_as_stored(local_frame);
            let hits = |x| wall.hits(&mesh, x, 1000.3);
            assert_eq!((hits(707.0), hits(1207.0)), (0, 0), "{} openings, local frame {local_frame}", 4 + third.len());
            assert_eq!(hits(30500.0), if third.is_empty() { 2 } else { 0 }, "the third opening");
        }
    }
}

/// #14697: one opening straddles the storage threshold. Its near half was
/// rounded in world coordinates, the other relative to its own centre. At
/// 45 degrees the shared plane rounds from 3475.1q to 3476q on one side,
/// leaving a 39 um gap between the cutters before alignment.
#[test]
fn a_seam_across_the_storage_threshold_stays_open_in_either_order() {
    // The default analytic cut can bypass the wall frame. Repeat on the
    // exact route, where the two halves must also become one cutter before
    // subtraction. The final ray alone can miss an unmerged pair.
    const EXACT: &str = "IFC_LITE_MIXED_FRAME_14697";
    let exact = std::env::var_os(EXACT).is_some();
    if !exact {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "a_seam_across_the_storage_threshold_stays_open_in_either_order", "--nocapture"])
            .envs(["IFC_LITE_RECT_FAST", "IFC_LITE_VOID_2D", "IFC_LITE_PRISM_CUT"].map(|key| (key, "0")))
            .env(EXACT, "1")
            .output()
            .unwrap();
        assert!(child.status.success(), "{}", String::from_utf8_lossy(&child.stderr));
        assert!(String::from_utf8_lossy(&child.stdout).contains("1 passed"), "exact route did not run");
    }
    let step = 1000.0 / 16384.0; // one f32 step in mm at 1 km
    let q = step * std::f64::consts::FRAC_1_SQRT_2;
    let seam = 3475.1 * q;
    let halves = [
        [9268.0 * q, 32438.0 * q, -300.0, seam, 500.0, 2500.0],
        [9268.0 * q, 32438.0 * q, seam, 13902.0 * q, 500.0, 2500.0],
    ];
    // Move the seam midpoint from the original case to just either side
    // of 1 km without changing the grid phase. The last offset puts both
    // halves below 1 km, beside an unrelated opening with its own origin.
    for offset in [0, 496, 498, 4096] {
        let at = [999500.0 - f64::from(offset) * step, 800500.0];
        for swapped in [false, true] {
            let mut openings = halves.to_vec();
            if swapped {
                openings.reverse();
            }
            let neighbour = offset == 4096;
            if neighbour {
                openings.push([2100.0, 2400.0, -300.0, 600.0, 500.0, 2500.0]);
            }
            let wall = TurnedWall {
                run: [std::f64::consts::FRAC_1_SQRT_2; 2],
                at,
                size: [2800.0, 300.0, 3000.0],
                openings,
            };
            let router = ifc_lite_geometry::GeometryRouter::with_scale_and_local_frame(0.001, true);
            let mesh = wall.cut_with_router(&router);
            let hits = |x| wall.hits(&mesh, x, 1000.3);
            assert_eq!(hits(907.0), 0, "offset {offset}, swapped {swapped}: sheet");
            assert_eq!(hits(1707.0), 2, "offset {offset}, swapped {swapped}: wall");
            assert_eq!(hits(2207.0), if neighbour { 0 } else { 2 }, "offset {offset}, swapped {swapped}");
            if exact {
                let diagnostics = router.take_host_opening_diagnostics();
                let host = diagnostics.values().next().expect("one wall cut");
                assert_eq!(
                    host.rect_boxes_processed, 1 + usize::from(neighbour),
                    "offset {offset}, swapped {swapped}: the two halves must merge"
                );
            }
        }
    }
}
