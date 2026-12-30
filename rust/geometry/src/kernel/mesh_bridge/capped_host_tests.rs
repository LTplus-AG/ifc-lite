// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which gaps are capped, and how (#14572).
use super::*;
use super::super::mesh_to_tris;
use crate::kernel::arrangement::box_mesh;

/// The triangles that do not lie in the plane `axis = at`.
fn without(tris: Vec<Tri>, axis: usize, at: f64) -> Vec<Tri> {
    tris.into_iter().filter(|t| t.iter().any(|p| p[axis] != at)).collect()
}

fn turned(tris: Vec<Tri>) -> Vec<Tri> {
    tris.into_iter().map(|[a, b, c]| [a, c, b]).collect()
}

/// A prism over `outline` (which runs to the left) from z = 0 to 1, without its top.
/// `bottom` lists the triangles of its bottom by corner.
fn open_prism(outline: &[[f64; 2]], bottom: &[[usize; 3]]) -> Vec<Tri> {
    let at = |k: usize, z: f64| [outline[k % outline.len()][0], outline[k % outline.len()][1], z];
    let sides = (0..outline.len()).flat_map(|k| {
        let (a, b, c, d) = (at(k, 0.0), at(k + 1, 0.0), at(k + 1, 1.0), at(k, 1.0));
        [[a, b, c], [a, c, d]]
    });
    sides.chain(bottom.iter().map(|t| [at(t[0], 0.0), at(t[2], 0.0), at(t[1], 0.0)])).collect()
}

const U: [[f64; 2]; 8] = [[0., 0.], [4., 0.], [4., 4.], [3., 4.], [3., 1.], [1., 1.], [1., 4.], [0., 4.]];
const U_BOTTOM: [[usize; 3]; 6] = [[0, 1, 4], [0, 4, 5], [1, 2, 3], [1, 3, 4], [0, 5, 6], [0, 6, 7]];

fn mesh(tris: &[Tri]) -> Mesh {
    tris_to_mesh_without_plane_tags(tris)
}

fn volume(tris: &[Tri]) -> f64 {
    tris.iter().map(|[a, b, c]| dot3(*a, cross3(*b, *c))).sum::<f64>() / 6.0
}

/// Area of the triangles in the plane z = 1 that face up, less those that face down.
fn floor_area(tris: &[Tri]) -> f64 {
    let flat = tris.iter().filter(|t| t.iter().all(|p| (p[2] - 1.0).abs() < 1e-4));
    flat.map(|[a, b, c]| cross3(sub3(*b, *a), sub3(*c, *a))[2] / 2.0).sum()
}

#[test]
fn a_gap_with_a_notch_is_filled_without_overlap_14572() {
    let host = open_prism(&U, &U_BOTTOM);
    let capped = close(host.clone()).expect("one flat gap");
    let caps = &capped[host.len()..];
    let size = |t: &Tri| dot3(cross3(sub3(t[1], t[0]), sub3(t[2], t[0])), [0.0, 0.0, 0.5]);
    assert!(caps.iter().all(|t| size(t) > 0.0), "{caps:?}");
    assert_eq!((caps.len(), caps.iter().map(size).sum::<f64>()), (6, 10.0));
    assert!((volume(&capped) - 10.0).abs() < 1e-9);
}

#[test]
fn a_recess_floor_in_the_notch_of_a_gap_stays_14572() {
    // The caps end at z = 1, where the recess in the box has its floor.
    let mut host = open_prism(&U, &U_BOTTOM);
    host.extend(box_mesh([2.0, 1.25, 0.5], [2.9, 2.25, 1.5]));
    let recess = box_mesh([2.25, 1.5, 1.0], [2.75, 2.0, 2.0]);
    let through = box_mesh([0.25, 2.0, -0.5], [0.75, 3.0, 1.5]);
    let (cut, _) = subtract_from_capped(&mesh(&host), &[&mesh(&recess), &mesh(&through)], 1.0).expect("a cut");
    let floor = floor_area(&mesh_to_tris(&cut));
    assert!((floor - 0.25).abs() < 1e-6, "{floor}");
}

#[test]
fn parts_that_face_opposite_ways_are_not_turned_14572() {
    let inward = || turned(without(box_mesh([0.0; 3], [4.0, 1.0, 4.0]), 2, 4.0));
    let closed = box_mesh([5.0, 0.0, 0.0], [8.5, 1.0, 4.0]);
    let window = mesh(&box_mesh([1.0, -0.5, 1.0], [2.0, 1.5, 2.0]));
    let both: Vec<Tri> = inward().into_iter().chain(closed.clone()).collect();
    assert!(subtract_from_capped(&mesh(&both), &[&window], 1.0).is_none());
    // Each by itself, and both the same way round, are sure.
    let alone = close(inward()).expect("one shell");
    assert!((volume(&alone) - 16.0).abs() < 1e-9);
    let same = close(inward().into_iter().chain(turned(closed)).collect()).expect("the same way");
    assert!((volume(&same) - 30.0).abs() < 1e-9);
    assert!(subtract_from_capped(&mesh(&inward()), &[&window], 1.0).is_some());
}

#[test]
fn gaps_that_are_not_sure_are_left_open_14572() {
    let cube = || box_mesh([0.0; 3], [4.0; 3]);
    // One ring in another: a shaft whose end is missing.
    let shaft = turned(without(box_mesh([1.0, 1.0, 0.0], [3.0, 3.0, 4.0]), 2, 4.0));
    let hollow: Vec<Tri> = without(cube(), 2, 4.0).into_iter().chain(shaft).collect();
    assert!(close(hollow).is_none(), "nested rings");
    // The gaps of two boxes that stand in each other, across and in one plane.
    let across = without(box_mesh([1.0, 1.0, 3.0], [2.0, 2.0, 5.0]), 0, 2.0);
    assert!(close(without(cube(), 2, 4.0).into_iter().chain(across).collect()).is_none(), "crossing caps");
    let beside = without(box_mesh([3.0, 1.0, 1.0], [5.0, 2.0, 4.0]), 2, 4.0);
    assert!(close(without(cube(), 2, 4.0).into_iter().chain(beside).collect()).is_none(), "overlapping caps");
    // They cross only 16 steps from the edge of both, less than two faces in one plane may be apart.
    let e = 16.0 * SNAP_GRID;
    let flat = without(box_mesh([0.0; 3], [2.0, 2.0, 1.0]), 2, 1.0);
    let upright = without(box_mesh([-1.0, 0.5, 1.0 - e], [e, 1.5, 2.0]), 0, e);
    assert!(close(flat.clone()).is_some() && close(upright.clone()).is_some());
    assert!(close(flat.into_iter().chain(upright).collect()).is_none(), "caps that cross near an edge");
    // A gap around a corner, a surface without volume, and one that is closed.
    assert!(close(without(without(cube(), 2, 4.0), 0, 4.0)).is_none(), "not flat");
    let sheet = without(box_mesh([0.0; 3], [4.0, 4.0, 2.0 * SNAP_GRID]), 0, 4.0);
    assert!(close(sheet).is_none(), "a sheet");
    assert!(close(cube()).is_none(), "closed");
    // An outline that crosses itself.
    let bow = open_prism(&[[0., 0.], [4., 4.], [4., 0.], [0., 5.]], &[[0, 1, 2], [0, 2, 3]]);
    assert!(close(bow).is_none(), "a crossing ring");
}

#[test]
fn every_gap_of_a_host_is_capped_14572() {
    let tube = || without(without(box_mesh([0.0; 3], [4.0, 1.0, 4.0]), 2, 4.0), 2, 0.0);
    let capped = close(tube()).expect("two gaps");
    assert_eq!((capped.len(), volume(&capped)), (tube().len() + 4, 16.0));
    // Two boxes side by side under one gap: the walls between them run along each other.
    let mut host = without(box_mesh([0.0; 3], [4.0, 1.0, 4.0]), 2, 4.0);
    host.extend(without(box_mesh([4.0, 0.0, 0.0], [6.0, 1.0, 4.0]), 2, 4.0));
    assert!((volume(&close(host).expect("one gap")) - 24.0).abs() < 1e-9);
}

#[test]
fn a_loose_face_does_not_decide_which_way_the_host_faces_14572() {
    let shell = |lo: f64| without(box_mesh([lo, 0.0, 0.0], [lo + 4.0, 1.0, 4.0]), 2, 4.0);
    let face = |thick: f64| -> Vec<Tri> { box_mesh([9.0, 0.0, 0.0], [9.0 + thick, 1.0, 4.0]) };
    let loose = || without(face(1.0), 0, 10.0).into_iter().filter(|t| t.iter().all(|p| p[0] == 9.0));
    for turn in [false, true] {
        let host: Vec<Tri> = shell(0.0).into_iter().chain(loose()).collect();
        let capped = close(if turn { turned(host) } else { host }).expect("the shell decides");
        assert!((volume(&capped) - 16.0).abs() < 1e-9, "{turn}");
    }
    // A quad bent by one step is a loose face too, but its cap can lie on the other
    // diagonal, and between them is a volume that faces some way.
    let [a, b, c, d] = [[9.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 1.0, SNAP_GRID], [9.0, 1.0, 0.0]];
    for host in [shell(0.0), turned(shell(0.0))] {
        for bent in [[[a, b, c], [a, c, d]], [[a, b, d], [b, c, d]]] {
            assert!(close(host.iter().copied().chain(bent).collect()).is_none());
        }
    }
    // A thin plate does have an outside, but a gap could be as wide as it is thick.
    for thick in [1.0, 2.0, 16.0].map(|steps| steps * SNAP_GRID) {
        for host in [shell(0.0), turned(shell(0.0))] {
            assert!(close(host.iter().copied().chain(face(thick)).collect()).is_none(), "{thick}");
            // So does a tray, where one side of it is missing.
            let tray = without(face(thick), 0, 9.0 + thick);
            assert!(close(host.into_iter().chain(tray).collect()).is_none(), "{thick}");
        }
    }
}

#[test]
fn caps_do_not_depend_on_the_order_of_the_triangles_14572() {
    let caps = |host: Vec<Tri>| {
        let owned = host.len();
        let mut caps: Vec<_> = close(host).expect("caps")[owned..].iter().map(|t| t.map(|p| p.map(f64::to_bits))).collect();
        caps.sort_unstable();
        caps
    };
    let host = open_prism(&U, &U_BOTTOM);
    let back: Vec<Tri> = host.iter().rev().copied().collect();
    assert_eq!(caps(host), caps(back));
}

#[test]
fn a_corner_beside_the_edge_of_a_gap_leaves_no_slit_14572() {
    // Seen along x, the corner lies on the edge between its neighbours.
    for beside in [-1.0, 0.0, 1.0].map(|steps| [steps * SNAP_GRID, 1.0, 0.0]) {
        let mut host = without(box_mesh([0.0; 3], [1.0, 2.0, 2.0]), 0, 0.0);
        let (from, to) = ([0.0; 3], [0.0, 2.0, 0.0]);
        let split = host.iter().position(|t| t.contains(&from) && t.contains(&to)).expect("the bottom");
        let whole = host.swap_remove(split);
        host.extend([from, to].map(|end| whole.map(|p| if p == end { beside } else { p })));
        let capped = close(host).expect("one gap");
        assert!(crate::exact_topology::closed_touching_edges(capped.iter().copied()), "{beside:?}");
        assert!((volume(&capped) - 4.0).abs() < 1e-4);
    }
    // A rim that runs past a corner and back, as where a strip covers a part of the gap.
    for x in [0, 1] {
        let ring = [[0, 0, 0], [0, 1024, 0], [x, 2048, 0], [0, 1536, 0], [0, 1536, 2304], [0, 0, 2304]];
        let mut caps = Vec::new();
        fill(ring.to_vec(), 0, &mut caps).expect("a flat ring");
        let sum = |sum: Key, n: Key| std::array::from_fn(|i| sum[i] + n[i]);
        let filled = caps.iter().map(|c| normal(&c.corners)).fold([0; 3], sum);
        let around = (1..5).map(|k| normal(&[ring[0], ring[k + 1], ring[k]])).fold([0; 3], sum);
        assert_eq!(filled, around, "the caps end where the rim is");
        assert!(caps.iter().enumerate().all(|(k, a)| caps[..k].iter().all(|b| a.clear_of(b) || b.clear_of(a))));
    }
}

#[test]
fn how_large_a_host_may_be_does_not_depend_on_its_order_14572() {
    let open = |x: f64| without(box_mesh([x, 0.0, 0.0], [x + 4.0, 1.0, 4.0]), 2, 4.0);
    let row = |at: [f64; 3]| close(at.into_iter().flat_map(open).collect());
    for order in [[0.0, 5000.0, 10000.0], [5000.0, 0.0, 10000.0], [10000.0, 5000.0, 0.0]] {
        assert!(row(order).is_none(), "{order:?}");
        assert!((volume(&row(order.map(|x| x / 2.0)).expect("5 km")) - 48.0).abs() < 1e-6, "{order:?}");
    }
}

#[test]
fn cutters_that_may_touch_are_not_united_for_a_second_cut_14572() {
    let host = mesh(&without(box_mesh([0.0; 3], [8.0, 1.0, 4.0]), 2, 4.0));
    let window = |x: f64| mesh(&box_mesh([x, -0.5, 1.0], [x + 1.0, 1.5, 2.0]));
    let near = 2.0 + SNAP_GRID;
    assert!(subtract_from_capped(&host, &[&window(1.0), &window(3.0)], 1.0).is_some());
    for beside in [2.0, near] {
        assert!(subtract_from_capped(&host, &[&window(1.0), &window(beside)], 1.0).is_none());
    }
}

#[test]
fn a_cut_with_too_many_pairs_is_not_tried_14572() {
    let host = mesh(&without(box_mesh([0.0; 3], [4.0, 1.0, 4.0]), 2, 4.0));
    let window = mesh(&box_mesh([1.0, -0.5, 1.0], [2.0, 1.5, 2.0]));
    assert!(subtract_from_capped(&host, &[&window], 1.0).is_some());
    let mut heavy = window.clone();
    heavy.indices = window.indices.repeat(1500);
    assert!(subtract_from_capped(&host, &[&heavy], 1.0).is_none());
}

#[test]
fn ten_metre_open_wall_in_millimetres_is_capped_14572() {
    let wall = mesh(&without(box_mesh([0.0; 3], [10_000.0, 250.0, 3_000.0]), 0, 10_000.0));
    let window = mesh(&box_mesh([2_000.0, -500.0, 1_000.0], [4_000.0, 750.0, 2_000.0]));
    // 10_000 units exceeds FURTHEST * SNAP_GRID (8192) in metres, but is only 10 m in mm.
    assert!(subtract_from_capped(&wall, &[&window], 1.0).is_none());
    let (cut, caps) = subtract_from_capped(&wall, &[&window], 0.001).expect("10 m mm wall");
    assert_eq!(caps.len(), 2);
    assert!(!cut.is_empty());
    // A 10 km wall in mm still exceeds the physical 8 km limit.
    let huge = mesh(&without(box_mesh([0.0; 3], [10_000_000.0, 250.0, 3_000.0]), 0, 10_000_000.0));
    assert!(subtract_from_capped(&huge, &[&window], 0.001).is_none());
    // Subnormal scales whose reciprocal overflows fall back to 1.0 consistently with closure_pitch.
    let subnormal = f64::MIN_POSITIVE * 0.125;
    assert_eq!(crate::mesh_check::validated_length_unit_scale(subnormal), 1.0);
    assert_eq!(
        crate::mesh_check::closure_pitch_in_units(subnormal),
        crate::mesh_check::closure_pitch_in_units(1.0),
    );
}
