// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: a ring vertex goes back to its source corner, and to no other.

use super::*;

/// The ring vertices of one bucket and where they are stored.
struct Corners {
    source: Source,
    kept: Vec<(Point2<f64>, Point3<f64>)>,
}

impl Corners {
    fn new(frame: Frame, source: &[Point3<f64>], ring: Vec<Point2<f64>>) -> Self {
        let source = Source::new(frame, source.iter().map(|p| (*p, project(frame, p))).collect());
        let kept = ring.iter().copied().zip(source.store(&[], &ring)).collect();
        Self { source, kept }
    }

    fn joined(self, seam: &[Point3<f64>], ring: Vec<Point2<f64>>) -> Self {
        let kept = ring.iter().copied().zip(self.source.store(seam, &ring)).collect();
        Self { kept, ..self }
    }

    fn place(&self, p: Point2<f64>) -> Point3<f64> {
        self.kept.iter().find(|(at, _)| *at == p).map_or_else(|| lift(self.source.frame, p), |kept| kept.1)
    }
}

/// Corners of the plane `z = height` made from `source`, with the ring vertices `ring`.
fn level(height: f64, source: &[[f64; 3]], ring: &[[f64; 2]]) -> Corners {
    let source: Vec<_> = source.iter().map(|&p| Point3::from(p)).collect();
    Corners::new((Point3::new(0.0, 0.0, height), Vector3::x(), Vector3::y()), &source, points(ring))
}

fn points(ring: &[[f64; 2]]) -> Vec<Point2<f64>> {
    ring.iter().map(|&p| Point2::from(p)).collect()
}

/// Where `corners` stores the point `at`.
fn stored(corners: &Corners, at: [f64; 2]) -> [f64; 3] {
    corners.place(Point2::from(at)).into()
}

/// One step of the overlay's grid on a face 4 long.
const GRID: f64 = 4.0 / 536_870_912.0;
const MICRON: f64 = 1.0 / 1_048_576.0;
/// The fold that #7292 wants flattened.
const FOLD: f64 = 1.0 / 65_536.0;

/// A square of side 4, moved by `x` along its plane and by `z` off it.
fn square(x: f64, z: f64) -> Vec<[f64; 3]> {
    vec![[x, 0.0, z], [x + 4.0, 0.0, z], [x + 4.0, 4.0, z], [x, 4.0, z]]
}

#[test]
fn a_vertex_the_overlay_moved_goes_back_to_its_corner() {
    for (dx, dy) in [(0.0, 0.0), (GRID, -GRID), (-3.0 * GRID, 2.0 * GRID)] {
        let source = square(0.0, 0.0);
        let ring: Vec<_> = source.iter().map(|p| [p[0] + dx, p[1] + dy]).collect();
        let corners = level(0.0, &source, &ring);
        for (at, corner) in ring.iter().zip(&source) {
            assert_eq!(stored(&corners, *at), *corner, "moved by {dx}, {dy}");
        }
    }
}

#[test]
fn a_vertex_that_is_no_corner_stays_where_it_is() {
    let ring = [[2.0, 0.0], [1.25, 2.5], [4.0 - 1.0 / 1024.0, 4.0]];
    let corners = level(0.0, &square(0.0, 0.0), &ring);
    for at in ring {
        assert_eq!(stored(&corners, at), [at[0], at[1], 0.0]);
    }
}

/// A point the triangulation adds next to a corner is not that corner.
#[test]
fn a_point_that_is_no_ring_vertex_stays_where_it_is() {
    let corners = level(0.0, &square(0.0, 0.0), &[[4.0, 4.0]]);
    assert_eq!(stored(&corners, [4.0, 4.0 - GRID]), [4.0, 4.0 - GRID, 0.0]);
}

/// Two corners closer than the overlay may move a vertex, one of them a rounding step
/// off the plane, keep one vertex each: their edge does not collapse. The corner on the
/// plane is the nearer one to both vertices in space.
#[test]
fn two_corners_within_reach_of_each_other_keep_their_own_vertex() {
    let (up, near) = (64.0 + 1.0 / 131_072.0, MICRON);
    let far = [[64.0, 0.0, 64.0], [64.0, 64.0, 64.0], [0.0, 64.0, 64.0]];
    let mut source = vec![[0.0, 0.0, up], [near, 0.0, 64.0]];
    source.extend(far);
    for _ in 0..2 {
        let corners = level(64.0, &source, &[[0.0, 0.0], [near, 0.0], [64.0, 0.0]]);
        assert_eq!(stored(&corners, [0.0, 0.0]), [0.0, 0.0, up]);
        assert_eq!(stored(&corners, [near, 0.0]), [near, 0.0, 64.0]);
        source.reverse();
    }
}

/// One corner takes one vertex: the nearest. Equally near ones both stay on the plane.
#[test]
fn two_vertices_never_go_to_one_corner() {
    let source = square(0.0, 0.0);
    let (near, next) = ([4.0 - GRID, 4.0], [4.0 - 3.0 * GRID, 4.0]);
    for ring in [[near, next], [next, near]] {
        let corners = level(0.0, &source, &ring);
        assert_eq!(stored(&corners, near), [4.0, 4.0, 0.0]);
        assert_eq!(stored(&corners, next), [next[0], 4.0, 0.0]);
    }
    let sides = [[4.0 - GRID, 4.0], [4.0 + GRID, 4.0]];
    let corners = level(0.0, &source, &sides);
    for at in sides {
        assert_eq!(stored(&corners, at), [at[0], 4.0, 0.0], "a tie moves nothing");
    }
}

/// Two corners over one place in the plane do not say which of them a vertex is.
#[test]
fn a_vertex_between_two_corners_stays_on_the_plane_in_either_order() {
    let mut source = square(0.0, 4.0);
    source[2][2] = 4.0 + MICRON;
    source.push([4.0, 4.0, 4.0 - MICRON]);
    for _ in 0..2 {
        assert_eq!(stored(&level(4.0, &source, &[[4.0, 4.0]]), [4.0, 4.0]), [4.0; 3]);
        source.reverse();
    }
}

/// Many corners on one line, in any direction, are each found again. The first
/// direction is the one a sort along a slope of 1/sqrt(2) can not tell apart.
#[test]
fn corners_in_a_row_are_each_found_again() {
    for [dx, dy] in [[-3363.0, 4756.0], [1.0, 0.0], [0.0, 1.0]] {
        let row = |k: i32| [f64::from(k) * dx / 4096.0, f64::from(k) * dy / 4096.0];
        let source: Vec<_> = (0..200).map(|k| [row(k)[0], row(k)[1], 1.0]).collect();
        // One step of the grid on a row this long.
        let step = row(199)[0].abs().max(row(199)[1]) / 536_870_912.0;
        let ring: Vec<_> = source.iter().map(|p| [p[0] + step * dx.signum(), p[1]]).collect();
        let corners = level(1.0, &source, &ring);
        let moved = ring.iter().zip(&source).filter(|(at, corner)| stored(&corners, **at) != **corner);
        assert_eq!(moved.count(), 0, "along {dx}, {dy}");
    }
}

/// Four corners rounded at `z = 4` explain 0.95 um off the plane, and no fold.
#[test]
fn a_corner_off_the_plane_counts_only_within_rounding() {
    for (height, z) in [(MICRON, 4.0 + MICRON), (FOLD, 4.0)] {
        let mut source = square(0.0, 4.0);
        source[2][2] += height;
        let corners = level(4.0, &source, &[[4.0, 4.0]]);
        assert_eq!(stored(&corners, [4.0, 4.0]), [4.0, 4.0, z], "{height} off the plane");
    }
}

/// Coordinates along the plane do not round a corner off it, however large they are.
#[test]
fn a_fold_far_out_along_its_plane_is_no_rounding() {
    for x in [0.0, 64.0, 4096.0] {
        for height in [MICRON, FOLD] {
            let mut source = square(x, 0.0);
            source[2][2] = height;
            let at = [x + 4.0, 4.0];
            assert_eq!(stored(&level(0.0, &source, &[at]), at), [at[0], 4.0, 0.0], "{height} at {x}");
        }
    }
}

/// On a slope both coordinates across it count, each by its share of the normal.
#[test]
fn a_sloped_plane_takes_the_rounding_of_both_coordinates() {
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let frame = (Point3::origin(), Vector3::new(half, 0.0, half), Vector3::y());
    // x and z are up to 4: 4 corners * (4 + 4) / sqrt(2) half steps are 1.35 um.
    for (off, taken) in [(MICRON, true), (2.0 * MICRON, false)] {
        let corner = Point3::new(4.0 - off * half, 4.0, 4.0 + off * half);
        let source = [Point3::origin(), Point3::new(4.0, 0.0, 4.0), corner, Point3::new(0.0, 4.0, 0.0)];
        let at = Point2::new(4.0 / half, 4.0);
        let corners = Corners::new(frame, &source, vec![at]);
        assert_eq!(corners.place(at) == corner, taken, "{off} off the plane");
    }
}

/// A corner the conform takes from a neighbour is stored where the neighbour has it.
#[test]
fn a_joined_seam_corner_keeps_the_position_of_its_neighbour() {
    let seam = [2.0, 0.0, 1.0 + f64::from(f32::EPSILON)];
    let ring = [[2.0, 0.0], [4.0, GRID]];
    let corners = level(1.0, &square(0.0, 1.0), &ring);
    assert_eq!(stored(&corners, ring[0]), [2.0, 0.0, 1.0], "not a corner of its own");
    let joined = corners.joined(&[Point3::from(seam)], points(&ring));
    assert_eq!(stored(&joined, ring[0]), seam);
    assert_eq!(stored(&joined, ring[1]), [4.0, 0.0, 1.0], "its own corners are still there");
}

#[test]
fn a_bucket_without_corners_lifts_the_point() {
    assert_eq!(stored(&level(0.0, &[], &[[1.5, -2.5]]), [1.5, -2.5]), [1.5, -2.5, 0.0]);
}

/// Two regions of one bucket with a vertex near the corner `c`, a rounding step off
/// their plane. The conform moves the vertex of the left region onto `c` and leaves the
/// right region alone, so the nearer vertex now is the left one: the right region gives
/// the corner back, although its rings and its triangles are those of the first pass.
#[test]
fn a_corner_won_by_a_changed_region_is_not_emitted_by_an_unchanged_one() {
    use crate::csg::consolidate::conform::{build_seam_map, conform_plans, emit_plans};
    let c = Point3::new(4.0, 0.0, 64.0 + 1.0 / 131_072.0);
    let near = 4.0 + 1.0 / 134_217_728.0;
    let right = [[near, 0.0], [8.0, 0.0], [8.0, 4.0]];
    let left = [[0.0, 0.0], [4.0 - 1.0 / 16_384.0, 0.0], [0.0, 4.0]];
    let bucket = |bid: u32, raw: Vec<[Point3<f64>; 3]>, regions: Vec<PlanRegion>| PlanBucket {
        bid,
        normal: Vector3::z(),
        origin: Point3::new(0.0, 0.0, 64.0),
        u_axis: Vector3::x(),
        v_axis: Vector3::y(),
        raw,
        raw_conformed: None,
        regions,
        retry: None,
    };
    let region = |ring: &[[f64; 2]; 3]| {
        let mut region = PlanRegion::from_shapes(&[vec![ring.to_vec()]], 16.0, 1.0).remove(0);
        region.outer = points(ring);
        region.outer_conformed = points(ring);
        region
    };
    let source: Vec<_> = [[0.0, 0.0], [8.0, 0.0], [8.0, 4.0], [0.0, 4.0]]
        .iter()
        .map(|p| Point3::new(p[0], p[1], 64.0))
        .chain([c])
        .collect();
    // A neighbour that keeps `c`; its other corners are far off this plane.
    let below = [Point3::new(5.0, 1.0, 60.0), Point3::new(3.0, 1.0, 60.0)];
    let seam = build_seam_map(&[bucket(1, vec![[c, below[0], below[1]]], Vec::new())]);

    for right_first in [true, false] {
        let mut regions = vec![region(&right), region(&left)];
        if !right_first {
            regions.reverse();
        }
        let mut plans = [bucket(0, Vec::new(), regions)];
        let frame = plans[0].frame();
        plans[0].keep_corners(source.iter().map(|p| (*p, project(frame, p))).collect());
        // How many vertices of the right and of the left region are stored at `c`, the only
        // corner off the plane. The right one always has the vertices of the first pass.
        let at_c = |mesh: &crate::mesh::Mesh, plans: &[PlanBucket]| {
            let off: Vec<bool> = mesh.positions.chunks_exact(3).map(|p| p[2] > 64.0).collect();
            let right = &plans[0].regions[usize::from(!right_first)];
            let kept = right.cached.as_ref().expect("triangulated").0.len();
            let count = |part: &[bool]| part.iter().filter(|&&off| off).count();
            let (a, b) = off.split_at(if right_first { kept } else { off.len() - kept });
            if right_first { [count(a), count(b)] } else { [count(b), count(a)] }
        };
        let (before, complete) = emit_plans(&mut plans, false);
        assert!(complete);
        assert_eq!(at_c(&before, &plans), [1, 0], "the right region has the nearer vertex");

        assert!(crate::csg::shared_corners::with_shared_corners(true, || conform_plans(&mut plans, &seam)));
        let changed: Vec<bool> = plans[0].regions.iter().map(|r| r.changed).collect();
        assert_eq!(changed, [!right_first, right_first], "only the left region changes");
        let (after, complete) = emit_plans(&mut plans, true);
        assert!(complete);
        assert_eq!(at_c(&after, &plans), [0, 1], "one corner, one vertex");
    }
}

/// The rule, stated over all pairs: a vertex wants the one corner nearest to it, and gets
/// it if no other vertex that wants it is as near.
fn by_all_pairs(source: &Source, seam: &[Point3<f64>], ring: &[Point2<f64>]) -> Vec<Point3<f64>> {
    let (origin, u_axis, v_axis) = source.frame;
    let normal = u_axis.cross(&v_axis);
    let off_plane = source.off_plane(normal);
    let mut corners: Vec<Point3<f64>> = Vec::new();
    for corner in source.corners.iter().map(|corner| &corner.0).chain(seam) {
        if (corner - origin).dot(&normal).abs() <= off_plane && !corners.contains(corner) {
            corners.push(*corner);
        }
    }
    let wanted = |p: &Point2<f64>| -> Option<(usize, f64)> {
        let reach = |(index, corner): (usize, &Point3<f64>)| {
            let off = project(source.frame, corner) - p;
            (off.x.abs() <= source.in_plane && off.y.abs() <= source.in_plane).then(|| (index, off.norm_squared()))
        };
        let near: Vec<_> = corners.iter().enumerate().filter_map(reach).collect();
        let least = near.iter().fold(f64::INFINITY, |least, found| least.min(found.1));
        let mut nearest = near.into_iter().filter(|found| found.1 == least);
        nearest.next().filter(|_| nearest.next().is_none())
    };
    let wants: Vec<_> = ring.iter().map(wanted).collect();
    let place = |(p, want): (&Point2<f64>, &Option<(usize, f64)>)| {
        let own = want.filter(|own| {
            !ring.iter().zip(&wants).any(|(q, other)| {
                q != p && other.is_some_and(|other| other.0 == own.0 && other.1 <= own.1)
            })
        });
        own.map_or_else(|| lift(source.frame, *p), |own| corners[own.0])
    };
    ring.iter().zip(&wants).map(place).collect()
}

/// Clusters of corners and vertices a few grid steps apart, with repeats, ties, corners off
/// the plane and seam corners, on both sides of the size at which the cells start.
#[test]
fn the_cells_find_what_all_pairs_find() {
    let mut state = 14_824_u32;
    let mut below = |n: u32| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (state >> 16) % n
    };
    let (mut taken, mut left) = (0, 0);
    for round in 0..400 {
        // Few places, so that they are shared, at round fractions of the extent and at
        // cell edges.
        let places = 2 + below(24);
        let steps = |k: u32| f64::from(k) * GRID;
        let mut spot = |spread: u32| {
            let place = below(places);
            let edge = f64::from(place % 3) * GRID * 16.0 * CELL * (1.0 - 0.381_966);
            let at = [f64::from(place % 5) + edge, f64::from(place / 5) * 0.8 + edge];
            [at[0] + steps(below(spread)), at[1] + steps(below(spread))]
        };
        let mut corners = square(0.0, 1.0);
        for _ in 0..4 + round % 40 {
            let [x, y] = spot(12);
            corners.push([x, y, 1.0 + steps(round % 3)]);
            corners.push(corners[corners.len() / 2]);
        }
        let ring: Vec<_> = (0..1 + round % 30).map(|_| spot(20)).collect();
        let ring = points(&ring);
        let seam: Vec<_> = (0..round % 4).map(|_| spot(12)).map(|p| Point3::new(p[0], p[1], 1.0)).collect();
        let frame = (Point3::new(0.0, 0.0, 1.0), Vector3::x(), Vector3::y());
        let corners = corners.iter().map(|&p| Point3::from(p)).map(|p| (p, project(frame, &p))).collect();
        let source = Source::new(frame, corners);
        let stored = source.store(&seam, &ring);
        assert_eq!(stored, by_all_pairs(&source, &seam, &ring), "round {round}");
        let moved = stored.iter().zip(&ring).filter(|(p, at)| **p != lift(frame, **at)).count();
        taken += moved;
        left += ring.len() - moved;
    }
    assert!(taken > 500 && left > 500, "{taken} vertices took a corner, {left} did not");
}
