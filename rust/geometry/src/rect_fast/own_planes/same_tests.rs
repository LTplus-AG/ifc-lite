// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

const HALF: [f64; 3] = [2.0, 0.125, 1.5];

fn on_box(half: [f64; 3]) -> Mesh {
    tris_to_mesh(&box_mesh(half.map(|h| -h), half))
}

fn compare(on_grid: &[Mesh], own: &[Mesh]) -> std::result::Result<(), OnGrid> {
    let parts = |meshes| <[Mesh]>::iter(meshes).map(|mesh| (0, mesh)).collect::<Vec<_>>();
    same::same(&parts(on_grid), &parts(own))
}

const JOINED: OnGrid = "corners are joined in another way";
const ELSEWHERE: OnGrid = "a triangle turns over or lies somewhere else";

/// Only the places of the corners may differ, by a grid step and what storage adds.
#[test]
fn a_result_with_any_other_difference_is_refused() {
    let grid = on_box(HALF);
    let own = on_box([2.000_007, 0.124_993, 1.500_007]);
    let change = |change: fn(&mut Mesh)| {
        let mut own = own.clone();
        change(&mut own);
        compare(std::slice::from_ref(&grid), &[own])
    };
    assert_eq!(change(|_| ()), Ok(()));
    fn about(mesh: &mut Mesh, steps: f32) {
        let step = crate::kernel::mesh_bridge::SNAP_GRID;
        mesh.origin = [f64::from(steps) * step; 3];
        mesh.positions.iter_mut().for_each(|c| *c -= steps * step as f32);
    }
    let apart = |on_grid: f32, now: f32| {
        let (mut grid, mut own) = (grid.clone(), own.clone());
        about(&mut grid, on_grid);
        about(&mut own, now);
        compare(&[grid], &[own])
    };
    const ABOUT: OnGrid = "the wall is stored about another origin";
    assert_eq!([apart(4.0, 5.0), apart(4.0, 6.0)], [Ok(()); 2], "the next origin and the one after it");
    assert_eq!([apart(4.0, 7.0), apart(0.0, 1.0), apart(1.0, 0.0)], [Err(ABOUT); 3], "too far, or only one");
    assert_eq!(change(|own| own.origin[1] = 1_000.0), Err("the wall is stored about another origin"));
    assert_eq!(change(|own| own.indices.truncate(33)), Err("the wall gets other triangles"));
    assert_eq!(change(|own| own.indices[..3].reverse()), Err(ELSEWHERE), "turned over");
    assert_eq!(change(|own| own.indices.rotate_left(1)), Err(JOINED), "another first corner");
    assert_eq!(change(|own| own.indices.rotate_left(18)), Err(ELSEWHERE), "another order");
    assert_eq!(change(|own| own.positions[0] += 1.0e-5), Err(JOINED), "one corner of one triangle alone");
    assert_eq!(compare(std::slice::from_ref(&grid), &[on_box([2.0, 0.126, 1.5])]), Err(ELSEWHERE), "1 mm off");
    assert_eq!(compare(std::slice::from_ref(&grid), &[own.clone(), own]), Err("the wall gets other parts or layers"));
}

/// Two boxes side by side that touch in the one and not in the other, as the sides of a slit.
/// Each of them is as it was.
#[test]
fn parts_that_touch_have_to_touch_in_both() {
    let boxes = |gap: f64| {
        let side = |from: f64, to: f64| tris_to_mesh(&box_mesh([from, -0.125, 0.0], [to, 0.125, 3.0]));
        [side(-2.0, -gap), side(0.0, 2.0)]
    };
    assert_eq!(compare(&boxes(1.0e-5), &boxes(0.5e-5)), Ok(()));
    assert_eq!(compare(&boxes(1.0e-5), &boxes(0.0)), Err(JOINED));
    assert_eq!(compare(&boxes(0.0), &boxes(1.0e-5)), Err(JOINED));
}

/// A wall 20 m long is parted 10 mm behind its face. The corner on the diagonal of its top
/// slides by more than 1 mm when the face moves by 7.5 um, and the triangles still are the same. The
/// two floors of a pair of recesses that change places are not.
#[test]
fn a_corner_may_slide_along_its_edge_but_no_face_may_change_places() {
    let flat = |corners: &[[f64; 2]]| {
        let positions = corners.iter().flat_map(|&[x, y]| [x as f32, y as f32, 0.0]).collect();
        Mesh { positions, indices: (0..corners.len() as u32).collect(), ..Mesh::default() }
    };
    let parted = |face: f64| flat(&[[0.0, face], [0.0, 0.01], [20.0 * (0.01 - face) / (0.1 - face), 0.01]]);
    let (grid, own) = (parted(0.0), parted(7.5e-6));
    assert!((grid.positions[6] - own.positions[6]).abs() > 1.0e-3);
    assert_eq!(compare(&[grid], &[own]), Ok(()));
    let floor = |x: f64| flat(&[[x, 0.0], [x + 1.0, 0.0], [x, 1.0]]);
    assert_eq!(compare(&[floor(0.0), floor(2.0)], &[floor(2.0), floor(0.0)]), Err(ELSEWHERE));
}

/// A triangle 3 um high may move past itself by 7 um with the edge of its face, by more than a
/// grid step and a half it lies somewhere else, and it may not turn over where it is.
#[test]
fn a_low_triangle_may_move_with_its_face_but_not_turn() {
    let low = |x: f64, height: f64| {
        let positions = [[0.0, x], [0.004, x], [0.004, x + height]].iter().flat_map(|&[a, b]| [a as f32, b as f32, 0.0]).collect();
        Mesh { positions, indices: vec![0, 1, 2], ..Mesh::default() }
    };
    let moved = |x: f64, height: f64| compare(&[low(0.0, 3.0e-6)], &[low(x, height)]);
    assert_eq!([moved(7.0e-6, 3.0e-6), moved(-7.0e-6, 3.0e-6)], [Ok(()); 2]);
    assert_eq!([moved(4.0e-5, 3.0e-6), moved(-4.0e-5, 3.0e-6)], [Err(ELSEWHERE); 2]);
    assert_eq!([moved(0.0, -3.0e-6), moved(7.0e-6, -3.0e-6)], [Err(ELSEWHERE); 2], "turned over");
}

/// A finished wall closes over all its parts, and its triangles are higher than what storing
/// it once more can take from them: 0.31 mm at 1.5 km, on each side of that limit.
#[test]
fn a_finished_wall_closes_and_has_no_low_triangle() {
    let whole = on_box(HALF);
    assert_eq!(finished(&[&whole]), Ok(()));
    let side = |from: usize, to: usize| Mesh { indices: whole.indices[from..to].to_vec(), ..whole.clone() };
    let (first, second) = (side(0, 18), side(18, 36));
    assert_eq!(finished(&[&first, &second]), Ok(()), "two open parts");
    assert_eq!(finished(&[&first]), Err("the finished wall does not close"));
    assert_eq!(finished(&[]), Err("the finished wall does not close"));
    let out = |thickness: f32| {
        let mut strip = whole.clone();
        for p in strip.positions.chunks_exact_mut(3) {
            p[0] += 1_500.0;
            p[1] = if p[1] > 0.0 { thickness } else { 0.0 };
        }
        finished(&[&strip])
    };
    assert_eq!(out(0.000_29), Err("a triangle of the finished wall is too low"));
    assert_eq!(out(0.000_33), Ok(()));
}
