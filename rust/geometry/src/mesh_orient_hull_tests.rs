// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A shell with a seam narrower than the cut rule's 0.1 mm grid still holds
//! the void pieces inside it, and with one such outer shell nesting reads the
//! same with and without the seam (#14136), except for what lies in a void
//! flush with an edge or a corner of that shell. Not so with a second seamed
//! shell inside the first either: every open piece is one container, so a
//! closed void between two of them hides the inner one.
//!
//! A batched cut left a slab part as an outer shell with a seam of a few
//! hundredths of a millimetre plus eight closed void pieces wound inward. The
//! cut counts that as closed. This pass welds ten times finer, found the
//! outer shell open, and turned the eight pieces outward: 2.8798 m3 instead
//! of 2.0319 m3 (`issue_14136_enclosed_formers_a.ifc`).

use super::*;

const OUTER: f64 = 1000.0;

/// The seam on the outer 10 m cube.
#[derive(Clone, Copy, Debug)]
enum Seam {
    /// None: the cube is closed for this pass too.
    No,
    /// One corner of one triangle sits 40 um off: apart for this pass's
    /// 10 um weld and its 5 um join, one point on the 0.1 mm grid.
    Offset,
    /// One triangle is split at the middle of an edge its neighbour keeps
    /// whole: a T-junction, which the cut rule passes as a hairline.
    TJunction,
    /// [`Seam::Offset`] on the face `x = 0`, which the counting rays cross:
    /// a gap of up to 40 um along the diagonal from the origin.
    OnRayFace,
    /// The same on that face's edge along z: a gap of up to 40 um beside it.
    BesideRayFaceEdge,
    /// One triangle is missing: open by every rule.
    Hole,
}

const SEAMS: [Seam; 5] = [Seam::No, Seam::Offset, Seam::TJunction, Seam::OnRayFace, Seam::BesideRayFaceEdge];

/// The 10 m cube at the origin with `seam`, wound outward, or inward if `inward`.
fn seamed_cube(seam: Seam, inward: bool) -> Mesh {
    seamed_cube_at(0.0, 10.0, seam, inward)
}

/// [`seamed_cube`] with side `s` and its min corner at `(o, o, o)`.
fn seamed_cube_at(o: f32, s: f32, seam: Seam, inward: bool) -> Mesh {
    let cube = cube_at(f64::from(o), f64::from(s), &[]);
    let corner = |i: usize| [cube.positions[3 * i], cube.positions[3 * i + 1], cube.positions[3 * i + 2]];
    let mut tris: Vec<[[f32; 3]; 3]> = (0..12).map(|t| [corner(3 * t), corner(3 * t + 1), corner(3 * t + 2)]).collect();
    match seam {
        Seam::No => {}
        Seam::Offset => tris[0][0][0] += 4.0e-5,
        Seam::TJunction => {
            // Triangle 4 is (0,0,0) (10,0,0) (10,0,10); the bottom shares its first edge.
            let [a, b, c] = tris[4];
            let mid = [o + s / 2.0, o, o];
            tris[4] = [a, mid, c];
            tris.push([mid, b, c]);
        }
        // Triangle 10 is (0,0,0) (0,0,10) (0,10,10); its neighbour keeps the diagonal.
        Seam::OnRayFace => tris[10][0][1] += 4.0e-5,
        Seam::BesideRayFaceEdge => tris[10][1][1] += 4.0e-5,
        Seam::Hole => {
            tris.remove(0);
        }
    }
    let mut mesh = Mesh::new();
    for mut tri in tris {
        if inward {
            tri.swap(1, 2);
        }
        let base = (mesh.positions.len() / 3) as u32;
        for p in tri {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&[0.0; 3]);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    mesh
}

fn inward_cube(o: f64, s: f64) -> Mesh {
    cube_at(o, s, &(0..12).collect::<Vec<_>>())
}

fn moved(mut mesh: Mesh, by: [f32; 3]) -> Mesh {
    for p in mesh.positions.chunks_exact_mut(3) {
        for k in 0..3 {
            p[k] += by[k];
        }
    }
    mesh
}

/// Oriented volume of the cube with `seam` and the `inner` shells, and
/// whether the cube's triangles were left exactly as given.
fn oriented(seam: Seam, inward: bool, inner: &[Mesh]) -> (f64, bool) {
    let outer = seamed_cube(seam, inward);
    let outer_corners = outer.indices.len();
    let mut shells = vec![outer];
    shells.extend_from_slice(inner);
    let mut mesh = merged(&shells);
    let before = directed_positions(&mesh);
    let verdict = orient_mesh_outward_verdict(&mut mesh);
    assert!(matches!(seam, Seam::No) || !verdict.all_closed, "{seam:?}: a seam is still reported: {verdict:?}");
    let after = directed_positions(&mesh);
    (mesh_volume(&mesh), before[..outer_corners * 3] == after[..outer_corners * 3])
}

/// The volume with `inner` inside the outward cube, for every seam and none.
fn each_seam(inner: &[Mesh], expected: f64, what: &str) {
    let wrong: Vec<String> = SEAMS
        .into_iter()
        .filter_map(|seam| {
            let (volume, untouched) = oriented(seam, false, inner);
            let right = untouched && (volume - expected).abs() < 1e-2;
            (!right).then(|| format!("{seam:?}: volume {volume}, outer shell untouched: {untouched}"))
        })
        .collect();
    assert!(wrong.is_empty(), "{what}, expected {expected}: {wrong:?}");
}

/// The slab part: void pieces wound inward stay inward, and the shell with
/// the seam is left as it is.
#[test]
fn inward_shells_inside_a_shell_with_a_hairline_stay_inward_14136() {
    each_seam(&[inward_cube(1.0, 2.0), inward_cube(5.0, 3.0)], OUTER - 8.0 - 27.0, "two voids");
}

/// An island inside the void piece is solid again, a void in the island a
/// void again, and a shell beside the cube is not inside it.
#[test]
fn solid_void_solid_void_alternate_with_and_without_a_seam_14136() {
    let beside = inward_cube(100.0, 2.0);
    each_seam(&[inward_cube(1.0, 8.0), cube_at(3.0, 4.0, &[]), beside], OUTER - 512.0 + 64.0 + 8.0, "island");
    let deep = [inward_cube(1.0, 8.0), cube_at(2.0, 6.0, &[]), inward_cube(3.0, 4.0)];
    each_seam(&deep, OUTER - 512.0 + 216.0 - 64.0, "void in the island");
}

/// A void keeps to the solid it is authored against, however many solids of
/// the same winding lie around that one: the cube, a solid in it, and the
/// void in that solid. Counting containers read the void as solid whenever
/// their number was even.
#[test]
fn a_void_in_a_solid_in_a_solid_stays_a_void_14136() {
    each_seam(&[cube_at(1.0, 8.0, &[]), inward_cube(4.0, 2.0)], OUTER + 512.0 - 8.0, "void in a nested solid");
    let island = [cube_at(1.0, 8.0, &[]), inward_cube(2.0, 5.0), cube_at(3.0, 2.0, &[])];
    each_seam(&island, OUTER + 512.0 - 125.0 + 8.0, "island in that void");
}

/// The case of the review: a closed solid with its own cavity inside the cube.
/// With the hull counted as one more container the cavity had two, an even
/// number, and was turned outward.
#[test]
fn the_cavity_of_a_closed_solid_inside_the_shell_stays_a_cavity_14136() {
    each_seam(&[cube_at(2.0, 6.0, &[]), inward_cube(4.0, 2.0)], OUTER + 216.0 - 8.0, "cavity of a closed solid");
}

/// The shell with the seam is every open piece of the mesh at once, so a
/// piece holds a shell only where that piece winds outward around it. An
/// inward piece holds nothing, also when a larger outward piece 100 m away
/// makes the pieces' volumes sum to more than zero; and an outward piece
/// holds its void, also when a larger inward piece makes them sum to less.
#[test]
fn another_open_body_far_away_does_not_decide_what_a_shell_holds_14136() {
    for seam in [Seam::Offset, Seam::TJunction, Seam::OnRayFace] {
        let mut mesh = merged(&[seamed_cube(seam, true), inward_cube(1.0, 2.0), seamed_cube_at(100.0, 20.0, seam, false)]);
        orient_mesh_outward_verdict(&mut mesh);
        let volume = mesh_volume(&mesh);
        assert!((volume - (8.0 - OUTER + 8000.0)).abs() < 1e-1, "{seam:?}, inward piece: volume {volume}, expected 7008");

        let mut mesh = merged(&[seamed_cube(seam, false), inward_cube(1.0, 2.0), seamed_cube_at(100.0, 20.0, seam, true)]);
        orient_mesh_outward_verdict(&mut mesh);
        let volume = mesh_volume(&mesh);
        assert!((volume - (OUTER - 8.0 - 8000.0)).abs() < 1e-1, "{seam:?}, outward piece: volume {volume}, expected -7008");
    }
}

/// Two voids that share a face, an edge or a corner are two voids.
#[test]
fn voids_that_touch_inside_one_solid_stay_voids_14136() {
    for (by, what) in [([2.0, 0.0, 0.0], "face"), ([2.0, 2.0, 0.0], "edge"), ([2.0, 2.0, 2.0], "corner")] {
        each_seam(&[inward_cube(1.0, 2.0), moved(inward_cube(1.0, 2.0), by)], OUTER - 16.0, what);
    }
}

/// A mesh authored inside out throughout reads like its mirror image. With a
/// seam the outer shell is open and inward: it is left as authored and holds
/// nothing. The piece in it is already wound outward and stays so, with its
/// void. Here that gives the same volume with the other sign; a piece wound
/// inward like the shell would be turned.
#[test]
fn a_mesh_authored_inside_out_reads_like_its_mirror_image_14136() {
    let inner = [cube_at(1.0, 8.0, &[]), inward_cube(3.0, 4.0)];
    for seam in SEAMS {
        let (volume, untouched) = oriented(seam, true, &inner);
        let expected = if matches!(seam, Seam::No) { OUTER - 512.0 + 64.0 } else { -(OUTER - 512.0 + 64.0) };
        assert_eq!(untouched, !matches!(seam, Seam::No), "{seam:?}");
        assert!((volume - expected).abs() < 1e-2, "{seam:?}: volume {volume}, expected {expected}");
    }
}

/// The counting rays run along x, leaning 0.0137 in y and 0.0089 in z. From
/// the first corner of this void the ray down meets `x = 0` inside the gap
/// beside the edge and counts no crossing, the ray up counts one. The second
/// pair leans the other way, lands 45 mm from the gap and counts one each.
#[test]
fn a_ray_through_the_seam_is_settled_by_a_second_pair_of_rays_14136() {
    let at = [2.0, 1.0e-5 + 2.0 * 0.0137, 5.0 + 2.0 * 0.0089];
    let void = moved(inward_cube(0.0, 2.0), at);
    let (volume, untouched) = oriented(Seam::BesideRayFaceEdge, false, &[void]);
    assert!(untouched);
    assert!((volume - (OUTER - 8.0)).abs() < 1e-2, "volume {volume}, expected 992");
}

/// Here the gap runs along the diagonal of `x = 0`, and so does the step from
/// the first pair's landing point to the second's: both rays down pass
/// through the seam. Nothing is then known about that point, and the mesh
/// reads as it does without the search: the void is turned outward.
#[test]
fn rays_through_the_seam_in_both_pairs_leave_the_mesh_as_before_14136() {
    let at = [2.0, 5.0 + 2.0 * 0.0137, 5.0 - 1.0e-5 + 2.0 * 0.0089];
    let void = moved(inward_cube(0.0, 2.0), at);
    let (volume, untouched) = oriented(Seam::OnRayFace, false, &[void]);
    assert!(untouched);
    assert!((volume - (OUTER + 8.0)).abs() < 1e-2, "volume {volume}, expected 1008");
}

/// A closed piece flush with one face of the outer shell, from inside: from
/// a point on that face one ray leaves at once and the other crosses the
/// solid, in both pairs, so nothing is known about that piece. It reads as
/// without the search, and the search goes on for the others: the void
/// beside it stays a void. Not fixed: a void flush with the outer face is
/// turned outward, as before, and an island in it is then read as a cavity
/// of that, as before.
#[test]
fn a_piece_that_touches_the_outer_shell_does_not_stop_the_search_14136() {
    let at = [0.0, 6.0, 3.0];
    each_seam(&[inward_cube(1.0, 2.0), moved(inward_cube(0.0, 2.0), at)], OUTER - 8.0 + 8.0, "a void flush with the outer face");
    each_seam(&[inward_cube(1.0, 2.0), moved(cube_at(0.0, 2.0, &[]), at)], OUTER - 8.0 + 8.0, "a block standing on the outer face from inside");
    let island = moved(cube_at(0.0, 1.0, &[]), [0.5, 6.5, 3.5]);
    each_seam(&[inward_cube(1.0, 2.0), moved(inward_cube(0.0, 2.0), at), island], OUTER - 8.0 + 8.0 - 1.0, "an island in a void flush with the outer face");
}

/// KNOWN LIMIT, not the right volume (985). A void flush with an EDGE of the
/// outer shell has corners on that edge, and from there both rays of a pair
/// leave the solid at once, so the search reads the void as outside. The
/// void is then turned outward, as before, and the island in it is settled
/// by the outer shell and stays solid: 1001. The same mesh without a seam
/// gives 999 (void outward, island a cavity of it), and so does a void flush
/// with one face. Pinned so that a change here is noticed, not to keep it.
#[test]
fn known_limit_an_island_in_a_void_flush_with_an_outer_edge_14136() {
    let void = moved(inward_cube(0.0, 2.0), [8.0, 8.0, 4.0]);
    let island = moved(cube_at(0.0, 1.0, &[]), [8.5, 8.5, 4.5]);
    let inner = [inward_cube(1.0, 2.0), void, island];
    let off: Vec<String> = SEAMS
        .into_iter()
        .filter_map(|seam| {
            let (volume, untouched) = oriented(seam, false, &inner);
            let known = if matches!(seam, Seam::No) { OUTER - 8.0 + 8.0 - 1.0 } else { OUTER - 8.0 + 8.0 + 1.0 };
            let same = untouched && (volume - known).abs() < 1e-2;
            (!same).then(|| format!("{seam:?}: volume {volume}, known limit {known}, outer shell untouched: {untouched}"))
        })
        .collect();
    assert!(off.is_empty(), "right would be 985 for every seam: {off:?}");
}

/// One triangle collapsed to a line in a face of the outer shell. Its two
/// half-edges pair with each other, so it passes as a closed piece of one
/// triangle, with its corners on the shell. It encloses nothing and is no
/// piece to search for: the void stays a void.
#[test]
fn a_collapsed_triangle_in_the_outer_shell_is_no_closed_piece_14136() {
    let mut line = Mesh::new();
    for p in [[0.0f32, 2.0, 7.0], [0.0, 2.0, 7.0], [0.0, 3.0, 7.0]] {
        line.positions.extend_from_slice(&p);
        line.normals.extend_from_slice(&[0.0; 3]);
    }
    line.indices.extend_from_slice(&[0, 1, 2]);
    each_seam(&[inward_cube(1.0, 2.0), line], OUTER - 8.0, "a collapsed triangle on the outer face");
}

/// A solid block that stands on the outer shell from outside, inside the box
/// of all open pieces: its corners on the shell say nothing, its other
/// corners are outside. It is no void's business, and the void stays a void.
#[test]
fn a_block_standing_on_the_outer_shell_does_not_stop_the_search_14136() {
    for seam in [Seam::Offset, Seam::TJunction, Seam::OnRayFace, Seam::BesideRayFaceEdge] {
        let block = moved(cube_at(0.0, 2.0, &[]), [10.0, 4.0, 4.0]);
        let mut mesh = merged(&[seamed_cube(seam, false), inward_cube(1.0, 2.0), block, seamed_cube_at(100.0, 20.0, seam, false)]);
        orient_mesh_outward_verdict(&mut mesh);
        let volume = mesh_volume(&mesh);
        assert!((volume - (OUTER - 8.0 + 8.0 + 8000.0)).abs() < 1e-1, "{seam:?}: volume {volume}, expected 9000");
    }
}

/// Nothing else changes. A shell with a real hole is no container, a solid
/// wound like the shell around it is a separate solid, and an inward shell
/// with a hairline is never turned and holds nothing: a shell inside it is
/// made solid whichever way it was authored.
#[test]
fn only_a_hairline_shell_wound_outward_holds_inward_shells_14136() {
    let (volume, untouched) = oriented(Seam::Hole, false, &[inward_cube(1.0, 2.0)]);
    assert!(untouched);
    // The cube lost half a face (its origin corner, so that tetrahedron is 0).
    assert!((volume - (OUTER + 8.0)).abs() < 1e-2, "hole: volume {volume}, expected 1008");

    each_seam(&[cube_at(1.0, 2.0, &[])], OUTER + 8.0, "same winding");
    for seam in [Seam::Offset, Seam::TJunction, Seam::OnRayFace] {
        for inner in [cube_at(1.0, 2.0, &[]), inward_cube(1.0, 2.0)] {
            let (volume, untouched) = oriented(seam, true, &[inner]);
            assert!(untouched, "{seam:?}");
            assert!((volume - (8.0 - OUTER)).abs() < 1e-2, "{seam:?} inward shell: volume {volume}, expected -992");
        }
    }
}
