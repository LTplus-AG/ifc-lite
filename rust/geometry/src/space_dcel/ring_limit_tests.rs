// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The vertex limit on a room ring (#14200): `add_face` in one call, and
//! `split_edge` / `merge_faces` / `remove_edge` when small steps would pass it.
//!
//! The plates come from `from_arrangement`, the last stage of `build`: the
//! snapping stages before it compare every pair of segments.

use super::arrangement::{ArrEdge, Arrangement};
use super::*;

/// `n` points around a circle, counter-clockwise.
fn circle(n: usize) -> Vec<[f64; 2]> {
    (0..n)
        .map(|i| {
            let a = i as f64 / n as f64 * std::f64::consts::TAU;
            [100.0 * a.cos(), 100.0 * a.sin()]
        })
        .collect()
}

fn plate_of(vertices: Vec<[f64; 2]>, edges: Vec<(usize, usize)>) -> SpacePlate {
    let edges = edges
        .into_iter()
        .map(|(a, b)| ArrEdge {
            a,
            b,
            source: None,
            half_thickness: 0.0,
        })
        .collect();
    SpacePlate::from_arrangement(Arrangement { vertices, edges }, 0.0)
}

/// The `n` edges that close a ring over vertices `0..n`.
fn ring_edges(n: usize) -> Vec<(usize, usize)> {
    (0..n).map(|i| (i, (i + 1) % n)).collect()
}

/// A circle of `n` vertices cut into two rooms by one straight wall.
fn two_rooms(n: usize) -> SpacePlate {
    let mut edges = ring_edges(n);
    edges.push((0, n / 2));
    plate_of(circle(n), edges)
}

fn first_room(plate: &SpacePlate) -> FaceId {
    plate.rooms().next().expect("a room")
}

/// The room edge with another room (`true`) or the exterior (`false`) behind it.
fn edge_to(plate: &SpacePlate, room: FaceId, other_is_room: bool) -> HalfEdgeId {
    let rooms: Vec<FaceId> = plate.rooms().collect();
    plate
        .bounding_elements(room)
        .into_iter()
        .map(|(edge, _)| edge)
        .find(|&edge| {
            let across = plate.neighbor_across(edge).expect("live edge");
            across != room && rooms.contains(&across) == other_is_room
        })
        .expect("such an edge")
}

/// `split_edge` in the middle of edge `k` of the room's outline.
fn split_middle(plate: &mut SpacePlate, room: FaceId, k: usize) -> Result<VertexId, EditError> {
    let outline = plate.face_outline(room);
    let (a, b) = (outline[k], outline[(k + 1) % outline.len()]);
    let edge = plate.bounding_elements(room)[k].0;
    plate.split_edge(edge, 0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]))
}

/// All the plate holds, for "a refused edit changed nothing" checks.
fn state(plate: &SpacePlate) -> String {
    format!("{plate:?}")
}

/// `assert!`, not `assert_eq!`: a mismatch would print megabytes.
fn assert_unchanged(plate: &SpacePlate, before: &str) {
    assert!(
        state(plate) == before,
        "a refused edit must leave the plate as it was"
    );
}

#[test]
fn add_face_refuses_a_ring_over_the_limit_14200() {
    let mut plate = plate_of(circle(4), ring_edges(4));
    let before = state(&plate);
    let refused = plate.add_face(&circle(MAX_FACE_VERTICES + 1), None);
    assert_eq!(refused.err(), Some(EditError::TooManyVertices));
    assert_unchanged(&plate, &before);

    let room = plate
        .add_face(&circle(MAX_FACE_VERTICES), None)
        .expect("a ring at the limit");
    assert_eq!(room.outline.len(), MAX_FACE_VERTICES);
}

#[test]
fn split_edge_refuses_the_vertex_that_would_pass_the_limit_14200() {
    let n = MAX_FACE_VERTICES - 2;
    let mut plate = plate_of(circle(n), ring_edges(n));
    let room = first_room(&plate);
    let added = split_middle(&mut plate, room, 0).expect("one below the limit");
    split_middle(&mut plate, room, 10).expect("at the limit");
    assert_eq!(plate.face_outline(room).len(), MAX_FACE_VERTICES);

    let before = state(&plate);
    assert_eq!(
        split_middle(&mut plate, room, 20),
        Err(EditError::TooManyVertices)
    );
    assert_unchanged(&plate, &before);

    // The limit is on the ring as it is now, not on how many edits it had.
    plate
        .dissolve_vertex(added)
        .expect("shortening is always allowed");
    split_middle(&mut plate, room, 20).expect("there is space for one vertex again");
}

#[test]
fn split_edge_counts_a_vertex_on_a_bridge_edge_twice_14200() {
    // A wall that ends free inside the room: the ring runs along both its sides.
    let n = MAX_FACE_VERTICES - 3;
    let mut vertices = circle(n);
    let tip = [0.0, 0.0];
    vertices.push(tip);
    let mut edges = ring_edges(n);
    edges.push((0, n));
    let mut plate = plate_of(vertices, edges);
    let room = first_room(&plate);
    let outline = plate.face_outline(room);
    assert_eq!(outline.len(), MAX_FACE_VERTICES - 1);
    let from_tip = outline
        .iter()
        .position(|&p| p == tip)
        .expect("the free end is on the ring");

    let before = state(&plate);
    assert_eq!(
        split_middle(&mut plate, room, from_tip),
        Err(EditError::TooManyVertices)
    );
    assert_unchanged(&plate, &before);

    split_middle(&mut plate, room, (from_tip + 10) % outline.len())
        .expect("one vertex fits on an outer wall");
    assert_eq!(plate.face_outline(room).len(), MAX_FACE_VERTICES);
}

#[test]
fn removing_a_wall_refuses_a_union_over_the_limit_14200() {
    let mut plate = two_rooms(MAX_FACE_VERTICES + 1);
    let shared = edge_to(&plate, first_room(&plate), true);
    let before = state(&plate);
    assert_eq!(
        plate.merge_faces(shared).err(),
        Some(EditError::TooManyVertices)
    );
    assert_unchanged(&plate, &before);
    assert_eq!(
        plate.remove_edge(shared).err(),
        Some(EditError::TooManyVertices)
    );
    assert_unchanged(&plate, &before);

    let mut plate = two_rooms(MAX_FACE_VERTICES);
    let shared = edge_to(&plate, first_room(&plate), true);
    let rooms = plate.merge_faces(shared).expect("a union at the limit");
    assert_eq!(rooms[0].outline.len(), MAX_FACE_VERTICES);
}

#[test]
fn a_long_exterior_does_not_refuse_an_edit_of_a_small_room_14200() {
    // One row of square rooms: every wall end is on the exterior ring.
    let rooms = MAX_FACE_VERTICES / 2;
    let row = rooms + 1;
    let vertices = (0..2 * row)
        .map(|i| [(i % row) as f64, (i / row) as f64])
        .collect();
    let mut edges: Vec<(usize, usize)> = Vec::new();
    for i in 0..row {
        edges.push((i, row + i));
        if i + 1 < row {
            edges.push((i, i + 1));
            edges.push((row + i, row + i + 1));
        }
    }
    let mut plate = plate_of(vertices, edges);
    assert_eq!(plate.room_count(), rooms);
    let room = first_room(&plate);
    let outer_wall = edge_to(&plate, room, false);
    let exterior = plate.neighbor_across(outer_wall).expect("live edge");
    assert!(plate.face_outline(exterior).len() > MAX_FACE_VERTICES);

    plate
        .split_edge(outer_wall, 0.5, 0.0)
        .expect("the exterior has no limit");
    assert_eq!(plate.face_outline(room).len(), 5);
}
