// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::polygonal::PolygonalFaceSetProcessor;

mod winding;

impl PolygonalFaceSetProcessor {
    /// Triangulate one IFC polygon, mapping its one-based corners to the
    /// original position buffer and keeping the outer ring's winding.
    ///
    /// A face with a corner that does not resolve to a position (`0`, past the
    /// end of the point list) is dropped whole and counted under `face_type`
    /// (D3); so is a holed face whose triangulation fails.
    pub(super) fn triangulate_polygon(
        face_type: &ifc_lite_core::IfcType,
        outer_indices: &[u32],
        inner_indices: &[Vec<u32>],
        positions: &[f32],
        output: &mut Vec<u32>,
    ) {
        if outer_indices.len() < 3 {
            return;
        }

        let points = winding::Positions(positions);
        // A dangling corner drops the whole face (a fan would include bad
        // vertices); it used to vanish silently, now it is counted (D3).
        if outer_indices
            .iter()
            .chain(inner_indices.iter().flatten())
            .any(|&i| points.get(i).is_none())
        {
            super::super::advanced_face::note_face_refused(face_type);
            return;
        }

        // A hole-free triangle is already triangulated in its authored order;
        // every corner was validated above.
        if inner_indices.is_empty() && outer_indices.len() == 3 {
            output.extend_from_slice(&[
                outer_indices[0] - 1,
                outer_indices[1] - 1,
                outer_indices[2] - 1,
            ]);
            return;
        }

        let Some(normal) = points.outer_normal(outer_indices) else { return };
        let mut push_oriented_triangle = |a, b, c| {
            points.emit([a, b, c], normal, output);
        };

        // Everything past a triangle goes through the ONE planar-face home
        // (`triangulation::quad_split_3d` / `triangulate_planar_face`, shared with
        // faceted breps, surface models and planar advanced faces), so the
        // concave-quad and hole-failure rules cannot drift from it again (#7795).
        // Widen positions for triangulation only after computing the outer normal.
        let widen = |idx: u32| -> Option<nalgebra::Point3<f64>> {
            points.get(idx).map(|p| nalgebra::Point3::new(p.0 as f64, p.1 as f64, p.2 as f64))
        };
        let valid_holes: Vec<&[u32]> = inner_indices
            .iter()
            .filter(|loop_indices| loop_indices.len() >= 3)
            .map(|loop_indices| loop_indices.as_slice())
            .collect();

        let mut flattened_indices: Vec<u32> = Vec::with_capacity(
            outer_indices.len() + valid_holes.iter().map(|h| h.len()).sum::<usize>(),
        );
        let mut outer_points = Vec::with_capacity(outer_indices.len());
        for &idx in outer_indices {
            let Some(p) = widen(idx) else { return };
            flattened_indices.push(idx);
            outer_points.push(p);
        }
        let mut hole_points: Vec<Vec<nalgebra::Point3<f64>>> = Vec::with_capacity(valid_holes.len());
        for hole in &valid_holes {
            let mut ring = Vec::with_capacity(hole.len());
            for &idx in *hole {
                let Some(p) = widen(idx) else { return };
                flattened_indices.push(idx);
                ring.push(p);
            }
            hole_points.push(ring);
        }

        // A hole-free quad takes the diagonal that lies INSIDE the ring; the
        // fixed `0-2` fan covered the convex hull twice for a reflex vertex
        // 1 or 3 (#7795, GEOM-3 / PROC-S10).
        if hole_points.is_empty() && outer_points.len() == 4 {
            for tri in crate::triangulation::quad_split_3d(&outer_points).chunks_exact(3) {
                push_oriented_triangle(
                    flattened_indices[tri[0] as usize],
                    flattened_indices[tri[1] as usize],
                    flattened_indices[tri[2] as usize],
                );
            }
            return;
        }

        match crate::triangulation::triangulate_planar_face(&outer_points, &hole_points) {
            Ok(tri_indices) => {
                for tri in tri_indices.chunks_exact(3) {
                    let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| flattened_indices.get(i as usize));
                    if let (Some(&a), Some(&b), Some(&c)) = (a, b, c) {
                        push_oriented_triangle(a, b, c);
                    }
                }
            }
            // `triangulate_planar_face` only fails with holes (D3): the face is
            // refused and counted. It used to fan the outer loop, rendering the
            // face filled over its authored openings (#7795, PROC-S5).
            Err(_) => {
                super::super::advanced_face::note_face_refused(face_type);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A huge 1-based index (idx > ~1.43e9) makes the old `(idx - 1) * 3` u32
    /// multiply overflow and panic in debug builds. The checked multiply must
    /// instead drop the vertex, leaving the polygon untriangulated.
    #[test]
    fn triangulate_polygon_drops_overflowing_index_without_panic() {
        let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let outer = [u32::MAX, u32::MAX, u32::MAX];
        let mut output: Vec<u32> = Vec::new();
        PolygonalFaceSetProcessor::triangulate_polygon(&ifc_lite_core::IfcType::IfcIndexedPolygonalFace, &outer, &[], &positions, &mut output);
        assert!(
            output.is_empty(),
            "polygon with unresolvable (overflowing) indices must be dropped"
        );
    }

    /// Indices straddling the u32 multiply-overflow threshold (idx - 1 >
    /// u32::MAX / 3 ≈ 1431655765): just below overflows nothing (merely out of
    /// bounds), just above trips `checked_mul`. Both must drop the polygon.
    #[test]
    fn triangulate_polygon_drops_indices_around_multiply_threshold() {
        let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        for idx in [1_431_655_766u32, 1_431_655_767, u32::MAX - 1] {
            let outer = [1, 2, idx];
            let mut output: Vec<u32> = Vec::new();
            PolygonalFaceSetProcessor::triangulate_polygon(&ifc_lite_core::IfcType::IfcIndexedPolygonalFace, &outer, &[], &positions, &mut output);
            assert!(output.is_empty(), "idx {idx} must drop the whole polygon");
        }
    }

    /// One bad index out of three drops the WHOLE triangle (the code's stated
    /// intent: never fan-triangulate with unresolvable vertices) — no partial
    /// output, no garbage position read. First out-of-range value is
    /// vertex_count + 1 (1-based).
    #[test]
    fn triangulate_polygon_drops_whole_polygon_on_single_bad_index() {
        let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]; // 3 vertices
        for bad in [0u32, 4, 5, 1_000_000] {
            // 4 = vertex_count + 1, the first out-of-range 1-based index.
            let outer = [1, 2, bad];
            let mut output: Vec<u32> = Vec::new();
            PolygonalFaceSetProcessor::triangulate_polygon(&ifc_lite_core::IfcType::IfcIndexedPolygonalFace, &outer, &[], &positions, &mut output);
            assert!(
                output.is_empty(),
                "triangle with one bad index ({bad}) must be dropped whole"
            );
        }
        // A bad HOLE index must also drop the polygon (5-vertex ear-clip path).
        let positions5 = [
            0.0f32, 0.0, 0.0, 4.0, 0.0, 0.0, 4.0, 4.0, 0.0, 0.0, 4.0, 0.0, 2.0, 2.0, 0.0,
        ];
        let outer = [1u32, 2, 3, 4];
        let holes = vec![vec![5u32, 6, 7]]; // 6, 7 out of range
        let mut output: Vec<u32> = Vec::new();
        PolygonalFaceSetProcessor::triangulate_polygon(&ifc_lite_core::IfcType::IfcIndexedPolygonalFace, &outer, &holes, &positions5, &mut output);
        assert!(output.is_empty(), "polygon with a bad hole index must be dropped");
    }

    /// Valid in-range indices still triangulate exactly as before: the last
    /// valid index (== vertex_count, 1-based) works, and a plain CCW triangle
    /// comes out as [0, 1, 2] with no winding swap.
    #[test]
    fn triangulate_polygon_valid_indices_unchanged() {
        let positions = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]; // 3 vertices
        let outer = [1u32, 2, 3]; // 3 == vertex_count: last valid 1-based index
        let mut output: Vec<u32> = Vec::new();
        PolygonalFaceSetProcessor::triangulate_polygon(&ifc_lite_core::IfcType::IfcIndexedPolygonalFace, &outer, &[], &positions, &mut output);
        assert_eq!(output, vec![0, 1, 2]);

        // Quad fan path.
        let positions4 = [
            0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0,
        ];
        let outer4 = [1u32, 2, 3, 4];
        let mut output4: Vec<u32> = Vec::new();
        PolygonalFaceSetProcessor::triangulate_polygon(&ifc_lite_core::IfcType::IfcIndexedPolygonalFace, &outer4, &[], &positions4, &mut output4);
        assert_eq!(output4, vec![0, 1, 2, 0, 2, 3]);
    }

    #[test]
    fn authored_triangles_retain_their_indices_across_scales() {
        // Viadotto_Acerno #24016, face #25169. Power-of-two scaling leaves
        // the same significands, with a much larger offset and area.
        let source: [f64; 9] = [
            -9.46603775024414, 294.947814941406, -25.4796630859375,
            -9.94501876831055, 294.837921142578, -25.3828937530518,
            -9.50961017608643, 294.937866210937, -25.4708511352539,
        ];
        let mut cases = vec![source.map(|v| v as f32), source.map(|v| (v * 16384.) as f32)];
        // Residuals at the top of both wide surfaces (face #104 in the native
        // frame and face #103 in the browser frame), plus Swiss and 5,000 km.
        for (x, y, length, rise) in [
            (240., 8192., 64., 1. / 1024.),
            (6600., 32768., 3200., 1. / 256.),
            (-32., 4096., 80., 1. / 2048.),
            (-4780., 16384., 6400., 1. / 512.),
            (2_600_000., 1_200_000., 100., 0.125),
            (0., 5_000_000., 100., 0.5),
        ] {
            cases.push([
                x,
                y,
                0.,
                x + length,
                y + 4. * rise,
                0.,
                x + length / 8.,
                y + rise,
                0.,
            ]);
        }
        for points in cases {
            for (outer, expected) in [([1, 2, 3], [0, 1, 2]), ([1, 3, 2], [0, 2, 1])] {
                let mut out = vec![];
                PolygonalFaceSetProcessor::triangulate_polygon(
                    &ifc_lite_core::IfcType::IfcIndexedPolygonalFace,
                    &outer,
                    &[],
                    &points,
                    &mut out,
                );
                assert_eq!(out, expected, "outer={outer:?} points={points:?}");
            }
        }
    }

    #[test]
    fn far_thin_polygons_and_holed_faces_keep_their_authored_winding() {
        let check = |face_type: &ifc_lite_core::IfcType,
                     outer: &[u32],
                     holes: &[Vec<u32>],
                     points: &[f32],
                     axis: [f64; 3],
                     expected_area: f64| {
            let mut out = vec![];
            PolygonalFaceSetProcessor::triangulate_polygon(face_type, outer, holes, points, &mut out);
            assert!(!out.is_empty() && out.len().is_multiple_of(3));
            let pt = |idx: u32| {
                let k = idx as usize * 3;
                [
                    f64::from(points[k]),
                    f64::from(points[k + 1]),
                    f64::from(points[k + 2]),
                ]
            };
            let mut area = 0.0;
            for tri in out.chunks_exact(3) {
                let [a, b, c] = [pt(tri[0]), pt(tri[1]), pt(tri[2])];
                let [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                let [u, v, w] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                let dot = (y * w - z * v) * axis[0]
                    + (z * u - x * w) * axis[1]
                    + (x * v - y * u) * axis[2];
                assert!(dot > 0.0, "flipped triangle {tri:?} ({dot}) for outer {outer:?}");
                area += 0.5 * dot;
            }
            assert!(
                (area - expected_area).abs() < 1e-9,
                "area {area} != {expected_area} for outer {outer:?}"
            );
        };

        // Swiss thin convex quad (area 3.875 m²): old f32 Newell sums flip to -4.25.
        let quad = [
            2_600_000.0f32, 1_200_000.0, 0.0,
            2_600_100.0, 1_200_000.5, 0.0,
            2_600_096.0, 1_200_000.5, 0.0,
            2_600_012.5, 1_200_000.125, 0.0,
        ];
        check(
            &ifc_lite_core::IfcType::IfcIndexedPolygonalFace,
            &[1, 2, 3, 4],
            &[],
            &quad,
            [0., 0., 1.],
            3.875,
        );
        check(
            &ifc_lite_core::IfcType::IfcIndexedPolygonalFace,
            &[4, 3, 2, 1],
            &[],
            &quad,
            [0., 0., -1.],
            3.875,
        );

        // Swiss thin convex 5-gon (area 5.125 m²): old f32 Newell sums flip to -14.25.
        let pent = [
            2_600_000.0f32, 1_200_000.0, 0.0,
            2_600_080.0, 1_200_000.375, 0.0,
            2_600_100.0, 1_200_000.5, 0.0,
            2_600_096.0, 1_200_000.5, 0.0,
            2_600_012.5, 1_200_000.125, 0.0,
        ];
        check(
            &ifc_lite_core::IfcType::IfcIndexedPolygonalFace,
            &[1, 2, 3, 4, 5],
            &[],
            &pent,
            [0., 0., 1.],
            5.125,
        );
        check(
            &ifc_lite_core::IfcType::IfcIndexedPolygonalFace,
            &[5, 4, 3, 2, 1],
            &[],
            &pent,
            [0., 0., -1.],
            5.125,
        );

        // Swiss thin vertical XZ quad with a hole (net area 7.0 m²): old f32
        // Newell sums flip +Y/-Y (+8.5 instead of -15.5).
        let holed = [
            2_600_000.0f32, 0.0, 0.0,
            2_600_000.25, 0.0, 12.5,
            2_600_001.0, 0.0, 96.0,
            2_600_001.0, 0.0, 100.0,
            2_600_000.5, 0.0, 44.0,
            2_600_000.75, 0.0, 70.0,
            2_600_000.75, 0.0, 72.0,
            2_600_000.5, 0.0, 48.0,
        ];
        let holes = vec![vec![5, 6, 7, 8]];
        check(
            &ifc_lite_core::IfcType::IfcIndexedPolygonalFaceWithVoids,
            &[1, 2, 3, 4],
            &holes,
            &holed,
            [0., -1., 0.],
            7.0,
        );
        check(
            &ifc_lite_core::IfcType::IfcIndexedPolygonalFaceWithVoids,
            &[4, 3, 2, 1],
            &holes,
            &holed,
            [0., 1., 0.],
            7.0,
        );
    }
}
