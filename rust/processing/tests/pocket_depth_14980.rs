// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A pocket keeps its authored depth however its slab is turned and whatever
//! lies beside it (#14980). Every row checks the volume counted on the authored
//! coordinates, the height of every floor, and that the slab is closed.
//!
//! The slab of the issue has a hole in its outline and three pockets. Turned by
//! 28 to 62 degrees, the pocket between the hole and another pocket was cut
//! 60 mm too deep: 2.2725 m3 instead of 2.2875 m3.

#[path = "common/host_volume.rs"]
mod host_volume;
#[path = "common/pocket_slab.rs"]
mod pocket_slab;
use pocket_slab::*;

const NORTH: [f64; 2] = [0.0, 700.0];
const SOUTH: [f64; 2] = [0.0, -700.0];
const NORTH_EAST: [f64; 2] = [700.0, 700.0];
const MIDDLE: [f64; 2] = [0.0, 0.0];

/// 500 mm square, open at the top, 50 mm higher than the slab.
fn opening(at: [f64; 2], floor: f64) -> Opening {
    Opening { plan: square(at, 500.0), floor, top: 50.0 }
}

fn pocket(at: [f64; 2]) -> Opening {
    opening(at, -150.0)
}

fn slab(holes: &[[f64; 2]], openings: Vec<Opening>, turn: f64) -> Slab {
    let holes = holes.iter().map(|at| square(*at, 500.0)).collect();
    Slab { plan: square(MIDDLE, 2500.0), holes, openings, step: 0.0, pitch: 0.0, turn }
}

/// The file of the issue, turned by `turn` degrees instead of 33.
fn issue(turn: f64) -> Slab {
    slab(&[MIDDLE], [SOUTH, NORTH, NORTH_EAST].map(pocket).to_vec(), turn)
}

/// What is wrong with the slab, if anything.
fn fault(what: &str, slab: &Slab) -> Option<String> {
    let out = outcome(&slab.ifc());
    let (expected, floors) = (slab.expected(), slab.wrong_floors(&out.result));
    let right = (out.volume - expected).abs() < 1.0e-4 && out.failures == 0 && out.open_edges == 0 && floors.is_empty();
    (!right).then(|| {
        format!(
            "{what}, pitched by {}, turned by {}: volume {:.4} for {expected:.4}, {} failed cuts, {} open edges, wrong floors {floors:?}",
            slab.pitch, slab.turn, out.volume, out.failures, out.open_edges,
        )
    })
}

fn check(rows: impl IntoIterator<Item = (&'static str, Slab)>) {
    let faults: Vec<String> = rows.into_iter().filter_map(|(what, slab)| fault(what, &slab)).collect();
    assert!(faults.is_empty(), "{}", faults.join("\n"));
}

#[test]
fn the_slab_of_the_issue_keeps_its_volume_and_floors() {
    assert!((issue(33.0).expected() - 2.2875).abs() < 1.0e-9);
    check([("issue", issue(33.0))]);
}

/// #14980: the north pocket reached 210 mm instead of 150 mm, leaving
/// 190 mm of material. A face at the right height alone could be a skin.
#[test]
fn turned_blind_pockets_leave_250_mm_of_solid_slab_14980() {
    let slab = issue(33.0);
    let out = outcome(&slab.ifc());
    check_solid_sections(&slab, &out);
}

/// Preserve the exact placements, profile order and coordinates in the report.
#[test]
fn original_three_pockets_beside_a_hole_14980() {
    let out = outcome(include_str!("fixtures/issue_14980.ifc"));
    check_solid_sections(&issue(33.0), &out);
    assert_eq!((out.failures, out.open_edges), (0, 0));
    assert!((out.volume - 2.2875).abs() < 1.0e-4, "got {} m3", out.volume);
}

/// #14980: isolate authored depth from the separate rim and volume checks.
#[test]
fn original_report_depth_only_14980() {
    let out = outcome(include_str!("fixtures/issue_14980.ifc"));
    check_solid_sections(&issue(33.0), &out);
}

#[test]
fn turned_report_depth_only_14980() {
    let source = include_str!("fixtures/issue_14980.ifc");
    let (prefix, direction) = source.split_once("#3=IFCDIRECTION((").unwrap();
    let (_, suffix) = direction.split_once("));").unwrap();
    let slab = issue(30.0);
    let (sin, cos) = slab.turn.to_radians().sin_cos();
    let turned = format!("{prefix}#3=IFCDIRECTION(({cos:?},{sin:?},0.));{suffix}");
    let out = outcome(&turned);
    check_solid_sections(&slab, &out);
}

/// At 30 degrees the north pocket can regain its floor while a seam opens
/// at the northeast pocket. Change just the placement direction of the report.
#[test]
fn turned_report_keeps_the_floor_and_closes_the_rim_14980() {
    use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};

    let source = include_str!("fixtures/issue_14980.ifc");
    let (prefix, direction) = source.split_once("#3=IFCDIRECTION((").unwrap();
    let (_, suffix) = direction.split_once("));").unwrap();
    let slab = issue(30.0);
    let (sin, cos) = slab.turn.to_radians().sin_cos();
    let turned = format!("{prefix}#3=IFCDIRECTION(({cos:?},{sin:?},0.));{suffix}");
    let out = outcome(&turned);

    // The original failure was closed but 60 mm too deep. Check the material
    // first so a closed overcut cannot pass as a repair of the seam.
    check_solid_sections(&slab, &out);
    assert_eq!(out.failures, 0);
    assert!((out.volume - 2.2875).abs() < 1.0e-4, "got {} m3", out.volume);

    // Distinguish a split rim from signed zero or a non-manifold edge.
    // The coarser ledger is diagnostic only. It can hide a 14 µm split.
    for part in out.result.meshes.iter().filter(|m| m.express_id == HOST) {
        let ledger = |key, policy| EdgeLedger::build_raw(&part.positions, &part.indices, key, policy);
        let exact = ledger(VertexKey::Bits, Degenerate::SkipEdge);
        if !exact.strictly_paired() {
            let folded = ledger(VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
            let grid = ledger(VertexKey::GridDiv(1.0e-4), Degenerate::SkipTriangle);
            panic!(
                "30° slab #27: {} edge defects, {:?}, {} unbalanced, {} after folding zero, {} at 0.1 mm",
                exact.undirected_defects(), exact.multiplicity_defects(), exact.unbalanced().count(),
                folded.unbalanced().count(), grid.unbalanced().count(),
            );
        }
    }
}

/// How far a side facet may lie off its authored wall, in mm: two steps of the
/// kernel's 15 µm snap grid. Rounded rim points are up to 24.2 µm off with #15837.
/// They depend on the pocket's depth, so two depths are not equal bit for bit.
const WALL_TOLERANCE: f64 = 0.03;

/// The authored walls as (axis across the wall, position on it, extent along it).
fn authored_walls(slab: &Slab) -> Vec<(usize, f64, [f64; 2])> {
    let plans = [slab.plan].into_iter().chain(slab.holes.iter().copied()).chain(slab.openings.iter().map(|o| o.plan));
    plans.flat_map(|plan| [0, 1].into_iter().flat_map(move |k| plan[k].map(|at| (k, at, plan[1 - k])))).collect()
}

/// The largest distance of a facet's corners from a wall, across it or past its ends.
fn off_wall(face: &[[f64; 3]; 3], (k, at, [from, to]): (usize, f64, [f64; 2])) -> f64 {
    face.iter().map(|p| (p[k] - at).abs().max(from - p[1 - k]).max(p[1 - k] - to)).fold(0.0, f64::max)
}

/// #14980: changing only the north recess depth cannot displace the adjacent
/// pocket, through hole or outer wall. The deeper control is independently
/// authored, and both cuts must keep every wall on its authored line.
#[test]
fn a_blind_floor_does_not_move_other_walls_14980() {
    use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    for turn in [30., 41., 43., 50., 52., 58., 59., 62., 44.5] {
        let slab = issue(turn);
        let mut control = issue(turn);
        control.openings[1].floor = -210.0;
        let shallow = outcome(&slab.ifc());
        let deep = outcome(&control.ifc());
        check_solid_sections(&slab, &shallow);
        for (layout, out) in [(&slab, &shallow), (&control, &deep)] {
            assert_eq!((out.failures, out.open_edges), (0, 0), "{turn}°");
            assert!(layout.wrong_floors(&out.result).is_empty(), "{turn}°");
            assert!((out.volume - layout.expected()).abs() < 1e-4, "{turn}°");
            for m in out.result.meshes.iter().filter(|m| m.express_id == HOST) {
                for key in [VertexKey::Bits, VertexKey::BitsZeroFolded] {
                    let edges =
                        EdgeLedger::build_raw(&m.positions, &m.indices, key, Degenerate::Reject);
                    assert!(!edges.rejected() && !edges.is_empty() && edges.strictly_paired(), "{turn}°");
                }
            }
        }
        // Every facet that is not level lies on one authored wall, and none is missing.
        let walls = authored_walls(&slab);
        for (depth, out) in [(150, &shallow), (210, &deep)] {
            let mut found = vec![false; walls.len()];
            for face in slab.faces(&out.result) {
                let heights = face.map(|p| p[2]);
                if heights.iter().all(|z| (z - heights[0]).abs() < 1.0) {
                    continue;
                }
                let distances = walls.iter().map(|wall| off_wall(&face, *wall)).enumerate();
                let (nearest, off) = distances.min_by(|a, b| a.1.total_cmp(&b.1)).unwrap();
                assert!(off < WALL_TOLERANCE, "{turn}°, {depth} mm: {face:?} is {off} mm off {:?}", walls[nearest]);
                found[nearest] = true;
            }
            assert!(found.iter().all(|f| *f), "{turn}°, {depth} mm: walls found {found:?} of {walls:?}");
        }
        for [_, _, z] in slab.faces(&shallow.result).into_iter().flatten() {
            assert!(z == 0.0 || z < -1.0, "{turn}°: off-plane top {z}");
        }
    }
}

fn check_solid_sections(slab: &Slab, out: &Outcome) {
    let faces = slab.faces(&out.result);
    let section = |at| {
        let mut hits: Vec<_> = crossings(&faces, at).collect();
        hits.sort_by(|a, b| a.0.total_cmp(&b.0));
        // A ray on a shared diagonal can hit both triangles of one face.
        // Opposite faces, even coincident ones, must remain distinguishable.
        hits.dedup_by(|a, b| a.1 == b.1 && (a.0 - b.0).abs() < 1.0e-6);
        let &[(back, false), (front, true)] = hits.as_slice() else {
            panic!("expected one solid interval at {at:?} mm, got {hits:?}");
        };
        assert!((back + 400.0).abs() < 0.05, "underside at {at:?} is {back} mm");
        (back, front)
    };

    // A web between grid positions is intact in both the small and 5 x 5 slabs.
    let (_, top) = section([-349.0, 357.0]);
    assert!(top.abs() < 0.05, "slab top is {top} mm");
    let centre = |plan: Rect| plan.map(|[lo, hi]| (lo + hi) * 0.5);
    for hole in &slab.holes {
        let [x, y] = centre(*hole);
        let at = [x + 31.0, y - 21.0];
        assert!(crossings(&faces, at).next().is_none(), "profile hole blocked at {at:?}");
    }

    // Sample near the centre and in all four corners of each 500 mm square.
    for opening in &slab.openings {
        let [x, y] = centre(opening.plan);
        for [dx, dy] in [[13., -7.], [-227., -211.], [227., -211.], [-227., 211.], [227., 211.]] {
            let at = [x + dx, y + dy];
            let (back, floor) = section(at);
            let depth = top - floor;
            let wall = floor - back;
            assert!(
                (depth - 150.0).abs() < 0.05 && (wall - 250.0).abs() < 0.05,
                "pocket at {at:?} mm: depth {depth} mm, back wall {wall} mm",
            );
        }
    }
}

#[test]
fn pockets_keep_their_depth_at_every_turn() {
    let turns = [0.0, 10.0, 26.0, 27.0, 28.0, 29.0, 40.0, 44.0, 45.0, 46.0, 50.0, 61.0, 62.0, 63.0, 64.0, 80.0, 90.0];
    check(turns.map(|turn| ("issue", issue(turn))));
}

/// Every degree and a finer step where the result changed. Run by hand.
#[test]
#[ignore = "the full sweep takes minutes; the turns that matter run above"]
fn pockets_keep_their_depth_at_every_degree() {
    let fine = [26.4, 26.6, 26.8, 27.5, 28.5, 44.5, 44.9, 45.1, 45.5, 61.5, 62.5, 63.2, 63.4, 63.6];
    check((0..=90).map(f64::from).chain(fine).map(|turn| ("issue", issue(turn))));
}

#[test]
fn pockets_on_every_side_of_a_hole_keep_their_depth() {
    let around: Vec<[f64; 2]> =
        (0..9).filter(|k| *k != 4).map(|k| [f64::from(k % 3 - 1) * 700.0, f64::from(k / 3 - 1) * 700.0]).collect();
    let hole = opening(MIDDLE, -450.0);
    let three = [SOUTH, NORTH, NORTH_EAST].map(pocket);
    check([0.0, 33.0, 45.0].into_iter().flat_map(|turn| {
        [
            ("pocket and hole swapped", slab(&[NORTH], [SOUTH, MIDDLE, NORTH_EAST].map(pocket).to_vec(), turn)),
            ("north first", slab(&[MIDDLE], [NORTH, SOUTH, NORTH_EAST].map(pocket).to_vec(), turn)),
            ("east and west", slab(&[MIDDLE], [[700.0, 0.0], [-700.0, 0.0], [-700.0, 700.0]].map(pocket).to_vec(), turn)),
            ("all around", slab(&[MIDDLE], around.iter().copied().map(pocket).collect(), turn)),
            ("hole cut first", slab(&[], [vec![hole], three.to_vec()].concat(), turn)),
            ("hole cut last", slab(&[], [three.to_vec(), vec![hole]].concat(), turn)),
        ]
    }));
}

/// The part of a pocket that lies beside the hole keeps its floor.
#[test]
fn a_pocket_across_the_edge_of_a_hole_keeps_its_depth() {
    let far = [800.0, 800.0];
    check([0.0, 33.0, 45.0].into_iter().flat_map(|turn| {
        [
            ("across two edges", slab(&[MIDDLE], [far, [0.0, 400.0], [0.0, -400.0]].map(pocket).to_vec(), turn)),
            ("across a corner", slab(&[MIDDLE], [far, [100.0, 300.0]].map(pocket).to_vec(), turn)),
        ]
    }));
}

fn five_by_five(is_hole: impl Fn(usize) -> bool) -> Slab {
    let places: Vec<[f64; 2]> = (0..25).map(|k| [f64::from(k % 5 - 2) * 700.0, f64::from(k / 5 - 2) * 700.0]).collect();
    let pick = |hole: bool| (0..25).filter(|k| is_hole(*k) == hole).map(|k| places[k]).collect::<Vec<_>>();
    let openings = pick(false).into_iter().map(pocket).collect();
    Slab { plan: square(MIDDLE, 3900.0), ..slab(&pick(true), openings, 33.0) }
}

/// The staggered holes exercise the open-edge regression independently.
#[test]
fn twenty_pockets_beside_five_holes_keep_their_depth() {
    let slab = five_by_five(|k| (k % 5 + 2 * (k / 5)).is_multiple_of(5));
    assert!((slab.expected() - 4.834).abs() < 1.0e-9);
    check([("5 x 5", slab)]);
}

/// #14980 controls. The same number of holes, aligned in a single column,
/// produced one and three 60 mm overcuts with zero reported failures or tears.
#[test]
fn five_by_five_pockets_behind_a_column_of_holes_14980() {
    for column in [2, 3] {
        let slab = five_by_five(|k| k % 5 == column);
        let out = outcome(&slab.ifc());
        assert_eq!(slab.openings.len(), 20);
        assert_eq!(slab.holes.len(), 5);
        check_solid_sections(&slab, &out);
        assert!(slab.wrong_floors(&out.result).is_empty(), "column {column}");
        assert_eq!((out.failures, out.open_edges), (0, 0), "column {column}");
        // 3.9² × 0.4 less five through holes and twenty blind pockets.
        assert!((out.volume - 4.834).abs() < 1.0e-4, "column {column}: {} m3", out.volume);
    }
}

/// An opening that ends on the host's far face leaves the host and is still
/// cut clean through, with no skin over it.
#[test]
fn an_opening_that_leaves_the_host_is_cut_through() {
    let flush = |at| opening(at, -400.0);
    check([0.0, 33.0, 45.0].into_iter().flat_map(|turn| {
        let stepped = |openings| Slab { step: 200.0, ..slab(&[], openings, turn) };
        [
            ("flush beside a hole", slab(&[MIDDLE], [SOUTH, NORTH, NORTH_EAST].map(flush).to_vec(), turn)),
            ("across the slab's edge", slab(&[MIDDLE], [[1250.0, 700.0], [-1250.0, -700.0], [700.0, -1250.0]].map(flush).to_vec(), turn)),
            ("thin part of a stepped slab", stepped(vec![flush([-700.0, 0.0]), flush([700.0, 0.0])])),
        ]
    }));
}

/// An opening across the step of a slab ends on the underside of the thin part
/// and inside the thick one. It opens the thin part, with no skin left over it,
/// and goes no deeper into the thick part than authored. On a pitched slab the
/// two faces that meet there are rounded.
#[test]
fn an_opening_across_a_step_opens_only_the_thin_part() {
    check([0.0, 33.0, 45.0].into_iter().flat_map(|turn| {
        [0.0, 10.0, 30.0].into_iter().flat_map(move |pitch| {
            let stepped = |at| Slab { step: 200.0, pitch, ..slab(&[], vec![opening(at, -400.0)], turn) };
            [
                ("mostly over the thick part", stepped([100.0, 0.0])),
                ("mostly over the thin part", stepped([-100.0, 700.0])),
            ]
        })
    }));
}

/// A skylight whose two ends lie on the faces of a turned roof, level or pitched.
/// Its corners stay in the cut as those of a pocket do.
#[test]
fn a_skylight_in_a_turned_roof_is_cut_through() {
    check([0.0, 33.0, 45.0].into_iter().flat_map(|turn| {
        [0.0, 10.0, 30.0].into_iter().flat_map(move |pitch| {
            let skylight = |at| Opening { plan: square(at, 500.0), floor: -400.0, top: 0.0 };
            let roof = |holes: &[[f64; 2]], openings| Slab { pitch, ..slab(holes, openings, turn) };
            [
                ("one skylight", roof(&[], vec![skylight(NORTH)])),
                ("three beside a hole", roof(&[MIDDLE], [SOUTH, NORTH, NORTH_EAST].map(skylight).to_vec())),
            ]
        })
    }));
}
