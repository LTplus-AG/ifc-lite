// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh};

fn rail(source: &str, styled: bool, rtc: [f64; 3], framed: bool) -> Mesh {
    let mut decoder = EntityDecoder::with_index(source, ifc_lite_core::build_entity_index(source));
    let product = decoder.decode_by_id(492).unwrap();
    let mut router = GeometryRouter::with_scale_and_local_frame(1.0, framed);
    router.set_rtc_offset((rtc[0], rtc[1], rtc[2]));
    if styled {
        let mut parts = router
            .process_element_with_submeshes(&product, &mut decoder)
            .unwrap();
        assert_eq!(parts.sub_meshes.len(), 1);
        parts.sub_meshes.pop().unwrap().mesh
    } else {
        router.process_element(&product, &mut decoder).unwrap()
    }
}

// #15939. SierraSoft railway (OpenIFC Lab fixture 105). Moving a private local origin
// along X must translate every indexed point along the station-zero tangent.
#[test]
fn long_mesh_follows_its_linear_placement_without_grid_rounding() {
    let source = ifc_lite_testkit::fixture_text_or_skip!("ifc5/Railway_Railway_project_simple_IFC4X3.ifc");
    let moved = source.replacen(
        "#493=IFCAXIS2PLACEMENT3D(#16,$,$);",
        "#999999=IFCCARTESIANPOINT((0.025,0.,0.));\n#493=IFCAXIS2PLACEMENT3D(#999999,$,$);",
        1,
    );
    // #53's horizontal RefDirection, with a level vertical segment (#318).
    let (x, y) = (0.9393987204233_f64, 0.342826550995);
    let expected = [x, y, 0.0].map(|v| 0.025 * v / x.hypot(y));
    let coords = source
        .lines()
        .find(|line| line.starts_with("#503="))
        .unwrap();
    let raw = ifc_lite_core::extract_coordinate_list_from_entity_f64(coords.as_bytes()).unwrap();
    assert_eq!(raw.len(), 3 * 12_576);
    let reference: Vec<_> = raw
        .chunks_exact(3)
        .map(|p| {
            [
                -623.8117490359 + (x * p[0] - y * p[1]) / x.hypot(y),
                -266.0526378294453 + (y * p[0] + x * p[1]) / x.hypot(y),
                5.0 + p[2],
            ]
        })
        .collect();
    for styled in [false, true] {
        // At this site the unframed path keeps the pre-recovery topology.
        let control = rail(&source, styled, [0.; 3], false);
        assert!(!control.indices.is_empty());
        for rtc in [[0.; 3], [-259., 95., 3.]] {
            let base = rail(&source, styled, rtc, true);
            let edit = rail(&moved, styled, rtc, true);
            assert_eq!(base.indices, control.indices);
            assert_eq!(base.indices, edit.indices);
            let mut worst = 0.0_f64;
            for &index in &base.indices {
                let error = (0..3)
                    .map(|k| {
                        let i = 3 * index as usize + k;
                        let point = |m: &Mesh| m.origin[k] + f64::from(m.positions[i]);
                        (point(&edit) - point(&base) - expected[k]).powi(2)
                    })
                    .sum::<f64>()
                    .sqrt();
                assert!(error.is_finite());
                worst = worst.max(error);
            }
            // The edit is rigid. Absolute coordinates still carry f32 error.
            let absolute = absolute_error(&base, rtc, &reference);
            eprintln!(
                "styled={styled} rtc={rtc:?} displacement={} nm absolute={} µm",
                worst * 1e9,
                absolute * 1e6
            );
            assert!(worst < 1e-12, "displacement error {} nm", worst * 1e9);
            assert!(absolute < 22e-6, "absolute error {} µm", absolute * 1e6);
        }
    }
}

// Compare all authored points with the indexed mesh in world coordinates.
// Normals may split a position into multiple vertices. Keep one copy of each.
fn absolute_error(mesh: &Mesh, rtc: [f64; 3], reference: &[[f64; 3]]) -> f64 {
    let mut world: Vec<[f64; 3]> = mesh
        .indices
        .iter()
        .map(|&i| {
            std::array::from_fn(|k| {
                mesh.origin[k] + f64::from(mesh.positions[3 * i as usize + k]) + rtc[k]
            })
        })
        .collect();
    world.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap());
    world.dedup();
    assert_eq!(world.len(), reference.len());
    let mut matched = vec![false; world.len()];
    let mut worst = 0.0_f64;
    for p in reference {
        let lo = world.partition_point(|q| q[0] < p[0] - 0.0001);
        let hi = world.partition_point(|q| q[0] <= p[0] + 0.0001);
        let (distance, i) = (lo..hi)
            .map(|i| {
                let distance = (0..3)
                    .map(|k| (world[i][k] - p[k]).powi(2))
                    .sum::<f64>()
                    .sqrt();
                (distance, i)
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .expect("missing authored point");
        assert!(!matched[i], "two source points map to the same vertex");
        matched[i] = true;
        worst = worst.max(distance);
    }
    worst
}

// Long direct face sets must round once, after object-space centring. The
// 25 µm tail of the long edge disappears when narrowed at 800 m.
#[test]
fn long_face_sets_round_only_after_centring() {
    for item in [
        "IFCPOLYGONALFACESET(#503,.F.,(#508),$)",
        "IFCTRIANGULATEDFACESET(#503,$,.F.,((1,2,3)),$)",
    ] {
        let source = format!(
            "#492=IFCBUILDINGELEMENTPROXY('test',$,$,$,$,$,#500,$,$);
             #500=IFCPRODUCTDEFINITIONSHAPE($,$,(#501));
             #501=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#502));
             #502={item};
             #503=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(800.000025,0.,0.),(0.,1.,0.)),$);
             #508=IFCINDEXEDPOLYGONALFACE((1,2,3));"
        );
        for styled in [false, true] {
            let mesh = rail(&source, styled, [0.; 3], true);
            assert_eq!(mesh.indices.len(), 3);
            assert!(
                (mesh.origin[0] - 400.0000125).abs() < 1e-10,
                "{item} styled={styled} {:?}",
                mesh.origin
            );
            assert!(f64::from(mesh.local_bounds.unwrap()[3]) >= 800.000025);
            let mut xs: Vec<_> = mesh.positions.chunks_exact(3).map(|p| p[0]).collect();
            xs.sort_by(f32::total_cmp);
            let radius = 400.0000125_f64 as f32;
            assert_eq!(xs, [-radius, -radius, radius]);
        }
    }
}

// #15939. The first face either loses its 25 µm edge or flips despite
// retaining three distinct corners. Both are valid in the original frame.
#[test]
fn recovered_centre_must_preserve_area_and_winding() {
    for middle in [
        "(0.000025,0.,0.),(0.,1.,0.)",
        "(0.000027,0.35,0.),(0.000028,1.,0.)",
    ] {
        let source = format!(
            "#492=IFCBUILDINGELEMENTPROXY('test',$,$,$,$,$,#500,$,$);
             #500=IFCPRODUCTDEFINITIONSHAPE($,$,(#501));
             #501=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#502));
             #502=IFCTRIANGULATEDFACESET(#503,$,.F.,((1,2,3),(2,4,3)),$);
             #503=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),{middle},(800.000025,1.,0.)),$);"
        );
        for styled in [false, true] {
            let mesh = rail(&source, styled, [0.; 3], true);
            assert_eq!(mesh.indices.len(), 6);
            for triangle in mesh.indices.as_chunks::<3>().0 {
                let [a, b, c] = triangle.map(|i| {
                    mesh.positions.as_chunks::<3>().0[i as usize].map(f64::from)
                });
                let area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
                assert!(area2 > 0., "{middle} styled={styled} area2={area2}");
            }
            assert_eq!(mesh.origin, [400., 0.5, 0.]);
        }
    }
}

// #15939. The first f32 face points along +Z. Recovering authored X
// reverses it even before centring, so checking narrowing alone misses it.
#[test]
fn recovered_faces_must_agree_with_retained_corner_normals() {
    use ifc_lite_geometry::math::v3::{cross, dot, sub};

    // A half-turn about X also detects transforming normals twice on retry.
    for placement in ["$", "#510"] {
        let source = format!(
            "#492=IFCBUILDINGELEMENTPROXY('test',$,$,$,$,{placement},#500,$,$);
             #500=IFCPRODUCTDEFINITIONSHAPE($,$,(#501));
             #501=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#502));
             #502=IFCTRIANGULATEDFACESET(#503,$,.F.,((1,2,3),(1,3,4)),$);
             #503=IFCCARTESIANPOINTLIST3D(((800.000030,0.,0.),(800.000032,0.625,0.),
                 (800.000088,1.,0.),(0.,1.,1.)),$);
             #510=IFCLOCALPLACEMENT($,#511);
             #511=IFCAXIS2PLACEMENT3D(#512,#513,#514);
             #512=IFCCARTESIANPOINT((0.,0.,0.));
             #513=IFCDIRECTION((0.,0.,-1.));
             #514=IFCDIRECTION((1.,0.,0.));"
        );
        for styled in [false, true] {
            let mesh = rail(&source, styled, [0.; 3], true);
            assert_eq!(mesh.indices.len(), 6);
            let positions = mesh.positions.as_chunks::<3>().0;
            let normals = mesh.normals.as_chunks::<3>().0;
            for triangle in mesh.indices.as_chunks::<3>().0 {
                let [a, b, c] = triangle.map(|i| positions[i as usize].map(f64::from));
                let face = cross(sub(b, a), sub(c, a));
                for &i in triangle {
                    let alignment = dot(face, normals[i as usize].map(f64::from));
                    assert!(alignment > 0., "{placement} styled={styled} {triangle:?} {alignment}");
                }
            }
        }
    }
}

// #15939. A mapped item has no direct coordinate list. Even the identity
// map must retain the previous snapped frame on every axis.
#[test]
fn long_mapped_body_keeps_the_original_grid() {
    let source = "#492=IFCBUILDINGELEMENTPROXY('test',$,$,$,$,$,#500,$,$);
        #500=IFCPRODUCTDEFINITIONSHAPE($,$,(#501));
        #501=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#502));
        #502=IFCMAPPEDITEM(#504,#505);
        #503=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(800.000025,0.,0.),(0.,1.00001,0.)),$);
        #504=IFCREPRESENTATIONMAP(#506,#507);
        #505=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#508,1.,$);
        #506=IFCAXIS2PLACEMENT3D(#508,$,$);
        #507=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#509));
        #508=IFCCARTESIANPOINT((0.,0.,0.));
        #509=IFCTRIANGULATEDFACESET(#503,$,.F.,((1,2,3)),$);";
    for styled in [false, true] {
        let mesh = rail(source, styled, [0.; 3], true);
        assert_eq!(mesh.indices.len(), 3);
        assert_eq!(mesh.origin, [400., 0.5, 0.]);
    }
}
