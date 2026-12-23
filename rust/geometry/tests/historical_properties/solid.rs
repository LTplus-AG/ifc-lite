// SPDX-License-Identifier: MPL-2.0

use ifc_lite_geometry::kernel::{mesh_bridge, mesh_volume::mesh_volume};
use ifc_lite_geometry::{
    extrude_profile, triangulate_polygon, Matrix4, Point2, Profile2D, Vector3,
};
use proptest::prelude::*;

fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Point2<f64>> {
    [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
        .map(|(x, y)| Point2::new(x, y))
        .to_vec()
}

fn vector(data: &[f32], vertex: u32) -> Vector3<f64> {
    let start = 3 * vertex as usize;
    Vector3::new(
        f64::from(data[start]),
        f64::from(data[start + 1]),
        f64::from(data[start + 2]),
    )
}

proptest! {
    #![proptest_config(super::config())]

    // #7835: replacing the shallow bottom bulge with its chord would
    // pinch this profile shut at the tip of the notch.
    #[test]
    fn simplified_profile_keeps_notch_clear_of_opposite_edge(
        clearance_mm in 1u16..6,
        samples in 12usize..20,
    ) {
        use ifc_lite_core::{EntityDecoder, IfcSchema};
        use ifc_lite_geometry::{ProfileProcessor, TessellationQuality};

        let gap = f64::from(clearance_mm) / 1000.0;
        let outline = [
            (0., 0.), (0., 1.), (0.1, 1.1), (0.2, 1.), (0.3, 1.1),
            (0.4, 1.), (0.5, 0.), (0.6, 1.), (0.7, 1.1), (0.8, 1.),
            (0.9, 1.1), (1., 1.), (1., 0.), (0.5, -gap), (0., 0.),
        ];
        let mut points = String::new();
        for edge in outline.windows(2) {
            let [(x, y), (u, v)] = [edge[0], edge[1]];
            for i in 0..samples {
                let t = i as f64 / samples as f64;
                points.push_str(&format!("({:?},{:?}),", x + (u - x) * t, y + (v - y) * t));
            }
        }
        let content = super::step_file("IFC4", &format!(
            "#1=IFCCARTESIANPOINTLIST2D(({points}(0.,0.)));\n\
             #2=IFCINDEXEDPOLYCURVE(#1,$,.F.);\n\
             #3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#2);"
        ));
        let mut decoder = EntityDecoder::new(&content);
        let entity = decoder.decode_by_id(3).unwrap();
        let profile = ProfileProcessor::new(IfcSchema::new())
            .process(&entity, &mut decoder, TessellationQuality::Medium).unwrap();
        prop_assert!(profile.outer.iter().any(|p| p.y < 0.0));
    }

    // The diagonal of a concave quad must stay inside the boundary for every
    // ring start and either winding. Otherwise it covers more than the two
    // analytic triangles on either side of the interior diagonal.
    #[test]
    fn concave_quad_partition_preserves_area(
        width in 4u32..100,
        height in 4u32..100,
        fx in 0.05f64..0.45,
        fy in 0.05f64..0.45,
        shift in 0usize..4,
        reverse in any::<bool>(),
    ) {
        let (w, h) = (f64::from(width), f64::from(height));
        let (x, y) = (w * fx, h * fy);
        let mut ring = [Point2::origin(), Point2::new(w, 0.), Point2::new(x, y), Point2::new(0., h)];
        ring.rotate_left(shift);
        if reverse {
            ring.reverse();
        }
        let triangles = triangulate_polygon(&ring).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(triangles.len(), 6);
        prop_assert!(triangles.iter().all(|&index| index < ring.len()));
        let area: f64 = triangles.chunks_exact(3).map(|t| {
            let a = ring[t[1]] - ring[t[0]];
            let b = ring[t[2]] - ring[t[0]];
            (a.x * b.y - a.y * b.x).abs() / 2.0
        }).sum();
        prop_assert!((area - (w * y + h * x) / 2.0).abs() < 1e-9);
    }

    // Authored normals must agree with each face's index order, for
    // inner walls as well as outward walls and both caps.
    #[test]
    fn perforated_extrusion_preserves_volume_and_face_orientation(
        dimensions in proptest::array::uniform3(1u16..16),
        shift in 0usize..4,
    ) {
        let [w, h, depth] = dimensions.map(f64::from);
        let mut outer = rect(0., 0., 4. * w, 4. * h);
        let mut hole = rect(w, h, w, 2. * h);
        hole.reverse();
        outer.rotate_left(shift);
        hole.rotate_right(shift);
        let profile = Profile2D { outer, holes: vec![hole] };
        let mesh = extrude_profile(&profile, depth, None).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected = 14. * w * h * depth;
        prop_assert!((mesh_volume(&mesh) - expected).abs() < 1e-6);
        for triangle in mesh.indices.chunks_exact(3) {
            let [a, b, c] = [triangle[0], triangle[1], triangle[2]].map(|i| vector(&mesh.positions, i));
            let face = (b - a).cross(&(c - a));
            for &index in triangle {
                let normal = vector(&mesh.normals, index);
                prop_assert!((normal.norm_squared() - 1.).abs() < 1e-6);
                prop_assert!(face.dot(&normal) > 0.);
            }
        }
    }

    // A flush recess removes its own intersection with the host;
    // rotating the host's ring start must not change that volume.
    #[test]
    fn boundary_aligned_recess_preserves_the_host_core(
        size in proptest::array::uniform3(2u16..12),
        (cutter_width, cutter_depth) in (1u16..4, 1u16..3),
        shift in 0usize..4,
    ) {
        let [w, h, d] = size.map(f64::from);
        let (cw, cd) = (f64::from(cutter_width), f64::from(cutter_depth));
        let mut ring = rect(0., 0., 4. * w, 4. * h);
        ring.rotate_left(shift);
        let host = extrude_profile(&Profile2D::new(ring), 4. * d, None).unwrap();
        let frame = Matrix4::new_translation(&Vector3::new(0., 0., 4. * d - cd));
        let cutter = extrude_profile(&Profile2D::new(rect(w, 0., cw, h)), 2. * cd, Some(frame)).unwrap();
        let result = mesh_bridge::subtract(&host, &cutter);
        let expected = 64. * w * h * d - cw * h * cd;
        prop_assert!((mesh_volume(&result) - expected).abs() < 1e-6);
    }

    // #8186: a joint between abutting cutters is internal to their union.
    // A batch must remove the same volume in either input order.
    #[test]
    fn abutting_cutters_remove_their_union(
        (a_width, b_width, height, depth) in (1u16..8, 1u16..8, 1u16..8, 1u16..8),
        (x, y) in (-8i16..8, -8i16..8),
    ) {
        let [a, b, h, d] = [a_width, b_width, height, depth].map(f64::from);
        let (x, y) = (f64::from(x), f64::from(y));
        let host = extrude_profile(&Profile2D::new(rect(x, y, a + b + 2., h + 2.)), d, None).unwrap();
        let first = extrude_profile(&Profile2D::new(rect(x + 1., y + 1., a, h)), d + 1., None).unwrap();
        let second = extrude_profile(&Profile2D::new(rect(x + 1. + a, y + 1., b, h)), d + 1., None).unwrap();
        let expected = ((a + b + 2.) * (h + 2.) - (a + b) * h) * d;
        for order in [[&first, &second], [&second, &first]] {
            let mesh_bridge::BatchSubtract::Cut(mesh) = mesh_bridge::subtract_many(&host, &order) else {
                return Err(TestCaseError::fail("abutting prisms did not produce a conforming cut"));
            };
            prop_assert!((mesh_volume(&mesh) - expected).abs() < 1e-6);
        }
    }

    // A merged mesh must retain each piece's triangles in its authored
    // coordinate frame. Vary vertex counts by merging several prisms, in order.
    #[test]
    fn merged_mesh_indices_stay_with_their_source_piece(
        widths in proptest::collection::vec(1u16..10, 2..8),
        mirror_order in any::<bool>(),
    ) {
        let mut widths = widths;
        if mirror_order {
            widths.reverse();
        }
        let mut merged = ifc_lite_geometry::Mesh::new();
        let mut expected = 0.;
        let mut x = 0.;
        for width in widths {
            let width = f64::from(width);
            let piece = extrude_profile(&Profile2D::new(rect(x, 0., width, 2.)), 3., None).unwrap();
            let start = merged.indices.len();
            merged.merge(&piece);
            prop_assert_eq!(merged.indices.len(), start + piece.indices.len());
            for &index in &merged.indices[start..] {
                let point = vector(&merged.positions, index);
                prop_assert!((x..=x + width).contains(&point.x));
            }
            x += width + 1.;
            expected += width * 6.;
        }
        prop_assert!((mesh_volume(&merged) - expected).abs() < 1e-6);
    }

    // #11971: a swept disk solid along a 90° L-path keeps full cross-section
    // through the half-angle mitre instead of tapering toward the bend, so its
    // volume matches a straight tube of equal centerline length.
    #[test]
    fn swept_disk_solid_bent_path_preserves_volume(
        l1 in 2u16..8,
        l2 in 2u16..8,
        radius_cm in 5u16..25,
        bend_in_xz in any::<bool>(),
    ) {
        use ifc_lite_core::EntityDecoder;
        use ifc_lite_geometry::GeometryRouter;

        let (a, b, r) = (f64::from(l1), f64::from(l2), f64::from(radius_cm) * 0.01);
        let (ex, ey, ez) = if bend_in_xz { (a, 0.0, b) } else { (a, b, 0.0) };
        let build = |pts: &str| {
            super::step_file(
                "IFC4",
                &format!(
                    "{pts}\n\
                     #5=IFCSWEPTDISKSOLID(#4,{r:?},$,$,$);\n\
                     #6=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#5));\n\
                     #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));\n\
                     #8=IFCBUILDINGELEMENTPROXY('0000000000000000000026',$,'Bar',$,$,$,#7,$,$);"
                ),
            )
        };
        let straight = build(&format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT(({len:?},0.,0.));#4=IFCPOLYLINE((#1,#2));",
            len = a + b,
        ));
        let bent = build(&format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT(({a:?},0.,0.));\n\
             #3=IFCCARTESIANPOINT(({ex:?},{ey:?},{ez:?}));#4=IFCPOLYLINE((#1,#2,#3));"
        ));
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mut d1 = EntityDecoder::new(&straight);
        let m1 = router.process_element(&d1.decode_by_id(8).unwrap(), &mut d1)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let mut d2 = EntityDecoder::new(&bent);
        let m2 = router.process_element(&d2.decode_by_id(8).unwrap(), &mut d2)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let (v1, v2) = (mesh_volume(&m1), mesh_volume(&m2));
        prop_assert!(v1 > 0.0 && v2 > 0.0);
        prop_assert!((v2 - v1).abs() <= 0.03 * v1, "bent volume {v2} diverged from straight {v1}");
    }

}
