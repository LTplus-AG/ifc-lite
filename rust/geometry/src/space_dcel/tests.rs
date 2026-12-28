// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

    use super::*;
    use super::arrangement::Arrangement;
    use super::geom2d::{point_in_polygon, representative_point};

    /// Build a closed loop of `corners` (CCW), each edge tagged with one
    /// source element id (so we can assert provenance).
    fn loop_segments(corners: &[[f64; 2]], source_base: u32) -> Vec<InputSegment> {
        let n = corners.len();
        (0..n)
            .map(|i| InputSegment::new(corners[i], corners[(i + 1) % n], Some(source_base + i as u32)))
            .collect()
    }

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<[f64; 2]> {
        vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    }

    #[test]
    fn single_room_area_matches() {
        let segs = loop_segments(&rect(0.0, 0.0, 4.0, 3.0), 100);
        let plate = SpacePlate::build(&segs, BuildOptions::default());
        assert_eq!(plate.room_count(), 1);
        let room = plate.rooms().next().unwrap();
        assert!((plate.face_area(room) - 12.0).abs() < 1e-6, "area {}", plate.face_area(room));
    }

    #[test]
    fn face_based_room_is_the_gap_between_wall_rects() {
        // A 4×3 room boxed by four 0.2 m-thick wall rectangles (they overlap at
        // the corners, as real walls do). The room is the GAP between them: net
        // (inner faces) = 3.8×2.8 = 10.64; axis (+½t) = 4×3 = 12; gross (+t) =
        // 4.2×3.2 = 13.44. Nodes sit on the axis = the true wall mid.
        let rects = vec![
            [[-0.1, -0.1], [4.1, -0.1], [4.1, 0.1], [-0.1, 0.1]], // bottom
            [[-0.1, 2.9], [4.1, 2.9], [4.1, 3.1], [-0.1, 3.1]],   // top
            [[-0.1, -0.1], [0.1, -0.1], [0.1, 3.1], [-0.1, 3.1]], // left
            [[3.9, -0.1], [4.1, -0.1], [4.1, 3.1], [3.9, 3.1]],   // right
        ];
        let plate = SpacePlate::build_from_wall_rects(&rects, BuildOptions::default());
        assert_eq!(plate.room_count(), 1, "the gap between the four walls is the one room");
        let room = plate.rooms().next().unwrap();
        // The editable plate sits on the wall AXIS: the room outline IS the axis
        // (4×3 = 12), and net_outline recovers the inner (net) / outer (gross) faces.
        let axis = polygon_area(&plate.face_outline(room)).abs();
        assert!((axis - 12.0).abs() < 1e-6, "room outline is the wall axis (4×3=12), got {axis}");
        let net = polygon_area(&plate.net_outline(room, true)).abs();
        assert!((net - 10.64).abs() < 1e-3, "net (inner faces) = 10.64, got {net}");
        let gross = polygon_area(&plate.net_outline(room, false)).abs();
        assert!((gross - 13.44).abs() < 1e-3, "gross (outer faces) = 13.44, got {gross}");
    }

    /// `gap_boundary` must offset each edge by ITS OWN wall's half-thickness.
    ///
    /// Every other fixture in this file gives all four walls the same thickness,
    /// which makes the per-edge read at the top of `gap_boundary` unobservable:
    /// permuting `half_thickness` around the cycle moves nothing, so the entire
    /// crate suite stayed green with that read pointing at the neighbouring edge
    /// (#3013). The read is reached -- `build_from_wall_rects` calls
    /// `gap_boundary` for its axis lift -- it just was not pinned.
    ///
    /// Area does not separate the cases either: offsetting a rectangle by a
    /// permutation of the same four numbers only permutes which side each one
    /// lands on, and an opposite-side swap leaves the area identical. That is
    /// the lesson #2913 recorded -- assert a POSITION the mutation actually
    /// moves.
    ///
    /// So: four DISTINCT half-thicknesses and an assertion per side. Each side
    /// of the offset rectangle is displaced by exactly one edge's
    /// half-thickness, so any misrouting of the read moves at least one side.
    /// Bounds are taken as min/max rather than by vertex index, so this pins the
    /// geometry and not which corner the face cycle happens to start at.
    #[test]
    fn gap_boundary_offsets_each_edge_by_its_own_half_thickness() {
        // CCW 4x3 centreline room; `rect` yields bottom, right, top, left.
        let corners = rect(0.0, 0.0, 4.0, 3.0);
        let halves: [f64; 4] = [0.10, 0.25, 0.40, 0.55]; // bottom, right, top, left
        // The fixture can only see the defect while these differ; a future edit
        // making them uniform would silently restore the blind spot this test
        // exists to close.
        for i in 0..halves.len() {
            for j in (i + 1)..halves.len() {
                assert!(
                    (halves[i] - halves[j]).abs() > 1e-9,
                    "the four half-thicknesses must stay distinct, or a permuted \
                     read becomes unobservable again"
                );
            }
        }
        let segs: Vec<InputSegment> = (0..4)
            .map(|i| {
                InputSegment::new(corners[i], corners[(i + 1) % 4], Some(200 + i as u32))
                    .with_half_thickness(halves[i])
            })
            .collect();
        let plate = SpacePlate::build(&segs, BuildOptions::default());
        assert_eq!(plate.room_count(), 1);
        let room = plate.rooms().next().unwrap();

        let bounds = |ring: &[[f64; 2]]| {
            ring.iter().fold(
                [f64::MAX, f64::MIN, f64::MAX, f64::MIN],
                |[lo_x, hi_x, lo_y, hi_y], p| {
                    [lo_x.min(p[0]), hi_x.max(p[0]), lo_y.min(p[1]), hi_y.max(p[1])]
                },
            )
        };
        // Sanity: the un-offset outline is the centreline rectangle itself.
        let [cx0, cx1, cy0, cy1] = bounds(&plate.face_outline(room));
        for (got, want, what) in
            [(cx0, 0.0, "left"), (cx1, 4.0, "right"), (cy0, 0.0, "bottom"), (cy1, 3.0, "top")]
        {
            assert!((got - want).abs() < 1e-9, "centreline {what} = {want}, got {got}");
        }

        // factor = 1 pushes each side out by that side's own half-thickness.
        let [x0, x1, y0, y1] = bounds(&plate.gap_boundary(room, 1.0));
        for (got, want, what) in [
            (x0, -0.55, "left (half 0.55)"),
            (x1, 4.25, "right (half 0.25)"),
            (y0, -0.10, "bottom (half 0.10)"),
            (y1, 3.40, "top (half 0.40)"),
        ] {
            assert!(
                (got - want).abs() < 1e-6,
                "factor=1: {what} side must sit at {want}, got {got} — a side at \
                 another edge's offset means the per-edge half_thickness read is \
                 misrouted"
            );
        }

        // factor = 2 must scale each side's OWN offset, not a shared one.
        let [dx0, dx1, dy0, dy1] = bounds(&plate.gap_boundary(room, 2.0));
        for (got, want, what) in [
            (dx0, -1.10, "left (2 x 0.55)"),
            (dx1, 4.50, "right (2 x 0.25)"),
            (dy0, -0.20, "bottom (2 x 0.10)"),
            (dy1, 3.80, "top (2 x 0.40)"),
        ] {
            assert!(
                (got - want).abs() < 1e-6,
                "factor=2: {what} side must sit at {want}, got {got}"
            );
        }
    }

    #[test]
    fn face_based_edits_preserve_room_classification() {
        // The 4-wall box → one gap room. `is_room` is set once at build and
        // carried through edits, so neither a drag nor a split can re-classify
        // wall-interior faces into phantom rooms — and a split yields TWO rooms.
        let rects = vec![
            [[-0.1, -0.1], [4.1, -0.1], [4.1, 0.1], [-0.1, 0.1]],
            [[-0.1, 2.9], [4.1, 2.9], [4.1, 3.1], [-0.1, 3.1]],
            [[-0.1, -0.1], [0.1, -0.1], [0.1, 3.1], [-0.1, 3.1]],
            [[3.9, -0.1], [4.1, -0.1], [4.1, 3.1], [3.9, 3.1]],
        ];
        let mut plate = SpacePlate::build_from_wall_rects(&rects, BuildOptions::default());
        assert_eq!(plate.room_count(), 1);
        // The plate sits on the wall axis, so the room corners are the axis corners
        // (0,0)…(4,3). Drag one inward — must NOT spawn a phantom room.
        let corner = plate.find_vertex([4.0, 3.0]);
        plate.drag_vertex(corner, 3.7, 2.7).expect("drag");
        assert_eq!(plate.room_count(), 1, "a drag must not spawn phantom rooms");
        // Cut the room across → two rooms (both halves inherit is_room; this was
        // the "can't cut a space in half" bug).
        let room = plate.rooms().next().unwrap();
        let a = plate.find_vertex([0.0, 0.0]);
        let b = plate.find_vertex([3.7, 2.7]);
        plate.split_face(room, a, b, None).expect("split");
        assert_eq!(plate.room_count(), 2, "a split produces two rooms");
    }

    /// Two rooms sharing a central wall — the canonical "shared edge"
    /// fixture. A vertical wall at x=4 splits a 8×3 box into two 4×3 rooms.
    fn two_room_plate() -> SpacePlate {
        let segs = vec![
            // outer box
            InputSegment::new([0.0, 0.0], [8.0, 0.0], Some(1)),
            InputSegment::new([8.0, 0.0], [8.0, 3.0], Some(2)),
            InputSegment::new([8.0, 3.0], [0.0, 3.0], Some(3)),
            InputSegment::new([0.0, 3.0], [0.0, 0.0], Some(4)),
            // shared central wall
            InputSegment::new([4.0, 0.0], [4.0, 3.0], Some(99)),
        ];
        SpacePlate::build(&segs, BuildOptions::default())
    }

    #[test]
    fn shared_wall_yields_two_rooms() {
        let plate = two_room_plate();
        assert_eq!(plate.room_count(), 2, "central wall splits the box into two rooms");
        let total: f64 = plate.rooms().map(|f| plate.face_area(f)).sum();
        assert!((total - 24.0).abs() < 1e-6, "areas sum to the box: {total}");
    }

    #[test]
    fn shared_wall_is_one_edge_with_a_twin_in_the_neighbour() {
        let plate = two_room_plate();
        let rooms: Vec<FaceId> = plate.rooms().collect();
        // Find the half-edge of room[0] whose twin sits in a different room.
        let mut found = false;
        for h in plate.face_half_edges(rooms[0]) {
            if let Some(nbr) = plate.neighbor_across(h) {
                if nbr != rooms[0] && !plate.faces[nbr.0 as usize].is_outer {
                    found = true;
                    // The shared wall carries source element 99 on BOTH sides.
                    assert_eq!(plate.half_edges[h.0 as usize].source_element, Some(99));
                    let twin = plate.half_edges[h.0 as usize].twin;
                    assert_eq!(plate.half_edges[twin.0 as usize].source_element, Some(99));
                }
            }
        }
        assert!(found, "the two rooms must share exactly one wall edge via twin()");
    }

    #[test]
    fn drag_shared_vertex_updates_both_rooms_in_one_call() {
        let mut plate = two_room_plate();
        // The shared wall's bottom endpoint is the snapped vertex at (4,0).
        // Find it, then slide it to x=5 — room A grows, room B shrinks, both
        // returned by the single drag call.
        let v = (0..plate.vertices.len())
            .map(|i| VertexId(i as u32))
            .find(|v| {
                let p = plate.vertices[v.0 as usize].pos;
                (p[0] - 4.0).abs() < 1e-9 && (p[1] - 0.0).abs() < 1e-9
            })
            .expect("shared bottom vertex at (4,0)");
        let patches = plate.drag_vertex(v, 5.0, 0.0).expect("drag");
        assert_eq!(patches.len(), 2, "both incident rooms come back from one drag");
        let total: f64 = patches.iter().map(|p| p.area).sum();
        // Trapezoids, but the plate area is conserved.
        assert!((total - 24.0).abs() < 1e-6, "total area conserved under drag: {total}");
        assert!(patches.iter().all(|p| p.simple), "both faces stay simple");
        // The areas actually diverged from 12/12.
        let areas: Vec<f64> = patches.iter().map(|p| p.area).collect();
        assert!((areas[0] - areas[1]).abs() > 1.0, "drag must make the rooms unequal: {areas:?}");
    }

    #[test]
    fn split_then_areas_sum_to_parent() {
        let segs = loop_segments(&rect(0.0, 0.0, 4.0, 4.0), 200);
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        let before = plate.face_area(room);
        // Split corner (0,0)→(4,4) diagonal.
        let v00 = plate.find_vertex([0.0, 0.0]);
        let v44 = plate.find_vertex([4.0, 4.0]);
        let patches = plate.split_face(room, v00, v44, None).expect("split");
        assert_eq!(patches.len(), 2);
        assert_eq!(plate.room_count(), 2, "one room became two");
        let after: f64 = patches.iter().map(|p| p.area).sum();
        assert!((after - before).abs() < 1e-6, "split conserves area: {before} vs {after}");
        // Each child is ~half the 16 m² square = 8 m².
        for p in &patches {
            assert!((p.area - 8.0).abs() < 1e-6, "each half is 8 m²: {}", p.area);
            assert!(p.simple);
        }
    }

    #[test]
    fn split_rejects_degenerate_cuts() {
        let segs = loop_segments(&rect(0.0, 0.0, 4.0, 4.0), 300);
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        let v00 = plate.find_vertex([0.0, 0.0]);
        let v40 = plate.find_vertex([4.0, 0.0]);
        // Adjacent corners → zero-area sliver. Must reject.
        assert_eq!(plate.split_face(room, v00, v40, None), Err(EditError::DegenerateCut));
        // Same vertex twice.
        assert_eq!(plate.split_face(room, v00, v00, None), Err(EditError::DegenerateCut));
    }

    #[test]
    fn split_edge_adds_a_shared_node_without_changing_area() {
        let mut plate = two_room_plate();
        let rooms: Vec<FaceId> = plate.rooms().collect();
        let areas_before: Vec<f64> = rooms.iter().map(|f| plate.face_area(*f)).collect();
        let verts_before = plate.face_outline(rooms[0]).len();

        // The shared interior wall edge of room 0, and its midpoint.
        let shared = plate
            .face_half_edges(rooms[0])
            .find(|h| {
                plate
                    .neighbor_across(*h)
                    .map(|n| n != rooms[0] && !plate.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("shared edge");
        let a = plate.vertices[plate.half_edges[shared.0 as usize].origin.0 as usize].pos;
        let bvid = plate.half_edges[plate.half_edges[shared.0 as usize].twin.0 as usize].origin;
        let b = plate.vertices[bvid.0 as usize].pos;
        let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];

        let n = plate.split_edge(shared, mid[0], mid[1]).expect("split_edge");
        assert_eq!(plate.vertex_position(n), Some(mid), "node sits at the requested point");
        assert_eq!(plate.room_count(), 2, "edge split creates no new face");
        let areas_after: Vec<f64> = rooms.iter().map(|f| plate.face_area(*f)).collect();
        for (a0, a1) in areas_before.iter().zip(&areas_after) {
            assert!((a0 - a1).abs() < 1e-6, "areas unchanged on-segment: {a0} vs {a1}");
        }
        assert_eq!(plate.face_outline(rooms[0]).len(), verts_before + 1, "room 0 gained the node");
        assert!(
            plate.face_outline(rooms[1]).iter().any(|p| (p[0] - mid[0]).abs() < 1e-9 && (p[1] - mid[1]).abs() < 1e-9),
            "the neighbour room shares the new node",
        );
    }

    #[test]
    fn merge_undoes_a_shared_wall() {
        let mut plate = two_room_plate();
        assert_eq!(plate.room_count(), 2);
        // Find the interior shared edge.
        let rooms: Vec<FaceId> = plate.rooms().collect();
        let shared = plate
            .face_half_edges(rooms[0])
            .find(|h| {
                plate
                    .neighbor_across(*h)
                    .map(|n| n != rooms[0] && !plate.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("shared edge");
        let patches = plate.merge_faces(shared).expect("merge");
        assert_eq!(patches.len(), 1, "merge returns the surviving room");
        assert_eq!(plate.room_count(), 1, "two rooms became one");
        assert!((patches[0].area - 24.0).abs() < 1e-6, "merged area = full box: {}", patches[0].area);
        assert!(patches[0].simple, "merged room is a clean rectangle");
    }

    #[test]
    fn merge_rejects_exterior_walls() {
        let mut plate = two_room_plate();
        let rooms: Vec<FaceId> = plate.rooms().collect();
        // An edge whose twin is the exterior.
        let exterior_edge = plate
            .face_half_edges(rooms[0])
            .find(|h| {
                plate
                    .neighbor_across(*h)
                    .map(|n| plate.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("an outer wall");
        assert_eq!(plate.merge_faces(exterior_edge), Err(EditError::BordersExterior));
    }

    #[test]
    fn offset_centrelines_close_into_a_clean_rectangle() {
        // An 8×8 room whose wall centrelines miss each corner by ~0.1 m (one
        // wall overshoots, the neighbour undershoots) — the real-world case
        // that produced trapezoids. Corner-snap must recover the exact
        // rectangle (area 64), not a skewed quad.
        let segs = vec![
            InputSegment::new([-0.1, 8.0], [8.1, 8.0], Some(1)), // top, overshoots both ends
            InputSegment::new([8.0, 7.9], [8.0, -0.1], Some(2)), // right, undershoots top
            InputSegment::new([8.1, 0.0], [-0.1, 0.0], Some(3)), // bottom
            InputSegment::new([0.0, 8.1], [0.0, 0.1], Some(4)),  // left, undershoots bottom
        ];
        let plate = SpacePlate::build(&segs, BuildOptions { snap_tolerance: 0.25, min_area: 0.5 });
        assert_eq!(plate.room_count(), 1, "the four offset walls close into one room");
        let room = plate.rooms().next().unwrap();
        assert!(
            (plate.face_area(room) - 64.0).abs() < 1e-6,
            "corners must snap to the line intersections → exact 8×8; got {}",
            plate.face_area(room),
        );
    }

    #[test]
    fn corner_snap_skips_distant_wall_extensions() {
        // A short wall's end (1.9, 0) sits near where a FAR wall's line (x=2,
        // y 3..8) would cross, but that wall is nowhere near — the corner-snap
        // must NOT pull the end onto the phantom (2, 0).
        let mut segs = vec![
            InputSegment::new([0.0, 0.0], [1.9, 0.0], None),
            InputSegment::new([2.0, 3.0], [2.0, 8.0], None),
        ];
        super::arrangement::snap_corners(&mut segs, 0.25);
        let e = segs[0].b;
        assert!(
            (e[0] - 1.9).abs() < 1e-9 && e[1].abs() < 1e-9,
            "end must stay put (no phantom snap to 2,0): {e:?}",
        );
    }

    #[test]
    fn t_junction_closes_a_room_without_shared_corners() {
        // Two rooms where the central wall's axis ends ON the outer walls'
        // interiors (no shared corner vertex) — the messy-IFC case the TS
        // detector's T-junction pass exists for. Central wall runs y=0..3 at
        // x=4 but its endpoints are at (4, 0.02) and (4, 2.98), i.e. they
        // don't coincide with the box corners; T-junction snap must still
        // close two rooms.
        let segs = vec![
            InputSegment::new([0.0, 0.0], [8.0, 0.0], Some(1)),
            InputSegment::new([8.0, 0.0], [8.0, 3.0], Some(2)),
            InputSegment::new([8.0, 3.0], [0.0, 3.0], Some(3)),
            InputSegment::new([0.0, 3.0], [0.0, 0.0], Some(4)),
            InputSegment::new([4.0, 0.02], [4.0, 2.98], Some(99)),
        ];
        let plate = SpacePlate::build(&segs, BuildOptions { snap_tolerance: 0.1, min_area: 0.5 });
        assert_eq!(plate.room_count(), 2, "T-junction snap should still yield two rooms");
    }

    #[test]
    fn queries_tolerate_invalid_face_ids() {
        // A stale/out-of-range face id from JS must not panic the wasm module.
        let plate = two_room_plate();
        let bogus = FaceId(99_999);
        assert_eq!(plate.face_area(bogus), 0.0);
        assert!(plate.face_outline(bogus).is_empty());
        assert!(plate.bounding_elements(bogus).is_empty());
    }

    #[test]
    fn clone_is_independent_for_undo_snapshots() {
        // The wasm handle's `duplicate()` clones the plate for undo/redo.
        // Editing the clone must NOT touch the original (and vice-versa) —
        // that independence is what makes the undo stack correct.
        let plate = two_room_plate();
        let snapshot = plate.clone();

        let mut edited = plate;
        // Collapse a room by merging across the shared wall on the edited copy.
        let rooms: Vec<FaceId> = edited.rooms().collect();
        let shared = edited
            .face_half_edges(rooms[0])
            .find(|h| {
                edited
                    .neighbor_across(*h)
                    .map(|n| n != rooms[0] && !edited.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("shared edge");
        edited.merge_faces(shared).expect("merge");

        assert_eq!(edited.room_count(), 1, "edited copy merged to one room");
        assert_eq!(snapshot.room_count(), 2, "snapshot is untouched by the edit");
        let snap_total: f64 = snapshot.rooms().map(|f| snapshot.face_area(f)).sum();
        assert!((snap_total - 24.0).abs() < 1e-6, "snapshot geometry intact: {snap_total}");
    }

    #[test]
    fn provenance_distinguishes_walls_from_user_splits() {
        let segs = loop_segments(&rect(0.0, 0.0, 4.0, 4.0), 500);
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        // Every boundary edge of the derived room came from a real wall.
        for (_h, src) in plate.bounding_elements(room) {
            assert!(src.is_some(), "derived walls carry their source element");
        }
        // After a user split with source None, the new partition is unsourced.
        let v00 = plate.find_vertex([0.0, 0.0]);
        let v44 = plate.find_vertex([4.0, 4.0]);
        plate.split_face(room, v00, v44, None).expect("split");
        let child = plate.rooms().next().unwrap();
        let unsourced = plate
            .bounding_elements(child)
            .iter()
            .filter(|(_, s)| s.is_none())
            .count();
        assert!(unsourced >= 1, "the user-drawn partition has no source element");
    }

    #[test]
    fn dissolve_is_the_inverse_of_split_edge() {
        let mut plate = two_room_plate();
        let rooms: Vec<FaceId> = plate.rooms().collect();
        let areas_before: Vec<f64> = rooms.iter().map(|f| plate.face_area(*f)).collect();
        let verts_before: Vec<usize> = rooms.iter().map(|f| plate.face_outline(*f).len()).collect();
        // Add a node mid-shared-wall, then dissolve it back out.
        let shared = plate
            .face_half_edges(rooms[0])
            .find(|h| {
                plate
                    .neighbor_across(*h)
                    .map(|n| n != rooms[0] && !plate.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("shared edge");
        let a = plate.vertices[plate.half_edges[shared.0 as usize].origin.0 as usize].pos;
        let bvid = plate.half_edges[plate.half_edges[shared.0 as usize].twin.0 as usize].origin;
        let b = plate.vertices[bvid.0 as usize].pos;
        let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
        let n = plate.split_edge(shared, mid[0], mid[1]).expect("split_edge");
        assert_eq!(plate.face_outline(rooms[0]).len(), verts_before[0] + 1, "node added");

        let patches = plate.dissolve_vertex(n).expect("dissolve the node");
        assert_eq!(patches.len(), 2, "both rooms touching the welded wall come back");
        assert_eq!(plate.vertex_position(n), None, "the node is tombstoned");
        assert_eq!(plate.room_count(), 2, "no room added or lost");
        for (f, (a0, v0)) in rooms.iter().zip(areas_before.iter().zip(&verts_before)) {
            assert!((plate.face_area(*f) - a0).abs() < 1e-6, "area restored");
            assert_eq!(plate.face_outline(*f).len(), *v0, "vertex count restored");
        }
    }

    #[test]
    fn dissolve_corner_straightens_the_room() {
        // A 4×3 rectangle; dropping corner (0,0) leaves the triangle
        // (4,0)-(4,3)-(0,3) = 12 − 6 = 6 m².
        let segs = loop_segments(&rect(0.0, 0.0, 4.0, 3.0), 400);
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        let v00 = plate.find_vertex([0.0, 0.0]);
        let patches = plate.dissolve_vertex(v00).expect("dissolve a convex corner");
        assert_eq!(plate.room_count(), 1);
        assert_eq!(patches.len(), 1, "one incident room (the other side is exterior)");
        assert!((patches[0].area - 6.0).abs() < 1e-6, "area = 6 m²: {}", patches[0].area);
        assert!(patches[0].simple, "the triangle stays simple");
        assert_eq!(plate.face_outline(patches[0].face).len(), 3, "now a triangle");
    }

    #[test]
    fn dissolve_rejects_a_wall_junction() {
        // (4,0) is where the central wall meets the bottom wall: degree 3.
        let mut plate = two_room_plate();
        let junction = plate.find_vertex([4.0, 0.0]);
        assert_eq!(plate.dissolve_vertex(junction), Err(EditError::VertexNotDissolvable));
    }

    #[test]
    fn dissolve_rejects_triangle_collapse() {
        // A triangle room: dropping any corner welds two already-adjacent
        // neighbours into a parallel edge → a digon. Reject.
        let segs = loop_segments(&[[0.0, 0.0], [4.0, 0.0], [0.0, 3.0]], 500);
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        assert_eq!(plate.room_count(), 1, "triangle is one room");
        let corner = plate.find_vertex([0.0, 0.0]);
        assert_eq!(plate.dissolve_vertex(corner), Err(EditError::DegenerateCut));
    }

    #[test]
    fn dissolve_rejects_a_stale_handle() {
        let mut plate = two_room_plate();
        assert_eq!(plate.dissolve_vertex(VertexId(9999)), Err(EditError::StaleHandle));
    }

    #[test]
    fn add_face_creates_a_room_on_an_empty_plate() {
        let mut plate = SpacePlate::build(&[], BuildOptions::default());
        assert_eq!(plate.room_count(), 0, "no walls → no rooms");
        let patch = plate.add_face(&rect(0.0, 0.0, 5.0, 4.0), None).expect("draw a room");
        assert_eq!(plate.room_count(), 1, "the drawn room exists");
        assert!((patch.area - 20.0).abs() < 1e-6, "area = 20 m²: {}", patch.area);
        assert!(patch.simple);
        assert!((plate.face_area(patch.face) - 20.0).abs() < 1e-6, "queryable like any room");
    }

    #[test]
    fn add_face_normalises_clockwise_winding() {
        let mut plate = SpacePlate::build(&[], BuildOptions::default());
        // CW ring (reverse of a rect): area must still come out correct.
        let cw = vec![[0.0, 0.0], [0.0, 4.0], [5.0, 4.0], [5.0, 0.0]];
        let patch = plate.add_face(&cw, Some(7)).expect("draw a CW room");
        assert!((patch.area - 20.0).abs() < 1e-6, "winding normalised: {}", patch.area);
        assert!(polygon_area(&patch.outline) > 0.0, "interior face winds CCW");
    }

    #[test]
    fn add_face_into_an_existing_plate_keeps_the_old_rooms() {
        let mut plate = two_room_plate();
        let before: f64 = plate.rooms().map(|f| plate.face_area(f)).sum();
        plate.add_face(&rect(20.0, 20.0, 23.0, 22.0), None).expect("draw a third room"); // 3×2 = 6 m²
        assert_eq!(plate.room_count(), 3, "two original + one drawn");
        let total: f64 = plate.rooms().map(|f| plate.face_area(f)).sum();
        assert!((total - (before + 6.0)).abs() < 1e-6, "old rooms intact: {total} vs {}", before + 6.0);
    }

    #[test]
    fn add_face_rejects_bad_rings() {
        let mut plate = SpacePlate::build(&[], BuildOptions::default());
        // Too few points.
        assert_eq!(plate.add_face(&[[0.0, 0.0], [1.0, 0.0]], None), Err(EditError::InvalidPolygon));
        // Self-intersecting bow-tie.
        let bowtie = vec![[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0]];
        assert_eq!(plate.add_face(&bowtie, None), Err(EditError::InvalidPolygon));
        // Collinear (zero area).
        let line = vec![[0.0, 0.0], [2.0, 0.0], [4.0, 0.0]];
        assert_eq!(plate.add_face(&line, None), Err(EditError::InvalidPolygon));
        // Consecutive duplicate point (zero-length edge) — non-zero area, but a
        // degenerate edge that is_simple_polygon misses. Reachable via a
        // double-click that lands the final corner twice.
        let dup = vec![[0.0, 0.0], [0.0, 0.0], [4.0, 0.0], [4.0, 4.0]];
        assert_eq!(plate.add_face(&dup, None), Err(EditError::InvalidPolygon));
        // Repeated closing point (first == last) — the wrap-around case.
        let closed = vec![[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 0.0]];
        assert_eq!(plate.add_face(&closed, None), Err(EditError::InvalidPolygon));
    }

    // ───────────────── orphan removal + auto-cleanup ─────────────────

    /// rect(0,0,4,3) plus a spur wall poking out of the right wall's midpoint
    /// to (6, 1.5). The T-junction snap splits the right wall at (4,1.5), so
    /// the arrangement carries a degree-1 tip at (6,1.5) and a redundant
    /// collinear node at (4,1.5).
    fn spur_segs() -> Vec<InputSegment> {
        let mut s = loop_segments(&rect(0.0, 0.0, 4.0, 3.0), 100);
        s.push(InputSegment::new([4.0, 1.5], [6.0, 1.5], Some(200)));
        s
    }

    /// Build the spur plate WITHOUT the `build` auto-prune (via the raw
    /// `from_arrangement`) so the spur survives for the removal/prune tests.
    fn spur_plate_unpruned() -> SpacePlate {
        let arr = Arrangement::resolve(&spur_segs(), 0.1);
        SpacePlate::from_arrangement(arr, 0.5)
    }

    fn live_vertex_count(plate: &SpacePlate) -> usize {
        (0..plate.vertices.len()).filter(|&i| plate.vertices[i].alive).count()
    }

    #[test]
    fn spur_fixture_actually_has_a_spur() {
        let plate = spur_plate_unpruned();
        assert_eq!(plate.room_count(), 1, "the rectangle is still one room");
        let tip = plate.find_vertex([6.0, 1.5]);
        assert_eq!(plate.vertex_degree(tip), 1, "the spur end is a degree-1 tip");
        let junction = plate.find_vertex([4.0, 1.5]);
        assert_eq!(plate.vertex_degree(junction), 3, "the spur base is a T-junction");
    }

    /// Two spurs land on the interior of ONE spine at (3,0) and (7,0). Before the
    /// per-sweep-splits change (`break 'outer` -> `break`) this needed two passes
    /// (one split each); the change must still resolve BOTH T-junctions — the spine
    /// split into three, each base a degree-3 node. Guards the arrangement fixpoint.
    #[test]
    fn multiple_t_junctions_on_one_spine_all_resolve() {
        let segs = vec![
            InputSegment::new([0.0, 0.0], [10.0, 0.0], Some(1)),
            InputSegment::new([3.0, 0.0], [3.0, 2.0], Some(2)),
            InputSegment::new([7.0, 0.0], [7.0, 2.0], Some(3)),
        ];
        let plate = SpacePlate::from_arrangement(Arrangement::resolve(&segs, 0.1), 0.5);
        let j1 = plate.find_vertex([3.0, 0.0]);
        let j2 = plate.find_vertex([7.0, 0.0]);
        assert_eq!(plate.vertex_degree(j1), 3, "first T-junction not resolved");
        assert_eq!(plate.vertex_degree(j2), 3, "second T-junction not resolved");
    }

    #[test]
    fn remove_spur_edge_drops_the_tip_and_keeps_area() {
        let mut plate = spur_plate_unpruned();
        let area_before: f64 = plate.rooms().map(|f| plate.face_area(f)).sum();
        let tip = plate.find_vertex([6.0, 1.5]);
        let spur_he = plate.outgoing_half_edges(tip).next().expect("tip has an outgoing he");
        plate.remove_spur_edge(spur_he).expect("remove the spur");
        assert_eq!(plate.vertex_position(tip), None, "the tip is tombstoned");
        assert_eq!(plate.room_count(), 1, "no room gained or lost");
        let area_after: f64 = plate.rooms().map(|f| plate.face_area(f)).sum();
        assert!(
            (area_before - area_after).abs() < 1e-6,
            "spur removal is area-neutral: {area_before} vs {area_after}",
        );
    }

    #[test]
    fn remove_spur_edge_rejects_a_non_tip_and_a_stale_handle() {
        let mut plate = spur_plate_unpruned();
        // Any room boundary edge has both ends at degree ≥ 2 → not a spur.
        let room = plate.rooms().next().unwrap();
        let non_spur = plate.face_half_edges(room).next().expect("a room edge");
        assert_eq!(plate.remove_spur_edge(non_spur), Err(EditError::VertexNotDissolvable));
        assert_eq!(plate.remove_spur_edge(HalfEdgeId(99_999)), Err(EditError::StaleHandle));
    }

    #[test]
    fn prune_orphans_removes_the_spur_and_dissolves_the_exposed_node() {
        let mut plate = spur_plate_unpruned();
        let room = plate.rooms().next().unwrap();
        assert!(
            plate.face_outline(room).len() >= 5,
            "unpruned room boundary carries the T-junction node",
        );
        let removed = plate.prune_orphans();
        assert!(removed >= 2, "pruned the spur edge + the now-collinear node: {removed}");
        let room = plate.rooms().next().unwrap();
        assert_eq!(plate.face_outline(room).len(), 4, "back to a clean 4-corner rectangle");
        assert!((plate.face_area(room) - 12.0).abs() < 1e-6, "area unchanged: {}", plate.face_area(room));
        assert_eq!(live_vertex_count(&plate), 4, "only the four corners survive");
    }

    #[test]
    fn prune_orphans_is_idempotent_and_a_noop_on_clean_plates() {
        // Clean by construction (build auto-prunes) → nothing to do.
        let mut clean = two_room_plate();
        assert_eq!(clean.prune_orphans(), 0, "a clean two-room plate prunes nothing");
        assert_eq!(clean.room_count(), 2);
        let total: f64 = clean.rooms().map(|f| clean.face_area(f)).sum();
        assert!((total - 24.0).abs() < 1e-6, "areas intact: {total}");
        // A second prune right after a real one finds nothing.
        let mut messy = spur_plate_unpruned();
        messy.prune_orphans();
        assert_eq!(messy.prune_orphans(), 0, "prune is idempotent");
    }

    #[test]
    fn prune_keeps_genuine_corners() {
        let segs = loop_segments(&rect(0.0, 0.0, 4.0, 3.0), 100);
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        assert_eq!(plate.prune_orphans(), 0, "a clean rectangle has nothing to prune");
        assert_eq!(
            plate.face_outline(plate.rooms().next().unwrap()).len(),
            4,
            "all four real corners are kept (not mistaken for collinear)",
        );
    }

    #[test]
    fn build_auto_prunes_spur_walls() {
        let plate = SpacePlate::build(&spur_segs(), BuildOptions::default());
        assert_eq!(plate.room_count(), 1, "the spur doesn't create a phantom room");
        let room = plate.rooms().next().unwrap();
        assert_eq!(plate.face_outline(room).len(), 4, "derived room is a clean rectangle, no spur stub");
        assert!((plate.face_area(room) - 12.0).abs() < 1e-6, "area is the rectangle: {}", plate.face_area(room));
    }

    #[test]
    fn remove_edge_merges_two_real_rooms() {
        let mut plate = two_room_plate();
        let rooms: Vec<FaceId> = plate.rooms().collect();
        let shared = plate
            .face_half_edges(rooms[0])
            .find(|h| {
                plate
                    .neighbor_across(*h)
                    .map(|n| n != rooms[0] && !plate.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("shared edge");
        let patches = plate.remove_edge(shared).expect("remove the shared wall");
        assert_eq!(plate.room_count(), 1, "two rooms merged into one");
        let total: f64 = patches.iter().map(|p| p.area).sum();
        assert!((total - 24.0).abs() < 1e-6, "merged area = full box: {total}");
    }

    #[test]
    fn remove_edge_refuses_an_enclosing_wall() {
        let mut plate = two_room_plate();
        let rooms: Vec<FaceId> = plate.rooms().collect();
        let exterior_edge = plate
            .face_half_edges(rooms[0])
            .find(|h| {
                plate
                    .neighbor_across(*h)
                    .map(|n| plate.faces[n.0 as usize].is_outer)
                    .unwrap_or(false)
            })
            .expect("an outer wall");
        assert_eq!(plate.remove_edge(exterior_edge), Err(EditError::BordersExterior));
    }

    #[test]
    fn remove_edge_deletes_a_bridge_and_cleans_orphans() {
        let mut plate = spur_plate_unpruned();
        let tip = plate.find_vertex([6.0, 1.5]);
        let spur = plate.outgoing_half_edges(tip).next().expect("spur he");
        // Both of the spur's half-edges sit in the same (exterior) face → bridge.
        let t = plate.half_edges[spur.0 as usize].twin;
        assert_eq!(
            plate.half_edges[spur.0 as usize].face,
            plate.half_edges[t.0 as usize].face,
            "the spur is a bridge (same face both sides)",
        );
        let patches = plate.remove_edge(spur).expect("remove the bridge/spur wall");
        assert!(patches.is_empty(), "a bridge in the exterior bounds no room");
        assert_eq!(plate.room_count(), 1, "the rectangle room survives");
        let room = plate.rooms().next().unwrap();
        assert_eq!(plate.face_outline(room).len(), 4, "room cleaned back to a rectangle");
        assert!((plate.face_area(room) - 12.0).abs() < 1e-6, "area unchanged: {}", plate.face_area(room));
    }

    #[test]
    fn remove_edge_rejects_a_stale_handle() {
        let mut plate = two_room_plate();
        assert_eq!(plate.remove_edge(HalfEdgeId(99_999)), Err(EditError::StaleHandle));
    }

    // ───────────────── net-area (wall-thickness offset) ─────────────────

    /// A closed loop with a uniform wall half-thickness on every edge.
    fn thick_loop(corners: &[[f64; 2]], base: u32, half: f64) -> Vec<InputSegment> {
        loop_segments(corners, base).into_iter().map(|s| s.with_half_thickness(half)).collect()
    }

    fn thick_two_room_plate(half: f64) -> SpacePlate {
        let segs = vec![
            InputSegment::new([0.0, 0.0], [8.0, 0.0], Some(1)).with_half_thickness(half),
            InputSegment::new([8.0, 0.0], [8.0, 3.0], Some(2)).with_half_thickness(half),
            InputSegment::new([8.0, 3.0], [0.0, 3.0], Some(3)).with_half_thickness(half),
            InputSegment::new([0.0, 3.0], [0.0, 0.0], Some(4)).with_half_thickness(half),
            InputSegment::new([4.0, 0.0], [4.0, 3.0], Some(99)).with_half_thickness(half),
        ];
        SpacePlate::build(&segs, BuildOptions::default())
    }

    #[test]
    fn net_outline_insets_and_outsets_by_the_wall_half_thickness() {
        let plate = SpacePlate::build(&thick_loop(&rect(0.0, 0.0, 4.0, 3.0), 100, 0.25), BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        // Inner: 0.25 in on every side → 3.5 × 2.5 = 8.75 m².
        let inner = polygon_area(&plate.net_outline(room, true)).abs();
        assert!((inner - 8.75).abs() < 1e-6, "inset 0.25 all round = 8.75, got {inner}");
        // Outer: 0.25 out on every side → 4.5 × 3.5 = 15.75 m².
        let outer = polygon_area(&plate.net_outline(room, false)).abs();
        assert!((outer - 15.75).abs() < 1e-6, "outset 0.25 all round = 15.75, got {outer}");
    }

    #[test]
    fn net_outline_is_the_centreline_without_thickness() {
        // loop_segments leaves half_thickness at 0 → nothing to offset.
        let plate = SpacePlate::build(&loop_segments(&rect(0.0, 0.0, 4.0, 3.0), 100), BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        assert_eq!(plate.net_outline(room, true), plate.face_outline(room), "no thickness → unchanged");
        assert_eq!(plate.net_outline(room, false), plate.face_outline(room));
    }

    #[test]
    fn net_outline_pins_a_shared_wall_when_pushing_outward() {
        let plate = thick_two_room_plate(0.25);
        assert_eq!(plate.room_count(), 2);
        // The left room (centroid x < 4) shares the central wall at x = 4.
        let left = plate
            .rooms()
            .find(|f| {
                let o = plate.face_outline(*f);
                (o.iter().map(|p| p[0]).sum::<f64>() / o.len() as f64) < 4.0
            })
            .expect("a left room");
        let outer = plate.net_outline(left, false);
        let max_x = outer.iter().map(|p| p[0]).fold(f64::MIN, f64::max);
        let min_x = outer.iter().map(|p| p[0]).fold(f64::MAX, f64::min);
        assert!((max_x - 4.0).abs() < 1e-6, "shared wall (x=4) is pinned outward, got {max_x}");
        assert!((min_x + 0.25).abs() < 1e-6, "the exterior wall pushes out to -0.25, got {min_x}");
    }

    #[test]
    fn split_face_rejects_an_unknown_endpoint_in_either_order_14211() {
        let mut plate = SpacePlate::build(&loop_segments(&rect(0.0, 0.0, 4.0, 3.0), 1), BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        let corner = plate.find_vertex_near(0.0, 0.0, 1e-6).unwrap();
        let missing = VertexId(u32::MAX);
        let before = plate.room_patches();
        for (a, b) in [(corner, missing), (missing, corner)] {
            assert_eq!(plate.split_face(room, a, b, None), Err(EditError::VerticesNotOnFace));
            assert_eq!(plate.room_patches(), before);
        }
    }

    #[test]
    fn a_flush_edge_split_cannot_hide_a_doubly_inverted_inset_14211() {
        // The split projects onto the southwest inset corner. One edge
        // collapses there, while all remaining edges still run backwards.
        let mut plate = SpacePlate::build(&thick_loop(&rect(0.0, 0.0, 1.0, 1.0), 1, 0.75), BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        let a = plate.find_vertex_near(0.0, 0.0, 1e-6).unwrap();
        let b = plate.find_vertex_near(1.0, 0.0, 1e-6).unwrap();
        let bottom = edge_between(&plate, a, b);
        for split in [false, true] {
            if split {
                plate.split_edge(bottom, 0.75, 0.0).unwrap();
            }
            let centre = plate.face_outline(room);
            assert_eq!(plate.net_outline(room, true), centre);
            assert_eq!(plate.gap_boundary(room, -1.0), centre);
        }
    }

    #[test]
    fn a_nearly_flush_split_cannot_hide_an_inverted_inset_14211() {
        // The crossing test treats the tip of this backtrack as an endpoint
        // hit. Its window is a fraction of the edge, so scale the room too.
        for side in [1.0, 100.0] {
            for corner in [0.25, 0.75] {
                for delta in [1e-8, 4.9e-8, 5.1e-8] {
                    let walls = thick_loop(&rect(0., 0., side, side), 1, 0.75 * side);
                    let mut plate = SpacePlate::build(&walls, BuildOptions::default());
                    let room = plate.rooms().next().unwrap();
                    let a = plate.find_vertex_near(0., 0., 1e-6).unwrap();
                    let b = plate.find_vertex_near(side, 0., 1e-6).unwrap();
                    let bottom = edge_between(&plate, a, b);
                    let x = if corner < 0.5 { corner - delta } else { corner + delta };
                    plate.split_edge(bottom, x * side, 0.).unwrap();
                    let centre = plate.face_outline(room);
                    assert_eq!(plate.net_outline(room, true), centre, "side={side}, x={x}");
                    assert_eq!(plate.gap_boundary(room, -1.), centre, "side={side}, x={x}");
                }
            }
        }
    }

    #[test]
    fn net_outline_thickness_survives_an_edge_split() {
        let mut plate = SpacePlate::build(&thick_loop(&rect(0.0, 0.0, 4.0, 3.0), 100, 0.25), BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        // Split the bottom edge (y = 0) at its midpoint; both halves keep 0.25.
        let bottom = plate
            .face_half_edges(room)
            .find(|h| {
                let a = plate.vertices[plate.half_edges[h.0 as usize].origin.0 as usize].pos;
                let b = plate.vertices[plate.dest(*h).0 as usize].pos;
                a[1].abs() < 1e-9 && b[1].abs() < 1e-9
            })
            .expect("the bottom edge");
        plate.split_edge(bottom, 2.0, 0.0).expect("split");
        let inner = polygon_area(&plate.net_outline(room, true)).abs();
        assert!((inner - 8.75).abs() < 1e-6, "the split edge keeps its wall thickness: {inner}");
    }

    #[test]
    fn net_outline_uses_each_edges_own_thickness_not_a_neighbours() {
        // Every prior net_outline fixture uses a UNIFORM half_thickness on all four
        // edges, so a bug that reads the wrong edge's half_thickness (e.g. cycle[i]
        // vs cycle[(i+1)%n], an off-by-one into the neighbouring edge) is invisible:
        // the offset applied is the same number either way. Give each of the four
        // edges of a 4x3 room a DISTINCT thickness so only the correctly-indexed
        // half_thickness reproduces the expected area.
        //
        // loop_segments(&rect(0,0,4,3)) edges, in order: bottom (0,0)->(4,0),
        // right (4,0)->(4,3), top (4,3)->(0,3), left (0,3)->(0,0).
        let corners = rect(0.0, 0.0, 4.0, 3.0);
        let n = corners.len();
        let halves = [0.1_f64, 0.2, 0.3, 0.4]; // bottom, right, top, left
        let segs: Vec<InputSegment> = (0..n)
            .map(|i| {
                InputSegment::new(corners[i], corners[(i + 1) % n], Some(100 + i as u32))
                    .with_half_thickness(halves[i])
            })
            .collect();
        let plate = SpacePlate::build(&segs, BuildOptions::default());
        let room = plate.rooms().next().unwrap();

        // Axis-aligned rectangle, so each side's inset is exactly its own edge's
        // half-thickness: width shrinks by (left + right), height by (bottom + top).
        let expected_inner = (4.0 - halves[3] - halves[1]) * (3.0 - halves[0] - halves[2]);
        let ring = plate.net_outline(room, true);
        let inner = polygon_area(&ring).abs();
        assert!(
            (inner - expected_inner).abs() < 1e-6,
            "net inset with distinct per-edge thickness: expected {expected_inner}, got {inner}"
        );

        // Area alone cannot see an OPPOSITE-edge swap (bottom↔top, left↔right):
        // it only reads the sums (bottom + top) and (left + right), which such a
        // swap leaves unchanged for any thickness values. Pin each side's inset
        // POSITION as well — that is what distinguishes an edge from the one
        // across the room. Each bound is the corresponding edge's own half-
        // thickness by construction, so this reads as the property, not as magic
        // numbers.
        //
        // Measured, not assumed: sweeping the half_thickness lookup over all 256
        // index maps in {0,1,2,3}^4, the area check plus these four bounds leave
        // the identity map as the only survivor. Individually, though, only the
        // two `min` bounds ever fire first — with `{0.1, 0.2, 0.3, 0.4}` no pair
        // solves the equation that would let a mis-index keep the area AND both
        // `min` corners, so `max_x` / `max_y` are never reached. They are kept
        // because they state the same property for the far sides: drop the area
        // check and they become load-bearing.
        let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
        let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        for p in &ring {
            min_x = min_x.min(p[0]);
            min_y = min_y.min(p[1]);
            max_x = max_x.max(p[0]);
            max_y = max_y.max(p[1]);
        }
        assert!(
            (min_x - halves[3]).abs() < 1e-6,
            "left inset must use the LEFT edge's thickness: expected {}, got {min_x}",
            halves[3]
        );
        assert!(
            (min_y - halves[0]).abs() < 1e-6,
            "bottom inset must use the BOTTOM edge's thickness: expected {}, got {min_y}",
            halves[0]
        );
        assert!(
            (max_x - (4.0 - halves[1])).abs() < 1e-6,
            "right inset must use the RIGHT edge's thickness: expected {}, got {max_x}",
            4.0 - halves[1]
        );
        assert!(
            (max_y - (3.0 - halves[2])).abs() < 1e-6,
            "top inset must use the TOP edge's thickness: expected {}, got {max_y}",
            3.0 - halves[2]
        );

        // The OUTSET ring needs the same treatment, and independently: `net_outline`
        // reads `cycle[i]` a second time on this path (the shared-edge pin), so it
        // could be mis-indexed on its own. Area is invariant under the opposite-edge
        // swap here too — sweeping all 256 index maps, the area check alone leaves
        // nine passing: the identity plus eight mis-indexings, among them the
        // permutations (0,3,2,1), (2,1,0,3) and (2,3,0,1). Adding the four bounds
        // below cuts that to the identity alone. As on the inset side, though, only
        // the two `min` bounds ever fire first — the area check plus
        // `out_min_x`/`out_min_y` already leaves the identity as the only survivor,
        // so `out_max_x` / `out_max_y` are never reached. They are kept because they
        // state the same property for the far sides, and either pair suffices: area
        // plus the two `max` bounds also leaves only the identity, and with the area
        // check dropped the four bounds alone still do.
        let expected_outer = (4.0 + halves[3] + halves[1]) * (3.0 + halves[0] + halves[2]);
        let outer_ring = plate.net_outline(room, false);
        let outer = polygon_area(&outer_ring).abs();
        assert!(
            (outer - expected_outer).abs() < 1e-6,
            "net outset with distinct per-edge thickness: expected {expected_outer}, got {outer}"
        );

        let (mut out_min_x, mut out_min_y) = (f64::INFINITY, f64::INFINITY);
        let (mut out_max_x, mut out_max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        for p in &outer_ring {
            out_min_x = out_min_x.min(p[0]);
            out_min_y = out_min_y.min(p[1]);
            out_max_x = out_max_x.max(p[0]);
            out_max_y = out_max_y.max(p[1]);
        }
        assert!(
            (out_min_x + halves[3]).abs() < 1e-6,
            "left outset must use the LEFT edge's thickness: expected {}, got {out_min_x}",
            -halves[3]
        );
        assert!(
            (out_min_y + halves[0]).abs() < 1e-6,
            "bottom outset must use the BOTTOM edge's thickness: expected {}, got {out_min_y}",
            -halves[0]
        );
        assert!(
            (out_max_x - (4.0 + halves[1])).abs() < 1e-6,
            "right outset must use the RIGHT edge's thickness: expected {}, got {out_max_x}",
            4.0 + halves[1]
        );
        assert!(
            (out_max_y - (3.0 + halves[2])).abs() < 1e-6,
            "top outset must use the TOP edge's thickness: expected {}, got {out_max_y}",
            3.0 + halves[2]
        );
    }

    // Test-only helper.
    impl SpacePlate {
        fn find_vertex(&self, pt: [f64; 2]) -> VertexId {
            (0..self.vertices.len())
                .map(|i| VertexId(i as u32))
                .find(|v| {
                    let p = self.vertices[v.0 as usize].pos;
                    self.vertices[v.0 as usize].alive
                        && (p[0] - pt[0]).abs() < 1e-6
                        && (p[1] - pt[1]).abs() < 1e-6
                })
                .unwrap_or_else(|| panic!("no live vertex near {pt:?}"))
        }
    }

    /// A 4x3 room whose four edges carry DISTINCT half-thicknesses, in
    /// `loop_segments` order: bottom, right, top, left.
    ///
    /// `net_outline_uses_each_edges_own_thickness_not_a_neighbours` builds the
    /// same shape inline and is deliberately left alone here, to keep this diff
    /// to the function it is about. If either fixture's halves are ever
    /// retuned, retune both: each test's "only the identity index map survives"
    /// argument depends on those four values staying pairwise distinct.
    const ROOM_W: f64 = 4.0;
    const ROOM_H: f64 = 3.0;

    fn per_edge_thickness_room() -> (SpacePlate, FaceId, [f64; 4]) {
        let halves = [0.1_f64, 0.2, 0.3, 0.4];
        let segs: Vec<InputSegment> = loop_segments(&rect(0.0, 0.0, ROOM_W, ROOM_H), 100)
            .into_iter()
            .zip(halves)
            .map(|(s, half)| s.with_half_thickness(half))
            .collect();
        let plate = SpacePlate::build(&segs, BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        (plate, room, halves)
    }

    fn bbox(ring: &[[f64; 2]]) -> (f64, f64, f64, f64) {
        let [nx, ny, xx, xy] = crate::math::v2::bbox(ring.iter().copied());
        (nx, ny, xx, xy)
    }

    /// `gap_boundary` reads each edge's OWN `half_thickness` (mod.rs, the
    /// `cycle[i]` lookup). Nothing tested that indexing, because every prior
    /// fixture gives all four edges of a face the same thickness, and a lookup
    /// that reads the wrong edge then returns the identical number.
    ///
    /// It is uniform TEST PLANS that hid this, not an unreachable path. A gap
    /// room is bounded by edges from several different rectangles, so an
    /// exterior wall meeting an interior partition puts distinct halves on one
    /// cycle, and `build_from_wall_rects` calls `gap_boundary(f, 1.0)` on
    /// exactly that face to lift each room to its wall axis. Mis-indexing this
    /// read moves the axis lines and gross faces of any mixed-thickness plan.
    ///
    /// The magnitude of the read WAS covered — forcing `half = 0.0` fails two
    /// tests — which is why this looked tested. Mis-indexing it did not:
    /// `cycle[i]` to `cycle[0]` left the whole workspace green at 1981 passed.
    /// So the surviving mutation meant untested, not redundant. #3013
    ///
    /// Distinct per-edge thicknesses make only the correct index reproduce the
    /// result, and each assertion below is that edge's own half by
    /// construction, so it reads as the property rather than as magic numbers.
    #[test]
    fn gap_boundary_pushes_each_edge_out_by_its_own_thickness() {
        let (plate, room, halves) = per_edge_thickness_room();
        let [bottom, right, top, left] = halves;

        // 0, 1 and 2 are the three documented values of `factor`: the net gap,
        // the wall axis, and the gross outer face. Testing 1 and 2 here (0 is
        // the control below) covers the contract rather than sampling it, and
        // catches a factor applied nonlinearly, which a single factor cannot.
        for factor in [1.0_f64, 2.0] {
            let ring = plate.gap_boundary(room, factor);
            assert_eq!(ring.len(), 4, "an axis-aligned room stays a quad at factor {factor}");

            // Outward on every side, so the offset rectangle is (4 + left + right)
            // wide and (3 + bottom + top) tall.
            // Not redundant with the bounds below: a diamond inscribed in the
            // same bounding box satisfies all four of them, so area is what
            // pins the ring to the full rectangle.
            let expected_area =
                (ROOM_W + factor * (left + right)) * (ROOM_H + factor * (bottom + top));
            let area = polygon_area(&ring).abs();
            assert!(
                (area - expected_area).abs() < 1e-9,
                "factor {factor}: expected outward area {expected_area}, got {area}"
            );

            // Area alone cannot see an OPPOSITE-edge swap: it reads only the sums
            // (left + right) and (bottom + top), which such a swap leaves
            // unchanged for any values. Pin each side's POSITION too — that is
            // what tells an edge apart from the one across the room. Same
            // reasoning as `net_outline_uses_each_edges_own_thickness_not_a_neighbours`,
            // where asserting area alone could not have caught the bug.
            //
            // These four bounds are exhaustive over mis-indexing, not a sample:
            // on an axis-aligned quad each bound is set by exactly one edge, so
            // with four DISTINCT halves the identity map is the only index map
            // that satisfies all four. That argument covers all 256 maps,
            // collapses included. Separately confirmed by running the four
            // uniform shift/collapse mutations of `cycle[i]` — to one edge, to
            // either neighbour, and to the opposite edge — each of which fails
            // this test and all of which passed before it.
            let (min_x, min_y, max_x, max_y) = bbox(&ring);
            for (got, want, side) in [
                (min_x, -factor * left, "left"),
                (max_x, ROOM_W + factor * right, "right"),
                (min_y, -factor * bottom, "bottom"),
                (max_y, ROOM_H + factor * top, "top"),
            ] {
                assert!(
                    (got - want).abs() < 1e-9,
                    "factor {factor}: the {side} edge must sit at {want}, got {got}"
                );
            }
        }

        // Control. `factor = 0` is the net gap itself, so the ring must be the
        // untouched centreline: if this drifted, every assertion above would be
        // measuring an offset that was never applied.
        let (min_x, min_y, max_x, max_y) = bbox(&plate.gap_boundary(room, 0.0));
        assert!(
            min_x.abs() < 1e-9 && min_y.abs() < 1e-9
                && (max_x - ROOM_W).abs() < 1e-9 && (max_y - ROOM_H).abs() < 1e-9,
            "factor 0 must return the centreline {ROOM_W}x{ROOM_H}, got [{min_x},{min_y}]..[{max_x},{max_y}]"
        );
    }

    /// Reachability, run rather than argued. The unit test above pins
    /// `gap_boundary`'s per-edge read directly; this proves the production
    /// caller reaches it with edges that actually differ.
    ///
    /// `build_from_wall_rects` derives ONE half per RECTANGLE, which is what
    /// makes the read look unreachable at a glance. But a gap room is bounded
    /// by edges from SEVERAL rectangles, so four walls of different thickness
    /// put four distinct halves on one cycle — measured here as
    /// `[0.25, 0.1, 0.15, 0.2]` — and stage 2 lifts the room to its wall axis
    /// through `gap_boundary(f, 1.0)`. Mis-indexing that read shuffles the axis
    /// lines of any mixed-thickness plan, which is ordinary input: an exterior
    /// wall meeting an interior partition.
    #[test]
    fn build_from_wall_rects_lifts_each_wall_by_its_own_half_thickness() {
        // Interior room (0,0)-(10,6) enclosed by four walls, each a different
        // thickness, so every edge of the room's cycle carries a distinct half.
        let rects: Vec<[[f64; 2]; 4]> = vec![
            [[-0.5, -0.2], [10.3, -0.2], [10.3, 0.0], [-0.5, 0.0]], // bottom, 0.2 thick
            [[-0.5, 6.0], [10.3, 6.0], [10.3, 6.4], [-0.5, 6.4]],   // top,    0.4
            [[-0.5, 0.0], [0.0, 0.0], [0.0, 6.0], [-0.5, 6.0]],     // left,   0.5
            [[10.0, 0.0], [10.3, 0.0], [10.3, 6.0], [10.0, 6.0]],   // right,  0.3
        ];
        let plate = SpacePlate::build_from_wall_rects(&rects, BuildOptions::default());
        let rooms: Vec<FaceId> = plate.rooms().collect();
        assert_eq!(rooms.len(), 1, "the four walls enclose exactly one room");

        // Control: the cycle really does carry four DIFFERENT halves. Without
        // this, a build that collapsed them to one value would leave every
        // assertion below true for the wrong reason — which is precisely how
        // this read went untested in the first place.
        let mut halves: Vec<f64> = plate
            .face_half_edges(rooms[0])
            .map(|h| plate.half_edges[h.0 as usize].half_thickness)
            .collect();
        halves.sort_by(|a, b| a.partial_cmp(b).unwrap());
        // `zip` truncates, so without this a three-edge cycle would satisfy the
        // loop below while the message still claimed four were checked.
        assert_eq!(halves.len(), 4, "the room cycle must be four edges, got {halves:?}");
        for (got, want) in halves.iter().zip([0.1, 0.15, 0.2, 0.25]) {
            assert!(
                (got - want).abs() < 1e-9,
                "expected the four wall halves on one cycle, got {halves:?}"
            );
        }

        // Stage 2 already ran `gap_boundary(f, 1.0)`, so the room outline sits on
        // each wall's own axis: the interior expanded by that wall's half, and
        // by no other wall's.
        let (min_x, min_y, max_x, max_y) = bbox(&plate.face_outline(rooms[0]));
        for (got, want, side) in [
            (min_x, -0.25, "left (0.5 thick)"),
            (min_y, -0.1, "bottom (0.2 thick)"),
            (max_x, 10.15, "right (0.3 thick)"),
            (max_y, 6.2, "top (0.4 thick)"),
        ] {
            assert!(
                (got - want).abs() < 1e-9,
                "the {side} wall axis must sit at {want}, got {got}"
            );
        }
    }

    // ─── Concave faces and free wall ends ───

    /// Wall rectangles (0.2 thick) enclosing an L-shaped corridor: a 40 m long
    /// arm with a short stub at its left end.
    fn l_corridor_rects() -> Vec<[[f64; 2]; 4]> {
        vec![
            [[-0.2, -0.2], [40.2, -0.2], [40.2, 0.0], [-0.2, 0.0]], // below the long arm
            [[40.0, -0.2], [40.2, -0.2], [40.2, 1.2], [40.0, 1.2]], // the far end cap
            [[1.0, 1.0], [40.2, 1.0], [40.2, 1.2], [1.0, 1.2]],     // over the long arm
            [[1.0, 1.0], [1.2, 1.0], [1.2, 2.6], [1.0, 2.6]],       // beside the short arm
            [[-0.2, 2.4], [1.2, 2.4], [1.2, 2.6], [-0.2, 2.6]],     // over the short arm
            [[-0.2, -0.2], [0.0, -0.2], [0.0, 2.6], [-0.2, 2.6]],   // the outer end
        ]
    }

    /// A 10×6 room with a 0.2 thick stub wall rising off the bottom wall to
    /// y = 3 and stopping there, free, in the middle of the room.
    fn free_end_rects() -> Vec<[[f64; 2]; 4]> {
        vec![
            [[-0.2, -0.2], [10.2, -0.2], [10.2, 0.0], [-0.2, 0.0]],
            [[-0.2, 6.0], [10.2, 6.0], [10.2, 6.2], [-0.2, 6.2]],
            [[-0.2, -0.2], [0.0, -0.2], [0.0, 6.2], [-0.2, 6.2]],
            [[10.0, -0.2], [10.2, -0.2], [10.2, 6.2], [10.0, 6.2]],
            [[4.9, 0.0], [5.1, 0.0], [5.1, 3.0], [4.9, 3.0]],
        ]
    }

    /// The average of a ring's corners is not a point of the ring. Both fixtures
    /// below are built so that it lands in a WALL, which is what made the room
    /// vanish: the gap test read the wall's answer instead of the room's.
    fn corner_average(pts: &[[f64; 2]]) -> [f64; 2] {
        let n = pts.len() as f64;
        let (mut x, mut y) = (0.0, 0.0);
        for p in pts {
            x += p[0];
            y += p[1];
        }
        [x / n, y / n]
    }

    #[test]
    fn representative_point_leaves_the_notch_of_a_concave_ring() {
        // A U: the centroid sits in the gap between the prongs, outside the ring.
        let u = [
            [0.0, 0.0], [6.0, 0.0], [6.0, 6.0], [4.0, 6.0],
            [4.0, 2.0], [2.0, 2.0], [2.0, 6.0], [0.0, 6.0],
        ];
        let p = representative_point(&u).expect("a ring with area has an interior point");
        assert!(point_in_polygon(p, &u), "representative point {p:?} is outside the ring");
    }

    #[test]
    fn an_l_shaped_corridor_is_detected_though_its_corner_average_lies_in_a_wall() {
        let rects = l_corridor_rects();
        let plate = SpacePlate::build_from_wall_rects(&rects, BuildOptions::default());
        assert_eq!(plate.room_count(), 1, "the L-shaped corridor is one room");
        let room = plate.rooms().next().unwrap();
        // Guard the guard: if the fixture ever stops putting the corner average
        // inside a wall, this test still passes but no longer bites, and the
        // regression it exists for could come back unnoticed.
        let avg = corner_average(&plate.face_outline(room));
        assert!(
            rects.iter().any(|r| point_in_polygon(avg, r)),
            "fixture no longer exercises the defect: corner average {avg:?} is in no wall",
        );
    }

    #[test]
    fn a_room_keeps_its_identity_when_a_stub_wall_stands_inside_it() {
        let rects = free_end_rects();
        let plate = SpacePlate::build_from_wall_rects(&rects, BuildOptions::default());
        assert_eq!(plate.room_count(), 1, "a stub wall divides nothing — the room is still one room");
        let room = plate.rooms().next().unwrap();
        let avg = corner_average(&plate.face_outline(room));
        assert!(
            rects.iter().any(|r| point_in_polygon(avg, r)),
            "fixture no longer exercises the defect: corner average {avg:?} is in no wall",
        );
    }

    #[test]
    fn a_free_wall_end_is_capped_square_rather_than_sliced_across() {
        let plate = SpacePlate::build_from_wall_rects(&free_end_rects(), BuildOptions::default());
        let room = plate.rooms().next().unwrap();
        let net = plate.net_outline(room, true);
        assert!(is_simple_polygon(&net), "net outline crosses itself: {net:?}");
        // 10×6 room less the 0.2×3 stub standing in it. The old outline ran
        // diagonally from one flank's base to the other's tip and measured
        // 59.71 — too much room, and through a wall.
        let area = polygon_area(&net).abs();
        assert!((area - 59.4).abs() < 1e-6, "net area {area}, want 59.4");
        // Both flanks must reach the wall's REAL end at y = 3.0 (the axis stops
        // half a thickness short of it, so the cap is what squares the end off).
        for want in [[4.9, 3.0], [5.1, 3.0]] {
            assert!(
                net.iter().any(|p| (p[0] - want[0]).abs() < 1e-9 && (p[1] - want[1]).abs() < 1e-9),
                "cap corner {want:?} missing from {net:?}",
            );
        }
    }

    // ───────────── removal edits: termination and cycle re-homing ─────────────

    /// Every live half-edge must be reachable from the anchor of the face it is
    /// tagged with. A face whose boundary has silently become two cycles fails
    /// this for the cycle the anchor does not sit on.
    fn assert_face_walks_cover_every_half_edge(plate: &SpacePlate) {
        for (i, he) in plate.half_edges.iter().enumerate() {
            if !he.alive {
                continue;
            }
            let h = HalfEdgeId(i as u32);
            assert!(
                plate.face_half_edges(he.face).any(|x| x == h),
                "half-edge {i} is tagged face {:?} but that face's walk never reaches it",
                he.face,
            );
        }
    }

    /// The outgoing half-edge of `from` whose destination is `to`.
    fn edge_between(plate: &SpacePlate, from: VertexId, to: VertexId) -> HalfEdgeId {
        plate.outgoing_half_edges(from).find(|&h| plate.dest(h) == to).expect("edge between the two vertices")
    }

    /// Run an edit that used to spin forever on a worker thread, so a
    /// regression reads as a named failure within `TERMINATION_TIMEOUT`
    /// instead of a suite that never finishes. The worker sends the plate
    /// back on its last line, so `Disconnected` means it panicked (#2945).
    const TERMINATION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

    fn edit_or_diagnose<T: Send + 'static>(
        what: &str,
        edit: impl FnOnce() -> T + Send + 'static,
    ) -> T {
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            let _ = tx.send(edit());
        });
        let value = crate::test_support::recv_or_diagnose(
            &rx,
            TERMINATION_TIMEOUT,
            &format!("{what} did not terminate within {TERMINATION_TIMEOUT:?}"),
            &format!("{what}'s worker PANICKED (not a hang); its panic is printed above"),
        );
        let _ = handle.join();
        value
    }

    /// Split the shared partition of `two_room_plate` into P-M-N-Q, merge the
    /// rooms across P-M (which leaves M a degree-1 tip and N-Q a bridge inside
    /// the merged room), then remove the non-tip bridge N-Q.
    ///
    /// Without the fix this spun forever: the bridge splice left M-N as a
    /// 2-cycle still tagged with the room, `remove_spur_edge` refused it
    /// because a lone stick "cannot bound a room", and Phase A of
    /// `prune_orphans` had no exit other than "no degree-1 vertices left".
    /// Both removals auto-prune, so the whole edit sequence runs under
    /// `edit_or_diagnose`, whose timeout is the assertion.
    /// Regression test (#4640).
    #[test]
    fn remove_edge_on_a_non_tip_bridge_after_a_merge_terminates_and_cleans_up() {
        let (plate, m, n, patches) = edit_or_diagnose("split, merge across P-M, remove N-Q", || {
            let mut plate = two_room_plate();
            let p = plate.find_vertex([4.0, 0.0]);
            let q = plate.find_vertex([4.0, 3.0]);
            let m = plate.split_edge(edge_between(&plate, p, q), 4.0, 1.0).expect("split at M");
            let n = plate.split_edge(edge_between(&plate, m, q), 4.0, 2.0).expect("split at N");
            plate.remove_edge(edge_between(&plate, p, m)).expect("merge the rooms across P-M");
            assert_eq!(plate.room_count(), 1, "P-M separated two rooms, so removing it merges them");
            assert_eq!(plate.vertex_degree(m), 1, "M is left dangling by the merge");
            let patches = plate.remove_edge(edge_between(&plate, n, q)).expect("remove the bridge N-Q");
            (plate, m, n, patches)
        });
        assert_eq!(plate.room_count(), 1, "the merged room survives");
        assert_eq!(patches.len(), 1);
        assert!((patches[0].area - 24.0).abs() < 1e-6, "full box: {}", patches[0].area);
        let room = plate.rooms().next().unwrap();
        assert_eq!(plate.face_outline(room).len(), 4, "stick pruned, P and Q dissolved as collinear");
        assert_eq!(plate.vertex_position(m), None, "M tombstoned");
        assert_eq!(plate.vertex_position(n), None, "N tombstoned");
        assert_eq!(live_vertex_count(&plate), 4, "only the four box corners remain");
        assert_face_walks_cover_every_half_edge(&plate);
    }

    /// Phase A's own exit guard, pinned directly: a degree-1 tip that
    /// `remove_spur_edge` refuses (here: its twin is mis-tagged with another
    /// face, so the peninsula check fails) must not spin the sweep forever.
    /// The lone-stick change above means the edit path no longer produces such
    /// a tip, so this corrupts one tag by hand to reach the guard. Without the
    /// guard the sweep spins, so it runs under `edit_or_diagnose`.
    /// Regression test (#4640).
    #[test]
    fn prune_orphans_terminates_when_a_tip_refuses_removal() {
        let mut plate = spur_plate_unpruned();
        let tip = plate.find_vertex([6.0, 1.5]);
        let s = plate.outgoing_half_edges(tip).next().expect("spur half-edge");
        let t = plate.half_edges[s.0 as usize].twin;
        let other_face = (0..plate.faces.len())
            .map(|i| FaceId(i as u32))
            .find(|&f| f != plate.half_edges[s.0 as usize].face)
            .expect("a second face");
        plate.half_edges[t.0 as usize].face = other_face;
        assert_eq!(plate.remove_spur_edge(s), Err(EditError::StaleHandle), "the tip is refused");
        let (plate, removed) = edit_or_diagnose("prune_orphans", move || {
            let removed = plate.prune_orphans();
            (plate, removed)
        });
        assert_eq!(plate.vertex_degree(tip), 1, "the refused tip is still there");
        assert_eq!(removed, 0, "nothing else to prune: {removed}");
    }

    /// A bridge that is NOT a spur tip: a 2x2 column loop inside an 8x6 room,
    /// tied to the right wall by one wall. Removing the tie splits the room's
    /// boundary into the outer rectangle and the column's outside; the second
    /// cycle must get its own (outer) face rather than staying tagged with the
    /// room, where no walk from the room's anchor could reach it.
    /// Regression test (#4640).
    #[test]
    fn remove_edge_on_a_bridge_to_an_island_gives_the_island_cycle_its_own_face() {
        let mut segs = loop_segments(&rect(0.0, 0.0, 8.0, 6.0), 100);
        segs.extend(loop_segments(&rect(3.0, 2.0, 5.0, 4.0), 200));
        segs.push(InputSegment::new([5.0, 3.0], [8.0, 3.0], Some(300)));
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        assert_eq!(plate.room_count(), 2, "the big room and the column interior");
        let big = plate.rooms().max_by(|a, b| plate.face_area(*a).total_cmp(&plate.face_area(*b))).unwrap();
        assert!((plate.face_area(big) - 44.0).abs() < 1e-6, "48 minus the 4 m² column: {}", plate.face_area(big));
        let column = plate.rooms().find(|&f| f != big).unwrap();
        let tie = edge_between(&plate, plate.find_vertex([5.0, 3.0]), plate.find_vertex([8.0, 3.0]));
        assert_eq!(plate.neighbor_across(tie), Some(plate.half_edges[tie.0 as usize].face), "the tie is a bridge");

        let patches = plate.remove_edge(tie).expect("remove the tie");
        assert_eq!(patches.len(), 1);
        assert_eq!(patches[0].face, big, "the room keeps its id");
        assert!((patches[0].area - 48.0).abs() < 1e-6, "the room is the whole box now: {}", patches[0].area);
        assert_eq!(plate.face_outline(big).len(), 4, "the tie's ends were dissolved as collinear");
        assert_eq!(plate.room_count(), 2, "the column interior is still a room");
        assert!((plate.face_area(column) - 4.0).abs() < 1e-6);
        for h in plate.face_half_edges(column) {
            let outside = plate.neighbor_across(h).expect("live");
            assert_ne!(outside, big, "the column's outside is no longer tagged with the room");
            assert!(plate.faces[outside.0 as usize].is_outer, "a cut-off CW cycle is an outer face");
        }
        assert_face_walks_cover_every_half_edge(&plate);
    }

    /// A 200 mm wall continuing in line as a 150 mm one: the node between them
    /// is where the thickness changes, so neither the build-time collinear
    /// sweep nor a user dissolve may weld the two into one edge (the welded
    /// edge carries ONE `half_thickness` for both twins).
    /// Regression test (#4640).
    #[test]
    fn dissolve_refuses_a_collinear_node_where_the_wall_thickness_changes() {
        let segs = vec![
            InputSegment::new([0.0, 0.0], [4.0, 0.0], Some(1)).with_half_thickness(0.100),
            InputSegment::new([4.0, 0.0], [8.0, 0.0], Some(2)).with_half_thickness(0.075),
            InputSegment::new([8.0, 0.0], [8.0, 3.0], Some(3)).with_half_thickness(0.100),
            InputSegment::new([8.0, 3.0], [0.0, 3.0], Some(4)).with_half_thickness(0.100),
            InputSegment::new([0.0, 3.0], [0.0, 0.0], Some(5)).with_half_thickness(0.100),
        ];
        let mut plate = SpacePlate::build(&segs, BuildOptions::default());
        assert_eq!(plate.room_count(), 1);
        let room = plate.rooms().next().unwrap();
        assert_eq!(plate.face_outline(room).len(), 5, "build keeps the thickness-change node");
        let node = plate.find_vertex([4.0, 0.0]);
        assert_eq!(plate.vertex_degree(node), 2);
        assert_eq!(plate.dissolve_vertex(node), Err(EditError::VertexNotDissolvable));
        // The net inset still reads each run's own thickness: the bottom edge
        // sits at y = 0.100 under the thick run and y = 0.075 under the thin one.
        let net = plate.net_outline(room, true);
        let y_at = |x: f64| {
            net.iter().filter(|p| (p[0] - x).abs() < 1.5).map(|p| p[1]).fold(f64::INFINITY, f64::min)
        };
        assert!((y_at(0.5) - 0.100).abs() < 1e-9, "thick run inset: {}", y_at(0.5));
        assert!((y_at(7.5) - 0.075).abs() < 1e-9, "thin run inset: {}", y_at(7.5));
        // The same node with EQUAL thickness on both sides dissolves as before.
        let uniform: Vec<InputSegment> = segs.iter().map(|s| s.with_half_thickness(0.1)).collect();
        let plate = SpacePlate::build(&uniform, BuildOptions::default());
        assert_eq!(plate.face_outline(plate.rooms().next().unwrap()).len(), 4, "uniform run is dissolved at build");
    }

    /// `gap_boundary`'s fallback is the un-offset net ring, which has exactly
    /// as many points as the face cycle, so the axis lift in
    /// `build_from_wall_rects` could not tell a failed offset from a real one
    /// and consumed the net ring as the wall axis. A 1 m² gap walled by 6 m
    /// thick rectangles trips the runaway guard (7x7 = 49 > 4·1 + 25); it must
    /// be skipped, leaving only the ordinary room that lifted cleanly.
    /// Regression test (#4640).
    #[test]
    fn axis_lift_skips_a_gap_whose_offset_failed_instead_of_lifting_the_net_ring() {
        let dx = 30.0;
        let mut rects: Vec<[[f64; 2]; 4]> = vec![
            [[dx - 0.1, -0.1], [dx + 4.1, -0.1], [dx + 4.1, 0.1], [dx - 0.1, 0.1]],
            [[dx - 0.1, 2.9], [dx + 4.1, 2.9], [dx + 4.1, 3.1], [dx - 0.1, 3.1]],
            [[dx - 0.1, -0.1], [dx + 0.1, -0.1], [dx + 0.1, 3.1], [dx - 0.1, 3.1]],
            [[dx + 3.9, -0.1], [dx + 4.1, -0.1], [dx + 4.1, 3.1], [dx + 3.9, 3.1]],
        ];
        // A 1x1 gap at [0,1]x[0,1] boxed by four 6 m thick walls.
        let thick: [[[f64; 2]; 4]; 4] = [
            [[-6.0, -6.0], [7.0, -6.0], [7.0, 0.0], [-6.0, 0.0]],
            [[-6.0, 1.0], [7.0, 1.0], [7.0, 7.0], [-6.0, 7.0]],
            [[-6.0, -6.0], [0.0, -6.0], [0.0, 7.0], [-6.0, 7.0]],
            [[1.0, -6.0], [7.0, -6.0], [7.0, 7.0], [1.0, 7.0]],
        ];
        rects.extend(thick);
        // Stage 1 does see the small gap as a room; its offset is what fails.
        let mut thick_edges = Vec::new();
        for (wi, r) in thick.iter().enumerate() {
            for i in 0..4 {
                thick_edges.push(InputSegment::new(r[i], r[(i + 1) % 4], Some(wi as u32)).with_half_thickness(3.0));
            }
        }
        let gap_only = SpacePlate::from_arrangement(Arrangement::resolve(&thick_edges, 0.1), 0.5);
        let small = (0..gap_only.faces.len())
            .map(|i| FaceId(i as u32))
            .find(|&f| !gap_only.faces[f.0 as usize].is_outer && (gap_only.face_area(f) - 1.0).abs() < 1e-6)
            .expect("the 1 m² gap face exists");
        assert_eq!(gap_only.try_gap_boundary(small, 1.0), None, "the runaway guard fires for this gap");

        let plate = SpacePlate::build_from_wall_rects(&rects, BuildOptions::default());
        let areas: Vec<f64> = plate.rooms().map(|f| plate.face_area(f)).collect();
        assert_eq!(areas.len(), 1, "only the ordinary room lifts; got areas {areas:?}");
        assert!((areas[0] - 12.0).abs() < 1e-6, "the ordinary room's axis outline: {}", areas[0]);
    }

    /// The bbox reject in `snap_corners` pads by 2·tol, not tol: the corner
    /// `p` may be a full `tol` from the end AND a full `tol` from the other
    /// wall's extent, in different directions. Here `e = (1,0)` is 0.15 from
    /// the slanted wall's bbox with tol 0.1, and must still snap to (1.09, 0).
    /// Regression test (#4640).
    #[test]
    fn corner_snap_reaches_a_corner_two_tolerances_from_the_other_walls_extent() {
        let mut segs = vec![
            InputSegment::new([0.0, 0.0], [1.0, 0.0], None),
            InputSegment::new([1.15, 0.06], [2.15, 1.06], None), // line y = x - 1.09
        ];
        super::arrangement::snap_corners(&mut segs, 0.1);
        let e = segs[0].b;
        assert!((e[0] - 1.09).abs() < 1e-9 && e[1].abs() < 1e-9, "end must snap to (1.09, 0): {e:?}");
    }

    /// #13373. After one T split and one crossing, each piece must still
    /// belong to the original wall and have the right face offset.
    #[test]
    fn split_wall_keeps_its_source_and_thickness_through_a_crossing_13373() {
        let walls = [
            InputSegment::new([0., 0.], [9., 0.], Some(10)).with_half_thickness(0.15),
            InputSegment::new([2., 0.03125], [2., 2.03125], Some(20)).with_half_thickness(0.05),
            InputSegment::new([6., -2.], [6., 3.], Some(30)).with_half_thickness(0.08),
        ];
        let arr = Arrangement::resolve(&walls, 0.1);
        let mut spine = Vec::new();
        for edge in &arr.edges {
            let wall = walls.iter().find(|w| w.source_element == edge.source).unwrap();
            assert_eq!(edge.half_thickness, wall.half_thickness);
            let (a, b) = (arr.vertices[edge.a], arr.vertices[edge.b]);
            if edge.source == Some(10) {
                assert_eq!([a[1], b[1]], [0., 0.]);
                spine.push([a[0], b[0]]);
            } else {
                assert_eq!([a[0], b[0]], [wall.a[0], wall.b[0]]);
            }
        }
        assert_eq!(arr.edges.len(), 6);
        spine.sort_by(|a, b| a[0].total_cmp(&b[0]));
        assert_eq!(spine, [[0., 2.], [2., 6.], [6., 9.]]);
    }
