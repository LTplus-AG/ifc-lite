// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::space_index::SpaceIndex;

fn unit_box() -> Mesh {
    Mesh {
        positions: vec![
            0., 0., 0., 1., 0., 0., 1., 1., 0., 0., 1., 0., 0., 0., 1., 1., 0., 1., 1., 1., 1., 0.,
            1., 1.,
        ],
        indices: vec![
            0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7,
            6, 3, 0, 4, 3, 4, 7,
        ],
        ..Mesh::default()
    }
}

#[test]
fn classifies_interior_exterior_and_surface_after_rebasing() {
    let mesh = Mesh {
        origin: [5_000_000., 500_000., 20.],
        ..unit_box()
    };
    let solid = SpaceVolume::new(&mesh).unwrap();
    assert_eq!(
        solid.classify([5_000_000.5, 500_000.5, 20.5]),
        SpaceMembership::Inside
    );
    assert_eq!(
        solid.classify([5_000_001.5, 500_000.5, 20.5]),
        SpaceMembership::Outside
    );
    assert_eq!(
        solid.classify([5_000_001., 500_000.5, 20.5]),
        SpaceMembership::Indeterminate
    );
    assert_eq!(
        solid.classify([f64::NAN, 0., 0.]),
        SpaceMembership::Indeterminate
    );
}

#[test]
fn rejects_open_surfaces_invalid_indices_and_nonfinite_vertices() {
    let mut open = unit_box();
    open.indices.truncate(30);
    assert!(SpaceVolume::new(&open).is_none());

    let mut invalid = unit_box();
    invalid.indices[0] = u32::MAX;
    assert!(SpaceVolume::new(&invalid).is_none());

    let mut invalid = unit_box();
    invalid.positions[0] = f32::INFINITY;
    assert!(SpaceVolume::new(&invalid).is_none());
}

#[test]
fn respects_cavities_inside_a_mesh_aabb() {
    let mut mesh = unit_box();
    let inner = unit_box();
    mesh.positions
        .extend(inner.positions.into_iter().map(|value| 0.25 + value / 2.));
    for face in inner.indices.chunks_exact(3) {
        mesh.indices.extend([face[0] + 8, face[2] + 8, face[1] + 8]);
    }
    let solid = SpaceVolume::new(&mesh).unwrap();
    assert_eq!(solid.classify([0.5, 0.5, 0.5]), SpaceMembership::Outside);
    assert_eq!(solid.classify([0.1, 0.5, 0.5]), SpaceMembership::Inside);
}

#[test]
fn overlapping_closed_components_do_not_erase_each_other() {
    let mut mesh = unit_box();
    let second = unit_box();
    mesh.positions
        .extend(second.positions.into_iter().map(|value| value + 0.25));
    mesh.indices
        .extend(second.indices.into_iter().map(|index| index + 8));
    let solid = SpaceVolume::new(&mesh).unwrap();
    assert_eq!(
        solid.classify([0.5, 0.5, 0.5]),
        SpaceMembership::Indeterminate
    );
}

#[test]
fn portal_requires_two_distinct_consistent_spaces() {
    use crate::space_portal::{connected_rooms, PortalRefusal, PortalSide, SpacePortal};

    let lower = Mesh {
        origin: [0., -1.1, 0.],
        ..unit_box()
    };
    let upper = Mesh {
        origin: [0., 0.1, 0.],
        ..unit_box()
    };
    let portal = SpacePortal {
        center: [0.5, 0., 0.5],
        across: [1., 0.],
        width: 0.8,
        depth: 0.2,
        height: 1.,
    };
    let rooms = [
        (8, SpaceVolume::new(&lower).unwrap()),
        (3, SpaceVolume::new(&upper).unwrap()),
    ];
    let sides = portal.probe_indexed(0, &SpaceIndex::new(rooms.to_vec()), &mut 10_000).unwrap();
    assert_eq!(connected_rooms(sides), Some([3, 8]));
    let sides = portal.probe_indexed(0, &SpaceIndex::new(rooms[..1].to_vec()), &mut 10_000).unwrap();
    assert_eq!(sides, [PortalSide::Room(8), PortalSide::NoRoom]);
    assert_eq!(connected_rooms(sides), None);

    let overlapping = [
        (8, SpaceVolume::new(&lower).unwrap()),
        (3, SpaceVolume::new(&upper).unwrap()),
        (9, SpaceVolume::new(&upper).unwrap()),
    ];
    let sides = portal.probe_indexed(0, &SpaceIndex::new(overlapping.to_vec()), &mut 10_000).unwrap();
    assert_eq!(sides, [PortalSide::Room(8), PortalSide::Ambiguous]);
    assert_eq!(connected_rooms(sides), None);
    assert_eq!(portal.probe_indexed(0, &SpaceIndex::new(rooms.to_vec()), &mut 1), Err(PortalRefusal::WorkLimit));
}

#[test]
fn portal_does_not_reach_across_a_gap_to_a_nearby_room() {
    use crate::space_portal::{connected_rooms, PortalSide, SpacePortal};

    let near = Mesh {
        origin: [0., -1.1, 0.],
        ..unit_box()
    };
    let distant = Mesh {
        origin: [0., 0.22, 0.],
        ..unit_box()
    };
    let portal = SpacePortal {
        center: [0.5, 0., 0.5],
        across: [1., 0.],
        width: 0.8,
        depth: 0.2,
        height: 1.,
    };
    let rooms = [
        (8, SpaceVolume::new(&near).unwrap()),
        (3, SpaceVolume::new(&distant).unwrap()),
    ];
    let sides = portal.probe_indexed(0, &SpaceIndex::new(rooms.to_vec()), &mut 10_000).unwrap();
    assert_eq!(sides, [PortalSide::Room(8), PortalSide::NoRoom]);
    assert_eq!(connected_rooms(sides), None);
}

// #12540: contact bounds the clear opening. A coplanar sliver on one offset
// lane leaves enough contiguous clear width; the same sliver on the centre
// lane splits the opening into two runs too narrow to pass.
#[test]
fn a_coplanar_hit_blocks_the_portal_only_when_it_splits_the_clear_width_12540() {
    use crate::space_portal::{PortalRefusal, PortalSide, SpacePortal};

    let origin = [5_000_000., 500_000., 20.];
    let portal = SpacePortal {
        center: [origin[0] + 0.5, origin[1], origin[2] + 0.5],
        across: [1., 0.],
        width: 1.,
        depth: 0.2,
        height: 1.,
    };
    // A face in the centre plane of one lane. Its third vertex is beyond the
    // aperture. A separate triangle at the jamb supplies the host faces.
    let host = |lane: f32| [Mesh {
        origin,
        positions: vec![
            lane, 0.05, 0., lane, 0.05, 1., lane, 0.5, 0.5,
            1., -0.05, 0., 1., -0.05, 1., 1., 0.05, 0.,
        ],
        indices: vec![0, 1, 2, 3, 4, 5],
        ..Mesh::default()
    }];
    assert_eq!(
        portal.probe_through_host_indexed(0, &host(0.75), &SpaceIndex::new(Vec::new()), &mut 10_000),
        Ok([PortalSide::NoRoom; 2])
    );
    // Each of the two passes visits six indexed corners.
    assert_eq!(
        portal.probe_through_host_indexed(0, &host(0.5), &SpaceIndex::new(Vec::new()), &mut 11),
        Err(PortalRefusal::WorkLimit)
    );
    assert_eq!(
        portal.probe_through_host_indexed(0, &host(0.5), &SpaceIndex::new(Vec::new()), &mut 12),
        Err(PortalRefusal::BlockedAperture)
    );
}

fn cuboid(low: [f32; 3], high: [f32; 3]) -> Mesh {
    let mut mesh = unit_box();
    for point in mesh.positions.chunks_exact_mut(3) {
        for axis in 0..3 {
            point[axis] = low[axis] + point[axis] * (high[axis] - low[axis]);
        }
    }
    mesh
}

// Discussion #12430. A same-host return just beyond a jamb must not move the
// probe past the doorway face, where it could reach a room behind a partition.
#[test]
fn a_jamb_return_does_not_extend_the_probe_reach_12430() {
    use crate::space_portal::{PortalSide, SpacePortal};

    let portal = SpacePortal {
        center: [0., 0., 1.],
        across: [1., 0.],
        width: 4.,
        depth: 3.,
        height: 2.,
    };
    let host = [
        cuboid([-4., -0.1, 0.], [-2., 0.1, 3.]),
        cuboid([2., -0.1, 0.], [4., 0.1, 3.]),
        cuboid([2.05, 0.1, 0.], [2.1, 1.35, 3.]),
    ];
    let near = cuboid([-1.5, -2., 0.], [1.5, -0.1, 3.]);
    let beside = cuboid([-1.5, 0.1, 0.], [1.5, 1.2, 3.]);
    let beyond = cuboid([-1.5, 1.3, 0.], [1.5, 3., 3.]);
    let rooms = [
        (1, SpaceVolume::new(&near).unwrap()),
        (2, SpaceVolume::new(&beside).unwrap()),
        (3, SpaceVolume::new(&beyond).unwrap()),
    ];
    let sides = portal.probe_through_host_indexed(0, &host, &SpaceIndex::new(rooms.to_vec()), &mut 100_000).unwrap();
    assert_eq!(sides, [PortalSide::Room(1), PortalSide::Room(2)]);

    // An inboard return inside the opening width, off every clearance lane,
    // is not a doorway face either.
    let mut inboard = host.clone();
    inboard[2] = cuboid([1.98, 0.1, 0.], [1.99, 1.35, 3.]);
    // An unused position at the jamb must not extend the face either.
    inboard[0].positions.extend_from_slice(&[-2., 1.35, 0.]);
    let sides = portal.probe_through_host_indexed(0, &inboard, &SpaceIndex::new(rooms.to_vec()), &mut 100_000).unwrap();
    assert_eq!(sides, [PortalSide::Room(1), PortalSide::Room(2)]);
    let inset = [
        cuboid([-4., -0.1, 0.], [-1.99, 0.1, 3.]),
        cuboid([1.99, -0.1, 0.], [4., 0.1, 3.]),
    ];
    let sides = portal.probe_through_host_indexed(0, &inset, &SpaceIndex::new(rooms.to_vec()), &mut 100_000).unwrap();
    assert_eq!(sides, [PortalSide::Room(1), PortalSide::Room(2)]);
}

#[test]
fn tapered_jambs_supply_both_host_faces_12540() {
    use crate::space_portal::{PortalSide, SpacePortal};

    let portal = SpacePortal {
        center: [0., 0., 1.],
        across: [1., 0.],
        width: 1.,
        depth: 0.6,
        height: 2.,
    };
    let mut host = [
        cuboid([-2., -0.1, 0.], [-0.5, 0.1, 3.]),
        cuboid([0.5, -0.1, 0.], [2., 0.1, 3.]),
    ];
    for (mesh, jamb) in host.iter_mut().zip([-0.5_f32, 0.5]) {
        for position in mesh.positions.chunks_exact_mut(3) {
            if position[0] == jamb && position[1] > 0. {
                position[0] = jamb.signum() * 0.49;
            }
        }
    }
    let near = cuboid([-0.45, -2., 0.], [0.45, -0.1, 3.]);
    let far = cuboid([-0.45, 0.1, 0.], [0.45, 2., 3.]);
    let rooms = SpaceIndex::new(vec![
        (1, SpaceVolume::new(&near).unwrap()),
        (2, SpaceVolume::new(&far).unwrap()),
    ]);
    let expected = Ok([PortalSide::Room(1), PortalSide::Room(2)]);
    assert_eq!(portal.probe_through_host_indexed(0, &host, &rooms, &mut 100_000), expected);

    host.reverse();
    for mesh in &mut host {
        mesh.indices.reverse();
    }
    assert_eq!(portal.probe_through_host_indexed(0, &host, &rooms, &mut 100_000), expected);
}

#[test]
fn a_room_index_miss_pays_for_the_root_visit_12540() {
    use crate::space_portal::{probe_point_indexed, PortalRefusal, PortalSide};

    let mesh = cuboid([0.; 3], [1.; 3]);
    let index = SpaceIndex::new(vec![(1, SpaceVolume::new(&mesh).unwrap())]);
    let point = [5.; 3];
    assert_eq!(probe_point_indexed(point, &index, &mut 0), Err(PortalRefusal::WorkLimit));
    let mut budget = 1;
    assert_eq!(probe_point_indexed(point, &index, &mut budget), Ok(PortalSide::NoRoom));
    assert_eq!(budget, 0);
}

// #12540. The index must list every room whose bounds can hold a point,
// so an indexed probe answers exactly as a visit to every room would.
#[test]
fn indexed_probe_matches_visiting_every_room_12540() {
    use crate::space_portal::{probe_point_indexed, PortalSide};

    let origin = [2_000_000., 300_000., 40.];
    let mut meshes = Vec::new();
    for i in 0..6 {
        for j in 0..5 {
            let (x, y) = (i as f32 * 2.0, j as f32 * 1.5);
            meshes.push(cuboid([x, y, 0.], [x + 2.0, y + 1.5, 3.]));
            meshes.push(cuboid([x, y, 3.], [x + 2.0 - 0.3, y + 1.5, 6.]));
        }
    }
    meshes.push(cuboid([3., 2., 0.], [9., 5., 6.])); // atrium over many rooms
    meshes.extend((0..40).map(|_| cuboid([-1., -1., 0.], [13., 8.5, 6.]))); // many overlapping bounds
    for mesh in &mut meshes {
        mesh.origin = origin;
    }
    let volumes: Vec<_> = meshes
        .iter()
        .enumerate()
        .map(|(id, mesh)| (id as u32, SpaceVolume::new(mesh).unwrap()))
        .collect();
    let mut checked = 0;
    for rooms in [&volumes[..60], &volumes[..61], &volumes[..]] {
        let index = SpaceIndex::new(rooms.to_vec());
        for i in -4..=56 {
            for j in -4..=40 {
                for z in [1.5, 3.0, 4.5] {
                    let point = [origin[0] + f64::from(i) * 0.25, origin[1] + f64::from(j) * 0.25, origin[2] + z];
                    let mut brute = None;
                    for (id, solid) in rooms {
                        match solid.classify(point) {
                            SpaceMembership::Outside => {}
                            SpaceMembership::Inside if brute.is_none_or(|room| room == Some(*id)) => brute = Some(Some(*id)),
                            _ => { brute = Some(None); break; }
                        }
                    }
                    let expected = match brute {
                        None => PortalSide::NoRoom,
                        Some(Some(id)) => PortalSide::Room(id),
                        Some(None) => PortalSide::Ambiguous,
                    };
                    let mut budget = usize::MAX;
                    assert_eq!(probe_point_indexed(point, &index, &mut budget), Ok(expected), "{point:?}");
                    checked += 1;
                }
            }
        }
    }
    assert_eq!(checked, 3 * 61 * 45 * 3);
}

// #12540: obstacles are indexed by triangle. A path pays only for the
// triangles near it, not for every triangle of an obstacle whose box covers
// it. An unreadable triangle is left out; the readable far face still
// blocks.
#[test]
fn a_path_pays_only_for_obstacle_triangles_near_it_12540() {
    let path = |x: f64| [[x, 0.1, 0.5], [x, 0.25, 0.5]];
    let partition = [cuboid([0., 0.2, 0.], [1., 0.23, 1.])];
    let rooms = SpaceIndex::with_obstacles(Vec::new(), vec![(5, &partition[..])]);
    assert_eq!(rooms.clear_path(path(0.25), 9, &mut 1_000), Ok(false));
    assert_eq!(rooms.clear_path(path(0.25), 5, &mut 1_000), Ok(true));

    let mut around = Mesh::default();
    around.merge_all(&[cuboid([-3., -3., 0.], [-2., 3., 1.]), cuboid([2., -3., 0.], [3., 3., 1.])]);
    let around = [around];
    let rooms = SpaceIndex::with_obstacles(Vec::new(), vec![(6, &around[..])]);
    let mut budget = 1_000;
    assert_eq!(rooms.clear_path(path(0.25), 9, &mut budget), Ok(true));
    assert!(1_000 - budget < around[0].indices.len() / 3, "spent {}", 1_000 - budget);

    let mut broken = partition.clone();
    broken[0].positions[0] = f32::NAN;
    let rooms = SpaceIndex::with_obstacles(Vec::new(), vec![(7, &broken[..])]);
    assert_eq!(rooms.clear_path(path(0.25), 9, &mut 1_000), Ok(false));
    assert_eq!(rooms.clear_path(path(5.), 9, &mut 1_000), Ok(true));
}

// #12540: a path just outside the grown bounds of an acute triangle corner
// reads clear whether or not a far obstacle widens the tree's pad. Crossings
// and contact within tolerance of an edge still block.
#[test]
fn a_near_miss_at_an_acute_corner_reads_the_same_in_any_model_12540() {
    let eps = SPATIAL_PROBE_SURFACE_EPS_M;
    let vertical = |x: f64, y: f64| [[x, y, -1.], [x, y, 1.]];
    let triangle = |x: f32| Mesh {
        positions: vec![x, 0., 0., x + 1., 0., 0., x + 1., 1., 0.],
        indices: vec![0, 1, 2],
        ..Mesh::default()
    };
    let near = [triangle(0.)];
    let far = [triangle(2_000.)];
    for obstacles in [vec![(5, &near[..])], vec![(5, &near[..]), (6, &far[..])]] {
        let rooms = SpaceIndex::with_obstacles(Vec::new(), obstacles);
        assert_eq!(rooms.clear_path(vertical(-1.5 * eps, -0.5 * eps), 9, &mut 1_000), Ok(true));
        assert_eq!(rooms.clear_path(vertical(0.75, 0.25), 9, &mut 1_000), Ok(false));
        assert_eq!(rooms.clear_path(vertical(0.5, -0.5 * eps), 9, &mut 1_000), Ok(false));
    }
}

// #12540: overlapping rooms behind a partition read as no room, not as
// ambiguous, exactly like a single room behind it.
#[test]
fn a_crossed_path_hides_overlapping_rooms_12540() {
    use crate::space_portal::{probe_past_face, PortalSide};

    let partition = [cuboid([0., 0.2, 0.], [1., 0.23, 1.])];
    let behind = [cuboid([0., 0.23, 0.], [1., 1., 1.]), cuboid([0., 0.23, 0.], [1., 0.9, 1.])];
    let rooms = |obstacles| {
        SpaceIndex::with_obstacles(
            behind.iter().enumerate().map(|(id, mesh)| (id as u32 + 1, SpaceVolume::new(mesh).unwrap())).collect(),
            obstacles,
        )
    };
    let path = [[0.5, 0.1, 0.5], [0.5, 0.25, 0.5]];
    assert_eq!(probe_past_face(path, 9, &rooms(Vec::new()), &mut 1_000), Ok(PortalSide::Ambiguous));
    assert_eq!(probe_past_face(path, 9, &rooms(vec![(5, &partition[..])]), &mut 1_000), Ok(PortalSide::NoRoom));
}

#[test]
fn near_surface_membership_is_independent_of_ray_direction_12540() {
    let mesh = unit_box();
    let space = SpaceVolume::new(&mesh).unwrap();
    let delta = crate::math::tol::SPATIAL_PROBE_SURFACE_EPS_M * 0.99;
    for axis in 0..3 {
        let mut point = [0.3, 0.4, 0.35];
        point[axis] = delta;
        assert_eq!(space.classify(point), SpaceMembership::Indeterminate);
        point[axis] = 1.0 + delta;
        assert_eq!(space.classify(point), SpaceMembership::Indeterminate);
    }
}

#[test]
fn ribs_between_samples_split_the_clear_width_12540() {
    use crate::space_portal::{PortalRefusal, SpacePortal};
    let portal = SpacePortal {
        center: [0., 0., 1.],
        across: [1., 0.],
        width: 1.5,
        depth: 0.4,
        height: 2.,
    };
    let host = [
        cuboid([-3., -0.1, 0.], [-0.75, 0.1, 3.]),
        cuboid([0.75, -0.1, 0.], [3., 0.1, 3.]),
        cuboid([-0.29125, -0.1, 0.], [-0.27125, 0.1, 3.]),
        cuboid([0.365, -0.1, 0.], [0.385, 0.1, 3.]),
    ];
    assert_eq!(portal.probe_through_host(&host, &[], &mut 100_000), Err(PortalRefusal::BlockedAperture));
}
