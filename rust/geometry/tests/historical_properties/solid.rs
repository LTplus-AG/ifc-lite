// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::{mesh_bridge, mesh_volume::mesh_volume};
use ifc_lite_geometry::placement::{resolve_chain, resolve_chain_relative};
use ifc_lite_geometry::{
    extrude_profile, triangulate_polygon, Matrix4, Point2, Point3, Profile2D, Vector3,
};
use proptest::prelude::*;
use std::fmt::Write;

type Placement = (i32, i32, i32, usize);
const ROTATIONS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

fn placement_file(links: &[Placement], planar: bool) -> String {
    let mut file = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n".to_string();
    for (i, &(x, y, z, quarter)) in links.iter().enumerate() {
        let id = 4 * i + 1;
        let parent = if i == 0 {
            "$".to_string()
        } else {
            format!("#{}", id - 4)
        };
        let (dx, dy) = ROTATIONS[quarter];
        let point = id + 1;
        let direction = id + 2;
        let axis = id + 3;
        writeln!(file, "#{id}=IFCLOCALPLACEMENT({parent},#{axis});").unwrap();
        if planar {
            writeln!(
                file,
                "#{point}=IFCCARTESIANPOINT(({x}.,{y}.));\n\
                #{direction}=IFCDIRECTION(({dx}.,{dy}.));\n\
                #{axis}=IFCAXIS2PLACEMENT2D(#{point},#{direction});"
            )
            .unwrap();
        } else {
            writeln!(
                file,
                "#{point}=IFCCARTESIANPOINT(({x}.,{y}.,{z}.));\n\
                #{direction}=IFCDIRECTION(({dx}.,{dy}.,0.));\n\
                #{axis}=IFCAXIS2PLACEMENT3D(#{point},$,#{direction});"
            )
            .unwrap();
        }
    }
    file.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    file
}

// Independent integer oracle, applying each local frame to a point from leaf
// to root. In particular there is no matrix multiplication in the oracle.
fn apply_chain(links: &[Placement], planar: bool, mut p: [i32; 3]) -> Point3<f64> {
    for &(x, y, z, rotation) in links.iter().rev() {
        let (cos, sin) = ROTATIONS[rotation];
        p = [
            cos * p[0] - sin * p[1] + x,
            sin * p[0] + cos * p[1] + y,
            p[2] + if planar { 0 } else { z },
        ];
    }
    Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2]))
}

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

    // #2256, #10435: relatives are composed in order and remain independent
    // of the omitted ancestor frame, even after the world cache is populated.
    #[test]
    fn placement_chain_matches_point_composition(
        links in proptest::collection::vec((-100i32..100, -100i32..100, -100i32..100, 0usize..4), 2..50),
        planar in any::<bool>(),
        point in proptest::array::uniform3(-100i32..100),
        base_choice in 0usize..50,
    ) {
        let file = placement_file(&links, planar);
        let mut decoder = EntityDecoder::new(&file);
        let base_index = base_choice % (links.len() - 1);
        let base = decoder.decode_by_id((4 * base_index + 1) as u32).unwrap();
        let leaf = decoder.decode_by_id((4 * links.len() - 3) as u32).unwrap();
        let p = Point3::new(f64::from(point[0]), f64::from(point[1]), f64::from(point[2]));
        let world = resolve_chain(&leaf, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(world.transform_point(&p), apply_chain(&links, planar, point));

        let relative = resolve_chain_relative(&leaf, &base, &mut decoder)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(relative.transform_point(&p), apply_chain(&links[base_index + 1..], planar, point));
    }

    // #8238: reversing a grid curve and flipping SameSense preserve the
    // effective axis and hence the offset intersection along its left normal.
    #[test]
    fn grid_intersection_follows_effective_axis_sense(
        (x, y) in (-50i32..50, -50i32..50),
        p_offset in 1i32..20,
        q_offset in 1i32..20,
        z in -50i32..50,
        p_reversed in any::<bool>(),
        q_reversed in any::<bool>(),
    ) {
        let p_tip = x + if p_reversed { -10 } else { 10 };
        let q_tip = y + if q_reversed { -10 } else { 10 };
        let p_sense = if p_reversed { ".F." } else { ".T." };
        let q_sense = if q_reversed { ".F." } else { ".T." };
        let file = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT(({x}.,{y}.));\n\
             #2=IFCCARTESIANPOINT(({p_tip}.,{y}.));\n\
             #3=IFCPOLYLINE((#1,#2));\n\
             #4=IFCGRIDAXIS('P',#3,{p_sense});\n\
             #5=IFCCARTESIANPOINT(({x}.,{q_tip}.));\n\
             #6=IFCPOLYLINE((#1,#5));\n\
             #7=IFCGRIDAXIS('Q',#6,{q_sense});\n\
             #8=IFCVIRTUALGRIDINTERSECTION((#4,#7),({p_offset}.,{q_offset}.,{z}.));\n\
             #9=IFCGRIDPLACEMENT($,#8,$);\nENDSEC;\nEND-ISO-10303-21;"
        );
        let mut decoder = EntityDecoder::new(&file);
        let placement = decoder.decode_by_id(9).unwrap();
        let transform = resolve_chain(&placement, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected = Point3::new(f64::from(x - q_offset), f64::from(y + p_offset), f64::from(z));
        prop_assert!((transform.transform_point(&Point3::origin()) - expected).norm() < 1e-9);
    }

    // #8401: omitted Axis2 in a 3D map is the projected positive Y axis.
    // A reversal of exactly one of X and Z therefore reflects the source.
    #[test]
    fn mapped_3d_operator_with_omitted_axis2_keeps_positive_y(
        (tx, ty, tz) in (-50i32..50, -50i32..50, -50i32..50),
        (w, h, d) in (1i32..8, 1i32..8, 1i32..8),
        scale in 1i32..4,
        reverse_x in any::<bool>(),
    ) {
        use ifc_lite_geometry::GeometryRouter;
        let (sx, sz) = if reverse_x { (-1, 1) } else { (1, -1) };
        let file = format!(
            "DATA;\n\
             #1=IFCCARTESIANPOINT(({tx}.,{ty}.,{tz}.));\n\
             #2=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #3=IFCAXIS2PLACEMENT3D(#2,$,$);\n\
             #4=IFCBLOCK(#3,{w}.,{h}.,{d}.);\n\
             #5=IFCSHAPEREPRESENTATION($,'Body','CSG',(#4));\n\
             #6=IFCREPRESENTATIONMAP(#3,#5);\n\
             #7=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#12,$,#1,{scale}.,#13);\n\
             #8=IFCMAPPEDITEM(#6,#7);\n\
             #9=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#8));\n\
             #10=IFCPRODUCTDEFINITIONSHAPE($,$,(#9));\n\
             #11=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,$,$,$,$,#10,$,$);\n\
             #12=IFCDIRECTION(({sx}.,0.,0.));\n\
             #13=IFCDIRECTION((0.,0.,{sz}.));\nENDSEC;"
        );
        let mut decoder = EntityDecoder::new(&file);
        let product = decoder.decode_by_id(11).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let (lo, hi) = mesh.bounds();
        let dx = sx * w * scale;
        let dz = sz * d * scale;
        prop_assert_eq!([lo.x, lo.y, lo.z], [tx + dx.min(0), ty, tz + dz.min(0)].map(|v| v as f32));
        prop_assert_eq!([hi.x, hi.y, hi.z], [tx + dx.max(0), ty + h * scale, tz + dz.max(0)].map(|v| v as f32));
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
}
